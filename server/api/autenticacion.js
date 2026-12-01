/**
 * Autenticación de la API: login sin contraseña con un código de 6 dígitos que llega por el bot de Telegram solo al chat autorizado.
 *
 *   POST /auth/solicitar-codigo   genera el código (6 dígitos, 5 minutos, un solo uso) y lo manda por el bot
 *   POST /auth/verificar          { codigo, dispositivo? } -> access token (15 min) + refresh token (30 días, se guarda hasheado)
 *   POST /auth/refrescar          { refresh_token } -> access token nuevo y refresh token nuevo (el anterior deja de servir)
 *   POST /auth/salir              cierra la sesión (con el access token o con el refresh token)
 *
 * exigirToken protege el resto de la API: valida la firma y la vigencia del access token y que la sesión siga abierta (así cerrar una sesión
 * desde Telegram con /sesiones corta el acceso de inmediato).
 */

import express from 'express';
import { responderError, ruta } from './errores.js';
import { crearLimitador } from './limite.js';
import { enmascararTexto } from './mascara.js';
import { normalizarIp } from './red.js';
import {
  secretoConfigurado, firmarJwt, verificarJwt, generarRefreshToken, hashToken, ACCESS_SEGUNDOS, REFRESH_SEGUNDOS, CODIGO_SEGUNDOS
} from './tokens.js';
import {
  emitirCodigo, descartarCodigo, verificarCodigo, crearSesion, sesionPorRefresh, sesionVigente, rotarRefresh, obtenerSesion, tocarSesion, revocarSesion
} from './sesiones.js';

const CAUSAS_CODIGO = {
  sin_codigo: 'No hay un código pendiente: pide uno nuevo con /auth/solicitar-codigo',
  vencido: 'El código venció: pide uno nuevo',
  incorrecto: 'El código no es correcto',
  agotado: 'Demasiados intentos con ese código: pide uno nuevo'
};

/** Sin APP_JWT_SECRET (o muy corto) la API responde 503 con un mensaje claro; el bot sigue funcionando */
export function exigirConfiguracion(env = process.env) {
  return (req, res, next) => {
    const s = secretoConfigurado(env);
    if (!s.ok) return responderError(res, 503, 'configuracion', s.causa);
    req.secretoApp = s.secreto;
    next();
  };
}

/** Middleware: exige un access token válido y una sesión abierta. Deja la sesión en req.sesion. */
export function exigirToken() {
  return ruta(async (req, res, next) => {
    const cabecera = String(req.headers.authorization ?? '');
    const m = /^Bearer\s+(\S+)$/i.exec(cabecera);
    if (!m) return responderError(res, 401, 'token', 'Falta el token de acceso (Authorization: Bearer ...)');
    const v = verificarJwt(m[1], req.secretoApp);
    if (!v.ok) {
      return responderError(res, 401, 'token', v.motivo === 'expirado' ? 'El token venció: usa /auth/refrescar' : 'El token no es válido');
    }
    const sesion = await obtenerSesion(Number(v.payload.sid));
    if (!sesionVigente(sesion)) return responderError(res, 401, 'sesion', 'La sesión se cerró o venció: pide un código nuevo');
    await tocarSesion(sesion);
    req.sesion = sesion;
    next();
  });
}

const nombreDispositivo = (req) => {
  const dicho = typeof req.body?.dispositivo === 'string' ? req.body.dispositivo : '';
  const nombre = (dicho || String(req.headers['user-agent'] ?? '')).replace(/\s+/g, ' ').trim().slice(0, 80);
  return enmascararTexto(nombre) || 'App sin nombre';
};

/**
 * `deps`: { enviarAlChat(texto) -> { chatId, messageId } | null, borrarMensaje(chatId, messageId), chatAutorizado() -> number | null }
 */
export function crearRouterAuth(deps) {
  const router = express.Router();
  // 5 intentos cada 15 minutos por IP, contados aparte para pedir códigos y para verificarlos
  const limiteSolicitar = crearLimitador({ max: 5, ventanaMs: 15 * 60 * 1000 });
  const limiteVerificar = crearLimitador({ max: 5, ventanaMs: 15 * 60 * 1000 });
  const limiteRefresco = crearLimitador({ max: 30, ventanaMs: 15 * 60 * 1000 });

  const tokensDe = (secreto, sesionId, refreshToken) => ({
    access_token: firmarJwt({ sub: 'app', sid: sesionId }, secreto, ACCESS_SEGUNDOS),
    refresh_token: refreshToken,
    token_type: 'Bearer',
    expira_en_seg: ACCESS_SEGUNDOS,
    refresh_expira_en_seg: REFRESH_SEGUNDOS
  });

  router.post('/solicitar-codigo', limiteSolicitar.middleware('auth'), ruta(async (req, res) => {
    const codigo = emitirCodigo();
    const enviado = await deps.enviarAlChat(
      `Código de acceso de la app: <b>${codigo}</b>\nVale 5 minutos y se usa una sola vez. Si no lo pediste tú, ignóralo y revisa /sesiones.`
    );
    if (!enviado) {
      descartarCodigo();
      return responderError(res, 503, 'telegram', 'No pude mandar el código: el bot de Telegram no está disponible');
    }
    // El mensaje con el código se borra solo un minuto después de que vence
    setTimeout(() => deps.borrarMensaje(enviado.chatId, enviado.messageId), (CODIGO_SEGUNDOS + 60) * 1000).unref?.();
    res.json({ ok: true, expira_en_seg: CODIGO_SEGUNDOS, mensaje: 'Te mandé un código de 6 dígitos por Telegram' });
  }));

  router.post('/verificar', limiteVerificar.middleware('auth'), ruta(async (req, res) => {
    const v = verificarCodigo(req.body?.codigo);
    if (!v.ok) return responderError(res, 401, 'codigo', CAUSAS_CODIGO[v.motivo]);
    const chatId = deps.chatAutorizado();
    if (!chatId) return responderError(res, 503, 'telegram', 'No hay un chat de Telegram autorizado en el servidor');
    const refresh = generarRefreshToken();
    const sesion = await crearSesion({ chatId, dispositivo: nombreDispositivo(req), ip: normalizarIp(req.socket?.remoteAddress), refreshHash: hashToken(refresh) });
    res.json({ ...tokensDe(req.secretoApp, sesion.id, refresh), sesion_id: sesion.id });
  }));

  router.post('/refrescar', limiteRefresco.middleware('auth'), ruta(async (req, res) => {
    const sesion = await sesionPorRefresh(req.body?.refresh_token);
    if (!sesionVigente(sesion)) return responderError(res, 401, 'sesion', 'La sesión se cerró o venció: pide un código nuevo');
    const nuevo = generarRefreshToken();
    await rotarRefresh(sesion.id, hashToken(nuevo));
    res.json(tokensDe(req.secretoApp, sesion.id, nuevo));
  }));

  router.post('/salir', ruta(async (req, res) => {
    let sesion = null;
    const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ''));
    if (m) {
      const v = verificarJwt(m[1], req.secretoApp);
      if (v.ok) sesion = await obtenerSesion(Number(v.payload.sid));
    }
    if (!sesion && req.body?.refresh_token) sesion = await sesionPorRefresh(req.body.refresh_token);
    if (!sesion) return responderError(res, 401, 'sesion', 'No encontré la sesión: manda el access token o el refresh token');
    await revocarSesion(sesion.id);
    res.json({ ok: true, mensaje: 'Sesión cerrada' });
  }));

  return router;
}
