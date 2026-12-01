/**
 * Compras en cuotas pagadas a una persona o tarjeta ajena (por ejemplo, un MacBook en 12
 * cuotas con la tarjeta de la tía). Acceso a datos usado por el bot y por la importación de
 * cartolas (buscarCuotasPorCartola).
 *
 * No reutiliza deudas.js: allí alguien te debe a ti y sus pagos reducen esa deuda; aquí tú le
 * debes a otra persona y cada cuota que pagas es un gasto tuyo. Cada pago es un movimiento
 * (transferencia_terceros) ligado a la compra con compra_cuota_id y numero_cuota.
 *
 * La BD se importa de forma diferida para poder cargar este módulo sin base de datos.
 */

import { fechaHoySantiago } from './telegram/fechas.js';
import { calzarConCartola, resumenCompra, normalizar } from './telegram/cuotas.js';

async function consulta() {
  return (await import('./db.js')).query;
}

const COLUMNAS = `id, alias, alias_cartola, nombre_mostrar, grupo_id, acreedor, monto_total, monto_cuota, total_cuotas,
  cuotas_pagadas, fecha_inicio, dia_pago, terminada, activa, cuenta_id, dato_clave, glosa_original`;

function normalizarFila(f) {
  return {
    ...f,
    monto_total: f.monto_total === null || f.monto_total === undefined ? null : Number(f.monto_total),
    monto_cuota: Number(f.monto_cuota),
    total_cuotas: Number(f.total_cuotas),
    cuotas_pagadas: Number(f.cuotas_pagadas),
    grupo_id: f.grupo_id === null || f.grupo_id === undefined ? null : Number(f.grupo_id),
    terminada: Number(f.terminada) === 1,
    activa: Number(f.activa) === 1
  };
}

/** Suma real de los pagos ligados a cada compra (movimientos con compra_cuota_id): Map compraId -> total */
export async function pagosRealesPorCompra() {
  const query = await consulta();
  const [filas] = await query(
    'SELECT compra_cuota_id, SUM(monto) AS total FROM movimientos WHERE compra_cuota_id IS NOT NULL GROUP BY compra_cuota_id'
  );
  return new Map(filas.map(f => [Number(f.compra_cuota_id), Number(f.total)]));
}

// El contador de las compras que salen de una cartola se recalcula una vez por proceso (con la misma función que usa cada carga), así un contador viejo no contradice lo pagado
let contadoresAsegurados = false;

/** Compras en curso (activas y no terminadas); con incluirTerminadas también las terminadas */
export async function listarCompras({ incluirTerminadas = false } = {}) {
  const query = await consulta();
  if (!contadoresAsegurados) {
    contadoresAsegurados = true;
    try {
      await (await import('./estadoCuotas.js')).recalcularContadores();
    } catch (error) {
      console.error('Error al recalcular los contadores de cuotas:', error.code ?? error.name);
    }
  }
  const [filas] = await query(
    `SELECT ${COLUMNAS} FROM compras_cuotas
     WHERE activa = 1 ${incluirTerminadas ? '' : 'AND terminada = 0'}
     ORDER BY alias`
  );
  return filas.map(normalizarFila);
}

export async function obtenerCompra(id) {
  const query = await consulta();
  const [filas] = await query(`SELECT ${COLUMNAS} FROM compras_cuotas WHERE id = ?`, [id]);
  return filas[0] ? normalizarFila(filas[0]) : null;
}

const fechaCorta = (f) => (f ? String(f).slice(0, 10) : null);

/**
 * Nombre con el que se guarda una compra nueva. Puede haber varias compras del mismo comercio (dos "Apple" con distinta cuota): si el
 * nombre ya lo usa otra compra del mismo acreedor, queda "Apple ($21.749)" (y "Apple ($21.749) 2" si eso también existe). El usuario
 * puede renombrarla después.
 */
export function aliasDisponible(alias, montoCuota, existentes) {
  const usados = new Set(existentes.map(c => normalizar(c.alias).trim()));
  if (!usados.has(normalizar(alias).trim())) return alias;
  const base = `${alias} ($${Math.round(Number(montoCuota)).toLocaleString('es-CL')})`.slice(0, 96);
  if (!usados.has(normalizar(base).trim())) return base;
  for (let n = 2; n < 100; n++) {
    const candidato = `${base} ${n}`;
    if (!usados.has(normalizar(candidato).trim())) return candidato;
  }
  return `${base} ${Date.now() % 1000}`;
}

/**
 * Crea una compra en cuotas. Devuelve { ok, id, alias, renombrada } o { ok: false, error }.
 * Valida los datos. La identidad de una compra es acreedor + comercio + valor de la cuota + total de cuotas + fecha de la compra, no el
 * nombre: se rechaza solo la que es idéntica en todo eso. Si el nombre ya lo usa otra compra del mismo acreedor, se le pone
 * automáticamente "Nombre ($cuota)".
 */
export async function crearCompra(datos) {
  const alias = String(datos.alias ?? '').trim();
  const acreedor = String(datos.acreedor ?? '').trim();
  const montoCuota = Number(datos.montoCuota);
  const totalCuotas = Number(datos.totalCuotas);
  const pagadas = Number(datos.cuotasPagadas ?? 0);

  if (!alias || alias.length > 100) return { ok: false, error: 'Falta el nombre de la compra' };
  if (!acreedor || acreedor.length > 100) return { ok: false, error: 'Falta a quién se le debe' };
  if (!Number.isFinite(montoCuota) || montoCuota <= 0) return { ok: false, error: 'El monto de la cuota debe ser mayor que 0' };
  if (!Number.isInteger(totalCuotas) || totalCuotas < 1 || totalCuotas > 120) {
    return { ok: false, error: 'El total de cuotas debe estar entre 1 y 120' };
  }
  if (!Number.isInteger(pagadas) || pagadas < 0 || pagadas > totalCuotas) {
    return { ok: false, error: `Las cuotas pagadas deben estar entre 0 y ${totalCuotas}` };
  }

  const existentes = await listarCompras({ incluirTerminadas: true });
  const delAcreedor = existentes.filter(c => normalizar(c.acreedor) === normalizar(acreedor));
  const comercio = normalizar(datos.aliasCartola || alias).trim();
  const repetida = delAcreedor.find(c =>
    normalizar(c.alias_cartola || c.alias).trim() === comercio &&
    Math.round(Number(c.monto_cuota)) === Math.round(montoCuota) &&
    Number(c.total_cuotas) === totalCuotas &&
    fechaCorta(c.fecha_inicio) === fechaCorta(datos.fechaInicio)
  );
  if (repetida) return { ok: false, error: `Ya existe esa misma compra: ${repetida.alias} (${totalCuotas} cuotas de $${Math.round(montoCuota).toLocaleString('es-CL')}) con ${repetida.acreedor}` };
  const aliasFinal = aliasDisponible(alias, montoCuota, delAcreedor);

  const diaPago = datos.diaPago === null || datos.diaPago === undefined ? null : Number(datos.diaPago);
  const aliasCartola = datos.aliasCartola ? normalizar(datos.aliasCartola).trim() : null;

  const query = await consulta();
  const [resultado] = await query(
    `INSERT INTO compras_cuotas
       (alias, alias_cartola, acreedor, monto_total, monto_cuota, total_cuotas, cuotas_pagadas, fecha_inicio, dia_pago, terminada)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      aliasFinal, aliasCartola, acreedor, datos.montoTotal ?? null, Math.round(montoCuota), totalCuotas, pagadas,
      datos.fechaInicio ?? null, Number.isInteger(diaPago) && diaPago >= 1 && diaPago <= 31 ? diaPago : null,
      pagadas >= totalCuotas ? 1 : 0
    ]
  );
  return { ok: true, id: resultado.insertId, alias: aliasFinal, renombrada: aliasFinal !== alias };
}

/** Desactiva una compra (activa = 0, no se borra la fila ni sus pagos). true si existía. */
export async function desactivarCompra(id) {
  const query = await consulta();
  const [resultado] = await query(
    'UPDATE compras_cuotas SET activa = 0, actualizado_en = CURRENT_TIMESTAMP WHERE id = ? AND activa = 1',
    [id]
  );
  return resultado.affectedRows > 0;
}

/**
 * Cambia el nombre con que se MUESTRA una compra (nombre_mostrar). El nombre real (alias y alias_cartola) no cambia nunca: es el que se usa
 * para emparejar con las cartolas. Con texto vacío vuelve a mostrar el nombre real.
 */
export async function renombrarCompra(id, nombre) {
  const limpio = String(nombre ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const query = await consulta();
  const [resultado] = await query(
    'UPDATE compras_cuotas SET nombre_mostrar = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?',
    [limpio || null, id]
  );
  return resultado.affectedRows > 0;
}

/**
 * El «dato clave a buscar» de una compra en cuotas (por ejemplo «Vivian»): al calzar pagos se buscan primero los movimientos cuya glosa o destinatario lo
 * contenga. Con texto vacío se quita y todo funciona como antes.
 */
export async function fijarDatoClave(id, texto) {
  const limpio = String(texto ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const query = await consulta();
  const [resultado] = await query('UPDATE compras_cuotas SET dato_clave = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?', [limpio || null, id]);
  return resultado.affectedRows > 0;
}

/** Grupos de compras (solo para mostrar y sumar): [{ id, nombre, acreedor }] */
export async function listarGrupos() {
  const query = await consulta();
  const [filas] = await query('SELECT id, nombre, acreedor FROM grupos_cuotas ORDER BY nombre');
  return filas.map(g => ({ ...g, id: Number(g.id) }));
}

/** Crea un grupo (o devuelve el que ya existe con ese nombre para ese acreedor) */
export async function crearGrupo(nombre, acreedor) {
  const limpio = String(nombre ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!limpio) return { ok: false, error: 'Falta el nombre del grupo' };
  const existente = (await listarGrupos()).find(g => normalizar(g.nombre) === normalizar(limpio) && normalizar(g.acreedor) === normalizar(acreedor));
  if (existente) return { ok: true, id: existente.id, existente: true };
  const query = await consulta();
  const [r] = await query('INSERT INTO grupos_cuotas (nombre, acreedor) VALUES (?, ?)', [limpio, acreedor]);
  return { ok: true, id: Number(r.insertId), existente: false };
}

/** Pone las compras en un grupo (grupoId null las saca). Agrupar no cambia el emparejamiento con cartolas ni los pagos. */
export async function asignarGrupo(compraIds, grupoId) {
  if (compraIds.length === 0) return 0;
  const query = await consulta();
  const [r] = await query(
    `UPDATE compras_cuotas SET grupo_id = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id IN (${compraIds.map(() => '?').join(', ')})`,
    [grupoId, ...compraIds]
  );
  return Number(r.affectedRows ?? 0);
}

/** Deshace un grupo: sus compras quedan sueltas y el grupo se borra */
export async function desagruparGrupo(grupoId) {
  const query = await consulta();
  await query('UPDATE compras_cuotas SET grupo_id = NULL WHERE grupo_id = ?', [grupoId]);
  await query('UPDATE deudas SET grupo_id = NULL WHERE grupo_id = ?', [grupoId]);
  const [r] = await query('DELETE FROM grupos_cuotas WHERE id = ?', [grupoId]);
  return Number(r.affectedRows ?? 0) > 0;
}

/** Borra los grupos que quedaron sin compras */
export async function limpiarGruposVacios() {
  const query = await consulta();
  await query(
    `DELETE FROM grupos_cuotas WHERE id NOT IN (SELECT grupo_id FROM compras_cuotas WHERE grupo_id IS NOT NULL)
       AND id NOT IN (SELECT grupo_id FROM deudas WHERE grupo_id IS NOT NULL)`
  );
}

export async function fijarAliasCartola(id, aliasCartola) {
  const query = await consulta();
  const limpio = aliasCartola ? normalizar(aliasCartola).trim() : null;
  const [resultado] = await query(
    'UPDATE compras_cuotas SET alias_cartola = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?',
    [limpio || null, id]
  );
  return resultado.affectedRows > 0;
}

/** Suma el pago de la cuota `numero` al contador; si completa todas, la compra queda terminada */
async function avanzarContador(compraId, numero) {
  const query = await consulta();
  const compra = await obtenerCompra(compraId);
  if (!compra) return null;

  // Una cuota ya pagada no suma; una adelantada deja las anteriores como pagadas
  const pagadas = Math.min(compra.total_cuotas, Math.max(compra.cuotas_pagadas, numero));
  await query(
    'UPDATE compras_cuotas SET cuotas_pagadas = ?, terminada = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?',
    [pagadas, pagadas >= compra.total_cuotas ? 1 : 0, compraId]
  );
  return obtenerCompra(compraId);
}

/**
 * Por titular (a quien se le paga), las cuotas del mes: lo que suman las cuotas de este mes de sus compras en
 * curso, lo pagado este mes (movimientos ligados a esas compras) y lo pendiente (por compra, sin que lo que
 * sobra en una tape lo que falta en otra). `hoy` es YYYY-MM-DD. Devuelve
 * [{ titular, compras, cuotasMes, pagado, pendiente }] ordenado por titular.
 */
export async function resumenMensualPorTitular(hoy) {
  const query = await consulta();
  const mes = String(hoy).slice(0, 7);
  const compras = await listarCompras({ incluirTerminadas: true });
  const [pagos] = await query(
    `SELECT compra_cuota_id, SUM(monto) AS total FROM movimientos
     WHERE compra_cuota_id IS NOT NULL AND fecha >= ? AND fecha <= ? GROUP BY compra_cuota_id`,
    [`${mes}-01`, `${mes}-31`]
  );
  const pagadoPorCompra = new Map(pagos.map(p => [Number(p.compra_cuota_id), Number(p.total)]));

  const porTitular = new Map();
  for (const c of compras) {
    const pagado = pagadoPorCompra.get(Number(c.id)) ?? 0;
    // Una compra terminada solo cuenta este mes si este mes se pagó (su última cuota)
    if (c.terminada && pagado === 0) continue;
    const clave = normalizar(c.acreedor).trim();
    const t = porTitular.get(clave) ?? { titular: c.acreedor, compras: 0, cuotasMes: 0, pagado: 0, pendiente: 0 };
    const cuota = Number(c.monto_cuota);
    t.compras += 1;
    t.cuotasMes += cuota;
    t.pagado += pagado;
    t.pendiente += Math.max(0, cuota - pagado);
    porTitular.set(clave, t);
  }
  return [...porTitular.values()].sort((a, b) => a.titular.localeCompare(b.titular));
}

/**
 * Deja el contador en exactamente `n` cuotas pagadas (sube o baja, a diferencia de avanzarContador); si
 * llega al total, la compra queda terminada. Se usa al sincronizar con el número que muestra una cartola.
 */
export async function fijarCuotasPagadas(compraId, n) {
  const query = await consulta();
  const compra = await obtenerCompra(compraId);
  if (!compra) return null;
  const pagadas = Math.min(compra.total_cuotas, Math.max(0, Math.round(Number(n))));
  await query(
    'UPDATE compras_cuotas SET cuotas_pagadas = ?, terminada = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?',
    [pagadas, pagadas >= compra.total_cuotas ? 1 : 0, compraId]
  );
  return obtenerCompra(compraId);
}

/**
 * Registra el pago de una cuota: crea el movimiento (cargo, transferencia_terceros, sin
 * categoría) ligado a la compra y actualiza el contador. Devuelve { movimientoId, compra }.
 */
export async function registrarPagoCuota({ compraId, numero, monto, cuentaId, fecha, descripcion, archivoRespaldo }) {
  const query = await consulta();
  const [insercion] = await query(
    `INSERT INTO movimientos
       (cuenta_id, fecha, descripcion, monto, tipo, tipo_movimiento, compra_cuota_id, numero_cuota, archivo_respaldo)
     VALUES (?, ?, ?, ?, 'cargo', 'transferencia_terceros', ?, ?, ?)`,
    [cuentaId, fecha ?? fechaHoySantiago(), descripcion, monto, compraId, numero, archivoRespaldo ?? null]
  );

  try {
    return { movimientoId: insercion.insertId, compra: await avanzarContador(compraId, numero) };
  } catch (error) {
    // Sin transacciones en este wrapper: se deshace el movimiento para no dejar el contador desfasado
    await query('DELETE FROM movimientos WHERE id = ?', [insercion.insertId]);
    throw error;
  }
}

/**
 * Liga un movimiento ya existente (por ejemplo, una transferencia a la tía) a una cuota de una
 * compra. Devuelve { ok, numero, compra } o { ok: false, error }.
 */
export async function vincularMovimientoACuota(movimientoId, compraId) {
  const query = await consulta();
  const [movimientos] = await query('SELECT id, compra_cuota_id FROM movimientos WHERE id = ?', [movimientoId]);
  if (movimientos.length === 0) return { ok: false, error: 'El movimiento ya no existe' };
  if (movimientos[0].compra_cuota_id) return { ok: false, error: 'Ese movimiento ya está ligado a una compra' };

  const compra = await obtenerCompra(compraId);
  if (!compra || compra.terminada) return { ok: false, error: 'La compra ya no está en curso' };

  const numero = compra.cuotas_pagadas + 1;
  await query(
    `UPDATE movimientos
     SET compra_cuota_id = ?, numero_cuota = ?,
         tipo_movimiento = CASE WHEN tipo = 'cargo' THEN 'transferencia_terceros' ELSE tipo_movimiento END
     WHERE id = ?`,
    [compraId, numero, movimientoId]
  );
  return { ok: true, numero, compra: await avanzarContador(compraId, numero) };
}

/**
 * Compras en curso que calzan con el texto de un movimiento de cartola ("transferencia a
 * Valeska"), cada una con su próxima cuota esperada. Función reutilizable por la importación
 * de cartolas: solo sugiere, nunca asigna; quien la use debe preguntar.
 */
export async function buscarCuotasPorCartola(descripcion) {
  const hoy = fechaHoySantiago();
  const compras = calzarConCartola(descripcion, await listarCompras());
  return compras.map(compra => ({ compra, resumen: resumenCompra(compra, hoy) }));
}

/** Cuotas que cuentan como gasto fijo del mes en el plan de ahorro (ver planAhorro.js) */
export async function comprasParaPlan(inicio, fin) {
  const query = await consulta();
  const [filas] = await query(
    `SELECT ${COLUMNAS} FROM compras_cuotas c
     WHERE c.activa = 1
       AND (c.terminada = 0 OR EXISTS (
             SELECT 1 FROM movimientos m
             WHERE m.compra_cuota_id = c.id AND m.fecha BETWEEN ? AND ?))`,
    [inicio, fin]
  );
  return filas.map(normalizarFila);
}
