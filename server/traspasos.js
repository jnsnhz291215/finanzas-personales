/**
 * Traspasos entre cuentas propias. Busca un cargo y un abono del mismo monto (pesos enteros), en cuentas distintas, a ±3 días
 * hábiles (sábado y domingo no cuentan; los feriados se tratan como hábiles). Si la glosa nombra a Juan, su RUT, la otra
 * institución o dice transferencia/traspaso, y hay un solo candidato, se ligan solos: no son gasto ni ingreso. Si el destino
 * es una cuenta de ahorro, el abono también es un depósito de ahorro.
 *
 * Con varios candidatos o una glosa poco clara queda en espera («Posible traspaso entre tus cuentas»). Si solo llegó un lado
 * que parece traspaso, queda «pendiente» y se vuelve a buscar con cada cartola o captura. A los 15 días sin calce se pregunta
 * una vez. Un par confirmado o rechazado no se vuelve a proponer.
 */

import crypto from 'node:crypto';
import { fechaHoySantiago, sumarDias, diaSemana } from './telegram/fechas.js';
import { normalizar } from './telegram/cuentas.js';
import { coincideAlguno, glosaTieneRut } from './aliasAhorro.js';
import { enTransaccion } from './transaccion.js';

const TIPOS_TARJETA = new Set(['tarjeta_credito', 'tarjeta_debito']);
const SIN_CALCE = new Set(['pago_tarjeta', 'transferencia_propia']);

export function diasHabilesEntre(a, b) {
  const inicio = String(a).slice(0, 10);
  const fin = String(b).slice(0, 10);
  if (!inicio || !fin || inicio === fin) return inicio === fin ? 0 : 99;
  let cursor = inicio < fin ? inicio : fin;
  const hasta = inicio < fin ? fin : inicio;
  let n = 0;
  while (cursor < hasta) {
    cursor = sumarDias(cursor, 1);
    const dia = diaSemana(cursor);
    if (dia !== 0 && dia !== 6) n += 1;
  }
  return n;
}

export function esCuentaPropia(cuenta, aliasTitular) {
  if (!cuenta || Number(cuenta.activa) === 0) return false;
  if (!TIPOS_TARJETA.has(cuenta.tipo)) return true;
  if (!cuenta.titular) return true;
  return coincideAlguno(cuenta.titular, aliasTitular);
}

function senalesDe(glosa, otraInstitucion, { aliasTitular, ruts }) {
  const texto = String(glosa ?? '');
  const n = normalizar(texto);
  const senales = [];
  if (coincideAlguno(texto, aliasTitular)) senales.push('titular');
  if ((ruts ?? []).some((rut) => glosaTieneRut(texto, rut))) senales.push('rut');
  if (otraInstitucion && normalizar(otraInstitucion).length >= 4 && n.includes(normalizar(otraInstitucion))) senales.push('institucion');
  if (n.includes('transferencia') || n.includes('traspaso')) senales.push('glosa');
  return senales;
}

function pareceUnLado(mov, cuentas, ctx) {
  const otras = cuentas.filter((c) => Number(c.id) !== Number(mov.cuenta_id) && c.banco);
  const glosa = mov.descripcion;
  if (coincideAlguno(glosa, ctx.aliasTitular)) return true;
  if (ctx.ruts.some((rut) => glosaTieneRut(glosa, rut))) return true;
  if (normalizar(glosa).includes('traspaso')) return true;
  return otras.some((c) => c.banco && normalizar(c.banco).length >= 4 && normalizar(glosa).includes(normalizar(c.banco)));
}

/**
 * Pares de alta (ligar) y de baja (preguntar). Función pura: `rechazados` es un conjunto "salida:entrada".
 */
export function proponerTraspasos(movimientos, cuentas, { aliasTitular = [], ruts = [], rechazados = new Set() } = {}) {
  const propias = new Map(cuentas.filter((c) => esCuentaPropia(c, aliasTitular)).map((c) => [Number(c.id), c]));
  const vivos = movimientos.filter((m) => propias.has(Number(m.cuenta_id)) && !SIN_CALCE.has(m.tipo_movimiento) && !m.traspaso_id
    && !['ligado', 'rechazado', 'por_confirmar'].includes(m.estado_calce));
  const abonos = vivos.filter((m) => m.tipo === 'abono');
  const usados = new Set();
  const altos = [];
  const bajos = [];
  const ctx = { aliasTitular, ruts };

  for (const cargo of vivos.filter((m) => m.tipo === 'cargo')) {
    if (usados.has(cargo.id)) continue;
    const pares = abonos.filter((a) => !usados.has(a.id) && Number(a.cuenta_id) !== Number(cargo.cuenta_id)
      && Math.round(Number(a.monto)) === Math.round(Number(cargo.monto))
      && diasHabilesEntre(cargo.fecha, a.fecha) <= 3
      && !rechazados.has(`${cargo.id}:${a.id}`));
    if (pares.length === 0) continue;
    const conSenal = pares.map((entrada) => {
      const destino = propias.get(Number(entrada.cuenta_id));
      const origen = propias.get(Number(cargo.cuenta_id));
      const senales = [
        ...senalesDe(`${cargo.descripcion} ${entrada.descripcion}`, destino?.banco, ctx),
        ...senalesDe(`${cargo.descripcion} ${entrada.descripcion}`, origen?.banco, ctx)
      ];
      return { entrada, clara: senales.length > 0 };
    });
    const claras = conSenal.filter((p) => p.clara);
    const orden = (p) => diasHabilesEntre(cargo.fecha, p.entrada.fecha);
    if (pares.length === 1 && claras.length === 1) {
      altos.push({ salida: cargo, entrada: pares[0] });
      usados.add(cargo.id);
      usados.add(pares[0].id);
    } else if (claras.length === 1) {
      altos.push({ salida: cargo, entrada: claras[0].entrada });
      usados.add(cargo.id);
      usados.add(claras[0].entrada.id);
    } else {
      conSenal.sort((a, b) => orden(a) - orden(b));
      bajos.push({ salida: cargo, entrada: conSenal[0].entrada });
      usados.add(cargo.id);
      usados.add(conSenal[0].entrada.id);
    }
  }
  return { altos, bajos, usados };
}

let enCurso = false;
let avisador = null;

/** El bot registra aquí el envío de las preguntas, para no acoplar Telegram a la detección. */
export function alDetectarTraspasos(fn) {
  avisador = fn;
}

async function consulta() {
  return (await import('./db.js')).query;
}

async function contexto() {
  const query = await consulta();
  const [alias] = await query(`SELECT tipo, texto FROM alias_ahorro WHERE activo = 1`);
  const [ruts] = await query(`SELECT rut FROM datos_transferencia WHERE activo = 1 AND rut IS NOT NULL AND rut <> ''`);
  const [cuentas] = await query(`SELECT id, nombre, tipo, banco, titular, activa FROM cuentas WHERE activa = 1`);
  const [rechazo] = await query('SELECT salida_id, entrada_id FROM calces_rechazados');
  return {
    aliasTitular: alias.filter((a) => a.tipo === 'titular').map((a) => a.texto),
    ruts: ruts.map((r) => r.rut),
    cuentas: cuentas.map((c) => ({ ...c, id: Number(c.id) })),
    rechazados: new Set(rechazo.map((r) => `${r.salida_id}:${r.entrada_id}`))
  };
}

async function ligar(salida, entrada, cuentas) {
  const traspasoId = crypto.randomUUID();
  const destino = cuentas.find((c) => Number(c.id) === Number(entrada.cuenta_id));
  await enTransaccion(async (q) => {
    await q(
      `UPDATE movimientos SET traspaso_id = ?, estado_calce = 'ligado', tipo_movimiento = 'transferencia_propia', cuenta_destino_id = ? WHERE id = ?`,
      [traspasoId, entrada.cuenta_id, salida.id]
    );
    await q(
      `UPDATE movimientos SET traspaso_id = ?, estado_calce = 'ligado', tipo_movimiento = 'transferencia_propia' WHERE id = ?`,
      [traspasoId, entrada.id]
    );
    if (destino && (destino.tipo === 'ahorro' || destino.tipo === 'cuenta_ahorro')) {
      const ya = await q('SELECT id FROM movimientos_ahorro WHERE movimiento_id = ?', [entrada.id]);
      if ((ya.filas ?? []).length === 0) {
        await q(
          `INSERT INTO movimientos_ahorro (cuenta_id, fecha, monto, tipo, movimiento_id, nota, creado) VALUES (?, ?, ?, 'deposito', ?, 'traspaso', ?)`,
          [destino.id, String(entrada.fecha).slice(0, 10), Math.abs(Number(entrada.monto)), entrada.id, Date.now()]
        );
      }
    }
  });
  return traspasoId;
}

async function asegurarCarga(query) {
  const [hay] = await query(
    `SELECT id FROM cargas WHERE origen = 'traspaso' AND estado IN ('en_espera', 'resolviendo') ORDER BY id DESC LIMIT 1`
  );
  if (hay.length > 0) return Number(hay[0].id);
  const ahora = Date.now();
  const [r] = await query(
    `INSERT INTO cargas (origen, estado, creada, actualizada, recordatorio) VALUES ('traspaso', 'en_espera', ?, ?, 0)`,
    [ahora, ahora]
  );
  return Number(r.insertId);
}

function datosPares(salida, entrada) {
  return JSON.stringify({
    salida_id: Number(salida.id),
    entrada_id: Number(entrada.id),
    avisado: false
  });
}

/**
 * Busca traspasos. Sin argumentos mira los últimos 21 días y escribe (liga los de alta confianza y deja el resto en espera).
 * `escribir: false` solo devuelve el plan. `desde`/`hasta` amplían el rango (la sincronización pasa todo el historial).
 */
export async function detectarTraspasos({ desde = null, hasta = null, escribir = true } = {}) {
  if (enCurso) return { altos: 0, bajos: 0, pendientes: 0, paresAltos: [], paresBajos: [], sueltos: [] };
  enCurso = true;
  try {
    const query = await consulta();
    const ctx = await contexto();
    const desdeFecha = desde || sumarDias(fechaHoySantiago(), -21);
    const hastaFecha = hasta || '9999-12-31';
    const [movimientos] = await query(
      `SELECT id, cuenta_id, fecha, descripcion, monto, tipo, tipo_movimiento, estado_calce, traspaso_id, importado_de, huella
       FROM movimientos
       WHERE ((fecha >= ? AND fecha <= ?) AND (estado_calce IS NULL OR estado_calce = '' OR estado_calce = 'pendiente'))
          OR estado_calce = 'pendiente'`,
      [desdeFecha, hastaFecha]
    );
    const lista = movimientos.map((m) => ({ ...m, id: Number(m.id), cuenta_id: Number(m.cuenta_id), fecha: String(m.fecha).slice(0, 10) }));
    const { altos, bajos, usados } = proponerTraspasos(lista, ctx.cuentas, ctx);
    const sueltos = lista.filter((m) => !usados.has(m.id) && !m.traspaso_id && !SIN_CALCE.has(m.tipo_movimiento)
      && ['cargo', 'abono'].includes(m.tipo)
      && (m.estado_calce === 'pendiente' || (m.estado_calce !== 'por_confirmar' && pareceUnLado(m, ctx.cuentas, ctx))));
    if (!escribir) {
      return { altos: altos.length, bajos: bajos.length, pendientes: sueltos.length, paresAltos: altos, paresBajos: bajos, sueltos };
    }
    for (const par of altos) await ligar(par.salida, par.entrada, ctx.cuentas);

    if (bajos.length > 0) {
      const cargaId = await asegurarCarga(query);
      for (const par of bajos) {
        const clave = `${par.salida.id}:${par.entrada.id}`;
        if (ctx.rechazados.has(clave)) continue;
        const [ya] = await query(
          `SELECT id FROM movimientos_en_espera WHERE motivo_codigo = 'posible_traspaso' AND datos LIKE ?`,
          [`%"salida_id":${par.salida.id},"entrada_id":${par.entrada.id},%`]
        );
        if (ya.length > 0) continue;
        await query(`UPDATE movimientos SET estado_calce = 'por_confirmar' WHERE id IN (?, ?)`, [par.salida.id, par.entrada.id]);
        await query(
          `INSERT INTO movimientos_en_espera
             (carga_id, orden, fecha, monto, tipo, descripcion, cuenta_id, cuenta_nombre, estado, motivo_codigo, motivo, datos, preguntado)
           VALUES (?, 0, ?, ?, 'cargo', ?, ?, ?, 'pendiente', 'posible_traspaso', 'Posible traspaso entre tus cuentas', ?, 0)`,
          [cargaId, par.salida.fecha, Math.abs(Number(par.salida.monto)),
            `${par.salida.descripcion} → ${par.entrada.descripcion}`.slice(0, 240),
            par.salida.cuenta_id, ctx.cuentas.find((c) => c.id === par.salida.cuenta_id)?.nombre ?? null, datosPares(par.salida, par.entrada)]
        );
      }
    }

    const hoy = fechaHoySantiago();
    let pendientes = 0;
    for (const m of lista) {
      if (usados.has(m.id) || m.traspaso_id || SIN_CALCE.has(m.tipo_movimiento)) continue;
      if (!['cargo', 'abono'].includes(m.tipo)) continue;
      if (m.estado_calce === 'pendiente' || (m.estado_calce !== 'por_confirmar' && pareceUnLado(m, ctx.cuentas, ctx))) {
        if (m.estado_calce !== 'pendiente') {
          await query(`UPDATE movimientos SET estado_calce = 'pendiente' WHERE id = ? AND (estado_calce IS NULL OR estado_calce = '')`, [m.id]);
        }
        if (sumarDias(m.fecha, 15) > hoy) continue;
        const [ya] = await query(
          `SELECT id FROM movimientos_en_espera WHERE motivo_codigo = 'traspaso_sin_par' AND datos LIKE ?`,
          [`%"movimiento_id":${m.id},%`]
        );
        if (ya.length > 0) continue;
        const cargaId = await asegurarCarga(query);
        await query(
          `INSERT INTO movimientos_en_espera
             (carga_id, orden, fecha, monto, tipo, descripcion, cuenta_id, cuenta_nombre, estado, motivo_codigo, motivo, datos, preguntado)
           VALUES (?, 0, ?, ?, ?, ?, ?, ?, 'pendiente', 'traspaso_sin_par', 'Traspaso pendiente de calzar', ?, 0)`,
          [cargaId, m.fecha, Math.abs(Number(m.monto)), m.tipo, String(m.descripcion ?? '').slice(0, 240), m.cuenta_id,
            ctx.cuentas.find((c) => c.id === m.cuenta_id)?.nombre ?? null,
            JSON.stringify({ movimiento_id: m.id, avisado: false })]
        );
        pendientes += 1;
      }
    }
    try {
      await avisador?.();
    } catch (error) {
      console.error('Error al avisar un traspaso:', error.code ?? error.name);
    }
    return { altos: altos.length, bajos: bajos.length, pendientes, paresAltos: altos, paresBajos: bajos, sueltos };
  } finally {
    enCurso = false;
  }
}

function leerDatos(espera) {
  const crudo = espera?.datos;
  if (!crudo) return {};
  if (typeof crudo === 'object') return crudo;
  try { return JSON.parse(crudo); } catch { return {}; }
}

export async function aceptarPregunta(espera) {
  const datos = leerDatos(espera);
  const query = await consulta();
  if (espera.motivo_codigo === 'traspaso_sin_par') return { ok: true };
  const [movs] = await query('SELECT id, cuenta_id, fecha, monto, descripcion, tipo FROM movimientos WHERE id IN (?, ?)', [datos.salida_id, datos.entrada_id]);
  const salida = movs.find((m) => Number(m.id) === Number(datos.salida_id));
  const entrada = movs.find((m) => Number(m.id) === Number(datos.entrada_id));
  if (!salida || !entrada) return { ok: false, motivo: 'no_existe' };
  const [cuentas] = await query('SELECT id, nombre, tipo, banco, titular, activa FROM cuentas');
  await ligar(salida, entrada, cuentas.map((c) => ({ ...c, id: Number(c.id) })));
  return { ok: true, movimientoId: Number(entrada.id) };
}

export async function rechazarPregunta(espera) {
  const datos = leerDatos(espera);
  const query = await consulta();
  if (espera.motivo_codigo === 'traspaso_sin_par' && datos.movimiento_id) {
    await query(`UPDATE movimientos SET estado_calce = 'rechazado' WHERE id = ? AND estado_calce = 'pendiente'`, [datos.movimiento_id]);
    return { ok: true };
  }
  if (!datos.salida_id || !datos.entrada_id) return { ok: false, motivo: 'no_existe' };
  const { motorDB } = await import('./db.js');
  const ignore = motorDB === 'sqlite' ? 'INSERT OR IGNORE' : 'INSERT IGNORE';
  await query(
    `${ignore} INTO calces_rechazados (salida_id, entrada_id, motivo, creado) VALUES (?, ?, 'distintos', ?)`,
    [datos.salida_id, datos.entrada_id, Date.now()]
  );
  await query(
    `UPDATE movimientos SET estado_calce = NULL, traspaso_id = NULL WHERE id IN (?, ?) AND estado_calce = 'por_confirmar'`,
    [datos.salida_id, datos.entrada_id]
  );
  return { ok: true };
}

/** Quita el vínculo. El par no se vuelve a proponer; el cargo queda como compra y el abono como ingreso. */
export async function desligarTraspaso(movimientoId) {
  const query = await consulta();
  const [uno] = await query('SELECT id, traspaso_id, tipo, compra_cuota_id FROM movimientos WHERE id = ?', [movimientoId]);
  if (!uno[0]?.traspaso_id) throw Object.assign(new Error('Ese movimiento no está ligado a un traspaso'), { paso: 'traspasos', estado: 404, esValidacion: true });
  const [par] = await query(
    'SELECT id, tipo, compra_cuota_id, cuenta_id FROM movimientos WHERE traspaso_id = ?',
    [uno[0].traspaso_id]
  );
  const cargo = par.find((m) => m.tipo === 'cargo');
  const abono = par.find((m) => m.tipo === 'abono');
  const { motorDB } = await import('./db.js');
  const ignore = motorDB === 'sqlite' ? 'INSERT OR IGNORE' : 'INSERT IGNORE';
  if (cargo && abono) {
    await query(`${ignore} INTO calces_rechazados (salida_id, entrada_id, motivo, creado) VALUES (?, ?, 'desligado', ?)`, [cargo.id, abono.id, Date.now()]);
  }
  for (const m of par) {
    const tipoMovimiento = m.compra_cuota_id ? 'transferencia_terceros' : (m.tipo === 'abono' ? 'ingreso' : 'compra');
    await query(
      `UPDATE movimientos SET traspaso_id = NULL, estado_calce = 'rechazado', tipo_movimiento = ?, cuenta_destino_id = NULL WHERE id = ?`,
      [tipoMovimiento, m.id]
    );
  }
  const ids = par.map((m) => Number(m.id));
  if (ids.length > 0) {
    await query(
      `DELETE FROM movimientos_ahorro WHERE nota = 'traspaso' AND movimiento_id IN (${ids.map(() => '?').join(', ')})`,
      ids
    );
  }
  return { ok: true, ids };
}
