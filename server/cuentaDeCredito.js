/**
 * La cuenta de crédito de una tarjeta, detectada desde su cartola.
 *
 * Una tarjeta de crédito (tipo `tarjeta_credito`) puede estar vinculada a una cuenta (`cuenta_vinculada_id`). Cuando se procesa la cartola de una tarjeta que no
 * tiene cuenta, se crea una cuenta automática de tipo `cuenta_credito` («Tarjeta de crédito Banco de Chile ····8263») con lo que trae el estado de cuenta (banco, titular,
 * cupo total, cupo utilizado, cupo disponible, fecha de facturación, vencimiento y monto facturado) y se vincula a la tarjeta. La tarjeta sigue siendo lo que era:
 * una tarjeta manual sigue siendo manual, solo se le agrega la cuenta. Nunca se crea una cuenta o tarjeta duplicada.
 *
 * Cada cartola nueva actualiza el cupo y los saldos, usando siempre la más reciente por fecha de facturación (una cartola vieja que llega tarde no pisa a la nueva).
 * La cuenta de crédito no tiene movimientos propios (las compras viven en la tarjeta), no puede ser la cuenta principal y no cuenta para su saldo.
 *
 * Lo que se lee de las cartolas se guarda en `archivos_importados` (cupo_total, cupo_utilizado, cupo_disponible, titular, total_facturado, facturacion, vencimiento).
 */

async function consulta() {
  return (await import('./db.js')).query;
}

const FECHA = /^\d{4}-\d{2}-\d{2}/;
const dia = (f) => (FECHA.test(String(f ?? '')) ? String(f).slice(0, 10) : null);
const numero = (n) => (n === null || n === undefined || n === '' || !Number.isFinite(Number(n)) ? null : Number(n));

/** «Tarjeta de crédito Banco de Chile ····8263» */
export function nombreDeCuentaDeCredito({ banco, ultimos4 }) {
  return `Tarjeta de crédito${banco ? ` ${String(banco).trim()}` : ''}${/^\d{4}$/.test(String(ultimos4 ?? '')) ? ` ····${ultimos4}` : ''}`.slice(0, 150);
}

/**
 * De las cartolas de una tarjeta, los datos de la más reciente por fecha de facturación (si no la traen, por vencimiento y por id). Cada dato sale de la cartola más
 * reciente que lo trae: una cartola que no leyó el cupo no borra el de la anterior. Pura.
 * `archivos`: filas de archivos_importados { id, facturacion, vencimiento, cupo_total, cupo_utilizado, cupo_disponible, total_facturado, titular }.
 */
export function datosMasRecientes(archivos) {
  const ordenadas = [...archivos].sort((a, b) =>
    String(dia(b.facturacion) ?? '').localeCompare(String(dia(a.facturacion) ?? ''))
    || String(dia(b.vencimiento) ?? '').localeCompare(String(dia(a.vencimiento) ?? ''))
    || Number(b.id) - Number(a.id));
  const primero = (campo, convertir = (x) => x) => {
    for (const a of ordenadas) {
      const v = convertir(a[campo]);
      if (v !== null && v !== undefined) return v;
    }
    return null;
  };
  const ultima = ordenadas[0] ?? null;
  return {
    cupo_total: primero('cupo_total', numero),
    cupo_utilizado: ultima && numero(ultima.cupo_utilizado) !== null ? numero(ultima.cupo_utilizado) : primero('cupo_utilizado', numero),
    cupo_disponible: ultima && numero(ultima.cupo_disponible) !== null ? numero(ultima.cupo_disponible) : primero('cupo_disponible', numero),
    // El facturado y el mínimo son los de la cartola más reciente (no se completan con los de una anterior: no serían de este período)
    monto_facturado: ultima ? numero(ultima.total_facturado) : null,
    monto_minimo: ultima ? numero(ultima.minimo_pagar) : null,
    fecha_facturacion: primero('facturacion', dia),
    fecha_vencimiento: primero('vencimiento', dia),
    titular: primero('titular', (t) => (t ? String(t).trim() || null : null))
  };
}

/** ¿Este archivo es más reciente (por facturación) que lo que ya tiene la cuenta? Sin fecha en la cuenta, siempre. */
export const esMasReciente = (facturacionArchivo, facturacionCuenta) => {
  const a = dia(facturacionArchivo);
  const c = dia(facturacionCuenta);
  return !c || (Boolean(a) && a >= c);
};

/**
 * Crea (si hace falta), vincula y actualiza la cuenta de crédito de una tarjeta de crédito, con lo que traen sus cartolas.
 * Devuelve { ok, cuentaId, creada, vinculada, actualizada } o { ok: false, motivo }:
 *   'no_es_tarjeta_credito' · 'sin_cartolas' · 'tiene_otra_cuenta' (la tarjeta ya está vinculada a una cuenta que no es de crédito: no se toca ese vínculo).
 * `aplicar: false` solo dice qué haría (sin escribir).
 */
export async function sincronizarCuentaDeCredito(tarjetaId, { aplicar = true } = {}) {
  const query = await consulta();
  const [tarjetas] = await query('SELECT id, nombre, tipo, banco, ultimos4, titular, cupo_total, cuenta_vinculada_id FROM cuentas WHERE id = ?', [tarjetaId]);
  const tarjeta = tarjetas[0];
  if (!tarjeta || tarjeta.tipo !== 'tarjeta_credito') return { ok: false, motivo: 'no_es_tarjeta_credito' };

  const [archivos] = await query(
    `SELECT id, facturacion, vencimiento, cupo_total, cupo_utilizado, cupo_disponible, total_facturado, minimo_pagar, titular FROM archivos_importados WHERE cuenta_id = ?`,
    [tarjetaId]
  );
  if (archivos.length === 0) return { ok: false, motivo: 'sin_cartolas' };
  const datos = datosMasRecientes(archivos);

  let cuentaId = tarjeta.cuenta_vinculada_id == null ? null : Number(tarjeta.cuenta_vinculada_id);
  let cuenta = null;
  if (cuentaId) {
    const [filas] = await query('SELECT id, tipo, banco, titular, cupo_total, fecha_facturacion FROM cuentas WHERE id = ?', [cuentaId]);
    cuenta = filas[0] ?? null;
    if (!cuenta) cuentaId = null;
    else if (cuenta.tipo !== 'cuenta_credito') return { ok: false, motivo: 'tiene_otra_cuenta', cuentaId };
  }

  const banco = tarjeta.banco ?? null;
  const ultimos4 = /^\d{4}$/.test(String(tarjeta.ultimos4 ?? '')) ? String(tarjeta.ultimos4) : null;
  let creada = false;
  let vinculada = false;
  if (!cuentaId) {
    // Una cuenta de crédito que ya existe con ese banco y últimos 4 (por ejemplo sin vincular): se reutiliza, no se duplica
    let existente = null;
    if (ultimos4) {
      const [filas] = await query(
        `SELECT id, tipo, banco, titular, cupo_total, fecha_facturacion FROM cuentas WHERE tipo = 'cuenta_credito' AND ultimos4_cuenta = ? ORDER BY activa DESC, id ASC`,
        [ultimos4]
      );
      existente = filas.find(f => !banco || !f.banco || String(f.banco).trim().toLowerCase() === String(banco).trim().toLowerCase()) ?? null;
    }
    if (!aplicar) return { ok: true, cuentaId: existente ? Number(existente.id) : null, creada: !existente, vinculada: true, actualizada: true };
    if (existente) {
      cuentaId = Number(existente.id);
      cuenta = existente;
    } else {
      const [r] = await query(
        `INSERT INTO cuentas (nombre, tipo, banco, ultimos4_cuenta, titular, origen, activa) VALUES (?, 'cuenta_credito', ?, ?, ?, 'automatico', 1)`,
        [nombreDeCuentaDeCredito({ banco, ultimos4 }), banco, ultimos4, datos.titular ?? tarjeta.titular ?? null]
      );
      cuentaId = Number(r.insertId);
      creada = true;
    }
    await query('UPDATE cuentas SET cuenta_vinculada_id = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?', [cuentaId, tarjetaId]);
    vinculada = true;
  } else if (!aplicar) {
    return { ok: true, cuentaId, creada: false, vinculada: false, actualizada: true };
  }

  // El cupo y los saldos: solo con una cartola igual o más reciente que la que ya tiene la cuenta
  let actualizada = false;
  if (creada || esMasReciente(datos.fecha_facturacion, cuenta?.fecha_facturacion)) {
    await query(
      `UPDATE cuentas SET cupo_total = COALESCE(?, cupo_total), cupo_utilizado = ?, cupo_disponible = ?, monto_facturado = ?, monto_minimo = ?, fecha_facturacion = ?, fecha_vencimiento = ?,
              titular = COALESCE(titular, ?), actualizado_en = CURRENT_TIMESTAMP WHERE id = ?`,
      [datos.cupo_total, datos.cupo_utilizado, datos.cupo_disponible, datos.monto_facturado, datos.monto_minimo, datos.fecha_facturacion, datos.fecha_vencimiento, datos.titular, cuentaId]
    );
    actualizada = true;
  }
  // La tarjeta sin cupo toma el de su cartola (su resumen de «cupo usado» lo usa); el resto de la tarjeta no cambia
  if (datos.cupo_total && !numero(tarjeta.cupo_total)) await query('UPDATE cuentas SET cupo_total = ? WHERE id = ?', [datos.cupo_total, tarjetaId]);
  return { ok: true, cuentaId, creada, vinculada, actualizada };
}

/** Lo mismo para todas las tarjetas de crédito que tengan cartolas (la corrección de datos ya cargados). Devuelve { tarjetas, creadas, vinculadas, actualizadas, ids, tarjetasVinculadas } */
export async function sincronizarTodasLasCuentasDeCredito({ aplicar = true } = {}) {
  const query = await consulta();
  const [tarjetas] = await query(
    `SELECT id FROM cuentas WHERE tipo = 'tarjeta_credito' AND id IN (SELECT DISTINCT cuenta_id FROM archivos_importados WHERE cuenta_id IS NOT NULL) ORDER BY id`
  );
  const salida = { tarjetas: 0, creadas: 0, vinculadas: 0, actualizadas: 0, ids: [], tarjetasVinculadas: [] };
  for (const t of tarjetas) {
    const r = await sincronizarCuentaDeCredito(Number(t.id), { aplicar });
    if (!r.ok) continue;
    salida.tarjetas++;
    if (r.creada) {
      salida.creadas++;
      if (r.cuentaId) salida.ids.push(r.cuentaId);
    }
    if (r.vinculada) {
      salida.vinculadas++;
      salida.tarjetasVinculadas.push(Number(t.id));
    }
    if (r.actualizada) salida.actualizadas++;
  }
  return salida;
}
