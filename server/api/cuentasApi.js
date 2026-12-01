/**
 * Cuentas y tarjetas de la API (todas exigen token):
 *   GET    /cuentas                   todas las activas (planas, para selectores) y agrupadas por origen con sus tarjetas
 *   POST   /cuentas                   alta manual de una cuenta
 *   PATCH  /cuentas/:id               editar (una automática: solo renombrar y activar/desactivar)
 *   DELETE /cuentas/:id               lógico si tiene movimientos o datos que dependen de ella, real si no
 *   GET/POST/PATCH/DELETE /tarjetas   lo mismo para tarjetas (POST puede traer cuenta_id)
 *   POST   /tarjetas/:id/vincular     { cuenta_id }
 *   DELETE /tarjetas/:id/vincular
 * La lógica está en cuentasTarjetas.js (la misma que usa /cuentas del bot).
 */

import express from 'express';
import { ruta, errorDeSolicitud } from './errores.js';
import {
  listarFilas, agruparCuentas, serializarCuenta, obtenerFila, crearManual, editar, borrar, vincular, desvincular, esTarjeta
} from '../cuentasTarjetas.js';

const idDe = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw errorDeSolicitud('cuentas', 'El id debe ser un número entero positivo');
  return id;
};

const verdadero = (v) => ['1', 'true', 'si', 'sí'].includes(String(v ?? '').toLowerCase());

async function respuestaDe(id) {
  return serializarCuenta(await obtenerFila(id));
}

/** Rutas comunes: la familia dice si son cuentas o tarjetas */
function rutasDeFamilia(familia) {
  const router = express.Router();
  const clave = familia === 'tarjeta' ? 'tarjeta' : 'cuenta';

  router.post('/', ruta(async (req, res) => {
    const id = await crearManual(req.body, familia);
    res.status(201).json({ [clave]: await respuestaDe(id) });
  }));

  router.patch('/:id', ruta(async (req, res) => {
    const fila = await editar(idDe(req), req.body, familia);
    res.json({ [clave]: serializarCuenta(fila) });
  }));

  router.delete('/:id', ruta(async (req, res) => {
    const id = idDe(req);
    const r = await borrar(id, familia);
    res.json({ ok: true, id, accion: r.accion, mensaje: r.accion === 'desactivada' ? 'Tiene movimientos o datos que dependen de ella: la desactivé y se conservan' : 'La eliminé' });
  }));

  return router;
}

export function rutasCuentas() {
  const router = express.Router();
  // Todo lo activo: la lista plana (id, nombre, tipo, ultimos4, predeterminada y más) y el agrupado por origen
  router.get('/', ruta(async (req, res) => {
    res.json(agruparCuentas(await listarFilas({ incluirInactivas: verdadero(req.query.incluir_inactivas) })));
  }));
  router.use(rutasDeFamilia('cuenta'));
  return router;
}

export function rutasTarjetas() {
  const router = express.Router();
  router.get('/', ruta(async (req, res) => {
    const { cuentas } = agruparCuentas(await listarFilas({ incluirInactivas: verdadero(req.query.incluir_inactivas) }));
    res.json({ tarjetas: cuentas.filter(c => c.clase === 'tarjeta') });
  }));

  router.post('/:id/vincular', ruta(async (req, res) => {
    const tarjeta = await vincular(idDe(req), req.body?.cuenta_id);
    res.json({ tarjeta: serializarCuenta(tarjeta) });
  }));

  router.delete('/:id/vincular', ruta(async (req, res) => {
    const tarjeta = await desvincular(idDe(req));
    res.json({ tarjeta: serializarCuenta(tarjeta) });
  }));

  router.use(rutasDeFamilia('tarjeta'));
  return router;
}

export { esTarjeta };
