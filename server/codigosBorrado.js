/**
 * Códigos de confirmación para las acciones destructivas (borrado total y restauración de un respaldo). Son DISTINTOS del código de login: 6 dígitos,
 * válidos 5 minutos, de un solo uso, atados a la acción para la que se pidieron, y se anulan tras 5 intentos fallidos. Solo se guarda su hash, en
 * memoria; llegan por el bot de Telegram al chat autorizado.
 */

import { generarCodigo, hashToken, hashesIguales, CODIGO_SEGUNDOS } from './api/tokens.js';

import { crearLimitador } from './api/limite.js';

const MAX_INTENTOS = 5;

/** Pedir códigos de borrado: 3 por hora en total (API y Telegram comparten el límite) */
export const limiteSolicitudesBorrado = crearLimitador({ max: 3, ventanaMs: 60 * 60 * 1000 });
export const ACCION_BORRAR = 'borrar';

let actual = null; // { accion, hash, vence, intentos }

/** Genera un código nuevo para `accion` (por ejemplo 'borrar' o 'restaurar:borrado-20261125-143005'); el anterior deja de valer. */
export function emitirCodigoDeConfirmacion(accion, ahora = Date.now()) {
  const codigo = generarCodigo();
  actual = { accion, hash: hashToken(codigo), vence: ahora + CODIGO_SEGUNDOS * 1000, intentos: 0 };
  return codigo;
}

export function descartarCodigoDeConfirmacion() {
  actual = null;
}

/** ¿Hay un código vigente para esta acción? */
export function hayCodigoPara(accion, ahora = Date.now()) {
  return Boolean(actual && actual.accion === accion && ahora <= actual.vence);
}

/**
 * Verifica y, si es correcto, consume el código. Devuelve { ok } o { ok: false, motivo: 'sin_codigo' | 'vencido' | 'incorrecto' | 'agotado' }.
 * Un código pedido para otra acción no sirve (cuenta como incorrecto).
 */
export function verificarCodigoDeConfirmacion(codigo, accion, ahora = Date.now()) {
  if (!actual) return { ok: false, motivo: 'sin_codigo' };
  if (ahora > actual.vence) {
    actual = null;
    return { ok: false, motivo: 'vencido' };
  }
  const bueno = actual.accion === accion && /^\d{6}$/.test(String(codigo ?? '')) && hashesIguales(hashToken(codigo), actual.hash);
  if (!bueno) {
    actual.intentos++;
    if (actual.intentos >= MAX_INTENTOS) {
      actual = null;
      return { ok: false, motivo: 'agotado' };
    }
    return { ok: false, motivo: 'incorrecto' };
  }
  actual = null;
  return { ok: true };
}

export const CAUSAS_CODIGO_CONFIRMACION = {
  sin_codigo: 'No hay un código pendiente: pide uno nuevo',
  vencido: 'El código venció: pide uno nuevo',
  incorrecto: 'El código no es correcto',
  agotado: 'Demasiados intentos con ese código: pide uno nuevo'
};
