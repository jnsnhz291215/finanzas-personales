/**
 * /sincronizar (alias /sync): pregunta Revisar, Aplicar o Cerrar. Al terminar manda un resumen corto y «Ver detalle»
 * muestra los problemas de a uno, con Cerrar.
 *
 * Botones: syr_x revisar · sya_x aplicar · syv_<id> ver detalle · syn_<id>_<n> el siguiente.
 */

import { botonCerrar } from './cerrar.js';
import { describirError } from './errores.js';
import { pedirSincronizacion, obtenerSincronizacion } from '../sincronizacion.js';

const espera = new Map();

export function crearSincronizarBot(ctx) {
  const { bot, enviar, editar, responderCallback, esc, esChatAutorizado } = ctx;

  async function preguntar(chatId) {
    await enviar(chatId, '<b>Sincronizar</b>\nVuelvo a leer cartolas, capturas y respaldos y te digo qué no cuadra. Revisar no cambia nada. Aplicar solo liga duplicados obvios y traspasos claros, y recalcula contadores. No borro movimientos.', {
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Revisar', callback_data: 'syr_x' }, { text: 'Aplicar', callback_data: 'sya_x' }],
          botonCerrar()
        ]
      }
    });
  }

  async function lanzar(chatId, messageId, modo) {
    const creada = await pedirSincronizacion({ modo });
    await editar(modo === 'aplicar' ? 'Aplicando. Primero dejo un respaldo.' : 'Revisando. No cambio nada.', {
      chat_id: chatId, message_id: messageId
    });
    const timer = setInterval(async () => {
      try {
        const fila = await obtenerSincronizacion(creada.id);
        if (!fila || fila.estado === 'en_curso') return;
        clearInterval(timer);
        espera.delete(chatId);
        const texto = fila.resumen?.texto || (fila.estado === 'error' ? 'No pude terminar la sincronización.' : 'Listo.');
        const problemas = fila.problemas ?? [];
        await enviar(chatId, esc(texto), {
          reply_markup: {
            inline_keyboard: [
              ...(problemas.length ? [[{ text: 'Ver detalle', callback_data: `syv_${creada.id}` }]] : []),
              botonCerrar()
            ]
          }
        });
      } catch (error) {
        clearInterval(timer);
        await enviar(chatId, describirError(error, 'sincronizar', 'la sincronización').usuario);
      }
    }, 4000);
    timer.unref?.();
    espera.set(chatId, timer);
  }

  async function detalle(chatId, messageId, id, indice) {
    const fila = await obtenerSincronizacion(id);
    const problemas = fila?.problemas ?? [];
    if (problemas.length === 0) {
      await editar('No hay diferencias.', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [botonCerrar()] } });
      return;
    }
    const i = Math.min(indice, problemas.length - 1);
    const p = problemas[i];
    const filas = [botonCerrar()];
    if (i + 1 < problemas.length) filas.unshift([{ text: 'Siguiente', callback_data: `syn_${id}_${i + 1}` }]);
    await editar(`<b>${i + 1} de ${problemas.length}</b>\n${esc(p.mensaje || '')}`, {
      chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: filas }
    });
  }

  function configurarComandos() {
    bot.onText(/^\/(?:sincronizar|sync)(?:@\w+)?\s*$/i, async (msg) => {
      if (!esChatAutorizado(msg.chat.id)) {
        await enviar(msg.chat.id, 'No estás autorizado para usar este bot.');
        return;
      }
      try {
        await preguntar(msg.chat.id);
      } catch (error) {
        await enviar(msg.chat.id, describirError(error, 'sincronizar', 'la sincronización').usuario);
      }
    });
  }

  async function manejarCallback(cb, chatId, data) {
    if (!/^sy[ravn]_/.test(data)) return false;
    if (!esChatAutorizado(chatId)) {
      await responderCallback(cb.id, { text: 'No autorizado' });
      return true;
    }
    const messageId = cb.message.message_id;
    await responderCallback(cb.id, {});
    try {
      if (data.startsWith('syn_')) {
        const [, id, n] = data.split('_');
        await detalle(chatId, messageId, Number(id), Number(n));
      } else if (data.startsWith('syr_')) await lanzar(chatId, messageId, 'revisar');
      else if (data.startsWith('sya_')) await lanzar(chatId, messageId, 'aplicar');
      else if (data.startsWith('syv_')) await detalle(chatId, messageId, Number(data.slice(4)), 0);
    } catch (error) {
      await editar(describirError(error, 'sincronizar', 'la sincronización').usuario, { chat_id: chatId, message_id: messageId });
    }
    return true;
  }

  function cancelarFlujo(chatId) {
    const timer = espera.get(chatId);
    if (!timer) return 0;
    clearInterval(timer);
    espera.delete(chatId);
    return 1;
  }

  return { configurarComandos, manejarCallback, cancelarFlujo };
}
