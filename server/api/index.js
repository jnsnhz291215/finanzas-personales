/**
 * Router de /api/v1. Orden de las capas: red (solo red local, Tailscale y localhost; nunca por Cloudflare) -> CORS -> JSON -> configuración
 * (APP_JWT_SECRET; sin ella 503) -> auth (público) -> el resto (exige access token) -> 404 JSON -> errores JSON { error: { paso, causa } }.
 */

import express from 'express';
import cors from 'cors';
import { middlewareRed, parsearRedes } from './red.js';
import { responderError, manejarErrores } from './errores.js';
import { exigirConfiguracion, exigirToken, crearRouterAuth } from './autenticacion.js';
import { rutasSistema } from './sistema.js';
import { rutasMovimientos, rutasResumen, rutasCategorias, rutasCuotas, rutasDeudas } from './recursos.js';
import { rutasCuentas, rutasTarjetas } from './cuentasApi.js';
import { rutasCargas } from './cargasApi.js';
import { rutasGastosFijos } from './gastosFijosApi.js';
import { rutasRespaldosIngreso, rutasIngresos, rutasArchivosFirmados } from './respaldosIngresoApi.js';
import { rutasAhorros } from './ahorrosApi.js';
import { rutasSincronizar, rutasSincronizaciones } from './sincronizarApi.js';
import { commitDelServidor } from '../versionServidor.js';

/** Orígenes permitidos para CORS: APP_ORIGENES (separados por coma). Vacío = ningún origen de navegador (las apps nativas no usan CORS). */
export function parsearOrigenes(valor) {
  return String(valor ?? '').split(',').map(o => o.trim().replace(/\/+$/, '')).filter(Boolean);
}

/**
 * `deps`: { enviarAlChat(texto), borrarMensaje(chatId, messageId), chatAutorizado() } (el bot de Telegram). `env` por defecto es process.env.
 */
export function crearRouterApi({ env = process.env, deps }) {
  const router = express.Router();
  const origenes = parsearOrigenes(env.APP_ORIGENES);

  // 1. Red: antes que cualquier otra cosa, incluido CORS y la lectura del cuerpo
  router.use(middlewareRed({ redes: parsearRedes(env.APP_REDES_PERMITIDAS) }));

  // 2. CORS restringido a la lista de APP_ORIGENES
  router.use(cors({
    origin: (origen, cb) => cb(null, !origen || origenes.includes(origen)),
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    maxAge: 600
  }));

  router.use(express.json({ limit: '100kb' }));

  // Estado de la API (sin datos): sirve para que la app compruebe que llega
  router.get('/salud', async (_req, res) => res.json({ ok: true, version: 'v1', commit: await commitDelServidor() }));

  // 3. Sin APP_JWT_SECRET la API responde 503 con un mensaje claro (el bot sigue funcionando)
  router.use(exigirConfiguracion(env));

  // 4. Login sin contraseña (público)
  router.use('/auth', crearRouterAuth(deps));

  // 4b. El archivo de un respaldo con un enlace firmado de 2 minutos (se abre fuera de la app, sin Authorization)
  router.use('/archivos', rutasArchivosFirmados());

  // 5. Todo lo demás exige token
  const protegido = express.Router();
  protegido.use(exigirToken());
  protegido.use('/resumen', rutasResumen());
  protegido.use('/movimientos', rutasMovimientos());
  protegido.use('/cuotas', rutasCuotas());
  protegido.use('/gastos-fijos', rutasGastosFijos());
  protegido.use('/deudas', rutasDeudas());
  protegido.use('/categorias', rutasCategorias());
  protegido.use('/cuentas', rutasCuentas());
  protegido.use('/tarjetas', rutasTarjetas());
  protegido.use('/cargas', rutasCargas());
  protegido.use('/respaldos-ingreso', rutasRespaldosIngreso());
  protegido.use('/ingresos', rutasIngresos());
  protegido.use('/ahorros', rutasAhorros());
  protegido.use('/sincronizar', rutasSincronizar());
  protegido.use('/sincronizaciones', rutasSincronizaciones());
  protegido.use('/sistema', rutasSistema(deps));
  router.use(protegido);

  router.use((req, res) => responderError(res, 404, 'ruta', 'Esa ruta no existe en /api/v1'));
  router.use(manejarErrores);
  return router;
}
