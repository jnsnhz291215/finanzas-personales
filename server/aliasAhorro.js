/**
 * Alias configurables del ahorro en Mercado Pago: el nombre de la reserva (por ejemplo «xdelol») y los nombres de Juan.
 * Viven en alias_ahorro, no en el código. La comparación ignora mayúsculas, tildes y espacios de más.
 */

import { normalizar } from './telegram/cuentas.js';

export const ALIAS_INICIALES = [
  { tipo: 'reserva', texto: 'xdelol' },
  { tipo: 'titular', texto: 'JUAN ALEJANDRO SANHUEZA GODOY' },
  { tipo: 'titular', texto: 'Juan Sanhueza' }
];

/** true si el texto leído y el alias son el mismo nombre o uno contiene al otro */
export function coincideAlias(texto, alias) {
  const a = normalizar(texto).replace(/\s+/g, ' ').trim();
  const b = normalizar(alias).replace(/\s+/g, ' ').trim();
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const tokens = (s) => s.split(' ').filter((t) => t.length > 2);
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.length < 2 || tb.length < 2) return false;
  const [corto, largo] = ta.length <= tb.length ? [ta, new Set(tb)] : [tb, new Set(ta)];
  return corto.every((t) => largo.has(t));
}

export function coincideAlguno(texto, alias) {
  return (alias ?? []).some((a) => coincideAlias(texto, a));
}

/** Partes visibles de un RUT chileno (sin guardarlo ni imprimirlo): los primeros dígitos y el verificador */
export function pistaRut(rut) {
  const limpio = String(rut ?? '').replace(/[.\s]/g, '').toUpperCase();
  const m = limpio.match(/^(\d{1,2})\d{6}-?([\dK])$/);
  return m ? { inicio: m[1], dv: m[2], compacto: limpio.replace('-', '') } : null;
}

/** true si la glosa trae el RUT completo o enmascarado (12.***.***-9 y variantes) */
export function glosaTieneRut(glosa, rut) {
  const pista = pistaRut(rut);
  if (!pista) return false;
  const g = String(glosa ?? '').toUpperCase().replace(/[.\s]/g, '');
  if (g.includes(pista.compacto)) return true;
  const re = new RegExp(`${pista.inicio}[^\\d]{0,12}${pista.dv}(?:[^\\d]|$)`);
  return re.test(g);
}
