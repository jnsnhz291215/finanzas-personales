/**
 * Rutas de sistema de la API (exigen token):
 *   POST /sistema/borrado/solicitar   manda por Telegram un código de 6 dígitos (distinto al del login) para confirmar el borrado total
 *   POST /sistema/borrado/confirmar   { codigo, confirmacion: "BORRAR TODO" } -> hace el respaldo, borra todo y responde el resumen
 *
 * Cada intento y su resultado quedan en el registro de errores del bot (bufferErrores) sin datos sensibles: ni el código ni el contenido borrado.
 */

import express from 'express';
import { responderError, ruta } from './errores.js';
import { crearLimitador } from './limite.js';
import {
  emitirCodigoDeConfirmacion, descartarCodigoDeConfirmacion, verificarCodigoDeConfirmacion, limiteSolicitudesBorrado, ACCION_BORRAR, CAUSAS_CODIGO_CONFIRMACION
} from '../codigosBorrado.js';
import { borrarTodo, borradoEnCurso, describirFalloBorrado, fraseDeBorradoCorrecta, FRASE_BORRADO } from '../borradoTotal.js';
import { CODIGO_SEGUNDOS } from './tokens.js';

const registro = (texto) => console.error(`[borrado/api] ${texto}`);

export const AVISO_CODIGO_BORRADO =
  '<b>⚠ Código para BORRAR TODOS LOS DATOS</b>\n' +
  'Se pidió desde la app. Borra movimientos, cuentas, cuotas, deudas, archivos y más (antes hace un respaldo).\n' +
  'Código: <b>{codigo}</b> — vale 5 minutos y se usa una sola vez.\n' +
  'Si no lo pediste tú, ignóralo y revisa /sesiones.';

export function rutasSistema(deps) {
  const router = express.Router();
  const limiteConfirmar = crearLimitador({ max: 5, ventanaMs: 15 * 60 * 1000 });

  router.post('/borrado/solicitar', ruta(async (_req, res) => {
    const l = limiteSolicitudesBorrado.intentar('borrado');
    if (!l.ok) {
      registro('solicitud rechazada por límite (3 por hora)');
      res.set('Retry-After', String(l.reintentarEnSeg));
      return responderError(res, 429, 'codigo', `Ya pediste 3 códigos en la última hora: espera ${Math.ceil(l.reintentarEnSeg / 60)} minuto(s)`);
    }
    const codigo = emitirCodigoDeConfirmacion(ACCION_BORRAR);
    const enviado = await deps.enviarAlChat(AVISO_CODIGO_BORRADO.replace('{codigo}', codigo));
    if (!enviado) {
      descartarCodigoDeConfirmacion();
      registro('solicitud fallida: el bot de Telegram no está disponible');
      return responderError(res, 503, 'telegram', 'No pude mandar el código: el bot de Telegram no está disponible');
    }
    setTimeout(() => deps.borrarMensaje(enviado.chatId, enviado.messageId), (CODIGO_SEGUNDOS + 60) * 1000).unref?.();
    registro('código solicitado y enviado por Telegram');
    res.json({ ok: true, expira_en_seg: CODIGO_SEGUNDOS, mensaje: 'Te mandé un código de 6 dígitos por Telegram. Es distinto al del login.' });
  }));

  router.post('/borrado/confirmar', limiteConfirmar.middleware('codigo'), ruta(async (req, res) => {
    if (!fraseDeBorradoCorrecta(req.body?.confirmacion)) {
      registro('confirmación rechazada: la frase no coincide');
      return responderError(res, 400, 'confirmacion', `Escribe exactamente «${FRASE_BORRADO}» para confirmar`);
    }
    if (borradoEnCurso()) return responderError(res, 409, 'borrado', 'Ya hay un borrado en curso');
    const v = verificarCodigoDeConfirmacion(req.body?.codigo, ACCION_BORRAR);
    if (!v.ok) {
      registro(`confirmación rechazada: código ${v.motivo}`);
      return responderError(res, 401, 'codigo', CAUSAS_CODIGO_CONFIRMACION[v.motivo]);
    }
    try {
      const resumen = await borrarTodo({ origen: 'app' });
      registro(`borrado terminado (${resumen.filas} filas, ${resumen.archivos} archivos)`);
      res.json({ ok: true, ...resumen });
    } catch (error) {
      const d = describirFalloBorrado(error);
      registro(`borrado fallido en el paso ${d.paso}`);
      responderError(res, error?.estado ?? 500, d.paso, d.paso === 'respaldo' ? `${d.causa} No se borró nada.` : d.causa);
    }
  }));

  return router;
}
