/**
 * Respaldos de ingresos en Telegram.
 *
 *  - Un archivo (PDF o foto) con el texto «sueldo», «liquidación» o «abono» se lee con reglas locales (y OCR local para fotos; nunca Gemini), se muestra lo
 *    detectado y se guarda con botones: Guardar, Guardar y ligar al ingreso que calza (mismo monto, ±3 días) o Guardar y crear el ingreso. Un ingreso nunca se
 *    crea solo. Lo que no se pudo leer se pide por texto.
 *  - Una captura de la app del banco solo vale si el abono es de este mes; si es de un mes cerrado el respaldo es la cartola.
 *  - /sueldo muestra el último sueldo y el último abono.
 *  - En el plan de ahorro, si el mes no tiene ingresos pero hay un último sueldo, el botón «Usar como ingreso base».
 *
 * Botones (prefijo ri): ris_<k> guardar · ril_<k>_<movimiento> guardar y ligar · ric_<k> elegir cuenta para crear el ingreso · rin_<k>_<cuenta> crear ·
 * rit_<k> cambiar el tipo · riv_<k> volver · rix_<k> cancelar · rib_x usar el último sueldo como ingreso base.
 */

import path from 'node:path';
import { botonCerrar } from './cerrar.js';
import { describirError } from './errores.js';
import { fechaHoySantiago } from './fechas.js';
import { listarCuentasConBanco } from '../gestion.js';
import { fechaDMA, nombreDeMes } from '../cartolaAdelantada.js';
import {
  leerArchivo, crear, esImagen, EXTENSIONES, MAX_BYTES, AVISO_CAPTURA, revisarCaptura, buscarIngresosCercanos, ultimos, textoHace, preguntaIngresoBase,
  usarUltimoSueldoComoBase
} from '../respaldosIngreso.js';

const VIDA_BORRADOR_MS = 15 * 60 * 1000;
const dinero = (n) => `$${Math.round(Number(n)).toLocaleString('es-CL')}`;

/**
 * Qué pide el texto que acompaña al archivo: 'sueldo' | 'abono' | null. «sueldo» y «liquidación» siempre; «abono» solo si es el respaldo de un ingreso
 * («abono», «abono de Juan»), no un abono a una deuda («abono a mi mamá»).
 */
export function tipoPedidoPorTexto(caption) {
  const t = String(caption ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  if (!t) return null;
  if (/\b(sueldo|liquidacion)\b/.test(t)) return 'sueldo';
  if (/^(?:es\s+un\s+|mi\s+)?abono(?:\s+(?:de|del|recibido|banco)\b.*)?$/.test(t)) return 'abono';
  return null;
}

/** Texto de un borrador (HTML ya escapado con `esc`) */
export function textoBorrador(b, esc = (t) => t) {
  const d = b.datos;
  const lineas = [
    `<b>Respaldo de ${d.tipo === 'sueldo' ? 'sueldo' : 'abono'}</b>`,
    `Fecha: ${d.fecha ? fechaDMA(d.fecha) : `${fechaDMA(fechaHoySantiago())} (no pude leerla: usé hoy)`}`,
    `Monto: ${d.monto ? dinero(d.monto) : 'sin monto'}`,
    ...(d.emisor ? [`${d.tipo === 'sueldo' ? 'Empleador' : 'De'}: ${esc(d.emisor)}`] : []),
    ...(d.periodo ? [`Período: ${nombreDeMes(d.periodo)} ${d.periodo.slice(0, 4)}`] : [])
  ];
  if (b.detectado?.fuente === 'ninguna' && b.detectado?.causa) lineas.push(`<i>No pude leer los datos del archivo: ${esc(b.detectado.causa)}.</i>`);
  if (b.cercanos?.length > 0) lineas.push(`Ya tienes un ingreso que calza: ${esc(b.cercanos[0].descripcion)} del ${fechaDMA(b.cercanos[0].fecha)}.`);
  if (esImagen(b.ext)) lineas.push(`<i>${AVISO_CAPTURA}</i>`);
  return lineas.join('\n');
}

export function tecladoBorrador(k, b) {
  const filas = [[{ text: 'Guardar', callback_data: `ris_${k}` }]];
  if (b.cercanos?.length > 0) filas.push([{ text: `Guardar y ligar al ingreso del ${fechaDMA(b.cercanos[0].fecha)}`.slice(0, 48), callback_data: `ril_${k}_${b.cercanos[0].id}` }]);
  else filas.push([{ text: 'Guardar y crear el ingreso', callback_data: `ric_${k}` }]);
  filas.push([{ text: b.datos.tipo === 'sueldo' ? 'Es un abono' : 'Es un sueldo', callback_data: `rit_${k}` }, { text: 'Cancelar', callback_data: `rix_${k}` }]);
  return filas;
}

export function textoUltimos(u) {
  const linea = (nombre, x) => (x
    ? `<b>${nombre}:</b> ${dinero(x.monto)} · ${fechaDMA(x.fecha)} (${textoHace(x.hace_dias)})${x.emisor ? ` · ${x.emisor}` : ''}`
    : `<b>${nombre}:</b> todavía no hay`);
  return [linea('Último sueldo', u.sueldo), linea('Último abono', u.abono)].join('\n');
}

export function crearRespaldosIngresoBot(ctx) {
  const { bot, enviar, editar, responderCallback, esc, esChatAutorizado } = ctx;
  const registro = (t) => console.error(`[respaldos_ingreso/bot] ${t}`);

  // clave -> { chatId, buffer, ext, nombre, datos, detectado, cercanos, hasta }
  const borradores = new Map();
  // chatId -> clave: esperando el monto escrito
  const esperandoMonto = new Map();
  let contador = 0;

  function guardarBorrador(chatId, b) {
    const k = `${Date.now().toString(36)}${contador++}`;
    borradores.set(k, { chatId, ...b, hasta: Date.now() + VIDA_BORRADOR_MS });
    setTimeout(() => borradores.delete(k), VIDA_BORRADOR_MS).unref?.();
    return k;
  }

  const vigente = (k, chatId) => {
    const b = borradores.get(k);
    return b && b.chatId === chatId && b.hasta > Date.now() ? b : null;
  };

  async function mostrar(chatId, k, messageId = null) {
    const b = borradores.get(k);
    const opciones = { reply_markup: { inline_keyboard: tecladoBorrador(k, b) } };
    if (messageId) {
      const editado = await editar(textoBorrador(b, esc), { chat_id: chatId, message_id: messageId, ...opciones });
      if (editado) return;
    }
    await enviar(chatId, textoBorrador(b, esc), opciones);
  }

  /** Un archivo con «sueldo», «liquidación» o «abono». Devuelve true si lo tomó. */
  async function manejarEnvio(msg) {
    const pedido = tipoPedidoPorTexto(msg.caption);
    if (!pedido || !(msg.document || msg.photo)) return false;
    const chatId = msg.chat.id;
    const nombre = msg.photo ? 'captura.jpg' : path.basename(msg.document.file_name || 'respaldo.pdf');
    const ext = msg.photo ? '.jpg' : path.extname(nombre).toLowerCase();
    if (!EXTENSIONES.includes(ext)) {
      await enviar(chatId, `${esc(nombre)}: solo guardo respaldos en PDF o imagen.`);
      return true;
    }
    if (msg.document?.file_size && msg.document.file_size > MAX_BYTES) {
      await enviar(chatId, `${esc(nombre)}: el archivo pasa de 15 MB.`);
      return true;
    }
    try {
      const fileId = msg.photo ? msg.photo[msg.photo.length - 1].file_id : msg.document.file_id;
      const buffer = await ctx.descargarBuffer(fileId);
      const detectado = await leerArchivo({ buffer, ext }, { tipoSugerido: pedido });
      const datos = { tipo: pedido, fecha: detectado.fecha, monto: detectado.monto, emisor: detectado.emisor, periodo: detectado.periodo };

      // Una captura de un mes cerrado no vale como respaldo: el respaldo de ese mes es la cartola
      const captura = revisarCaptura({ ext, fecha: datos.fecha });
      const cercanos = await buscarIngresosCercanos({ monto: datos.monto, fecha: datos.fecha });
      if (!captura.ok) {
        registro('captura de un mes cerrado');
        if (cercanos.length === 0) {
          await enviar(chatId, esc(captura.mensaje), { reply_markup: { inline_keyboard: [botonCerrar()] } });
          return true;
        }
        const k = guardarBorrador(chatId, { buffer, ext, nombre, datos, detectado, cercanos, soloLigar: true });
        await enviar(chatId, `${esc(captura.mensaje)}.\nEncontré el ingreso que vino en la cartola (${esc(cercanos[0].descripcion)}, ${fechaDMA(cercanos[0].fecha)}). ¿Guardo la captura ligada a ese movimiento?`, {
          reply_markup: { inline_keyboard: [[{ text: 'Sí, ligarla', callback_data: `ril_${k}_${cercanos[0].id}` }, { text: 'No', callback_data: `rix_${k}` }]] }
        });
        return true;
      }

      const k = guardarBorrador(chatId, { buffer, ext, nombre, datos, detectado, cercanos });
      if (!datos.monto) {
        esperandoMonto.set(chatId, k);
        await enviar(chatId, `${textoBorrador(borradores.get(k), esc)}\n\nNo pude leer el monto líquido: escríbelo (solo el número, por ejemplo 1200000).`);
        return true;
      }
      await mostrar(chatId, k);
    } catch (error) {
      await enviar(chatId, `${describirError(error, 'procesar', nombre).usuario} No guardé nada.`);
    }
    return true;
  }

  /** El monto que se escribe cuando no se pudo leer */
  async function manejarTexto(msg) {
    const chatId = msg.chat.id;
    const k = esperandoMonto.get(chatId);
    if (!k || !msg.text) return false;
    esperandoMonto.delete(chatId);
    const b = vigente(k, chatId);
    const numero = Number(msg.text.replace(/[^\d]/g, ''));
    if (!b || !Number.isFinite(numero) || numero < 1000) {
      await enviar(chatId, 'No entendí ese monto. Cancelé el respaldo; envía el archivo de nuevo.');
      borradores.delete(k);
      return true;
    }
    b.datos.monto = numero;
    b.cercanos = await buscarIngresosCercanos({ monto: numero, fecha: b.datos.fecha });
    await mostrar(chatId, k);
    return true;
  }

  async function guardar(chatId, messageId, k, opciones = {}) {
    const b = vigente(k, chatId);
    if (!b) {
      await editar('Esa solicitud ya venció: envía el archivo de nuevo.', { chat_id: chatId, message_id: messageId });
      return;
    }
    try {
      const datos = { ...b.datos, fecha: b.datos.fecha ?? fechaHoySantiago() };
      const r = await crear({ archivo: { buffer: b.buffer, ext: b.ext, nombre: b.nombre }, datos, origen: 'telegram', ...opciones });
      borradores.delete(k);
      const extra = opciones.ligar_movimiento_id ? ' y la ligué al ingreso' : opciones.crear_ingreso ? ' y creé el ingreso' : '';
      await editar(`Respaldo guardado${extra}.${r.aviso ? `\n<i>${r.aviso}</i>` : ''}`, { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [botonCerrar()] } });
    } catch (error) {
      const causa = error?.esValidacion ? error.message : describirError(error, 'guardar', 'el respaldo').causa;
      await editar(`No pude guardar el respaldo: ${esc(causa)}.`, { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [botonCerrar()] } });
    }
  }

  async function manejarCallback(cb, chatId, data) {
    const m = /^ri([a-z])_(.+)$/.exec(data);
    if (!m) return false;
    if (!esChatAutorizado(chatId)) {
      await responderCallback(cb.id, { text: 'No autorizado' });
      return true;
    }
    const messageId = cb.message.message_id;
    const [, tipo, resto] = m;
    await responderCallback(cb.id, {});
    try {
      if (tipo === 'b') {
        const sueldo = await usarUltimoSueldoComoBase();
        await editar(sueldo ? `Listo: el ingreso base del plan es ${dinero(sueldo.monto)} (tu sueldo del ${fechaDMA(sueldo.fecha)}).` : 'Todavía no tienes un sueldo guardado.', {
          chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [botonCerrar()] }
        });
        return true;
      }
      const [k, extra] = resto.split('_');
      if (tipo === 'x') {
        borradores.delete(k);
        await editar('Cancelado: no guardé el respaldo.', { chat_id: chatId, message_id: messageId });
      } else if (tipo === 't') {
        const b = vigente(k, chatId);
        if (b) {
          b.datos.tipo = b.datos.tipo === 'sueldo' ? 'abono' : 'sueldo';
          await mostrar(chatId, k, messageId);
        }
      } else if (tipo === 'v') {
        if (vigente(k, chatId)) await mostrar(chatId, k, messageId);
      } else if (tipo === 's') {
        await guardar(chatId, messageId, k);
      } else if (tipo === 'l') {
        await guardar(chatId, messageId, k, { ligar_movimiento_id: Number(extra) });
      } else if (tipo === 'c') {
        const cuentas = (await listarCuentasConBanco()).filter(c => !String(c.tipo).startsWith('tarjeta') && c.tipo !== 'efectivo');
        if (cuentas.length === 0) {
          await editar('No tienes cuentas donde crear el ingreso: guarda el respaldo sin crearlo.', {
            chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [[{ text: 'Guardar', callback_data: `ris_${k}` }, { text: 'Cancelar', callback_data: `rix_${k}` }]] }
          });
        } else {
          await editar('¿En qué cuenta cayó? Con eso creo el ingreso (si no quieres crearlo, guarda solo el respaldo).', {
            chat_id: chatId, message_id: messageId,
            reply_markup: { inline_keyboard: [...cuentas.slice(0, 20).map(c => [{ text: c.nombre.slice(0, 40), callback_data: `rin_${k}_${c.id}` }]), [{ text: 'Volver', callback_data: `riv_${k}` }]] }
          });
        }
      } else if (tipo === 'n') {
        const b = vigente(k, chatId);
        if (b) b.datos.cuenta_id = Number(extra);
        await guardar(chatId, messageId, k, { crear_ingreso: true });
      }
    } catch (error) {
      await editar(describirError(error, 'procesar', 'el respaldo').usuario, { chat_id: chatId, message_id: messageId });
    }
    return true;
  }

  async function responderUltimos(chatId) {
    try {
      await enviar(chatId, textoUltimos(await ultimos()), { reply_markup: { inline_keyboard: [botonCerrar()] } });
    } catch (error) {
      await enviar(chatId, describirError(error, 'consultar', 'tus ingresos').usuario);
    }
  }

  async function cancelarFlujo(chatId) {
    const k = esperandoMonto.get(chatId);
    if (!k) return 0;
    esperandoMonto.delete(chatId);
    borradores.delete(k);
    return 1;
  }

  function configurarComandos() {
    bot.onText(/^\/sueldo(?:@\w+)?\s*$/i, async (msg) => {
      if (!esChatAutorizado(msg.chat.id)) {
        await enviar(msg.chat.id, 'No estás autorizado para usar este bot.');
        return;
      }
      await responderUltimos(msg.chat.id);
    });
  }

  return { configurarComandos, manejarEnvio, manejarTexto, manejarCallback, cancelarFlujo, responderUltimos, preguntaIngresoBase };
}
