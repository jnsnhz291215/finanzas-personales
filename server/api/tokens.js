/**
 * Tokens de la API: JWT HS256 (firma con APP_JWT_SECRET) para el access token, y refresh tokens aleatorios que solo se guardan hasheados.
 * Sin dependencias externas: usa node:crypto.
 */

import crypto from 'node:crypto';

export const ACCESS_SEGUNDOS = 15 * 60;
export const REFRESH_SEGUNDOS = 30 * 24 * 60 * 60;
export const CODIGO_SEGUNDOS = 5 * 60;
const LARGO_MINIMO_SECRETO = 32;

const b64 = (buffer) => Buffer.from(buffer).toString('base64url');

/** { ok: true, secreto } o { ok: false, causa }: sin APP_JWT_SECRET (o demasiado corto) la API responde 503 y el bot sigue funcionando */
export function secretoConfigurado(env = process.env) {
  const secreto = String(env.APP_JWT_SECRET ?? '');
  if (!secreto) return { ok: false, causa: 'La API no está configurada: falta APP_JWT_SECRET en el servidor' };
  if (secreto.length < LARGO_MINIMO_SECRETO) {
    return { ok: false, causa: `La API no está configurada: APP_JWT_SECRET debe tener al menos ${LARGO_MINIMO_SECRETO} caracteres` };
  }
  return { ok: true, secreto };
}

const firmar = (datos, secreto) => b64(crypto.createHmac('sha256', secreto).update(datos).digest());

/** Firma un JWT con `payload` y vigencia en segundos */
export function firmarJwt(payload, secreto, vigenciaSeg = ACCESS_SEGUNDOS, ahoraMs = Date.now()) {
  const cabecera = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const iat = Math.floor(ahoraMs / 1000);
  const cuerpo = b64(JSON.stringify({ ...payload, iat, exp: iat + vigenciaSeg }));
  return `${cabecera}.${cuerpo}.${firmar(`${cabecera}.${cuerpo}`, secreto)}`;
}

/** { ok: true, payload } o { ok: false, motivo: 'formato' | 'firma' | 'expirado' } */
export function verificarJwt(token, secreto, ahoraMs = Date.now()) {
  const partes = String(token ?? '').split('.');
  if (partes.length !== 3) return { ok: false, motivo: 'formato' };
  const esperada = Buffer.from(firmar(`${partes[0]}.${partes[1]}`, secreto));
  const recibida = Buffer.from(partes[2]);
  if (esperada.length !== recibida.length || !crypto.timingSafeEqual(esperada, recibida)) return { ok: false, motivo: 'firma' };
  let cabecera;
  let payload;
  try {
    cabecera = JSON.parse(Buffer.from(partes[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(partes[1], 'base64url').toString('utf8'));
  } catch {
    return { ok: false, motivo: 'formato' };
  }
  // Solo HS256: nunca se acepta "alg: none" ni otro algoritmo
  if (cabecera?.alg !== 'HS256') return { ok: false, motivo: 'formato' };
  if (typeof payload?.exp !== 'number' || payload.exp * 1000 <= ahoraMs) return { ok: false, motivo: 'expirado' };
  return { ok: true, payload };
}

/** Un refresh token nuevo: aleatorio, de 48 bytes */
export const generarRefreshToken = () => crypto.randomBytes(48).toString('base64url');

/** Hash con el que se guarda un refresh token (nunca el token) */
export const hashToken = (token) => crypto.createHash('sha256').update(String(token ?? '')).digest('hex');

/** Código de 6 dígitos para el login */
export const generarCodigo = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

/** Compara dos hashes en tiempo constante */
export function hashesIguales(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
