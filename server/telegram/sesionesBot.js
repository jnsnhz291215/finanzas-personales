/**
 * /sesiones: las sesiones abiertas de la app (API /api/v1). Lista dispositivo, IP, cuándo se abrió y cuándo se usó por última vez, y deja
 * cerrar una o todas. Cerrar una sesión corta su acceso de inmediato (la API revisa que la sesión siga abierta en cada request).
 *
 * Botones (prefijo ss): ssc_<id> cerrar una · ssa_x cerrar todas. Toda lista lleva Cerrar.
 */

import { listarSesionesActivas, revocarSesion, revocarTodas } from '../api/sesiones.js';
import { describirError } from './errores.js';
import { botonCerrar, conCerrar } from './cerrar.js';

const fechaHora = (ms) => new Date(ms).toLocaleString('es-CL', { timeZone: 'America/Santiago', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

export function crearSesiones(ctx) {
  const { bot, enviar, editar, responderCallback, esc, esChatAutorizado } = ctx;

  async function mostrar(chatId, messageId = null) {
    const sesiones = await listarSesionesActivas();
    if (sesiones.length === 0) {
      const texto = 'No hay sesiones de la app abiertas.';
      if (messageId && await editar(texto, { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [botonCerrar()] } })) return;
      await enviar(chatId, texto, { reply_markup: { inline_keyboard: [botonCerrar()] } });
      return;
    }
    const texto =
      '<b>Sesiones de la app</b>\n\n' +
      sesiones.map((s, i) => `${i + 1}. <b>${esc(s.dispositivo)}</b>${s.ip ? ` · ${esc(s.ip)}` : ''}\n   abierta ${fechaHora(s.creadaEn)} · último uso ${fechaHora(s.ultimoUso)}`).join('\n') +
      '\n\nSi alguna no es tuya, ciérrala.';
    const opciones = {
      reply_markup: {
        inline_keyboard: conCerrar([
          ...sesiones.map((s, i) => [{ text: `Cerrar sesión ${i + 1}: ${s.dispositivo}`.slice(0, 48), callback_data: `ssc_${s.id}` }]),
          ...(sesiones.length > 1 ? [[{ text: 'Cerrar todas las sesiones', callback_data: 'ssa_x' }]] : [])
        ])
      }
    };
    if (messageId && await editar(texto, { chat_id: chatId, message_id: messageId, ...opciones })) return;
    await enviar(chatId, texto, opciones);
  }

  function configurarComandos() {
    bot.onText(/^\/sesiones(?:@\w+)?\s*$/i, async (msg) => {
      const chatId = msg.chat.id;
      if (!esChatAutorizado(chatId)) return enviar(chatId, 'No estás autorizado para usar este bot.');
      try {
        await mostrar(chatId);
      } catch (error) {
        await enviar(chatId, describirError(error, 'consultar', 'las sesiones de la app').usuario);
      }
    });
  }

  async function manejarCallback(cb, chatId, data) {
    const m = /^ss([ca])_(.+)$/.exec(data);
    if (!m) return false;
    if (!esChatAutorizado(chatId)) {
      await responderCallback(cb.id, { text: 'No autorizado' });
      return true;
    }
    try {
      if (m[1] === 'c') {
        const cerrada = await revocarSesion(Number(m[2]));
        await responderCallback(cb.id, { text: cerrada ? 'Sesión cerrada' : 'Esa sesión ya estaba cerrada' });
      } else {
        const n = await revocarTodas();
        await responderCallback(cb.id, { text: `${n} ${n === 1 ? 'sesión cerrada' : 'sesiones cerradas'}` });
      }
      await mostrar(chatId, cb.message.message_id);
    } catch (error) {
      await responderCallback(cb.id, { text: describirError(error, 'actualizar', 'las sesiones de la app').toast });
    }
    return true;
  }

  return { configurarComandos, manejarCallback };
}
