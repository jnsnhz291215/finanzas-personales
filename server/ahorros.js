/**
 * Ahorros a partir de capturas de Mercado Pago y de saldos ingresados a mano.
 *
 * El saldo se arma con depósitos y retiros y se corrige con una captura de la reserva o un saldo manual: la diferencia
 * respecto de lo calculado queda como rendimiento. Antes de historial_desde (Mercado Pago: 2026-08-13) no hay saldo: es
 * «sin datos», no cero. La variación del mes es el saldo de hoy menos el del último día del mes anterior. El rendimiento
 * estimado es esa variación, menos los depósitos del mes, más los retiros.
 *
 * «Disponible» y «Saldo del día» son de Mercado Pago (disponible), no del ahorro: se guardan en saldos_dia para conciliar.
 * Lo que el OCR no lee con seguridad queda en movimientos_en_espera, para confirmarlo con /pendientes.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fechaHoySantiago } from './telegram/fechas.js';
import { normalizar } from './telegram/cuentas.js';
import { rutaRaiz, dentroDe } from './storage.js';
import { leerImagenDetallada } from './ocr.js';
import { parsearTextoMercadoPago, huellaFila } from './capturasMercadoPago.js';
import { enTransaccion } from './transaccion.js';
import { categoriaPorReglas } from './gestion.js';
import { listarCompras, crearCompra, registrarPagoCuota } from './cuotas.js';

const NOMBRE_DISPONIBLE = 'Mercado Pago (disponible)';
const NOMBRE_AHORRO = 'Ahorro Mercado Pago (xdelol)';
const EXTENSIONES = ['.jpg', '.jpeg', '.png'];
const MAX_BYTES = 15 * 1024 * 1024;

function fallo(causa, estado = 400) {
  return Object.assign(new Error(causa), { paso: 'ahorros', estado, esValidacion: true, codigoApp: 'VALIDACION' });
}

async function consulta() {
  return (await import('./db.js')).query;
}

async function aliasActivos() {
  const query = await consulta();
  const [filas] = await query('SELECT tipo, texto FROM alias_ahorro WHERE activo = 1 ORDER BY id');
  return {
    reserva: filas.filter((f) => f.tipo === 'reserva').map((f) => f.texto),
    titular: filas.filter((f) => f.tipo === 'titular').map((f) => f.texto)
  };
}

export async function cuentasAhorro() {
  const query = await consulta();
  const [filas] = await query(
    `SELECT id, nombre, nombre_mostrar, tipo, banco, historial_desde, es_principal, activa
     FROM cuentas WHERE activa = 1 AND (tipo = 'ahorro' OR nombre IN (?, ?)) ORDER BY id`,
    [NOMBRE_DISPONIBLE, NOMBRE_AHORRO]
  );
  const lista = filas.map((f) => ({
    ...f,
    id: Number(f.id),
    historial_desde: f.historial_desde ? String(f.historial_desde).slice(0, 10) : null,
    es_principal: Number(f.es_principal) === 1
  }));
  return {
    disponible: lista.find((c) => c.nombre === NOMBRE_DISPONIBLE) ?? null,
    ahorro: lista.find((c) => c.tipo === 'ahorro') ?? lista.find((c) => c.nombre === NOMBRE_AHORRO) ?? null,
    todas: lista.filter((c) => c.tipo === 'ahorro')
  };
}

/** Saldo al cierre de `fecha`. Sin ancla (captura o saldo manual) o antes de historial_desde: sin datos. */
export function saldoEn(fecha, { movimientos = [], saldos = [], historialDesde = null } = {}) {
  const dia = String(fecha ?? '').slice(0, 10);
  if (!dia || (historialDesde && dia < historialDesde)) return { saldo: null, sinDatos: true };
  const anclas = saldos
    .filter((s) => String(s.fecha).slice(0, 10) <= dia)
    .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)) || Number(b.id ?? 0) - Number(a.id ?? 0));
  const ancla = anclas[0];
  if (!ancla) return { saldo: null, sinDatos: true };
  let saldo = Number(ancla.saldo);
  const desde = String(ancla.fecha).slice(0, 10);
  for (const m of movimientos) {
    const f = String(m.fecha).slice(0, 10);
    if (f <= desde || f > dia) continue;
    saldo += m.tipo === 'retiro' ? -Math.abs(Number(m.monto)) : Number(m.monto);
  }
  return { saldo, sinDatos: false };
}

export function cierreMesAnterior(hoy) {
  const [anio, mes] = String(hoy).slice(0, 10).split('-').map(Number);
  const y = mes === 1 ? anio - 1 : anio;
  const m = mes === 1 ? 12 : mes - 1;
  const dias = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(dias).padStart(2, '0')}`;
}

/** { saldo, variacion, rendimiento, sinDatos }. Rendimiento = variación − depósitos + retiros del mes. */
export function resumenPeriodo(hoy, ctx) {
  const actual = saldoEn(hoy, ctx);
  const previo = saldoEn(cierreMesAnterior(hoy), ctx);
  if (actual.sinDatos || previo.sinDatos) {
    return { saldo: actual.sinDatos ? null : actual.saldo, variacion: null, rendimiento: null, sinDatos: true };
  }
  const variacion = actual.saldo - previo.saldo;
  const inicio = `${String(hoy).slice(0, 7)}-01`;
  let depositos = 0;
  let retiros = 0;
  for (const m of ctx.movimientos) {
    const f = String(m.fecha).slice(0, 10);
    if (f < inicio || f > hoy) continue;
    if (m.tipo === 'deposito') depositos += Math.abs(Number(m.monto));
    if (m.tipo === 'retiro') retiros += Math.abs(Number(m.monto));
  }
  return { saldo: actual.saldo, variacion, rendimiento: variacion - depositos + retiros, sinDatos: false };
}

/** Diferencia entre un saldo nuevo y lo calculado. null si es la primera ancla o si no hay diferencia. */
export function deltaAncla(fecha, saldoNuevo, ctx) {
  const calc = saldoEn(fecha, ctx);
  if (calc.sinDatos) return null;
  const delta = Math.round(Number(saldoNuevo) - calc.saldo);
  return delta === 0 ? null : delta;
}

export function serieSaldo(desde, hasta, ctx) {
  if (!desde) return [];
  const fechas = new Set([hasta]);
  for (const s of ctx.saldos) {
    const f = String(s.fecha).slice(0, 10);
    if (f >= desde && f <= hasta) fechas.add(f);
  }
  for (const m of ctx.movimientos) {
    const f = String(m.fecha).slice(0, 10);
    if (f >= desde && f <= hasta) fechas.add(f);
  }
  const puntos = [];
  for (const fecha of [...fechas].sort()) {
    const r = saldoEn(fecha, { ...ctx, historialDesde: desde });
    if (!r.sinDatos) puntos.push({ fecha, saldo: Math.round(r.saldo) });
  }
  return puntos;
}

async function datosDe(cuentaId) {
  const query = await consulta();
  const [movimientos] = await query(
    'SELECT id, fecha, monto, tipo FROM movimientos_ahorro WHERE cuenta_id = ? ORDER BY fecha, id',
    [cuentaId]
  );
  const [saldos] = await query(
    'SELECT id, fecha, saldo, origen, archivo, nota FROM saldos_ahorro WHERE cuenta_id = ? ORDER BY fecha, id',
    [cuentaId]
  );
  return {
    movimientos: movimientos.map((m) => ({ ...m, id: Number(m.id), monto: Number(m.monto) })),
    saldos: saldos.map((s) => ({ ...s, id: Number(s.id), saldo: Number(s.saldo) }))
  };
}

function redondear(n) {
  return n === null || n === undefined ? null : Math.round(Number(n));
}

export async function resumenAhorros(hoy = fechaHoySantiago()) {
  const { todas, disponible } = await cuentasAhorro();
  const cuentas = [];
  for (const cuenta of todas) {
    const datos = await datosDe(cuenta.id);
    const ctx = { ...datos, historialDesde: cuenta.historial_desde };
    const r = resumenPeriodo(hoy, ctx);
    cuentas.push({
      id: cuenta.id,
      nombre: cuenta.nombre_mostrar || cuenta.nombre,
      tipo: cuenta.tipo,
      institucion: cuenta.banco ?? null,
      historial_desde: cuenta.historial_desde,
      saldo: redondear(r.saldo),
      sin_datos: r.saldo === null,
      variacion: redondear(r.variacion),
      rendimiento: redondear(r.rendimiento),
      historial: serieSaldo(cuenta.historial_desde, hoy, ctx)
    });
  }
  const conSaldo = cuentas.filter((c) => c.saldo !== null);
  const saldo = conSaldo.length > 0 ? conSaldo.reduce((s, c) => s + c.saldo, 0) : null;
  const conVariacion = cuentas.filter((c) => c.variacion !== null);
  const variacion = conVariacion.length > 0 ? conVariacion.reduce((s, c) => s + c.variacion, 0) : null;
  const conRendimiento = cuentas.filter((c) => c.rendimiento !== null);
  const rendimiento = conRendimiento.length > 0 ? conRendimiento.reduce((s, c) => s + c.rendimiento, 0) : null;
  const historialDesde = cuentas.map((c) => c.historial_desde).filter(Boolean).sort()[0] ?? null;
  const query = await consulta();
  const [capturas] = await query(
    'SELECT id, cuenta_id, tipo, fecha, nota FROM capturas_ahorro ORDER BY fecha DESC, id DESC LIMIT 60'
  );
  const [movs] = await query(
    `SELECT id, cuenta_id, fecha, monto, tipo, movimiento_id, nota FROM movimientos_ahorro ORDER BY fecha DESC, id DESC LIMIT 40`
  );
  const [saldos] = await query(
    `SELECT id, cuenta_id, fecha, saldo, origen, nota, CASE WHEN archivo IS NULL OR archivo = '' THEN 0 ELSE 1 END AS tiene_archivo
     FROM saldos_ahorro ORDER BY fecha DESC, id DESC LIMIT 40`
  );
  return {
    cuentas,
    saldo,
    sin_datos: saldo === null,
    variacion,
    rendimiento,
    historial_desde: historialDesde,
    historial: cuentas[0]?.historial ?? [],
    disponible: disponible ? { id: disponible.id, nombre: disponible.nombre_mostrar || disponible.nombre } : null,
    capturas: capturas.map((c) => ({ id: Number(c.id), cuenta_id: Number(c.cuenta_id), tipo: c.tipo, fecha: String(c.fecha).slice(0, 10), nota: c.nota ?? null })),
    movimientos: movs.map((m) => ({
      id: Number(m.id), cuenta_id: Number(m.cuenta_id), fecha: String(m.fecha).slice(0, 10),
      monto: Number(m.monto), tipo: m.tipo, movimiento_id: m.movimiento_id ? Number(m.movimiento_id) : null, nota: m.nota ?? null
    })),
    saldos: saldos.map((s) => ({
      id: Number(s.id), cuenta_id: Number(s.cuenta_id), fecha: String(s.fecha).slice(0, 10),
      saldo: Number(s.saldo), origen: s.origen, nota: s.nota ?? null, tiene_archivo: Number(s.tiene_archivo) === 1
    }))
  };
}

/** Lo que el plan de ahorro usa como saldo real de la meta. */
export async function resumenParaPlan(hoy = fechaHoySantiago()) {
  const r = await resumenAhorros(hoy);
  return { saldo: r.saldo, variacion: r.variacion, rendimiento: r.rendimiento, sinDatos: r.sin_datos };
}

function validarArchivo(archivo) {
  const ext = String(archivo?.ext ?? '').toLowerCase();
  if (!EXTENSIONES.includes(ext)) throw fallo('Solo se aceptan imágenes (jpg, jpeg, png)');
  if (!archivo?.buffer || archivo.buffer.length === 0) throw fallo('El archivo está vacío');
  if (archivo.buffer.length > MAX_BYTES) throw fallo('El archivo pasa de 15 MB', 413);
  return ext;
}

async function guardarArchivo(buffer, ext, fecha) {
  const [anio, mes] = String(fecha).slice(0, 10).split('-');
  const dir = path.join(rutaRaiz(), 'finanzas', 'ahorros', anio, mes);
  await fs.mkdir(dir, { recursive: true });
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  const nombre = `captura_${hash.slice(0, 16)}${ext}`;
  const absoluta = path.join(dir, nombre);
  try {
    await fs.writeFile(absoluta, buffer, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return { hash, relativa: `finanzas/ahorros/${anio}/${mes}/${nombre}` };
}

async function leerParseo(archivo, fechaSubida) {
  const ext = validarArchivo(archivo);
  let lectura;
  try {
    lectura = await leerImagenDetallada(archivo.buffer);
  } catch (error) {
    throw fallo(error.code === 'OCR_TIMEOUT' ? 'El OCR tardó demasiado: intenta con otra captura' : 'No pude leer la captura', 422);
  }
  const alias = await aliasActivos();
  const parseo = parsearTextoMercadoPago(lectura.texto, {
    fechaSubida, aliasReserva: alias.reserva, aliasTitular: alias.titular, confianza: lectura.confianza
  });
  return { ext, parseo, alias };
}

function filaPublica(fila) {
  return {
    fecha: fila.fecha,
    hora: fila.hora,
    nombre: fila.nombre,
    subtitulo: fila.subtitulo,
    monto: fila.monto,
    clase: fila.clase,
    etiqueta: fila.etiqueta,
    segura: Boolean(fila.segura) && !fila.duplicada,
    duplicada: Boolean(fila.duplicada)
  };
}

/** Lee la captura y no guarda nada. */
export async function previsualizarCaptura(archivo, fechaSubida = fechaHoySantiago()) {
  const { parseo } = await leerParseo(archivo, fechaSubida);
  const query = await consulta();
  const [existentes] = await query('SELECT huella FROM movimientos WHERE huella IS NOT NULL');
  const huellas = new Set(existentes.map((f) => f.huella));
  const filas = parseo.filas.map((fila) => {
    const duplicada = Boolean(fila.duplicada) || (fila.huella && huellas.has(fila.huella));
    return filaPublica({ ...fila, duplicada, segura: fila.segura && !duplicada });
  });
  const cuota = filas.find((f) => f.clase === 'cuota_mp' && f.segura && !f.duplicada);
  const compra = cuota ? await compraMercadoPago(cuota.monto) : null;
  return {
    tipo: parseo.tipo,
    fecha: fechaSubida,
    saldo_reserva: parseo.saldoReserva,
    saldos_dia: parseo.saldosDia,
    filas,
    duplicadas: filas.filter((f) => f.duplicada).length,
    inseguras: filas.filter((f) => !f.segura && !f.duplicada).length,
    cuota_nueva: Boolean(cuota) && !compra
  };
}

async function compraMercadoPago(monto) {
  const compras = (await listarCompras()).filter((c) => normalizar(c.acreedor) === 'mercado pago' && !c.terminada);
  const delMonto = compras.filter((c) => Math.round(Number(c.monto_cuota)) === Math.round(Math.abs(Number(monto))));
  if (delMonto.length === 1) return delMonto[0];
  if (compras.length === 1) return compras[0];
  return null;
}

async function anotarRendimiento(q, cuentaId, fecha, delta) {
  if (delta === null || delta === 0) return;
  await q(
    `INSERT INTO movimientos_ahorro (cuenta_id, fecha, monto, tipo, nota, creado) VALUES (?, ?, ?, 'rendimiento', ?, ?)`,
    [cuentaId, fecha, delta, 'Diferencia al corregir el saldo', Date.now()]
  );
}

async function insertarSaldo(q, { cuentaId, fecha, saldo, origen, archivo, hash, nota }) {
  const datos = await datosDe(cuentaId);
  const cuenta = (await cuentasAhorro()).todas.find((c) => c.id === cuentaId);
  const delta = deltaAncla(fecha, saldo, { ...datos, historialDesde: cuenta?.historial_desde ?? null });
  await anotarRendimiento(q, cuentaId, fecha, delta);
  const r = await q(
    `INSERT INTO saldos_ahorro (cuenta_id, fecha, saldo, origen, archivo, hash, nota, creado) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [cuentaId, fecha, saldo, origen, archivo ?? null, hash ?? null, nota ?? null, Date.now()]
  );
  return r.insertId;
}

async function crearMovimientoDisponible(q, { cuenta, destinoId, fecha, hora, descripcion, monto, tipo, tipoMovimiento, categoriaId, huella, estado, archivo }) {
  const r = await q(
    `INSERT INTO movimientos
       (cuenta_id, cuenta_destino_id, fecha, descripcion, monto, tipo, tipo_movimiento, categoria_id, hora, huella, estado_calce, importado_de)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [cuenta, destinoId ?? null, fecha, descripcion, Math.abs(Number(monto)), tipo, tipoMovimiento, categoriaId ?? null, hora ?? null, huella ?? null, estado ?? null, archivo ?? null]
  );
  return r.insertId;
}

async function crearMovimientoAhorro(q, { cuentaId, fecha, monto, tipo, movimientoId, nota }) {
  const r = await q(
    `INSERT INTO movimientos_ahorro (cuenta_id, fecha, monto, tipo, movimiento_id, nota, creado) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [cuentaId, fecha, Math.abs(Number(monto)), tipo, movimientoId ?? null, nota ?? null, Date.now()]
  );
  return r.insertId;
}

function descripcionDe(fila) {
  const sub = fila.subtitulo ? fila.subtitulo.replace(/\b\w/g, (l) => l.toUpperCase()) : null;
  return [sub, fila.nombre].filter(Boolean).join(' · ').slice(0, 255) || 'Movimiento Mercado Pago';
}

/**
 * Guarda la captura ya confirmada. `decision` ({ crear_cuota, cuotas_faltan }) vale para un «Pago de cuota» de Mercado Pago
 * que todavía no tiene pago por partes.
 */
export async function confirmarCaptura(archivo, { fechaSubida = fechaHoySantiago(), decision = {} } = {}) {
  const { ext, parseo } = await leerParseo(archivo, fechaSubida);
  const { hash, relativa } = await guardarArchivo(archivo.buffer, ext, fechaSubida);
  const query = await consulta();
  const [repetida] = await query('SELECT id FROM capturas_ahorro WHERE hash = ?', [hash]);
  if (repetida.length > 0) throw fallo('Esa captura ya está guardada', 409);

  const { disponible, ahorro } = await cuentasAhorro();
  if (!disponible || !ahorro) throw fallo('Faltan las cuentas de Mercado Pago', 409);
  const ahora = Date.now();

  if (parseo.tipo === 'reserva') {
    if (parseo.saldoReserva === null) throw fallo('No pude leer el saldo de la reserva', 422);
    let capturaId;
    let saldoId;
    await enTransaccion(async (q) => {
      const cap = await q(
        `INSERT INTO capturas_ahorro (cuenta_id, tipo, fecha, archivo, hash, creado) VALUES (?, 'reserva', ?, ?, ?, ?)`,
        [ahorro.id, fechaSubida, relativa, hash, ahora]
      );
      capturaId = cap.insertId;
      saldoId = await insertarSaldo(q, {
        cuentaId: ahorro.id, fecha: fechaSubida, saldo: parseo.saldoReserva, origen: 'captura', archivo: relativa, hash, nota: null
      });
    });
    return { ok: true, tipo: 'reserva', captura: { id: Number(capturaId), cuenta_id: ahorro.id, tipo: 'reserva', fecha: fechaSubida }, saldo_id: Number(saldoId), guardadas: 0, duplicadas: 0, en_espera: 0 };
  }

  const [existentes] = await query('SELECT huella FROM movimientos WHERE huella IS NOT NULL');
  const huellas = new Set(existentes.map((f) => f.huella));
  const firmes = [];
  const inseguras = [];
  let duplicadas = 0;
  for (const fila of parseo.filas) {
    if (fila.huella && (fila.duplicada || huellas.has(fila.huella))) {
      duplicadas += 1;
      continue;
    }
    if (fila.segura && fila.fecha && fila.hora && fila.nombre && fila.monto !== null) firmes.push(fila);
    else inseguras.push(fila);
    if (fila.huella) huellas.add(fila.huella);
  }

  let capturaId;
  let enEspera = 0;
  await enTransaccion(async (q) => {
    const cap = await q(
      `INSERT INTO capturas_ahorro (cuenta_id, tipo, fecha, archivo, hash, nota, creado) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [disponible.id, parseo.tipo === 'movimientos' ? 'movimientos' : 'desconocido', fechaSubida, relativa, hash, parseo.tipo === 'desconocido' ? 'No reconocí la pantalla' : null, ahora]
    );
    capturaId = cap.insertId;
    for (const saldo of parseo.saldosDia) {
      const [hay] = [await q('SELECT id FROM saldos_dia WHERE cuenta_id = ? AND fecha = ? AND etiqueta = ?', [disponible.id, saldo.fecha, saldo.etiqueta])].map((r) => r.filas);
      if (hay.length > 0) {
        await q('UPDATE saldos_dia SET saldo = ?, captura_id = ? WHERE id = ?', [saldo.saldo, capturaId, hay[0].id]);
      } else {
        await q(
          'INSERT INTO saldos_dia (cuenta_id, fecha, saldo, etiqueta, captura_id, creado) VALUES (?, ?, ?, ?, ?, ?)',
          [disponible.id, saldo.fecha, saldo.saldo, saldo.etiqueta, capturaId, ahora]
        );
      }
    }
  });

  let guardadas = 0;
  for (const fila of firmes) {
    const hecha = await aplicarFila(fila, { disponible, ahorro, archivo: relativa, decision });
    if (hecha === 'guardada') guardadas += 1;
    else if (hecha === 'espera') enEspera += 1;
    else if (hecha === 'duplicada') duplicadas += 1;
  }

  if (inseguras.length > 0 || parseo.tipo === 'desconocido') {
    const [carga] = await query(
      `INSERT INTO cargas (origen, estado, creada, actualizada, recordatorio) VALUES ('captura', 'en_espera', ?, ?, 0)`,
      [ahora, ahora]
    );
    const cargaId = Number(carga.insertId);
    let orden = 0;
    const pendientes = inseguras.length > 0 ? inseguras : [{ fecha: fechaSubida, hora: null, nombre: 'Captura', subtitulo: null, monto: 0, clase: 'desconocido' }];
    for (const fila of pendientes) {
      orden += 1;
      const categoria = fila.clase === 'gasto' ? await categoriaPorReglas(fila.nombre) : null;
      await query(
        `INSERT INTO movimientos_en_espera
           (carga_id, orden, fecha, monto, tipo, descripcion, categoria_id, categoria_nombre, cuenta_id, cuenta_nombre, archivo, estado, motivo_codigo, motivo, datos, preguntado)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', 'ocr_inseguro', ?, ?, 0)`,
        [
          cargaId, orden, fila.fecha || fechaSubida, Math.abs(Number(fila.monto ?? 0)), Number(fila.monto) < 0 ? 'cargo' : 'abono',
          descripcionDe(fila), categoria?.id ?? null, categoria?.nombre ?? null, disponible.id, disponible.nombre, relativa,
          'El OCR no leyó esta fila con seguridad',
          JSON.stringify({ clase: fila.clase, hora: fila.hora, nombre: fila.nombre, subtitulo: fila.subtitulo, huella: fila.huella ?? null })
        ]
      );
      enEspera += 1;
    }
  }

  try {
    await (await import('./traspasos.js')).detectarTraspasos();
  } catch (error) {
    console.error('Error al buscar traspasos:', error.code ?? error.name);
  }

  return {
    ok: true,
    tipo: parseo.tipo,
    captura: { id: Number(capturaId), cuenta_id: disponible.id, tipo: parseo.tipo === 'movimientos' ? 'movimientos' : 'desconocido', fecha: fechaSubida },
    guardadas,
    duplicadas,
    en_espera: enEspera
  };
}

async function aplicarFila(fila, { disponible, ahorro, archivo, decision }) {
  const query = await consulta();
  const huella = fila.huella || huellaFila(fila);
  if (huella) {
    const [hay] = await query('SELECT id FROM movimientos WHERE huella = ?', [huella]);
    if (hay.length > 0) return 'duplicada';
  }
  const desc = descripcionDe(fila);
  const monto = Math.abs(Number(fila.monto));
  if (fila.clase === 'deposito_ahorro' || fila.clase === 'retiro_ahorro') {
    const esDeposito = fila.clase === 'deposito_ahorro';
    await enTransaccion(async (q) => {
      const id = await crearMovimientoDisponible(q, {
        cuenta: disponible.id, destinoId: esDeposito ? ahorro.id : null, fecha: fila.fecha, hora: fila.hora, descripcion: desc,
        monto, tipo: esDeposito ? 'cargo' : 'abono', tipoMovimiento: 'transferencia_propia', huella, archivo
      });
      await crearMovimientoAhorro(q, {
        cuentaId: ahorro.id, fecha: fila.fecha, monto, tipo: esDeposito ? 'deposito' : 'retiro', movimientoId: id, nota: null
      });
    });
    return 'guardada';
  }
  if (fila.clase === 'traspaso') {
    await crearMovimientoDisponible(queryDirecto(query), {
      cuenta: disponible.id, fecha: fila.fecha, hora: fila.hora, descripcion: desc, monto,
      tipo: Number(fila.monto) < 0 ? 'cargo' : 'abono',
      tipoMovimiento: Number(fila.monto) < 0 ? 'compra' : 'ingreso',
      huella, estado: 'pendiente', archivo
    });
    return 'guardada';
  }
  if (fila.clase === 'cuota_mp') {
    const compra = await compraMercadoPago(monto);
    if (compra) {
      const numero = Number(compra.cuotas_pagadas) + 1;
      const r = await registrarPagoCuota({
        compraId: compra.id, numero, monto, cuentaId: disponible.id, fecha: fila.fecha,
        descripcion: `Cuota ${numero}/${compra.total_cuotas} ${compra.alias} (${compra.acreedor})`, archivoRespaldo: archivo
      });
      if (huella) await query('UPDATE movimientos SET huella = ?, hora = ? WHERE id = ?', [huella, fila.hora, r.movimientoId]);
      return 'guardada';
    }
    const faltan = Number(decision?.cuotas_faltan);
    if (decision?.crear_cuota && Number.isInteger(faltan) && faltan >= 1) {
      const creada = await crearCompra({
        alias: 'Créditos Mercado Pago', acreedor: 'Mercado Pago', montoCuota: monto, totalCuotas: faltan, cuotasPagadas: 0, fechaInicio: fila.fecha
      });
      if (!creada.ok) throw fallo(creada.error);
      const r = await registrarPagoCuota({
        compraId: creada.id, numero: 1, monto, cuentaId: disponible.id, fecha: fila.fecha,
        descripcion: `Cuota 1/${faltan} Créditos Mercado Pago (Mercado Pago)`, archivoRespaldo: archivo
      });
      if (huella) await query('UPDATE movimientos SET huella = ?, hora = ? WHERE id = ?', [huella, fila.hora, r.movimientoId]);
      return 'guardada';
    }
    const [carga] = await query(
      `INSERT INTO cargas (origen, estado, creada, actualizada, recordatorio) VALUES ('captura', 'en_espera', ?, ?, 0)`,
      [Date.now(), Date.now()]
    );
    await query(
      `INSERT INTO movimientos_en_espera
         (carga_id, orden, fecha, monto, tipo, descripcion, cuenta_id, cuenta_nombre, archivo, estado, motivo_codigo, motivo, datos, preguntado)
       VALUES (?, 1, ?, ?, 'cargo', ?, ?, ?, ?, 'pendiente', 'cuota_mp', ?, ?, 0)`,
      [carga.insertId, fila.fecha, monto, desc, disponible.id, disponible.nombre, archivo,
        'Pago de cuota de Mercado Pago sin un pago por partes', JSON.stringify({ clase: 'cuota_mp', hora: fila.hora, nombre: fila.nombre, huella })]
    );
    return 'espera';
  }
  const categoria = fila.clase === 'gasto' ? await categoriaPorReglas(fila.nombre) : null;
  const esGasto = fila.clase !== 'ingreso';
  await crearMovimientoDisponible(queryDirecto(query), {
    cuenta: disponible.id, fecha: fila.fecha, hora: fila.hora, descripcion: desc, monto,
    tipo: esGasto ? 'cargo' : 'abono', tipoMovimiento: esGasto ? 'compra' : 'ingreso',
    categoriaId: categoria?.id ?? null, huella, archivo
  });
  return 'guardada';
}

/** Adapta query() de la app al { insertId } que usan las funciones de alta. */
function queryDirecto(query) {
  return async (sql, params) => {
    const [r] = await query(sql, params);
    if (Array.isArray(r)) return { filas: r, insertId: null };
    return { filas: [], insertId: r.insertId ?? null };
  };
}

/** Lo que /pendientes acepta de una fila que el OCR no leyó seguro, o de un pago de cuota sin alta. */
export async function aceptarFilaEnEspera(espera, { cuotasFaltan = null } = {}) {
  let datos = espera.datos;
  if (typeof datos === 'string') {
    try { datos = JSON.parse(datos); } catch { datos = {}; }
  }
  datos = datos ?? {};
  const { disponible, ahorro } = await cuentasAhorro();
  if (!disponible || !ahorro) return { ok: false, motivo: 'sin_cuenta' };
  const fila = {
    fecha: String(espera.fecha).slice(0, 10),
    hora: datos.hora ?? null,
    nombre: datos.nombre || espera.descripcion,
    subtitulo: datos.subtitulo ?? null,
    monto: espera.tipo === 'cargo' ? -Math.abs(Number(espera.monto)) : Math.abs(Number(espera.monto)),
    clase: datos.clase || (espera.tipo === 'cargo' ? 'gasto' : 'ingreso'),
    huella: datos.huella ?? null,
    segura: true
  };
  if (fila.clase === 'cuota_mp' && cuotasFaltan) {
    const hecha = await aplicarFila(fila, { disponible, ahorro, archivo: espera.archivo, decision: { crear_cuota: true, cuotas_faltan: Number(cuotasFaltan) } });
    return hecha === 'guardada' || hecha === 'duplicada' ? { ok: true } : { ok: false, motivo: 'faltan_cuotas' };
  }
  if (fila.clase === 'cuota_mp') {
    const compra = await compraMercadoPago(espera.monto);
    if (!compra) return { ok: false, motivo: 'faltan_cuotas' };
  }
  if (datos.como_gasto) fila.clase = 'gasto';
  const hecha = await aplicarFila(fila, { disponible, ahorro, archivo: espera.archivo, decision: {} });
  if (hecha === 'espera') return { ok: false, motivo: 'faltan_cuotas' };
  try {
    await (await import('./traspasos.js')).detectarTraspasos();
  } catch (error) {
    console.error('Error al buscar traspasos:', error.code ?? error.name);
  }
  return { ok: true };
}

export async function crearSaldoManual({ cuentaId = null, fecha, saldo, nota = null } = {}) {
  const { ahorro } = await cuentasAhorro();
  const id = cuentaId ? Number(cuentaId) : ahorro?.id;
  if (!id) throw fallo('No encontré la cuenta de ahorro', 404);
  const cuenta = (await cuentasAhorro()).todas.find((c) => c.id === id);
  if (!cuenta) throw fallo('Esa cuenta no es de ahorro', 404);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha ?? ''))) throw fallo('fecha debe ser AAAA-MM-DD');
  const monto = Number(saldo);
  if (!Number.isFinite(monto) || monto < 0) throw fallo('El saldo debe ser un número de 0 o más');
  let saldoId;
  await enTransaccion(async (q) => {
    saldoId = await insertarSaldo(q, { cuentaId: id, fecha, saldo: monto, origen: 'manual', nota: nota ? String(nota).slice(0, 300) : null });
  });
  return Number(saldoId);
}

export async function actualizarSaldo(id, cambios) {
  const query = await consulta();
  const [filas] = await query('SELECT * FROM saldos_ahorro WHERE id = ?', [id]);
  if (filas.length === 0) throw fallo('No encontré ese saldo', 404);
  const fecha = cambios.fecha ?? String(filas[0].fecha).slice(0, 10);
  const saldo = cambios.saldo === undefined ? Number(filas[0].saldo) : Number(cambios.saldo);
  const nota = cambios.nota === undefined ? filas[0].nota : (cambios.nota ? String(cambios.nota).slice(0, 300) : null);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha))) throw fallo('fecha debe ser AAAA-MM-DD');
  if (!Number.isFinite(saldo) || saldo < 0) throw fallo('El saldo debe ser un número de 0 o más');
  await query('UPDATE saldos_ahorro SET fecha = ?, saldo = ?, nota = ? WHERE id = ?', [fecha, saldo, nota, id]);
  return Number(id);
}

export async function borrarSaldo(id) {
  const query = await consulta();
  const [filas] = await query('SELECT archivo FROM saldos_ahorro WHERE id = ?', [id]);
  if (filas.length === 0) throw fallo('No encontré ese saldo', 404);
  await query('DELETE FROM saldos_ahorro WHERE id = ?', [id]);
  return { ok: true, id: Number(id) };
}

export async function actualizarMovimientoAhorro(id, cambios) {
  const query = await consulta();
  const [filas] = await query('SELECT * FROM movimientos_ahorro WHERE id = ?', [id]);
  if (filas.length === 0) throw fallo('No encontré ese movimiento de ahorro', 404);
  const fecha = cambios.fecha ?? String(filas[0].fecha).slice(0, 10);
  const monto = cambios.monto === undefined ? Number(filas[0].monto) : Number(cambios.monto);
  const tipo = cambios.tipo ?? filas[0].tipo;
  const nota = cambios.nota === undefined ? filas[0].nota : (cambios.nota ? String(cambios.nota).slice(0, 300) : null);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha))) throw fallo('fecha debe ser AAAA-MM-DD');
  if (!Number.isFinite(monto)) throw fallo('El monto no es válido');
  if (!['deposito', 'retiro', 'rendimiento'].includes(tipo)) throw fallo('tipo debe ser deposito, retiro o rendimiento');
  await query('UPDATE movimientos_ahorro SET fecha = ?, monto = ?, tipo = ?, nota = ? WHERE id = ?', [fecha, monto, tipo, nota, id]);
  return Number(id);
}

export async function borrarMovimientoAhorro(id) {
  const query = await consulta();
  const [r] = await query('DELETE FROM movimientos_ahorro WHERE id = ?', [id]);
  if (!(r.affectedRows > 0 || r.cambios > 0)) throw fallo('No encontré ese movimiento de ahorro', 404);
  return { ok: true, id: Number(id) };
}

export function rutaAbsolutaCaptura(relativa) {
  if (!relativa || String(relativa).includes('..')) return null;
  const abs = path.resolve(rutaRaiz(), relativa);
  const base = path.resolve(rutaRaiz(), 'finanzas', 'ahorros');
  return dentroDe(base, abs) ? abs : null;
}

export async function archivoDeCaptura(cuentaId, id) {
  const query = await consulta();
  const [capturas] = await query('SELECT * FROM capturas_ahorro WHERE id = ? AND cuenta_id = ?', [id, cuentaId]);
  const fila = capturas[0] ?? null;
  if (!fila) {
    const [saldos] = await query('SELECT * FROM saldos_ahorro WHERE id = ? AND cuenta_id = ? AND archivo IS NOT NULL', [id, cuentaId]);
    if (saldos.length === 0) return null;
    return { archivo: saldos[0].archivo, id: Number(saldos[0].id) };
  }
  return { archivo: fila.archivo, id: Number(fila.id) };
}

export async function fechaUltimaCaptura() {
  const query = await consulta();
  const [filas] = await query('SELECT MAX(fecha) AS fecha FROM capturas_ahorro');
  return filas[0]?.fecha ? String(filas[0].fecha).slice(0, 10) : null;
}

export async function recordarCapturaSiToca(hoy = fechaHoySantiago()) {
  const ultima = await fechaUltimaCaptura();
  const query = await consulta();
  const [pref] = await query(`SELECT valor FROM preferencias WHERE clave = 'recordatorio_captura'`);
  const { ahorro } = await cuentasAhorro();
  const base = ultima ?? ahorro?.historial_desde ?? null;
  const marca = ultima ?? 'ninguna';
  if (!base || pref[0]?.valor === marca) return null;
  const dias = Math.round((Date.parse(`${hoy}T00:00:00Z`) - Date.parse(`${base}T00:00:00Z`)) / 86400000);
  if (dias <= 30) return null;
  const { motorDB } = await import('./db.js');
  const sql = motorDB === 'sqlite'
    ? `INSERT INTO preferencias (clave, valor) VALUES ('recordatorio_captura', ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor`
    : `INSERT INTO preferencias (clave, valor) VALUES ('recordatorio_captura', ?) ON DUPLICATE KEY UPDATE valor = VALUES(valor)`;
  await query(sql, [marca]);
  return { ultima, dias };
}
