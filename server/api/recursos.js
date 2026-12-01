/**
 * Recursos de /api/v1 (todos exigen token). Reutilizan las mismas funciones de dominio que el bot de Telegram:
 *   resumen      resumenMes.js (totales) + gestion.js (gastos por categoría y tarjetas) + planAhorro.js (plan)
 *   movimientos  movimientosDominio.js (alta), registros.js (eliminar, con historial) y gestion.js (reglas de categoría)
 *   cuotas       cuotas.js + telegram/cuotas.js (detalle, nombre mostrado y grupos)
 *   deudas       deudas.js (lo que te deben) + deudasLibres.js (lo que debes, con abonos)
 *   categorias   gestion.js
 * Nada de esto pasa por Gemini. Los datos sensibles salen enmascarados (ver mascara.js).
 */

import express from 'express';
import { ruta, errorDeSolicitud } from './errores.js';
import { enmascararTexto, cuentaPublica } from './mascara.js';
import { fechaHoySantiago } from '../telegram/fechas.js';
import { totalesDelMes, rangoDelMes } from '../resumenMes.js';
import { gastosDelMes, listarCategorias, categoriaPorReglas } from '../gestion.js';
import { obtenerPlan } from '../planAhorro.js';
import { ultimos as ultimosIngresos, preguntaIngresoBase, sueldoSirveDeBase } from '../respaldosIngreso.js';
import { insertarMovimiento } from '../movimientosDominio.js';
import { desligarTraspaso } from '../traspasos.js';
import { eliminarRegistro } from '../registros.js';
import { resolverTipos, requiereDestino } from '../tiposMovimiento.js';

import { nombreDeCompra } from '../telegram/cuotas.js';
import { estadoDeCompra } from '../estadoCuotas.js';
import { resumenDeudas } from '../deudas.js';
import { obtenerDeuda, listarAbonos, registrarAbono, registrarAbonoConTransferencia, crearDeuda } from '../deudasLibres.js';
import { listarPagosPorPartes, gruposConMiembros, resumenPago, totalesDeudas } from '../pagosPorPartes.js';

async function consulta() {
  return (await import('../db.js')).query;
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const MES = /^\d{4}-(0[1-9]|1[0-2])$/;

function fechaValida(texto) {
  if (!FECHA.test(String(texto ?? ''))) return false;
  const [a, m, d] = texto.split('-').map(Number);
  const f = new Date(Date.UTC(a, m - 1, d));
  return f.getUTCFullYear() === a && f.getUTCMonth() === m - 1 && f.getUTCDate() === d;
}

/** Un entero positivo de un parámetro de ruta o de consulta; si no, un error de solicitud claro */
function enteroPositivo(valor, paso, nombre) {
  const n = Number(valor);
  if (!Number.isInteger(n) || n <= 0) throw errorDeSolicitud(paso, `${nombre} debe ser un número entero positivo`);
  return n;
}

// ---------------------------------------------------------------------------
// Movimientos
// ---------------------------------------------------------------------------

const SELECT_MOVIMIENTO = `
  SELECT m.id, m.fecha, m.descripcion, m.monto, m.tipo, m.tipo_movimiento, m.es_prestamo, m.persona_prestamo,
         m.compra_cuota_id, m.numero_cuota, m.traspaso_id, m.estado_calce,
         (SELECT ma.tipo FROM movimientos_ahorro ma WHERE ma.movimiento_id = m.id AND ma.tipo IN ('deposito', 'retiro') LIMIT 1) AS ahorro_tipo,
         CASE WHEN m.archivo_respaldo IS NULL OR m.archivo_respaldo = '' THEN 0 ELSE 1 END AS tiene_comprobante,
         m.categoria_id, cat.nombre AS categoria_nombre,
         c.id AS cuenta_id, c.nombre AS cuenta_nombre, c.tipo AS cuenta_tipo, c.banco AS cuenta_banco, c.titular AS cuenta_titular, c.ultimos4 AS cuenta_ultimos4,
         cd.id AS destino_id, cd.nombre AS destino_nombre, cd.tipo AS destino_tipo, cd.banco AS destino_banco, cd.titular AS destino_titular, cd.ultimos4 AS destino_ultimos4
  FROM movimientos m
  LEFT JOIN cuentas c ON m.cuenta_id = c.id
  LEFT JOIN cuentas cd ON m.cuenta_destino_id = cd.id
  LEFT JOIN categorias cat ON m.categoria_id = cat.id`;

/** Un movimiento como lo entrega la API: sin rutas de archivos, con las tarjetas solo por sus últimos 4 dígitos y con el RUT enmascarado */
export function movimientoPublico(f) {
  return {
    id: Number(f.id),
    fecha: String(f.fecha).slice(0, 10),
    descripcion: enmascararTexto(f.descripcion),
    monto: Number(f.monto),
    tipo: f.tipo,
    tipo_movimiento: f.tipo_movimiento,
    categoria: f.categoria_id ? { id: Number(f.categoria_id), nombre: f.categoria_nombre } : null,
    cuenta: f.cuenta_id ? cuentaPublica({ id: f.cuenta_id, nombre: f.cuenta_nombre, tipo: f.cuenta_tipo, banco: f.cuenta_banco, titular: f.cuenta_titular, ultimos4: f.cuenta_ultimos4 }) : null,
    cuenta_destino: f.destino_id ? cuentaPublica({ id: f.destino_id, nombre: f.destino_nombre, tipo: f.destino_tipo, banco: f.destino_banco, titular: f.destino_titular, ultimos4: f.destino_ultimos4 }) : null,
    es_prestamo: Number(f.es_prestamo) === 1,
    persona_prestamo: enmascararTexto(f.persona_prestamo ?? null),
    compra_cuota_id: f.compra_cuota_id ? Number(f.compra_cuota_id) : null,
    numero_cuota: f.numero_cuota ? Number(f.numero_cuota) : null,
    tiene_comprobante: Number(f.tiene_comprobante) === 1,
    traspaso_id: f.traspaso_id ?? null,
    estado_calce: f.estado_calce ?? null,
    ahorro: f.ahorro_tipo ? { tipo: f.ahorro_tipo } : null
  };
}

async function movimientoPorId(id) {
  const query = await consulta();
  const [filas] = await query(`${SELECT_MOVIMIENTO} WHERE m.id = ?`, [id]);
  return filas[0] ? movimientoPublico(filas[0]) : null;
}

function rutasMovimientos() {
  const router = express.Router();

  router.get('/', ruta(async (req, res) => {
    const q = req.query;
    const condiciones = [];
    const params = [];
    for (const [campo, columna] of [['desde', '>='], ['hasta', '<=']]) {
      if (q[campo] === undefined) continue;
      if (!fechaValida(q[campo])) throw errorDeSolicitud('movimientos', `${campo} debe ser una fecha AAAA-MM-DD válida`);
      condiciones.push(`m.fecha ${columna} ?`);
      params.push(q[campo]);
    }
    if (q.categoria_id !== undefined) {
      if (q.categoria_id === 'ninguna') condiciones.push('m.categoria_id IS NULL');
      else {
        condiciones.push('m.categoria_id = ?');
        params.push(enteroPositivo(q.categoria_id, 'movimientos', 'categoria_id'));
      }
    }
    if (q.cuenta_id !== undefined) {
      const id = enteroPositivo(q.cuenta_id, 'movimientos', 'cuenta_id');
      condiciones.push('(m.cuenta_id = ? OR m.cuenta_destino_id = ?)');
      params.push(id, id);
    }
    if (q.tipo !== undefined) {
      if (!['cargo', 'abono'].includes(q.tipo)) throw errorDeSolicitud('movimientos', 'tipo debe ser cargo o abono');
      condiciones.push('m.tipo = ?');
      params.push(q.tipo);
    }
    if (q.tipo_movimiento !== undefined) {
      condiciones.push('m.tipo_movimiento = ?');
      params.push(String(q.tipo_movimiento).slice(0, 40));
    }
    if (q.q !== undefined && String(q.q).trim()) {
      condiciones.push('LOWER(m.descripcion) LIKE ?');
      params.push(`%${String(q.q).trim().toLowerCase().slice(0, 80)}%`);
    }
    const pagina = q.pagina === undefined ? 1 : enteroPositivo(q.pagina, 'movimientos', 'pagina');
    const porPagina = q.por_pagina === undefined ? 25 : Math.min(100, enteroPositivo(q.por_pagina, 'movimientos', 'por_pagina'));
    const donde = condiciones.length > 0 ? `WHERE ${condiciones.join(' AND ')}` : '';

    const query = await consulta();
    const [conteo] = await query(`SELECT COUNT(*) AS n FROM movimientos m ${donde}`, params);
    const total = Number(conteo[0]?.n ?? 0);
    const [filas] = await query(
      `${SELECT_MOVIMIENTO} ${donde} ORDER BY m.fecha DESC, m.id DESC LIMIT ${porPagina} OFFSET ${(pagina - 1) * porPagina}`,
      params
    );
    res.json({ pagina, por_pagina: porPagina, total, paginas: Math.ceil(total / porPagina), movimientos: filas.map(movimientoPublico) });
  }));

  router.get('/:id', ruta(async (req, res) => {
    const id = enteroPositivo(req.params.id, 'movimientos', 'id');
    const m = await movimientoPorId(id);
    if (!m) throw errorDeSolicitud('movimientos', 'Ese movimiento no existe', 404);
    res.json({ movimiento: m });
  }));

  // Alta: los mismos pasos que el bot al pulsar Guardar (tipos, cuenta destino, categoría por reglas)
  router.post('/', ruta(async (req, res) => {
    const b = req.body ?? {};
    const monto = Math.round(Number(b.monto));
    if (!Number.isFinite(monto) || monto <= 0 || monto > 1e12) throw errorDeSolicitud('movimientos', 'monto debe ser un número mayor que 0');
    const descripcion = String(b.descripcion ?? '').replace(/\s+/g, ' ').trim();
    if (!descripcion || descripcion.length > 255) throw errorDeSolicitud('movimientos', 'descripcion es obligatoria (hasta 255 caracteres)');
    const fecha = b.fecha === undefined ? fechaHoySantiago() : b.fecha;
    if (!fechaValida(fecha)) throw errorDeSolicitud('movimientos', 'fecha debe ser AAAA-MM-DD');
    if (b.tipo !== undefined && !['cargo', 'abono'].includes(b.tipo)) throw errorDeSolicitud('movimientos', 'tipo debe ser cargo o abono');

    const query = await consulta();
    const cuentaId = enteroPositivo(b.cuenta_id, 'movimientos', 'cuenta_id');
    const [cuentas] = await query('SELECT id FROM cuentas WHERE id = ? AND activa = 1', [cuentaId]);
    if (cuentas.length === 0) throw errorDeSolicitud('movimientos', 'La cuenta no existe o no está activa', 404);

    const { tipo, tipo_movimiento: tipoMovimiento } = resolverTipos({ tipo: b.tipo, tipo_movimiento: b.tipo_movimiento });
    let cuentaDestinoId = null;
    if (requiereDestino(tipoMovimiento)) {
      cuentaDestinoId = enteroPositivo(b.cuenta_destino_id, 'movimientos', 'cuenta_destino_id (este tipo de movimiento la exige)');
      if (cuentaDestinoId === cuentaId) throw errorDeSolicitud('movimientos', 'La cuenta destino debe ser distinta de la cuenta origen');
      const [destino] = await query('SELECT id FROM cuentas WHERE id = ? AND activa = 1', [cuentaDestinoId]);
      if (destino.length === 0) throw errorDeSolicitud('movimientos', 'La cuenta destino no existe o no está activa', 404);
    }

    // Categoría: la que se indique o, si no, las reglas de autocategorización (las mismas del bot)
    let categoriaId = null;
    if (b.categoria_id !== undefined && b.categoria_id !== null) {
      categoriaId = enteroPositivo(b.categoria_id, 'movimientos', 'categoria_id');
      const [cat] = await query('SELECT id FROM categorias WHERE id = ?', [categoriaId]);
      if (cat.length === 0) throw errorDeSolicitud('movimientos', 'La categoría no existe', 404);
    } else {
      categoriaId = (await categoriaPorReglas(descripcion))?.id ?? null;
    }

    const id = await insertarMovimiento({
      cuenta_id: cuentaId, cuenta_destino_id: cuentaDestinoId, fecha, descripcion, monto, tipo, tipo_movimiento: tipoMovimiento, categoria_id: categoriaId
    });
    res.status(201).json({ movimiento: await movimientoPorId(Number(id)) });
  }));

  router.delete('/:id/traspaso', ruta(async (req, res) => {
    const id = enteroPositivo(req.params.id, 'movimientos', 'id');
    res.json(await desligarTraspaso(id));
  }));

  // Eliminar: con el mismo historial que el bot (queda deshacible 24 horas) y reajustando el contador si era el pago de una cuota
  router.delete('/:id', ruta(async (req, res) => {
    const id = enteroPositivo(req.params.id, 'movimientos', 'id');
    const r = await eliminarRegistro('movimiento', id, req.sesion.chatId);
    if (!r.ok) throw errorDeSolicitud('movimientos', r.error, 404);
    res.json({ ok: true, eliminado: id, historial_id: r.historialId });
  }));

  return router;
}

// ---------------------------------------------------------------------------
// Resumen
// ---------------------------------------------------------------------------

function rutasResumen() {
  const router = express.Router();
  router.get('/', ruta(async (req, res) => {
    const hoy = fechaHoySantiago();
    const mesTexto = req.query.mes === undefined ? hoy.slice(0, 7) : String(req.query.mes);
    if (!MES.test(mesTexto)) throw errorDeSolicitud('resumen', 'mes debe tener la forma AAAA-MM');
    const [anio, mes] = mesTexto.split('-').map(Number);
    const esActual = mesTexto === hoy.slice(0, 7);

    const totales = await totalesDelMes(anio, mes);
    const gastos = await gastosDelMes(`${mesTexto}-01`);
    // El plan de ahorro del mes (el mismo del bot); si no está configurado, va null
    let plan = null;
    try {
      plan = (await obtenerPlan(esActual ? hoy : rangoDelMes(anio, mes).hasta)).resumen ?? null;
    } catch {
      plan = null;
    }
    // El último sueldo (dato chico del resumen) y, si el mes no tiene ingresos, la sugerencia de usarlo como ingreso base
    let ultimoSueldo = null;
    try {
      ultimoSueldo = (await ultimosIngresos(hoy)).sueldo;
    } catch {
      ultimoSueldo = null;
    }
    let ahorro = null;
    try {
      const a = await (await import('../ahorros.js')).resumenParaPlan();
      ahorro = { saldo: a.saldo, variacion: a.variacion, rendimiento: a.rendimiento, sin_datos: Boolean(a.sinDatos) };
    } catch {
      ahorro = null;
    }
    if (plan && esActual && ultimoSueldo && await sueldoSirveDeBase(ultimoSueldo)) {
      plan = {
        ...plan,
        alertas: (plan.alertas ?? []).map(a => (a.codigo === 'sin_ingresos'
          ? { ...a, mensaje: `${a.mensaje} ${preguntaIngresoBase(ultimoSueldo)}`, accion: { tipo: 'usar_ultimo_sueldo', monto: ultimoSueldo.monto, fecha: ultimoSueldo.fecha } }
          : a))
      };
    }
    // Los gastos fijos del mes: lo que se cobra en el mes, lo ya cobrado y lo pendiente
    let gastosFijos = null;
    try {
      const { estadoDelMes } = await import('../gastosFijos.js');
      gastosFijos = (await estadoDelMes(mesTexto, esActual ? hoy : rangoDelMes(anio, mes).hasta)).totales;
    } catch {
      gastosFijos = null;
    }
    res.json({
      mes: mesTexto,
      gastos_fijos: gastosFijos,
      ultimo_sueldo: ultimoSueldo,
      deudas: await totalesDeudas().catch(() => null),
      ingresos: totales.ingresos,
      gastos: totales.gastos,
      saldo: totales.saldo,
      otros_abonos: totales.otros_abonos,
      cuenta_principal: totales.cuenta_principal,
      aviso_principal: totales.aviso_principal,
      ahorro,
      gastos_por_categoria: gastos.categorias.map(c => ({ categoria: c.categoria, total: c.total })),
      tarjetas: gastos.tarjetas.map(t => ({ id: t.id, nombre: enmascararTexto(t.nombre), ultimos4: t.ultimos4 ?? null, usado: t.usado, cupo: t.cupo, disponible: t.disponible, porcentaje: t.porcentaje })),
      plan
    });
  }));
  return router;
}

// ---------------------------------------------------------------------------
// Cuentas
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Categorías
// ---------------------------------------------------------------------------

function rutasCategorias() {
  const router = express.Router();
  router.get('/', ruta(async (_req, res) => {
    const categorias = await listarCategorias();
    res.json({ categorias: categorias.map(c => ({ id: Number(c.id), nombre: c.nombre })) });
  }));
  return router;
}

// ---------------------------------------------------------------------------
// Cuotas
// ---------------------------------------------------------------------------

/** Una compra o una deuda lista para la API: lo común de resumenPago() sin datos sensibles */
const pagoPublico = (p) => ({
  id: p.id,
  modalidad: p.modalidad,
  nombre: enmascararTexto(p.nombre),
  nombre_real: enmascararTexto(p.nombre_real),
  nombre_mostrar: enmascararTexto(p.nombre_mostrar),
  acreedor: enmascararTexto(p.acreedor),
  total: p.total,
  pagado: p.pagado,
  saldo: p.saldo,
  terminada: p.terminada,
  progreso: p.progreso,
  proximo_pago: p.proximo_pago,
  grupo_id: p.grupo_id,
  fecha_inicio: p.fecha_inicio,
  ultimo_pago: p.ultimo_pago
});

function rutasCuotas() {
  const router = express.Router();

  // El «dato clave a buscar» de una compra en cuotas (cuota fija): { dato_clave: "Vivian" }; con texto vacío o null se quita
  router.patch('/:id', ruta(async (req, res) => {
    const id = enteroPositivo(req.params.id, 'cuotas', 'id');
    const b = req.body ?? {};
    if (b.modalidad !== undefined && b.modalidad !== 'cuota_fija') throw errorDeSolicitud('cuotas', 'Solo una cuota fija tiene dato clave');
    if (b.dato_clave !== undefined && b.dato_clave !== null && (typeof b.dato_clave !== 'string' || b.dato_clave.trim().length > 100)) {
      throw errorDeSolicitud('cuotas', 'dato_clave debe ser un texto de hasta 100 caracteres');
    }
    if (b.dato_clave === undefined) throw errorDeSolicitud('cuotas', 'No hay nada que cambiar: manda dato_clave');
    const { obtenerCompra, fijarDatoClave } = await import('../cuotas.js');
    if (!await obtenerCompra(id)) throw errorDeSolicitud('cuotas', 'Esa compra en cuotas no existe', 404);
    await fijarDatoClave(id, b.dato_clave);
    res.json({ id, dato_clave: enmascararTexto((await obtenerCompra(id)).dato_clave ?? null) });
  }));

  // Pagos por partes: las cuotas fijas (compras con tarjeta o con alguien) y los abonos libres (por ejemplo «le debo 300 mil a mi mamá»), cada uno con su modalidad
  router.get('/', ruta(async (_req, res) => {
    const todo = await listarPagosPorPartes();
    const detalles = todo.detalles;
    const publicas = detalles.map(d => ({
      id: Number(d.compra.id),
      modalidad: 'cuota_fija',
      nombre: nombreDeCompra(d.compra),
      nombre_real: d.compra.alias,
      nombre_mostrar: d.compra.nombre_mostrar ?? null,
      acreedor: enmascararTexto(d.compra.acreedor),
      monto_cuota: d.cuota,
      total_cuotas: d.total,
      cuotas_pagadas: d.pagadas,
      cuotas_restantes: d.quedan,
      pagado: d.pagado,
      se_debe: d.debe,
      terminada: d.terminada,
      grupo_id: d.compra.grupo_id ?? null,
      fecha_inicio: d.compra.fecha_inicio ? String(d.compra.fecha_inicio).slice(0, 10) : null,
      dia_pago: d.compra.dia_pago ?? null,
      cuenta_id: d.compra.cuenta_id ?? null,
      // «Dato clave a buscar»: con él se buscan primero los pagos de esta compra en las cartolas (opcional)
      dato_clave: enmascararTexto(d.compra.dato_clave ?? null)
    }));
    // El estado de cada cuota (pagada con su fecha y su movimiento de pago, facturada sin vencer, facturada impaga, futura o sin cartola)
    for (const c of publicas) {
      const e = await estadoDeCompra(c.id);
      c.de_cartola = Boolean(e?.deCartola);
      c.nota_contador = e?.contador?.nota ?? null;
      c.cuotas_detalle = (e?.cuotas ?? []).map(q => ({ numero: q.numero, estado: q.estado, fecha_cargo: q.fecha_cargo, vencimiento: q.vencimiento, pago: q.pago ?? null, anterior: q.anterior === true }));
    }

    const gruposPublicos = (await gruposConMiembros(todo)).map(g => ({
      id: g.id,
      nombre: g.nombre,
      acreedor: enmascararTexto(g.acreedor),
      cuota_mensual: g.cuota_mensual,
      pagado: g.pagado,
      se_debe: g.saldo,
      // `compras` (los ids de las cuotas fijas) se mantiene por compatibilidad; `miembros` trae las dos modalidades
      compras: g.miembros.filter(m => m.modalidad === 'cuota_fija').map(m => m.id),
      miembros: g.miembros
    }));

    const porTitular = new Map();
    for (const c of publicas) {
      const t = porTitular.get(c.acreedor) ?? { titular: c.acreedor, pagado: 0, se_debe: 0 };
      t.pagado += c.pagado;
      t.se_debe += c.se_debe;
      porTitular.set(c.acreedor, t);
    }
    const libres = todo.abonosLibres.map(pagoPublico);
    res.json({
      // Lo de siempre (cuotas fijas), ahora con `modalidad: 'cuota_fija'`
      compras: publicas,
      grupos: gruposPublicos,
      titulares: [...porTitular.values()],
      total: { pagado: publicas.reduce((s, c) => s + c.pagado, 0), se_debe: publicas.reduce((s, c) => s + c.se_debe, 0) },
      // Las dos modalidades con la misma forma (primero las cuotas fijas) y lo que se debe en total
      abonos_libres: libres,
      pagos: [...todo.cuotasFijas.map(pagoPublico), ...libres],
      prestamos_que_debes: todo.prestamosQueDebes.map(p => ({ persona: enmascararTexto(p.persona), saldo: p.saldo })),
      total_general: {
        pagado: publicas.reduce((s, c) => s + c.pagado, 0) + libres.reduce((s, c) => s + c.pagado, 0),
        se_debe: publicas.reduce((s, c) => s + c.se_debe, 0) + libres.reduce((s, c) => s + c.saldo, 0) + todo.prestamosQueDebes.reduce((s, p) => s + p.saldo, 0)
      }
    });
  }));

  // Crear un abono libre: { acreedor, total, nombre? } (por ejemplo «le debo 300 mil a mi mamá»)
  router.post('/', ruta(async (req, res) => {
    const b = req.body ?? {};
    const acreedor = typeof b.acreedor === 'string' ? b.acreedor.trim() : '';
    if (!acreedor || acreedor.length > 100) throw errorDeSolicitud('cuotas', 'acreedor es obligatorio (a quién le debes, máximo 100 caracteres)');
    const total = Math.round(Number(b.total));
    if (!Number.isFinite(total) || total <= 0 || total > 1e12) throw errorDeSolicitud('cuotas', 'total debe ser un número mayor que 0');
    if (b.nombre !== undefined && b.nombre !== null && (typeof b.nombre !== 'string' || b.nombre.length > 200)) throw errorDeSolicitud('cuotas', 'nombre debe ser un texto de hasta 200 caracteres');
    const creada = await crearDeuda({ acreedor, montoTotal: total, descripcion: b.nombre ? b.nombre.trim() : null, fecha: fechaHoySantiago() });
    if (!creada.ok) throw errorDeSolicitud('cuotas', creada.error);
    const deuda = await obtenerDeuda(creada.id);
    res.status(201).json({ pago: pagoPublico(resumenPago({ ...deuda, modalidad: 'abono_libre' })) });
  }));

  // Los abonos de un pago por partes con abonos libres (el id es el de ese pago, tal como sale en `abonos_libres`)
  router.get('/:id/abonos', ruta(verAbonos));
  router.post('/:id/abonos', ruta(crearAbonoDeDeuda));

  return router;
}

// ---------------------------------------------------------------------------
// Deudas
// ---------------------------------------------------------------------------

const deudaPublica = (d) => ({
  tipo: 'deuda_libre',
  id: d.id,
  persona: enmascararTexto(d.acreedor),
  descripcion: enmascararTexto(d.descripcion ?? null),
  monto_total: d.monto_total,
  abonado: d.abonado,
  pendiente: d.pendiente,
  ultimo_abono: d.ultimoAbono,
  fecha_inicio: d.fecha_inicio ? String(d.fecha_inicio).slice(0, 10) : null,
  activa: d.activa
});

/** GET de los abonos de un pago por partes con abonos libres (también /deudas/:id/abonos, obsoleto) */
async function verAbonos(req, res) {
  const id = enteroPositivo(req.params.id, 'cuotas', 'id');
  const deuda = await obtenerDeuda(id);
  if (!deuda) throw errorDeSolicitud('cuotas', 'Ese pago por partes no existe', 404);
  const abonos = await listarAbonos(id);
  res.json({
    deuda: deudaPublica(deuda),
    pago: pagoPublico(resumenPago({ ...deuda, modalidad: 'abono_libre' })),
    abonos: abonos.map(a => ({ id: a.id, monto: a.monto, fecha: a.fecha, movimiento_id: a.movimiento_id ? Number(a.movimiento_id) : null, con_comprobante: a.conArchivo }))
  });
}

/**
 * POST de un abono (también /deudas/:id/abonos, obsoleto). La transferencia es el gasto (un movimiento normal) y el abono solo la vincula a la deuda: sin
 * crear_transferencia no crea ningún movimiento; con crear_transferencia crea el gasto y lo liga, en una transacción.
 */
async function crearAbonoDeDeuda(req, res) {
  const id = enteroPositivo(req.params.id, 'cuotas', 'id');
  const deuda = await obtenerDeuda(id);
  if (!deuda) throw errorDeSolicitud('cuotas', 'Ese pago por partes no existe', 404);
  if (!deuda.activa) throw errorDeSolicitud('cuotas', 'Ese pago por partes está cerrado', 409);

  const b = req.body ?? {};
  const monto = Math.round(Number(b.monto));
  if (!Number.isFinite(monto) || monto <= 0 || monto > 1e12) throw errorDeSolicitud('cuotas', 'monto debe ser un número mayor que 0');
  const fecha = b.fecha === undefined ? fechaHoySantiago() : b.fecha;
  if (!fechaValida(fecha)) throw errorDeSolicitud('cuotas', 'fecha debe ser AAAA-MM-DD');
  const actualizada = async () => {
    const d = await obtenerDeuda(id);
    return { deuda: deudaPublica(d), pago: pagoPublico(resumenPago({ ...d, modalidad: 'abono_libre' })) };
  };

  if (b.crear_transferencia === true) {
    if (b.movimiento_id !== undefined && b.movimiento_id !== null) {
      throw errorDeSolicitud('cuotas', 'Usa crear_transferencia o movimiento_id, no los dos');
    }
    const cuentaId = enteroPositivo(b.cuenta_id, 'cuotas', 'cuenta_id (crear_transferencia la exige)');
    const descripcion = `Transferencia a ${deuda.acreedor} (abono a deuda)`;
    const categoriaId = (await categoriaPorReglas(descripcion))?.id ?? null;
    const r = await registrarAbonoConTransferencia({ deuda, cuentaId, monto, fecha, categoriaId });
    if (!r.ok) throw errorDeSolicitud('cuotas', r.error, r.estado ?? 400);
    res.status(201).json({
      abono: { id: r.abonoId, monto, fecha, movimiento_id: r.movimientoId },
      movimiento: await movimientoPorId(r.movimientoId),
      ...(await actualizada())
    });
    return;
  }

  let movimientoId = null;
  if (b.movimiento_id !== undefined && b.movimiento_id !== null) {
    movimientoId = enteroPositivo(b.movimiento_id, 'cuotas', 'movimiento_id');
    const mov = await movimientoPorId(movimientoId);
    if (!mov) throw errorDeSolicitud('cuotas', 'La transferencia (movimiento_id) no existe', 404);
    if (mov.tipo !== 'cargo') throw errorDeSolicitud('cuotas', 'Solo un cargo (la transferencia) puede abonarse a una deuda');
  }
  const r = await registrarAbono({ deudaId: id, movimientoId, monto, fecha });
  if (!r.ok) throw errorDeSolicitud('cuotas', r.error, 409);
  res.status(201).json({ abono: { id: r.id, monto, fecha, movimiento_id: movimientoId }, ...(await actualizada()) });
}

function rutasDeudas() {
  const router = express.Router();

  // Solo lo que te deben (préstamos que hiciste). Lo que tú debes está en /cuotas («Pagos por partes»), también los préstamos que debes.
  router.get('/', ruta(async (_req, res) => {
    const resumen = (await resumenDeudas()).filter(r => r.saldo > 0.5);
    const teDeben = resumen.sort((a, b) => b.saldo - a.saldo)
      .map(r => ({ tipo: 'prestamo', persona: enmascararTexto(r.persona), saldo: r.saldo, prestado: r.movimientos, pagado: r.pagos }));
    res.json({ te_deben: teDeben, total_te_deben: teDeben.reduce((s, d) => s + d.saldo, 0) });
  }));

  // OBSOLETO: los abonos ahora se leen y se crean en /cuotas/:id/abonos; estos dos se mantienen como alias por compatibilidad
  router.get('/:id/abonos', ruta(verAbonos));
  router.post('/:id/abonos', ruta(crearAbonoDeDeuda));

  return router;
}

export { rutasMovimientos, rutasResumen, rutasCategorias, rutasCuotas, rutasDeudas };
