/**
 * Estado del mes de los gastos fijos y detección de gastos que se repiten.
 *
 * La tabla `gastos_fijos` y su alta, edición y baja viven en planAhorro.js (las usa el plan y el bot desde antes); aquí está lo que se agregó encima:
 *  - Modelo: nombre, monto (exacto o aproximado), categoría, cuenta o tarjeta, día de cobro, frecuencia (mensual por defecto), activo y la glosa de calce
 *    (`palabras_clave`, opcional; si falta, se usa el nombre).
 *  - Estado por mes: cada gasto fijo que aplica en el mes está «cobrado» (hay un movimiento con su glosa y un monto parecido, o uno marcado como su pago) o
 *    «pendiente», con la fecha esperada. Un gasto pausado sale «pausado» y no cuenta.
 *  - Detección: una glosa que se repite en 3 o más meses con un monto parecido (±10 %) se propone como gasto fijo (movimientos_en_espera, motivo
 *    'propuesta_fijo'; se resuelve en /pendientes o en la app).
 *  - Persona y dato clave: un gasto fijo puede tener la persona a quien se le paga (`destinatario`) y un «dato clave a buscar» (`dato_clave`, por ejemplo
 *    «Vivian»). Para dar por cobrado un gasto se buscan primero los cargos cuya glosa contenga el dato clave, después los de esa persona (con un monto parecido, ±10 %)
 *    y por último las reglas de siempre (glosa y monto). Si hay una transferencia a esa persona en el mes pero el monto no coincide, no se marca sola: queda la
 *    pregunta «¿Incluye <gasto fijo>?» (Sí, No, Sí junto con otra cosa) en /pendientes y en la app.
 * Los pagos por partes (cuotas) NO son gastos fijos: nunca entran aquí, aunque se cobren todos los meses.
 */

import { fechaHoySantiago } from './telegram/fechas.js';
import { sqlContable } from './tiposMovimiento.js';
import { listaPalabrasClave } from './planAhorro.js';
import { glosaNormalizada, glosaVisible, cuotaDe } from './reglasCartola.js';
import { extraerDestinatario, clavePorNombre } from './transferencias.js';
import { nombreDeMes } from './cartolaAdelantada.js';

async function consulta() {
  return (await import('./db.js')).query;
}

/** Cada cuántos meses se cobra */
export const FRECUENCIAS = { mensual: 1, bimestral: 2, trimestral: 3, semestral: 6, anual: 12 };

/** Margen del monto para dar por cobrado un gasto aproximado, y para decir que dos montos «se parecen» al detectar */
export const MARGEN_APROXIMADO = 0.10;
const MARGEN_EXACTO = 0.02;

const MESES_MINIMOS = 3;

function normalizar(texto) {
  return String(texto ?? '').normalize('NFC').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

const indiceDeMes = (aaaamm) => Number(String(aaaamm).slice(0, 4)) * 12 + Number(String(aaaamm).slice(5, 7)) - 1;

/** ¿Este gasto fijo se cobra en ese mes (AAAA-MM)? Un gasto no mensual cuenta desde su mes de inicio (o el mes en que se creó) cada N meses. */
export function aplicaEnMes(fijo, mes) {
  const paso = FRECUENCIAS[fijo.frecuencia ?? 'mensual'] ?? 1;
  if (paso === 1) return true;
  const inicio = fijo.mes_inicio ? Number(fijo.mes_inicio) : Number(String(fijo.creado_en ?? '').slice(5, 7)) || 1;
  const anioInicio = Number(String(fijo.creado_en ?? '').slice(0, 4)) || Number(mes.slice(0, 4));
  const base = anioInicio * 12 + inicio - 1;
  return (indiceDeMes(mes) - base) % paso === 0;
}

/** La fecha en que se espera el cobro: el día de pago dentro del mes (si el mes es más corto, su último día). null si no tiene día. */
export function fechaEsperada(fijo, mes) {
  if (!fijo.dia_pago) return null;
  const [a, m] = mes.split('-').map(Number);
  const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate();
  return `${mes}-${String(Math.min(Number(fijo.dia_pago), ultimo)).padStart(2, '0')}`;
}

/** Los textos con que un gasto fijo se reconoce en una glosa: la glosa de calce si la tiene; si no, su nombre */
export function textosDeCalce(fijo) {
  const claves = listaPalabrasClave(fijo.palabras_clave);
  return (claves.length > 0 ? claves : [fijo.nombre]).map(t => normalizar(t).trim()).filter(t => t.length >= 3);
}

const dentro = (monto, esperado, margen) => Math.abs(Number(monto) - Number(esperado)) <= Math.max(1, Number(esperado) * margen);

/**
 * Calza cada gasto fijo con su cobro del mes. Pura.
 * `movimientos`: los cargos del mes ({ id, fecha, descripcion, monto, gasto_fijo_id, compra_cuota_id }); un movimiento solo puede ser de un gasto fijo.
 * Devuelve una fila por gasto fijo: { ...fijo, aplica, estado: 'cobrado' | 'pendiente' | 'pausado' | 'no_aplica', fecha_esperada, atrasado,
 * movimiento_id, fecha_cobro, monto_cobrado, cobro_distinto }. `cobro_distinto` = hay un cobro con su glosa pero con otro monto (no se da por cobrado).
 */
export function calzarFijos({ fijos, movimientos, mes, hoy, pagos = new Map(), rechazados = new Set() }) {
  const libres = movimientos.filter(m => m.compra_cuota_id === null || m.compra_cuota_id === undefined);
  const usados = new Set();
  const salida = [];

  // Orden: lo confirmado («Sí» a la pregunta de la persona), lo marcado a mano como pago, el dato clave, la glosa y el monto, y la persona con un monto parecido
  const activos = fijos.filter(f => f.activo);
  const resultado = new Map();
  const deLaPersona = new Map();
  const aplican = activos.filter(f => aplicaEnMes(f, mes));

  for (const f of aplican) {
    const p = pagos.get(Number(f.id));
    if (!p) continue;
    const mov = p.movimiento_id ? libres.find(m => m.id === Number(p.movimiento_id)) : null;
    if (mov) usados.add(mov.id);
    resultado.set(f.id, { mov: { id: p.movimiento_id ?? null, fecha: p.fecha, monto: Number(p.monto) }, distinto: null });
  }
  for (const f of aplican) {
    if (resultado.has(f.id)) continue;
    const marcado = libres.find(m => Number(m.gasto_fijo_id) === Number(f.id) && !usados.has(m.id));
    if (marcado) {
      usados.add(marcado.id);
      resultado.set(f.id, { mov: marcado, distinto: null });
    }
  }
  const disponibles = (f) => libres.filter(m => !usados.has(m.id) && m.gasto_fijo_id == null && !rechazados.has(`${m.id}:${f.id}`));
  const agregarDePersona = (f, lista) => {
    const previos = deLaPersona.get(f.id) ?? [];
    for (const m of lista) if (!previos.some(p => p.id === m.id)) previos.push(m);
    deLaPersona.set(f.id, previos);
  };
  // 1. El «dato clave a buscar»: los cargos cuya glosa lo contenga; si uno tiene un monto parecido, es el pago
  for (const f of aplican) {
    if (resultado.has(f.id)) continue;
    const dato = normalizar(f.dato_clave ?? '').trim();
    if (dato.length < 2) continue;
    const conDato = disponibles(f).filter(m => normalizar(m.descripcion).includes(dato));
    const exacto = conDato.find(m => dentro(m.monto, f.monto, MARGEN_APROXIMADO));
    if (exacto) {
      usados.add(exacto.id);
      resultado.set(f.id, { mov: exacto, distinto: null });
    } else agregarDePersona(f, conDato);
  }
  // 2. Las reglas de siempre: la glosa de calce (o el nombre) y el monto
  for (const f of aplican) {
    if (resultado.has(f.id)) continue;
    const textos = textosDeCalce(f);
    if (textos.length === 0) continue;
    const margen = f.monto_aproximado ? MARGEN_APROXIMADO : MARGEN_EXACTO;
    const conGlosa = disponibles(f).filter(m => textos.some(t => normalizar(m.descripcion).includes(t)));
    const exacto = conGlosa.find(m => dentro(m.monto, f.monto, margen));
    if (exacto) {
      usados.add(exacto.id);
      resultado.set(f.id, { mov: exacto, distinto: null });
    } else if (conGlosa[0]) {
      resultado.set(f.id, { mov: null, distinto: conGlosa[0] });
    }
  }
  // 3. La persona a quien se le paga: una transferencia a ella con un monto parecido es el pago; si el monto no coincide, queda para preguntar
  for (const f of aplican) {
    if (!f.destinatario) continue;
    const clave = clavePorNombre(f.destinatario);
    if (clave.length < 3) continue;
    const aEllas = disponibles(f).filter(m => {
      const para = clavePorNombre(extraerDestinatario(m.descripcion) ?? '');
      return para.length >= 3 && (para === clave || para.includes(clave) || clave.includes(para));
    });
    if (!resultado.get(f.id)?.mov) {
      const exacto = aEllas.find(m => dentro(m.monto, f.monto, MARGEN_APROXIMADO));
      if (exacto) {
        usados.add(exacto.id);
        resultado.set(f.id, { mov: exacto, distinto: null });
        continue;
      }
    }
    agregarDePersona(f, aEllas);
  }

  for (const f of fijos) {
    const base = { ...f, fecha_esperada: null, atrasado: false, movimiento_id: null, fecha_cobro: null, monto_cobrado: null, cobro_distinto: null, transferencias_persona: [] };
    if (!f.activo) {
      salida.push({ ...base, aplica: aplicaEnMes(f, mes), estado: 'pausado' });
      continue;
    }
    if (!aplicaEnMes(f, mes)) {
      salida.push({ ...base, aplica: false, estado: 'no_aplica' });
      continue;
    }
    const esperada = fechaEsperada(f, mes);
    const r = resultado.get(f.id);
    if (r?.mov) {
      salida.push({
        ...base, aplica: true, estado: 'cobrado', fecha_esperada: esperada, movimiento_id: r.mov.id,
        fecha_cobro: String(r.mov.fecha).slice(0, 10), monto_cobrado: Number(r.mov.monto)
      });
    } else {
      salida.push({
        ...base, aplica: true, estado: 'pendiente', fecha_esperada: esperada, atrasado: Boolean(esperada && esperada < hoy),
        cobro_distinto: r?.distinto ? { movimiento_id: r.distinto.id, fecha: String(r.distinto.fecha).slice(0, 10), monto: Number(r.distinto.monto) } : null,
        // Transferencias a la persona del gasto (o con su dato clave) que no calzan en monto: se pregunta si lo incluyen
        transferencias_persona: (deLaPersona.get(f.id) ?? []).map(m => ({ movimiento_id: m.id, fecha: String(m.fecha).slice(0, 10), monto: Number(m.monto) }))
      });
    }
  }
  return salida;
}

/** El estado de un gasto fijo en una frase corta («Cobrado el 05-11 por $9.990», «Pendiente, se espera el 05-12»...) */
export function estadoDeFijoTexto(f) {
  const corta = (iso) => String(iso).split('-').reverse().slice(0, 2).join('-');
  const dinero = (n) => `$${Math.round(Number(n)).toLocaleString('es-CL')}`;
  if (f.estado === 'pausado') return 'Pausado';
  if (f.estado === 'no_aplica') return 'No toca este mes';
  if (f.estado === 'cobrado') return `Cobrado el ${corta(f.fecha_cobro)} por ${dinero(f.monto_cobrado)}`;
  const base = f.fecha_esperada ? `Pendiente, se espera el ${corta(f.fecha_esperada)}${f.atrasado ? ' (atrasado)' : ''}` : 'Pendiente';
  return f.cobro_distinto ? `${base}; hay un cobro de ${dinero(f.cobro_distinto.monto)} con esa glosa que no calza en monto` : base;
}

/** Los totales del mes: lo que se cobra en el mes (cobrado real + pendiente esperado), lo ya cobrado y lo pendiente */
export function totalesDeFijos(estado) {
  const cobrados = estado.filter(f => f.estado === 'cobrado');
  const pendientes = estado.filter(f => f.estado === 'pendiente');
  const cobrado = cobrados.reduce((s, f) => s + Number(f.monto_cobrado), 0);
  const pendiente = pendientes.reduce((s, f) => s + Number(f.monto), 0);
  return {
    total: Math.round(cobrado + pendiente), cobrado: Math.round(cobrado), pendiente: Math.round(pendiente),
    cantidad: cobrados.length + pendientes.length, cobrados: cobrados.length, pendientes: pendientes.length,
    atrasados: pendientes.filter(f => f.atrasado).length
  };
}

function normalizarFila(f) {
  return {
    ...f,
    id: Number(f.id),
    monto: Number(f.monto),
    activo: Number(f.activo) === 1 || f.activo === true,
    monto_aproximado: Number(f.monto_aproximado) === 1 || f.monto_aproximado === true,
    frecuencia: f.frecuencia || 'mensual',
    mes_inicio: f.mes_inicio == null ? null : Number(f.mes_inicio),
    dia_pago: f.dia_pago == null ? null : Number(f.dia_pago),
    categoria_id: f.categoria_id == null ? null : Number(f.categoria_id),
    cuenta_id: f.cuenta_id == null ? null : Number(f.cuenta_id),
    dato_clave: f.dato_clave ?? null
  };
}

/** Todos los gastos fijos (también los pausados), con el nombre de su categoría y cuenta */
export async function listarTodosLosFijos() {
  const query = await consulta();
  const [filas] = await query(
    `SELECT f.id, f.nombre, f.monto, f.dia_pago, f.categoria_id, f.cuenta_id, f.palabras_clave, f.activo, f.destinatario, f.destinatario_id, f.dato_clave,
            f.frecuencia, f.mes_inicio, f.monto_aproximado, f.creado_en,
            c.nombre AS categoria_nombre, cu.nombre AS cuenta_nombre
     FROM gastos_fijos f
     LEFT JOIN categorias c ON f.categoria_id = c.id
     LEFT JOIN cuentas cu ON f.cuenta_id = cu.id
     ORDER BY f.activo DESC, f.nombre`
  );
  return filas.map(normalizarFila);
}

/** Los cargos de un mes que pueden ser el cobro de un gasto fijo (sin traspasos ni duplicados) */
async function cargosDelMes(mes) {
  const query = await consulta();
  const [a, m] = mes.split('-').map(Number);
  const inicio = `${mes}-01`;
  const fin = `${mes}-${String(new Date(Date.UTC(a, m, 0)).getUTCDate()).padStart(2, '0')}`;
  const [filas] = await query(
    `SELECT id, fecha, descripcion, monto, gasto_fijo_id, compra_cuota_id FROM movimientos
     WHERE tipo = 'cargo' AND ${sqlContable()} AND fecha BETWEEN ? AND ?`,
    [inicio, fin]
  );
  return filas.map(f => ({ ...f, id: Number(f.id), monto: Number(f.monto), fecha: String(f.fecha).slice(0, 10) }));
}

/** El estado de cada gasto fijo en el mes (AAAA-MM; por defecto el actual) y sus totales */
export async function estadoDelMes(mes = fechaHoySantiago().slice(0, 7), hoy = fechaHoySantiago()) {
  const fijos = await listarTodosLosFijos();
  const query = await consulta();
  const [filas] = await query('SELECT gasto_fijo_id, movimiento_id, fecha, monto FROM fijos_pagos WHERE mes = ?', [mes]);
  const pagos = new Map(filas.map(f => [Number(f.gasto_fijo_id), { movimiento_id: f.movimiento_id == null ? null : Number(f.movimiento_id), fecha: String(f.fecha).slice(0, 10), monto: Number(f.monto) }]));
  const estado = calzarFijos({ fijos, movimientos: await cargosDelMes(mes), mes, hoy, pagos, rechazados: await pagosRechazados() });
  return { mes, gastos: estado, totales: totalesDeFijos(estado) };
}

// ---------------------------------------------------------------------------
// Detección
// ---------------------------------------------------------------------------

/**
 * Busca glosas que se repiten en 3 o más meses distintos con un monto parecido (±10 % del monto típico). Pura.
 * `cargos`: { id, fecha, descripcion, monto, cuenta_id, categoria_id }. Devuelve [{ clave, glosa, monto (mediano), meses: [AAAA-MM], dia, cuenta_id, categoria_id, ids }].
 * No propone lo que ya es un gasto fijo (`fijos`) ni lo descartado (`descartados`: claves de glosa).
 */
export function detectarRepetidos({ cargos, fijos = [], descartados = new Set(), minMeses = MESES_MINIMOS }) {
  const grupos = new Map();
  for (const c of cargos) {
    // Una compra en cuotas (x/y) o de Mercado Crédito es un pago por partes, no un gasto fijo, aunque se cobre todos los meses
    if (cuotaDe({ descripcion: c.descripcion }) || /mercado\s*cr[eé]dito/i.test(String(c.descripcion))) continue;
    const clave = glosaNormalizada(c.descripcion);
    if (!clave || clave.length < 3) continue;
    const k = `${clave}|${c.cuenta_id ?? ''}`;
    const g = grupos.get(k) ?? { clave, cuenta_id: c.cuenta_id ?? null, cargos: [] };
    g.cargos.push(c);
    grupos.set(k, g);
  }
  const propuestas = [];
  for (const g of grupos.values()) {
    if (descartados.has(g.clave)) continue;
    if (fijos.some(f => textosDeCalce(f).some(t => g.clave.includes(t) || t.includes(g.clave)))) continue;
    // El monto típico es la mediana; los que se alejan más de ±10 % no cuentan como el mismo cobro
    const montos = g.cargos.map(c => Number(c.monto)).sort((a, b) => a - b);
    const mediana = montos[Math.floor(montos.length / 2)];
    const parecidos = g.cargos.filter(c => dentro(c.monto, mediana, MARGEN_APROXIMADO));
    // Dos cobros en el mismo mes no hacen «todos los meses»: se cuenta un cargo por mes
    const porMes = new Map();
    for (const c of parecidos) {
      const mes = String(c.fecha).slice(0, 7);
      if (!porMes.has(mes)) porMes.set(mes, c);
    }
    if (porMes.size < minMeses) continue;
    const meses = [...porMes.keys()].sort();
    // Tienen que ser meses seguidos al menos en una racha de `minMeses` (un gasto «de todos los meses», no tres de un año)
    let racha = 1;
    let mejor = 1;
    for (let i = 1; i < meses.length; i++) {
      racha = indiceDeMes(meses[i]) - indiceDeMes(meses[i - 1]) === 1 ? racha + 1 : 1;
      mejor = Math.max(mejor, racha);
    }
    if (mejor < minMeses) continue;
    const ultimo = [...porMes.values()].sort((a, b) => String(a.fecha).localeCompare(String(b.fecha))).at(-1);
    const dias = [...porMes.values()].map(c => Number(String(c.fecha).slice(8, 10))).sort((a, b) => a - b);
    propuestas.push({
      clave: g.clave, glosa: glosaVisible(ultimo.descripcion) || ultimo.descripcion, monto: Math.round(mediana), meses,
      dia: dias[Math.floor(dias.length / 2)], cuenta_id: g.cuenta_id, categoria_id: ultimo.categoria_id ?? null,
      ids: [...porMes.values()].map(c => c.id)
    });
  }
  return propuestas.sort((a, b) => b.meses.length - a.meses.length || b.monto - a.monto);
}

/** «Netflix aparece todos los meses por ~$9.990, ¿lo marco como gasto fijo?» */
export function textoPropuesta(p) {
  const monto = `$${Math.round(p.monto).toLocaleString('es-CL')}`;
  const nombre = p.glosa.length > 40 ? `${p.glosa.slice(0, 40)}…` : p.glosa;
  return `${nombre} aparece ${p.meses.length >= 6 ? 'todos los meses' : `${p.meses.length} meses seguidos`} por ~${monto}, ¿lo marco como gasto fijo?`;
}

async function descartadosFijos() {
  const query = await consulta();
  const [filas] = await query('SELECT clave FROM fijos_descartados');
  return new Set(filas.map(f => f.clave));
}

export async function descartarPropuestaFijo(clave) {
  if (!clave) return;
  const query = await consulta();
  const { motorDB } = await import('./db.js');
  const ignore = motorDB === 'sqlite' ? 'INSERT OR IGNORE' : 'INSERT IGNORE';
  await query(`${ignore} INTO fijos_descartados (clave, creado) VALUES (?, ?)`, [String(clave).slice(0, 100), Date.now()]);
}

/**
 * Revisa los cargos de los últimos meses y deja una pregunta en espera (motivo 'propuesta_fijo') por cada glosa que se repite y todavía no es un gasto fijo.
 * No repite una pregunta pendiente ni una descartada. Devuelve [{ esperaId, cargaId }] de lo que creó.
 */
/**
 * Las propuestas nuevas de gasto fijo, sin crear nada: la misma detección de siempre (glosa en 3 o más meses seguidos con monto parecido, con sus exclusiones) menos
 * lo que ya está pendiente. `todoElHistorial` (Sincronizar) mira todos los cargos; si no, los últimos 8 meses.
 */
export async function calcularPropuestas({ hoy = fechaHoySantiago(), todoElHistorial = false } = {}) {
  const query = await consulta();
  const [a, m] = hoy.slice(0, 7).split('-').map(Number);
  const desde = todoElHistorial ? '1900-01-01' : new Date(Date.UTC(a, m - 1 - 7, 1)).toISOString().slice(0, 10);
  const [cargos] = await query(
    `SELECT id, fecha, descripcion, monto, cuenta_id, categoria_id FROM movimientos
     WHERE tipo = 'cargo' AND ${sqlContable()} AND compra_cuota_id IS NULL AND gasto_fijo_id IS NULL
       AND tipo_movimiento IN ('compra', 'otro') AND fecha >= ?`,
    [desde]
  );
  const fijos = await listarTodosLosFijos();
  const propuestas = detectarRepetidos({ cargos: cargos.map(c => ({ ...c, id: Number(c.id), monto: Number(c.monto) })), fijos, descartados: await descartadosFijos() });
  const [pendientes] = await query(`SELECT datos FROM movimientos_en_espera WHERE motivo_codigo = 'propuesta_fijo' AND estado = 'pendiente'`);
  const yaPreguntadas = new Set();
  for (const f of pendientes) {
    try { yaPreguntadas.add(JSON.parse(f.datos || '{}').clave); } catch { /* una fila ilegible no frena el resto */ }
  }
  return propuestas.filter(p => !yaPreguntadas.has(p.clave));
}

export async function proponerGastosFijos({ hoy = fechaHoySantiago(), todoElHistorial = false } = {}) {
  const query = await consulta();
  const propuestas = await calcularPropuestas({ hoy, todoElHistorial });
  const creadas = [];
  for (const p of propuestas) {
    const ahora = Date.now();
    const [carga] = await query(`INSERT INTO cargas (origen, estado, creada, actualizada, recordatorio) VALUES ('sync', 'en_espera', ?, ?, 0)`, [ahora, ahora]);
    const texto = textoPropuesta(p);
    const ultima = `${hoy.slice(0, 7)}-01`;
    const [esp] = await query(
      `INSERT INTO movimientos_en_espera
         (carga_id, orden, fecha, monto, tipo, descripcion, categoria_id, cuenta_id, estado, motivo_codigo, motivo, datos, preguntado)
       VALUES (?, 0, ?, ?, 'cargo', ?, ?, ?, 'pendiente', 'propuesta_fijo', ?, ?, 0)`,
      [carga.insertId, ultima, p.monto, p.glosa.slice(0, 200), p.categoria_id, p.cuenta_id, texto.slice(0, 250), JSON.stringify({ clave: p.clave, glosa: p.glosa, monto: p.monto, dia: p.dia, meses: p.meses, categoria_id: p.categoria_id, cuenta_id: p.cuenta_id })]
    );
    creadas.push({ esperaId: Number(esp.insertId), cargaId: Number(carga.insertId), texto });
  }
  return creadas;
}

/** Acepta una propuesta: crea el gasto fijo (aproximado, mensual, con la glosa como calce) y liga los cobros que lo originaron al mes que corresponda */
export async function aceptarPropuestaFijo(espera) {
  const datos = espera.datos ?? {};
  const { crearGastoFijo } = await import('./planAhorro.js');
  const nombre = String(datos.glosa ?? espera.descripcion ?? '').trim().slice(0, 100);
  if (!nombre) return { ok: false, motivo: 'no_existe' };
  const id = await crearGastoFijo({
    nombre, monto: Math.round(Number(datos.monto) || Number(espera.monto)), dia_pago: datos.dia ?? null,
    categoria_id: datos.categoria_id ?? null, cuenta_id: datos.cuenta_id ?? null, palabras_clave: null
  });
  const query = await consulta();
  await query('UPDATE gastos_fijos SET monto_aproximado = 1 WHERE id = ?', [id]);
  return { ok: true, gastoFijoId: Number(id) };
}

// ---------------------------------------------------------------------------
// Transferencias a la persona de un gasto fijo: «¿Incluye <gasto fijo>?»
// ---------------------------------------------------------------------------

/** Las respuestas «No» ya dadas: pares movimiento:gasto fijo que no se vuelven a preguntar */
async function pagosRechazados() {
  const query = await consulta();
  try {
    const [filas] = await query(`SELECT clave FROM fijos_descartados WHERE clave LIKE 'pago:%'`);
    return new Set(filas.map(f => String(f.clave).slice(5)));
  } catch {
    return new Set();
  }
}

const MESES_A_REVISAR = 2;

/** El texto de la pregunta: «Transferencia a Mamá por $24.000 en noviembre. ¿Incluye Telefonía ($9.990)?» */
export function textoPreguntaPersona({ persona, monto, mes, fijo, fijoMonto }) {
  const dinero = (n) => `$${Math.round(Number(n)).toLocaleString('es-CL')}`;
  return `Transferencia a ${persona} por ${dinero(monto)} en ${nombreDeMes(mes)}. ¿Incluye ${fijo} (${dinero(fijoMonto)})?`;
}

/**
 * Las preguntas nuevas: gastos fijos pendientes de este mes y el anterior que tienen una transferencia a su persona (o con su dato clave) que no calza en monto,
 * y que todavía no se preguntaron ni se respondieron. Sin crear nada.
 */
export async function calcularPreguntasPersona({ hoy = fechaHoySantiago() } = {}) {
  const query = await consulta();
  const [pendientes] = await query(`SELECT datos FROM movimientos_en_espera WHERE motivo_codigo = 'pago_fijo_persona' AND estado = 'pendiente'`);
  const yaPreguntadas = new Set();
  for (const f of pendientes) {
    try {
      const d = JSON.parse(f.datos || '{}');
      yaPreguntadas.add(`${d.movimiento_id}:${d.fijo_id}`);
    } catch { /* una fila ilegible no frena el resto */ }
  }
  const [a, m] = hoy.slice(0, 7).split('-').map(Number);
  const preguntas = [];
  for (let i = 0; i < MESES_A_REVISAR; i++) {
    const mes = new Date(Date.UTC(a, m - 1 - i, 1)).toISOString().slice(0, 7);
    const { gastos } = await estadoDelMes(mes, hoy);
    for (const g of gastos) {
      if (g.estado !== 'pendiente') continue;
      for (const t of g.transferencias_persona.slice(0, 3)) {
        if (yaPreguntadas.has(`${t.movimiento_id}:${g.id}`)) continue;
        preguntas.push({ mes, fijo: g, transferencia: t, persona: g.destinatario || g.dato_clave || 'esa persona' });
      }
    }
  }
  return preguntas;
}

/** Deja las preguntas «¿Incluye…?» en espera (motivo 'pago_fijo_persona'). Devuelve [{ esperaId, cargaId, texto }]. */
export async function proponerPagosDePersona({ hoy = fechaHoySantiago() } = {}) {
  const query = await consulta();
  const creadas = [];
  for (const p of await calcularPreguntasPersona({ hoy })) {
    const texto = textoPreguntaPersona({ persona: p.persona, monto: p.transferencia.monto, mes: p.mes, fijo: p.fijo.nombre, fijoMonto: p.fijo.monto });
    const ahora = Date.now();
    const [carga] = await query(`INSERT INTO cargas (origen, estado, creada, actualizada, recordatorio) VALUES ('sync', 'en_espera', ?, ?, 0)`, [ahora, ahora]);
    const [esp] = await query(
      `INSERT INTO movimientos_en_espera
         (carga_id, orden, fecha, monto, tipo, descripcion, categoria_id, cuenta_id, estado, motivo_codigo, motivo, datos, preguntado)
       VALUES (?, 0, ?, ?, 'cargo', ?, ?, ?, 'pendiente', 'pago_fijo_persona', ?, ?, 0)`,
      [carga.insertId, p.transferencia.fecha, p.transferencia.monto, `Transferencia a ${p.persona}`.slice(0, 200), p.fijo.categoria_id, p.fijo.cuenta_id, texto.slice(0, 250),
        JSON.stringify({ fijo_id: p.fijo.id, fijo: p.fijo.nombre, fijo_monto: p.fijo.monto, movimiento_id: p.transferencia.movimiento_id, mes: p.mes, persona: p.persona, fecha: p.transferencia.fecha })]
    );
    creadas.push({ esperaId: Number(esp.insertId), cargaId: Number(carga.insertId), texto });
  }
  return creadas;
}

/**
 * «Sí» (o «Sí, junto con otra cosa»): el gasto fijo de ese mes queda pagado con esa transferencia. Con «Sí» la transferencia entera es el gasto fijo; con «junto con
 * otra cosa» solo cuenta el monto del gasto (el resto sigue como gasto libre). Las otras preguntas del mismo gasto y mes se cierran.
 */
export async function aceptarPagoFijoPersona(espera, { junto = false } = {}) {
  const d = espera.datos ?? {};
  const query = await consulta();
  const [fijos] = await query('SELECT id, monto FROM gastos_fijos WHERE id = ?', [d.fijo_id]);
  const [movs] = await query('SELECT id, fecha, monto FROM movimientos WHERE id = ?', [d.movimiento_id]);
  if (!fijos[0] || !movs[0]) return { ok: false, motivo: 'no_existe' };
  const fecha = String(movs[0].fecha).slice(0, 10);
  const monto = junto ? Number(fijos[0].monto) : Number(movs[0].monto);
  await query('DELETE FROM fijos_pagos WHERE gasto_fijo_id = ? AND mes = ?', [fijos[0].id, d.mes]);
  await query(
    'INSERT INTO fijos_pagos (gasto_fijo_id, mes, movimiento_id, fecha, monto, origen, creado) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [fijos[0].id, d.mes, movs[0].id, fecha, monto, junto ? 'junto' : 'si', Date.now()]
  );
  // Con «Sí» el movimiento entero es el pago: el plan lo cuenta como gasto fijo y no como libre
  if (!junto) await query('UPDATE movimientos SET gasto_fijo_id = ? WHERE id = ?', [fijos[0].id, movs[0].id]);
  // Ya está pagado: las otras preguntas del mismo gasto y mes se cierran
  const [otras] = await query(`SELECT id, datos FROM movimientos_en_espera WHERE motivo_codigo = 'pago_fijo_persona' AND estado = 'pendiente' AND id <> ?`, [espera.id]);
  for (const o of otras) {
    try {
      const od = JSON.parse(o.datos || '{}');
      if (Number(od.fijo_id) === Number(fijos[0].id) && od.mes === d.mes) {
        await query(`UPDATE movimientos_en_espera SET estado = 'descartado', motivo = 'Ya se dio por pagado este mes' WHERE id = ?`, [o.id]);
      }
    } catch { /* una fila ilegible no frena el resto */ }
  }
  return { ok: true, gastoFijoId: Number(fijos[0].id) };
}

/** «No»: esa transferencia no se vuelve a preguntar para ese gasto fijo */
export async function rechazarPagoFijoPersona(espera) {
  const d = espera.datos ?? {};
  if (!d.movimiento_id || !d.fijo_id) return;
  await descartarPropuestaFijo(`pago:${d.movimiento_id}:${d.fijo_id}`);
}
