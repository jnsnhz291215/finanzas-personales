/**
 * /borrartodo: borrar TODOS los datos del sistema (y, desde /mantenimiento, restaurar un respaldo), siempre con un código que llega por Telegram.
 *
 * Flujo:
 *   1. /borrartodo muestra qué se borra y [Continuar] [Cerrar] (los botones vencen a los 2 minutos, botonesTemporales.js).
 *   2. Continuar: manda aparte un código de 6 dígitos (5 minutos, un solo uso, 3 pedidos por hora) y espera que lo escribas en el chat.
 *   3. Código correcto: pide escribir BORRAR TODO. Hace el respaldo, borra y manda el resumen.
 *   La restauración sigue lo mismo pero sin la frase: elegir un respaldo de la lista, Continuar y escribir el código.
 *
 * También /borrarmovimientos (frase BORRAR MOVIMIENTOS) y /borrardatos (frase BORRAR DATOS), con el mismo flujo: respaldo, código y frase (borradoParcial.js).
 * Botones: bto_c (continuar el borrado total) · bto_m / bto_d (continuar el parcial) · rbk_<respaldo> (elegir respaldo) · rby_<respaldo> (continuar la restauración).
 * Cada paso queda en el registro de errores (console.error -> bufferErrores) sin el código ni datos sensibles.
 */

import { botonCerrar } from './cerrar.js';
import { BORRADOS_PARCIALES, borrarParcial, fraseDeBorradoParcialCorrecta, lineasDeResumenParcial, describirFalloParcial, esTipoParcial } from '../borradoParcial.js';
import { describirError } from './errores.js';
import {
  borrarTodo, borradoEnCurso, describirFalloBorrado, fraseDeBorradoCorrecta, lineasDeResumen, contarTodo, esNombreRespaldoBorrado, FRASE_BORRADO, TABLAS_QUE_SE_CONSERVAN
} from '../borradoTotal.js';
import {
  emitirCodigoDeConfirmacion, descartarCodigoDeConfirmacion, verificarCodigoDeConfirmacion, limiteSolicitudesBorrado, ACCION_BORRAR, CAUSAS_CODIGO_CONFIRMACION
} from '../codigosBorrado.js';
import { crearLimitador } from '../api/limite.js';
import { CODIGO_SEGUNDOS } from '../api/tokens.js';
import { listarRespaldosDeBorrado, restaurarRespaldo } from '../restaurarRespaldo.js';

const ESPERA_BOTONES_MS = 2 * 60 * 1000;
const ESPERA_CODIGO_MS = CODIGO_SEGUNDOS * 1000;
const ESPERA_FRASE_MS = 2 * 60 * 1000;

const registro = (texto) => console.error(`[borrado/bot] ${texto}`);

/** "borrado-20261125-143005" -> "25-11-2026 14:30" */
export function etiquetaDeRespaldo(nombre) {
  const m = /^(?:borrado|antes-de-restaurar)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})\d{2}$/.exec(String(nombre));
  return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}` : String(nombre);
}

export function crearBorradoTotal(ctx) {
  const { bot, enviar, editar, responderCallback, esc, esChatAutorizado } = ctx;
  const borrarMensaje = ctx.borrarMensaje ?? (async (chatId, id) => { try { await bot.deleteMessage(chatId, id); } catch { /* ya no existe */ } });
  const limiteRestaurar = crearLimitador({ max: 3, ventanaMs: 60 * 60 * 1000 });

  // chatId -> { accion: 'borrar' | 'restaurar:<respaldo>', etapa: 'codigo' | 'frase', hasta, mensajeId }
  const esperando = new Map();
  let enProceso = false;

  const accionDe = (nombre) => `restaurar:${nombre}`;

  async function enviarConVencimiento(chatId, texto, teclado) {
    const opciones = { reply_markup: { inline_keyboard: teclado } };
    const enviado = await enviar(chatId, texto, opciones);
    ctx.botonesTemporales?.registrar({
      chatId, messageId: enviado?.message_id, venceEn: Date.now() + ESPERA_BOTONES_MS, texto,
      aviso: 'Estos botones ya no están disponibles. Vuelve a pedirlo.',
      acciones: teclado.flat().map(b => b.callback_data).filter(Boolean),
      permanentes: []
    });
    return enviado;
  }

  // -------------------------------------------------------------------------
  // Borrado total
  // -------------------------------------------------------------------------

  /** Un borrado parcial: qué borra, qué conserva y el botón para seguir */
  async function pedirBorradoParcial(chatId, tipo) {
    registro(`/${tipo === 'movimientos' ? 'borrarmovimientos' : 'borrardatos'} abierto`);
    const def = BORRADOS_PARCIALES[tipo];
    await enviarConVencimiento(
      chatId,
      `<b>⚠ ${esc(def.titulo)}</b>\n` +
        (tipo === 'movimientos'
          ? 'Se borran los movimientos, los que esperan en /pendientes, los calces rechazados, las cartolas postergadas, las sincronizaciones y la memoria de las cartolas ya importadas (así se pueden subir de nuevo). '
          : 'Se borra todo lo de los movimientos y además las cargas (con sus archivos), los pagos por partes, las deudas y abonos, los respaldos de ingreso y los ahorros. ') +
        `\nSe conservan: ${esc(def.conserva)}.\nAntes se hace un respaldo completo (se restaura desde /mantenimiento). Para seguir te mando un código de 6 dígitos y tendrás que escribirlo aquí.`,
      [[{ text: 'Continuar', callback_data: tipo === 'movimientos' ? 'bto_m' : 'bto_d' }, ...botonCerrar()]]
    );
  }

  async function pedirBorrado(chatId) {
    registro('/borrartodo abierto');
    let conteo = '';
    try {
      const antes = await contarTodo();
      const filas = Object.values(antes.tablas).reduce((s, n) => s + n, 0);
      conteo = `\nAhora hay ${filas} filas y ${antes.archivos} archivo(s) en el sistema.`;
    } catch {
      // el conteo es solo informativo
    }
    await enviarConVencimiento(
      chatId,
      '<b>⚠ Borrar TODOS los datos</b>\n' +
        'Se borran movimientos, cuentas y tarjetas, cuotas, deudas, gastos fijos, reglas, categorías personalizadas, cartolas y comprobantes guardados. ' +
        'Se cierran todas las sesiones de la app.\n' +
        'Antes se hace un respaldo completo (se puede restaurar desde /mantenimiento) y después se recrean las categorías base y el plan de ahorro.' +
        `${conteo}\n\nPara seguir te mando un código de 6 dígitos y tendrás que escribirlo aquí.`,
      [[{ text: 'Continuar', callback_data: 'bto_c' }, ...botonCerrar()]]
    );
  }

  /** Genera el código, lo manda aparte y queda esperando que se escriba */
  async function mandarCodigo(chatId, messageId, accion, titulo, limitador) {
    const l = limitador.intentar('chat');
    if (!l.ok) {
      registro('código rechazado por límite (3 por hora)');
      await editar(`Ya pediste 3 códigos en la última hora. Espera ${Math.ceil(l.reintentarEnSeg / 60)} minuto(s) y vuelve a empezar.`, { chat_id: chatId, message_id: messageId });
      return;
    }
    const codigo = emitirCodigoDeConfirmacion(accion);
    const enviado = await enviar(
      chatId,
      `<b>${titulo}</b>\nCódigo: <b>${codigo}</b>\nVale 5 minutos y se usa una sola vez. Escríbelo en este chat para continuar.`
    );
    if (!enviado) {
      descartarCodigoDeConfirmacion();
      registro('no pude mandar el código');
      await editar('No pude mandarte el código. Intenta de nuevo en un momento.', { chat_id: chatId, message_id: messageId });
      return;
    }
    setTimeout(() => borrarMensaje(chatId, enviado.message_id), ESPERA_CODIGO_MS + 60 * 1000).unref?.();
    esperando.set(chatId, { accion, etapa: 'codigo', hasta: Date.now() + ESPERA_CODIGO_MS, mensajeId: messageId });
    registro(`código enviado (${accion.split(':')[0]})`);
    await editar('Te mandé un código de 6 dígitos. <b>Escríbelo aquí</b> (vale 5 minutos). Cualquier otra cosa cancela.', { chat_id: chatId, message_id: messageId });
  }

  async function ejecutarBorradoParcial(chatId, tipo) {
    if (enProceso || borradoEnCurso()) {
      await enviar(chatId, 'Ya hay un borrado en curso.');
      return;
    }
    enProceso = true;
    try {
      await enviar(chatId, 'Haciendo el respaldo y borrando... (puede tardar un poco)');
      const resumen = await borrarParcial(tipo, { origen: 'telegram' });
      await enviar(
        chatId,
        `<b>Listo.</b>\n${lineasDeResumenParcial(resumen).map(l => esc(l)).join('\n')}\n\nSi te equivocaste, restaura el respaldo desde /mantenimiento → Restaurar respaldo.`
      );
    } catch (error) {
      const d = describirFalloParcial(error);
      registro(`borrado parcial fallido en el paso ${d.paso}`);
      await enviar(chatId, `${esc(d.mensaje)}${d.paso === 'respaldo' ? '\nNo se borró nada.' : ''}`);
    } finally {
      enProceso = false;
    }
  }

  async function ejecutarBorrado(chatId) {
    if (enProceso || borradoEnCurso()) {
      await enviar(chatId, 'Ya hay un borrado en curso.');
      return;
    }
    enProceso = true;
    try {
      await enviar(chatId, 'Haciendo el respaldo y borrando... (puede tardar un poco)');
      const resumen = await borrarTodo({ origen: 'telegram' });
      registro(`borrado terminado (${resumen.filas} filas, ${resumen.archivos} archivos)`);
      const conservadas = Object.keys(TABLAS_QUE_SE_CONSERVAN);
      await enviar(
        chatId,
        `<b>Listo: se borraron todos los datos.</b>\n${lineasDeResumen(resumen).map(l => esc(l)).join('\n')}` +
          (conservadas.length > 0 ? `\nSe conservan (no son datos tuyos): ${esc(conservadas.join(', '))}.` : '') +
          '\n\nSi te equivocaste, restaura el respaldo desde /mantenimiento → Restaurar respaldo.'
      );
    } catch (error) {
      const d = describirFalloBorrado(error);
      registro(`borrado fallido en el paso ${d.paso}`);
      await enviar(chatId, `${esc(d.mensaje)}${d.paso === 'respaldo' ? '\nNo se borró nada.' : ''}`);
    } finally {
      enProceso = false;
    }
  }

  // -------------------------------------------------------------------------
  // Restaurar un respaldo (desde /mantenimiento)
  // -------------------------------------------------------------------------

  async function iniciarRestauracion(chatId, messageId) {
    registro('restaurar: lista de respaldos abierta');
    let lista;
    try {
      lista = await listarRespaldosDeBorrado(5);
    } catch (error) {
      await editar(describirError(error, 'restaurar', 'la lista de respaldos').usuario, { chat_id: chatId, message_id: messageId });
      return;
    }
    if (lista.length === 0) {
      await editar('No hay respaldos de borrado para restaurar. Se crean solos antes de cada /borrartodo.', {
        chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [[{ text: 'Otra tarea', callback_data: 'mtl_x' }, ...botonCerrar()]] }
      });
      return;
    }
    await editar(
      '<b>Restaurar respaldo</b>\nLos 5 más recientes. Restaurar reemplaza los datos de ahora por los del respaldo (antes hace otro respaldo de lo actual).',
      {
        chat_id: chatId, message_id: messageId,
        reply_markup: {
          inline_keyboard: [
            ...lista.map(r => [{ text: `${etiquetaDeRespaldo(r.nombre)} · ${r.filas} filas, ${r.archivos} archivos`, callback_data: `rbk_${r.nombre}` }]),
            [{ text: 'Otra tarea', callback_data: 'mtl_x' }, ...botonCerrar()]
          ]
        }
      }
    );
  }

  async function ejecutarRestauracion(chatId, nombre) {
    if (enProceso || borradoEnCurso()) {
      await enviar(chatId, 'Hay otra operación en curso.');
      return;
    }
    enProceso = true;
    try {
      await enviar(chatId, 'Respaldando lo de ahora y restaurando... (puede tardar un poco)');
      const r = await restaurarRespaldo(nombre, { origen: 'telegram' });
      registro('restauración terminada');
      await enviar(
        chatId,
        `<b>Respaldo restaurado.</b>\nRestauré ${esc(etiquetaDeRespaldo(nombre))} (${r.restaurado.filas} filas, ${r.restaurado.archivos} archivos).\n` +
          `Lo que había antes quedó en ${esc(r.respaldoPrevio.ruta)}.\nSe cerraron las sesiones de la app: vuelve a entrar con un código.`
      );
    } catch (error) {
      registro(`restauración fallida en el paso ${error?.paso ?? 'restaurar'}`);
      const paso = error?.paso === 'respaldo' ? 'respaldo' : 'restaurar';
      await enviar(chatId, `${describirError(error, paso, error?.objeto ?? 'el respaldo', { registrar: true }).usuario}${paso === 'respaldo' ? '\nNo se tocó nada.' : ''}`);
    } finally {
      enProceso = false;
    }
  }

  // -------------------------------------------------------------------------
  // Texto y botones
  // -------------------------------------------------------------------------

  /** El código (y, al borrar, la frase) que se escribe en el chat. Devuelve true si el mensaje era para este flujo. */
  async function manejarTexto(msg) {
    const chatId = msg.chat.id;
    const estado = esperando.get(chatId);
    if (!estado || !msg.text) return false;
    if (Date.now() > estado.hasta) {
      esperando.delete(chatId);
      return false;
    }
    const texto = msg.text.trim();

    if (estado.etapa === 'codigo') {
      // Un código ya gastado o ajeno no debe quedar a la vista
      if (/^\d{6}$/.test(texto)) await borrarMensaje(chatId, msg.message_id);
      else {
        esperando.delete(chatId);
        descartarCodigoDeConfirmacion();
        registro('cancelado: se escribió otra cosa en vez del código');
        await enviar(chatId, 'Cancelé. No se tocó nada.');
        return true;
      }
      const v = verificarCodigoDeConfirmacion(texto, estado.accion);
      if (!v.ok) {
        registro(`código rechazado (${v.motivo})`);
        if (v.motivo === 'incorrecto') {
          await enviar(chatId, 'Ese código no es correcto. Prueba otra vez (o escribe otra cosa para cancelar).');
        } else {
          esperando.delete(chatId);
          await enviar(chatId, `${CAUSAS_CODIGO_CONFIRMACION[v.motivo]}. Empieza de nuevo.`);
        }
        return true;
      }
      const tipoBorrado = estado.accion === ACCION_BORRAR ? 'todo' : Object.entries(BORRADOS_PARCIALES).find(([, d]) => d.accion === estado.accion)?.[0];
      if (tipoBorrado) {
        estado.etapa = 'frase';
        estado.tipo = tipoBorrado;
        estado.hasta = Date.now() + ESPERA_FRASE_MS;
        const frase = tipoBorrado === 'todo' ? FRASE_BORRADO : BORRADOS_PARCIALES[tipoBorrado].frase;
        await enviar(chatId, `Código correcto. Para confirmar escribe exactamente: <b>${frase}</b>\nCualquier otra cosa cancela (2 minutos).`);
        return true;
      }
      esperando.delete(chatId);
      await ejecutarRestauracion(chatId, estado.accion.slice('restaurar:'.length));
      return true;
    }

    // etapa 'frase' (solo el borrado, total o parcial)
    esperando.delete(chatId);
    const tipoFrase = estado.tipo ?? 'todo';
    const correcta = tipoFrase === 'todo' ? fraseDeBorradoCorrecta(texto) : fraseDeBorradoParcialCorrecta(tipoFrase, texto);
    if (!correcta) {
      registro('cancelado: la frase no coincide');
      await enviar(chatId, 'No coincide. Cancelé el borrado; no se tocó nada.');
      return true;
    }
    if (esTipoParcial(tipoFrase)) await ejecutarBorradoParcial(chatId, tipoFrase);
    else await ejecutarBorrado(chatId);
    return true;
  }

  async function manejarCallback(cb, chatId, data) {
    const m = /^(bto|rbk|rby)_(.+)$/.exec(data);
    if (!m) return false;
    const messageId = cb.message.message_id;
    const [, tipo, valor] = m;
    await responderCallback(cb.id, {});

    if (tipo === 'bto') {
      if (valor === 'm' || valor === 'd') {
        const def = BORRADOS_PARCIALES[valor === 'm' ? 'movimientos' : 'datos'];
        await mandarCodigo(chatId, messageId, def.accion, `Código para ${def.titulo}`, limiteSolicitudesBorrado);
        return true;
      }
      if (valor !== 'c') return true;
      await mandarCodigo(chatId, messageId, ACCION_BORRAR, 'Código para BORRAR TODOS LOS DATOS', limiteSolicitudesBorrado);
      return true;
    }

    // El nombre del respaldo sale de una lista cerrada: se vuelve a comprobar con la lista real
    if (!esNombreRespaldoBorrado(valor)) {
      await editar('Ese respaldo no es válido.', { chat_id: chatId, message_id: messageId });
      return true;
    }
    if (tipo === 'rbk') {
      const r = (await listarRespaldosDeBorrado(5)).find(x => x.nombre === valor);
      if (!r) {
        await editar('Ese respaldo ya no está entre los 5 más recientes.', { chat_id: chatId, message_id: messageId });
        return true;
      }
      await editar(
        `<b>Restaurar ${esc(etiquetaDeRespaldo(r.nombre))}</b>\n${r.filas} filas y ${r.archivos} archivos.\n` +
          'Esto REEMPLAZA los datos de ahora por los del respaldo (se guarda antes un respaldo de lo actual) y cierra las sesiones de la app.\n\n' +
          'Si sigues, te mando un código de 6 dígitos para que lo escribas aquí.',
        {
          chat_id: chatId, message_id: messageId,
          reply_markup: { inline_keyboard: [[{ text: 'Continuar', callback_data: `rby_${r.nombre}` }, { text: 'Cancelar', callback_data: 'mtl_x' }]] }
        }
      );
      return true;
    }
    // rby: continuar la restauración
    await mandarCodigo(chatId, messageId, accionDe(valor), 'Código para RESTAURAR UN RESPALDO', limiteRestaurar);
    return true;
  }

  /** Lo que se ve en /cancelar: abandona el flujo abierto */
  async function cancelarFlujo(chatId) {
    if (!esperando.delete(chatId)) return 0;
    descartarCodigoDeConfirmacion();
    registro('flujo cancelado por el usuario');
    return 1;
  }

  function configurarComandos() {
    for (const [comando, tipo] of [['borrarmovimientos', 'movimientos'], ['borrardatos', 'datos']]) {
      bot.onText(new RegExp(`^\\/${comando}(?:@\\w+)?\\s*$`, 'i'), async (msg) => {
        const chatId = msg.chat.id;
        if (!esChatAutorizado(chatId)) {
          await enviar(chatId, 'No estás autorizado para usar este bot.');
          return;
        }
        try {
          await pedirBorradoParcial(chatId, tipo);
        } catch (error) {
          await enviar(chatId, describirError(error, 'borrar_todo', 'los datos', { registrar: true }).usuario);
        }
      });
    }

    bot.onText(/^\/borrartodo(?:@\w+)?\s*$/i, async (msg) => {
      const chatId = msg.chat.id;
      if (!esChatAutorizado(chatId)) {
        await enviar(chatId, 'No estás autorizado para usar este bot.');
        return;
      }
      try {
        await pedirBorrado(chatId);
      } catch (error) {
        await enviar(chatId, describirError(error, 'borrar_todo', 'los datos', { registrar: true }).usuario);
      }
    });
  }

  return { configurarComandos, manejarTexto, manejarCallback, cancelarFlujo, iniciarRestauracion, pedirBorrado };
}
