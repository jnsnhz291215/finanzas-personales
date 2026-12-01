/**
 * analizarLote(archivos, textos, opciones): analiza archivos de cartola y textos y devuelve los movimientos detectados SIN guardarlos. Lo usa la carga de
 * la app; el bot de Telegram usa el mismo análisis de cada archivo (analisisArchivos.js) dentro de su flujo con preguntas.
 *
 *   archivos: [{ nombre, buffer, ext }]       textos: ["credito 8263", ...]   (el texto dice de qué cuenta son, igual que el caption en Telegram)
 *
 * Devuelve { archivos: [{ nombre, estado, paso?, causa?, banco?, cantidad? }], movimientos: [...] }. Si falla un archivo, los demás siguen; cada error trae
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
 * `opciones`: { hoy, cancelado: () => boolean, alProgreso: (hecho, total) => void }
 */
export async function analizarLote(archivos, textos = [], { hoy = fechaHoySantiago(), cancelado = () => false, alProgreso = null } = {}) {
  const resultados = [];
  const movimientos = [];
  const vistos = new Set();
  const query = await consulta();
  const cuentas = await listarCuentasConBanco();
  const compras = await listarCompras().catch(() => []);
  const deTexto = ultimos4DeTextos(textos);

  for (let i = 0; i < archivos.length; i++) {
    if (cancelado()) break;
    const archivo = archivos[i];
    const res = { nombre: archivo.nombre, estado: 'ok' };
    resultados.push(res);
    try {
      const hash = calcularHashBuffer(archivo.buffer);
      if (vistos.has(hash)) {
        Object.assign(res, { estado: 'repetido', paso: 'duplicado', causa: 'está repetido en esta carga' });
        continue;
      }
      vistos.add(hash);
      if (await cartolaYaImportada(hash)) {
        Object.assign(res, { estado: 'ya_importada', paso: 'duplicado', causa: 'esta cartola ya fue importada antes' });
        continue;
      }

      const analisis = await analizarArchivo(archivo);
      if (analisis.estado !== 'ok') {
        Object.assign(res, {
          estado: analisis.estado,
          paso: archivo.ext === '.pdf' ? 'leer_pdf' : ['.jpg', '.jpeg', '.png'].includes(archivo.ext) ? 'ocr' : 'reconocer_formato',
          causa: analisis.estado === 'escaneado'
            ? 'el PDF está escaneado y no tiene texto: descarga la cartola desde el banco'
            : (analisis.causa ?? 'no reconocí los movimientos')
        });
        continue;
      }
      res.banco = analisis.banco ?? null;
      res.cantidad = analisis.movimientos.length;

      // La cuenta: por los dígitos del archivo y los del texto, y si no por el banco
      const deteccion = detectarCuenta({ banco: analisis.banco, ultimos4: [...deTexto, ...(analisis.ultimos4 ?? [])] }, cuentas);
      const cuenta = deteccion?.cuenta ?? null;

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
        const numero = m.cuota ?? extraerNumeroCuota(m.descripcion);
        const compra = numero ? (calzarConCartola(m.descripcion, compras)[0] ?? null) : null;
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
          vence: motivo.codigo === 'cartola_sin_vencer' ? adelantada.vence : null
        });
      }
    } catch (error) {
      const d = describirError(error, 'analizar', archivo.nombre);
      Object.assign(res, { estado: 'error', paso: 'analizar', causa: d.causa });
    } finally {
      alProgreso?.(i + 1, archivos.length);
    }
  }
  return { archivos: resultados, movimientos };
}
