/**
 * Ahorros de la API (exigen token):
 *   GET    /ahorros                         cuentas, saldo, variación, rendimiento, historial e historial_desde
 *   POST   /ahorros/capturas               multipart `archivo`. Sin `confirmar` solo lee; con `confirmar=true` guarda.
 *   POST   /ahorros/saldos                 saldo manual { cuenta_id?, fecha, saldo, nota? }
 *   PATCH  /ahorros/saldos/:id             fecha, saldo, nota
 *   DELETE /ahorros/saldos/:id
 *   PATCH  /ahorros/movimientos/:id        fecha, monto, tipo, nota
 *   DELETE /ahorros/movimientos/:id
 *   GET    /ahorros/:cuenta_id/archivo/:id el archivo de una captura (o de un saldo con archivo)
 */

import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { ruta, errorDeSolicitud, responderError } from './errores.js';
import {
  resumenAhorros, previsualizarCaptura, confirmarCaptura, crearSaldoManual, actualizarSaldo, borrarSaldo,
  actualizarMovimientoAhorro, borrarMovimientoAhorro, archivoDeCaptura, rutaAbsolutaCaptura
} from '../ahorros.js';

const subida = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1, fields: 8, fieldSize: 8 * 1024 }
}).single('archivo');

function recibir(req, res, next) {
  subida(req, res, (error) => {
    if (!error) return next();
    if (error.code === 'LIMIT_FILE_SIZE') return next(errorDeSolicitud('ahorros', 'El archivo pasa de 15 MB', 413));
    next(errorDeSolicitud('ahorros', 'Manda una imagen en el campo «archivo»', 400));
  });
}

const idDe = (req, nombre = 'id') => {
  const id = Number(req.params[nombre] ?? req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw errorDeSolicitud('ahorros', 'El id debe ser un número entero positivo');
  return id;
};

const verdadero = (v) => ['1', 'true', 'si', 'sí'].includes(String(v ?? '').toLowerCase());

export function rutasAhorros() {
  const router = express.Router();

  router.get('/', ruta(async (_req, res) => {
    res.json(await resumenAhorros());
  }));

  router.post('/capturas', recibir, ruta(async (req, res) => {
    if (!req.file) throw errorDeSolicitud('ahorros', 'Falta el archivo (campo «archivo»)');
    const archivo = {
      buffer: req.file.buffer,
      ext: path.extname(String(req.file.originalname ?? '')).toLowerCase() || '.jpg',
      nombre: path.basename(String(req.file.originalname ?? 'captura.jpg')).slice(0, 120)
    };
    if (!verdadero(req.body?.confirmar)) {
      res.json({ confirmar: false, ...(await previsualizarCaptura(archivo)) });
      return;
    }
    const faltan = req.body?.cuotas_faltan === undefined || req.body.cuotas_faltan === '' ? null : Number(req.body.cuotas_faltan);
    const resultado = await confirmarCaptura(archivo, {
      decision: { crear_cuota: verdadero(req.body?.crear_cuota), cuotas_faltan: faltan }
    });
    res.status(201).json(resultado);
  }));

  router.post('/saldos', ruta(async (req, res) => {
    const id = await crearSaldoManual({
      cuentaId: req.body?.cuenta_id, fecha: req.body?.fecha, saldo: req.body?.saldo, nota: req.body?.nota
    });
    res.status(201).json({ ok: true, id });
  }));

  router.patch('/saldos/:id', ruta(async (req, res) => {
    const id = await actualizarSaldo(idDe(req), req.body ?? {});
    res.json({ ok: true, id });
  }));

  router.delete('/saldos/:id', ruta(async (req, res) => {
    res.json(await borrarSaldo(idDe(req)));
  }));

  router.patch('/movimientos/:id', ruta(async (req, res) => {
    const id = await actualizarMovimientoAhorro(idDe(req), req.body ?? {});
    res.json({ ok: true, id });
  }));

  router.delete('/movimientos/:id', ruta(async (req, res) => {
    res.json(await borrarMovimientoAhorro(idDe(req)));
  }));

  router.get('/:cuenta_id/archivo/:id', ruta(async (req, res) => {
    const fila = await archivoDeCaptura(idDe(req, 'cuenta_id'), idDe(req));
    const absoluta = fila ? rutaAbsolutaCaptura(fila.archivo) : null;
    if (!absoluta) throw errorDeSolicitud('ahorros', 'No encontré el archivo', 404);
    res.type(path.extname(absoluta) === '.png' ? 'image/png' : 'image/jpeg');
    res.set('Content-Disposition', `inline; filename="captura-${fila.id}${path.extname(absoluta)}"`);
    res.set('Cache-Control', 'private, no-store');
    res.sendFile(absoluta, (error) => {
      if (error && !res.headersSent) responderError(res, 404, 'ahorros', 'No encontré el archivo');
    });
  }));

  return router;
}
