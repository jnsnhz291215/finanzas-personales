/**
 * El resumen de compras en cuotas de lo que está en espera: una línea por compra (comercio normalizado + valor de la cuota + total de cuotas), no una por
 * movimiento. Lo usan Telegram (el mensaje «Compras en cuotas») y la app (Revisar en espera → Compras en cuotas).
 *
 * Entran los cargos de tarjetas de crédito que traen un patrón x/y y no tienen otra duda (categoría incierta y «cartola sin vencer» no cuentan como duda).
 * Cada cuota se clasifica con el vencimiento de SU cartola (regla 4c): facturada vencida o facturada sin vencer (esa no se da por pagada).
 * Si la compra ya existe como pago por partes, se suman las cuotas que ya se habían leído en cartolas anteriores.
 */

import { cuotaDe, glosaNormalizada, nombreDeCompraDesdeGlosa, mismoValorCuota } from '../reglasCartola.js';
import { estadoDeVista, numerosFaltantes, estadoDeCompra } from '../estadoCuotas.js';
import { nombreDeMes } from '../cartolaAdelantada.js';
import { fechaHoySantiago } from '../telegram/fechas.js';

async function consulta() {
  return (await import('../db.js')).query;
}

/** Motivos que no impiden confirmar una compra en cuotas junto a las demás */
const MOTIVOS_CUOTA = [null, undefined, 'categoria_incierta', 'cartola_sin_vencer'];

const clp = (n) => `$${Math.round(Number(n)).toLocaleString('es-CL')}`;
const unir = (lista) => (lista.length <= 1 ? lista.join('') : `${lista.slice(0, -1).join(', ')} y ${lista.at(-1)}`);

/** ¿Este pendiente es una cuota de una tarjeta de crédito que se puede resolver en bloque? */
export const esCuotaEnBloque = (m, tiposDeCuenta) =>
  m.tipo === 'cargo' && Boolean(m.cuenta_id) && tiposDeCuenta.get(Number(m.cuenta_id)) === 'tarjeta_credito'
  && Boolean(m.cuota ?? (m.cuota_actual && m.cuota_total)) && MOTIVOS_CUOTA.includes(m.motivo_codigo ?? null);

/** La frase de una compra: «Apple, cuota de $X, 7 de 12 facturadas; la de noviembre está facturada pero todavía no vence, así que no se da por pagada» */
export function lineaDeCompra({ nombre, monto, total, facturadas, sinVencer, faltantes, impagas = 0 }) {
  let t = `${nombre}, cuota de ${clp(monto)}, ${facturadas} de ${total} facturadas`;
  if (sinVencer.length === 1) t += `; la de ${nombreDeMes(sinVencer[0].fecha.slice(0, 7))} está facturada pero todavía no vence, así que no se da por pagada`;
  else if (sinVencer.length > 1) {
    t += `; las de ${unir(sinVencer.map(q => nombreDeMes(q.fecha.slice(0, 7))))} están facturadas pero todavía no vencen, así que no se dan por pagadas`;
  }
  if (impagas > 0) t += `; ${impagas === 1 ? '1 cuota vencida sin pago registrado' : `${impagas} cuotas vencidas sin pago registrado`}`;
  if (faltantes.length === 1) t += `; falta la cuota ${faltantes[0]}/${total} (no aparece en ninguna cartola cargada)`;
  else if (faltantes.length > 1) t += `; faltan las cuotas ${unir(faltantes.map(n => `${n}/${total}`))} (no aparecen en ninguna cartola cargada)`;
  return t;
}

/**
 * Agrupa los pendientes en compras en cuotas. Devuelve { compras: [...], restantes: pendientes que no son cuotas en bloque }.
 * Cada compra: { clave, nombre, monto, total, cuenta_id, cuenta, ids, n, facturadas, sinVencer: [{numero, fecha, vence}], vencidas, faltantes, linea, compra_id }
 */
export async function resumirCuotas(pendientes, hoy = fechaHoySantiago()) {
  const query = await consulta();
  const [cuentas] = await query('SELECT id, tipo FROM cuentas');
  const tipos = new Map(cuentas.map(c => [Number(c.id), c.tipo]));
  const candidatos = pendientes.filter(m => esCuotaEnBloque(m, tipos));
  const restantes = pendientes.filter(m => !candidatos.includes(m));

  const grupos = [];
  for (const m of candidatos) {
    const c = cuotaDe({ descripcion: m.descripcion, cuota: m.cuota ? { actual: m.cuota.numero, total: m.cuota.total } : null })
      ?? { actual: Number(m.cuota_actual), total: Number(m.cuota_total) };
    const glosa = glosaNormalizada(m.descripcion);
    if (!glosa) { restantes.push(m); continue; }
    let g = grupos.find(x => x.cuenta_id === Number(m.cuenta_id) && x.glosa === glosa && x.total === c.total && mismoValorCuota(x.monto, m.monto));
    if (!g) {
      g = { clave: `${m.cuenta_id}|${glosa}|${c.total}|${Math.round(Number(m.monto))}`, glosa, cuenta_id: Number(m.cuenta_id), cuenta: m.cuenta ?? null, total: c.total, monto: Math.round(Number(m.monto)), movimientos: [], descripcion: m.descripcion };
      grupos.push(g);
    }
    g.movimientos.push({ m, numero: c.actual });
  }

  const [compras] = await query('SELECT id, alias, alias_cartola, nombre_mostrar, monto_cuota, total_cuotas, cuenta_id FROM compras_cuotas WHERE cuenta_id IS NOT NULL');
  const salida = [];
  for (const g of grupos) {
    const existente = compras.find(c => Number(c.cuenta_id) === g.cuenta_id && glosaNormalizada(c.alias_cartola || c.alias) === g.glosa
      && Number(c.total_cuotas) === g.total && mismoValorCuota(c.monto_cuota, g.monto));
    const vistas = new Map();
    if (existente) {
      const estado = await estadoDeCompra(Number(existente.id), hoy);
      for (const q of estado?.cuotas ?? []) if (q.fecha_cargo) vistas.set(q.numero, { numero: q.numero, fecha: q.fecha_cargo, vence: q.vencimiento, estado: q.estado });
    }
    for (const { m, numero } of g.movimientos) {
      if (vistas.has(numero)) continue;
      const e = estadoDeVista({ numero, fecha: m.fecha, vencimiento: m.vence ?? null, facturacion: null }, hoy);
      vistas.set(numero, { numero, fecha: m.fecha, vence: m.vence ?? null, estado: e.estado });
    }
    const numeros = [...vistas.keys()].sort((a, b) => a - b);
    const sinVencer = numeros.map(n => vistas.get(n)).filter(q => q.estado === 'facturada_sin_vencer');
    const impagas = numeros.map(n => vistas.get(n)).filter(q => q.estado === 'facturada_impaga').length;
    const faltantes = numerosFaltantes(numeros);
    const facturadas = numeros.at(-1) ?? 0;
    const nombre = existente?.nombre_mostrar || existente?.alias || nombreDeCompraDesdeGlosa(g.descripcion);
    salida.push({
      clave: g.clave, nombre, monto: g.monto, total: g.total, cuenta_id: g.cuenta_id, cuenta: g.cuenta,
      ids: g.movimientos.map(x => x.m.id), n: g.movimientos.length,
      // Las cuotas que están en espera (para revisarlas una por una)
      pendientes: g.movimientos.map(({ m, numero }) => ({ id: m.id, numero, fecha: m.fecha, vence: m.vence ?? null, monto: Number(m.monto), estado: vistas.get(numero)?.estado ?? null })).sort((a, b) => a.numero - b.numero), facturadas, sinVencer, vencidas: numeros.length - sinVencer.length, faltantes,
      compra_id: existente ? Number(existente.id) : null,
      linea: lineaDeCompra({ nombre, monto: g.monto, total: g.total, facturadas, sinVencer, faltantes, impagas })
    });
  }
  salida.sort((a, b) => b.n - a.n || a.nombre.localeCompare(b.nombre));
  return { compras: salida, restantes };
}

/** Los cobros que no son cuotas, agrupados por glosa normalizada (con cantidad y total): { clave, glosa, cuenta_id, cuenta, tipo, ids, n, total, duda } */
export function agruparOtrosCobros(pendientes, { glosaVisible, claveDeGrupo, esDudaReal }) {
  const mapa = new Map();
  for (const m of pendientes) {
    const k = claveDeGrupo(m) ?? `id:${m.id}`;
    let g = mapa.get(k);
    if (!g) {
      g = { clave: k, glosa: glosaVisible(m.descripcion) || m.descripcion, cuenta_id: m.cuenta_id ?? null, cuenta: m.cuenta ?? null, tipo: m.tipo, ids: [], n: 0, total: 0, duda: false };
      mapa.set(k, g);
    }
    g.ids.push(m.id);
    g.n++;
    g.total += Number(m.monto);
    if (esDudaReal(m)) g.duda = true;
  }
  return [...mapa.values()].sort((a, b) => b.n - a.n || Math.abs(b.total) - Math.abs(a.total));
}
