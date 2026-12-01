/**
 * Ingresos y gastos de un mes (sin pagos de tarjeta ni transferencias propias, que solo mueven plata entre tus cuentas). Lo usan /resumen del
 * bot y GET /api/v1/resumen.
 */

import { sqlContable } from './tiposMovimiento.js';

async function consulta() {
  return (await import('./db.js')).query;
}

/** { desde, hasta } (YYYY-MM-DD) de un mes */
export function rangoDelMes(anio, mes) {
  const dias = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  const mm = String(mes).padStart(2, '0');
  return { desde: `${anio}-${mm}-01`, hasta: `${anio}-${mm}-${String(dias).padStart(2, '0')}` };
}

/**
 * { ingresos, gastos, saldo, otros_abonos, cuenta_principal, aviso_principal } del mes.
 * Con cuenta principal, los ingresos (y el saldo, que sale de ellos) son solo lo que entró en ella. Los abonos al resto
 * van en otros_abonos. Sin principal se mantiene el cálculo de siempre y se avisa que falta marcarla. Los traspasos no entran.
 */
export async function totalesDelMes(anio, mes) {
  const query = await consulta();
  const { desde, hasta } = rangoDelMes(anio, mes);
  const { cuentaPrincipal } = await import('./cuentasTarjetas.js');
  const principal = await cuentaPrincipal();
  const { idsDeLaPrincipal } = await import('./cuentasTarjetas.js');
  // La principal y sus tarjetas de débito vinculadas cuentan como una sola cuenta
  const ids = await idsDeLaPrincipal(principal);
  const contable = sqlContable();
  const sumar = async (tipo, usarPrincipal, distinto = false) => {
    const filtro = usarPrincipal ? `AND cuenta_id ${distinto ? 'NOT IN' : 'IN'} (${ids.map(() => '?').join(', ')})` : '';
    const [filas] = await query(
      `SELECT COALESCE(SUM(monto), 0) AS total FROM movimientos WHERE fecha BETWEEN ? AND ? AND tipo = ? AND ${contable} ${filtro}`,
      usarPrincipal ? [desde, hasta, tipo, ...ids] : [desde, hasta, tipo]
    );
    return Number(filas[0]?.total) || 0;
  };
  if (!principal) {
    const ingresos = await sumar('abono');
    const gastos = await sumar('cargo');
    return {
      ingresos, gastos, saldo: ingresos - gastos, otros_abonos: null, cuenta_principal: null,
      aviso_principal: 'Marca tu cuenta principal para calcular tu saldo'
    };
  }
  const ingresos = await sumar('abono', true);
  const gastos = await sumar('cargo');
  const otros = await sumar('abono', true, true);
  return {
    ingresos, gastos, saldo: ingresos - gastos, otros_abonos: otros,
    cuenta_principal: { id: Number(principal.id), nombre: principal.nombre_mostrar || principal.nombre },
    aviso_principal: null
  };
}
