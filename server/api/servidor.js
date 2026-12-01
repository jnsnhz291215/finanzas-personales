/**
 * Servidor HTTP de la API (/api/v1) para la app. Es un Express aparte del de la web antigua (WEB_HABILITADA): solo sirve /api/v1, nada de la web.
 *
 * También sirve la app Flutter ya compilada (app/build/web) en `/`, bajo el mismo origen que la API: así la app web no necesita CORS ni API_BASE.
 * Los archivos estáticos pasan por la misma restricción de red que /api/v1. Si la app todavía no está compilada, `/` explica que hay que usar /update.
 *
 *  - API_HABILITADA=true la enciende; sin ella no hay puerto ni Express y el bot funciona igual.
 *  - API_HOST (por defecto 127.0.0.1) y API_PORT (por defecto 3010). Para usarla desde otro equipo de la red local o por Tailscale hay que
 *    escuchar en una dirección alcanzable (0.0.0.0, o la IP del equipo): la restricción de red de /api/v1 (APP_REDES_PERMITIDAS) decide quién
 *    entra, y todo lo que traiga cf-connecting-ip (el túnel de Cloudflare) se rechaza siempre.
 */

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { crearRouterApi } from './index.js';
import { middlewareRed, parsearRedes } from './red.js';
import { responderError } from './errores.js';
import { secretoConfigurado } from './tokens.js';
import { purgarSesiones } from './sesiones.js';
import { enviarAlChatAutorizado, borrarMensajeDelBot, chatsAutorizados } from '../telegram/bot.js';
import { CARPETA_BUILD } from '../compilarApp.js';
import { cacheDeArchivo, PAGINA_SIN_APP } from './estaticos.js';

export const API_HOST_POR_DEFECTO = '127.0.0.1';
export const API_PUERTO_POR_DEFECTO = 3010;

/** { habilitada, host, puerto } */
export function decidirApi(env = process.env) {
  return {
    habilitada: String(env.API_HABILITADA ?? '').trim().toLowerCase() === 'true',
    host: String(env.API_HOST ?? '').trim() || API_HOST_POR_DEFECTO,
    puerto: Number(env.API_PORT) || API_PUERTO_POR_DEFECTO
  };
}

/** El bot de Telegram como lo ve la API: manda el código solo al chat autorizado */
export const depsDelBot = {
  enviarAlChat: (texto) => enviarAlChatAutorizado(texto),
  borrarMensaje: (chatId, messageId) => borrarMensajeDelBot(chatId, messageId),
  chatAutorizado: () => chatsAutorizados()[0] ?? null
};

export function crearAppApi({ env = process.env, deps = depsDelBot, carpetaApp = CARPETA_BUILD } = {}) {
  const app = express();
  app.disable('x-powered-by');
  // La IP de origen es siempre la del socket: nunca se confía en X-Forwarded-For
  app.set('trust proxy', false);
  app.use('/api/v1', crearRouterApi({ env, deps }));

  // Todo lo que no es /api/v1 (la app estática) pasa por la misma restricción de red
  app.use(middlewareRed({ redes: parsearRedes(env.APP_REDES_PERMITIDAS) }));
  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });

  // Los archivos de la app compilada (se lee del disco en cada request: una compilación nueva se ve sin reiniciar)
  app.use(express.static(carpetaApp, {
    index: false,
    etag: true,
    setHeaders: (res, archivo) => res.setHeader('Cache-Control', cacheDeArchivo(archivo))
  }));

  // Las rutas de la app (go_router) caen en index.html; /api/ nunca, y un archivo con extensión que no existe es un 404 de verdad
  app.get(/^\/(?!api\/).*/, (req, res, next) => {
    const index = path.join(carpetaApp, 'index.html');
    if (!fs.existsSync(index)) return res.status(503).type('html').send(PAGINA_SIN_APP);
    if (/\.[a-z0-9]{1,8}$/i.test(req.path)) return next();
    res.set('Cache-Control', cacheDeArchivo(index));
    res.sendFile(index);
  });

  app.use((_req, res) => responderError(res, 404, 'ruta', 'Esa ruta no existe'));
  return app;
}

/** Enciende la API si corresponde. Devuelve true si quedó escuchando. */
export function iniciarApi(env = process.env) {
  const api = decidirApi(env);
  if (!api.habilitada) {
    console.log('✓ API deshabilitada (API_HABILITADA no es true): no se escucha ningún puerto para la app');
    return false;
  }
  const secreto = secretoConfigurado(env);
  if (!secreto.ok) console.error(`⚠ API: ${secreto.causa}. Responderá 503 hasta que se configure.`);

  const servidor = crearAppApi({ env }).listen(api.puerto, api.host, () => {
    console.log(`✓ API /api/v1 escuchando en ${api.host}:${api.puerto} (solo red local, Tailscale y localhost)`);
    purgarSesiones();
  });
  servidor.on('error', (error) => {
    console.error(`✗ La API no pudo escuchar en ${api.host}:${api.puerto} (${error.code ?? error.name})`);
  });
  return true;
}
