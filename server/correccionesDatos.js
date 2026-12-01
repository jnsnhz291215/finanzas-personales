/**
 * Correcciones de datos de cartolas ya cargadas. Todas son idempotentes (correrlas dos veces no cambia nada la segunda) y dicen cuántas filas cambiaron.
 * Con `aplicar: false` solo cuentan lo que cambiarían. Las usan la tarea «Corregir datos de cartolas» de /mantenimiento y Sincronizar (modo aplicar).
 *
 *  1. reasignarTarjetaDeCartolas: una cartola cuyos últimos 4 dígitos son los de una tarjeta que ya existe (manual o automática) pasa a esa tarjeta.
 *  2. corregirPagosTarjeta: los abonos de las cartolas de tarjeta de crédito que quedaron como ingreso pasan a pago_tarjeta (no son ingresos).
 *  3. crearPagosPorPartesDeCartolas: las compras en cuotas de las tarjetas de crédito pasan a pagos por partes (cuota_fija), una sola fila por compra.
 *  4. crearCuentasDeCredito: la cuenta de crédito de cada tarjeta de crédito con cartolas (se lee lo que las cartolas ya importadas traían: cupo, titular, saldos) se crea
 *     y se vincula si la tarjeta no tiene cuenta, y se actualiza con la cartola más reciente (ver cuentaDeCredito.js).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { rutaRaiz, dentroDe } from './storage.js';
import { registrarCuotasDeCartola } from './cuotasDeCartola.js';
import { cuotaDe } from './reglasCartola.js';

async function consulta() {
  return (await import('./db.js')).query;
}

/**
 * 2. Abonos de tarjetas de crédito guardados como ingreso (o como otro / compra) -> pago_tarjeta, sea cual sea su glosa («MONTO CANCELADO», «PAGO», «ABONO»...).
 * No toca los traspasos entre cuentas propias ni lo ligado a uno.
 */
const FILTRO_ABONOS_DE_TARJETA = `tipo = 'abono' AND tipo_movimiento IN ('ingreso', 'otro', 'compra') AND traspaso_id IS NULL AND duplicado_de IS NULL
       AND cuenta_id IN (SELECT id FROM cuentas WHERE tipo = 'tarjeta_credito')`;

export async function corregirPagosTarjeta({ aplicar = true } = {}) {
  const query = await consulta();
  const [filas] = await query(`SELECT id FROM movimientos WHERE ${FILTRO_ABONOS_DE_TARJETA}`);
  const ids = filas.map(f => Number(f.id));
  const encontrados = ids.length;
  if (!aplicar || encontrados === 0) return { encontrados, cambiados: 0, ids };
  await query(`UPDATE movimientos SET tipo_movimiento = 'pago_tarjeta' WHERE ${FILTRO_ABONOS_DE_TARJETA}`);
  return { encontrados, cambiados: encontrados, ids };
}

/** 1. Cartolas cuyos últimos 4 son los de una tarjeta que ya existe: sus movimientos pasan a esa tarjeta */
export async function reasignarTarjetaDeCartolas({ aplicar = true } = {}) {
  const query = await consulta();
  const { analizarArchivo } = await import('./analisisArchivos.js');
  const [tarjetas] = await query(`SELECT id, ultimos4, activa, origen FROM cuentas WHERE tipo LIKE 'tarjeta%' AND ultimos4 IS NOT NULL AND ultimos4 <> ''`);
  const resultado = { archivos: 0, movimientos: 0, detalle: [] };
  if (tarjetas.length === 0) return resultado;
  const [archivos] = await query('SELECT id, cuenta_id, ruta_archivo FROM archivos_importados WHERE ruta_archivo IS NOT NULL');

  for (const a of archivos) {
    try {
      const raiz = rutaRaiz();
      const abs = path.resolve(raiz, String(a.ruta_archivo));
      if (!dentroDe(raiz, abs)) continue;
      const buffer = await fs.readFile(abs);
      const analisis = await analizarArchivo({ buffer, ext: path.extname(abs).toLowerCase(), nombre: path.basename(abs), sinIA: true });
      if (analisis.estado !== 'ok') continue;
      const digitos = (analisis.ultimos4 ?? []).filter(u => u.tipo === 'tarjeta').map(u => u.digitos);
      // La tarjeta existente con esos dígitos: una activa y, si hay varias, la creada a mano y la más antigua
      const candidatas = tarjetas.filter(t => digitos.includes(String(t.ultimos4)))
        .sort((x, y) => Number(y.activa) - Number(x.activa) || (x.origen === 'manual' ? -1 : 1) - (y.origen === 'manual' ? -1 : 1) || Number(x.id) - Number(y.id));
      const tarjeta = candidatas[0];
      if (!tarjeta || Number(tarjeta.id) === Number(a.cuenta_id)) continue;
      const [n] = await query('SELECT COUNT(*) AS n FROM movimientos WHERE importado_de = ? AND cuenta_id = ?', [a.ruta_archivo, a.cuenta_id]);
      const cantidad = Number(n[0]?.n) || 0;
      resultado.archivos++;
      resultado.movimientos += cantidad;
      resultado.detalle.push({ archivo: path.basename(abs), ruta: a.ruta_archivo, archivo_id: Number(a.id), de: Number(a.cuenta_id), a: Number(tarjeta.id), movimientos: cantidad });
      if (!aplicar) continue;
      await query('UPDATE movimientos SET cuenta_id = ? WHERE importado_de = ? AND cuenta_id = ?', [tarjeta.id, a.ruta_archivo, a.cuenta_id]);
      await query('UPDATE archivos_importados SET cuenta_id = ? WHERE id = ?', [tarjeta.id, a.id]);
    } catch (error) {
      // Un archivo que ya no está no impide revisar los demás (Sincronizar lo informa aparte)
      if (error.code !== 'ENOENT') console.error('Error al revisar la tarjeta de una cartola:', error.code ?? error.name);
    }
  }
  return resultado;
}

/** 3. Compras en cuotas de las tarjetas de crédito -> pagos por partes (cuota_fija) */
export async function crearPagosPorPartesDeCartolas({ aplicar = true } = {}) {
  const query = await consulta();
  const [filas] = await query(
    `SELECT m.id, m.cuenta_id, m.fecha, m.descripcion, m.monto, m.tipo, c.nombre, c.nombre_mostrar, c.titular
     FROM movimientos m JOIN cuentas c ON c.id = m.cuenta_id
     WHERE c.tipo = 'tarjeta_credito' AND m.tipo = 'cargo' AND m.compra_cuota_id IS NULL AND m.duplicado_de IS NULL AND m.importado_de IS NOT NULL
     ORDER BY m.cuenta_id, m.fecha, m.id`
  );
  const porCuenta = new Map();
  for (const f of filas) {
    const mov = { id: Number(f.id), fecha: String(f.fecha).slice(0, 10), descripcion: f.descripcion, monto: Number(f.monto), tipo: f.tipo };
    if (!cuotaDe(mov)) continue;
    const g = porCuenta.get(Number(f.cuenta_id)) ?? { cuenta: { id: Number(f.cuenta_id), nombre: f.nombre, nombre_mostrar: f.nombre_mostrar, titular: f.titular }, movimientos: [] };
    g.movimientos.push(mov);
    porCuenta.set(Number(f.cuenta_id), g);
  }
  const total = { movimientos: 0, creadas: 0, actualizadas: 0, ligados: 0, creadasIds: [], movimientosLigados: [] };
  for (const g of porCuenta.values()) {
    total.movimientos += g.movimientos.length;
    if (!aplicar) continue;
    const r = await registrarCuotasDeCartola({ cuenta: g.cuenta, movimientos: g.movimientos });
    total.creadas += r.creadas;
    total.actualizadas += r.actualizadas;
    total.ligados += r.ligados;
    total.creadasIds.push(...r.creadasIds);
    total.movimientosLigados.push(...r.movimientosLigados);
  }
  return total;
}

/**
 * 4. La cuenta de crédito de cada tarjeta de crédito, con los datos que ya traían sus cartolas. Las cartolas importadas antes de que se guardara el cupo (cupo, titular)
 * se vuelven a leer (solo reglas locales, sin IA) y esos datos se anotan en archivos_importados; después se crea y se vincula la cuenta de las tarjetas que no tienen.
 */
export async function crearCuentasDeCredito({ aplicar = true } = {}) {
  const query = await consulta();
  const { analizarArchivo } = await import('./analisisArchivos.js');
  const [archivos] = await query(
    `SELECT a.id, a.ruta_archivo, a.vencimiento, a.facturacion, a.total_facturado FROM archivos_importados a JOIN cuentas c ON c.id = a.cuenta_id
     WHERE c.tipo = 'tarjeta_credito' AND a.ruta_archivo IS NOT NULL AND a.cupo_total IS NULL AND a.cupo_utilizado IS NULL AND a.cupo_disponible IS NULL AND a.titular IS NULL`
  );
  const salida = { archivos: 0, leidos: 0 };
  const fecha = (f) => (/^\d{4}-\d{2}-\d{2}$/.test(String(f ?? '')) ? String(f) : null);
  for (const a of archivos) {
    try {
      const raiz = rutaRaiz();
      const abs = path.resolve(raiz, String(a.ruta_archivo));
      if (!dentroDe(raiz, abs)) continue;
      const analisis = await analizarArchivo({ buffer: await fs.readFile(abs), ext: path.extname(abs).toLowerCase(), nombre: path.basename(abs), sinIA: true });
      if (analisis.estado !== 'ok') continue;
      const d = analisis.datosCuenta ?? {};
      if (![d.cupoTotal, d.cupoUtilizado, d.cupoDisponible, d.titular].some(v => v !== null && v !== undefined)) continue;
      salida.archivos++;
      if (!aplicar) continue;
      await query(
        `UPDATE archivos_importados SET cupo_total = ?, cupo_utilizado = ?, cupo_disponible = ?, titular = ?,
                vencimiento = COALESCE(vencimiento, ?), facturacion = COALESCE(facturacion, ?), total_facturado = COALESCE(total_facturado, ?) WHERE id = ?`,
        [d.cupoTotal ?? null, d.cupoUtilizado ?? null, d.cupoDisponible ?? null, d.titular ? String(d.titular).slice(0, 150) : null,
          fecha(analisis.vencimiento), fecha(analisis.facturacion), d.montoFacturado ?? null, a.id]
      );
      salida.leidos++;
    } catch (error) {
      // Un archivo que ya no está no impide revisar los demás (Sincronizar lo informa aparte)
      if (error.code !== 'ENOENT') console.error('Error al leer los datos de la cuenta de una cartola:', error.code ?? error.name);
    }
  }
  const { sincronizarTodasLasCuentasDeCredito } = await import('./cuentaDeCredito.js');
  return { ...salida, ...(await sincronizarTodasLasCuentasDeCredito({ aplicar })) };
}

/** Las cuatro, en orden (primero la tarjeta correcta, después el tipo de movimiento, las cuotas y al final la cuenta de crédito) */
export async function ejecutarCorrecciones({ aplicar = true } = {}) {
  const tarjeta = await reasignarTarjetaDeCartolas({ aplicar });
  const pagos = await corregirPagosTarjeta({ aplicar });
  const cuotas = await crearPagosPorPartesDeCartolas({ aplicar });
  // Los mismos abonos que aún están en espera (preguntas pendientes): se cierran guardándolos como pago_tarjeta
  const { aceptarPagosDeTarjeta } = await import('./cargas/revision.js');
  const esperas = await aceptarPagosDeTarjeta({ aplicar });
  const credito = await crearCuentasDeCredito({ aplicar });
  return { aplicado: aplicar, tarjeta, pagos, cuotas, esperas, credito };
}

/** El resultado en líneas de texto plano */
export function lineasDeCorrecciones(r) {
  const verbo = r.aplicado ? '' : ' (solo contados, sin cambiar nada)';
  return [
    `Cartolas con otra tarjeta${verbo}: ${r.tarjeta.archivos} (${r.tarjeta.movimientos} movimientos pasan a la tarjeta con esos últimos 4)`,
    `Abonos de tarjeta de crédito que eran ingreso${verbo}: ${r.pagos.encontrados}, ${r.aplicado ? `reclasificados como pago_tarjeta: ${r.pagos.cambiados}` : 'se reclasificarían como pago_tarjeta'}`,
    `Cuentas de crédito de las tarjetas${verbo}: ${r.credito.creadas} ${r.aplicado ? 'creadas' : 'se crearían'}, ${r.credito.vinculadas} tarjeta(s) ${r.aplicado ? 'vinculadas' : 'se vincularían'}, ${r.credito.actualizadas} con el cupo ${r.aplicado ? 'actualizado' : 'por actualizar'}${r.credito.leidos ? ` (leí los datos de ${r.credito.leidos} cartola(s) ya importadas)` : ''}`,
    `Abonos de tarjeta de crédito en espera (preguntas pendientes)${verbo}: ${r.esperas.encontrados}, ${r.aplicado ? `cerrados guardándolos como pago_tarjeta: ${r.esperas.aceptados}` : 'se guardarían como pago_tarjeta'}`,
    r.aplicado
      ? `Pagos por partes de cuotas de cartola: ${r.cuotas.creadas} creados, ${r.cuotas.actualizadas} actualizados, ${r.cuotas.ligados} movimientos ligados`
      : `Cargos en cuotas de tarjeta que se convertirían en pagos por partes${verbo}: ${r.cuotas.movimientos}`
  ];
}
