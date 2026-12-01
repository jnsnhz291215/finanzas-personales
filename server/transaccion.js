/**
 * Una transacción en la que las sentencias pueden depender unas de otras (por ejemplo, usar el id recién insertado), en SQLite y en MariaDB. Si algo
 * falla no queda nada a medias.
 *
 *   await enTransaccion(async (q) => {
 *     const a = await q('INSERT INTO ...', [...]);      // { insertId, cambios, filas }
 *     await q('INSERT INTO ... (x) VALUES (?)', [a.insertId]);
 *   });
 *
 * `q` devuelve { filas } para un SELECT y { insertId, cambios } para el resto. Dentro de `fn` solo se debe esperar a `q`: en SQLite todo ocurre en la
 * misma conexión y, sin otras esperas de por medio, ninguna otra operación del proceso se mete en la transacción.
 */

async function bd() {
  return import('./db.js');
}

export async function enTransaccion(fn) {
  const { motorDB, getConnection } = await bd();

  if (motorDB === 'sqlite') {
    const db = await getConnection();
    const q = async (sql, params = []) => {
      const sentencia = db.prepare(sql);
      // `reader` es true cuando la sentencia devuelve filas (un PRAGMA que asigna un valor, por ejemplo, no devuelve nada)
      if (sentencia.reader) return { filas: sentencia.all(...params) };
      const r = sentencia.run(...params);
      return { insertId: Number(r.lastInsertRowid), cambios: r.changes };
    };
    db.exec('BEGIN');
    try {
      const resultado = await fn(q);
      db.exec('COMMIT');
      return resultado;
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // la transacción ya estaba cerrada
      }
      throw error;
    }
  }

  const pool = await getConnection();
  const conexion = await pool.getConnection();
  const q = async (sql, params = []) => {
    const [r] = await conexion.query(sql, params);
    return Array.isArray(r) ? { filas: r } : { insertId: Number(r.insertId), cambios: Number(r.affectedRows) };
  };
  try {
    await conexion.beginTransaction();
    const resultado = await fn(q);
    await conexion.commit();
    return resultado;
  } catch (error) {
    await conexion.rollback().catch(() => {});
    throw error;
  } finally {
    conexion.release();
  }
}
