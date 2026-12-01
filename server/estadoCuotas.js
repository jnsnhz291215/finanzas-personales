/**
 * El estado de cada cuota de un pago por partes que sale de las cartolas de una tarjeta de crédito, y el contador de cuotas pagadas.
 *
 * Una cuota está en una de estas situaciones (la fecha de vencimiento es la de la CARTOLA donde se facturó, no la de la compra):
 *   pagada               la cartola donde se facturó ya tiene su pago (archivos_importados.pago_*): se encontró la transferencia del total o se confirmó a mano.
 *                        También las cuotas anteriores a la primera que aparece en las cartolas cargadas (se pagaron antes: «anterior»).
 *   facturada_sin_vencer su cartola todavía no vence: no se da por pagada.
 *   facturada_impaga     su cartola ya venció y no hay pago registrado.
 *   futura               todavía no se factura.
 *   sin_cartola          está entre dos cuotas que sí aparecen, pero ninguna cartola cargada la trae (hay que subir esa cartola).
 *
 * El contador `cuotas_pagadas` sale de UNA sola función (contadorDeCompra) y lo usan el contador x/N, la barra, «pagado» y «se debe»: la cuota x/y más alta que traen las
 * cartolas de esa compra (la cartola es la fuente) o, si fuera mayor, las cuotas con su pago encontrado. Si no coinciden (la cartola trae hasta la 7/12 pero los pagos
 * encontrados cubren menos), se usa el x de la cartola y queda una nota en el detalle. Cada cuota conserva su estado (pagada, facturada sin vencer, impaga...).
 * Solo se recalcula en las compras que salen de una cartola (compras_cuotas.cuenta_id); las demás llevan su contador a mano.
 */

import { fechaHoySantiago } from './telegram/fechas.js';

async function consulta() {
  return (await import('./db.js')).query;
}

export const ESTADOS_CUOTA = ['pagada', 'facturada_sin_vencer', 'facturada_impaga', 'futura', 'sin_cartola'];

export const ETIQUETA_ESTADO = {
  pagada: 'Pagada',
  facturada_sin_vencer: 'Facturada, sin vencer',
  facturada_impaga: 'Facturada, impaga',
  futura: 'Futura',
  sin_cartola: 'Sin cartola'
};

const dia = (f) => (f ? String(f).slice(0, 10) : null);

/**
 * Estado de la cuota que trae una cartola: `vista` = { numero, fecha, vencimiento, pago_fecha, pago_movimiento_id, pago_origen, facturacion }.
 * Sin vencimiento conocido se usa el mes de la compra: si es posterior al actual, la cartola es de un mes que no ha llegado.
 */
export function estadoDeVista(vista, hoy) {
  if (vista.pago_fecha || vista.pago_movimiento_id || vista.pago_origen) {
    return { estado: 'pagada', pago: { fecha: dia(vista.pago_fecha), movimiento_id: vista.pago_movimiento_id ?? null, origen: vista.pago_origen ?? null } };
  }
  const vence = dia(vista.vencimiento);
  if (vence) return { estado: vence > hoy ? 'facturada_sin_vencer' : 'facturada_impaga', pago: null };
  const mesCartola = String(vista.facturacion ?? vista.fecha ?? '').slice(0, 7);
  return { estado: mesCartola && mesCartola > hoy.slice(0, 7) ? 'facturada_sin_vencer' : 'facturada_impaga', pago: null };
}

/**
 * Los estados de las cuotas 1..total. `vistas`: las cuotas que traen las cartolas cargadas (puede haber varias del mismo número: gana la más reciente).
 * Devuelve [{ numero, estado, fecha_cargo, vencimiento, pago, anterior? }].
 */
export function estadosDeCuotas({ total, vistas, hoy = fechaHoySantiago() }) {
  const porNumero = new Map();
  for (const v of vistas) {
    const n = Number(v.numero);
    if (!Number.isInteger(n) || n < 1) continue;
    const previa = porNumero.get(n);
    if (!previa || String(v.fecha) > String(previa.fecha)) porNumero.set(n, v);
  }
  const numeros = [...porNumero.keys()];
  const primera = numeros.length ? Math.min(...numeros) : null;
  const ultima = numeros.length ? Math.max(...numeros) : null;
  const salida = [];
  for (let n = 1; n <= Number(total); n++) {
    const v = porNumero.get(n);
    if (v) {
      const e = estadoDeVista(v, hoy);
      salida.push({ numero: n, estado: e.estado, fecha_cargo: dia(v.fecha), vencimiento: dia(v.vencimiento), pago: e.pago });
    } else if (primera !== null && n < primera) {
      // Antes de la primera cuota que aparece en las cartolas cargadas: se pagó antes de que empezaran
      salida.push({ numero: n, estado: 'pagada', fecha_cargo: null, vencimiento: null, pago: null, anterior: true });
    } else if (primera !== null && n < ultima) {
      salida.push({ numero: n, estado: 'sin_cartola', fecha_cargo: null, vencimiento: null, pago: null });
    } else {
      salida.push({ numero: n, estado: 'futura', fecha_cargo: null, vencimiento: null, pago: null });
    }
  }
  return salida;
}

/** Cuántas cuotas están pagadas */
export const contarPagadas = (estados) => estados.filter(e => e.estado === 'pagada').length;

/**
 * El contador de una compra que sale de una cartola: { pagadas, hastaCartola, pagosEncontrados, nota }. Pura. `estados` son los de estadosDeCuotas.
 *  - hastaCartola: la cuota x/y más alta vista en las cartolas.
 *  - pagosEncontrados: las cuotas con su pago encontrado (más las anteriores a la primera cartola).
 *  - pagadas: la mayor de las dos (nunca pasa del total). Si no coinciden, `nota` lo explica.
 */
export function contadorDeCompra({ total, estados }) {
  const vistas = estados.filter(e => e.fecha_cargo).map(e => Number(e.numero));
  const hastaCartola = vistas.length ? Math.max(...vistas) : 0;
  const pagosEncontrados = contarPagadas(estados);
  const pagadas = Math.min(Number(total), Math.max(hastaCartola, pagosEncontrados));
  const nota = hastaCartola > 0 && pagosEncontrados !== hastaCartola
    ? `La cartola trae hasta la cuota ${hastaCartola}/${total}${pagosEncontrados < hastaCartola ? `, pero los pagos encontrados cubren ${pagosEncontrados}` : `, y los pagos encontrados cubren ${pagosEncontrados}`}: se usa la de la cartola.`
    : null;
  return { pagadas, hastaCartola, pagosEncontrados, nota };
}

/** Las cuotas que faltan entre dos que sí aparecen (para decirlo: «aparece la 2/12 y la 4/12 pero no la 3/12») */
export function numerosFaltantes(numeros) {
  const lista = [...new Set(numeros.map(Number))].sort((a, b) => a - b);
  if (lista.length < 2) return [];
  const faltan = [];
  for (let n = lista[0] + 1; n < lista.at(-1); n++) if (!lista.includes(n)) faltan.push(n);
  return faltan;
}

/** Los estados de una compra que sale de una cartola (la lee de sus movimientos y de las cartolas donde se facturó). null si no es de cartola. */
export async function estadoDeCompra(compraId, hoy = fechaHoySantiago()) {
  const query = await consulta();
  const [compras] = await query('SELECT id, total_cuotas, cuotas_pagadas, cuenta_id FROM compras_cuotas WHERE id = ?', [compraId]);
  const compra = compras[0];
  if (!compra) return null;
  if (compra.cuenta_id === null || compra.cuenta_id === undefined) {
    // Una compra con el contador a mano (la tarjeta de otra persona): pagadas hasta el contador y el resto futuras
    const pagadas = Number(compra.cuotas_pagadas);
    return {
      deCartola: false,
      cuotas: Array.from({ length: Number(compra.total_cuotas) }, (_, i) => ({
        numero: i + 1, estado: i + 1 <= pagadas ? 'pagada' : 'futura', fecha_cargo: null, vencimiento: null, pago: null
      }))
    };
  }
  const [filas] = await query(
    `SELECT m.numero_cuota, m.fecha, a.vencimiento, a.facturacion, a.pago_fecha, a.pago_movimiento_id, a.pago_origen
     FROM movimientos m LEFT JOIN archivos_importados a ON a.ruta_archivo = m.importado_de
     WHERE m.compra_cuota_id = ? AND m.duplicado_de IS NULL AND m.numero_cuota IS NOT NULL`,
    [compraId]
  );
  const vistas = filas.map(f => ({
    numero: Number(f.numero_cuota), fecha: dia(f.fecha), vencimiento: f.vencimiento, facturacion: f.facturacion,
    pago_fecha: f.pago_fecha, pago_movimiento_id: f.pago_movimiento_id === null ? null : Number(f.pago_movimiento_id), pago_origen: f.pago_origen
  }));
  const estados = estadosDeCuotas({ total: Number(compra.total_cuotas), vistas, hoy });
  return { deCartola: true, cuotas: estados, contador: contadorDeCompra({ total: Number(compra.total_cuotas), estados }) };
}

/**
 * Deja el contador de una compra que sale de una cartola en la cantidad de cuotas pagadas (los pagos encontrados). Devuelve { antes, despues } o null si
 * no corresponde (la compra no sale de una cartola).
 */
export async function recalcularContador(compraId, hoy = fechaHoySantiago()) {
  const estado = await estadoDeCompra(compraId, hoy);
  if (!estado?.deCartola) return null;
  const query = await consulta();
  const [filas] = await query('SELECT total_cuotas, cuotas_pagadas FROM compras_cuotas WHERE id = ?', [compraId]);
  const total = Number(filas[0].total_cuotas);
  const antes = Number(filas[0].cuotas_pagadas);
  const despues = Math.min(total, estado.contador.pagadas);
  if (despues !== antes) {
    await query('UPDATE compras_cuotas SET cuotas_pagadas = ?, terminada = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?', [despues, despues >= total ? 1 : 0, compraId]);
  }
  return { antes, despues, nota: estado.contador.nota };
}

/** Recalcula el contador de todas las compras que salen de una cartola. Devuelve cuántas cambiaron: [{ id, antes, despues }] */
export async function recalcularContadores(hoy = fechaHoySantiago()) {
  const query = await consulta();
  const [compras] = await query('SELECT id FROM compras_cuotas WHERE cuenta_id IS NOT NULL');
  const cambios = [];
  for (const c of compras) {
    const r = await recalcularContador(Number(c.id), hoy);
    if (r && r.antes !== r.despues) cambios.push({ id: Number(c.id), ...r });
  }
  return cambios;
}

/** Las cuotas facturadas, con su cartola vencida y sin pago registrado (para decirlo en Sincronizar) */
export async function cuotasImpagas(hoy = fechaHoySantiago()) {
  const query = await consulta();
  const [compras] = await query('SELECT id, alias, nombre_mostrar, acreedor, total_cuotas, cuenta_id FROM compras_cuotas WHERE cuenta_id IS NOT NULL AND activa = 1');
  const salida = [];
  for (const c of compras) {
    const estado = await estadoDeCompra(Number(c.id), hoy);
    for (const q of estado?.cuotas ?? []) {
      if (q.estado === 'facturada_impaga') salida.push({ compra_id: Number(c.id), nombre: c.nombre_mostrar || c.alias, cuenta_id: Number(c.cuenta_id), total: Number(c.total_cuotas), ...q });
    }
  }
  return salida;
}
