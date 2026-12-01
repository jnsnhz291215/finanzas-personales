/**
 * «Cuentas y tarjetas»: el modelo detrás de la API, de la app y de /cuentas.
 *
 * Todo vive en la tabla `cuentas`. Una TARJETA es una fila de tipo tarjeta_credito o tarjeta_debito y una CUENTA es cualquier otra (corriente, vista,
 * ahorro, efectivo). Una tarjeta puede existir sola o estar vinculada a una cuenta con `cuenta_vinculada_id`; una cuenta puede tener varias tarjetas.
 *
 * - `origen`: 'manual' (la creó el usuario) o 'automatico' (la creó una cartola). Una automática se puede renombrar, vincular y desactivar, pero no
 *   cambiar de banco, tipo ni de últimos 4 (con eso las cartolas la reconocen).
 * - `nombre` es el nombre real; `nombre_mostrar` es cómo se muestra. En una manual, renombrar cambia `nombre`; en una automática cambia solo
 *   `nombre_mostrar` (el nombre real sigue siendo el que la cartola le puso).
 * - Últimos 4: de la tarjeta en `ultimos4`, de la cuenta en `ultimos4_cuenta`. En la API siempre se llama `ultimos4`. Nunca se guarda un número completo.
 *
 * Las funciones puras (validar, agrupar, sugerir) no tocan la base; el resto la importa de forma diferida.
 */

import { leerCuatroDigitos } from './edicionCuentas.js';
import { enmascararTexto } from './api/mascara.js';

export const TIPOS_CUENTA = ['cuenta_corriente', 'cuenta_vista', 'cuenta_ahorro'];
export const TIPOS_TARJETA = ['tarjeta_credito', 'tarjeta_debito'];
export const ORIGENES = ['manual', 'automatico'];

export const esTarjeta = (tipo) => TIPOS_TARJETA.includes(tipo);

/** Una tarjeta, una cuenta de ahorro (banco o reserva) y el efectivo no pueden ser la cuenta principal. */
export function puedeSerPrincipal(tipo) {
  return !esTarjeta(tipo) && tipo !== 'ahorro' && tipo !== 'cuenta_ahorro' && tipo !== 'efectivo' && tipo !== 'cuenta_credito';
}

/** La cuenta de crédito de una tarjeta (la detecta su cartola): no tiene movimientos propios ni cuenta para el saldo de la principal */
export const esCuentaDeCredito = (tipo) => tipo === 'cuenta_credito';

export async function cuentaPrincipal() {
  const query = await consulta();
  const [filas] = await query(
    `SELECT id, nombre, nombre_mostrar, tipo FROM cuentas WHERE es_principal = 1 AND activa = 1 ORDER BY id LIMIT 1`
  );
  return filas[0] ? { ...filas[0], id: Number(filas[0].id) } : null;
}

/**
 * Los ids que cuentan como «la cuenta principal»: ella y sus tarjetas de DÉBITO vinculadas (un gasto o un abono con la débito es plata de esa cuenta).
 * Una tarjeta de crédito vinculada NO entra: sus compras son gastos y sus pagos son pago_tarjeta, nunca ingresos de la principal.
 */
export async function idsDeLaPrincipal(principal) {
  if (!principal) return [];
  const query = await consulta();
  const [filas] = await query(`SELECT id FROM cuentas WHERE tipo = 'tarjeta_debito' AND cuenta_vinculada_id = ? AND activa = 1`, [principal.id]);
  return [Number(principal.id), ...filas.map(f => Number(f.id))];
}

/** Marca una cuenta como principal y desmarca la anterior. `false` solo quita la marca de esta. */
export async function marcarPrincipal(id, valor) {
  const actual = await obtenerFila(id);
  if (!actual) throw fallo('cuentas', 'No encontré esa cuenta', 404);
  if (esTarjeta(actual.tipo)) throw fallo('cuentas', 'Una tarjeta no puede ser la cuenta principal', 409);
  if (valor && !puedeSerPrincipal(actual.tipo)) throw fallo('cuentas', 'No pueden ser principal las tarjetas, las cuentas de ahorro ni el efectivo', 409);
  const { enTransaccion } = await import('./transaccion.js');
  await enTransaccion(async (q) => {
    if (valor) await q('UPDATE cuentas SET es_principal = 0 WHERE es_principal = 1');
    await q('UPDATE cuentas SET es_principal = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?', [valor ? 1 : 0, id]);
  });
  return obtenerFila(id);
}

/** Un error de la solicitud con su paso, su causa y su estado HTTP (la API lo muestra tal cual) */
function fallo(paso, causa, estado = 400, extra = {}) {
  return Object.assign(new Error(causa), { paso, estado, codigoApp: 'VALIDACION', esValidacion: true, ...extra });
}

async function consulta() {
  return (await import('./db.js')).query;
}

const textoOpcional = (valor, campo, max = 150) => {
  if (valor === undefined) return undefined;
  if (valor === null || String(valor).trim() === '') return null;
  const t = String(valor).replace(/\s+/g, ' ').trim();
  if (t.length > max) throw fallo('cuentas', `${campo} es demasiado largo (máximo ${max} caracteres)`);
  return t;
};

/** Los 4 dígitos: undefined si no vino, null si vino vacío, o los 4 dígitos. Nunca acepta un número largo. */
function leerDigitos(valor) {
  if (valor === undefined) return undefined;
  if (valor === null || String(valor).trim() === '') return null;
  const r = leerCuatroDigitos(valor);
  if (r.error) throw fallo('cuentas', r.largo ? 'ultimos4 debe tener exactamente 4 dígitos: nunca mandes el número completo' : 'ultimos4 debe tener exactamente 4 dígitos');
  return r.digitos;
}

/** Los últimos 4 de una fila: de la tarjeta o de la cuenta, según lo que sea */
export const digitosDe = (c) => (esTarjeta(c.tipo) ? c.ultimos4 : c.ultimos4_cuenta) ?? null;

/** Dónde se guardan los últimos 4 de cada tipo de fila */
export const columnaDigitos = (tipo) => (esTarjeta(tipo) ? 'ultimos4' : 'ultimos4_cuenta');

// ---------------------------------------------------------------------------
// Validación (funciones puras)
// ---------------------------------------------------------------------------

/**
 * Valida el cuerpo de un alta. `familia`: 'cuenta' o 'tarjeta'. Devuelve los valores listos para guardar:
 * { nombre, banco, tipo, titular, ultimos4, nombre_mostrar, cuenta_id }
 */
export function validarAlta(cuerpo, familia) {
  const c = cuerpo ?? {};
  const permitidos = familia === 'tarjeta' ? TIPOS_TARJETA : TIPOS_CUENTA;
  if (!permitidos.includes(c.tipo)) throw fallo('cuentas', `tipo debe ser uno de: ${permitidos.join(', ')}`);
  const nombre = textoOpcional(c.nombre, 'nombre');
  if (!nombre) throw fallo('cuentas', 'nombre es obligatorio');
  return {
    nombre,
    tipo: c.tipo,
    banco: textoOpcional(c.banco, 'banco', 100) ?? null,
    titular: textoOpcional(c.titular, 'titular') ?? null,
    ultimos4: leerDigitos(c.ultimos4) ?? null,
    nombre_mostrar: textoOpcional(c.nombre_mostrar, 'nombre_mostrar') ?? null,
    cuenta_id: c.cuenta_id === undefined || c.cuenta_id === null || c.cuenta_id === '' ? null : Number(c.cuenta_id)
  };
}

/**
 * Valida un PATCH sobre una fila existente. Una automática no puede cambiar banco, tipo ni ultimos4. Devuelve los cambios por columna de la tabla
 * (solo lo que vino): { nombre?, nombre_mostrar?, banco?, tipo?, titular?, <columna de dígitos>?, activa? }.
 */
export function validarCambios(cuerpo, actual) {
  const c = cuerpo ?? {};
  const automatica = actual.origen === 'automatico';
  const cambios = {};

  for (const campo of ['banco', 'tipo', 'ultimos4']) {
    if (c[campo] !== undefined && automatica) {
      throw fallo('cuentas', `${campo} no se puede cambiar en una ${esTarjeta(actual.tipo) ? 'tarjeta' : 'cuenta'} automática (la crearon tus cartolas y con eso se reconocen): se puede renombrar, vincular y desactivar`, 409);
    }
  }

  if (c.nombre !== undefined) {
    const nombre = textoOpcional(c.nombre, 'nombre');
    if (!nombre) throw fallo('cuentas', 'nombre no puede quedar vacío');
    // En una automática el nombre real no cambia: se renombra solo cómo se muestra
    if (automatica) cambios.nombre_mostrar = nombre;
    else cambios.nombre = nombre;
  }
  if (c.nombre_mostrar !== undefined) cambios.nombre_mostrar = textoOpcional(c.nombre_mostrar, 'nombre_mostrar') ?? null;
  if (c.titular !== undefined) cambios.titular = textoOpcional(c.titular, 'titular') ?? null;
  if (c.banco !== undefined) cambios.banco = textoOpcional(c.banco, 'banco', 100) ?? null;

  if (c.tipo !== undefined) {
    const familia = esTarjeta(actual.tipo) ? TIPOS_TARJETA : TIPOS_CUENTA;
    if (!familia.includes(c.tipo)) throw fallo('cuentas', `tipo debe ser uno de: ${familia.join(', ')} (una cuenta no se convierte en tarjeta ni al revés)`);
    cambios.tipo = c.tipo;
  }
  if (c.ultimos4 !== undefined) cambios[columnaDigitos(cambios.tipo ?? actual.tipo)] = leerDigitos(c.ultimos4) ?? null;

  if (c.activa !== undefined) {
    if (typeof c.activa !== 'boolean') throw fallo('cuentas', 'activa debe ser true o false');
    cambios.activa = c.activa ? 1 : 0;
  }
  if (Object.keys(cambios).length === 0) throw fallo('cuentas', 'No mandaste ningún cambio válido (nombre, nombre_mostrar, banco, tipo, titular, ultimos4 o activa)');
  return cambios;
}

// ---------------------------------------------------------------------------
// Presentación y agrupación (funciones puras)
// ---------------------------------------------------------------------------

/** Una fila lista para la API: sin números largos y con el nombre para mostrar */
export function serializarCuenta(c) {
  const tarjeta = esTarjeta(c.tipo);
  return {
    id: Number(c.id),
    nombre: enmascararTexto(c.nombre_mostrar || c.nombre),
    nombre_real: enmascararTexto(c.nombre),
    nombre_mostrar: enmascararTexto(c.nombre_mostrar ?? null),
    tipo: c.tipo,
    clase: tarjeta ? 'tarjeta' : 'cuenta',
    banco: c.banco ?? null,
    titular: enmascararTexto(c.titular ?? null),
    ultimos4: digitosDe(c) && /^\d{4}$/.test(String(digitosDe(c))) ? String(digitosDe(c)) : null,
    origen: c.origen === 'automatico' ? 'automatico' : 'manual',
    activa: Number(c.activa) === 1,
    predeterminada: Number(c.predeterminada) === 1,
    es_principal: Number(c.es_principal) === 1,
    historial_desde: c.historial_desde ? String(c.historial_desde).slice(0, 10) : null,
    cuenta_vinculada_id: c.cuenta_vinculada_id === null || c.cuenta_vinculada_id === undefined ? null : Number(c.cuenta_vinculada_id),
    movimientos: Number(c.movimientos ?? 0),
    // El cupo y los saldos de la cartola más reciente (solo en una cuenta de crédito)
    ...(esCuentaDeCredito(c.tipo) ? { credito: datosDeCredito(c) } : {})
  };
}

const monto = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const fechaSola = (f) => (f ? String(f).slice(0, 10) : null);

/** Lo que trae la cartola de la cuenta de crédito: cupo total, utilizado y disponible, monto facturado y las fechas de facturación y vencimiento */
export function datosDeCredito(c) {
  return {
    cupo_total: monto(c.cupo_total),
    cupo_utilizado: monto(c.cupo_utilizado),
    cupo_disponible: monto(c.cupo_disponible),
    monto_facturado: monto(c.monto_facturado),
    monto_minimo: monto(c.monto_minimo),
    fecha_facturacion: fechaSola(c.fecha_facturacion),
    fecha_vencimiento: fechaSola(c.fecha_vencimiento)
  };
}

/**
 * Para una tarjeta sin cuenta vinculada: la cuenta que parece ser la suya, por los últimos 4 del número de cuenta que la tarjeta ya trae
 * (`ultimos4_cuenta`). Solo es una sugerencia: nunca se aplica sola. `cuentas` son las filas que no son tarjetas.
 */
export function sugerirVinculo(tarjeta, cuentas) {
  if (!esTarjeta(tarjeta.tipo) || tarjeta.cuenta_vinculada_id || !tarjeta.ultimos4_cuenta) return null;
  const banco = String(tarjeta.banco ?? '').trim().toLowerCase();
  const candidatas = cuentas.filter(c => Number(c.activa) === 1 && c.ultimos4_cuenta === tarjeta.ultimos4_cuenta
    && (!banco || !c.banco || String(c.banco).trim().toLowerCase() === banco));
  return candidatas.length === 1 ? candidatas[0] : null;
}

/**
 * La lista para la API: { cuentas: [todas, planas], agrupado: { manual: { cuentas: [{ ..., tarjetas: [] }], sin_cuenta: [tarjetas] }, automatico: {...} } }.
 * Una tarjeta está en la pestaña de su origen, bajo su cuenta si esa cuenta es del mismo origen y, si no, en `sin_cuenta` (con `cuenta_vinculada`
 * diciendo de cuál es). Cada tarjeta suelta con pista de cuenta trae `vinculo_sugerido`.
 */
export function agruparCuentas(filas) {
  const porId = new Map(filas.map(f => [Number(f.id), f]));
  const planas = filas.map(f => {
    const base = serializarCuenta(f);
    if (base.clase !== 'tarjeta') return base;
    const cuenta = base.cuenta_vinculada_id ? porId.get(base.cuenta_vinculada_id) : null;
    const sugerida = sugerirVinculo(f, filas.filter(x => !esTarjeta(x.tipo)));
    return {
      ...base,
      cuenta_vinculada: cuenta ? {
        id: Number(cuenta.id), nombre: enmascararTexto(cuenta.nombre_mostrar || cuenta.nombre), origen: cuenta.origen === 'automatico' ? 'automatico' : 'manual',
        tipo: cuenta.tipo, ...(esCuentaDeCredito(cuenta.tipo) ? { credito: datosDeCredito(cuenta) } : {})
      } : null,
      vinculo_sugerido: sugerida ? { cuenta_id: Number(sugerida.id), nombre: enmascararTexto(sugerida.nombre_mostrar || sugerida.nombre) } : null
    };
  });

  const agrupado = Object.fromEntries(ORIGENES.map(o => [o, { cuentas: [], sin_cuenta: [] }]));
  const cuentasPorId = new Map();
  for (const c of planas.filter(p => p.clase === 'cuenta')) {
    const nodo = { ...c, tarjetas: [] };
    cuentasPorId.set(c.id, nodo);
    agrupado[c.origen].cuentas.push(nodo);
  }
  for (const t of planas.filter(p => p.clase === 'tarjeta')) {
    const cuenta = t.cuenta_vinculada_id ? cuentasPorId.get(t.cuenta_vinculada_id) : null;
    if (cuenta && cuenta.origen === t.origen) cuenta.tarjetas.push(t);
    else if (cuenta && cuenta.tipo === 'cuenta_credito') {
      // Una tarjeta vinculada a una cuenta de crédito de otro origen (una tarjeta manual con su cuenta de crédito automática) va agrupada bajo esa cuenta en SU pestaña,
      // en la sección Cuentas: el encabezado es la cuenta de crédito y debajo la tarjeta. En la pestaña de la cuenta sigue mostrándose la cuenta, nombrando su tarjeta.
      const grupo = agrupado[t.origen].cuentas;
      let nodo = grupo.find(n => n.id === cuenta.id && n.grupo_de_tarjeta === true);
      if (!nodo) {
        const { tarjetas_de_otro_origen: _omitida, ...base } = cuenta;
        nodo = { ...base, tarjetas: [], grupo_de_tarjeta: true };
        grupo.push(nodo);
      }
      nodo.tarjetas.push(t);
      (cuenta.tarjetas_de_otro_origen ??= []).push({ id: t.id, nombre: t.nombre, ultimos4: t.ultimos4, origen: t.origen });
    } else {
      agrupado[t.origen].sin_cuenta.push(t);
      if (cuenta) (cuenta.tarjetas_de_otro_origen ??= []).push({ id: t.id, nombre: t.nombre, ultimos4: t.ultimos4, origen: t.origen });
    }
  }
  // Las cuentas de crédito van después de las cuentas bancarias
  for (const o of ORIGENES) agrupado[o].cuentas.sort((a, b) => Number(a.tipo === 'cuenta_credito') - Number(b.tipo === 'cuenta_credito'));
  return { cuentas: planas, agrupado };
}

// ---------------------------------------------------------------------------
// Base de datos
// ---------------------------------------------------------------------------

const COLUMNAS = `c.id, c.nombre, c.nombre_mostrar, c.tipo, c.banco, c.titular, c.ultimos4, c.ultimos4_cuenta, c.activa, c.predeterminada, c.origen,
  c.cuenta_vinculada_id, c.es_principal, c.historial_desde, c.cupo_total, c.cupo_utilizado, c.cupo_disponible, c.monto_facturado, c.monto_minimo, c.fecha_facturacion, c.fecha_vencimiento`;
const MOVIMIENTOS = '(SELECT COUNT(*) FROM movimientos m WHERE m.cuenta_id = c.id OR m.cuenta_destino_id = c.id) AS movimientos';

/** Las filas para la vista: activas (o todas) con su cantidad de movimientos */
export async function listarFilas({ incluirInactivas = false } = {}) {
  const query = await consulta();
  const [filas] = await query(
    `SELECT ${COLUMNAS}, ${MOVIMIENTOS} FROM cuentas c ${incluirInactivas ? '' : 'WHERE c.activa = 1'} ORDER BY c.nombre`
  );
  return filas;
}

export async function obtenerFila(id) {
  const query = await consulta();
  const [filas] = await query(`SELECT ${COLUMNAS}, ${MOVIMIENTOS} FROM cuentas c WHERE c.id = ?`, [id]);
  return filas[0] ?? null;
}

const mismoBanco = (a, b) => {
  const x = String(a ?? '').trim().toLowerCase();
  const y = String(b ?? '').trim().toLowerCase();
  return !x || !y || x === y;
};

/**
 * Una cuenta o tarjeta que ya existe con el mismo tipo, banco y últimos 4 (manual o automática), para reutilizarla. Un banco que falta en un lado no
 * impide el cruce; si hay dos candidatas gana la activa y después la más antigua. Sin últimos 4 no hay cruce posible (devuelve null).
 */
export async function buscarExistente({ tipo, banco = null, ultimos4 = null }) {
  if (!tipo || !ultimos4) return null;
  const query = await consulta();
  const [filas] = await query(
    `SELECT ${COLUMNAS} FROM cuentas c WHERE c.tipo = ? AND c.${columnaDigitos(tipo)} = ? ORDER BY c.activa DESC, c.id ASC`,
    [tipo, ultimos4]
  );
  return filas.find(f => mismoBanco(f.banco, banco)) ?? null;
}

/** Pide un nombre que no choque con otra cuenta del mismo tipo y banco */
async function nombreLibre(nombre, tipo, banco) {
  const query = await consulta();
  const [filas] = await query('SELECT id FROM cuentas WHERE tipo = ? AND LOWER(nombre) = ? AND COALESCE(LOWER(banco), \'\') = ?', [tipo, nombre.toLowerCase(), String(banco ?? '').toLowerCase()]);
  return filas.length === 0;
}

/** Alta manual desde la API o la app. Si ya existe una con el mismo banco, tipo y últimos 4, es un conflicto (409) que dice cuál es. */
export async function crearManual(cuerpo, familia) {
  const v = validarAlta(cuerpo, familia);
  const existente = await buscarExistente(v);
  if (existente) {
    throw fallo('cuentas', `Ya existe ${esTarjeta(existente.tipo) ? 'una tarjeta' : 'una cuenta'} con ese banco, tipo y últimos 4 (${enmascararTexto(existente.nombre_mostrar || existente.nombre)}, ${existente.origen})`, 409, { existente_id: Number(existente.id) });
  }
  if (!v.ultimos4 && !(await nombreLibre(v.nombre, v.tipo, v.banco))) throw fallo('cuentas', 'Ya existe una con ese nombre, tipo y banco', 409);
  if (v.cuenta_id !== null) await verificarCuentaDeVinculo(v.cuenta_id, familia === 'tarjeta');

  const query = await consulta();
  const [r] = await query(
    `INSERT INTO cuentas (nombre, nombre_mostrar, tipo, banco, titular, ${columnaDigitos(v.tipo)}, origen, cuenta_vinculada_id) VALUES (?, ?, ?, ?, ?, ?, 'manual', ?)`,
    [v.nombre, v.nombre_mostrar, v.tipo, v.banco, v.titular, v.ultimos4, familia === 'tarjeta' ? v.cuenta_id : null]
  );
  return Number(r.insertId);
}

/**
 * Para las cartolas: reutiliza la cuenta o tarjeta existente (manual o automática) con el mismo banco, tipo y últimos 4 y solo si no existe crea una
 * nueva con origen 'automatico'. Devuelve { id, creada, reactivada?, cuenta } (`cuenta` es la fila existente cuando se reutilizó).
 */
export async function reutilizarOCrearAutomatica({ nombre, tipo, banco = null, ultimos4 = null, titular = null, cupo = null, diaPago = null }) {
  const existente = await buscarExistente({ tipo, banco, ultimos4 });
  const query = await consulta();
  if (existente) {
    // Una desactivada que vuelve a llegar en una cartola se reactiva: crear otra la dejaría duplicada
    const reactivada = Number(existente.activa) !== 1;
    if (reactivada) await query('UPDATE cuentas SET activa = 1, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?', [existente.id]);
    return { id: Number(existente.id), creada: false, reactivada, cuenta: existente };
  }
  const [r] = await query(
    `INSERT INTO cuentas (nombre, tipo, banco, ${columnaDigitos(tipo)}, titular, cupo_total, dia_vencimiento, origen) VALUES (?, ?, ?, ?, ?, ?, ?, 'automatico')`,
    [nombre, tipo, banco, ultimos4, titular, tipo === 'tarjeta_credito' ? cupo : null, tipo === 'tarjeta_credito' ? diaPago : null]
  );
  return { id: Number(r.insertId), creada: true, cuenta: null };
}

/** Aplica un PATCH validado. Devuelve la fila nueva. */
export async function editar(id, cuerpo, familia) {
  const actual = await obtenerFila(id);
  if (!actual || esTarjeta(actual.tipo) !== (familia === 'tarjeta')) throw fallo('cuentas', `No encontré ${familia === 'tarjeta' ? 'esa tarjeta' : 'esa cuenta'}`, 404);
  const pidePrincipal = cuerpo && Object.prototype.hasOwnProperty.call(cuerpo, 'es_principal');
  const resto = { ...(cuerpo ?? {}) };
  delete resto.es_principal;
  const hayResto = Object.keys(resto).length > 0;
  if (!hayResto && !pidePrincipal) throw fallo('cuentas', 'No mandaste ningún cambio válido (nombre, nombre_mostrar, banco, tipo, titular, ultimos4, activa o es_principal)');
  if (hayResto) {
  const cambios = validarCambios(resto, actual);

  // Los datos que identifican a la fila no pueden chocar con otra
  const tipo = cambios.tipo ?? actual.tipo;
  const banco = cambios.banco !== undefined ? cambios.banco : actual.banco;
  const digitos = cambios[columnaDigitos(tipo)] !== undefined ? cambios[columnaDigitos(tipo)] : digitosDe({ ...actual, tipo });
  if (cambios.tipo !== undefined || cambios.banco !== undefined || cambios[columnaDigitos(tipo)] !== undefined) {
    const otra = await buscarExistente({ tipo, banco, ultimos4: digitos });
    if (otra && Number(otra.id) !== Number(id)) throw fallo('cuentas', 'Ya existe otra con ese banco, tipo y últimos 4', 409, { existente_id: Number(otra.id) });
  }

  const columnas = Object.keys(cambios);
  const query = await consulta();
  await query(
    `UPDATE cuentas SET ${columnas.map(c => `${c} = ?`).join(', ')}, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?`,
    [...columnas.map(c => cambios[c]), id]
  );
  // Una cuenta desactivada deja de ser la predeterminada y suelta a sus tarjetas
  if (cambios.activa === 0) {
    await query('UPDATE cuentas SET predeterminada = 0, es_principal = 0 WHERE id = ?', [id]);
    await query('UPDATE cuentas SET cuenta_vinculada_id = NULL WHERE cuenta_vinculada_id = ?', [id]);
  }
  }
  if (pidePrincipal) await marcarPrincipal(id, cuerpo.es_principal === true);
  return obtenerFila(id);
}

/** Tablas y columnas que apuntan a una cuenta: si alguna tiene filas, borrarla de verdad se llevaría esos datos (movimientos se borran en cascada) */
const REFERENCIAS = [
  ['movimientos', 'cuenta_id'], ['movimientos', 'cuenta_destino_id'], ['archivos_importados', 'cuenta_id'], ['cargos_cartola', 'cuenta_id'],
  ['gastos_fijos', 'cuenta_id'], ['datos_transferencia', 'cuenta_id']
];

/** Cuántas filas de otras tablas apuntan a la cuenta */
export async function contarReferencias(id) {
  const query = await consulta();
  let total = 0;
  for (const [tabla, columna] of REFERENCIAS) {
    try {
      const [filas] = await query(`SELECT COUNT(*) AS n FROM ${tabla} WHERE ${columna} = ?`, [id]);
      total += Number(filas[0]?.n ?? 0);
    } catch {
      // la tabla no existe en esta instalación
    }
  }
  return total;
}

/**
 * Borra una cuenta o tarjeta: lógico (activa = 0) si tiene movimientos o datos que dependen de ella, real si no tiene nada.
 * Devuelve { accion: 'desactivada' | 'eliminada' }.
 */
export async function borrar(id, familia) {
  const fila = await obtenerFila(id);
  if (!fila || esTarjeta(fila.tipo) !== (familia === 'tarjeta')) throw fallo('cuentas', `No encontré ${familia === 'tarjeta' ? 'esa tarjeta' : 'esa cuenta'}`, 404);
  if (fila.tipo === 'efectivo') throw fallo('cuentas', 'La cuenta de efectivo no se borra', 409);
  const query = await consulta();
  const referencias = await contarReferencias(id);
  if (referencias > 0 || Number(fila.movimientos) > 0) {
    await query('UPDATE cuentas SET activa = 0, predeterminada = 0, es_principal = 0, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?', [id]);
    await query('UPDATE cuentas SET cuenta_vinculada_id = NULL WHERE cuenta_vinculada_id = ?', [id]);
    return { accion: 'desactivada' };
  }
  await query('UPDATE cuentas SET cuenta_vinculada_id = NULL WHERE cuenta_vinculada_id = ?', [id]);
  await query('DELETE FROM cuentas WHERE id = ?', [id]);
  return { accion: 'eliminada' };
}

async function verificarCuentaDeVinculo(cuentaId, requerida = true) {
  if (!Number.isInteger(cuentaId) || cuentaId <= 0) throw fallo('vincular', 'cuenta_id debe ser el id de una cuenta');
  const cuenta = await obtenerFila(cuentaId);
  if (!cuenta) throw fallo('vincular', 'No encontré esa cuenta', 404);
  if (esTarjeta(cuenta.tipo)) throw fallo('vincular', 'Una tarjeta solo se vincula a una cuenta, no a otra tarjeta', 400);
  if (Number(cuenta.activa) !== 1) throw fallo('vincular', 'Esa cuenta está desactivada', 409);
  return cuenta;
}

/** Vincula una tarjeta a una cuenta (de cualquier origen). Devuelve la tarjeta. */
export async function vincular(tarjetaId, cuentaId) {
  const tarjeta = await obtenerFila(tarjetaId);
  if (!tarjeta || !esTarjeta(tarjeta.tipo)) throw fallo('vincular', 'No encontré esa tarjeta', 404);
  await verificarCuentaDeVinculo(Number(cuentaId));
  const query = await consulta();
  await query('UPDATE cuentas SET cuenta_vinculada_id = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?', [Number(cuentaId), tarjetaId]);
  return obtenerFila(tarjetaId);
}

/** Desvincula una tarjeta: queda sola, sin cuenta */
export async function desvincular(tarjetaId) {
  const tarjeta = await obtenerFila(tarjetaId);
  if (!tarjeta || !esTarjeta(tarjeta.tipo)) throw fallo('vincular', 'No encontré esa tarjeta', 404);
  const query = await consulta();
  await query('UPDATE cuentas SET cuenta_vinculada_id = NULL, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?', [tarjetaId]);
  return obtenerFila(tarjetaId);
}
