/**
 * Reglas puras de lo que se lee en una cartola (sin base de datos), compartidas por la importación del bot, las cargas de la app, Sincronizar y las
 * correcciones de datos.
 *
 *  - En una cartola de TARJETA DE CRÉDITO los abonos, pagos y «pago tarjeta» son pagos a la tarjeta, no ingresos: se guardan como `pago_tarjeta`.
 *  - Una compra en cuotas aparece en cada cartola con su número («01/06», «CUOTA 3 DE 12»): es un solo pago por partes que avanza, y se reconoce por la glosa
 *    sin el número de cuota, el valor de la cuota, el total de cuotas y la tarjeta.
 */

import { normalizar } from './telegram/cuentas.js';
import { extraerNumeroCuota } from './telegram/terceros.js';
import { resolverTipos } from './tiposMovimiento.js';

/** tipo_movimiento con que se guarda un movimiento leído de una cartola, según el tipo de la cuenta a la que pertenece */
export function tipoMovimientoDeCartola({ tipo, cuentaTipo }) {
  if (cuentaTipo === 'tarjeta_credito' && tipo === 'abono') return 'pago_tarjeta';
  return resolverTipos({ tipo }).tipo_movimiento;
}

/** La cuota de un movimiento leído: { actual, total } desde la columna de cuotas del parser o desde la glosa; null si no es una cuota */
export function cuotaDe(mov) {
  const c = mov?.cuota;
  if (c && Number(c.total) >= 2 && Number(c.actual) >= 1 && Number(c.actual) <= Number(c.total)) return { actual: Number(c.actual), total: Number(c.total) };
  return extraerNumeroCuota(mov?.descripcion ?? '');
}

/**
 * La glosa sin lo que cambia de un mes a otro: sin el número de cuota, sin fechas ni números sueltos, en minúsculas, sin tildes y con un solo espacio.
 * Dos cargos de «COMISION ADMINISTRACION MENSUAL» de distintos meses dan la misma glosa; la misma compra en cuotas, también.
 */
export function glosaNormalizada(texto) {
  return normalizar(texto ?? '')
    .replace(/\b(?:cuota|cta\.?)\s*0?\d{1,2}\s*(?:de|\/)\s*0?\d{1,2}\b/g, ' ')
    .replace(/\b0?\d{1,2}\s*de\s*0?\d{1,2}\s*cuotas?\b/g, ' ')
    .replace(/\bc?0?\d{1,2}\s*\/\s*0?\d{1,2}(?:\s*\/\s*\d{2,4})?\b/g, ' ')
    .replace(/[\d$.,:;*#()\-_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Un nombre legible para la compra: la glosa original sin el número de cuota, en minúsculas con la primera en mayúscula */
export function nombreDeCompraDesdeGlosa(texto) {
  const g = glosaNormalizada(texto);
  return g ? g[0].toUpperCase() + g.slice(1) : 'Compra en cuotas';
}

/** ¿Es el mismo valor de cuota? Exacto o con una diferencia de hasta 1 % (los bancos redondean distinto) */
export function mismoValorCuota(a, b) {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x <= 0 || y <= 0) return false;
  return Math.abs(x - y) <= Math.max(1, Math.min(x, y) * 0.01);
}

/** Cuántas cuotas hay pagadas según la cuota de la cartola: la de la cartola, o la anterior si esa cartola todavía no vence (facturada, no pagada) */
export function cuotasPagadasSegunCartola(actual, { sinVencer = false } = {}) {
  return Math.max(0, Number(actual) - (sinVencer ? 1 : 0));
}
