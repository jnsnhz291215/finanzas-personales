/**
 * Límite de intentos en memoria (por IP): `max` intentos cada `ventanaMs`. Sin dependencias. Un solo proceso, así que la memoria alcanza.
 */

import { normalizarIp } from './red.js';

export function crearLimitador({ max = 5, ventanaMs = 15 * 60 * 1000 } = {}) {
  const intentos = new Map(); // clave -> { cuenta, desde }

  /** Cuenta un intento. { ok, restantes, reintentarEnSeg } */
  function intentar(clave, ahora = Date.now()) {
    for (const [k, v] of intentos) if (ahora - v.desde >= ventanaMs) intentos.delete(k);
    const actual = intentos.get(clave) ?? { cuenta: 0, desde: ahora };
    actual.cuenta++;
    intentos.set(clave, actual);
    const ok = actual.cuenta <= max;
    return { ok, restantes: Math.max(0, max - actual.cuenta), reintentarEnSeg: Math.ceil((actual.desde + ventanaMs - ahora) / 1000) };
  }

  /** Middleware: responde 429 con la forma de error de la API cuando se pasa del límite */
  function middleware(paso = 'limite') {
    return (req, res, next) => {
      const r = intentar(normalizarIp(req.socket?.remoteAddress));
      if (r.ok) return next();
      res.set('Retry-After', String(r.reintentarEnSeg));
      res.status(429).json({ error: { paso, causa: `Demasiados intentos: espera ${Math.ceil(r.reintentarEnSeg / 60)} minuto(s) y vuelve a intentarlo` } });
    };
  }

  return { intentar, middleware };
}
