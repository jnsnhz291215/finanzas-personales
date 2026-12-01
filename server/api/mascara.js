/**
 * Enmascarado de datos sensibles en las respuestas de la API: los RUT salen como 12.***.***-9 y cualquier número largo (tarjeta o cuenta) solo con
 * sus últimos 4 dígitos. Las tarjetas se identifican siempre por `ultimos4`.
 */

const RUT = /\b(\d{1,2})\.?(\d{3})\.?(\d{3})-([\dkK])\b/g;
// 9 o más dígitos seguidos (con espacios o guiones): un número de tarjeta o de cuenta
const NUMERO_LARGO = /\b\d(?:[\s-]?\d){8,}\b/g;

/** Texto libre (descripciones, nombres) sin RUT ni números largos */
export function enmascararTexto(texto) {
  if (texto === null || texto === undefined) return texto;
  return String(texto)
    .replace(RUT, (_, a, _b, _c, dv) => `${a}.***.***-${dv.toUpperCase()}`)
    .replace(NUMERO_LARGO, (m) => `****${m.replace(/\D/g, '').slice(-4)}`);
}

/** Un RUT suelto: 12.345.678-9 -> 12.***.***-9 (o null si no se reconoce) */
export function enmascararRut(rut) {
  const limpio = String(rut ?? '').replace(/[.\s]/g, '');
  const m = /^(\d{1,2})(\d{3})(\d{3})-?([\dkK])$/.exec(limpio);
  return m ? `${m[1]}.***.***-${m[4].toUpperCase()}` : null;
}

/** Los 4 últimos dígitos de un número (o null) */
export function ultimos4De(numero) {
  const digitos = String(numero ?? '').replace(/\D/g, '');
  return digitos.length >= 4 ? digitos.slice(-4) : null;
}

/** Una cuenta lista para la API: id, nombre, tipo, banco, titular y solo los últimos 4 dígitos */
export function cuentaPublica(c) {
  if (!c) return null;
  return {
    id: Number(c.id),
    nombre: enmascararTexto(c.nombre),
    tipo: c.tipo ?? null,
    banco: c.banco ?? null,
    titular: enmascararTexto(c.titular ?? null),
    ultimos4: ultimos4De(c.ultimos4) ?? ultimos4De(c.ultimos4_cuenta)
  };
}
