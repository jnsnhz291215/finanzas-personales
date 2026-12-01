/**
 * Respaldos de ingresos de la API (exigen token, salvo el enlace firmado del archivo):
 *   POST   /respaldos-ingreso/leer       multipart `archivo`: lee el archivo y devuelve lo detectado y los ingresos que calzan, SIN guardar nada
 *   POST   /respaldos-ingreso            multipart `archivo` + datos (tipo, fecha, monto, emisor, periodo, descripcion, cuenta_id) y, opcionalmente,
 *                                        `ligar_movimiento_id` o `crear_ingreso=true` (con `cuenta_id`). Lo que no mandes se completa con lo detectado.
 *   GET    /respaldos-ingreso            ?tipo=sueldo|abono|otro&anio=2026
 *   GET    /respaldos-ingreso/:id        el respaldo y los ingresos que podrían ligarse
 *   PATCH  /respaldos-ingreso/:id        tipo, fecha, monto, emisor, periodo, descripcion, cuenta_id, movimiento_id (null desliga)
 *   DELETE /respaldos-ingreso/:id        borra el registro y el archivo
 *   GET    /respaldos-ingreso/:id/archivo       el archivo (Authorization: Bearer)
 *   POST   /respaldos-ingreso/:id/enlace        un enlace firmado de 2 minutos para abrir el archivo en el navegador o el visor del sistema
 *   GET    /archivos/respaldo-ingreso/:id?t=...  el archivo con ese enlace (no lleva Authorization)
 *   GET    /ingresos/ultimos                    el último sueldo y el último abono
 *   POST   /ingresos/usar-ultimo-sueldo         fija el ingreso base del plan de ahorro con el último sueldo
 */

import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { ruta, errorDeSolicitud, responderError } from './errores.js';
import { firmarJwt, verificarJwt } from './tokens.js';
import {
  leerArchivo, crear, listar, obtener, actualizar, borrar, publico, rutaAbsoluta, buscarIngresosCercanos, revisarCaptura, ultimos, usarUltimoSueldoComoBase,
  crearIngresoDe, ligarAIngreso, EXTENSIONES, MAX_BYTES, esImagen, AVISO_CAPTURA, TIPOS
} from '../respaldosIngreso.js';

const subida = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1, fields: 12, fieldSize: 4 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(String(file.originalname ?? '')).toLowerCase();
    if (!EXTENSIONES.includes(ext)) {
      return cb(Object.assign(new Error(`${file.originalname}: solo se aceptan PDF e imágenes (${EXTENSIONES.join(', ')})`), { esValidacion: true, paso: 'respaldos_ingreso', estado: 400 }));
    }
    cb(null, true);
  }
}).single('archivo');

function recibir(req, res, next) {
  subida(req, res, (error) => {
    if (!error) return next();
    if (error.code === 'LIMIT_FILE_SIZE') return next(errorDeSolicitud('respaldos_ingreso', `El archivo pasa de ${MAX_BYTES / 1024 / 1024} MB`, 413));
    if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') return next(errorDeSolicitud('respaldos_ingreso', 'Manda un solo archivo en el campo «archivo»', 400));
    next(error);
  });
}

const idDe = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw errorDeSolicitud('respaldos_ingreso', 'El id debe ser un número entero positivo');
  return id;
};

const archivoDe = (req) => {
  if (!req.file) throw errorDeSolicitud('respaldos_ingreso', 'Falta el archivo (campo «archivo»)');
  return { buffer: req.file.buffer, ext: path.extname(String(req.file.originalname)).toLowerCase(), nombre: path.basename(String(req.file.originalname)).slice(0, 120) };
};

const verdadero = (v) => ['1', 'true', 'si', 'sí'].includes(String(v ?? '').toLowerCase());

async function enviarArchivo(res, fila) {
  const absoluta = rutaAbsoluta(fila.archivo);
  if (!absoluta) throw errorDeSolicitud('respaldos_ingreso', 'No encontré el archivo', 404);
  res.type(fila.mime || 'application/octet-stream');
  res.set('Content-Disposition', `inline; filename="respaldo-${fila.id}${path.extname(absoluta)}"`);
  res.set('Cache-Control', 'private, no-store');
  res.sendFile(absoluta, (error) => {
    if (error && !res.headersSent) responderError(res, 404, 'respaldos_ingreso', 'No encontré el archivo');
  });
}

export function rutasRespaldosIngreso() {
  const router = express.Router();

  router.post('/leer', recibir, ruta(async (req, res) => {
    const archivo = archivoDe(req);
    const tipo = TIPOS.includes(req.body?.tipo) ? req.body.tipo : null;
    const detectado = await leerArchivo(archivo, { tipoSugerido: tipo });
    const cercanos = await buscarIngresosCercanos({ monto: detectado.monto, fecha: detectado.fecha });
    const captura = revisarCaptura({ ext: archivo.ext, fecha: detectado.fecha });
    res.json({
      detectado,
      ingresos_cercanos: cercanos,
      rechazo: captura.ok ? null : captura.mensaje,
      aviso: esImagen(archivo.ext) ? AVISO_CAPTURA : null
    });
  }));

  router.post('/', recibir, ruta(async (req, res) => {
    const archivo = archivoDe(req);
    const b = req.body ?? {};
    const r = await crear({
      archivo,
      datos: { tipo: b.tipo, fecha: b.fecha, monto: b.monto, emisor: b.emisor, periodo: b.periodo, descripcion: b.descripcion, cuenta_id: b.cuenta_id },
      origen: 'app',
      ligar_movimiento_id: b.ligar_movimiento_id ? Number(b.ligar_movimiento_id) : null,
      crear_ingreso: verdadero(b.crear_ingreso)
    });
    res.status(201).json({ respaldo: publico(r.respaldo), aviso: r.aviso });
  }));

  router.get('/', ruta(async (req, res) => {
    const tipo = req.query.tipo === undefined ? null : String(req.query.tipo);
    if (tipo && !TIPOS.includes(tipo)) throw errorDeSolicitud('respaldos_ingreso', `tipo debe ser uno de: ${TIPOS.join(', ')}`);
    const anio = req.query.anio === undefined ? null : Number(req.query.anio);
    if (anio !== null && (!Number.isInteger(anio) || anio < 2000 || anio > 2100)) throw errorDeSolicitud('respaldos_ingreso', 'anio debe ser un año de 4 dígitos');
    res.json({ respaldos: (await listar({ tipo, anio })).map(publico) });
  }));

  router.get('/:id', ruta(async (req, res) => {
    const fila = await obtener(idDe(req));
    if (!fila) throw errorDeSolicitud('respaldos_ingreso', 'No encontré ese respaldo', 404);
    const cercanos = fila.movimiento_id ? [] : await buscarIngresosCercanos({ monto: Number(fila.monto), fecha: fila.fecha });
    res.json({ respaldo: publico(fila), ingresos_cercanos: cercanos });
  }));

  router.patch('/:id', ruta(async (req, res) => {
    res.json({ respaldo: publico(await actualizar(idDe(req), req.body)) });
  }));

  // Ligar a un ingreso ya registrado, o crearlo (nunca se crea solo)
  router.post('/:id/ligar', ruta(async (req, res) => {
    const id = idDe(req);
    if (verdadero(req.body?.crear_ingreso)) await crearIngresoDe(id, req.body?.cuenta_id);
    else await ligarAIngreso(id, Number(req.body?.movimiento_id));
    res.json({ respaldo: publico(await obtener(id)) });
  }));

  router.delete('/:id', ruta(async (req, res) => {
    res.json(await borrar(idDe(req)));
  }));

  router.get('/:id/archivo', ruta(async (req, res) => {
    const fila = await obtener(idDe(req));
    if (!fila) throw errorDeSolicitud('respaldos_ingreso', 'No encontré ese respaldo', 404);
    await enviarArchivo(res, fila);
  }));

  router.post('/:id/enlace', ruta(async (req, res) => {
    const id = idDe(req);
    if (!(await obtener(id))) throw errorDeSolicitud('respaldos_ingreso', 'No encontré ese respaldo', 404);
    const t = firmarJwt({ sub: 'archivo', rid: id }, req.secretoApp, 120);
    res.json({ url: `/archivos/respaldo-ingreso/${id}?t=${t}`, expira_en_seg: 120 });
  }));

  return router;
}

export function rutasIngresos() {
  const router = express.Router();

  router.get('/ultimos', ruta(async (_req, res) => {
    res.json(await ultimos());
  }));

  router.post('/usar-ultimo-sueldo', ruta(async (_req, res) => {
    const sueldo = await usarUltimoSueldoComoBase();
    if (!sueldo) throw errorDeSolicitud('respaldos_ingreso', 'Todavía no hay un sueldo guardado', 404);
    res.json({ ok: true, ingreso_base: sueldo.monto, fecha: sueldo.fecha });
  }));

  return router;
}

/** El archivo con un enlace firmado de 2 minutos (para abrirlo fuera de la app, donde no se puede mandar Authorization) */
export function rutasArchivosFirmados() {
  const router = express.Router();
  router.get('/respaldo-ingreso/:id', ruta(async (req, res) => {
    const id = idDe(req);
    const v = verificarJwt(String(req.query.t ?? ''), req.secretoApp);
    if (!v.ok || v.payload.sub !== 'archivo' || Number(v.payload.rid) !== id) {
      return responderError(res, 401, 'token', 'El enlace no es válido o venció: pide uno nuevo desde la app');
    }
    const fila = await obtener(id);
    if (!fila) throw errorDeSolicitud('respaldos_ingreso', 'No encontré ese respaldo', 404);
    return enviarArchivo(res, fila);
  }));
  return router;
}
