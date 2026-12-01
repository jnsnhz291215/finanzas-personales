/**
 * Las compras en cuotas que traen las cartolas de una tarjeta de crédito se convierten en pagos por partes (modalidad cuota_fija): descripción, valor de la
 * cuota, total de cuotas, cuota actual y tarjeta (compras_cuotas.cuenta_id). La misma compra en varias cartolas (cuota 1, 2, 3...) es UNA sola fila que avanza.
 *
 * El contador de cuotas pagadas toma la cuota de la cartola, salvo en una cartola que todavía no vence (facturada, no pagada): ahí queda en la cuota anterior.
 * Cada movimiento de la cartola queda ligado a su compra (compra_cuota_id y numero_cuota), así no cuenta dos veces en el plan. Sincronizar no recalcula el
 * contador de estas compras (lo mandan las cartolas).
 */

import { cuotaDe, glosaNormalizada, nombreDeCompraDesdeGlosa, mismoValorCuota, cuotasPagadasSegunCartola } from './reglasCartola.js';
import { aliasDisponible } from './cuotas.js';

async function consulta() {
  return (await import('./db.js')).query;
}

/** La fecha en que habría empezado la compra: la de esta cuota menos (actual - 1) meses */
function fechaInicioEstimada(fecha, actual) {
  const [a, m, d] = String(fecha).slice(0, 10).split('-').map(Number);
  const desdeMes = (a * 12 + (m - 1)) - (actual - 1);
  const anio = Math.floor(desdeMes / 12);
  const mes = (desdeMes % 12) + 1;
  return `${anio}-${String(mes).padStart(2, '0')}-${String(Math.min(d, 28)).padStart(2, '0')}`;
}

/**
 * Registra las cuotas de una lista de movimientos YA guardados de una tarjeta de crédito.
 *   cuenta: { id, nombre, nombre_mostrar, titular }      movimientos: [{ id, fecha, descripcion, monto, tipo, cuota? }]
 *   sinVencer: la cartola es de un estado que todavía no vence
 * Devuelve { creadas, actualizadas, ligados, compras: [ids] }. No crea nada si no hay cuotas; nunca lanza por un movimiento: el que falla se salta.
 */
export async function registrarCuotasDeCartola({ cuenta, movimientos, sinVencer = false }) {
  const query = await consulta();
  const salida = { creadas: 0, actualizadas: 0, ligados: 0, compras: [], creadasIds: [], movimientosLigados: [] };
  const candidatos = (movimientos ?? [])
    .filter(m => m.tipo === 'cargo' && cuotaDe(m))
    .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
  if (candidatos.length === 0) return salida;

  const [compras] = await query(
    'SELECT id, alias, alias_cartola, acreedor, monto_cuota, total_cuotas, cuotas_pagadas FROM compras_cuotas WHERE cuenta_id = ?', [cuenta.id]
  );
  const [todas] = await query('SELECT id, alias, monto_cuota, acreedor FROM compras_cuotas');
  const acreedor = String(cuenta.titular || cuenta.nombre_mostrar || cuenta.nombre).slice(0, 100);

  for (const m of candidatos) {
    try {
      const { actual, total } = cuotaDe(m);
      const glosa = glosaNormalizada(m.descripcion);
      if (!glosa) continue;
      const monto = Math.round(Number(m.monto));
      const pagadas = Math.min(total, cuotasPagadasSegunCartola(actual, { sinVencer }));

      let compra = compras.find(c => glosaNormalizada(c.alias_cartola || c.alias) === glosa && Number(c.total_cuotas) === total && mismoValorCuota(c.monto_cuota, monto));
      if (compra) {
        if (pagadas > Number(compra.cuotas_pagadas)) {
          await query(
            'UPDATE compras_cuotas SET cuotas_pagadas = ?, terminada = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?',
            [pagadas, pagadas >= total ? 1 : 0, compra.id]
          );
          compra.cuotas_pagadas = pagadas;
          salida.actualizadas++;
        }
      } else {
        const alias = aliasDisponible(nombreDeCompraDesdeGlosa(m.descripcion), monto, todas.filter(c => String(c.acreedor).toLowerCase() === acreedor.toLowerCase()));
        const [r] = await query(
          `INSERT INTO compras_cuotas (alias, alias_cartola, acreedor, monto_cuota, total_cuotas, cuotas_pagadas, fecha_inicio, terminada, cuenta_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [alias, glosa.slice(0, 100), acreedor, monto, total, pagadas, fechaInicioEstimada(m.fecha, actual), pagadas >= total ? 1 : 0, cuenta.id]
        );
        compra = { id: Number(r.insertId), alias, alias_cartola: glosa, acreedor, monto_cuota: monto, total_cuotas: total, cuotas_pagadas: pagadas };
        compras.push(compra);
        todas.push({ id: compra.id, alias, monto_cuota: monto, acreedor });
        salida.creadas++;
        salida.creadasIds.push(compra.id);
      }
      if (!salida.compras.includes(Number(compra.id))) salida.compras.push(Number(compra.id));
      const [lig] = await query(
        'UPDATE movimientos SET compra_cuota_id = ?, numero_cuota = ? WHERE id = ? AND compra_cuota_id IS NULL', [compra.id, actual, m.id]
      );
      if (Number(lig.affectedRows ?? 0) > 0) {
        salida.ligados++;
        salida.movimientosLigados.push(m.id);
      }
    } catch (error) {
      console.error('Error al registrar una cuota de cartola:', error.code ?? error.name);
    }
  }
  return salida;
}

