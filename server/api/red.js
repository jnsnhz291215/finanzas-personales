/**
 * Restricción de red de /api/v1: solo se acepta la red local, Tailscale y localhost, usando la IP REAL del socket (nunca X-Forwarded-For), y
 * se rechaza cualquier request que traiga el header cf-connecting-ip, para que la API nunca sea accesible por el túnel de Cloudflare aunque
 * alguien agregue una regla.
 *
 * Redes permitidas: APP_REDES_PERMITIDAS (CIDR separados por coma). Por defecto: 192.168.0.0/24 (red local), 100.64.0.0/10 (Tailscale),
 * 127.0.0.0/8 y ::1 (localhost) y fd7a:115c:a1e0::/48 (el rango IPv6 de Tailscale).
 */

export const REDES_POR_DEFECTO = ['192.168.0.0/24', '100.64.0.0/10', '127.0.0.0/8', '::1/128', 'fd7a:115c:a1e0::/48'];

export const MENSAJE_RED = 'Solo accesible desde la red local o Tailscale';

/** "::ffff:192.168.0.5" -> "192.168.0.5"; quita la zona ("fe80::1%en0") */
export function normalizarIp(ip) {
  let t = String(ip ?? '').trim().toLowerCase().replace(/%.+$/, '');
  const mapeada = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(t);
  if (mapeada) t = mapeada[1];
  return t;
}

function ipv4ABigInt(ip) {
  const partes = ip.split('.');
  if (partes.length !== 4) return null;
  let n = 0n;
  for (const p of partes) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = (n << 8n) + BigInt(Number(p));
  }
  return n;
}

function ipv6ABigInt(ip) {
  if (!/^[0-9a-f:]+$/.test(ip) || ip.split('::').length > 2) return null;
  const [cabeza, cola] = ip.split('::');
  const a = cabeza ? cabeza.split(':') : [];
  const b = cola !== undefined && cola ? cola.split(':') : [];
  const faltan = 8 - a.length - b.length;
  if (ip.includes('::') ? faltan < 1 : faltan !== 0) return null;
  const grupos = [...a, ...Array(ip.includes('::') ? faltan : 0).fill('0'), ...b];
  if (grupos.length !== 8) return null;
  let n = 0n;
  for (const g of grupos) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    n = (n << 16n) + BigInt(parseInt(g, 16));
  }
  return n;
}

/** { version, valor, bits } de una IP, o null si no es válida */
function interpretarIp(ip) {
  const t = normalizarIp(ip);
  if (t.includes(':')) {
    const valor = ipv6ABigInt(t);
    return valor === null ? null : { version: 6, valor, bits: 128 };
  }
  const valor = ipv4ABigInt(t);
  return valor === null ? null : { version: 4, valor, bits: 32 };
}

/** Interpreta un CIDR ("192.168.0.0/24", "::1"); null si es inválido */
export function interpretarCidr(texto) {
  const [base, largo] = String(texto ?? '').trim().split('/');
  const ip = interpretarIp(base);
  if (!ip) return null;
  const prefijo = largo === undefined ? ip.bits : Number(largo);
  if (!Number.isInteger(prefijo) || prefijo < 0 || prefijo > ip.bits) return null;
  return { ...ip, prefijo };
}

/** Redes de APP_REDES_PERMITIDAS (o las de por defecto). Las entradas inválidas se ignoran. */
export function parsearRedes(valor) {
  const lista = String(valor ?? '').split(',').map(t => t.trim()).filter(Boolean);
  const redes = (lista.length > 0 ? lista : REDES_POR_DEFECTO).map(interpretarCidr).filter(Boolean);
  return redes.length > 0 ? redes : REDES_POR_DEFECTO.map(interpretarCidr);
}

export function ipPermitida(ip, redes) {
  const origen = interpretarIp(ip);
  if (!origen) return false;
  return redes.some(r => {
    if (r.version !== origen.version) return false;
    const desplazamiento = BigInt(r.bits - r.prefijo);
    return (origen.valor >> desplazamiento) === (r.valor >> desplazamiento);
  });
}

/** Para el log: nunca la IP completa ("192.168.0.x") */
export function enmascararIp(ip) {
  const t = normalizarIp(ip);
  if (t.includes(':')) return `${t.split(':').slice(0, 2).join(':')}::x`;
  const p = t.split('.');
  return p.length === 4 ? `${p[0]}.${p[1]}.${p[2]}.x` : 'ip desconocida';
}

/**
 * Middleware de red para todo /api/v1. Los rechazos se registran con console.error (que bufferErrores guarda ya saneado) sin datos sensibles:
 * solo el motivo, la IP enmascarada, el método y la ruta sin parámetros.
 */
export function middlewareRed({ redes = parsearRedes(process.env.APP_REDES_PERMITIDAS), log = console.error } = {}) {
  return (req, res, next) => {
    const rechazar = (motivo, ip = null) => {
      log(`[api] acceso rechazado (${motivo}) ${ip ? `desde ${enmascararIp(ip)} ` : ''}${req.method} ${String(req.baseUrl ?? '')}${String(req.path ?? '').replace(/\d+/g, ':n')}`);
      res.status(403).json({ error: { paso: 'red', causa: MENSAJE_RED } });
    };
    // Cloudflare agrega este header: si aparece, la request vino por el túnel y nunca se atiende
    if (req.headers['cf-connecting-ip'] !== undefined) return rechazar('cloudflare');
    const ip = normalizarIp(req.socket?.remoteAddress);
    if (!ipPermitida(ip, redes)) return rechazar('ip_fuera_de_red', ip);
    next();
  };
}
