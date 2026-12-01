/**
 * Lectura de un archivo de cartola (PDF, foto con OCR local, CSV o Excel): lo comparten el bot de Telegram (cartolasBot.js) y el análisis de las cargas
 * de la app (cargas/analizarLote.js). No guarda nada. Las reglas locales van primero; solo un PDF que no alcanza con reglas pasa por Gemini, y ahí
 * solo va el texto ya enmascarado (nunca imágenes ni datos sensibles).
 *
 * Devuelve { estado: 'ok', movimientos, origen, banco, ultimos4, formato, esEstadoTarjeta?, vencimiento?, facturacion? } o { estado: 'ilegible' | 'escaneado' | 'no_reconocido', causa?, reintentos? }.
 * Cuando un PDF no se puede leer, `causa` dice la razón exacta: sin texto (escaneado), formato desconocido (y qué banco o tipo creyó ver), Gemini con timeout o con error,
 * Gemini sin configurar o lectura vacía. Un formato desconocido o un timeout se reintenta una vez; el extractor usado y las primeras 30 líneas del texto (enmascaradas)
 * quedan en el log de PM2.
 * `sinIA` (lo usa Sincronizar) no llama a Gemini: un PDF sin movimientos locales queda `no_reconocido`. Sin ese flag la carga normal sigue igual.
 */

import { analizarCartola, analizarPDF, analizarTexto } from './cartolas.js';
import { interpretarMovimientosCartola } from './telegram/gemini.js';
import { describirError } from './telegram/errores.js';

export const EXT_IMAGEN = ['.jpg', '.jpeg', '.png'];

/** La causa exacta de que un PDF no se haya podido leer, a partir del diagnóstico de analizarPDF */
export function causaDeLecturaFallida(r) {
  const d = r.diagnostico ?? {};
  if (r.escaneado) return { codigo: 'escaneado', reintentable: false, causa: 'el PDF está escaneado y no tiene texto: descarga la cartola desde el banco' };
  if (!r.legible) return { codigo: 'ilegible', reintentable: false, causa: `no pude abrir el PDF${d.fallo ? ` (${d.fallo})` : ''}: puede estar dañado o protegido con clave` };
  const ia = d.ia ?? {};
  if (ia.fallo?.tipo === 'timeout') return { codigo: 'gemini_timeout', reintentable: true, causa: 'Gemini tardó demasiado en responder (tiempo agotado) y las reglas locales no reconocieron el formato' };
  if (ia.fallo?.tipo === 'error') return { codigo: 'gemini_error', reintentable: false, causa: `Gemini devolvió un error${ia.fallo.codigo ? ` (${ia.fallo.codigo})` : ''} y las reglas locales no reconocieron el formato` };
  if (ia.fallo?.tipo === 'no_disponible') return { codigo: 'gemini_sin_configurar', reintentable: false, causa: 'formato desconocido para las reglas locales y Gemini no está configurado' };
  const visto = [r.banco ? `un PDF de ${r.banco}` : 'un PDF de banco no reconocido', r.esEstadoTarjeta ? '(estado de cuenta de tarjeta)' : null].filter(Boolean).join(' ');
  if (ia.intentada && ia.devolvio === 0) return { codigo: 'lectura_vacia', reintentable: false, causa: `lectura vacía: creí ver ${visto}, pero ni las reglas ni Gemini encontraron movimientos en el texto` };
  if (ia.intentada && ia.devolvio === null) return { codigo: 'lectura_vacia', reintentable: true, causa: `lectura vacía: creí ver ${visto}, pero Gemini no devolvió movimientos` };
  if (!d.caracteres) return { codigo: 'lectura_vacia', reintentable: false, causa: 'lectura vacía: el PDF no trae texto utilizable' };
  return { codigo: 'formato_desconocido', reintentable: true, causa: `formato desconocido: creí ver ${visto}, pero las reglas locales no reconocieron sus movimientos` };
}

/** Deja en el log de PM2 qué extractor se usó y las primeras 30 líneas del texto, ya enmascaradas (sin RUT, correos ni números completos) */
function registrarLecturaFallida(nombre, causa, diagnostico) {
  const lineas = (diagnostico?.lineas ?? []).join('\n    ');
  console.error(`[cargas/lectura] archivo="${String(nombre).replace(/[\r\n"]/g, ' ').slice(0, 80)}" causa="${causa.codigo}: ${causa.causa}" extractor=${diagnostico?.extractor ?? 'desconocido'}${diagnostico?.caracteres !== undefined ? ` caracteres=${diagnostico.caracteres}` : ''}\n    ${lineas || '(sin texto)'}`);
}

export async function analizarArchivo({ buffer, ext, nombre = 'el archivo', sinIA = false }) {
  const primero = await analizarUnaVez({ buffer, ext, nombre, sinIA });
  // Un formato desconocido o un timeout se reintenta una vez (sin pedirle nada más al usuario)
  if (primero.estado !== 'ok' && primero.reintentable && !sinIA) {
    const segundo = await analizarUnaVez({ buffer, ext, nombre, sinIA });
    if (segundo.estado === 'ok') return segundo;
    return { ...segundo, causa: `${segundo.causa} (reintenté una vez)`, reintentos: 1 };
  }
  return primero;
}

async function analizarUnaVez({ buffer, ext, nombre = 'el archivo', sinIA = false }) {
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
      const r = await analizarPDF(buffer, { interpretarConIA: sinIA ? null : (texto, alFallar) => interpretarMovimientosCartola(texto, { alFallar }) });
      if (sinIA && (r.escaneado || r.movimientos.length === 0)) {
        return {
          estado: 'no_reconocido',
          causa: r.escaneado ? 'el PDF está escaneado y no tiene texto' : 'las reglas locales no reconocieron el PDF'
        };
      }
      if (r.movimientos.length === 0) {
        const c = causaDeLecturaFallida(r);
        registrarLecturaFallida(nombre, c, r.diagnostico);
        return { estado: r.escaneado ? 'escaneado' : c.codigo === 'formato_desconocido' ? 'no_reconocido' : 'ilegible', causa: c.causa, codigo: c.codigo, reintentable: c.reintentable };
      }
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
