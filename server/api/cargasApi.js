/**
 * Cargas de la API (todas exigen token):
 * Subir primero, analizar después (la forma que usa la app):
 *   POST /cargas               { texto? } (JSON o multipart sin archivos): abre la carga («subiendo») y responde 201 con su id.
 *   POST /cargas/:id/archivos  multipart con UN archivo en `archivo` (PDF o imagen de hasta 15 MB): se guarda en el servidor y queda «recibido». Hasta 30 archivos y 300 MB por carga.
 *   POST /cargas/:id/iniciar   «todos recibidos»: la carga entra a la cola de análisis (202). El análisis sigue en el servidor aunque se cierre la página; el resultado queda
 *                              en «Revisar en espera» y llega un aviso por Telegram.
 *   POST /cargas/:id/reanalizar   vuelve a analizar los archivos que siguen en Storage con las reglas de ahora
 *   POST /cargas/:id/cuenta    { cuenta_id }: la respuesta a la pregunta única de la carga cuando su texto no calzó con una sola cuenta
 * La forma antigua sigue valiendo: POST /cargas multipart con `archivos` (hasta 30) sube todo de una vez y la pone en cola.
 *   GET  /cargas               las últimas cargas, con la cuenta de movimientos en espera por estado
 *   GET  /cargas/:id           la carga con sus movimientos en espera (solo lectura: se resuelven en Telegram con /pendientes)
 *   GET  /cargas/en-espera           los movimientos en espera de todas las cargas, agrupados por glosa y cuenta, en el orden de la revisión
 *   POST /cargas/en-espera/accion    { accion: aceptar | aceptar_junto | descartar | categoria | cuenta, ids, categoria_id?, cuenta_id?, recordar?, buscar_pagos? }
 *   POST /cargas/:id/cancelar  detiene el análisis (o la revisión) y deja lo que falta como descartado
 */

import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { ruta, errorDeSolicitud } from './errores.js';
import { enmascararTexto } from './mascara.js';
import { listarSecciones, accionMasiva } from '../cargas/revision.js';
import {
  crearCarga, abrirCarga, recibirArchivo, iniciarAnalisis, reanalizarCarga, asignarCuentaACarga, listarCargas, obtenerCarga, cancelarCarga,
  EXTENSIONES_CARGA, MAX_ARCHIVOS, MAX_BYTES_ARCHIVO, MAX_BYTES_CARGA, MAX_TEXTO
} from '../cargas/cargas.js';

const subida = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES_ARCHIVO, files: MAX_ARCHIVOS, fields: 5, fieldSize: 4 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(String(file.originalname ?? '')).toLowerCase();
    if (!EXTENSIONES_CARGA.includes(ext)) {
      return cb(Object.assign(new Error(`${file.originalname}: solo se aceptan PDF e imágenes (${EXTENSIONES_CARGA.join(', ')})`), { esValidacion: true, paso: 'cargas', estado: 400 }));
    }
    cb(null, true);
  }
}).array('archivos', MAX_ARCHIVOS);

// Un archivo por petición (la app los sube uno a uno para mostrar el progreso de cada uno)
const subidaUno = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES_ARCHIVO, files: 1, fields: 3, fieldSize: 4 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(String(file.originalname ?? '')).toLowerCase();
    if (!EXTENSIONES_CARGA.includes(ext)) {
      return cb(Object.assign(new Error(`${file.originalname}: solo se aceptan PDF e imágenes (${EXTENSIONES_CARGA.join(', ')})`), { esValidacion: true, paso: 'cargas', estado: 400 }));
    }
    cb(null, true);
  }
}).single('archivo');

function recibirUno(req, res, next) {
  subidaUno(req, res, (error) => {
    if (!error) return next();
    if (error.code === 'LIMIT_FILE_SIZE') return next(errorDeSolicitud('cargas', `Un archivo pasa de ${MAX_BYTES_ARCHIVO / 1024 / 1024} MB`, 413));
    next(error);
  });
}

/** Los errores de multer, con la forma de la API */
function recibir(req, res, next) {
  subida(req, res, (error) => {
    if (!error) return next();
    if (error.code === 'LIMIT_FILE_SIZE') return next(errorDeSolicitud('cargas', `Un archivo pasa de ${MAX_BYTES_ARCHIVO / 1024 / 1024} MB`, 413));
    if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') return next(errorDeSolicitud('cargas', `Máximo ${MAX_ARCHIVOS} archivos por carga`, 400));
    next(error);
  });
}

/** Una carga lista para la API: sin rutas de Storage y con los textos enmascarados */
export function cargaPublica(c) {
  return {
    id: c.id,
    origen: c.origen,
    estado: c.estado,
    creada: new Date(c.creada).toISOString(),
    actualizada: new Date(c.actualizada).toISOString(),
    texto: enmascararTexto(c.texto),
    // El estado de cada archivo: recibido, analizando, ok, repetido (contenido idéntico a otro de la carga), ya_importada (contenido idéntico a una cartola ya importada), error...
    archivos: (c.archivos ?? []).map(a => ({
      nombre: a.nombre, estado: a.estado, paso: a.paso ?? null, causa: a.causa ?? null, banco: a.banco ?? null, cantidad: a.cantidad ?? null, bytes: a.bytes ?? null,
      reanalizable: Boolean(a.ruta)
    })),
    resumen: c.resumen
      ? {
        movimientos: c.resumen.movimientos, duplicados: c.resumen.duplicados, sin_vencer: c.resumen.sin_vencer, fallidos: c.resumen.fallidos,
        // La pregunta única de la carga: el texto no calzó con una sola cuenta
        pregunta_cuenta: c.resumen.pregunta_cuenta
          ? { texto: enmascararTexto(c.resumen.pregunta_cuenta.texto), estado: c.resumen.pregunta_cuenta.estado, candidatos: (c.resumen.pregunta_cuenta.candidatos ?? []).map(x => ({ id: x.id, nombre: enmascararTexto(x.nombre) })) }
          : null
      }
      : null,
    reanalizable: (c.archivos ?? []).length > 0 && (c.archivos ?? []).every(a => a.ruta) && !['subiendo', 'en_cola', 'analizando'].includes(c.estado),
    error: c.error,
    movimientos_por_estado: c.movimientos && !Array.isArray(c.movimientos) ? c.movimientos : undefined,
    movimientos: Array.isArray(c.movimientos)
      ? c.movimientos.map(m => ({
        id: m.id, fecha: m.fecha, monto: m.monto, tipo: m.tipo, descripcion: enmascararTexto(m.descripcion), categoria: m.categoria, cuenta: enmascararTexto(m.cuenta),
        cuota: m.cuota, archivo: m.archivo, estado: m.estado, motivo_codigo: m.motivo_codigo, motivo: m.motivo, vence: m.vence, movimiento_id: m.movimiento_id
      }))
      : undefined
  };
}

const idDe = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw errorDeSolicitud('cargas', 'El id debe ser un número entero positivo');
  return id;
};

export function rutasCargas() {
  const router = express.Router();

  router.post('/', recibir, ruta(async (req, res) => {
    const archivos = (req.files ?? []).map(f => ({
      nombre: path.basename(String(f.originalname)).slice(0, 120), buffer: f.buffer, ext: path.extname(String(f.originalname)).toLowerCase()
    }));
    const texto = typeof req.body?.texto === 'string' ? req.body.texto.trim().slice(0, MAX_TEXTO) : '';
    // Sin archivos: se abre la carga para ir subiéndolos uno a uno (POST /cargas/:id/archivos) y se inicia con POST /cargas/:id/iniciar
    if (archivos.length === 0) {
      const carga = await abrirCarga({ origen: 'app', texto });
      return res.status(201).json({ carga: cargaPublica(carga), limites: { archivos: MAX_ARCHIVOS, bytes_por_archivo: MAX_BYTES_ARCHIVO, bytes_por_carga: MAX_BYTES_CARGA } });
    }
    const carga = await crearCarga({ origen: 'app', texto, archivos });
    res.status(201).json({ carga: cargaPublica(carga) });
  }));

  router.post('/:id/archivos', recibirUno, ruta(async (req, res) => {
    const id = idDe(req);
    if (!req.file) throw errorDeSolicitud('cargas', 'Manda el archivo en el campo «archivo»');
    const archivo = await recibirArchivo(id, {
      nombre: path.basename(String(req.file.originalname)).slice(0, 120), buffer: req.file.buffer, ext: path.extname(String(req.file.originalname)).toLowerCase()
    });
    res.status(201).json({ archivo: { nombre: archivo.nombre, estado: archivo.estado, bytes: archivo.bytes } });
  }));

  router.post('/:id/iniciar', ruta(async (req, res) => {
    res.status(202).json({ carga: cargaPublica(await iniciarAnalisis(idDe(req))) });
  }));

  router.post('/:id/reanalizar', ruta(async (req, res) => {
    res.status(202).json({ carga: cargaPublica(await reanalizarCarga(idDe(req))) });
  }));

  router.post('/:id/cuenta', ruta(async (req, res) => {
    const cuentaId = Number(req.body?.cuenta_id);
    if (!Number.isInteger(cuentaId) || cuentaId <= 0) throw errorDeSolicitud('cargas', 'cuenta_id debe ser un número entero positivo');
    res.json(await asignarCuentaACarga(idDe(req), cuentaId));
  }));

  router.get('/', ruta(async (_req, res) => {
    res.json({ cargas: (await listarCargas(30)).map(cargaPublica) });
  }));

  // La revisión en tabla de la app: lo que está en espera en TODAS las cargas, agrupado y ordenado como en Telegram (/pendientes). Lo que se resuelve aquí no se
  // vuelve a preguntar en Telegram y al revés: los dos leen el mismo estado.
  router.get('/en-espera', ruta(async (_req, res) => {
    const { items, cuotas, otros } = await listarSecciones();
    const publico = (i) => ({ ...i, descripcion: enmascararTexto(i.descripcion), cuenta: enmascararTexto(i.cuenta) });
    res.json({
      items: items.map(publico),
      // Las dos secciones de «Revisar en espera»: compras en cuotas (una por compra) y otros cobros (lo que no es cuota)
      cuotas: cuotas.map(c => ({
        clave: c.clave, nombre: enmascararTexto(c.nombre), monto_cuota: c.monto, total_cuotas: c.total, cuenta_id: c.cuenta_id, cuenta: enmascararTexto(c.cuenta),
        ids: c.ids, n: c.n, facturadas: c.facturadas, vencidas: c.vencidas, faltantes: c.faltantes, compra_id: c.compra_id,
        sin_vencer: c.sinVencer.map(q => ({ numero: q.numero, fecha: q.fecha, vence: q.vence ?? null })),
        pendientes: c.pendientes, linea: enmascararTexto(c.linea)
      })),
      otros: otros.map(publico),
      total_movimientos: items.reduce((s, i) => s + i.n, 0)
    });
  }));

  // Una acción sobre varios movimientos: { accion: 'aceptar' | 'descartar' | 'categoria' | 'cuenta', ids: [..], categoria_id?, cuenta_id?, recordar? }
  router.post('/en-espera/accion', ruta(async (req, res) => {
    const b = req.body ?? {};
    const r = await accionMasiva({ accion: b.accion, ids: b.ids, categoriaId: b.categoria_id ?? null, cuentaId: b.cuenta_id ?? null, recordar: b.recordar === true });
    // Al confirmar compras en cuotas se busca el pago de sus cartolas (y los contadores avanzan según los pagos encontrados)
    if (b.buscar_pagos === true && b.accion === 'aceptar' && r.procesados > 0) {
      try {
        r.pagos = await (await import('../sincronizacion.js')).buscarPagosDeCartolasCargadas();
      } catch (error) {
        console.error('Error al buscar pagos de cartolas:', error.code ?? error.name);
      }
    }
    res.json(r);
  }));

  router.get('/:id', ruta(async (req, res) => {
    const carga = await obtenerCarga(idDe(req));
    if (!carga) throw errorDeSolicitud('cargas', 'No encontré esa carga', 404);
    res.json({ carga: cargaPublica(carga) });
  }));

  router.post('/:id/cancelar', ruta(async (req, res) => {
    res.json({ carga: cargaPublica(await cancelarCarga(idDe(req))) });
  }));

  return router;
}
