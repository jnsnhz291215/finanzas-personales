/**
 * Pagos por partes: todo lo que pagas en partes, sea en cuotas fijas (una compra con tarjeta o con alguien: compras_cuotas) o con abonos libres (una
 * deuda con una persona, por ejemplo «le debo 300 mil a mi mamá»: deudas + abonos). Lo que otros te deben (préstamos) NO va aquí: queda en /deudas.
 *
 * Decisión de modelo: NO se creó una tabla unificada ni se movió ninguna fila. Las dos tablas ya guardan cosas distintas (la compra tiene número de
 * cuotas, valor de la cuota y día de pago; la deuda tiene un total y abonos de cualquier monto) y muchas partes del bot y de la API las leen por
 * separado, así que mezclarlas tenía riesgo y ningún beneficio. Lo común es una VISTA en código: resumenPago() entrega, para cualquier pago por
 * partes, lo mismo (modalidad, nombre, total, pagado, saldo, progreso y próximo pago). Una deuda con abonos libres ES la modalidad 'abono_libre'
 * (las deudas siempre fueron «lo que Juan debe»); las compras en cuotas son 'cuota_fija' sin ningún cambio de comportamiento.
 *
 * nombre_mostrar: en una compra es compras_cuotas.nombre_mostrar; en una deuda es deudas.descripcion (lo que /deudas ya llamaba «Renombrar»).
 * Grupos: compras_cuotas.grupo_id y, para los abonos libres, deudas.grupo_id (mismo grupos_cuotas).
 */

import { listarCompras, pagosRealesPorCompra, listarGrupos } from './cuotas.js';
import { detalleCompra, nombreDeCompra, resumenCompra } from './telegram/cuotas.js';
import { listarDeudas } from './deudasLibres.js';
import { resumenDeudas } from './deudas.js';
import { fechaHoySantiago } from './telegram/fechas.js';

export const MODALIDADES = ['cuota_fija', 'abono_libre'];

const redondear = (n) => Math.round(Number(n) || 0);

/** El nombre con que se muestra una deuda: el que le pusiste (descripcion) o, si no, la persona */
export const nombreDeDeuda = (d) => d.descripcion || d.acreedor;

/**
 * Para una compra en cuotas (detalle de detalleCompra) o una deuda con abonos (de listarDeudas) devuelve lo mismo:
 *   { id, modalidad, nombre, nombre_real, nombre_mostrar, acreedor, total, pagado, saldo, terminada, progreso, proximo_pago, grupo_id, fecha_inicio, ultimo_pago }
 * `progreso`: { tipo: 'cuotas' | 'monto', actual, total, porcentaje }. `proximo_pago`: { numero?, monto, fecha } (cuotas fijas) o null.
 */
export function resumenPago(item, { hoy = fechaHoySantiago() } = {}) {
  if (item.modalidad === 'abono_libre' || item.monto_total !== undefined && item.abonado !== undefined) {
    const total = redondear(item.monto_total);
    const pagado = redondear(item.abonado);
    const saldo = Math.max(0, total - pagado);
    return {
      id: Number(item.id),
      modalidad: 'abono_libre',
      nombre: nombreDeDeuda(item),
      nombre_real: item.acreedor,
      nombre_mostrar: item.descripcion ?? null,
      acreedor: item.acreedor,
      total,
      pagado,
      saldo,
      terminada: !item.activa || saldo === 0,
      progreso: { tipo: 'monto', actual: pagado, total, porcentaje: total > 0 ? Math.min(100, Math.round(pagado / total * 100)) : 0 },
      proximo_pago: null,
      grupo_id: item.grupo_id === null || item.grupo_id === undefined ? null : Number(item.grupo_id),
      fecha_inicio: item.fecha_inicio ? String(item.fecha_inicio).slice(0, 10) : null,
      ultimo_pago: item.ultimoAbono ?? null,
      activa: Boolean(item.activa)
    };
  }

  // Cuota fija: `item` es el detalle de detalleCompra({ compra, total, pagadas, cuota, pagado, debe, quedan, terminada })
  const c = item.compra;
  const r = resumenCompra(c, hoy);
  return {
    id: Number(c.id),
    modalidad: 'cuota_fija',
    nombre: nombreDeCompra(c),
    nombre_real: c.alias,
    nombre_mostrar: c.nombre_mostrar ?? null,
    acreedor: c.acreedor,
    total: redondear(item.pagado + item.debe),
    pagado: redondear(item.pagado),
    saldo: redondear(item.debe),
    terminada: item.terminada,
    progreso: { tipo: 'cuotas', actual: item.pagadas, total: item.total, porcentaje: item.total > 0 ? Math.min(100, Math.round(item.pagadas / item.total * 100)) : 0 },
    proximo_pago: r.proximaCuota ? { numero: r.proximaCuota, monto: redondear(item.cuota), fecha: r.proximaFecha } : null,
    grupo_id: c.grupo_id ?? null,
    fecha_inicio: c.fecha_inicio ? String(c.fecha_inicio).slice(0, 10) : null,
    ultimo_pago: null,
    activa: !item.terminada
  };
}

/**
 * Todo lo que pagas en partes: { cuotasFijas: [resumen], abonosLibres: [resumen], prestamosQueDebes: [{ persona, saldo }], detalles } (primero las cuotas fijas).
 * `detalles` son los detalleCompra, para quien necesite más datos de las compras (la API).
 */
export async function listarPagosPorPartes({ hoy = fechaHoySantiago(), incluirCerrados = true } = {}) {
  const compras = await listarCompras({ incluirTerminadas: incluirCerrados });
  const pagos = await pagosRealesPorCompra();
  const detalles = compras.map(c => detalleCompra(c, pagos));
  const libres = await listarDeudas({ incluirCerradas: false });
  // Un préstamo que le debes a alguien (saldo negativo en /deudas) también es algo que debes: se muestra aparte, solo de lectura
  const prestamosQueDebes = (await resumenDeudas()).filter(r => r.saldo < -0.5).map(r => ({ persona: r.persona, saldo: Math.abs(r.saldo) }));
  return {
    cuotasFijas: detalles.map(d => resumenPago(d, { hoy })),
    abonosLibres: libres.map(d => resumenPago({ ...d, modalidad: 'abono_libre' }, { hoy })),
    prestamosQueDebes,
    detalles
  };
}

/** Lo que debes (suma de saldos de los pagos por partes y de los préstamos que debes) y lo que te deben, como dos datos separados */
export async function totalesDeudas({ hoy = fechaHoySantiago() } = {}) {
  const { cuotasFijas, abonosLibres, prestamosQueDebes } = await listarPagosPorPartes({ hoy, incluirCerrados: false });
  const debes = cuotasFijas.reduce((s, p) => s + p.saldo, 0) + abonosLibres.reduce((s, p) => s + p.saldo, 0) + prestamosQueDebes.reduce((s, p) => s + p.saldo, 0);
  const teDeben = (await resumenDeudas()).filter(r => r.saldo > 0.5).reduce((s, r) => s + r.saldo, 0);
  return { debes: redondear(debes), te_deben: redondear(teDeben) };
}

/** Los grupos con sus miembros de las dos modalidades: [{ id, nombre, acreedor, cuota_mensual, pagado, saldo, miembros: [{ id, modalidad }] }] */
export async function gruposConMiembros(pagos) {
  const grupos = await listarGrupos();
  const todos = [...pagos.cuotasFijas, ...pagos.abonosLibres];
  return grupos.map(g => {
    const items = todos.filter(p => p.grupo_id === g.id);
    return {
      id: g.id,
      nombre: g.nombre,
      acreedor: g.acreedor,
      cuota_mensual: items.filter(p => p.modalidad === 'cuota_fija' && !p.terminada).reduce((s, p) => s + (p.proximo_pago?.monto ?? 0), 0),
      pagado: items.reduce((s, p) => s + p.pagado, 0),
      saldo: items.reduce((s, p) => s + p.saldo, 0),
      miembros: items.map(p => ({ id: p.id, modalidad: p.modalidad }))
    };
  }).filter(g => g.miembros.length > 0);
}

/** Pone abonos libres (deudas) en un grupo; grupoId null los saca */
export async function asignarGrupoADeudas(deudaIds, grupoId) {
  if (deudaIds.length === 0) return 0;
  const query = (await import('./db.js')).query;
  const [r] = await query(`UPDATE deudas SET grupo_id = ? WHERE id IN (${deudaIds.map(() => '?').join(', ')})`, [grupoId, ...deudaIds]);
  return Number(r.affectedRows ?? 0);
}
