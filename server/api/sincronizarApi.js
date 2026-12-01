/**
 * Sincronización (exige token):
 *   POST /sincronizar                  { modo: 'revisar' | 'aplicar', desde?, hasta? } responde al instante y corre en segundo plano
 *   GET  /sincronizaciones             las últimas
 *   GET  /sincronizaciones/:id         el informe
 *   POST /sincronizaciones/:id/deshacer  revierte lo aplicado. No borra movimientos.
 */

import express from 'express';
import { ruta, errorDeSolicitud } from './errores.js';
import { pedirSincronizacion, listarSincronizaciones, obtenerSincronizacion, deshacerSincronizacion } from '../sincronizacion.js';

const idDe = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw errorDeSolicitud('sincronizar', 'El id debe ser un número entero positivo');
  return id;
};

export function rutasSincronizar() {
  const router = express.Router();
  router.post('/', ruta(async (req, res) => {
    const creada = await pedirSincronizacion({
      modo: req.body?.modo ?? 'revisar',
      desde: req.body?.desde ?? null,
      hasta: req.body?.hasta ?? null
    });
    res.status(202).json(creada);
  }));
  return router;
}

export function rutasSincronizaciones() {
  const router = express.Router();
  router.get('/', ruta(async (_req, res) => {
    res.json({ sincronizaciones: await listarSincronizaciones() });
  }));
  router.get('/:id', ruta(async (req, res) => {
    const fila = await obtenerSincronizacion(idDe(req));
    if (!fila) throw errorDeSolicitud('sincronizar', 'No encontré esa sincronización', 404);
    res.json({ sincronizacion: fila });
  }));
  router.post('/:id/deshacer', ruta(async (req, res) => {
    res.json({ sincronizacion: await deshacerSincronizacion(idDe(req)) });
  }));
  return router;
}
