/**
 * Cargas: archivos y texto que se suben desde la app (o llegan por Telegram) para analizarse en segundo plano. Cada movimiento detectado queda «en espera»
 * (tabla movimientos_en_espera) hasta que el bot lo resuelve en Telegram, uno por uno. Aquí está todo lo de la base de datos y el ciclo de la carga:
 *
 *   subiendo -> en_cola -> analizando -> en_espera -> resolviendo -> terminada      (o cancelada / error)
 *
 * Primero se suben y guardan todos los archivos y solo después empieza el análisis, en segundo plano y en cola (ver «Subir primero, analizar después»). Nada se guarda
 * como movimiento hasta que alguien lo acepta (aceptarMovimiento).
 */

import { analizarLote } from './analizarLote.js';
import { calcularHashBuffer } from '../cartolas.js';
import { describirError } from '../telegram/errores.js';
import { guardarBuffer } from '../storage.js';
import { insertarMovimiento } from '../movimientosDominio.js';
import { resolverTipos } from '../tiposMovimiento.js';
import { tipoMovimientoDeCartola } from '../reglasCartola.js';
import { registrarCuotasDeCartola } from '../cuotasDeCartola.js';
import { registrarArchivoDeCarga, marcarOrigen } from './archivoDeCarga.js';
import { registrarPagoCuota, obtenerCompra, fijarCuotasPagadas } from '../cuotas.js';
import { evaluarNumeroCuota } from '../telegram/terceros.js';

export const EXTENSIONES_CARGA = ['.pdf', '.jpg', '.jpeg', '.png'];
// 30 archivos por carga, de hasta 15 MB cada uno y 300 MB en total: cada archivo llega en su propia petición (en memoria solo uno a la vez) y se guarda en disco enseguida;
// el análisis lee de a dos archivos del disco, así que el servidor (PM2 reinicia a los 500 MB) no necesita tener la carga entera en memoria.
export const MAX_ARCHIVOS = 30;
export const MAX_BYTES_ARCHIVO = 15 * 1024 * 1024;
export const MAX_BYTES_CARGA = 300 * 1024 * 1024;
export const MAX_TEXTO = 500;

async function consulta() {
  return (await import('../db.js')).query;
}

const json = (valor) => JSON.stringify(valor ?? null);
const leer = (texto, defecto) => {
  try {
    return texto ? JSON.parse(texto) : defecto;
  } catch {
    return defecto;
  }
};

// En memoria: cargas que se están analizando y las que se pidió cancelar
const analizando = new Set();
const canceladas = new Set();

// Ganchos del bot (para no importar Telegram desde aquí): se avisa al terminar el análisis y se cancela lo que esté en curso en el chat
let alTerminarAnalisis = null;
let cancelarEnChat = null;
export const registrarAlTerminar = (fn) => { alTerminarAnalisis = fn; };
export const registrarCancelador = (fn) => { cancelarEnChat = fn; };

function filaCarga(f) {
  const resumen = leer(f.resumen, null);
  return {
    id: Number(f.id),
    origen: f.origen,
    estado: f.estado,
    creada: Number(f.creada),
    actualizada: Number(f.actualizada),
    texto: f.texto ?? null,
    archivos: leer(f.archivos, []),
    resumen,
    error: f.error_paso ? { paso: f.error_paso, causa: f.error_causa } : null,
    recordatorio: Number(f.recordatorio) === 1,
    ultimo_recordatorio: f.ultimo_recordatorio ?? null,
    aviso: f.aviso_message_id ? { chat_id: Number(f.aviso_chat_id), message_id: Number(f.aviso_message_id) } : null
  };
}

export function filaEspera(f) {
  return {
    id: Number(f.id),
    carga_id: f.carga_id === null || f.carga_id === undefined ? null : Number(f.carga_id),
    orden: Number(f.orden ?? 0),
    fecha: f.fecha,
    monto: Number(f.monto),
    tipo: f.tipo,
    descripcion: f.descripcion ?? '',
    categoria_id: f.categoria_id === null || f.categoria_id === undefined ? null : Number(f.categoria_id),
    categoria: f.categoria_nombre ?? null,
    cuenta_id: f.cuenta_id === null || f.cuenta_id === undefined ? null : Number(f.cuenta_id),
    cuenta: f.cuenta_nombre ?? null,
    cuota: f.cuota_actual ? { numero: Number(f.cuota_actual), total: Number(f.cuota_total) } : null,
    compra_cuota_id: f.compra_cuota_id === null || f.compra_cuota_id === undefined ? null : Number(f.compra_cuota_id),
    archivo: f.archivo ?? null,
    estado: f.estado,
    movimiento_id: f.movimiento_id === null || f.movimiento_id === undefined ? null : Number(f.movimiento_id),
    motivo_codigo: f.motivo_codigo ?? null,
    motivo: f.motivo ?? null,
    vence: f.vence ?? null,
    datos: parseDatos(f.datos),
    pospuesto: Number(f.preguntado) === 1
  };
}

function parseDatos(valor) {
  if (!valor) return null;
  if (typeof valor === 'object') return valor;
  try { return JSON.parse(valor); } catch { return null; }
}

// ---------------------------------------------------------------------------
// Consulta
// ---------------------------------------------------------------------------

export async function listarCargas(limite = 30) {
  const query = await consulta();
  const [filas] = await query('SELECT * FROM cargas ORDER BY id DESC LIMIT ?', [Math.min(100, Math.max(1, limite))]);
  const [conteos] = await query(
    `SELECT carga_id, estado, COUNT(*) AS n FROM movimientos_en_espera WHERE carga_id IS NOT NULL GROUP BY carga_id, estado`
  );
  const porCarga = new Map();
  for (const c of conteos) {
    const m = porCarga.get(Number(c.carga_id)) ?? {};
    m[c.estado] = Number(c.n);
    porCarga.set(Number(c.carga_id), m);
  }
  return filas.map(f => ({ ...filaCarga(f), movimientos: porCarga.get(Number(f.id)) ?? {} }));
}

export async function obtenerCarga(id) {
  const query = await consulta();
  const [filas] = await query('SELECT * FROM cargas WHERE id = ?', [id]);
  if (!filas[0]) return null;
  const [movs] = await query('SELECT * FROM movimientos_en_espera WHERE carga_id = ? ORDER BY orden, id', [id]);
  return { ...filaCarga(filas[0]), movimientos: movs.map(filaEspera) };
}

/** Cargas con movimientos pendientes (sin contar los pospuestos hasta su vencimiento), de la más antigua a la más nueva */
export async function cargasEnEspera() {
  const query = await consulta();
  const [filas] = await query(
    `SELECT c.*, (SELECT COUNT(*) FROM movimientos_en_espera m WHERE m.carga_id = c.id AND m.estado = 'pendiente' AND m.preguntado <> 1) AS pendientes
     FROM cargas c WHERE c.estado IN ('en_espera', 'resolviendo') ORDER BY c.id`
  );
  return filas.filter(f => Number(f.pendientes) > 0).map(f => ({ ...filaCarga(f), pendientes: Number(f.pendientes) }));
}

export async function movimientosPendientes(cargaId) {
  const query = await consulta();
  const [filas] = await query(
    `SELECT * FROM movimientos_en_espera WHERE carga_id = ? AND estado = 'pendiente' AND preguntado <> 1 ORDER BY orden, id`, [cargaId]
  );
  return filas.map(filaEspera);
}

export async function obtenerEspera(id) {
  const query = await consulta();
  const [filas] = await query('SELECT * FROM movimientos_en_espera WHERE id = ?', [id]);
  return filas[0] ? filaEspera(filas[0]) : null;
}

/** ¿Hay cargas esperando turno o analizándose? */
export const hayCargaAnalizando = () => analizando.size > 0;

// ---------------------------------------------------------------------------
// Subir primero, analizar después
// ---------------------------------------------------------------------------
//
// Una carga tiene dos fases:
//   1. SUBIR: abrirCarga() crea la carga («subiendo») y cada archivo se manda aparte con recibirArchivo(): queda guardado en el servidor (Storage/archivos/) y anotado como
//      «recibido», con su hash SHA-256. Cada archivo tiene su propio estado, así la app muestra el progreso por archivo.
//   2. ANALIZAR: cuando están todos recibidos, iniciarAnalisis() la pone en la cola. El análisis corre en el servidor, en segundo plano y de a pocos archivos a la vez; cerrar la
//      página no corta nada. Al terminar queda en «Revisar en espera» y el bot avisa por Telegram.
// Un reinicio del servidor no pierde nada: reanudarCargas() vuelve a poner en la cola lo que estaba analizándose.

/** El único cerrojo por carga: dos archivos que llegan a la vez no se pisan al anotarse */
const cerrojos = new Map();
function conCerrojo(id, fn) {
  const previo = cerrojos.get(id) ?? Promise.resolve();
  const actual = previo.then(fn, fn);
  const cola = actual.catch(() => {});
  cerrojos.set(id, cola);
  cola.then(() => { if (cerrojos.get(id) === cola) cerrojos.delete(id); });
  return actual;
}

const errorDeCarga = (mensaje, estado = 400) => Object.assign(new Error(mensaje), { paso: 'cargas', estado, esValidacion: true });

async function leerArchivosDeCarga(id) {
  const query = await consulta();
  const [filas] = await query('SELECT archivos, estado, texto FROM cargas WHERE id = ?', [id]);
  if (!filas[0]) return null;
  return { archivos: leer(filas[0].archivos, []), estado: filas[0].estado, texto: filas[0].texto ?? '' };
}

async function guardarArchivosDeCarga(id, archivos) {
  const query = await consulta();
  await query('UPDATE cargas SET archivos = ?, actualizada = ? WHERE id = ?', [json(archivos), Date.now(), id]);
}

/** Abre una carga para ir subiéndole archivos (estado «subiendo»). */
export async function abrirCarga({ origen = 'app', texto = '' } = {}) {
  const query = await consulta();
  const ahora = Date.now();
  const [r] = await query(
    `INSERT INTO cargas (origen, estado, creada, actualizada, texto, archivos) VALUES (?, 'subiendo', ?, ?, ?, '[]')`,
    [origen, ahora, ahora, texto ? String(texto).slice(0, MAX_TEXTO) : null]
  );
  return obtenerCarga(Number(r.insertId));
}

/**
 * Guarda un archivo de la carga en el servidor y lo anota como «recibido». Un archivo que se vuelve a mandar con el mismo nombre y el mismo contenido (por ejemplo tras un
 * corte de red) no se duplica. Devuelve la entrada del archivo: { nombre, estado: 'recibido', bytes, hash }.
 */
export async function recibirArchivo(id, { nombre, buffer, ext }) {
  const nombreLimpio = String(nombre ?? '').replace(/[\\/]/g, '_').slice(0, 120);
  if (!EXTENSIONES_CARGA.includes(String(ext ?? '').toLowerCase())) throw errorDeCarga(`${nombreLimpio}: solo se aceptan PDF e imágenes (${EXTENSIONES_CARGA.join(', ')})`);
  if (!buffer?.length) throw errorDeCarga(`${nombreLimpio}: el archivo llegó vacío`);
  if (buffer.length > MAX_BYTES_ARCHIVO) throw errorDeCarga(`${nombreLimpio}: pasa de ${MAX_BYTES_ARCHIVO / 1024 / 1024} MB`, 413);
  const hash = calcularHashBuffer(buffer);
  return conCerrojo(id, async () => {
    const actual = await leerArchivosDeCarga(id);
    if (!actual) throw errorDeCarga('No encontré esa carga', 404);
    if (actual.estado !== 'subiendo') throw errorDeCarga('Esta carga ya no recibe archivos (ya empezó el análisis)', 409);
    const repetido = actual.archivos.find(a => a.nombre === nombreLimpio && a.hash === hash);
    if (repetido) return { nombre: repetido.nombre, estado: repetido.estado, bytes: repetido.bytes, hash: repetido.hash };
    if (actual.archivos.length >= MAX_ARCHIVOS) throw errorDeCarga(`Máximo ${MAX_ARCHIVOS} archivos por carga`);
    const total = actual.archivos.reduce((s, a) => s + Number(a.bytes ?? 0), 0);
    if (total + buffer.length > MAX_BYTES_CARGA) throw errorDeCarga(`La carga pasa de ${Math.round(MAX_BYTES_CARGA / 1024 / 1024)} MB en total`, 413);
    const g = await guardarBuffer('archivos', nombreLimpio, buffer, { prefijo: `carga-${id}-` });
    const entrada = { nombre: nombreLimpio, estado: 'recibido', ruta: g.ruta, bytes: buffer.length, hash };
    await guardarArchivosDeCarga(id, [...actual.archivos, entrada]);
    return { nombre: entrada.nombre, estado: entrada.estado, bytes: entrada.bytes, hash };
  });
}

/** «Todos recibidos»: la carga entra a la cola de análisis. Devuelve la carga. Si ya estaba en cola o analizándose, no hace nada. */
export async function iniciarAnalisis(id) {
  const actual = await leerArchivosDeCarga(id);
  if (!actual) throw errorDeCarga('No encontré esa carga', 404);
  if (['en_cola', 'analizando'].includes(actual.estado)) return obtenerCarga(id);
  if (actual.estado !== 'subiendo') throw errorDeCarga(`La carga ya está ${actual.estado}`, 409);
  if (actual.archivos.length === 0 && !actual.texto) throw errorDeCarga('Manda al menos un archivo o un texto');
  const query = await consulta();
  await query(`UPDATE cargas SET estado = 'en_cola', actualizada = ? WHERE id = ?`, [Date.now(), id]);
  encolar(id);
  return obtenerCarga(id);
}

/** Crea la carga con todos sus archivos de una vez (la forma antigua: un solo envío). Devuelve la carga ya en cola. */
export async function crearCarga({ origen = 'app', texto = '', archivos = [] }) {
  const carga = await abrirCarga({ origen, texto });
  for (const a of archivos) await recibirArchivo(carga.id, a);
  return iniciarAnalisis(carga.id);
}

// La cola: una carga a la vez (dentro de ella, los archivos van de a pocos para no saturar a Gemini)
let cola = Promise.resolve();
function encolar(id) {
  analizando.add(id);
  cola = cola.then(() => ejecutarAnalisis(id)).catch(error => console.error('Error al analizar la carga:', error.code ?? error.name));
}

/** Pone en la cola de nuevo lo que estaba analizándose cuando el servidor se detuvo (se llama al arrancar) */
export async function reanudarCargas() {
  const query = await consulta();
  const [filas] = await query(`SELECT id FROM cargas WHERE estado IN ('analizando', 'en_cola') ORDER BY id`);
  for (const f of filas) {
    await query(`UPDATE cargas SET estado = 'en_cola', actualizada = ? WHERE id = ?`, [Date.now(), f.id]);
    encolar(Number(f.id));
  }
  return filas.length;
}

/**
 * Vuelve a analizar una carga con los archivos que siguen en Storage (con las reglas de ahora: duplicados solo por contenido, texto de la carga, lectura con reintento).
 * Lo que todavía esperaba en esa carga se descarta (lo que ya se aceptó se queda; la deduplicación por movimiento evita repetirlo). Devuelve la carga en cola.
 */
export async function reanalizarCarga(id) {
  const actual = await leerArchivosDeCarga(id);
  if (!actual) throw errorDeCarga('No encontré esa carga', 404);
  if (['subiendo', 'en_cola', 'analizando'].includes(actual.estado)) throw errorDeCarga(`La carga está ${actual.estado}: espera a que termine`, 409);
  const { resolverArchivo } = await import('../storage.js');
  const faltan = [];
  for (const a of actual.archivos) {
    if (!a.ruta || !(await resolverArchivo(a.ruta))) faltan.push(a.nombre);
  }
  if (actual.archivos.length === 0 || faltan.length > 0) {
    throw errorDeCarga(actual.archivos.length === 0 ? 'Esa carga no tiene archivos' : `Ya no están en el servidor: ${faltan.slice(0, 3).join(', ')}${faltan.length > 3 ? '...' : ''}`, 409);
  }
  const query = await consulta();
  await query(`UPDATE movimientos_en_espera SET estado = 'descartado', motivo = 'Carga reanalizada' WHERE carga_id = ? AND estado = 'pendiente'`, [id]);
  await guardarArchivosDeCarga(id, actual.archivos.map(a => ({ nombre: a.nombre, estado: 'recibido', ruta: a.ruta, bytes: a.bytes ?? null, hash: a.hash ?? null })));
  await query(`UPDATE cargas SET estado = 'en_cola', resumen = NULL, error_paso = NULL, error_causa = NULL, actualizada = ? WHERE id = ?`, [Date.now(), id]);
  encolar(id);
  return obtenerCarga(id);
}

async function ejecutarAnalisis(id) {
  const query = await consulta();
  try {
    const actual = await leerArchivosDeCarga(id);
    if (!actual || ['cancelada'].includes(actual.estado) || canceladas.has(id)) return;
    await query(`UPDATE cargas SET estado = 'analizando', actualizada = ? WHERE id = ?`, [Date.now(), id]);

    const { resolverArchivo } = await import('../storage.js');
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    let entradas = actual.archivos;
    const entradasPorIndice = () => entradas;
    // Los archivos se leen del disco justo cuando les toca (no están todos en memoria)
    const aAnalizar = entradas.map(a => ({
      nombre: a.nombre,
      ext: path.extname(String(a.nombre)).toLowerCase(),
      hash: a.hash ?? undefined,
      leerBuffer: async () => {
        const abs = await resolverArchivo(a.ruta);
        if (!abs) throw Object.assign(new Error('el archivo ya no está en el servidor'), { code: 'ENOENT' });
        return fs.readFile(abs);
      }
    }));

    // El estado de cada archivo se va anotando a medida que avanza (la app lo muestra)
    const anotar = (indice, campos) => conCerrojo(id, async () => {
      const lista = (await leerArchivosDeCarga(id))?.archivos ?? entradasPorIndice();
      if (!lista[indice]) return;
      lista[indice] = { ...lista[indice], ...campos };
      entradas = lista;
      await guardarArchivosDeCarga(id, lista);
    });

    const { archivos: resultados, movimientos, preguntaCuenta } = await analizarLote(aAnalizar, actual.texto ? [actual.texto] : [], {
      cancelado: () => canceladas.has(id),
      alEmpezar: (i) => anotar(i, { estado: 'analizando' }).catch(() => {}),
      alArchivo: (i, r) => anotar(i, { ...r }).catch(() => {})
    });
    if (canceladas.has(id)) return;
    // Lo que se guarda por archivo: el resultado del análisis más lo que ya traía (ruta, bytes y hash)
    // analisis_version 2: analizada con las reglas de ahora (duplicados solo por contenido, texto de la carga, lectura con reintento)
    const finales = resultados.map((r, i) => ({ ...entradas[i], ...r, ruta: entradas[i]?.ruta, bytes: entradas[i]?.bytes ?? null, hash: r.hash ?? entradas[i]?.hash ?? null, analisis_version: 2 }));

    let orden = 0;
    for (const m of movimientos) {
      await query(
        `INSERT INTO movimientos_en_espera
           (carga_id, orden, fecha, monto, tipo, descripcion, categoria_id, categoria_nombre, cuenta_id, cuenta_nombre, cuota_actual, cuota_total,
            compra_cuota_id, archivo, estado, motivo_codigo, motivo, vence)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?, ?, ?)`,
        [id, orden++, m.fecha, m.monto, m.tipo, m.descripcion, m.categoria_id, m.categoria_nombre, m.cuenta_id, m.cuenta_nombre, m.cuota_actual,
          m.cuota_total, m.compra_cuota_id, m.archivo, m.motivo_codigo, m.motivo, m.vence]
      );
    }

    const duplicados = movimientos.filter(m => m.motivo_codigo === 'duplicado').length;
    const sinVencer = movimientos.filter(m => m.motivo_codigo === 'cartola_sin_vencer').length;
    const fallidos = finales.filter(r => !['ok'].includes(r.estado));
    const resumen = { archivos: finales.map(({ ruta: _r, ...resto }) => resto), movimientos: movimientos.length, duplicados, sin_vencer: sinVencer, fallidos: fallidos.length, pregunta_cuenta: preguntaCuenta };

    let estado = movimientos.length > 0 ? 'en_espera' : 'terminada';
    let error = null;
    if (movimientos.length === 0 && finales.length > 0 && finales.every(r => r.estado !== 'ok' && r.estado !== 'ya_importada' && r.estado !== 'repetido')) {
      estado = 'error';
      error = { paso: finales[0].paso ?? 'analizar', causa: `${finales[0].nombre}: ${finales[0].causa ?? 'no se pudo leer'}` };
    }
    await query(
      'UPDATE cargas SET estado = ?, actualizada = ?, archivos = ?, resumen = ?, error_paso = ?, error_causa = ? WHERE id = ?',
      [estado, Date.now(), json(finales), json(resumen), error?.paso ?? null, error?.causa ? String(error.causa).slice(0, 300) : null, id]
    );
  } catch (error) {
    const d = describirError(error, 'analizar', 'la carga');
    await query('UPDATE cargas SET estado = ?, actualizada = ?, error_paso = ?, error_causa = ? WHERE id = ?', ['error', Date.now(), 'analizar', d.causa, id]);
  } finally {
    analizando.delete(id);
    canceladas.delete(id);
    try {
      const carga = await obtenerCarga(id);
      if (carga && ['en_espera', 'error', 'terminada'].includes(carga.estado)) await alTerminarAnalisis?.(carga);
    } catch (error) {
      console.error('Error al avisar de la carga:', error.code ?? error.name);
    }
  }
}

/**
 * Pone una cuenta a todos los movimientos de la carga que siguen sin cuenta (la pregunta única de la carga cuando el texto no calzó con una sola cuenta). Quita la pregunta.
 * Devuelve { ok, asignados }.
 */
export async function asignarCuentaACarga(cargaId, cuentaId) {
  const query = await consulta();
  const [cuentas] = await query(`SELECT id, nombre FROM cuentas WHERE id = ? AND activa = 1 AND tipo <> 'cuenta_credito'`, [cuentaId]);
  if (!cuentas[0]) throw errorDeCarga('Esa cuenta no existe o no está activa');
  const [filas] = await query(`SELECT id, tipo, categoria_id, motivo_codigo, motivo FROM movimientos_en_espera WHERE carga_id = ? AND estado = 'pendiente' AND cuenta_id IS NULL`, [cargaId]);
  let asignados = 0;
  for (const f of filas) {
    const era = f.motivo_codigo === 'sin_cuenta';
    const nuevoCodigo = era ? (f.tipo === 'cargo' && !f.categoria_id ? 'categoria_incierta' : null) : f.motivo_codigo;
    await query(
      'UPDATE movimientos_en_espera SET cuenta_id = ?, cuenta_nombre = ?, motivo_codigo = ?, motivo = ? WHERE id = ?',
      [cuentas[0].id, cuentas[0].nombre, nuevoCodigo, era ? (nuevoCodigo ? 'Categoría incierta: ninguna regla calza' : null) : (f.motivo ?? null), f.id]
    );
    asignados++;
  }
  const [c] = await query('SELECT resumen FROM cargas WHERE id = ?', [cargaId]);
  const resumen = leer(c[0]?.resumen, null);
  if (resumen?.pregunta_cuenta) {
    await query('UPDATE cargas SET resumen = ? WHERE id = ?', [json({ ...resumen, pregunta_cuenta: null }), cargaId]);
  }
  return { ok: true, asignados, cuenta: cuentas[0].nombre };
}

/** Cancela la carga: si se está analizando, detiene el análisis; deja lo que falta en espera como descartado. Usa cancelarTodo del bot si hay gancho. */
export async function cancelarCarga(id) {
  const carga = await obtenerCarga(id);
  if (!carga) throw Object.assign(new Error('No encontré esa carga'), { paso: 'cargas', estado: 404, esValidacion: true });
  if (['terminada', 'cancelada'].includes(carga.estado)) {
    throw Object.assign(new Error(`La carga ya está ${carga.estado === 'terminada' ? 'terminada' : 'cancelada'}`), { paso: 'cargas', estado: 409, esValidacion: true });
  }
  if (analizando.has(id)) canceladas.add(id);
  const query = await consulta();
  await query(`UPDATE cargas SET estado = 'cancelada', actualizada = ? WHERE id = ?`, [Date.now(), id]);
  await query(`UPDATE movimientos_en_espera SET estado = 'descartado', motivo = 'Carga cancelada' WHERE carga_id = ? AND estado = 'pendiente'`, [id]);
  await cancelarEnChat?.().catch(() => {});
  return obtenerCarga(id);
}

// ---------------------------------------------------------------------------
// Resolución de movimientos en espera
// ---------------------------------------------------------------------------

const COLUMNAS_EDITABLES = {
  categoria_id: 'categoria_id', categoria: 'categoria_nombre', cuenta_id: 'cuenta_id', cuenta: 'cuenta_nombre', monto: 'monto', descripcion: 'descripcion', fecha: 'fecha'
};

/** Cambia datos propuestos de un movimiento en espera (categoría, cuenta, monto...). Queda 'pendiente' hasta que se acepte. */
export async function editarEspera(id, cambios) {
  const columnas = Object.keys(cambios).filter(k => COLUMNAS_EDITABLES[k]);
  if (columnas.length === 0) return obtenerEspera(id);
  const query = await consulta();
  // Solo se edita lo que sigue pendiente: lo que ya se aceptó o descartó (aquí o en la app) no se toca
  await query(
    `UPDATE movimientos_en_espera SET ${columnas.map(c => `${COLUMNAS_EDITABLES[c]} = ?`).join(', ')} WHERE id = ? AND estado = 'pendiente'`,
    [...columnas.map(c => cambios[c]), id]
  );
  return obtenerEspera(id);
}

async function marcar(id, estado, extra = {}) {
  const query = await consulta();
  await query(
    'UPDATE movimientos_en_espera SET estado = ?, movimiento_id = ?, motivo = COALESCE(?, motivo) WHERE id = ?',
    [estado, extra.movimientoId ?? null, extra.motivo ?? null, id]
  );
}

export async function guardarDatosEspera(id, datos) {
  const query = await consulta();
  await query('UPDATE movimientos_en_espera SET datos = ? WHERE id = ?', [JSON.stringify(datos ?? {}), id]);
  return obtenerEspera(id);
}

export async function descartarEspera(id) {
  const m = await obtenerEspera(id);
  // Lo que ya se resolvió (en la app o en Telegram) no se vuelve a tocar
  if (m && m.estado !== 'pendiente') return null;
  if (m && ['posible_traspaso', 'traspaso_sin_par'].includes(m.motivo_codigo)) {
    await (await import('../traspasos.js')).rechazarPregunta(m);
  }
  if (m?.motivo_codigo === 'pago_cartola') {
    await (await import('../sincronizacion.js')).rechazarPagoCartola(id);
  }
  // «No es un gasto fijo»: esa glosa no se vuelve a proponer
  if (m?.motivo_codigo === 'propuesta_fijo') {
    await (await import('../gastosFijos.js')).descartarPropuestaFijo(m.datos?.clave);
  }
  // «No incluye ese gasto fijo»: esa transferencia no se vuelve a preguntar para él
  if (m?.motivo_codigo === 'pago_fijo_persona') {
    await (await import('../gastosFijos.js')).rechazarPagoFijoPersona(m);
  }
  await marcar(id, 'descartado');
  return cerrarSiCompleta(m?.carga_id);
}

/**
 * Guarda el movimiento en espera como un movimiento real (la misma función de dominio que el bot). Si trae la cuota de una compra conocida, registra el
 * pago de esa cuota. Devuelve { ok, movimientoId } o { ok: false, motivo: 'sin_cuenta' | 'duplicada' | 'cuota_no_calza', esperada? }.
 * `forzarCuota` registra la cuota aunque su número no sea el que toca.
 */
export async function aceptarEspera(id, { forzarCuota = false, cuotasFaltan = null, movimientoPagoId = null, junto = false } = {}) {
  const m = await obtenerEspera(id);
  if (!m) return { ok: false, motivo: 'no_existe' };
  if (m.estado === 'aceptado' || m.estado === 'editado') return { ok: true, movimientoId: m.movimiento_id };
  if (m.estado === 'descartado') return { ok: false, motivo: 'ya_resuelto' };
  if (m.motivo_codigo === 'cartola_adelantada') {
    const r = await (await import('../sincronizacion.js')).postergarCartolaAdelantada(id);
    if (!r.ok) return r;
    await cerrarSiCompleta(m.carga_id);
    return { ok: true, postergada: true, hasta: r.hasta };
  }
  if (m.motivo_codigo === 'pago_fijo_persona') {
    const r = await (await import('../gastosFijos.js')).aceptarPagoFijoPersona(m, { junto });
    if (!r.ok) return r;
    await marcar(id, 'aceptado');
    await cerrarSiCompleta(m.carga_id);
    return { ok: true, gastoFijoId: r.gastoFijoId, gastoFijo: true };
  }
  if (m.motivo_codigo === 'propuesta_fijo') {
    const r = await (await import('../gastosFijos.js')).aceptarPropuestaFijo(m);
    if (!r.ok) return r;
    await marcar(id, 'aceptado');
    await cerrarSiCompleta(m.carga_id);
    return { ok: true, gastoFijoId: r.gastoFijoId, gastoFijo: true };
  }
  if (m.motivo_codigo === 'pago_cartola') {
    const elegido = movimientoPagoId ?? (m.datos?.candidatos?.length === 1 ? m.datos.candidatos[0].id : null);
    if (!elegido) return { ok: false, motivo: 'elegir' };
    const r = await (await import('../sincronizacion.js')).confirmarPagoCartola(id, elegido);
    if (!r.ok) return r;
    await cerrarSiCompleta(m.carga_id);
    return { ok: true, movimientoId: r.movimientoId, ligado: true };
  }
  if (['posible_traspaso', 'traspaso_sin_par'].includes(m.motivo_codigo)) {
    const r = await (await import('../traspasos.js')).aceptarPregunta(m);
    if (!r.ok) return r;
    await marcar(id, 'aceptado', { movimientoId: r.movimientoId });
    await cerrarSiCompleta(m.carga_id);
    return { ok: true, movimientoId: r.movimientoId ?? null };
  }
  if (['ocr_inseguro', 'cuota_mp'].includes(m.motivo_codigo)) {
    const r = await (await import('../ahorros.js')).aceptarFilaEnEspera(m, { cuotasFaltan });
    if (!r.ok) return r;
    await marcar(id, 'aceptado');
    await cerrarSiCompleta(m.carga_id);
    return { ok: true };
  }
  if (!m.cuenta_id) return { ok: false, motivo: 'sin_cuenta' };

  let movimientoId;
  const query = await consulta();
  const [cuentas] = await query('SELECT id, nombre, nombre_mostrar, titular, tipo FROM cuentas WHERE id = ?', [m.cuenta_id]);
  const cuenta = cuentas[0] ?? null;
  const esTarjetaCredito = cuenta?.tipo === 'tarjeta_credito';
  const tipoMovimiento = tipoMovimientoDeCartola({ tipo: m.tipo, cuentaTipo: cuenta?.tipo });

  // Una compra en cuotas de una tarjeta de crédito: es un movimiento normal de esa tarjeta y, aparte, un pago por partes (cuota_fija) que avanza
  if (esTarjetaCredito && m.tipo === 'cargo' && m.cuota) {
    movimientoId = await insertarMovimiento({
      cuenta_id: m.cuenta_id, fecha: m.fecha, descripcion: m.descripcion, monto: m.monto, tipo: m.tipo, tipo_movimiento: tipoMovimiento, categoria_id: m.categoria_id
    });
    // Si la cartola aún no vence, la cuota que trae no cuenta como pagada (salvo que se haya confirmado que ya se pagó)
    const sinVencer = m.motivo_codigo === 'cartola_sin_vencer' && !forzarCuota;
    // La cartola de donde viene: así la cuota sabe cuándo vence su cartola y si ya se pagó
    const origen = await registrarArchivoDeCarga(m.carga_id, m.archivo, m.cuenta_id).catch(() => null);
    if (origen) await marcarOrigen(movimientoId, origen.ruta_archivo);
    await registrarCuotasDeCartola({
      cuenta, sinVencer, movimientos: [{ id: movimientoId, fecha: m.fecha, descripcion: m.descripcion, monto: m.monto, tipo: m.tipo, cuota: { actual: m.cuota.numero, total: m.cuota.total } }]
    });
  } else if (m.compra_cuota_id && m.cuota && m.tipo === 'cargo') {
    const compra = await obtenerCompra(m.compra_cuota_id);
    if (compra) {
      const eva = evaluarNumeroCuota(compra, m.cuota.numero);
      if (eva.accion === 'duplicada') {
        await marcar(id, 'descartado', { motivo: 'La cuota ya estaba registrada' });
        await cerrarSiCompleta(m.carga_id);
        return { ok: false, motivo: 'duplicada' };
      }
      if (['menor', 'salto'].includes(eva.accion) && !forzarCuota) return { ok: false, motivo: 'cuota_no_calza', esperada: eva.esperada };
      const r = await registrarPagoCuota({
        compraId: compra.id, numero: m.cuota.numero, monto: m.monto, cuentaId: m.cuenta_id, fecha: m.fecha,
        descripcion: `Cuota ${m.cuota.numero}/${compra.total_cuotas} ${compra.alias} (${compra.acreedor})`
      });
      if (['menor', 'salto'].includes(eva.accion)) await fijarCuotasPagadas(compra.id, m.cuota.numero);
      movimientoId = r.movimientoId;
    }
  }
  if (!movimientoId) {
    movimientoId = await insertarMovimiento({
      cuenta_id: m.cuenta_id, fecha: m.fecha, descripcion: m.descripcion, monto: m.monto, tipo: m.tipo,
      tipo_movimiento: tipoMovimiento, categoria_id: m.categoria_id
    });
  }
  if (esTarjetaCredito && m.carga_id && m.archivo) {
    const origen = await registrarArchivoDeCarga(m.carga_id, m.archivo, m.cuenta_id).catch(() => null);
    if (origen) await marcarOrigen(movimientoId, origen.ruta_archivo);
  }
  await marcar(id, 'aceptado', { movimientoId });
  await cerrarSiCompleta(m.carga_id);
  return { ok: true, movimientoId };
}

/** «No, aún no»: la cuota queda en espera hasta su vencimiento (el bot vuelve a preguntar ese día, una sola vez) */
export async function posponerHastaVencer(id) {
  const query = await consulta();
  // Solo se pospone la primera vez: si ya se volvió a preguntar el día del vencimiento, queda pendiente normal (no se pregunta más)
  await query(`UPDATE movimientos_en_espera SET preguntado = 1 WHERE id = ? AND preguntado = 0`, [id]);
  return cerrarSiCompleta((await obtenerEspera(id))?.carga_id);
}

/** Los pospuestos cuyo vencimiento ya llegó y que todavía no se re-preguntaron */
export async function vencidosPorPreguntar(hoy) {
  const query = await consulta();
  const [filas] = await query(
    `SELECT * FROM movimientos_en_espera WHERE estado = 'pendiente' AND preguntado = 1 AND vence IS NOT NULL AND vence <= ?`, [hoy]
  );
  return filas.map(filaEspera);
}

export async function marcarRepreguntado(id) {
  const query = await consulta();
  await query('UPDATE movimientos_en_espera SET preguntado = 2 WHERE id = ?', [id]);
}

/** Un movimiento en espera que nace de una cartola enviada directo por Telegram (sin carga) */
export async function crearEsperaSinVencer(datos) {
  const query = await consulta();
  const [r] = await query(
    `INSERT INTO movimientos_en_espera
       (carga_id, orden, fecha, monto, tipo, descripcion, cuenta_id, cuenta_nombre, cuota_actual, cuota_total, compra_cuota_id, archivo, estado, motivo_codigo, motivo, vence, preguntado)
     VALUES (NULL, 0, ?, ?, 'cargo', ?, ?, ?, ?, ?, ?, ?, 'pendiente', 'cartola_sin_vencer', ?, ?, 1)`,
    [datos.fecha, datos.monto, datos.descripcion, datos.cuenta_id ?? null, datos.cuenta_nombre ?? null, datos.cuota_actual, datos.cuota_total, datos.compra_cuota_id,
      datos.archivo ?? null, 'Cartola sin vencer: pago no confirmado', datos.vence ?? null]
  );
  return Number(r.insertId);
}

/** Si ya no quedan pendientes (sin contar los pospuestos), la carga se da por terminada */
export async function cerrarSiCompleta(cargaId) {
  if (!cargaId) return null;
  const query = await consulta();
  const [filas] = await query(`SELECT estado FROM cargas WHERE id = ?`, [cargaId]);
  if (!filas[0] || ['cancelada', 'error'].includes(filas[0].estado)) return null;
  const pendientes = (await movimientosPendientes(cargaId)).length;
  if (pendientes === 0) {
    await query(`UPDATE cargas SET estado = 'terminada', actualizada = ? WHERE id = ?`, [Date.now(), cargaId]);
    // Al terminar de cargar, se busca el pago de cada cartola de crédito (por ejemplo, en la cartola de la cuenta desde donde se paga). Sin esperar.
    if (filas[0].estado !== 'terminada') {
      import('../sincronizacion.js').then(s => s.buscarPagosDeCartolasCargadas()).catch(error => console.error('Error al buscar pagos de cartolas:', error.code ?? error.name));
      // Y si alguna glosa ya se repite en 3 o más meses, se propone como gasto fijo
      import('../gastosFijos.js').then(async g => { await g.proponerGastosFijos(); await g.proponerPagosDePersona(); }).catch(error => console.error('Error al proponer gastos fijos:', error.code ?? error.name));
    }
  }
  return pendientes;
}

export async function fijarEstadoCarga(id, estado) {
  const query = await consulta();
  await query('UPDATE cargas SET estado = ?, actualizada = ? WHERE id = ?', [estado, Date.now(), id]);
}

export async function guardarAviso(id, chatId, messageId) {
  const query = await consulta();
  await query('UPDATE cargas SET aviso_chat_id = ?, aviso_message_id = ? WHERE id = ?', [chatId ?? null, messageId ?? null, id]);
}

export async function fijarRecordatorio(id, activo) {
  const query = await consulta();
  await query('UPDATE cargas SET recordatorio = ? WHERE id = ?', [activo ? 1 : 0, id]);
}

export async function marcarRecordatorioEnviado(ids, dia) {
  const query = await consulta();
  for (const id of ids) await query('UPDATE cargas SET ultimo_recordatorio = ? WHERE id = ?', [dia, id]);
}
