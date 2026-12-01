/**
 * Alta de movimientos: la usan el bot de Telegram (al pulsar Guardar) y la API /api/v1, para que los dos guarden exactamente igual.
 */

async function consulta() {
  return (await import('./db.js')).query;
}

/**
 * Guarda un movimiento y devuelve su id. `tx`: { cuenta_id, cuenta_destino_id?, fecha, descripcion, monto, tipo, tipo_movimiento?, categoria_id?,
 * es_prestamo?, persona?, archivo_respaldo? }. Un préstamo solo lleva persona si es_prestamo y hay persona.
 */
export async function insertarMovimiento(tx) {
  const query = await consulta();
  const [resultado] = await query(
    `INSERT INTO movimientos (cuenta_id, cuenta_destino_id, fecha, descripcion, monto, tipo, tipo_movimiento, categoria_id,
                              es_prestamo, persona_prestamo, archivo_respaldo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    // categoria_id y cuenta_destino_id pueden ser null; undefined no es válido para el driver
    [
      tx.cuenta_id,
      tx.cuenta_destino_id ?? null,
      tx.fecha,
      tx.descripcion,
      tx.monto,
      tx.tipo,
      tx.tipo_movimiento ?? 'compra',
      tx.categoria_id ?? null,
      tx.es_prestamo && tx.persona ? 1 : 0,
      tx.es_prestamo && tx.persona ? tx.persona : null,
      tx.archivo_respaldo ?? null
    ]
  );
  return resultado.insertId;
}
