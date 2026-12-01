/**
 * /api/v1/gastos-fijos: lo que pagas todos los meses (arriendo, Netflix, internet...), con su estado del mes.
 *   GET    /gastos-fijos?mes=AAAA-MM   la lista con el estado del mes (cobrado / pendiente / pausado / no aplica) y los totales
 *   POST   /gastos-fijos               { nombre, monto, monto_aproximado?, categoria_id?, cuenta_id?, dia_pago?, frecuencia?, mes_inicio?, glosa? }
 *   PATCH  /gastos-fijos/:id           los mismos campos, todos opcionales; `activo: false` lo pausa y `activo: true` lo reactiva
 *   DELETE /gastos-fijos/:id           lo elimina (los movimientos no se tocan)
 * Reutiliza planAhorro.js (alta, edición y validación) y gastosFijos.js (estado del mes). Los pagos por partes NO son gastos fijos.
 */

import express from 'express';
import { ruta, errorDeSolicitud } from './errores.js';
import { enmascararTexto } from './mascara.js';
import { fechaHoySantiago } from '../telegram/fechas.js';
import { validarGastoFijo, crearGastoFijo, actualizarGastoFijo } from '../planAhorro.js';
import { estadoDelMes, listarTodosLosFijos } from '../gastosFijos.js';

const MES = /^\d{4}-(0[1-9]|1[0-2])$/;

async function consulta() {
  return (await import('../db.js')).query;
}

function publico(g) {
  return {
    id: g.id,
    nombre: enmascararTexto(g.nombre),
    monto: g.monto,
    monto_aproximado: g.monto_aproximado,
    categoria_id: g.categoria_id,
    categoria: g.categoria_nombre ?? null,
    cuenta_id: g.cuenta_id,
    cuenta: enmascararTexto(g.cuenta_nombre ?? null),
    dia_pago: g.dia_pago,
    frecuencia: g.frecuencia,
    mes_inicio: g.mes_inicio,
    // La glosa con que se reconoce en las cartolas (si no hay, se usa el nombre)
    glosa: enmascararTexto(g.palabras_clave ?? null),
    // La persona a quien se le paga o se le transfiere (opcional) y el «dato clave a buscar» (opcional): con ellos se buscan los pagos en las cartolas
    destinatario: enmascararTexto(g.destinatario ?? null),
    dato_clave: enmascararTexto(g.dato_clave ?? null),
    activo: g.activo,
    aplica: g.aplica,
    estado: g.estado,
    fecha_esperada: g.fecha_esperada,
    atrasado: g.atrasado,
    movimiento_id: g.movimiento_id,
    fecha_cobro: g.fecha_cobro,
    monto_cobrado: g.monto_cobrado,
    cobro_distinto: g.cobro_distinto
  };
}

function idDe(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw errorDeSolicitud('gastos-fijos', 'id debe ser un número entero positivo');
  return id;
}

/** El cuerpo con `glosa` como alias de palabras_clave */
function cuerpo(b) {
  const salida = { ...(b ?? {}) };
  if (salida.glosa !== undefined && salida.palabras_clave === undefined) salida.palabras_clave = salida.glosa ?? '';
  delete salida.glosa;
  return salida;
}

async function verificarReferencias(valores) {
  const query = await consulta();
  if (valores.categoria_id) {
    const [f] = await query('SELECT id FROM categorias WHERE id = ?', [valores.categoria_id]);
    if (!f[0]) throw errorDeSolicitud('gastos-fijos', 'categoria_id no existe');
  }
  if (valores.cuenta_id) {
    const [f] = await query('SELECT id FROM cuentas WHERE id = ?', [valores.cuenta_id]);
    if (!f[0]) throw errorDeSolicitud('gastos-fijos', 'cuenta_id no existe');
  }
}

export function rutasGastosFijos() {
  const router = express.Router();

  router.get('/', ruta(async (req, res) => {
    const hoy = fechaHoySantiago();
    const mes = req.query.mes === undefined ? hoy.slice(0, 7) : String(req.query.mes);
    if (!MES.test(mes)) throw errorDeSolicitud('gastos-fijos', 'mes debe tener la forma AAAA-MM');
    const { gastos, totales } = await estadoDelMes(mes, mes === hoy.slice(0, 7) ? hoy : `${mes}-28`);
    res.json({ mes, gastos: gastos.map(publico), totales });
  }));

  router.post('/', ruta(async (req, res) => {
    const datos = validarGastoFijo(cuerpo(req.body));
    if (!datos.ok) throw errorDeSolicitud('gastos-fijos', datos.error);
    await verificarReferencias(datos.valores);
    const id = await crearGastoFijo(datos.valores);
    const { gastos } = await estadoDelMes();
    res.status(201).json({ gasto: publico(gastos.find(g => g.id === Number(id))) });
  }));

  router.patch('/:id', ruta(async (req, res) => {
    const id = idDe(req);
    const actual = (await listarTodosLosFijos()).find(g => g.id === id);
    if (!actual) throw errorDeSolicitud('gastos-fijos', 'Ese gasto fijo no existe', 404);
    const b = cuerpo(req.body);
    // Lo que no viene se queda como estaba
    const mezcla = {
      nombre: actual.nombre, monto: actual.monto, dia_pago: actual.dia_pago, categoria_id: actual.categoria_id, cuenta_id: actual.cuenta_id,
      palabras_clave: actual.palabras_clave, frecuencia: actual.frecuencia, mes_inicio: actual.mes_inicio, monto_aproximado: actual.monto_aproximado,
      dato_clave: actual.dato_clave,
      ...Object.fromEntries(Object.entries(b).filter(([k]) => ['nombre', 'monto', 'dia_pago', 'categoria_id', 'cuenta_id', 'palabras_clave', 'frecuencia', 'mes_inicio', 'monto_aproximado', 'dato_clave', 'destinatario'].includes(k)))
    };
    // Un gasto que pasa a no ser mensual cuenta desde este mes, salvo que se diga otro
    if (mezcla.frecuencia !== 'mensual' && !mezcla.mes_inicio) mezcla.mes_inicio = Number(fechaHoySantiago().slice(5, 7));
    const datos = validarGastoFijo(mezcla);
    if (!datos.ok) throw errorDeSolicitud('gastos-fijos', datos.error);
    if (b.activo !== undefined && typeof b.activo !== 'boolean') throw errorDeSolicitud('gastos-fijos', 'activo debe ser verdadero o falso');
    await verificarReferencias(datos.valores);
    await actualizarGastoFijo(id, datos.valores, b.activo ?? actual.activo);
    const { gastos } = await estadoDelMes();
    res.json({ gasto: publico(gastos.find(g => g.id === id)) });
  }));

  router.delete('/:id', ruta(async (req, res) => {
    const id = idDe(req);
    const query = await consulta();
    const [f] = await query('SELECT id FROM gastos_fijos WHERE id = ?', [id]);
    if (!f[0]) throw errorDeSolicitud('gastos-fijos', 'Ese gasto fijo no existe', 404);
    // Los movimientos que estaban marcados como su pago quedan como están, sin la marca
    await query('UPDATE movimientos SET gasto_fijo_id = NULL WHERE gasto_fijo_id = ?', [id]);
    await query('DELETE FROM gastos_fijos WHERE id = ?', [id]);
    res.json({ ok: true, eliminado: id });
  }));

  return router;
}
