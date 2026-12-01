/**
 * Plan de ahorro mensual por porcentajes. Lo usan la API (routes/planAhorro.js) y el bot.
 *
 * Fórmulas (ver calcularPlan):
 *   ingreso            = ingreso_base si está definido; si no, ingresos reales del mes (sin traspasos)
 *   metaAhorro         = ingreso * pct_ahorro / 100
 *   presupuestoFijos   = ingreso * pct_fijos / 100        (solo se compara con los fijos reales)
 *   fijosReales        = suma de gastos_fijos activos
 *   presupuestoLibre   = ingreso - metaAhorro - fijosReales   (los fijos reales, no el porcentaje)
 *   gastadoLibre       = gastos del mes (compra, transferencia_terceros y otro, siempre cargo) que no son fijos
 *   disponible         = presupuestoLibre - gastadoLibre
 *   disponiblePorDia   = disponible / diasRestantes (hoy incluido); 0 si el disponible es negativo
 *
 * Este módulo no importa la BD al cargarse (se importa de forma diferida dentro de cada
 * función de datos), así que las funciones puras se pueden probar sin base de datos.
 */

import { analizarMonto } from './telegram/parser.js';
import { fechaHoySantiago } from './telegram/fechas.js';
import { sqlContable } from './tiposMovimiento.js';
import { comprasParaPlan } from './cuotas.js';

// Gasto libre: compras, transferencias a terceros y "otro" con sentido cargo (igual que los dashboards)
export const TIPOS_GASTO_LIBRE = ['compra', 'transferencia_terceros', 'otro'];

const PORCENTAJES_POR_DEFECTO = { pct_fijos: 50, pct_libres: 30, pct_ahorro: 20 };

const formatoCLP = new Intl.NumberFormat('es-CL');
const dinero = (n) => `${n < 0 ? '-' : ''}$${formatoCLP.format(Math.abs(Math.round(n)))}`;

function normalizar(texto) {
  return String(texto ?? '').normalize('NFC').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function aNumero(valor) {
  if (valor === null || valor === undefined || valor === '') return NaN;
  return Number(valor);
}

// ---------------------------------------------------------------------------
// Validación
// ---------------------------------------------------------------------------

/** Valida que los tres porcentajes estén entre 0 y 100 y sumen 100 */
export function validarPorcentajes({ pct_fijos: fijos, pct_libres: libres, pct_ahorro: ahorro }) {
  const valores = [fijos, libres, ahorro].map(aNumero);
  if (valores.some(n => !Number.isFinite(n) || n < 0 || n > 100)) {
    return { ok: false, error: 'Los porcentajes deben ser números entre 0 y 100' };
  }
  const suma = valores[0] + valores[1] + valores[2];
  if (Math.abs(suma - 100) > 1e-6) {
    return { ok: false, error: `Los porcentajes deben sumar 100 (suman ${Math.round(suma * 100) / 100})` };
  }
  return { ok: true, valores: { pct_fijos: valores[0], pct_libres: valores[1], pct_ahorro: valores[2] } };
}

/**
 * Palabras clave de un gasto fijo: texto separado por comas -> lista sin vacíos ni repetidos
 * (comparando sin tildes ni mayúsculas).
 */
export function listaPalabrasClave(texto) {
  const vistas = new Set();
  const lista = [];
  for (const parte of String(texto ?? '').split(',')) {
    const palabra = parte.trim();
    const clave = normalizar(palabra);
    if (palabra && !vistas.has(clave)) {
      vistas.add(clave);
      lista.push(palabra);
    }
  }
  return lista;
}

/** Valida los datos de un gasto fijo (API y bot) */
export function validarGastoFijo(datos) {
  const nombre = String(datos?.nombre ?? '').trim();
  if (!nombre || nombre.length > 100) return { ok: false, error: 'El nombre es obligatorio (hasta 100 caracteres)' };

  const monto = aNumero(datos?.monto);
  if (!Number.isFinite(monto) || monto <= 0) return { ok: false, error: 'El monto debe ser mayor que 0' };

  let diaPago = null;
  if (datos?.dia_pago !== null && datos?.dia_pago !== undefined && datos?.dia_pago !== '') {
    diaPago = aNumero(datos.dia_pago);
    if (!Number.isInteger(diaPago) || diaPago < 1 || diaPago > 31) {
      return { ok: false, error: 'El día de pago debe estar entre 1 y 31' };
    }
  }

  const entero = (valor) => {
    if (valor === null || valor === undefined || valor === '') return null;
    const n = aNumero(valor);
    return Number.isInteger(n) ? n : NaN;
  };
  const categoriaId = entero(datos?.categoria_id);
  const cuentaId = entero(datos?.cuenta_id);
  if (Number.isNaN(categoriaId) || Number.isNaN(cuentaId)) {
    return { ok: false, error: 'Categoría o cuenta no válidas' };
  }

  const palabrasClave = listaPalabrasClave(datos?.palabras_clave).join(', ');
  if (palabrasClave.length > 255) {
    return { ok: false, error: 'Las palabras clave son demasiado largas (máximo 255 caracteres)' };
  }

  // A quién se le paga (opcional). Solo se incluye si viene en los datos, para no borrarlo al editar otros campos
  let destinatario;
  let destinatarioId;
  if (datos && 'destinatario' in datos) {
    destinatario = String(datos.destinatario ?? '').trim() || null;
    if (destinatario && (destinatario.length > 100 || /\d{4,}/.test(destinatario))) {
      return { ok: false, error: 'El destinatario debe ser un nombre (hasta 100 caracteres, sin números de cuenta)' };
    }
    destinatarioId = datos.destinatario_id === undefined || datos.destinatario_id === null ? null : Number(datos.destinatario_id);
    if (destinatarioId !== null && !Number.isInteger(destinatarioId)) destinatarioId = null;
  }

  // Frecuencia (mensual por defecto), mes desde el que cuenta un gasto no mensual y si el monto es aproximado: solo si vienen
  const extra = {};
  if (datos && datos.frecuencia !== undefined && datos.frecuencia !== null && datos.frecuencia !== '') {
    if (!['mensual', 'bimestral', 'trimestral', 'semestral', 'anual'].includes(datos.frecuencia)) {
      return { ok: false, error: 'La frecuencia debe ser mensual, bimestral, trimestral, semestral o anual' };
    }
    extra.frecuencia = datos.frecuencia;
  }
  if (datos && 'mes_inicio' in datos) {
    const mes = datos.mes_inicio === null || datos.mes_inicio === '' ? null : aNumero(datos.mes_inicio);
    if (mes !== null && (!Number.isInteger(mes) || mes < 1 || mes > 12)) return { ok: false, error: 'El mes de inicio debe estar entre 1 y 12' };
    extra.mes_inicio = mes;
  }
  // «Dato clave a buscar» (opcional): con él se buscan primero los pagos de este gasto en las cartolas
  if (datos && 'dato_clave' in datos) {
    const dato = String(datos.dato_clave ?? '').replace(/\s+/g, ' ').trim();
    if (dato.length > 100) return { ok: false, error: 'El dato clave es demasiado largo (máximo 100 caracteres)' };
    extra.dato_clave = dato || null;
  }
  if (datos && datos.monto_aproximado !== undefined && datos.monto_aproximado !== null) {
    if (![true, false, 0, 1, '0', '1', 'true', 'false'].includes(datos.monto_aproximado)) return { ok: false, error: 'monto_aproximado debe ser verdadero o falso' };
    extra.monto_aproximado = datos.monto_aproximado === true || datos.monto_aproximado === 1 || datos.monto_aproximado === '1' || datos.monto_aproximado === 'true';
  }

  return {
    ok: true,
    valores: {
      nombre,
      monto: Math.round(monto),
      dia_pago: diaPago,
      categoria_id: categoriaId,
      cuenta_id: cuentaId,
      palabras_clave: palabrasClave || null,
      ...extra,
      ...(destinatario !== undefined ? { destinatario, destinatario_id: destinatario ? destinatarioId : null } : {})
    }
  };
}

// ---------------------------------------------------------------------------
// Fechas del mes (hora de Chile)
// ---------------------------------------------------------------------------

/** Rango del mes de `hoy` (YYYY-MM-DD) y días que quedan, contando hoy */
export function infoMes(hoy) {
  const [anio, mes, dia] = hoy.split('-').map(Number);
  const diasMes = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  const mm = String(mes).padStart(2, '0');
  return {
    anio,
    mes,
    diaActual: dia,
    diasMes,
    diasRestantes: diasMes - dia + 1,
    inicio: `${anio}-${mm}-01`,
    fin: `${anio}-${mm}-${String(diasMes).padStart(2, '0')}`
  };
}

// ---------------------------------------------------------------------------
// Cálculo
// ---------------------------------------------------------------------------

/**
 * Un movimiento cuenta como gasto fijo si su categoría es la de un gasto fijo activo o si su
 * descripción contiene el nombre de uno o alguna de sus palabras clave (sin tildes ni
 * mayúsculas, textos de 3+ letras).
 * Limitación: una categoría compartida (p. ej. "Servicios") hace que todo lo de esa categoría
 * cuente como fijo.
 */
export function esGastoFijo(movimiento, gastosFijos) {
  // El pago de una cuota (ligado a su compra) siempre es un gasto fijo
  if (movimiento.compra_cuota_id !== null && movimiento.compra_cuota_id !== undefined) return true;
  // Una transferencia marcada como el pago de un gasto fijo (ver transferenciasBot.js) no se cuenta otra vez como gasto libre
  if (movimiento.gasto_fijo_id !== null && movimiento.gasto_fijo_id !== undefined) return true;

  const descripcion = normalizar(movimiento.descripcion);
  return gastosFijos.some(f => {
    // Las cuotas se reconocen solo por el vínculo del movimiento, nunca por el texto
    if (f.origen === 'cuota') return false;
    const mismaCategoria =
      f.categoria_id != null && movimiento.categoria_id != null &&
      Number(f.categoria_id) === Number(movimiento.categoria_id);
    const textos = [f.nombre, ...listaPalabrasClave(f.palabras_clave)].map(t => normalizar(t).trim());
    return mismaCategoria || textos.some(t => t.length >= 3 && descripcion.includes(t));
  });
}

/**
 * Calcula el resumen del mes. Función pura.
 * @param {object} p
 * @param {{ingreso_base: number|null, pct_fijos: number, pct_libres: number, pct_ahorro: number}} p.plan
 * @param {Array} p.gastosFijos gastos fijos (solo cuentan los activos)
 * @param {number} p.ingresosReales ingresos del mes sin traspasos
 * @param {Array} p.gastos movimientos del mes (compra y transferencia_terceros) con descripcion, monto, categoria_id
 * @param {string} p.hoy YYYY-MM-DD en America/Santiago
 * @param {number|null} p.saldoAhorro saldo real del ahorro (null = sin datos)
 * @param {number|null} p.variacionAhorro variación del mes del ahorro (null = sin datos)
 */
export function calcularPlan({ plan, gastosFijos = [], cuotas = [], ingresosReales = 0, gastos = [], hoy, saldoAhorro = null, variacionAhorro = null, fijosMes = null }) {
  const mes = infoMes(hoy);
  const fijosActivos = gastosFijos.filter(f => f.activo === undefined || f.activo === true || Number(f.activo) === 1);

  // Las cuotas en curso cuentan como gasto fijo del mes, salvo que ya exista un gasto fijo con
  // el mismo nombre (para no contarlas dos veces)
  const nombresFijos = new Set(fijosActivos.map(f => normalizar(f.nombre).trim()));
  const fijosDeCuotas = cuotas
    .filter(c => !nombresFijos.has(normalizar(c.alias).trim()))
    .map(c => ({ id: `cuota-${c.id}`, nombre: c.alias, monto: Number(c.monto_cuota), categoria_id: null, activo: true, origen: 'cuota' }));
  const activos = [...fijosActivos, ...fijosDeCuotas];

  const base = plan.ingreso_base === null || plan.ingreso_base === undefined || plan.ingreso_base === ''
    ? null
    : Number(plan.ingreso_base);
  const ingreso = base !== null ? base : Number(ingresosReales) || 0;

  const pct = {
    fijos: Number(plan.pct_fijos),
    libres: Number(plan.pct_libres),
    ahorro: Number(plan.pct_ahorro)
  };

  const metaAhorro = ingreso * pct.ahorro / 100;
  const presupuestoFijos = ingreso * pct.fijos / 100;
  // Con el estado del mes (gastos fijos cobrados y pendientes), los gastos fijos suman lo que ya se cobró de verdad más lo que falta por cobrar: el «disponible
  // para gastar» descuenta los pendientes del mes. Las cuotas siguen contando completas, y los que no tocan este mes (bimestrales, anuales) no cuentan.
  const montoCuotas = fijosDeCuotas.reduce((suma, f) => suma + Number(f.monto), 0);
  const fijosReales = fijosMes
    ? montoCuotas + Number(fijosMes.cobrado) + Number(fijosMes.pendiente)
    : activos.reduce((suma, f) => suma + Number(f.monto), 0);
  const presupuestoLibre = ingreso - metaAhorro - fijosReales;

  let gastadoLibre = 0;
  let gastadoFijo = 0;
  for (const g of gastos) {
    if (esGastoFijo(g, activos)) gastadoFijo += Number(g.monto);
    else gastadoLibre += Number(g.monto);
  }

  const disponible = presupuestoLibre - gastadoLibre;
  const disponiblePorDia = disponible > 0 ? disponible / mes.diasRestantes : 0;
  const pctLibreUsado = presupuestoLibre > 0
    ? Math.round(gastadoLibre / presupuestoLibre * 100)
    : (gastadoLibre > 0 ? 100 : 0);

  // Alertas
  const alertas = [];
  if (ingreso <= 0) {
    alertas.push({
      codigo: 'sin_ingresos',
      nivel: 'info',
      mensaje: base === null
        ? 'Aún no hay ingresos este mes. Define un ingreso base en el plan para calcular tu meta de ahorro y lo que puedes gastar.'
        : 'El ingreso base es 0: define uno mayor para calcular tu meta de ahorro.'
    });
  }
  if (ingreso > 0 && fijosReales > presupuestoFijos) {
    alertas.push({
      codigo: 'fijos_sobre_porcentaje',
      nivel: 'aviso',
      mensaje: `Tus gastos fijos (${dinero(fijosReales)}) superan el ${pct.fijos}% del ingreso (${dinero(presupuestoFijos)}).`
    });
  }
  if (gastadoLibre > 0 && gastadoLibre > presupuestoLibre) {
    alertas.push({ codigo: 'libre_sobre_100', nivel: 'critica', mensaje: 'Ya gastaste más que tu presupuesto libre del mes.' });
  } else if (presupuestoLibre > 0 && gastadoLibre >= presupuestoLibre * 0.8) {
    alertas.push({
      codigo: 'libre_sobre_80',
      nivel: 'aviso',
      mensaje: `Llevas el ${pctLibreUsado}% de tu presupuesto libre del mes.`
    });
  }
  if (disponible < 0) {
    alertas.push({
      codigo: 'ahorro_en_riesgo',
      nivel: 'critica',
      mensaje: `Tu meta de ahorro está en riesgo: te faltan ${dinero(-disponible)} para cubrir el mes.`
    });
  }

  return {
    mes,
    porcentajes: pct,
    ingreso: Math.round(ingreso),
    ingresoOrigen: base !== null ? 'base' : 'real',
    ingresoBase: base,
    ingresosReales: Math.round(Number(ingresosReales) || 0),
    metaAhorro: Math.round(metaAhorro),
    fijos: {
      presupuesto: Math.round(presupuestoFijos),
      real: Math.round(fijosReales),
      diferencia: Math.round(presupuestoFijos - fijosReales),
      cantidad: activos.length,
      ...(fijosMes ? { cobrado: Math.round(Number(fijosMes.cobrado)), pendiente: Math.round(Number(fijosMes.pendiente)) } : {}),
      gastadoEsteMes: Math.round(gastadoFijo),
      cuotas: {
        cantidad: fijosDeCuotas.length,
        monto: Math.round(fijosDeCuotas.reduce((suma, f) => suma + f.monto, 0))
      }
    },
    libre: {
      presupuesto: Math.round(presupuestoLibre),
      referenciaPorcentaje: Math.round(ingreso * pct.libres / 100),
      gastado: Math.round(gastadoLibre),
      porcentajeUsado: pctLibreUsado
    },
    disponible: Math.round(disponible),
    disponiblePorDia: Math.round(disponiblePorDia),
    ahorroReal: saldoAhorro === null || saldoAhorro === undefined ? null : Math.round(Number(saldoAhorro)),
    variacionAhorro: variacionAhorro === null || variacionAhorro === undefined ? null : Math.round(Number(variacionAhorro)),
    alertas
  };
}

// ---------------------------------------------------------------------------
// Datos (BD)
// ---------------------------------------------------------------------------

async function consulta() {
  return (await import('./db.js')).query;
}

function normalizarPlan(fila) {
  return {
    ingreso_base: fila.ingreso_base === null || fila.ingreso_base === undefined ? null : Number(fila.ingreso_base),
    pct_fijos: Number(fila.pct_fijos),
    pct_libres: Number(fila.pct_libres),
    pct_ahorro: Number(fila.pct_ahorro),
    actualizado_en: fila.actualizado_en ?? null
  };
}

function normalizarFijo(fila) {
  return { ...fila, monto: Number(fila.monto), activo: Number(fila.activo) === 1 };
}

/** Plan guardado (fila única); si falta, se crea con los valores por defecto */
export async function cargarPlan() {
  const query = await consulta();
  const [filas] = await query(
    'SELECT ingreso_base, pct_fijos, pct_libres, pct_ahorro, actualizado_en FROM plan_ahorro WHERE id = 1'
  );
  if (filas.length > 0) return normalizarPlan(filas[0]);

  await query(
    'INSERT INTO plan_ahorro (id, pct_fijos, pct_libres, pct_ahorro) VALUES (1, ?, ?, ?)',
    [PORCENTAJES_POR_DEFECTO.pct_fijos, PORCENTAJES_POR_DEFECTO.pct_libres, PORCENTAJES_POR_DEFECTO.pct_ahorro]
  );
  return { ingreso_base: null, ...PORCENTAJES_POR_DEFECTO, actualizado_en: null };
}

/** Guarda porcentajes e ingreso base (ya validados con validarPorcentajes) */
export async function guardarPlan({ ingreso_base: ingresoBase, pct_fijos, pct_libres, pct_ahorro }) {
  const query = await consulta();
  await query(
    `UPDATE plan_ahorro
     SET ingreso_base = ?, pct_fijos = ?, pct_libres = ?, pct_ahorro = ?, actualizado_en = CURRENT_TIMESTAMP
     WHERE id = 1`,
    [ingresoBase, pct_fijos, pct_libres, pct_ahorro]
  );
  return cargarPlan();
}

export async function listarGastosFijos({ incluirInactivos = false } = {}) {
  const query = await consulta();
  const [filas] = await query(
    `SELECT f.id, f.nombre, f.monto, f.dia_pago, f.categoria_id, f.cuenta_id, f.palabras_clave, f.activo,
            f.destinatario, f.destinatario_id, f.dato_clave,
            c.nombre AS categoria_nombre, cu.nombre AS cuenta_nombre
     FROM gastos_fijos f
     LEFT JOIN categorias c ON f.categoria_id = c.id
     LEFT JOIN cuentas cu ON f.cuenta_id = cu.id
     ${incluirInactivos ? '' : 'WHERE f.activo = 1'}
     ORDER BY f.nombre`
  );
  return filas.map(normalizarFijo);
}

export async function crearGastoFijo({ nombre, monto, dia_pago, categoria_id, cuenta_id, palabras_clave, destinatario = null, destinatario_id = null, frecuencia = 'mensual', mes_inicio = null, monto_aproximado = false, dato_clave = null }) {
  const query = await consulta();
  // Un gasto que no es mensual cuenta desde el mes en que se crea, salvo que se diga otro
  const inicio = frecuencia !== 'mensual' ? (mes_inicio ?? Number(fechaHoySantiago().slice(5, 7))) : mes_inicio;
  const [resultado] = await query(
    `INSERT INTO gastos_fijos (nombre, monto, dia_pago, categoria_id, cuenta_id, palabras_clave, destinatario, destinatario_id, frecuencia, mes_inicio, monto_aproximado, dato_clave)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [nombre, monto, dia_pago, categoria_id, cuenta_id, palabras_clave ?? null, destinatario, destinatario_id, frecuencia, inicio, monto_aproximado ? 1 : 0, dato_clave ?? null]
  );
  return resultado.insertId;
}

export async function actualizarGastoFijo(id, { nombre, monto, dia_pago, categoria_id, cuenta_id, palabras_clave, destinatario, destinatario_id, frecuencia, mes_inicio, monto_aproximado, dato_clave }, activo = true) {
  const query = await consulta();
  await query(
    `UPDATE gastos_fijos
     SET nombre = ?, monto = ?, dia_pago = ?, categoria_id = ?, cuenta_id = ?, palabras_clave = ?, activo = ?,
         actualizado_en = CURRENT_TIMESTAMP
     WHERE id = ?`,
    [nombre, monto, dia_pago, categoria_id, cuenta_id, palabras_clave ?? null, activo ? 1 : 0, id]
  );
  // La frecuencia, el mes de inicio y el monto aproximado solo se tocan si vienen
  if (dato_clave !== undefined) await query('UPDATE gastos_fijos SET dato_clave = ? WHERE id = ?', [dato_clave, id]);
  if (frecuencia !== undefined) await query('UPDATE gastos_fijos SET frecuencia = ? WHERE id = ?', [frecuencia, id]);
  if (mes_inicio !== undefined) await query('UPDATE gastos_fijos SET mes_inicio = ? WHERE id = ?', [mes_inicio, id]);
  if (monto_aproximado !== undefined) await query('UPDATE gastos_fijos SET monto_aproximado = ? WHERE id = ?', [monto_aproximado ? 1 : 0, id]);
  // El destinatario solo se toca si viene (editar otros campos no lo borra)
  if (destinatario !== undefined) {
    await query('UPDATE gastos_fijos SET destinatario = ?, destinatario_id = ? WHERE id = ?', [destinatario, destinatario_id ?? null, id]);
  }
}

/** Soft delete: activo = 0, no se borra la fila */
export async function desactivarGastoFijo(id) {
  const query = await consulta();
  const [resultado] = await query(
    'UPDATE gastos_fijos SET activo = 0, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?',
    [id]
  );
  return resultado.affectedRows > 0;
}

/** Plan, gastos fijos y resumen calculado del mes de `hoy` (por defecto, hoy en Chile) */
export async function obtenerPlan(hoy = fechaHoySantiago()) {
  const query = await consulta();
  const { inicio, fin } = infoMes(hoy);

  const [plan, gastosFijos] = await Promise.all([cargarPlan(), listarGastosFijos()]);

  const { cuentaPrincipal } = await import('./cuentasTarjetas.js');
  const principal = await cuentaPrincipal();
  // La principal y sus tarjetas de débito vinculadas cuentan como una sola cuenta (la de crédito no)
  const { idsDeLaPrincipal } = await import('./cuentasTarjetas.js');
  const ids = await idsDeLaPrincipal(principal);
  const [ingresos] = await query(
    `SELECT COALESCE(SUM(monto), 0) AS total FROM movimientos
     WHERE tipo = 'abono' AND ${sqlContable()} AND fecha BETWEEN ? AND ? ${principal ? `AND cuenta_id IN (${ids.map(() => '?').join(', ')})` : ''}`,
    principal ? [inicio, fin, ...ids] : [inicio, fin]
  );
  const cuotas = await comprasParaPlan(inicio, fin);
  const [gastos] = await query(
    `SELECT id, descripcion, monto, categoria_id, compra_cuota_id, gasto_fijo_id FROM movimientos
     WHERE tipo = 'cargo'
       AND tipo_movimiento IN (${TIPOS_GASTO_LIBRE.map(t => `'${t}'`).join(', ')})
       AND ${sqlContable()}
       AND fecha BETWEEN ? AND ?`,
    [inicio, fin]
  );
  // Una transferencia que incluía un gasto fijo «junto con otra cosa»: ese gasto ya cuenta como fijo, así que no se cuenta otra vez en lo libre
  try {
    const [juntos] = await query(`SELECT movimiento_id, monto FROM fijos_pagos WHERE mes = ? AND origen = 'junto' AND movimiento_id IS NOT NULL`, [inicio.slice(0, 7)]);
    for (const j of juntos) {
      const g = gastos.find(x => Number(x.id) === Number(j.movimiento_id));
      if (g) g.monto = Math.max(0, Number(g.monto) - Number(j.monto));
    }
  } catch {
    // sin la tabla, el plan sigue como antes
  }
  let saldoAhorro = null;
  let variacionAhorro = null;
  try {
    const real = await (await import('./ahorros.js')).resumenParaPlan(hoy);
    saldoAhorro = real.sinDatos ? null : real.saldo;
    variacionAhorro = real.variacion;
  } catch {
    saldoAhorro = null;
  }

  const resumen = calcularPlan({
    plan,
    gastosFijos,
    cuotas,
    ingresosReales: Number(ingresos[0].total) || 0,
    gastos,
    hoy,
    saldoAhorro,
    variacionAhorro,
    fijosMes: (await estadoDeFijos(hoy))?.totales ?? null
  });

  return { plan, gastosFijos, resumen };
}

/** El estado del mes de los gastos fijos (null si no se pudo calcular: el plan sigue con la suma de siempre) */
async function estadoDeFijos(hoy) {
  try {
    return await (await import('./gastosFijos.js')).estadoDelMes(hoy.slice(0, 7), hoy);
  } catch (error) {
    console.error('Error al calcular el estado de los gastos fijos:', error.code ?? error.name);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Texto libre (bot): /fijo y consultas sin comando
// ---------------------------------------------------------------------------

/**
 * Interpreta "arriendo 350 mil el 5 palabras dividendo, banco" (con o sin /fijo delante):
 * nombre, monto, día de pago y palabras clave opcionales (todo lo que sigue a "palabras" o
 * "palabras clave", separado por comas). Reutiliza el parser de montos. monto es null si no
 * hay un monto reconocible.
 */
export function parsearFijo(texto) {
  const completo = String(texto ?? '').replace(/^\s*\/\w+(?:@\w+)?\s*/, '').trim();

  // El «dato clave» ("dato Vivian") y las palabras clave se separan antes de buscar el monto (pueden traer números)
  let limpio = completo;
  let palabrasClave = null;
  let datoClave = null;
  const dato = /\bdato(?:\s+clave)?\s*:?\s+(.+?)(?=\s+palabras(?:\s+clave)?\b|$)/i.exec(limpio);
  if (dato) {
    datoClave = dato[1].replace(/\s+/g, ' ').trim().slice(0, 100) || null;
    limpio = `${limpio.slice(0, dato.index)} ${limpio.slice(dato.index + dato[0].length)}`.replace(/\s+/g, ' ').trim();
  }
  const claves = /\bpalabras(?:\s+clave)?\s*:?\s+(.+)$/i.exec(limpio);
  if (claves) {
    limpio = limpio.slice(0, claves.index).trim();
    palabrasClave = listaPalabrasClave(claves[1]).join(', ') || null;
  }

  const analisis = analizarMonto(limpio);
  if (!analisis) return { nombre: null, monto: null, diaPago: null, palabrasClave, datoClave };

  let resto = `${limpio.slice(0, analisis.inicio)} ${limpio.slice(analisis.fin)}`;

  let diaPago = null;
  const dia = /\b(?:el|dia|día|los)\s+(\d{1,2})\b/i.exec(resto);
  if (dia) {
    const numero = parseInt(dia[1], 10);
    if (numero >= 1 && numero <= 31) diaPago = numero;
    resto = resto.replace(dia[0], ' ');
  }

  const nombre = resto
    .replace(/\$+/g, ' ')
    .replace(/\b(?:mensuales?|al mes|cada mes)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    nombre: nombre ? nombre[0].toUpperCase() + nombre.slice(1) : null,
    monto: analisis.monto,
    diaPago,
    palabrasClave,
    datoClave
  };
}

// Palabras que no son parte del nombre de un gasto fijo al borde del texto
const CONECTORES_BORDE = new Set(['de', 'del', 'en', 'por', 'para', 'a', 'el', 'la', 'los', 'las', 'mi', 'mis', 'un', 'una', 'que', 'y']);

function limpiarBordes(texto) {
  const palabras = String(texto ?? '').replace(/[,;:¿?¡!]+/g, ' ').split(/\s+/).filter(Boolean);
  while (palabras.length > 0 && CONECTORES_BORDE.has(normalizar(palabras[0]))) palabras.shift();
  while (palabras.length > 0 && CONECTORES_BORDE.has(normalizar(palabras[palabras.length - 1]))) palabras.pop();
  return palabras.join(' ');
}

const capitalizar = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

/**
 * Reconoce un gasto fijo escrito con palabras: "Gasto fijo: 24 mil en telefonía, lo pago a Vivian",
 * "fijo 15.990 netflix", "agrega gasto fijo de 350 mil arriendo, se lo pago a Don Pedro el 5 de cada mes",
 * "pago fijo 24000 telefonía a Vivian". Devuelve null si el mensaje no empieza con "gasto fijo", "pago fijo" o
 * "fijo" (con un verbo como agrega o anota al comienzo, si quieres); si no, { nombre, monto, diaPago,
 * destinatario, palabrasClave }, donde monto y nombre son null si faltan (el bot los pregunta).
 * No toca "mis gastos fijos" ni "/fijos": el marcador debe ir al comienzo y en singular.
 */
export function parsearGastoFijoNatural(texto) {
  const original = String(texto ?? '').trim();
  if (!original || original.startsWith('/')) return null;

  const marcador = /^\s*(?:(?:por favor\s+)?(?:agrega(?:r|me)?|a[ñn]ade|a[ñn]adir|anota(?:r|me)?|registra(?:r|me)?|guarda(?:r|me)?|crea(?:r)?|nuevo|nueva)\s+)?(?:(?:un|el|mi)\s+)?(?:(?:gasto|pago)\s+)?fijo\b[\s:,.-]*/i.exec(original);
  if (!marcador || !/\bfijo\b/i.test(marcador[0])) return null;
  let resto = original.slice(marcador[0].length).trim();

  // El dato clave ("dato Vivian") y las palabras clave ("palabras movistar, entel") van al final y se separan antes de buscar destinatario, monto y día
  let datoClave = null;
  const dato = /\bdato(?:\s+clave)?\s*:?\s+(.+?)(?=\s+palabras(?:\s+clave)?\b|$)/i.exec(resto);
  if (dato) {
    datoClave = dato[1].replace(/\s+/g, ' ').trim().slice(0, 100) || null;
    resto = `${resto.slice(0, dato.index)} ${resto.slice(dato.index + dato[0].length)}`.replace(/\s+/g, ' ').trim();
  }
  let palabrasClave = null;
  const claves = /\bpalabras(?:\s+clave)?\s*:?\s+(.+)$/i.exec(resto);
  if (claves) {
    palabrasClave = listaPalabrasClave(claves[1]).join(', ') || null;
    resto = resto.slice(0, claves.index).trim();
  }

  // A quién se le paga: "lo pago a Vivian", "se lo pago a Don Pedro", "le pago a Camila", o un "a Vivian" al final
  let destinatario = null;
  const paga = /[,;]?\s*(?:(?:se\s+)?(?:lo|la|le)\s+)?(?:pago|transfiero|deposito|giro|paga)\s+a\s+(.+?)(?=\s+(?:el|los|cada|d[ií]a)\s+\d|\s+(?:cada|todos los)\s+mes|[,;]|$)/i.exec(resto);
  if (paga) {
    destinatario = paga[1];
    resto = resto.replace(paga[0], ' ');
  } else {
    // "a Vivian", con o sin el día después: "telefonía a Vivian el 5"
    const alFinal = /\s+a\s+((?:(?:don|doña|dona|sr|sra)\s+)?[A-ZÁÉÍÓÚÑ][\p{L}'-]+(?:\s+[A-ZÁÉÍÓÚÑ][\p{L}'-]+){0,2})(?=(?:\s+(?:el|dia|día|los)\s+\d{1,2}(?:\s+de\s+cada\s+mes|\s+cada\s+mes)?)?\s*$)/u.exec(resto);
    if (alFinal) {
      destinatario = alFinal[1];
      resto = resto.slice(0, alFinal.index) + resto.slice(alFinal.index + alFinal[0].length);
    }
  }
  if (destinatario) {
    destinatario = destinatario.replace(/[\s.,;:]+$/g, '').replace(/\s+/g, ' ').trim();
    if (!destinatario || /\d/.test(destinatario) || destinatario.length > 80) destinatario = null;
    else destinatario = destinatario.split(' ').map(capitalizar).join(' ');
  }

  const base = parsearFijo(resto);
  const nombre = limpiarBordes(base.nombre ?? resto.replace(/\$+/g, ' '));
  return {
    nombre: nombre ? capitalizar(nombre) : null,
    monto: base.monto,
    diaPago: base.diaPago,
    destinatario,
    palabrasClave,
    datoClave
  };
}

/**
 * Detecta "cuánto puedo gastar", "cuánto me queda", "cuánto debería ahorrar" sin comando.
 * Solo si el mensaje no trae ningún número (nunca un monto).
 */
export function detectarConsultaPlan(texto) {
  const original = String(texto ?? '').trim();
  if (!original || original.startsWith('/') || /\d/.test(original) || analizarMonto(original)) return false;

  return /\bcuanto\s+(?:puedo\s+gastar|me\s+queda|deberia\s+ahorrar|debo\s+ahorrar|tengo\s+que\s+ahorrar|tengo\s+para\s+gastar)\b/
    .test(normalizar(original));
}
