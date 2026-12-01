/**
 * /cuentas: tus cuentas y tarjetas agrupadas por origen (Manual: las creaste tú; Automático: las creó una cartola), cada tarjeta bajo su cuenta y las
 * sueltas aparte. Debajo, un botón por tarjeta para vincularla a una cuenta, cambiarla o desvincularla, y Cerrar. «Ver detalle» abre la vista
 * completa de siempre (vistaCuentasBot.js: titulares, cuotas y totales).
 *
 * La lógica de datos es la misma de la API (cuentasTarjetas.js). Vincular nunca borra nada.
 *
 * Botones (prefijo ct): ctt_<tarjeta> elegir cuenta · ctc_<tarjeta>_<cuenta> vincular · ctd_<tarjeta> desvincular · ctl_x volver a la lista ·
 * ctv_x ver el detalle completo.
 */

import { botonCerrar } from './cerrar.js';
import { describirError } from './errores.js';
import { ETIQUETAS_TIPO_DB } from './cuentas.js';
import { listarFilas, agruparCuentas, obtenerFila, vincular, desvincular, esTarjeta, marcarPrincipal, puedeSerPrincipal } from '../cuentasTarjetas.js';

const LIMITE_TEXTO = 3800;
const MAX_TARJETAS_CON_BOTON = 24;

const TITULO_ORIGEN = { manual: 'Manual', automatico: 'Automático' };
const NOTA_ORIGEN = {
  manual: 'las creaste tú',
  automatico: 'las creó una cartola: se pueden renombrar, vincular y desactivar'
};

const digitos = (c) => (c.ultimos4 ? ` ****${c.ultimos4}` : '');

/** Una línea de tarjeta: nombre, tipo, últimos 4, titular y si está sola */
function lineaTarjeta(t, esc, prefijo) {
  const partes = [`<b>${esc(t.nombre)}</b>${digitos(t)}`, esc(ETIQUETAS_TIPO_DB[t.tipo] ?? t.tipo)];
  if (t.banco) partes.push(esc(t.banco));
  if (t.titular) partes.push(`titular ${esc(t.titular)}`);
  return `${prefijo}${partes.join(' · ')}`;
}

/**
 * El texto de la lista. `agrupado` es el de agruparCuentas(). Funciones puras: sin base de datos.
 * Devuelve { texto, tarjetas: [tarjetas en el orden en que salen] }.
 */
export function formatearCuentasAgrupadas(agrupado, esc = (t) => t) {
  const partes = ['<b>Cuentas y tarjetas</b>'];
  const tarjetas = [];
  let hay = false;

  for (const origen of ['manual', 'automatico']) {
    const g = agrupado[origen];
    if (!g || (g.cuentas.length === 0 && g.sin_cuenta.length === 0)) continue;
    hay = true;
    const lineas = [`<b>${TITULO_ORIGEN[origen]}</b> (${NOTA_ORIGEN[origen]})`];
    for (const c of g.cuentas) {
      const datos = [ETIQUETAS_TIPO_DB[c.tipo] ?? c.tipo, c.banco ? esc(c.banco) : null, c.titular ? `titular ${esc(c.titular)}` : null].filter(Boolean);
      lineas.push(`• <b>${esc(c.nombre)}</b>${digitos(c)}${c.es_principal ? ' · principal' : ''} · ${datos.join(' · ')}`);
      for (const t of c.tarjetas) {
        lineas.push(lineaTarjeta(t, esc, '    └ '));
        tarjetas.push(t);
      }
      if (c.tarjetas.length === 0 && c.tipo !== 'efectivo') lineas.push('    └ <i>sin tarjetas</i>');
    }
    if (g.sin_cuenta.length > 0) {
      lineas.push('<i>Sin cuenta:</i>');
      for (const t of g.sin_cuenta) {
        const de = t.cuenta_vinculada ? ` (vinculada a ${esc(t.cuenta_vinculada.nombre)}, de origen ${TITULO_ORIGEN[t.cuenta_vinculada.origen].toLowerCase()})` : '';
        lineas.push(`${lineaTarjeta(t, esc, '• ')}${de}`);
        tarjetas.push(t);
      }
    }
    partes.push(lineas.join('\n'));
  }
  if (!hay) partes.push('Todavía no tienes cuentas ni tarjetas. Crea una con /savecard o desde la app.');
  else partes.push('Toca una tarjeta para vincularla a una cuenta o desvincularla.');

  let texto = partes.join('\n\n');
  if (texto.length > LIMITE_TEXTO) texto = `${texto.slice(0, LIMITE_TEXTO - 40)}\n…(hay más: míralas en la app)`;
  return { texto, tarjetas };
}

/** El teclado de la lista: por cada tarjeta, Vincular o Desvincular; por cada cuenta que puede serlo, Marcar como principal; y al final Ver detalle y Cerrar */
export function tecladoDeLista(tarjetas, cuentas = []) {
  const filas = [];
  for (const c of cuentas.filter((x) => puedeSerPrincipal(x.tipo) && !x.es_principal).slice(0, 12)) {
    filas.push([{ text: `Marcar como principal: ${c.nombre}`.slice(0, 40), callback_data: `ctp_${c.id}` }]);
  }
  for (const t of tarjetas.slice(0, MAX_TARJETAS_CON_BOTON)) {
    const etiqueta = `${t.nombre}${digitos(t)}`.slice(0, 26);
    if (t.cuenta_vinculada_id) {
      filas.push([
        { text: `Cambiar: ${etiqueta}`.slice(0, 40), callback_data: `ctt_${t.id}` },
        { text: 'Desvincular', callback_data: `ctd_${t.id}` }
      ]);
    } else {
      filas.push([{ text: `Vincular: ${etiqueta}`.slice(0, 40), callback_data: `ctt_${t.id}` }]);
    }
  }
  filas.push([{ text: 'Ver detalle completo', callback_data: 'ctv_x' }, ...botonCerrar()]);
  return filas;
}

export function crearCuentasTarjetas(ctx) {
  const { enviar, editar, responderCallback, esc, esChatAutorizado } = ctx;

  async function armarLista() {
    const { agrupado } = agruparCuentas(await listarFilas());
    const { texto, tarjetas } = formatearCuentasAgrupadas(agrupado, esc);
    const cuentas = ['manual', 'automatico'].flatMap((o) => agrupado[o]?.cuentas ?? []);
    return { texto, teclado: tecladoDeLista(tarjetas, cuentas), agrupado };
  }

  /** /cuentas: la lista en un mensaje nuevo */
  async function responder(chatId) {
    try {
      const { texto, teclado } = await armarLista();
      await enviar(chatId, texto, { reply_markup: { inline_keyboard: teclado } });
    } catch (error) {
      await enviar(chatId, describirError(error, 'consultar', 'las cuentas').usuario);
    }
    return true;
  }

  /** La lista de nuevo, editando el mensaje donde se tocó el botón */
  async function mostrarLista(chatId, messageId, aviso = null) {
    const { texto, teclado } = await armarLista();
    const cuerpo = aviso ? `${esc(aviso)}\n\n${texto}` : texto;
    await editar(cuerpo, { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: teclado } });
  }

  async function elegirCuenta(chatId, messageId, tarjetaId) {
    const tarjeta = await obtenerFila(tarjetaId);
    if (!tarjeta || !esTarjeta(tarjeta.tipo)) {
      await mostrarLista(chatId, messageId, 'Esa tarjeta ya no existe.');
      return;
    }
    const cuentas = (await listarFilas()).filter(c => !esTarjeta(c.tipo) && Number(c.activa) === 1);
    if (cuentas.length === 0) {
      await mostrarLista(chatId, messageId, 'No tienes cuentas a las que vincularla. Crea una con /savecard o desde la app.');
      return;
    }
    const nombre = `${tarjeta.nombre_mostrar || tarjeta.nombre}${tarjeta.ultimos4 ? ` ****${tarjeta.ultimos4}` : ''}`;
    await editar(`<b>${esc(nombre)}</b>\n¿A qué cuenta la vinculo?`, {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: {
        inline_keyboard: [
          ...cuentas.slice(0, 30).map(c => [{
            text: `${c.nombre_mostrar || c.nombre}${c.ultimos4_cuenta ? ` ****${c.ultimos4_cuenta}` : ''} · ${c.origen === 'automatico' ? 'auto' : 'manual'}`.slice(0, 48),
            callback_data: `ctc_${tarjeta.id}_${c.id}`
          }]),
          [{ text: 'Volver', callback_data: 'ctl_x' }, ...botonCerrar()]
        ]
      }
    });
  }

  async function manejarCallback(cb, chatId, data) {
    const m = /^ct([tcdlvp])_(.+)$/.exec(data);
    if (!m) return false;
    if (!esChatAutorizado(chatId)) {
      await responderCallback(cb.id, { text: 'No autorizado' });
      return true;
    }
    const messageId = cb.message.message_id;
    const [, tipo, resto] = m;
    await responderCallback(cb.id, {});
    try {
      if (tipo === 'l') {
        await mostrarLista(chatId, messageId);
        return true;
      }
      if (tipo === 'v') {
        await ctx.verDetalle?.(chatId);
        return true;
      }
      if (tipo === 't') {
        await elegirCuenta(chatId, messageId, Number(resto));
        return true;
      }
      if (tipo === 'p') {
        const cuenta = await marcarPrincipal(Number(resto), true);
        await mostrarLista(chatId, messageId, `Listo: ${cuenta.nombre_mostrar || cuenta.nombre} es tu cuenta principal.`);
        return true;
      }
      if (tipo === 'd') {
        const tarjeta = await desvincular(Number(resto));
        await mostrarLista(chatId, messageId, `Listo: ${tarjeta.nombre_mostrar || tarjeta.nombre} quedó sin cuenta.`);
        return true;
      }
      // ctc_<tarjeta>_<cuenta>
      const [tarjetaId, cuentaId] = resto.split('_').map(Number);
      const tarjeta = await vincular(tarjetaId, cuentaId);
      const cuenta = await obtenerFila(cuentaId);
      await mostrarLista(chatId, messageId, `Listo: ${tarjeta.nombre_mostrar || tarjeta.nombre} quedó vinculada a ${cuenta?.nombre_mostrar || cuenta?.nombre}.`);
    } catch (error) {
      const causa = error?.esValidacion ? error.message : describirError(error, 'vincular', 'la tarjeta').causa;
      await editar(`No pude vincular: ${esc(causa)}.`, {
        chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [[{ text: 'Volver', callback_data: 'ctl_x' }, ...botonCerrar()]] }
      });
    }
    return true;
  }

  return { responder, manejarCallback };
}
