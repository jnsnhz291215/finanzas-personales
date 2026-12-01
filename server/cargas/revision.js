/**
 * Revisión de los movimientos en espera (los que dejan las cargas): agrupar, ordenar, aceptar los que no tienen dudas y acciones masivas. Lo usan el bot de
 * Telegram (/pendientes) y la app (Carga → «Revisar en espera»), y los dos miran la misma tabla: lo que se resuelve en uno no se vuelve a preguntar en el otro.
 *
 *  - AGRUPAR: los movimientos con la misma glosa normalizada (sin números, fechas ni espacios extra), la misma cuenta y el mismo sentido (cargo o abono)
 *    se muestran una sola vez, con su cantidad y su total.
 *  - ORDEN: primero los grupos más grandes, después las dudas reales (un monto, una fecha o una cuenta rara, o un posible duplicado) y al final los sueltos.
 *  - SIN DUDAS: una categoría faltante o incierta NO es una duda: se acepta como «Sin categoría». Solo son dudas los montos, fechas o cuentas inciertos y los
 *    posibles duplicados (y los flujos especiales: traspasos, pago de una cartola, cartola sin vencer...).
 *  - APRENDER: al elegir una categoría se puede recordar para esa glosa; eso crea una regla de categoría (la misma tabla de reglas de siempre).
 */

import { glosaNormalizada, glosaVisible, fragmentoParaRegla } from '../reglasCartola.js';
import { filaEspera, obtenerEspera, editarEspera, aceptarEspera, descartarEspera } from './cargas.js';
import { resumirCuotas } from './resumenCuotas.js';

async function consulta() {
  return (await import('../db.js')).query;
}

/** Motivos que tienen su propio flujo de preguntas: nunca se agrupan ni se aceptan en bloque */
const FLUJOS_ESPECIALES = ['posible_traspaso', 'traspaso_sin_par', 'cuota_mp', 'cartola_adelantada', 'pago_cartola', 'cartola_sin_vencer', 'ocr_inseguro', 'sincronizacion', 'propuesta_fijo', 'pago_fijo_persona'];

export const esFlujoEspecial = (m) => FLUJOS_ESPECIALES.includes(m.motivo_codigo);

/** ¿Es una duda real? Sin cuenta, o con cualquier motivo salvo la categoría (faltante o incierta, que se acepta como «Sin categoría») */
export function esDudaReal(m) {
  if (!m.cuenta_id) return true;
  return Boolean(m.motivo_codigo) && m.motivo_codigo !== 'categoria_incierta';
}

/** La razón corta por la que un movimiento es una duda (para decir por qué no se aceptó) */
export function razonDeDuda(m) {
  if (!m.cuenta_id) return 'cuenta incierta';
  switch (m.motivo_codigo) {
    case 'duplicado': return 'posible duplicado';
    case 'sin_cuenta': return 'cuenta incierta';
    case 'cartola_sin_vencer': return 'cartola sin vencer: pago no confirmado';
    case 'cartola_adelantada': return 'cartola adelantada';
    case 'pago_cartola': return 'pago de una cartola por confirmar';
    case 'posible_traspaso': return 'posible traspaso entre tus cuentas';
    case 'traspaso_sin_par': return 'traspaso sin su otro lado';
    case 'cuota_mp': return 'cuota de Mercado Pago por revisar';
    case 'ocr_inseguro': return 'monto o fecha leídos con poca seguridad';
    case 'sincronizacion': return 'lo encontró Sincronizar';
    case 'propuesta_fijo': return 'posible gasto fijo por confirmar';
    case 'pago_fijo_persona': return 'transferencia a revisar: ¿incluye un gasto fijo?';
    default: return m.motivo ? String(m.motivo).replace(/\.$/, '').toLowerCase() : 'duda';
  }
}

/** La clave de un grupo: glosa normalizada + cuenta + sentido. null si el movimiento no se agrupa. */
export function claveDeGrupo(m) {
  if (esFlujoEspecial(m)) return null;
  const glosa = glosaNormalizada(m.descripcion);
  if (!glosa) return null;
  return `${glosa}|${m.cuenta_id ?? ''}|${m.tipo}`;
}

const sumar = (lista) => lista.reduce((s, m) => s + Number(m.monto), 0);

/**
 * De la lista de pendientes arma los elementos a mostrar, en orden. `sinAgrupar`: claves de grupo que se pidió ver una por una.
 * Cada elemento: { grupo: boolean, clave, ids, n, total, representante (el primer movimiento), movimientos, duda: boolean }
 */
export function ordenarYAgrupar(pendientes, { sinAgrupar = new Set() } = {}) {
  const porClave = new Map();
  const sueltos = [];
  for (const m of pendientes) {
    const k = claveDeGrupo(m);
    if (k && !sinAgrupar.has(k)) {
      const lista = porClave.get(k) ?? [];
      lista.push(m);
      porClave.set(k, lista);
    } else sueltos.push(m);
  }
  const grupos = [];
  for (const [clave, lista] of porClave) {
    if (lista.length >= 2) {
      grupos.push({
        grupo: true, clave, ids: lista.map(m => m.id), n: lista.length, total: sumar(lista), representante: lista[0], movimientos: lista,
        duda: lista.some(esDudaReal)
      });
    } else sueltos.push(lista[0]);
  }
  grupos.sort((a, b) => b.n - a.n || Math.abs(b.total) - Math.abs(a.total));

  const uno = (m) => ({ grupo: false, clave: claveDeGrupo(m), ids: [m.id], n: 1, total: Number(m.monto), representante: m, movimientos: [m], duda: esDudaReal(m) });
  const dudas = sueltos.filter(esDudaReal).map(uno);
  const resto = sueltos.filter(m => !esDudaReal(m));
  const conCategoria = resto.filter(m => m.categoria_id).map(uno);
  const sinCategoria = resto.filter(m => !m.categoria_id).map(uno);
  return [...grupos, ...dudas, ...conCategoria, ...sinCategoria];
}

/**
 * Los abonos de una cartola de tarjeta de crédito son pago_tarjeta (el pago de la tarjeta: no son gasto ni ingreso), sea cual sea su glosa («MONTO CANCELADO», «PAGO»,
 * «ABONO»...). No se preguntan: se guardan como pago_tarjeta. Los que tienen una duda real (un posible duplicado, por ejemplo) siguen esperando. Después, Sincronizar
 * y el fin de la carga intentan calzarlos con la transferencia desde la cuenta de `pago_tarjeta_total`, como siempre.
 * Devuelve { encontrados, aceptados, ids }; con `aplicar: false` solo cuenta.
 */
export async function aceptarPagosDeTarjeta({ cargaId = null, aplicar = true } = {}) {
  const query = await consulta();
  const [filas] = await query(
    `SELECT e.id FROM movimientos_en_espera e JOIN cuentas c ON c.id = e.cuenta_id
     WHERE e.estado = 'pendiente' AND e.tipo = 'abono' AND c.tipo = 'tarjeta_credito'
       AND (e.motivo_codigo IS NULL OR e.motivo_codigo = 'categoria_incierta') ${cargaId ? 'AND e.carga_id = ?' : ''}
     ORDER BY e.id`,
    cargaId ? [cargaId] : []
  );
  const ids = filas.map(f => Number(f.id));
  if (!aplicar || ids.length === 0) return { encontrados: ids.length, aceptados: 0, ids };
  let aceptados = 0;
  for (const id of ids) {
    const r = await aceptarEspera(id);
    if (r.ok) aceptados++;
  }
  return { encontrados: ids.length, aceptados, ids };
}

/** Todos los movimientos en espera pendientes (de todas las cargas), sin los que esperan su vencimiento */
export async function pendientesDeTodas({ cargaId = null } = {}) {
  const query = await consulta();
  // Los abonos de una tarjeta de crédito ya son pago_tarjeta: no entran a ninguna revisión
  try {
    await aceptarPagosDeTarjeta({ cargaId });
  } catch (error) {
    console.error('Error al guardar los pagos de tarjeta en espera:', error.code ?? error.name);
  }
  const [filas] = await query(
    `SELECT * FROM movimientos_en_espera WHERE estado = 'pendiente' AND preguntado <> 1 ${cargaId ? 'AND carga_id = ?' : ''} ORDER BY carga_id, orden, id`,
    cargaId ? [cargaId] : []
  );
  return filas.map(filaEspera);
}

/**
 * Acepta todos los que no tienen dudas. Una categoría faltante o incierta no cuenta como duda: se acepta como «Sin categoría».
 * Devuelve { aceptados, quedan: [{ id, razon }], porRazon: { razón: cantidad } }.
 */
export async function aceptarSinDudas({ cargaId = null } = {}) {
  const pendientes = await pendientesDeTodas({ cargaId });
  const salida = { aceptados: 0, quedan: [], porRazon: {} };
  const dejar = (m, razon) => {
    salida.quedan.push({ id: m.id, razon });
    salida.porRazon[razon] = (salida.porRazon[razon] ?? 0) + 1;
  };
  for (const m of pendientes) {
    if (esDudaReal(m)) {
      dejar(m, razonDeDuda(m));
      continue;
    }
    const r = await aceptarEspera(m.id);
    if (r.ok) salida.aceptados++;
    else dejar(m, r.motivo === 'sin_cuenta' ? 'cuenta incierta' : r.motivo === 'duplicada' ? 'cuota ya registrada' : r.motivo === 'cuota_no_calza' ? 'la cuota no es la que toca' : 'no se pudo guardar');
  }
  return salida;
}

/** «Acepté 12. Quedan 3: 2 posible duplicado, 1 cuenta incierta» */
export function textoResultadoSinDudas(r) {
  const razones = Object.entries(r.porRazon).map(([razon, n]) => `${n} ${razon}`);
  return `Acepté ${r.aceptados}. ${r.quedan.length === 0 ? 'No queda ninguno.' : `Quedan ${r.quedan.length}: ${razones.join(', ')}.`}`;
}

/**
 * Recuerda una categoría para una glosa: crea una regla de categoría (la tabla reglas_categoria de siempre; las cargas siguientes la aplican solas) y la
 * aplica a los pendientes que todavía no tienen categoría y la contienen. Devuelve { ok, fragmento, aplicadas } o { ok: false, error }.
 */
export async function recordarRegla(descripcion, categoriaId) {
  const fragmento = fragmentoParaRegla(descripcion);
  if (!fragmento) return { ok: false, error: 'La glosa no tiene un texto fijo que recordar' };
  const { crearRegla, listarCategorias } = await import('../gestion.js');
  const categoria = (await listarCategorias()).find(c => Number(c.id) === Number(categoriaId));
  if (!categoria) return { ok: false, error: 'Esa categoría no existe' };
  const r = await crearRegla(fragmento, categoria.id);
  if (!r.ok && !String(r.error).startsWith('Ya existe una regla')) return { ok: false, error: r.error };
  let aplicadas = 0;
  for (const m of await pendientesDeTodas()) {
    if (m.categoria_id || !String(m.descripcion).toLowerCase().includes(fragmento)) continue;
    await editarEspera(m.id, { categoria_id: categoria.id, categoria: categoria.nombre });
    aplicadas++;
  }
  return { ok: true, fragmento, categoria: categoria.nombre, aplicadas, yaExistia: !r.ok };
}

/**
 * Una acción sobre varios movimientos en espera: 'aceptar' | 'descartar' | 'categoria' | 'cuenta'. Solo toca los que siguen pendientes (lo que ya se resolvió
 * en Telegram o en la app se omite). Devuelve { accion, procesados, omitidos: [{ id, razon }], regla? }.
 */
export async function accionMasiva({ accion, ids, categoriaId = null, cuentaId = null, recordar = false }) {
  if (!['aceptar', 'aceptar_junto', 'descartar', 'categoria', 'cuenta'].includes(accion)) throw Object.assign(new Error('accion debe ser aceptar, aceptar_junto, descartar, categoria o cuenta'), { paso: 'cargas', estado: 400, esValidacion: true });
  const lista = [...new Set((Array.isArray(ids) ? ids : []).map(Number))].filter(n => Number.isInteger(n) && n > 0);
  if (lista.length === 0 || lista.length > 2000) throw Object.assign(new Error('ids debe traer entre 1 y 2000 movimientos'), { paso: 'cargas', estado: 400, esValidacion: true });

  let categoria = null;
  let cuenta = null;
  if (accion === 'categoria') {
    const { listarCategorias } = await import('../gestion.js');
    categoria = (await listarCategorias()).find(c => Number(c.id) === Number(categoriaId));
    if (!categoria) throw Object.assign(new Error('categoria_id no existe'), { paso: 'cargas', estado: 400, esValidacion: true });
  }
  if (accion === 'cuenta') {
    const { listarCuentasConBanco } = await import('../gestion.js');
    cuenta = (await listarCuentasConBanco()).find(c => Number(c.id) === Number(cuentaId));
    if (!cuenta) throw Object.assign(new Error('cuenta_id no existe o no está activa'), { paso: 'cargas', estado: 400, esValidacion: true });
  }

  const salida = { accion, procesados: 0, omitidos: [], reglas: [] };
  const fragmentos = new Set();
  for (const id of lista) {
    const m = await obtenerEspera(id);
    if (!m) { salida.omitidos.push({ id, razon: 'no existe' }); continue; }
    if (m.estado !== 'pendiente') { salida.omitidos.push({ id, razon: 'ya se resolvió' }); continue; }
    if (accion === 'descartar') {
      await descartarEspera(id);
      salida.procesados++;
    } else if (accion === 'categoria') {
      await editarEspera(id, { categoria_id: categoria.id, categoria: categoria.nombre });
      salida.procesados++;
      if (recordar) {
        const f = fragmentoParaRegla(m.descripcion);
        if (f && !fragmentos.has(f)) {
          fragmentos.add(f);
          const r = await recordarRegla(m.descripcion, categoria.id);
          if (r.ok) salida.reglas.push({ fragmento: r.fragmento, categoria: r.categoria });
        }
      }
    } else if (accion === 'cuenta') {
      await editarEspera(id, { cuenta_id: cuenta.id, cuenta: cuenta.nombre });
      salida.procesados++;
    } else {
      // «Sí, junto con otra cosa» solo vale para la pregunta de una transferencia que incluye un gasto fijo
      if (accion === 'aceptar_junto' && m.motivo_codigo !== 'pago_fijo_persona') { salida.omitidos.push({ id, razon: 'no es una pregunta de gasto fijo' }); continue; }
      const r = await aceptarEspera(id, accion === 'aceptar_junto' ? { junto: true } : {});
      if (r.ok) salida.procesados++;
      else salida.omitidos.push({ id, razon: r.motivo === 'sin_cuenta' ? 'cuenta incierta' : (r.motivo ?? 'no se pudo guardar') });
    }
  }
  return salida;
}

/**
 * La revisión de la app en dos secciones, igual que en Telegram: las compras en cuotas (una línea por compra) y todo lo demás (otros cobros, en el orden de la
 * revisión). `items` es la lista completa de siempre.
 */
export async function listarSecciones() {
  const pendientes = await pendientesDeTodas();
  const { compras, restantes } = await resumirCuotas(pendientes);
  return { items: tabla(ordenarYAgrupar(pendientes)), cuotas: compras, otros: tabla(ordenarYAgrupar(restantes)) };
}

/** La lista para la tabla de la app: un elemento por grupo o movimiento, en el orden de la revisión */
export async function listarParaTabla() {
  return tabla(ordenarYAgrupar(await pendientesDeTodas()));
}

function tabla(items) {
  return items.map(it => {
    const r = it.representante;
    const fechas = it.movimientos.map(m => m.fecha).sort();
    const mismaCategoria = it.movimientos.every(m => m.categoria_id === r.categoria_id);
    return {
      grupo: it.grupo,
      ids: it.ids,
      n: it.n,
      total: it.total,
      descripcion: it.grupo ? glosaVisible(r.descripcion) : r.descripcion,
      fecha: fechas[0],
      fecha_hasta: fechas.at(-1),
      tipo: r.tipo,
      cuenta_id: r.cuenta_id,
      cuenta: r.cuenta,
      categoria_id: mismaCategoria ? r.categoria_id : null,
      categoria: mismaCategoria ? r.categoria : null,
      duda: it.duda,
      motivo: it.movimientos.map(m => (esDudaReal(m) ? razonDeDuda(m) : null)).find(Boolean) ?? null,
      cuota: r.cuota,
      motivo_codigo: it.movimientos.map(m => m.motivo_codigo).find(Boolean) ?? null,
      // La pregunta completa de un posible gasto fijo («Netflix aparece todos los meses por ~$9.990, ¿lo marco como gasto fijo?»)
      pregunta: ['propuesta_fijo', 'pago_fijo_persona'].includes(r.motivo_codigo) ? (r.motivo ?? null) : null
    };
  });
}
