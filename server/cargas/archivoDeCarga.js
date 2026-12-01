/**
 * El archivo de una carga como cartola importada. Los movimientos que se aceptan desde Carga no pasaban por `archivos_importados`, así que una cuota no sabía
 * en qué cartola se facturó (ni cuándo vencía, ni si ya se pagó). Aquí se registra el archivo (una sola vez, por su hash) y se devuelve su ruta, que es lo que
 * los movimientos guardan en `importado_de`.
 */

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const fechaOnull = (f) => (FECHA.test(String(f ?? '')) ? String(f) : null);

async function consulta() {
  return (await import('../db.js')).query;
}

/** Registra (si hace falta) el archivo de la carga con ese nombre y devuelve su fila de archivos_importados, o null si la carga no guardó su hash */
export async function registrarArchivoDeCarga(cargaId, nombreArchivo, cuentaId = null) {
  if (!cargaId || !nombreArchivo) return null;
  const query = await consulta();
  const [cargas] = await query('SELECT archivos FROM cargas WHERE id = ?', [cargaId]);
  if (!cargas[0]) return null;
  let archivos = cargas[0].archivos;
  if (typeof archivos === 'string') {
    try { archivos = JSON.parse(archivos); } catch { archivos = []; }
  }
  const res = (archivos ?? []).find(a => a.nombre === nombreArchivo && a.hash);
  if (!res) return null;

  const [existentes] = await query('SELECT * FROM archivos_importados WHERE hash_archivo = ? ORDER BY id LIMIT 1', [res.hash]);
  if (existentes[0]) {
    // Un archivo ya registrado: se completan los datos que le falten
    if (!existentes[0].vencimiento && fechaOnull(res.vencimiento)) await query('UPDATE archivos_importados SET vencimiento = ? WHERE id = ?', [res.vencimiento, existentes[0].id]);
    if (!existentes[0].facturacion && fechaOnull(res.facturacion)) await query('UPDATE archivos_importados SET facturacion = ? WHERE id = ?', [res.facturacion, existentes[0].id]);
    return existentes[0];
  }
  const ruta = res.ruta ?? `carga-${cargaId}/${nombreArchivo}`;
  const d = res.datosCuenta ?? {};
  const [r] = await query(
    `INSERT INTO archivos_importados (nombre_archivo, hash_archivo, cuenta_id, cantidad_movimientos, ruta_archivo, vencimiento, facturacion,
                                      cupo_total, cupo_utilizado, cupo_disponible, total_facturado, titular, minimo_pagar, datos_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [nombreArchivo, res.hash, cuentaId, Number(res.cantidad ?? 0), ruta, fechaOnull(res.vencimiento), fechaOnull(res.facturacion),
      d.cupoTotal ?? null, d.cupoUtilizado ?? null, d.cupoDisponible ?? null, d.montoFacturado ?? null, d.titular ? String(d.titular).slice(0, 150) : null,
      d.montoMinimo ?? null, res.datosCuenta ? 2 : null]
  );
  // Con esa cartola ya registrada, la cuenta de crédito de su tarjeta se crea, se vincula y se actualiza
  if (cuentaId) {
    try {
      await (await import('../cuentaDeCredito.js')).sincronizarCuentaDeCredito(cuentaId);
    } catch (error) {
      console.error('Error al sincronizar la cuenta de crédito:', error.code ?? error.name);
    }
  }
  return { id: Number(r.insertId), ruta_archivo: ruta, hash_archivo: res.hash, vencimiento: fechaOnull(res.vencimiento), facturacion: fechaOnull(res.facturacion), cuenta_id: cuentaId };
}

/** Marca un movimiento como venido de ese archivo (`importado_de`), sin pisar uno que ya lo tenga */
export async function marcarOrigen(movimientoId, ruta) {
  if (!movimientoId || !ruta) return;
  const query = await consulta();
  await query('UPDATE movimientos SET importado_de = ? WHERE id = ? AND importado_de IS NULL', [ruta, movimientoId]);
}
