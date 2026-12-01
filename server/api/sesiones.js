/**
 * Sesiones de la app (tabla sesiones_app) y códigos de acceso de un solo uso.
 *
 * Una sesión guarda el HASH del refresh token (nunca el token), el dispositivo, la IP, cuándo se creó, cuándo se usó por última vez, cuándo
 * vence y si se cerró. Las fechas son milisegundos (enteros) para que sea igual en SQLite y MariaDB.
 */

import { generarCodigo, hashToken, hashesIguales, CODIGO_SEGUNDOS, REFRESH_SEGUNDOS } from './tokens.js';

async function consulta() {
  return (await import('../db.js')).query;
}

const fila = (f) => (f ? {
  id: Number(f.id),
  tokenHash: f.token_hash,
  dispositivo: f.dispositivo,
  ip: f.ip,
  chatId: Number(f.chat_id),
  creadaEn: Number(f.creado_en),
  ultimoUso: Number(f.ultimo_uso),
  venceEn: Number(f.expira_en),
  revocada: Number(f.revocada) === 1
} : null);

const COLUMNAS = 'id, token_hash, dispositivo, ip, chat_id, creado_en, ultimo_uso, expira_en, revocada';

/** Crea una sesión con su refresh token ya hasheado. Devuelve la sesión. */
export async function crearSesion({ chatId, dispositivo, ip, refreshHash, ahora = Date.now() }) {
  const query = await consulta();
  const [r] = await query(
    'INSERT INTO sesiones_app (token_hash, dispositivo, ip, chat_id, creado_en, ultimo_uso, expira_en, revocada) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
    [refreshHash, String(dispositivo ?? 'sin nombre').slice(0, 100), String(ip ?? '').slice(0, 64), chatId, ahora, ahora, ahora + REFRESH_SEGUNDOS * 1000]
  );
  return obtenerSesion(Number(r.insertId));
}

export async function obtenerSesion(id) {
  const query = await consulta();
  const [filas] = await query(`SELECT ${COLUMNAS} FROM sesiones_app WHERE id = ?`, [id]);
  return fila(filas[0]);
}

/** La sesión de un refresh token (por su hash), o null */
export async function sesionPorRefresh(refreshToken) {
  const query = await consulta();
  const [filas] = await query(`SELECT ${COLUMNAS} FROM sesiones_app WHERE token_hash = ?`, [hashToken(refreshToken)]);
  return fila(filas[0]);
}

/** ¿La sesión sirve ahora? (existe, no está cerrada y no venció) */
export const sesionVigente = (s, ahora = Date.now()) => Boolean(s && !s.revocada && s.venceEn > ahora);

/** Cambia el refresh token de la sesión (rotación) y renueva su vencimiento */
export async function rotarRefresh(id, nuevoHash, ahora = Date.now()) {
  const query = await consulta();
  await query('UPDATE sesiones_app SET token_hash = ?, ultimo_uso = ?, expira_en = ? WHERE id = ?', [nuevoHash, ahora, ahora + REFRESH_SEGUNDOS * 1000, id]);
}

/** Anota el último uso (como mucho una vez por minuto, para no escribir en cada request) */
export async function tocarSesion(sesion, ahora = Date.now()) {
  if (ahora - sesion.ultimoUso < 60_000) return;
  const query = await consulta();
  await query('UPDATE sesiones_app SET ultimo_uso = ? WHERE id = ?', [ahora, sesion.id]);
}

export async function revocarSesion(id) {
  const query = await consulta();
  const [r] = await query('UPDATE sesiones_app SET revocada = 1 WHERE id = ? AND revocada = 0', [id]);
  return Number(r.affectedRows ?? 0) > 0;
}

export async function revocarTodas() {
  const query = await consulta();
  const [r] = await query('UPDATE sesiones_app SET revocada = 1 WHERE revocada = 0');
  return Number(r.affectedRows ?? 0);
}

/** Sesiones activas (no cerradas y sin vencer), la más usada primero */
export async function listarSesionesActivas(ahora = Date.now()) {
  const query = await consulta();
  const [filas] = await query(`SELECT ${COLUMNAS} FROM sesiones_app WHERE revocada = 0 AND expira_en > ? ORDER BY ultimo_uso DESC`, [ahora]);
  return filas.map(fila);
}

/** Borra las sesiones vencidas o cerradas hace más de 30 días */
export async function purgarSesiones(ahora = Date.now()) {
  try {
    const query = await consulta();
    await query('DELETE FROM sesiones_app WHERE expira_en < ?', [ahora - 30 * 24 * 60 * 60 * 1000]);
  } catch {
    // limpiar no es crítico
  }
}

// ---------------------------------------------------------------------------
// Códigos de acceso: 6 dígitos, 5 minutos, un solo uso (en memoria, solo su hash)
// ---------------------------------------------------------------------------

let codigoActual = null; // { hash, vence, intentos }
const MAX_INTENTOS_POR_CODIGO = 5;

/** Genera un código nuevo (el anterior deja de valer) y lo devuelve en claro, para mandarlo por el bot */
export function emitirCodigo(ahora = Date.now()) {
  const codigo = generarCodigo();
  codigoActual = { hash: hashToken(codigo), vence: ahora + CODIGO_SEGUNDOS * 1000, intentos: 0 };
  return codigo;
}

export function descartarCodigo() {
  codigoActual = null;
}

/**
 * Verifica un código. Un código bueno se consume (no sirve una segunda vez); tras 5 intentos fallidos el código se anula.
 * Devuelve { ok } o { ok: false, motivo: 'sin_codigo' | 'vencido' | 'incorrecto' | 'agotado' }.
 */
export function verificarCodigo(codigo, ahora = Date.now()) {
  if (!codigoActual) return { ok: false, motivo: 'sin_codigo' };
  if (ahora > codigoActual.vence) {
    codigoActual = null;
    return { ok: false, motivo: 'vencido' };
  }
  if (!/^\d{6}$/.test(String(codigo ?? '')) || !hashesIguales(hashToken(codigo), codigoActual.hash)) {
    codigoActual.intentos++;
    if (codigoActual.intentos >= MAX_INTENTOS_POR_CODIGO) {
      codigoActual = null;
      return { ok: false, motivo: 'agotado' };
    }
    return { ok: false, motivo: 'incorrecto' };
  }
  codigoActual = null;
  return { ok: true };
}
