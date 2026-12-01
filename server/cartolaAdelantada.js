/**
 * Cartolas de tarjeta adelantadas: un estado de cuenta que ya salió pero todavía no vence. Se trata como «facturada, no pagada»: nunca se avanza solo
 * el contador de cuotas pagadas ni se marca como pagada la cuota que trae; siempre se pregunta (ver loteTerceros.js y cargasBot.js). Funciones puras;
 * las fechas son AAAA-MM-DD y `hoy` es la de America/Santiago.
 */

export const MOTIVO_SIN_VENCER = 'Cartola sin vencer: pago no confirmado';

const mesDe = (fecha) => String(fecha ?? '').slice(0, 7);

/**
 * ¿Es una cartola adelantada? Lo es si es un estado de tarjeta de crédito y (1) su fecha de facturación o de vencimiento es posterior a hoy, o
 * (2) pertenece al mes siguiente al actual (el de la facturación y, si no se leyó, el de su último movimiento).
 * Devuelve { sinVencer, vence, mes } con `vence` la fecha de vencimiento si se leyó (null si no) y `mes` el AAAA-MM de la cartola.
 */
export function cartolaSinVencer({ esEstadoTarjeta = false, vencimiento = null, facturacion = null, movimientos = [] } = {}, hoy) {
  const ultimoMovimiento = (movimientos ?? []).map(m => String(m.fecha).slice(0, 10)).sort().at(-1) ?? null;
  const mes = mesDe(facturacion ?? ultimoMovimiento);
  if (!esEstadoTarjeta) return { sinVencer: false, vence: null, mes };
  const mesActual = mesDe(hoy);
  const sinVencer = Boolean((facturacion && facturacion > hoy) || (vencimiento && vencimiento > hoy) || (mes && mes > mesActual));
  return { sinVencer, vence: sinVencer ? vencimiento : null, mes };
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** "2026-12" -> "diciembre" */
export function nombreDeMes(aaaamm) {
  const n = Number(String(aaaamm ?? '').slice(5, 7));
  return MESES[n - 1] ?? String(aaaamm ?? '');
}

/** "2026-12-05" -> "5-12-2026" (el formato D-M-AAAA de los avisos) */
export function fechaDMA(fecha) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(fecha ?? ''));
  return m ? `${Number(m[3])}-${Number(m[2])}-${m[1]}` : String(fecha ?? '');
}

/** La pregunta de una cartola sin vencer */
export function textoPreguntaSinVencer({ mes, vence, numero, total, compra }) {
  return `La cartola de ${nombreDeMes(mes)} aún no vence${vence ? ` (vence el ${fechaDMA(vence)})` : ''}. ¿Ya pagaste la cuota ${numero}/${total} de ${compra}?`;
}
