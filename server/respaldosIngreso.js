/**
 * Respaldos de ingresos: liquidaciones de sueldo, comprobantes de abono y capturas de la app del banco, con lo que se pudo leer de cada uno (tipo, fecha,
 * monto líquido, emisor, período) y, si existe, el ingreso (movimiento) al que corresponden. Lo usan la API (/respaldos-ingreso, /ingresos), el bot de
 * Telegram (un archivo con «sueldo», «liquidación» o «abono») y el plan de ahorro (usar el último sueldo como ingreso base).
 *
 * - La lectura es local y sin Gemini: texto del PDF, o OCR local (ocr.js) para imágenes. Lo que no salga seguro queda vacío para completarlo a mano. El
 *   texto leído nunca se guarda ni se registra.
 * - Privacidad: el RUT se guarda enmascarado (12.***.***-9) y de cualquier cuenta solo los últimos 4 dígitos.
 * - Un ingreso nunca se crea solo: se propone ligar uno existente (mismo monto, fecha a ±3 días) o crearlo, y lo decide el usuario.
 * - Capturas: valen como respaldo solo si el abono es del mes actual (America/Santiago); para meses cerrados el respaldo es la cartola.
 * - El archivo va en Storage/respaldos_ingreso/AAAA/MM/ y se identifica por su hash (no se guarda dos veces el mismo).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { rutaRaiz, nombreSeguro, dentroDe } from './storage.js';
import { fechaHoySantiago } from './telegram/fechas.js';
import { enmascararTexto, enmascararRut } from './api/mascara.js';
import { extraerTextoPDF, buscarUltimos4, fechaPlausible } from './cartolas.js';
import { insertarMovimiento } from './movimientosDominio.js';
import { nombreDeMes, fechaDMA } from './cartolaAdelantada.js';

export const TIPOS = ['sueldo', 'abono', 'otro'];
export const EXTENSIONES = ['.pdf', '.jpg', '.jpeg', '.png'];
export const EXT_IMAGEN = ['.jpg', '.jpeg', '.png'];
export const MAX_BYTES = 15 * 1024 * 1024;
export const AVISO_CAPTURA = 'Sube la captura antes de fin de mes.';
export const CARPETA = 'respaldos_ingreso';

const MIME = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };

async function consulta() {
  return (await import('./db.js')).query;
}

function fallo(causa, estado = 400, extra = {}) {
  return Object.assign(new Error(causa), { paso: 'respaldos_ingreso', estado, codigoApp: 'VALIDACION', esValidacion: true, ...extra });
}

export const esImagen = (ext) => EXT_IMAGEN.includes(String(ext ?? '').toLowerCase());

// ---------------------------------------------------------------------------
// Interpretación del texto (funciones puras)
// ---------------------------------------------------------------------------

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const sinTildes = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const RUT = /\b\d{1,2}\.?\d{3}\.?\d{3}-[\dkK]\b/;
const MONTO = /\$?\s*(\d{1,3}(?:\.\d{3})+|\d{4,9})(?![\d.]*\d)/g;

/** Todas las fechas de un texto en AAAA-MM-DD: 29/11/2026, 29-11-26, «29 de noviembre de 2026», «29 nov 2026» */
export function fechasEnTexto(texto, anioActual = new Date().getFullYear()) {
  const salida = [];
  const t = sinTildes(texto).toLowerCase();
  for (const m of t.matchAll(/(?<!\d)(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4}|\d{2})(?!\d)/g)) {
    const f = `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    if (fechaPlausible(f, anioActual)) salida.push({ fecha: f, indice: m.index });
  }
  for (const m of t.matchAll(/(?<!\d)(\d{1,2})\s+(?:de\s+)?(ene|feb|mar|abr|may|jun|jul|ago|sep|set|oct|nov|dic)[a-z]*\.?\s+(?:de\s+|del\s+)?(\d{4})/g)) {
    const mes = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'].indexOf(m[2] === 'set' ? 'sep' : m[2]) + 1;
    const f = `${m[3]}-${String(mes).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    if (fechaPlausible(f, anioActual)) salida.push({ fecha: f, indice: m.index });
  }
  return salida.sort((a, b) => a.indice - b.indice).map(x => x.fecha);
}

/** Montos (pesos enteros) de una línea */
function montosEnLinea(linea) {
  const salida = [];
  for (const m of String(linea ?? '').matchAll(MONTO)) {
    const n = Number(m[1].replace(/\./g, ''));
    if (n >= 1000 && n <= 99_999_999) salida.push(n);
  }
  return salida;
}

/** Busca el monto en las líneas que traen alguna de las palabras (o en la siguiente); si hay más de un monto distinto, no es seguro: null */
function montoPorPalabras(lineas, palabras) {
  const candidatos = new Set();
  lineas.forEach((linea, i) => {
    if (!palabras.test(sinTildes(linea).toLowerCase())) return;
    const propios = montosEnLinea(linea);
    for (const n of (propios.length > 0 ? propios : montosEnLinea(lineas[i + 1]))) candidatos.add(n);
  });
  return candidatos.size === 1 ? [...candidatos][0] : null;
}

function valorTrasPalabra(lineas, palabras, largo = 80) {
  for (const linea of lineas) {
    const m = palabras.exec(sinTildes(linea));
    if (!m) continue;
    const limpio = linea.slice(m.index + m[0].length).replace(RUT, '').replace(/^[\s:.\-–]+/, '').replace(/\s{2,}.*$/, '').trim();
    if (limpio.length >= 3 && !/^\d/.test(limpio)) return limpio.slice(0, largo);
  }
  return null;
}

/** Período AAAA-MM de una liquidación: «Período: noviembre 2026», «mes de noviembre de 2026» o «11/2026» */
export function periodoEnTexto(texto) {
  const t = sinTildes(texto).toLowerCase();
  let m = new RegExp(`(?:periodo|remuneracion(?:es)?\\s+del?\\s+mes|mes\\s+de)[^\\n]{0,25}?(${MESES.map(sinTildes).join('|')})\\s+(?:de\\s+|del\\s+)?(\\d{4})`).exec(t);
  if (m) return `${m[2]}-${String(MESES.map(sinTildes).indexOf(m[1]) + 1).padStart(2, '0')}`;
  m = /(?:periodo|remuneracion(?:es)?\s+del?\s+mes)[^\n]{0,25}?(\d{1,2})[/\-](\d{4})/.exec(t);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 12) return `${m[2]}-${m[1].padStart(2, '0')}`;
  return null;
}

/**
 * Lo que dice el texto de un respaldo de ingreso: { tipo, fecha, monto, emisor, periodo, rut, ultimos4_cuenta }, con null en lo que no salga seguro.
 * `tipoSugerido` (de lo que escribió el usuario) manda sobre lo que se deduzca del texto.
 */
export function interpretarTexto(texto, { tipoSugerido = null, anioActual = new Date().getFullYear() } = {}) {
  const original = String(texto ?? '');
  const lineas = original.split('\n').map(l => l.trim()).filter(Boolean);
  const plano = sinTildes(original).toLowerCase();

  let tipo = tipoSugerido && TIPOS.includes(tipoSugerido) ? tipoSugerido : null;
  if (!tipo) {
    if (/liquidacion\s+de\s+(sueldo|remuneraci)|haberes|descuentos\s+legales|liquido\s+a\s+pagar|alcance\s+liquido|sueldo\s+base/.test(plano)) tipo = 'sueldo';
    else if (/transferencia\s+recibida|abono|deposito|comprobante\s+de\s+transferencia|has\s+recibido|te\s+transfirio/.test(plano)) tipo = 'abono';
  }

  const monto = tipo === 'sueldo'
    ? montoPorPalabras(lineas, /liquido\s*(a\s*pagar|de\s*pago|pagado)?|alcance\s+liquido|total\s+liquido|sueldo\s+liquido/)
    : montoPorPalabras(lineas, /\bmonto\b|abono|importe|valor\s+transferido|total\s+transferido|has\s+recibido/);

  // La fecha: la de la línea que habla de fecha o de pago y, si no, la primera del texto
  const todas = fechasEnTexto(original, anioActual);
  const lineaFecha = lineas.find(l => /fecha|pagad|pago|abono|transferencia/.test(sinTildes(l).toLowerCase()) && fechasEnTexto(l, anioActual).length > 0);
  const fecha = (lineaFecha ? fechasEnTexto(lineaFecha, anioActual)[0] : null) ?? todas[0] ?? null;

  const emisor = tipo === 'sueldo'
    ? valorTrasPalabra(lineas, /(?:empleador|razon\s+social|empresa)\s*[:\-]?/i)
    : valorTrasPalabra(lineas, /(?:remitente|ordenante|origen|transferencia\s+de|de)\s*:/i);

  const rutHallado = RUT.exec(original)?.[0] ?? null;
  const cuenta = buscarUltimos4(original).find(u => u.tipo === 'cuenta')?.digitos ?? null;

  return {
    tipo,
    fecha,
    monto,
    emisor: emisor ? enmascararTexto(emisor) : null,
    periodo: tipo === 'sueldo' ? periodoEnTexto(original) : null,
    rut: rutHallado ? enmascararRut(rutHallado) : null,
    ultimos4_cuenta: cuenta
  };
}

/** Capturas (imágenes): solo valen si el abono es del mes actual. { ok } o { ok: false, mensaje } */
export function revisarCaptura({ ext, fecha }, hoy = fechaHoySantiago()) {
  if (!esImagen(ext) || !fecha) return { ok: true };
  if (String(fecha).slice(0, 7) >= hoy.slice(0, 7)) return { ok: true };
  return { ok: false, mensaje: `Este abono es de ${nombreDeMes(String(fecha).slice(0, 7))}. Para meses cerrados el respaldo es la cartola` };
}

/** Días entre dos fechas AAAA-MM-DD */
export function diasEntre(desde, hasta) {
  return Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86400000);
}

// ---------------------------------------------------------------------------
// Lectura del archivo
// ---------------------------------------------------------------------------

/**
 * Lee un archivo: { fuente: 'pdf' | 'ocr' | 'ninguna', causa?, ...interpretarTexto }. Nada se manda a Gemini. Si el OCR no está disponible (o el PDF no tiene
 * texto) no falla: devuelve todo vacío para completarlo a mano.
 */
export async function leerArchivo({ buffer, ext }, { tipoSugerido = null } = {}) {
  const vacio = { tipo: tipoSugerido, fecha: null, monto: null, emisor: null, periodo: null, rut: null, ultimos4_cuenta: null };
  try {
    let texto = '';
    let fuente = 'pdf';
    if (esImagen(ext)) {
      const { leerTextoDeImagen } = await import('./ocr.js');
      texto = await leerTextoDeImagen(buffer);
      fuente = 'ocr';
    } else {
      texto = await extraerTextoPDF(buffer);
    }
    if (String(texto).replace(/\s/g, '').length < 20) return { ...vacio, fuente: 'ninguna', causa: 'el archivo no tiene texto que se pueda leer' };
    return { ...interpretarTexto(texto, { tipoSugerido }), fuente };
  } catch (error) {
    // El detalle no incluye el texto leído
    return { ...vacio, fuente: 'ninguna', causa: esImagen(ext) ? 'no pude leer la imagen con el OCR local' : 'no pude leer el PDF' };
  }
}

// ---------------------------------------------------------------------------
// Base de datos y archivos
// ---------------------------------------------------------------------------

const fechaValida = (f) => /^\d{4}-\d{2}-\d{2}$/.test(String(f ?? '')) && !Number.isNaN(Date.parse(`${f}T00:00:00Z`));

export function publico(r) {
  const ext = path.extname(String(r.nombre_original ?? r.archivo ?? '')).toLowerCase();
  return {
    id: Number(r.id),
    tipo: r.tipo,
    fecha: r.fecha ?? null,
    monto: r.monto === null || r.monto === undefined ? null : Number(r.monto),
    emisor: enmascararTexto(r.emisor ?? null),
    periodo: r.periodo ?? null,
    descripcion: enmascararTexto(r.descripcion ?? null),
    cuenta_id: r.cuenta_id === null || r.cuenta_id === undefined ? null : Number(r.cuenta_id),
    movimiento_id: r.movimiento_id === null || r.movimiento_id === undefined ? null : Number(r.movimiento_id),
    nombre: enmascararTexto(r.nombre_original ?? null),
    mime: r.mime ?? MIME[ext] ?? null,
    es_imagen: esImagen(ext),
    rut: r.rut ?? null,
    ultimos4_cuenta: r.ultimos4_cuenta ?? null,
    origen: r.origen,
    creado: new Date(Number(r.creado)).toISOString(),
    archivo_url: `/respaldos-ingreso/${Number(r.id)}/archivo`
  };
}

/** Guarda el archivo en respaldos_ingreso/AAAA/MM/ (por la fecha del respaldo). Devuelve la ruta relativa a la raíz. */
async function guardarArchivo(buffer, nombre, fecha) {
  const [anio, mes] = String(fecha ?? fechaHoySantiago()).split('-');
  const base = path.join(rutaRaiz(), CARPETA);
  const carpeta = path.join(base, anio, mes);
  await fs.mkdir(carpeta, { recursive: true });
  let nombreFinal = nombreSeguro(nombre);
  for (let intento = 0; ; intento++) {
    const destino = path.join(carpeta, nombreFinal);
    if (!dentroDe(base, destino)) throw new Error('la ruta queda fuera del almacenamiento');
    try {
      await fs.writeFile(destino, buffer, { flag: 'wx', mode: 0o600 });
      return `${CARPETA}/${anio}/${mes}/${nombreFinal}`;
    } catch (error) {
      if (error.code !== 'EEXIST' || intento >= 5) throw error;
      const ext = path.extname(nombreFinal);
      nombreFinal = `${nombreFinal.slice(0, nombreFinal.length - ext.length)}-${crypto.randomBytes(3).toString('hex')}${ext}`;
    }
  }
}

/** Ruta absoluta de un archivo guardado (solo dentro de respaldos_ingreso/) */
export function rutaAbsoluta(relativa) {
  const base = path.join(rutaRaiz(), CARPETA);
  const absoluta = path.resolve(rutaRaiz(), String(relativa ?? ''));
  return dentroDe(base, absoluta) ? absoluta : null;
}

export async function obtener(id) {
  const query = await consulta();
  const [filas] = await query('SELECT * FROM respaldos_ingreso WHERE id = ?', [id]);
  return filas[0] ?? null;
}

export async function listar({ tipo = null, anio = null } = {}) {
  const query = await consulta();
  const condiciones = [];
  const parametros = [];
  if (tipo) {
    condiciones.push('tipo = ?');
    parametros.push(tipo);
  }
  if (anio) {
    condiciones.push('fecha >= ? AND fecha <= ?');
    parametros.push(`${anio}-01-01`, `${anio}-12-31`);
  }
  const [filas] = await query(
    `SELECT * FROM respaldos_ingreso ${condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : ''} ORDER BY COALESCE(fecha, '0000-00-00') DESC, id DESC`,
    parametros
  );
  return filas;
}

/** Ingresos ya registrados (abonos) con el mismo monto y fecha a ±3 días, que todavía no tienen respaldo */
export async function buscarIngresosCercanos({ monto, fecha }, { margenDias = 3 } = {}) {
  if (!monto || !fechaValida(fecha)) return [];
  const query = await consulta();
  const ms = Date.parse(`${fecha}T00:00:00Z`);
  const desde = new Date(ms - margenDias * 86400000).toISOString().slice(0, 10);
  const hasta = new Date(ms + margenDias * 86400000).toISOString().slice(0, 10);
  const [filas] = await query(
    `SELECT m.id, m.fecha, m.monto, m.descripcion, m.cuenta_id FROM movimientos m
     WHERE m.tipo = 'abono' AND m.monto = ? AND m.fecha >= ? AND m.fecha <= ?
       AND m.id NOT IN (SELECT movimiento_id FROM respaldos_ingreso WHERE movimiento_id IS NOT NULL)
     ORDER BY m.fecha`,
    [monto, desde, hasta]
  );
  return filas.map(f => ({ id: Number(f.id), fecha: String(f.fecha).slice(0, 10), monto: Number(f.monto), descripcion: enmascararTexto(f.descripcion), cuenta_id: f.cuenta_id ? Number(f.cuenta_id) : null }));
}

/**
 * Valida y normaliza los datos de un respaldo. `datos`: { tipo, fecha, monto, emisor, periodo, descripcion, cuenta_id }. Con `completo` exige tipo, fecha y monto.
 */
export function validarDatos(datos, { completo = true } = {}) {
  const d = datos ?? {};
  const salida = {};
  if (d.tipo !== undefined && d.tipo !== null && d.tipo !== '') {
    if (!TIPOS.includes(d.tipo)) throw fallo(`tipo debe ser uno de: ${TIPOS.join(', ')}`);
    salida.tipo = d.tipo;
  }
  if (d.fecha !== undefined && d.fecha !== null && d.fecha !== '') {
    if (!fechaValida(d.fecha)) throw fallo('fecha debe ser AAAA-MM-DD');
    salida.fecha = d.fecha;
  }
  if (d.monto !== undefined && d.monto !== null && d.monto !== '') {
    // Pesos enteros: «1.200.000», «$ 1200000» o un número
    const n = typeof d.monto === 'number' ? d.monto : Number(String(d.monto).replace(/[^\d]/g, ''));
    if (!Number.isFinite(n) || n <= 0) throw fallo('monto debe ser un número mayor que 0');
    salida.monto = Math.round(n);
  }
  if (d.periodo !== undefined && d.periodo !== null && d.periodo !== '') {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(d.periodo))) throw fallo('periodo debe ser AAAA-MM');
    salida.periodo = d.periodo;
  }
  for (const [campo, max] of [['emisor', 150], ['descripcion', 300]]) {
    if (d[campo] !== undefined && d[campo] !== null) {
      const t = enmascararTexto(String(d[campo]).replace(/\s+/g, ' ').trim());
      if (t.length > max) throw fallo(`${campo} es demasiado largo (máximo ${max} caracteres)`);
      salida[campo] = t || null;
    }
  }
  if (d.cuenta_id !== undefined && d.cuenta_id !== null && d.cuenta_id !== '') {
    const n = Number(d.cuenta_id);
    if (!Number.isInteger(n) || n <= 0) throw fallo('cuenta_id debe ser el id de una cuenta');
    salida.cuenta_id = n;
  }
  if (completo) {
    if (!salida.tipo) throw fallo('Falta el tipo (sueldo, abono u otro)');
    if (!salida.fecha) throw fallo('Falta la fecha: complétala a mano');
    if (!salida.monto) throw fallo('Falta el monto líquido: complétalo a mano');
  }
  return salida;
}

/**
 * Guarda un respaldo. `archivo`: { buffer, ext, nombre }. `datos`: lo confirmado o editado; lo que falte se completa con lo detectado. Opciones:
 *   ligar_movimiento_id  liga a un ingreso ya registrado      crear_ingreso + cuenta_id  crea el ingreso (solo si se pide)
 * Devuelve { respaldo, aviso? } o lanza con estado 409 (repetido) o 422 (una captura de un mes cerrado).
 */
export async function crear({ archivo, datos = {}, origen = 'app', ligar_movimiento_id: ligar = null, crear_ingreso: crearIngreso = false }, { hoy = fechaHoySantiago() } = {}) {
  const ext = String(archivo.ext ?? path.extname(archivo.nombre ?? '')).toLowerCase();
  if (!EXTENSIONES.includes(ext)) throw fallo('Solo se aceptan PDF e imágenes (pdf, jpg, jpeg, png)');
  if (archivo.buffer.length > MAX_BYTES) throw fallo('El archivo pasa de 15 MB', 413);
  const hash = crypto.createHash('sha256').update(archivo.buffer).digest('hex');
  const existente = await buscarPorHash(hash);
  if (existente) throw fallo(`Ese archivo ya está guardado como respaldo #${existente.id}`, 409, { existente_id: Number(existente.id) });

  const leido = await leerArchivo({ buffer: archivo.buffer, ext }, { tipoSugerido: datos.tipo ?? null });
  const mezcla = { ...Object.fromEntries(Object.entries(leido).filter(([k, v]) => ['tipo', 'fecha', 'monto', 'emisor', 'periodo'].includes(k) && v)), ...datos };
  const v = validarDatos(mezcla);

  if (!ligar) {
    const r = revisarCaptura({ ext, fecha: v.fecha }, hoy);
    if (!r.ok) {
      const cercanos = await buscarIngresosCercanos({ monto: v.monto, fecha: v.fecha });
      throw fallo(r.mensaje, 422, { cercanos });
    }
  }
  if (ligar) await verificarIngreso(Number(ligar));

  const ruta = await guardarArchivo(archivo.buffer, archivo.nombre ?? `respaldo${ext}`, v.fecha);
  const query = await consulta();
  let movimientoId = ligar ? Number(ligar) : null;
  try {
    const [r] = await query(
      `INSERT INTO respaldos_ingreso (tipo, fecha, monto, emisor, periodo, descripcion, cuenta_id, archivo, nombre_original, hash, mime, movimiento_id, rut, ultimos4_cuenta, origen, creado)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [v.tipo, v.fecha, v.monto, v.emisor ?? null, v.periodo ?? (v.tipo === 'sueldo' ? null : null), v.descripcion ?? null, v.cuenta_id ?? null, ruta,
        enmascararTexto(String(archivo.nombre ?? '').slice(0, 150)) || null, hash, MIME[ext], movimientoId, leido.rut ?? null, leido.ultimos4_cuenta ?? null, origen, Date.now()]
    );
    const id = Number(r.insertId);
    if (crearIngreso && !movimientoId) movimientoId = await crearIngresoDe(id, v.cuenta_id);
    const aviso = esImagen(ext) ? AVISO_CAPTURA : null;
    return { respaldo: await obtener(id), aviso, detectado: leido };
  } catch (error) {
    await fs.rm(rutaAbsoluta(ruta) ?? '', { force: true }).catch(() => {});
    throw error;
  }
}

export async function buscarPorHash(hash) {
  const query = await consulta();
  const [filas] = await query('SELECT id FROM respaldos_ingreso WHERE hash = ?', [hash]);
  return filas[0] ?? null;
}

async function verificarIngreso(movimientoId) {
  if (!Number.isInteger(movimientoId) || movimientoId <= 0) throw fallo('movimiento_id debe ser el id de un movimiento');
  const query = await consulta();
  const [filas] = await query(`SELECT id, tipo FROM movimientos WHERE id = ?`, [movimientoId]);
  if (!filas[0]) throw fallo('No encontré ese movimiento', 404);
  if (filas[0].tipo !== 'abono') throw fallo('Ese movimiento no es un ingreso', 409);
}

/** Crea el ingreso del respaldo con la misma función de dominio del bot y lo liga. Solo se llama si el usuario lo pidió. */
export async function crearIngresoDe(respaldoId, cuentaId = null) {
  const r = await obtener(respaldoId);
  if (!r) throw fallo('No encontré ese respaldo', 404);
  if (r.movimiento_id) throw fallo('Ese respaldo ya está ligado a un ingreso', 409);
  const cuenta = Number(cuentaId ?? r.cuenta_id);
  if (!Number.isInteger(cuenta) || cuenta <= 0) throw fallo('Para crear el ingreso elige la cuenta donde cayó');
  if (!r.fecha || !r.monto) throw fallo('Faltan la fecha o el monto para crear el ingreso');
  const descripcion = `${r.tipo === 'sueldo' ? 'Sueldo' : 'Abono'}${r.emisor ? ` ${r.emisor}` : ''}`.slice(0, 200);
  const movimientoId = await insertarMovimiento({
    cuenta_id: cuenta, fecha: r.fecha, descripcion, monto: Number(r.monto), tipo: 'abono', tipo_movimiento: 'ingreso', categoria_id: null
  });
  const query = await consulta();
  await query('UPDATE respaldos_ingreso SET movimiento_id = ?, cuenta_id = ? WHERE id = ?', [movimientoId, cuenta, respaldoId]);
  return movimientoId;
}

export async function ligarAIngreso(respaldoId, movimientoId) {
  await verificarIngreso(Number(movimientoId));
  const query = await consulta();
  const [usado] = await query('SELECT id FROM respaldos_ingreso WHERE movimiento_id = ? AND id <> ?', [movimientoId, respaldoId]);
  if (usado.length > 0) throw fallo('Ese ingreso ya tiene otro respaldo', 409);
  await query('UPDATE respaldos_ingreso SET movimiento_id = ? WHERE id = ?', [movimientoId, respaldoId]);
}

/** PATCH: tipo, fecha, monto, emisor, periodo, descripcion, cuenta_id y movimiento_id (null para desligar) */
export async function actualizar(id, cuerpo) {
  const actual = await obtener(id);
  if (!actual) throw fallo('No encontré ese respaldo', 404);
  const v = validarDatos(cuerpo, { completo: false });
  const campos = { ...v };
  for (const campo of ['emisor', 'periodo', 'descripcion', 'cuenta_id']) {
    if (cuerpo?.[campo] === null || cuerpo?.[campo] === '') campos[campo] = null;
  }
  if (cuerpo?.movimiento_id === null) campos.movimiento_id = null;
  else if (cuerpo?.movimiento_id !== undefined) {
    await ligarAIngreso(id, Number(cuerpo.movimiento_id));
    delete campos.movimiento_id;
  }
  if (campos.fecha && esImagen(path.extname(String(actual.archivo)))) {
    const r = revisarCaptura({ ext: path.extname(String(actual.archivo)), fecha: campos.fecha });
    if (!r.ok && !(campos.movimiento_id ?? actual.movimiento_id)) throw fallo(r.mensaje, 422);
  }
  const columnas = Object.keys(campos);
  if (columnas.length === 0 && cuerpo?.movimiento_id === undefined) throw fallo('No mandaste ningún cambio válido');
  if (columnas.length > 0) {
    const query = await consulta();
    await query(`UPDATE respaldos_ingreso SET ${columnas.map(c => `${c} = ?`).join(', ')} WHERE id = ?`, [...columnas.map(c => campos[c]), id]);
  }
  return obtener(id);
}

/** Borra el registro y también el archivo */
export async function borrar(id) {
  const r = await obtener(id);
  if (!r) throw fallo('No encontré ese respaldo', 404);
  const query = await consulta();
  await query('DELETE FROM respaldos_ingreso WHERE id = ?', [id]);
  const ruta = rutaAbsoluta(r.archivo);
  if (ruta) await fs.rm(ruta, { force: true }).catch(() => {});
  return { ok: true, id };
}

// ---------------------------------------------------------------------------
// Último sueldo y último abono
// ---------------------------------------------------------------------------

async function ultimoDe(tipo, hoy) {
  const query = await consulta();
  const [filas] = await query(
    `SELECT * FROM respaldos_ingreso WHERE tipo = ? AND fecha IS NOT NULL AND monto IS NOT NULL ORDER BY fecha DESC, id DESC LIMIT 1`, [tipo]
  );
  const r = filas[0];
  if (!r) return null;
  return {
    respaldo_id: Number(r.id),
    monto: Number(r.monto),
    fecha: r.fecha,
    emisor: enmascararTexto(r.emisor ?? null),
    periodo: r.periodo ?? null,
    hace_dias: Math.max(0, diasEntre(r.fecha, hoy)),
    archivo_url: `/respaldos-ingreso/${Number(r.id)}/archivo`
  };
}

/** { sueldo, abono } con el último de cada uno (null si no hay) */
export async function ultimos(hoy = fechaHoySantiago()) {
  return { sueldo: await ultimoDe('sueldo', hoy), abono: await ultimoDe('abono', hoy) };
}

/** «hace 3 días» */
export function textoHace(dias) {
  if (dias <= 0) return 'hoy';
  return `hace ${dias} ${dias === 1 ? 'día' : 'días'}`;
}

/** La pregunta del plan cuando el mes no tiene ingresos pero hay un último sueldo */
export function preguntaIngresoBase(sueldo) {
  return `¿Usar tu último sueldo ($${Math.round(sueldo.monto).toLocaleString('es-CL')} del ${fechaDMA(sueldo.fecha)}) como ingreso base?`;
}

/**
 * El último sueldo se ofrece como ingreso base si no hay cuenta principal, o si el abono (o el respaldo) quedó en la principal.
 * Sin cuenta ni movimiento ligado no se considera que haya llegado a la principal.
 */
export async function sueldoSirveDeBase(sueldo) {
  if (!sueldo) return false;
  const { cuentaPrincipal } = await import('./cuentasTarjetas.js');
  const principal = await cuentaPrincipal();
  if (!principal) return true;
  const query = await consulta();
  const [filas] = await query('SELECT cuenta_id, movimiento_id FROM respaldos_ingreso WHERE id = ?', [sueldo.respaldo_id]);
  const r = filas[0];
  if (!r) return false;
  if (r.movimiento_id) {
    const [movs] = await query('SELECT cuenta_id FROM movimientos WHERE id = ?', [r.movimiento_id]);
    return Number(movs[0]?.cuenta_id) === Number(principal.id);
  }
  return Number(r.cuenta_id) === Number(principal.id);
}

/** Fija el ingreso base del plan con el último sueldo. Devuelve el sueldo usado o null si no hay o no llegó a la principal. */
export async function usarUltimoSueldoComoBase() {
  const { sueldo } = await ultimos();
  if (!sueldo || !(await sueldoSirveDeBase(sueldo))) return null;
  const { cargarPlan, guardarPlan } = await import('./planAhorro.js');
  const plan = await cargarPlan();
  await guardarPlan({ ...plan, ingreso_base: sueldo.monto });
  return sueldo;
}

/**
 * Cuando llega una cartola: los respaldos sin ingreso ligado se ligan al abono que calce (mismo monto, fecha ±3 días), sin duplicar nada. Nunca lanza.
 */
export async function ligarConMovimientos(registrados = []) {
  try {
    const query = await consulta();
    let ligados = 0;
    for (const m of registrados.filter(x => x.tipo === 'abono')) {
      const [candidatos] = await query(
        `SELECT id, fecha FROM respaldos_ingreso WHERE movimiento_id IS NULL AND monto = ? ORDER BY id`, [Math.round(Number(m.monto))]
      );
      const calza = candidatos.find(c => c.fecha && Math.abs(diasEntre(String(c.fecha).slice(0, 10), String(m.fecha).slice(0, 10))) <= 3);
      if (!calza) continue;
      await query('UPDATE respaldos_ingreso SET movimiento_id = ? WHERE id = ? AND movimiento_id IS NULL', [m.id, calza.id]);
      ligados++;
    }
    return ligados;
  } catch (error) {
    console.error('Error al ligar respaldos de ingreso:', error.code ?? error.name);
    return 0;
  }
}
