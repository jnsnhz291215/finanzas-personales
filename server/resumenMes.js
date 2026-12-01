/**
 * Ingresos y gastos de un mes (sin pagos de tarjeta ni transferencias propias, que solo mueven plata entre tus cuentas). Lo usan /resumen del
 * bot y GET /api/v1/resumen.
 */

import { sqlExcluirInternos } from './tiposMovimiento.js';

async function consulta() {
  return (await import('./db.js')).query;
}

/** { desde, hasta } (YYYY-MM-DD) de un mes */
export function rangoDelMes(anio, mes) {
  const dias = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  const mm = String(mes).padStart(2, '0');
  return { desde: `${anio}-${mm}-01`, hasta: `${anio}-${mm}-${String(dias).padStart(2, '0')}` };
}

/** { ingresos, gastos, saldo } del mes */
export async function totalesDelMes(anio, mes) {
  const query = await consulta();
  const { desde, hasta } = rangoDelMes(anio, mes);
  const [filas] = await query(
    `SELECT tipo, SUM(monto) AS total
     FROM movimientos
     WHERE fecha BETWEEN ? AND ? AND ${sqlExcluirInternos()}
     GROUP BY tipo`,
    [desde, hasta]
  );
  let ingresos = 0;
  let gastos = 0;
  for (const f of filas) {
    if (f.tipo === 'abono') ingresos = Number(f.total) || 0;
    if (f.tipo === 'cargo') gastos = Number(f.total) || 0;
  }
  return { ingresos, gastos, saldo: ingresos - gastos };
}
