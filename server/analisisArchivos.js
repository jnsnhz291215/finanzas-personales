/**
 * Lectura de un archivo de cartola (PDF, foto con OCR local, CSV o Excel): lo comparten el bot de Telegram (cartolasBot.js) y el análisis de las cargas
 * de la app (cargas/analizarLote.js). No guarda nada. Las reglas locales van primero; solo un PDF que no alcanza con reglas pasa por Gemini, y ahí
 * solo va el texto ya enmascarado (nunca imágenes ni datos sensibles).
 *
 * Devuelve { estado: 'ok', movimientos, origen, banco, ultimos4, formato, esEstadoTarjeta?, vencimiento?, facturacion? } o { estado: 'ilegible' | 'escaneado' | 'no_reconocido', causa? }.
 * `sinIA` (lo usa Sincronizar) no llama a Gemini: un PDF sin movimientos locales queda `no_reconocido`. Sin ese flag la carga normal sigue igual.
 */

import { analizarCartola, analizarPDF, analizarTexto } from './cartolas.js';
import { interpretarMovimientosCartola } from './telegram/gemini.js';
import { describirError } from './telegram/errores.js';

export const EXT_IMAGEN = ['.jpg', '.jpeg', '.png'];

export async function analizarArchivo({ buffer, ext, nombre = 'el archivo', sinIA = false }) {
  try {
    if (EXT_IMAGEN.includes(ext)) {
      // Foto de una cartola: OCR local y las mismas reglas del PDF (sin IA). Las tablas salen peor que en un PDF.
      const { leerTextoDeImagen } = await import('./ocr.js');
      const r = analizarTexto(await leerTextoDeImagen(buffer));
      if (r.movimientos.length === 0) return { estado: 'ilegible' };
      return {
        estado: 'ok', movimientos: r.movimientos, origen: 'ocr', banco: r.banco,
        ultimos4: r.ultimos4 ?? [], formato: r.banco ?? 'Foto de cartola', esEstadoTarjeta: Boolean(r.esEstadoTarjeta),
        vencimiento: r.vencimiento ?? null, facturacion: r.facturacion ?? null, datosCuenta: r.datosCuenta ?? null
      };
    }
    if (ext === '.pdf') {
      const r = await analizarPDF(buffer, { interpretarConIA: sinIA ? null : interpretarMovimientosCartola });
      if (sinIA && (r.escaneado || r.movimientos.length === 0)) {
        return {
          estado: 'no_reconocido',
          causa: r.escaneado ? 'el PDF está escaneado y no tiene texto' : 'las reglas locales no reconocieron el PDF'
        };
      }
      if (r.escaneado) return { estado: 'escaneado' };
      if (r.movimientos.length === 0) return { estado: 'ilegible' };
      return {
        estado: 'ok',
        movimientos: r.movimientos,
        origen: r.origen,
        banco: r.banco,
        ultimos4: r.ultimos4 ?? [],
        formato: r.banco ?? 'PDF sin banco reconocido',
        esEstadoTarjeta: Boolean(r.esEstadoTarjeta),
        vencimiento: r.vencimiento ?? null,
        facturacion: r.facturacion ?? null,
        datosCuenta: r.datosCuenta ?? null
      };
    }

    const r = await analizarCartola(buffer, ext);
    if (r.esManual || r.movimientos.length === 0) return { estado: 'ilegible' };
    const nombreFormato = r.formato?.banco;
    const reconocido = nombreFormato && !['Genérico', 'Manual'].includes(nombreFormato) ? nombreFormato : null;
    return {
      estado: 'ok', movimientos: r.movimientos, origen: null, banco: reconocido,
      ultimos4: r.ultimos4 ?? [], formato: nombreFormato ?? 'Formato genérico'
    };
  } catch (error) {
    // El detalle (con stack, sin el contenido del archivo) queda en el log; al usuario se le da la causa corta
    const paso = EXT_IMAGEN.includes(ext) ? 'ocr' : ext === '.pdf' ? 'leer_pdf' : 'reconocer_formato';
    return { estado: 'ilegible', causa: describirError(error, paso, nombre).causa };
  }
}
