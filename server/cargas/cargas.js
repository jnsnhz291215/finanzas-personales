/**
 * Cargas: archivos y texto que se suben desde la app (o llegan por Telegram) para analizarse en segundo plano. Cada movimiento detectado queda «en espera»
 * (tabla movimientos_en_espera) hasta que el bot lo resuelve en Telegram, uno por uno. Aquí está todo lo de la base de datos y el ciclo de la carga:
 *
 *   analizando -> en_espera -> resolviendo -> terminada      (o cancelada / error)
 *
 * Una sola carga analizando a la vez. El análisis corre en segundo plano (la API responde al instante). Nada se guarda como movimiento hasta que alguien
 * lo acepta (aceptarMovimiento).
 */

import { analizarLote } from './analizarLote.js';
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
export const MAX_ARCHIVOS = 10;
export const MAX_BYTES_ARCHIVO = 15 * 1024 * 1024;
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

export const hayCargaAnalizando = () => analizando.size > 0;

// ---------------------------------------------------------------------------
// Alta y análisis en segundo plano
// ---------------------------------------------------------------------------

/**
 * Crea la carga, guarda los archivos en Storage (archivos/AAAA-MM/carga-N-...) y lanza el análisis sin esperarlo. `archivos`: [{ nombre, buffer, ext }].
 * Devuelve la carga recién creada (estado 'analizando'). Lanza con estado 409 si ya hay otra analizándose.
 */
export async function crearCarga({ origen = 'app', texto = '', archivos = [] }) {
  if (hayCargaAnalizando()) {
    throw Object.assign(new Error('Ya hay una carga analizándose: espera a que termine'), { paso: 'cargas', estado: 409, esValidacion: true });
  }
  const query = await consulta();
  const ahora = Date.now();
  const [r] = await query(
    `INSERT INTO cargas (origen, estado, creada, actualizada, texto, archivos) VALUES (?, 'analizando', ?, ?, ?, ?)`,
    [origen, ahora, ahora, texto ? String(texto).slice(0, MAX_TEXTO) : null, json(archivos.map(a => ({ nombre: a.nombre, estado: 'analizando' })))]
  );
  const id = Number(r.insertId);
  analizando.add(id);

  // Guardar en Storage y analizar, ya sin bloquear la respuesta
  setImmediate(() => ejecutarAnalisis(id, archivos, texto).catch(error => console.error('Error al analizar la carga:', error.code ?? error.name)));
  return obtenerCarga(id);
}

async function ejecutarAnalisis(id, archivos, texto) {
  const query = await consulta();
  try {
    for (const a of archivos) {
      try {
        const g = await guardarBuffer('archivos', a.nombre, a.buffer, { prefijo: `carga-${id}-` });
        a.ruta = g.ruta;
      } catch (error) {
        a.errorGuardado = describirError(error, 'guardar_archivo', a.nombre).causa;
      }
    }
    const { archivos: resultados, movimientos } = await analizarLote(archivos, texto ? [texto] : [], { cancelado: () => canceladas.has(id) });
    if (canceladas.has(id)) return;

    resultados.forEach((r, i) => {
      if (archivos[i]?.ruta) r.ruta = archivos[i].ruta;
      if (archivos[i]?.errorGuardado && r.estado === 'ok') r.aviso = `no pude guardar el archivo: ${archivos[i].errorGuardado}`;
    });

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
    const fallidos = resultados.filter(r => !['ok'].includes(r.estado));
    const resumen = { archivos: resultados, movimientos: movimientos.length, duplicados, sin_vencer: sinVencer, fallidos: fallidos.length };

    let estado = movimientos.length > 0 ? 'en_espera' : 'terminada';
    let error = null;
    if (movimientos.length === 0 && resultados.length > 0 && resultados.every(r => r.estado !== 'ok' && r.estado !== 'ya_importada' && r.estado !== 'repetido')) {
      estado = 'error';
      error = { paso: resultados[0].paso ?? 'analizar', causa: `${resultados[0].nombre}: ${resultados[0].causa ?? 'no se pudo leer'}` };
    }
    await query(
      'UPDATE cargas SET estado = ?, actualizada = ?, archivos = ?, resumen = ?, error_paso = ?, error_causa = ? WHERE id = ?',
      [estado, Date.now(), json(resultados), json(resumen), error?.paso ?? null, error?.causa ?? null, id]
    );
  } catch (error) {
    const d = describirError(error, 'analizar', 'la carga');
    await query('UPDATE cargas SET estado = ?, actualizada = ?, error_paso = ?, error_causa = ? WHERE id = ?', ['error', Date.now(), 'analizar', d.causa, id]);
  } finally {
    analizando.delete(id);
    canceladas.delete(id);
    try {
      const carga = await obtenerCarga(id);
      if (carga && ['en_espera', 'error'].includes(carga.estado)) await alTerminarAnalisis?.(carga);
    } catch (error) {
      console.error('Error al avisar de la carga:', error.code ?? error.name);
    }
  }
}

/** Cancela la carga: si se está analizando, detiene el análisis; deja lo que falta en espera como descartado. Usa cancelarTodo del bot si hay gancho. */
export async function cancelarCarga(id) {
  const carga = await obtenerCarga(id);
  if (!carga) throw Object.assign(new Error('No encontré esa carga'), { paso: 'cargas', estado: 404, esValidacion: true });
  if (['terminada', 'cancelada'].includes(carga.estado)) {
    throw Object.assign(new Error(`La carga ya está ${carga.estado === 'terminada' ? 'terminada' : 'cancelada'}`), { paso: 'cargas', estado: 409, esValidacion: true });
  }
  canceladas.add(id);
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
