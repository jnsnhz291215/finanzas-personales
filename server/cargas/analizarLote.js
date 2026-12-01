/**
 * analizarLote(archivos, textos, opciones): analiza archivos de cartola y textos y devuelve los movimientos detectados SIN guardarlos. Lo usa la carga de
 * la app; el bot de Telegram usa el mismo análisis de cada archivo (analisisArchivos.js) dentro de su flujo con preguntas.
 *
 *   archivos: [{ nombre, buffer, ext }]       textos: ["credito 8263", ...]   (el texto dice de qué cuenta son, igual que el caption en Telegram)
 *
 * Devuelve { archivos: [{ nombre, estado, paso?, causa?, banco?, cantidad? }], movimientos: [...], preguntaCuenta }. Si falla un archivo, los demás siguen; cada error trae
 * el paso, el archivo y una causa corta (describirError). Cada movimiento propuesto:
 *   { fecha, monto, tipo, descripcion, categoria_id, categoria_nombre, cuenta_id, cuenta_nombre, cuota_actual, cuota_total, compra_cuota_id, archivo,
 *     motivo_codigo, motivo, vence }
 * `motivo_codigo` (por qué conviene mirarlo): 'duplicado' | 'cartola_sin_vencer' | 'sin_cuenta' | 'categoria_incierta' | null.
 * Reglas locales primero; solo un PDF que no alcanza con reglas pasa por Gemini y ahí va solo el texto enmascarado.
 */

import { analizarArchivo } from '../analisisArchivos.js';
import { calcularHashBuffer, cartolaYaImportada, claveMovimiento } from '../cartolas.js';
import { listarCuentasConBanco, categoriaPorReglas } from '../gestion.js';
import { listarCompras } from '../cuotas.js';
import { detectarCuenta } from '../telegram/cartolasBot.js';
import { leerContextoCartola, contextoUtil } from '../telegram/contextoCartola.js';
import { extraerNumeroCuota } from '../telegram/terceros.js';
import { calzarConCartola } from '../telegram/cuotas.js';
import { describirError } from '../telegram/errores.js';
import { fechaHoySantiago } from '../telegram/fechas.js';
import { cartolaSinVencer, MOTIVO_SIN_VENCER } from '../cartolaAdelantada.js';
import { glosaNormalizada, mismoValorCuota, cuotaDe } from '../reglasCartola.js';
import { elegirCuentaPorTexto } from './cuentaPorTexto.js';

async function consulta() {
  return (await import('../db.js')).query;
}

/** Marca como duplicado cada movimiento que ya existe (misma fecha, tipo, monto y descripción); cuenta repeticiones como importarCartola */
export function marcarDuplicados(movimientos, existentes) {
  const disponibles = new Map();
  for (const e of existentes) {
    const k = claveMovimiento(e);
    disponibles.set(k, (disponibles.get(k) ?? 0) + 1);
  }
  return movimientos.map(m => {
    const k = claveMovimiento(m);
    const n = disponibles.get(k) ?? 0;
    if (n > 0) {
      disponibles.set(k, n - 1);
      return true;
    }
    return false;
  });
}

/** La tarjeta (de cualquier origen, activa o no) con alguno de esos últimos 4; la creada a mano gana, después la más antigua */
async function tarjetaPorDigitos(query, digitos) {
  const validos = [...new Set(digitos.filter(d => /^\d{4}$/.test(String(d))))];
  if (validos.length === 0) return null;
  const [filas] = await query(
    `SELECT id, nombre, banco, tipo, ultimos4, ultimos4_cuenta, titular, cuenta_vinculada_id, origen, activa FROM cuentas
     WHERE tipo LIKE 'tarjeta%' AND ultimos4 IN (${validos.map(() => '?').join(', ')})
     ORDER BY activa DESC, CASE WHEN origen = 'manual' THEN 0 ELSE 1 END, id`,
    validos
  );
  return filas[0] ? { ...filas[0], id: Number(filas[0].id) } : null;
}

/** Los últimos 4 que dicen los textos ("credito 8263") con el formato de los que trae un archivo */
export function ultimos4DeTextos(textos) {
  const salida = [];
  for (const t of textos ?? []) {
    const c = leerContextoCartola(t, { caption: true });
    if (!contextoUtil(c) || !c.digitos) continue;
    salida.push({ digitos: c.digitos, tipo: ['credito', 'debito'].includes(c.tipo) || !c.tipo ? 'tarjeta' : 'cuenta' });
  }
  return salida;
}

/**
 * `archivos`: [{ nombre, ext, buffer? | leerBuffer?: () => Promise<Buffer>, hash? }]. Lo normal es leer cada archivo del disco justo cuando le toca (leerBuffer): así 30
 * archivos no están todos en memoria a la vez.
 * `opciones`: { hoy, cancelado: () => boolean, alProgreso: (hecho, total) => void, alEmpezar: (indice) => void, alArchivo: (indice, resultado) => void, concurrencia (2 por defecto) }
 *
 * - Un archivo es duplicado SOLO si su contenido es idéntico (SHA-256) a otro de la carga o a uno ya importado: el nombre no cuenta («report-X.pdf», «report-X (1).pdf» y
 *   «(2)» son archivos distintos). Si dos archivos distintos traen los mismos movimientos, la deduplicación por movimiento ya existente se encarga.
 * - El análisis va en cola: de a pocos archivos a la vez (para no saturar a Gemini) y sin pedirle nada al usuario.
 * - El texto de la carga elige la cuenta de los archivos que no traen la suya legible (cuentaPorTexto.js). Si el texto calza con más de una o con ninguna, queda UNA pregunta
 *   para toda la carga en `preguntaCuenta` (no una por movimiento).
 * Devuelve { archivos: [...], movimientos: [...], preguntaCuenta: { texto, estado, candidatos: [{ id, nombre }] } | null }.
 */
export async function analizarLote(archivos, textos = [], { hoy = fechaHoySantiago(), cancelado = () => false, alProgreso = null, alArchivo = null, alEmpezar = null, concurrencia = null } = {}) {
  const query = await consulta();
  const cuentas = await listarCuentasConBanco();
  const compras = await listarCompras().catch(() => []);
  const deTexto = ultimos4DeTextos(textos);
  const textoDeCuenta = (textos ?? []).map(t => String(t ?? '').trim()).find(Boolean) ?? '';
  const porTexto = textoDeCuenta ? elegirCuentaPorTexto(textoDeCuenta, cuentas) : { estado: 'sin_texto', cuenta: null, candidatos: [] };

  const leer = async (a) => (a.leerBuffer ? a.leerBuffer() : a.buffer);
  const resultados = archivos.map(a => ({ nombre: a.nombre, estado: 'ok' }));
  const movimientosPorArchivo = archivos.map(() => []);

  // Los hashes primero (el contenido decide qué es un duplicado): el primer archivo con ese contenido se analiza; los demás son repetidos
  const hashes = [];
  for (let i = 0; i < archivos.length; i++) {
    const a = archivos[i];
    try {
      hashes[i] = a.hash ?? calcularHashBuffer(await leer(a));
    } catch {
      hashes[i] = null;
    }
  }
  const primeroDe = new Map();
  hashes.forEach((h, i) => { if (h && !primeroDe.has(h)) primeroDe.set(h, i); });

  let sinCuentaPorTexto = false;
  let hechos = 0;

  async function analizarUno(i) {
    const archivo = archivos[i];
    const res = resultados[i];
    const movimientos = movimientosPorArchivo[i];
    try {
      const hash = hashes[i];
      if (!hash) {
        Object.assign(res, { estado: 'error', paso: 'leer_archivo', causa: 'no pude leer el archivo guardado' });
        return;
      }
      if (primeroDe.get(hash) !== i) {
        Object.assign(res, { estado: 'repetido', paso: 'duplicado', causa: `su contenido es idéntico al de «${archivos[primeroDe.get(hash)].nombre}», que va en esta misma carga` });
        return;
      }
      const yaImportada = await cartolaYaImportada(hash);
      if (yaImportada) {
        Object.assign(res, { estado: 'ya_importada', paso: 'duplicado', causa: `su contenido es idéntico a una cartola ya importada${yaImportada.nombre_archivo ? ` («${yaImportada.nombre_archivo}»)` : ''}` });
        return;
      }
      res.hash = hash;

      const buffer = await leer(archivo);
      const analisis = await analizarArchivo({ buffer, ext: archivo.ext, nombre: archivo.nombre });
      if (analisis.estado !== 'ok') {
        Object.assign(res, {
          estado: analisis.estado,
          paso: archivo.ext === '.pdf' ? 'leer_pdf' : ['.jpg', '.jpeg', '.png'].includes(archivo.ext) ? 'ocr' : 'reconocer_formato',
          causa: analisis.estado === 'escaneado'
            ? 'el PDF está escaneado y no tiene texto: descarga la cartola desde el banco'
            : (analisis.causa ?? 'no reconocí los movimientos')
        });
        if (analisis.codigo) res.codigo = analisis.codigo;
        return;
      }
      res.banco = analisis.banco ?? null;
      res.cantidad = analisis.movimientos.length;
      // Para registrar la cartola al aceptar sus movimientos (cuándo vence y a qué cuota corresponde cada pago)
      res.esEstadoTarjeta = Boolean(analisis.esEstadoTarjeta);
      res.vencimiento = analisis.vencimiento ?? null;
      res.facturacion = analisis.facturacion ?? null;
      res.datosCuenta = analisis.datosCuenta ?? null;

      // La cuenta: por los dígitos del archivo y los del texto, y si no por el banco
      const digitos = [...deTexto, ...(analisis.ultimos4 ?? [])];
      const deteccion = detectarCuenta({ banco: analisis.banco, ultimos4: digitos }, cuentas);
      let cuenta = deteccion?.cuenta ?? null;
      let soloPorBanco = deteccion?.por === 'banco';
      // Si existe una tarjeta (manual o automática, aunque esté desactivada) con esos mismos últimos 4, esa es: nunca se crea otra ni queda sin cuenta
      if (!cuenta || soloPorBanco) {
        const porDigitos = await tarjetaPorDigitos(query, digitos.filter(u => u.tipo !== 'cuenta').map(u => u.digitos));
        if (porDigitos) {
          cuenta = porDigitos;
          soloPorBanco = false;
        }
      }
      // Un estado de cuenta de tarjeta de crédito sin dígitos legibles: si el banco tiene una sola tarjeta de crédito, es esa
      if (!cuenta && analisis.esEstadoTarjeta) {
        const banco = String(analisis.banco ?? '').toLowerCase();
        const creditos = cuentas.filter(c => c.tipo === 'tarjeta_credito' && (!banco || String(c.banco ?? '').toLowerCase() === banco));
        if (creditos.length === 1) cuenta = creditos[0];
      }
      // El texto de la carga («debito falabella») elige la cuenta cuando el archivo no trae la suya legible (o solo se dedujo por el banco)
      if ((!cuenta || soloPorBanco) && porTexto.estado === 'unica') {
        cuenta = porTexto.cuenta;
        res.cuentaPorTexto = true;
      }
      if (!cuenta && textoDeCuenta && ['ambigua', 'ninguna'].includes(porTexto.estado)) sinCuentaPorTexto = true;

      // Duplicados contra lo que ya está guardado en el rango de fechas
      const fechas = analisis.movimientos.map(m => String(m.fecha).slice(0, 10)).sort();
      const [existentes] = await query(
        `SELECT fecha, descripcion, monto, tipo FROM movimientos WHERE fecha >= ? AND fecha <= ?${cuenta ? ' AND cuenta_id = ?' : ''}`,
        cuenta ? [fechas[0], fechas.at(-1), cuenta.id] : [fechas[0], fechas.at(-1)]
      );
      const duplicados = marcarDuplicados(analisis.movimientos, existentes);

      const adelantada = cartolaSinVencer({
        esEstadoTarjeta: analisis.esEstadoTarjeta, vencimiento: analisis.vencimiento, facturacion: analisis.facturacion, movimientos: analisis.movimientos
      }, hoy);

      for (let n = 0; n < analisis.movimientos.length; n++) {
        const m = analisis.movimientos[n];
        const numero = cuotaDe(m) ?? extraerNumeroCuota(m.descripcion);
        // La misma compra en cuotas de otros meses: misma glosa (sin el número de cuota), mismo total y mismo valor, en esa tarjeta
        const glosa = glosaNormalizada(m.descripcion);
        const compra = numero
          ? (compras.find(c => cuenta && Number(c.cuenta_id) === Number(cuenta.id) && glosaNormalizada(c.alias_cartola || c.alias) === glosa
              && Number(c.total_cuotas) === numero.total && mismoValorCuota(c.monto_cuota, m.monto))
            ?? calzarConCartola(m.descripcion, compras)[0] ?? null)
          : null;
        const categoria = m.tipo === 'cargo' ? await categoriaPorReglas(m.descripcion) : null;

        let motivo = { codigo: null, texto: null };
        if (duplicados[n]) motivo = { codigo: 'duplicado', texto: 'Posible duplicado: ya hay un movimiento igual' };
        else if (adelantada.sinVencer && numero) motivo = { codigo: 'cartola_sin_vencer', texto: MOTIVO_SIN_VENCER };
        else if (!cuenta) motivo = { codigo: 'sin_cuenta', texto: 'No pude saber de qué cuenta es' };
        else if (m.tipo === 'cargo' && !categoria) motivo = { codigo: 'categoria_incierta', texto: 'Categoría incierta: ninguna regla calza' };

        movimientos.push({
          fecha: String(m.fecha).slice(0, 10),
          monto: Number(m.monto),
          tipo: m.tipo,
          descripcion: m.descripcion,
          categoria_id: categoria?.id ?? null,
          categoria_nombre: categoria?.nombre ?? null,
          cuenta_id: cuenta ? Number(cuenta.id) : null,
          cuenta_nombre: cuenta?.nombre ?? null,
          cuota_actual: numero?.actual ?? null,
          cuota_total: numero?.total ?? null,
          compra_cuota_id: compra ? Number(compra.id) : null,
          archivo: archivo.nombre,
          motivo_codigo: motivo.codigo,
          motivo: motivo.texto,
          // El vencimiento de su cartola (de tarjeta de crédito): separa las cuotas facturadas vencidas de las que aún no vencen
          vence: motivo.codigo === 'cartola_sin_vencer' ? adelantada.vence : (analisis.esEstadoTarjeta ? (analisis.vencimiento ?? null) : null)
        });
      }
    } catch (error) {
      const d = describirError(error, 'analizar', archivo.nombre);
      Object.assign(res, { estado: 'error', paso: 'analizar', causa: d.causa });
    }
  }

  // La cola: de a `concurrencia` archivos a la vez; los resultados y los movimientos conservan el orden de los archivos
  const hilos = Math.max(1, Math.min(Number(concurrencia ?? process.env.CARGA_CONCURRENCIA) || 2, 6));
  let siguiente = 0;
  async function trabajador() {
    while (siguiente < archivos.length) {
      if (cancelado()) return;
      const i = siguiente++;
      try { alEmpezar?.(i); } catch { /* un aviso de progreso que falla no frena el análisis */ }
      await analizarUno(i);
      hechos++;
      try {
        alArchivo?.(i, resultados[i]);
        alProgreso?.(hechos, archivos.length);
      } catch { /* un aviso de progreso que falla no frena el análisis */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(hilos, archivos.length) }, trabajador));

  const preguntaCuenta = sinCuentaPorTexto
    ? { texto: textoDeCuenta, estado: porTexto.estado, candidatos: porTexto.candidatos.map(c => ({ id: Number(c.id), nombre: c.nombre })) }
    : null;
  return { archivos: resultados, movimientos: movimientosPorArchivo.flat(), preguntaCuenta };
}
