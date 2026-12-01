/**
 * Errores de la API en JSON: siempre { error: { paso, causa } }, nunca un "Error" genérico. `paso` dice qué se estaba haciendo y `causa` por qué
 * falló, en español y sin secretos, rutas ni números largos (mismo criterio que describirError del bot).
 */

import { describirError } from '../telegram/errores.js';

/** Responde un error con la forma de la API */
export function responderError(res, estado, paso, causa) {
  return res.status(estado).json({ error: { paso, causa } });
}

/** Envuelve un handler async: lo que lance va al manejador de errores de Express */
export const ruta = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Estado HTTP según el tipo de error que reconoce describirError */
function estadoDe(tipo) {
  if (['duplicado', 'referencia'].includes(tipo)) return 409;
  if (['dato', 'validacion', 'formato'].includes(tipo)) return 400;
  if (tipo === 'cuenta') return 404;
  if (['bd_ocupada', 'timeout', 'red', 'gemini_caido'].includes(tipo)) return 503;
  return 500;
}

/** Manejador final de errores de Express (va al final del router) */
export function manejarErrores(err, req, res, _next) {
  if (res.headersSent) return;
  // Un JSON mal formado o demasiado grande
  if (err?.type === 'entity.parse.failed') return responderError(res, 400, 'solicitud', 'El cuerpo no es un JSON válido');
  if (err?.type === 'entity.too.large') return responderError(res, 413, 'solicitud', 'El cuerpo de la solicitud es demasiado grande');
  // Un error de validación que lanzó un handler: ya trae su paso, su causa y su estado
  if (err?.esValidacion) return responderError(res, err.estado ?? 400, err.paso, err.message);
  const paso = err?.paso ?? 'procesar';
  const objeto = err?.objeto ?? 'la solicitud';
  const d = describirError(err, paso, objeto);
  return responderError(res, err?.estado ?? estadoDe(d.tipo), paso, d.causa);
}

/** Un error de validación: se lanza desde un handler y sale como 400 con su paso y su causa */
export function errorDeSolicitud(paso, causa, estado = 400) {
  return Object.assign(new Error(causa), { paso, estado, codigoApp: 'VALIDACION', esValidacion: true });
}
