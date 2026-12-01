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
  const { VERSION_LECTURA_DE_CUENTA } = await import('./cartolas.js');
  // Las cartolas de tarjeta de crédito que todavía no se leyeron con el lector actual (monto facturado, cupo, fechas y mínimo): se releen y esos datos se sobrescriben
  const [archivos] = await query(
    `SELECT a.id, a.ruta_archivo, a.nombre_archivo FROM archivos_importados a JOIN cuentas c ON c.id = a.cuenta_id
     WHERE c.tipo = 'tarjeta_credito' AND a.ruta_archivo IS NOT NULL AND (a.datos_version IS NULL OR a.datos_version < ?) ORDER BY a.id`,
    [VERSION_LECTURA_DE_CUENTA]
  );
  const salida = { archivos: 0, leidos: 0, sinFacturado: [], sinLeer: 0 };
  const fecha = (f) => (/^\d{4}-\d{2}-\d{2}$/.test(String(f ?? '')) ? String(f) : null);
  for (const a of archivos) {
    try {
      const raiz = rutaRaiz();
      const abs = path.resolve(raiz, String(a.ruta_archivo));
      if (!dentroDe(raiz, abs)) continue;
      const analisis = await analizarArchivo({ buffer: await fs.readFile(abs), ext: path.extname(abs).toLowerCase(), nombre: path.basename(abs), sinIA: true });
      if (analisis.estado !== 'ok' || !analisis.esEstadoTarjeta) {
        salida.sinLeer++;
        continue;
      }
      const d = analisis.datosCuenta ?? {};
      salida.archivos++;
      // Si el monto facturado no se puede leer queda NULL (no se inventa): el informe lo dice
      if (d.montoFacturado === null || d.montoFacturado === undefined) salida.sinFacturado.push(a.nombre_archivo);
      if (!aplicar) continue;
      await query(
        `UPDATE archivos_importados SET cupo_total = ?, cupo_utilizado = ?, cupo_disponible = ?, titular = ?, total_facturado = ?, minimo_pagar = ?,
                vencimiento = ?, facturacion = ?, periodo_desde = COALESCE(periodo_desde, ?), periodo_hasta = COALESCE(periodo_hasta, ?), datos_version = ? WHERE id = ?`,
        [d.cupoTotal ?? null, d.cupoUtilizado ?? null, d.cupoDisponible ?? null, d.titular ? String(d.titular).slice(0, 150) : null, d.montoFacturado ?? null, d.montoMinimo ?? null,
          fecha(analisis.vencimiento), fecha(analisis.facturacion), fecha(d.periodoDesde), fecha(d.periodoHasta), VERSION_LECTURA_DE_CUENTA, a.id]
      );
      salida.leidos++;
    } catch (error) {
      // Un archivo que ya no está no impide revisar los demás (Sincronizar lo informa aparte)
      if (error.code !== 'ENOENT') console.error('Error al leer los datos de la cuenta de una cartola:', error.code ?? error.name);
      salida.sinLeer++;
    }
  }
  const { sincronizarTodasLasCuentasDeCredito } = await import('./cuentaDeCredito.js');
  return { ...salida, ...(await sincronizarTodasLasCuentasDeCredito({ aplicar })) };
}

/**
 * 5. Las compras en cuotas que salen de una cartola, ya existentes: recalcula su contador con la misma función que usan las cargas (la cuota x/y más alta de las cartolas
 * o, si fuera mayor, las cuotas con pago encontrado; así el x/N, la barra, «pagado» y «se debe» no se contradicen), guarda su glosa original y limpia el nombre que se
 * muestra («tasa int», porcentajes, «cuota x/y» y espacios repetidos; con la primera letra en mayúscula). Dos compras con el mismo nombre limpio se distinguen por el
 * valor de la cuota. Lo que el usuario renombró (nombre_mostrar) no se toca.
 */
export async function recalcularComprasDeCartola({ aplicar = true } = {}) {
  const query = await consulta();
  const { estadoDeCompra, recalcularContador } = await import('./estadoCuotas.js');
  const { nombreDeCompraDesdeGlosa } = await import('./reglasCartola.js');
  const { aliasDisponible } = await import('./cuotas.js');
  const [compras] = await query(
    'SELECT id, alias, glosa_original, acreedor, monto_cuota, total_cuotas, cuotas_pagadas, terminada FROM compras_cuotas WHERE cuenta_id IS NOT NULL ORDER BY id'
  );
  const [todas] = await query('SELECT id, alias, acreedor FROM compras_cuotas');
  const alias = new Map(todas.map(c => [Number(c.id), { alias: c.alias, acreedor: String(c.acreedor).toLowerCase() }]));
  const salida = { revisadas: compras.length, contadores: [], nombres: [], glosas: 0 };

  for (const c of compras) {
    const id = Number(c.id);
    let original = c.glosa_original;
    if (!original) {
      const [mov] = await query('SELECT descripcion FROM movimientos WHERE compra_cuota_id = ? ORDER BY fecha, id LIMIT 1', [id]);
      original = mov[0]?.descripcion ? String(mov[0].descripcion).replace(/\s+/g, ' ').trim().slice(0, 255) : null;
      if (original) {
        salida.glosas++;
        if (aplicar) await query('UPDATE compras_cuotas SET glosa_original = ? WHERE id = ?', [original, id]);
      }
    }

    // El nombre que se muestra
    const limpio = nombreDeCompraDesdeGlosa(original ?? c.alias);
    const otras = [...alias.entries()].filter(([otroId, o]) => otroId !== id && o.acreedor === String(c.acreedor).toLowerCase()).map(([, o]) => ({ alias: o.alias }));
    const objetivo = aliasDisponible(limpio, c.monto_cuota, otras);
    if (objetivo !== c.alias) {
      salida.nombres.push({ id, antes: c.alias, despues: objetivo });
      alias.get(id).alias = objetivo;
      if (aplicar) await query('UPDATE compras_cuotas SET alias = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?', [objetivo, id]);
    }

    // El contador
    if (aplicar) {
      const r = await recalcularContador(id);
      if (r && r.antes !== r.despues) salida.contadores.push({ id, antes: r.antes, despues: r.despues, terminada: Boolean(c.terminada) });
    } else {
      const e = await estadoDeCompra(id);
      if (e?.deCartola && Math.min(Number(c.total_cuotas), e.contador.pagadas) !== Number(c.cuotas_pagadas)) {
        salida.contadores.push({ id, antes: Number(c.cuotas_pagadas), despues: Math.min(Number(c.total_cuotas), e.contador.pagadas), terminada: Boolean(c.terminada) });
      }
    }
  }
  return salida;
}

/**
 * 6. Las cargas con archivos marcados como repetidos o ya importados que se analizaron con las reglas anteriores (los últimos 14 días): se vuelven a analizar, en segundo plano,
 * con los archivos que siguen en Storage y las reglas de ahora (un archivo es duplicado solo si su contenido es idéntico; el texto de la carga elige la cuenta; los PDF que no se
 * leen se reintentan). El resultado queda en «Revisar en espera» y llega el aviso por Telegram. Idempotente: una carga ya analizada con las reglas nuevas no se vuelve a tocar.
 */
export async function reanalizarCargasConDuplicados({ aplicar = true } = {}) {
  const query = await consulta();
  const { reanalizarCarga } = await import('./cargas/cargas.js');
  const desde = Date.now() - 14 * 24 * 60 * 60 * 1000;
  const [filas] = await query(
    `SELECT id, estado, archivos FROM cargas WHERE creada >= ? AND estado NOT IN ('subiendo', 'en_cola', 'analizando', 'cancelada') ORDER BY id`, [desde]
  );
  const salida = { encontradas: 0, encoladas: 0, ids: [], sinArchivos: 0 };
  for (const f of filas) {
    let archivos = [];
    try { archivos = JSON.parse(f.archivos || '[]'); } catch { archivos = []; }
    const marcados = archivos.filter(a => ['repetido', 'ya_importada'].includes(a.estado) && Number(a.analisis_version ?? 1) < 2);
    if (marcados.length === 0) continue;
    salida.encontradas++;
    if (!aplicar) continue;
    try {
      await reanalizarCarga(Number(f.id));
      salida.encoladas++;
      salida.ids.push(Number(f.id));
    } catch (error) {
      // Los archivos ya no están en Storage (o la carga está ocupada): se cuenta, no se frena el resto
      salida.sinArchivos++;
    }
  }
  return salida;
}

/** Las cinco, en orden (primero la tarjeta correcta, después el tipo de movimiento, las cuotas y al final la cuenta de crédito) */
export async function ejecutarCorrecciones({ aplicar = true, reanalizarCargas = false } = {}) {
  const tarjeta = await reasignarTarjetaDeCartolas({ aplicar });
  const pagos = await corregirPagosTarjeta({ aplicar });
  const cuotas = await crearPagosPorPartesDeCartolas({ aplicar });
  // Los mismos abonos que aún están en espera (preguntas pendientes): se cierran guardándolos como pago_tarjeta
  const { aceptarPagosDeTarjeta } = await import('./cargas/revision.js');
  const esperas = await aceptarPagosDeTarjeta({ aplicar });
  const credito = await crearCuentasDeCredito({ aplicar });
  const comprasDeCartola = await recalcularComprasDeCartola({ aplicar });
  const cargas = reanalizarCargas ? await reanalizarCargasConDuplicados({ aplicar }) : null;
  return { aplicado: aplicar, tarjeta, pagos, cuotas, esperas, credito, comprasDeCartola, cargas };
}

/** El resultado en líneas de texto plano */
export function lineasDeCorrecciones(r) {
  const verbo = r.aplicado ? '' : ' (solo contados, sin cambiar nada)';
  return [
    `Cartolas con otra tarjeta${verbo}: ${r.tarjeta.archivos} (${r.tarjeta.movimientos} movimientos pasan a la tarjeta con esos últimos 4)`,
    `Abonos de tarjeta de crédito que eran ingreso${verbo}: ${r.pagos.encontrados}, ${r.aplicado ? `reclasificados como pago_tarjeta: ${r.pagos.cambiados}` : 'se reclasificarían como pago_tarjeta'}`,
    `Cuentas de crédito de las tarjetas${verbo}: ${r.credito.creadas} ${r.aplicado ? 'creadas' : 'se crearían'}, ${r.credito.vinculadas} tarjeta(s) ${r.aplicado ? 'vinculadas' : 'se vincularían'}, ${r.credito.actualizadas} con el cupo ${r.aplicado ? 'actualizado' : 'por actualizar'}. ` +
      `Cartolas de tarjeta releídas (monto facturado, cupo, fechas y mínimo)${verbo}: ${r.aplicado ? r.credito.leidos : r.credito.archivos}${r.credito.sinFacturado.length ? `; sin monto facturado legible (quedó vacío, no se inventó): ${r.credito.sinFacturado.length} (${r.credito.sinFacturado.slice(0, 3).join(', ')})` : ''}${r.credito.sinLeer ? `; no se pudieron leer: ${r.credito.sinLeer}` : ''}`,
    `Abonos de tarjeta de crédito en espera (preguntas pendientes)${verbo}: ${r.esperas.encontrados}, ${r.aplicado ? `cerrados guardándolos como pago_tarjeta: ${r.esperas.aceptados}` : 'se guardarían como pago_tarjeta'}`,
    r.aplicado
      ? `Pagos por partes de cuotas de cartola: ${r.cuotas.creadas} creados, ${r.cuotas.actualizadas} actualizados, ${r.cuotas.ligados} movimientos ligados`
      : `Cargos en cuotas de tarjeta que se convertirían en pagos por partes${verbo}: ${r.cuotas.movimientos}`,
    ...(r.cargas ? [`Cargas con archivos marcados como duplicados${verbo}: ${r.cargas.encontradas} ${r.aplicado ? `(${r.cargas.encoladas} vueltas a analizar en segundo plano${r.cargas.sinArchivos ? `, ${r.cargas.sinArchivos} sin sus archivos en Storage` : ''}; el resultado queda en Revisar en espera)` : 'se volverían a analizar'}`] : []),
    `Compras en cuotas de cartola${verbo}: ${r.comprasDeCartola.revisadas} revisadas, ${r.comprasDeCartola.contadores.length} contadores ${r.aplicado ? 'recalculados' : 'por recalcular'}, ${r.comprasDeCartola.nombres.length} nombres ${r.aplicado ? 'limpiados' : 'por limpiar'}`
  ];
}
