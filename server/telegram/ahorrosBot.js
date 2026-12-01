/**
 * Ahorros en Telegram: una captura con «ahorro», «mercado pago» o «mp» se lee con las reglas de Mercado Pago y se confirma
 * con botones. /ahorros muestra saldo, variación y la fecha de la última captura. Si pasan más de 30 días sin captura, avisa una vez.
 *
 * Botones (prefijo ah): ahg_<k> guardar · ahx_<k> cancelar · ahc_<k> crear el pago por partes · ahp_<k> tratar la cuota como gasto.
 * Las preguntas de traspaso usan los botones de /pendientes (Sí es el mismo, No son distintos, Cerrar).
 */

import path from 'node:path';
import { botonCerrar } from './cerrar.js';
import { describirError } from './errores.js';
import { normalizar } from './cuentas.js';
import { formatearFechaCL } from './fechas.js';
import { tecladoMovimiento } from './cargasBot.js';
import { previsualizarCaptura, confirmarCaptura, resumenAhorros, fechaUltimaCaptura, recordarCapturaSiToca } from '../ahorros.js';
import { alDetectarTraspasos } from '../traspasos.js';

const EXTENSIONES = ['.jpg', '.jpeg', '.png'];
const VIDA_MS = 30 * 60 * 1000;

const dinero = (n) => `$${Math.round(Number(n)).toLocaleString('es-CL')}`;

/** true si el texto pide procesar la captura como Mercado Pago y no como sueldo o abono. */
export function esCaptionAhorro(caption) {
  const t = normalizar(caption ?? '');
  if (!t || /\b(sueldo|liquidacion|abono)\b/.test(t)) return false;
  return /\b(ahorro|mercado pago|mp)\b/.test(t);
}

function textoPreview(p) {
  const lineas = ['<b>Captura de Mercado Pago</b>', `Tipo: ${p.tipo === 'reserva' ? 'saldo de la reserva' : p.tipo === 'movimientos' ? 'movimientos' : 'no reconocida'}`];
  if (p.saldo_reserva !== null && p.saldo_reserva !== undefined) lineas.push(`Saldo de la reserva: ${dinero(p.saldo_reserva)}`);
  for (const s of p.saldos_dia ?? []) lineas.push(`${s.etiqueta === 'disponible' ? 'Disponible' : 'Saldo del día'} ${formatearFechaCL(s.fecha)}: ${dinero(s.saldo)}`);
  const filas = (p.filas ?? []).filter((f) => !f.duplicada).slice(0, 12);
  for (const f of filas) {
    const signo = Number(f.monto) < 0 ? '-' : '+';
    lineas.push(`${f.segura ? '' : '· dudo · '}${escapar(f.nombre) || 'sin nombre'} — ${f.etiqueta || 'sin clasificar'} ${signo}${dinero(Math.abs(Number(f.monto) || 0))}`);
  }
  if ((p.filas ?? []).length > 12) lineas.push(`…y ${(p.filas.length - 12)} más`);
  if (p.duplicadas) lineas.push(`${p.duplicadas} fila(s) repetida(s): no las vuelvo a guardar.`);
  if (p.inseguras) lineas.push(`${p.inseguras} fila(s) quedan en espera para confirmar con /pendientes.`);
  if (p.cuota_nueva) lineas.push('Hay un pago de cuota de Mercado Pago y todavía no existe ese pago por partes.');
  lineas.push('¿Lo guardo?');
  return lineas.join('\n');
}

function escapar(t) {
  return String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function crearAhorrosBot(ctx) {
  const { bot, enviar, editar, responderCallback, esc, esChatAutorizado, descargarBuffer, chatId: chatPrincipal } = ctx;
  const borradores = new Map();
  let seq = 0;

  function guardar(chatId, datos) {
    const k = `${Date.now().toString(36)}${(seq += 1).toString(36)}`.slice(-10);
    borradores.set(k, { ...datos, chatId, hasta: Date.now() + VIDA_MS });
    setTimeout(() => borradores.delete(k), VIDA_MS).unref?.();
    return k;
  }

  function vigente(k, chatId) {
    const b = borradores.get(k);
    if (!b || b.chatId !== chatId || b.hasta < Date.now()) return null;
    return b;
  }

  async function manejarEnvio(msg) {
    if (!esCaptionAhorro(msg.caption) || !(msg.photo || msg.document)) return false;
    const chatId = msg.chat.id;
    const nombre = msg.photo ? 'captura.jpg' : path.basename(msg.document.file_name || 'captura.jpg');
    const ext = msg.photo ? '.jpg' : path.extname(nombre).toLowerCase();
    if (!EXTENSIONES.includes(ext)) {
      await enviar(chatId, 'Para el ahorro mando una imagen (jpg o png).');
      return true;
    }
    try {
      const fileId = msg.photo ? msg.photo[msg.photo.length - 1].file_id : msg.document.file_id;
      const buffer = await descargarBuffer(fileId);
      const preview = await previsualizarCaptura({ buffer, ext });
      const k = guardar(chatId, { buffer, ext, nombre, preview });
      await enviar(chatId, textoPreview(preview), {
        reply_markup: { inline_keyboard: [[{ text: 'Guardar', callback_data: `ahg_${k}` }, { text: 'Cancelar', callback_data: `ahx_${k}` }], botonCerrar()] }
      });
    } catch (error) {
      await enviar(chatId, `${describirError(error, 'leer', 'la captura').usuario} No guardé nada.`);
    }
    return true;
  }

  async function guardarCaptura(chatId, messageId, k, decision = {}) {
    const b = vigente(k, chatId);
    if (!b) {
      await editar('Esa captura ya venció. Mándala de nuevo.', { chat_id: chatId, message_id: messageId });
      return;
    }
    if (b.preview?.cuota_nueva && decision.crear_cuota === undefined) {
      await editar(`${textoPreview(b.preview)}\n\n¿Creo el pago por partes de Mercado Pago?`, {
        chat_id: chatId, message_id: messageId,
        reply_markup: { inline_keyboard: [[{ text: 'Crear el pago por partes', callback_data: `ahc_${k}` }, { text: 'Es un gasto', callback_data: `ahp_${k}` }], botonCerrar()] }
      });
      return;
    }
    const r = await confirmarCaptura({ buffer: b.buffer, ext: b.ext, nombre: b.nombre }, { decision });
    borradores.delete(k);
    const extra = r.en_espera ? ` ${r.en_espera} quedaron en espera: revísalas con /pendientes.` : '';
    await editar(`Listo. Guardé ${r.guardadas ?? 0} movimiento(s).${r.duplicadas ? ` ${r.duplicadas} ya estaban.` : ''}${extra}`, {
      chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [botonCerrar()] }
    });
  }

  async function responder(chatId) {
    const r = await resumenAhorros();
    const ultima = await fechaUltimaCaptura();
    const saldo = r.sin_datos ? 'sin datos' : dinero(r.saldo);
    const variacion = r.variacion === null ? 'sin datos' : dinero(r.variacion);
    const desde = r.historial_desde ? formatearFechaCL(r.historial_desde) : 'sin fecha';
    await enviar(chatId,
      `<b>Ahorros</b>\nSaldo: ${saldo}\nVariación del mes: ${variacion}\nHistorial desde ${desde}\nÚltima captura: ${ultima ? formatearFechaCL(ultima) : 'todavía no hay'}\n\nManda una captura con el texto «ahorro», «mercado pago» o «mp».`,
      { reply_markup: { inline_keyboard: [botonCerrar()] } }
    );
  }

  async function preguntarTraspasos() {
    const chatId = chatPrincipal?.();
    if (!chatId) return;
    const { query } = await import('../db.js');
    const [filas] = await query(
      `SELECT * FROM movimientos_en_espera
       WHERE estado = 'pendiente' AND motivo_codigo IN ('posible_traspaso', 'traspaso_sin_par') AND preguntado = 0
       ORDER BY id LIMIT 5`
    );
    for (const f of filas) {
      let datos = {};
      try { datos = JSON.parse(f.datos || '{}'); } catch { datos = {}; }
      if (datos.avisado) continue;
      datos.avisado = true;
      await query('UPDATE movimientos_en_espera SET datos = ? WHERE id = ?', [JSON.stringify(datos), f.id]);
      const m = { id: f.id, motivo_codigo: f.motivo_codigo, carga_id: f.carga_id, compra_cuota_id: null };
      const texto = f.motivo_codigo === 'traspaso_sin_par'
        ? `Hay un movimiento del ${formatearFechaCL(f.fecha)} por ${dinero(f.monto)} que sigue sin calzar con otra cuenta tuya.\n${esc(f.descripcion || '')}`
        : `Posible traspaso entre tus cuentas\n${formatearFechaCL(f.fecha)} · ${dinero(f.monto)}\n${esc(f.descripcion || '')}\n¿Es el mismo movimiento?`;
      await enviar(chatId, texto, { reply_markup: { inline_keyboard: tecladoMovimiento(m, f.carga_id) } });
    }
  }

  async function tic() {
    const chatId = chatPrincipal?.();
    if (!chatId) return;
    const aviso = await recordarCapturaSiToca();
    if (aviso) {
      const cuando = aviso.ultima ? `La última es del ${formatearFechaCL(aviso.ultima)}.` : 'Todavía no hay ninguna.';
      await enviar(chatId, `Hace más de 30 días que no subes una captura de Mercado Pago. ${cuando} Mándala con el texto «ahorro».`, {
        reply_markup: { inline_keyboard: [botonCerrar()] }
      });
    }
    await preguntarTraspasos();
  }

  function configurarComandos() {
    bot.onText(/^\/ahorros(?:@\w+)?\s*$/i, async (msg) => {
      if (!esChatAutorizado(msg.chat.id)) {
        await enviar(msg.chat.id, 'No estás autorizado para usar este bot.');
        return;
      }
      try {
        await responder(msg.chat.id);
      } catch (error) {
        await enviar(msg.chat.id, describirError(error, 'consultar', 'los ahorros').usuario);
      }
    });
  }

  async function manejarCallback(cb, chatId, data) {
    const m = /^ah([gxcp])_(.+)$/.exec(data);
    if (!m) return false;
    if (!esChatAutorizado(chatId)) {
      await responderCallback(cb.id, { text: 'No autorizado' });
      return true;
    }
    const messageId = cb.message.message_id;
    const [, tipo, k] = m;
    await responderCallback(cb.id, {});
    try {
      if (tipo === 'x') {
        borradores.delete(k);
        await editar('Cancelado: no guardé la captura.', { chat_id: chatId, message_id: messageId });
        return true;
      }
      if (tipo === 'g') {
        await guardarCaptura(chatId, messageId, k, {});
        return true;
      }
      if (tipo === 'p') {
        await guardarCaptura(chatId, messageId, k, { crear_cuota: false });
        return true;
      }
      const b = vigente(k, chatId);
      if (!b) {
        await editar('Esa captura ya venció. Mándala de nuevo.', { chat_id: chatId, message_id: messageId });
        return true;
      }
      b.esperandoCuotas = true;
      await editar('¿Cuántas cuotas faltan, contando este pago? Escribe el número.', { chat_id: chatId, message_id: messageId });
    } catch (error) {
      await editar(describirError(error, 'guardar', 'la captura').usuario, { chat_id: chatId, message_id: messageId });
    }
    return true;
  }

  async function manejarTexto(msg) {
    const chatId = msg.chat.id;
    const pendiente = [...borradores.entries()].find(([, b]) => b.chatId === chatId && b.esperandoCuotas && b.hasta >= Date.now());
    if (!pendiente || !msg.text) return false;
    const [k, b] = pendiente;
    const numero = Number(String(msg.text).replace(/[^\d]/g, ''));
    if (!Number.isInteger(numero) || numero < 1 || numero > 120) {
      await enviar(chatId, 'Escribe cuántas cuotas faltan, contando este pago (un número entre 1 y 120).');
      return true;
    }
    b.esperandoCuotas = false;
    try {
      const r = await confirmarCaptura({ buffer: b.buffer, ext: b.ext, nombre: b.nombre }, { decision: { crear_cuota: true, cuotas_faltan: numero } });
      borradores.delete(k);
      await enviar(chatId, `Listo: creé el pago por partes y guardé la captura (${r.guardadas ?? 0} movimiento(s)).`);
    } catch (error) {
      await enviar(chatId, describirError(error, 'guardar', 'la captura').usuario);
    }
    return true;
  }

  function iniciar() {
    alDetectarTraspasos(() => preguntarTraspasos());
    const temporizador = setInterval(() => tic().catch((error) => console.error('Error en el aviso de ahorros:', error.code ?? error.name)), 10 * 60 * 1000);
    temporizador.unref?.();
    tic().catch(() => {});
  }

  return { configurarComandos, manejarEnvio, manejarCallback, manejarTexto, iniciar, responder };
}

