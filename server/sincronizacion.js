/**
 * Sincronizar: vuelve a leer cartolas, capturas y respaldos guardados, los compara con lo registrado y deja un informe.
 * 'revisar' no cambia datos financieros. 'aplicar' solo hace cambios reversibles (marca duplicados, liga traspasos de alta
 * confianza, recalcula contadores y liga abonos) después de un respaldo. Nunca borra movimientos.
 *
 * Cada problema dice la cuenta, la fecha, el monto, el origen, el archivo, qué no cuadra, por qué y si se aplicó o quedó en espera.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fechaHoySantiago, sumarDias, diaSemana } from './telegram/fechas.js';
import { cartolaSinVencer, nombreDeMes } from './cartolaAdelantada.js';
import { normalizar } from './telegram/cuentas.js';
import { claveMovimiento, datosDeEstado, montoTotalFacturadoDeEstado } from './cartolas.js';
import { parsearTextoMercadoPago, huellaFila } from './capturasMercadoPago.js';
import { detectarTraspasos } from './traspasos.js';
import { describirError } from './telegram/errores.js';
import { rutaRaiz, dentroDe } from './storage.js';
import { crearRespaldo } from './reset.js';
import { ejecutarCorrecciones, lineasDeCorrecciones } from './correccionesDatos.js';

/** Las tablas donde Sincronizar busca a quién pertenece cada archivo del storage */
export const TABLAS_BUSCADAS = 'archivos_importados (cartolas), cargas (archivos subidos por Carga), capturas_ahorro, respaldos_ingreso, saldos_ahorro y movimientos (importado_de y archivo_respaldo)';

const CALIDAD = { cartola: 5, respaldo: 4, manual: 3, captura: 2, texto: 1 };

function fallo(causa, estado = 409) {
  return Object.assign(new Error(causa), { paso: 'sincronizar', estado, esValidacion: true });
}

async function consulta() {
  return (await import('./db.js')).query;
}

const dinero = (n) => {
  const r = Math.round(Number(n) || 0);
  return `${r < 0 ? '-' : ''}$${Math.abs(r).toLocaleString('es-CL')}`;
};

const fechaCL = (iso) => {
  const m = String(iso ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(iso ?? '');
};

export function enRango(fecha, desde, hasta) {
  const f = String(fecha ?? '').slice(0, 10);
  if (!f) return !desde && !hasta;
  if (desde && f < desde) return false;
  if (hasta && f > hasta) return false;
  return true;
}

export function glosaParecida(a, b) {
  const x = normalizar(a).replace(/\s+/g, ' ').trim();
  const y = normalizar(b).replace(/\s+/g, ' ').trim();
  if (x.length < 3 || y.length < 3) return false;
  if (x === y || x.includes(y) || y.includes(x)) return true;
  const tokens = (s) => s.split(' ').filter((t) => t.length > 3);
  const ta = tokens(x);
  const tb = new Set(tokens(y));
  if (ta.length === 0 || tb.size === 0) return false;
  const comunes = ta.filter((t) => tb.has(t)).length;
  return comunes > 0 && comunes / Math.min(ta.length, tb.size) >= 0.5;
}

export function origenDe(m) {
  const ruta = String(m.importado_de || '');
  if (m.huella || ruta.includes('finanzas/ahorros')) return 'captura';
  if (m.importado_de) return 'cartola';
  if (m.texto) return 'texto';
  if (m.respaldo) return 'respaldo';
  return 'manual';
}

export function calidadDe(m) {
  return CALIDAD[origenDe(m)] ?? 0;
}

/** Suma días hábiles (lunes a viernes; un feriado cuenta como hábil, igual que el calce de traspasos). */
export function sumarDiasHabiles(iso, dias) {
  let cursor = String(iso).slice(0, 10);
  let faltan = dias;
  while (faltan > 0) {
    cursor = sumarDias(cursor, 1);
    const dia = diaSemana(cursor);
    if (dia !== 0 && dia !== 6) faltan -= 1;
  }
  return cursor;
}

function mesesEntre(desde, hasta) {
  const salida = [];
  let anio = Number(String(desde).slice(0, 4));
  let mes = Number(String(desde).slice(5, 7));
  const fin = String(hasta).slice(0, 7);
  while (`${anio}-${String(mes).padStart(2, '0')}` <= fin && salida.length < 24) {
    salida.push(`${anio}-${String(mes).padStart(2, '0')}`);
    mes += 1;
    if (mes === 13) { mes = 1; anio += 1; }
  }
  return salida;
}

/** Monto de «MONTO TOTAL FACTURADO A PAGAR» en el texto de un estado de cuenta (nunca el del período anterior ni sumas parciales). null si no se puede leer. */
export function montoTotalFacturado(texto) {
  return montoTotalFacturadoDeEstado(texto);
}

export function esCargoTransferencia(m) {
  if (m.tipo !== 'cargo' || m.duplicado_de) return false;
  if (['transferencia_terceros', 'transferencia_propia', 'pago_tarjeta'].includes(m.tipo_movimiento)) return true;
  return /transferencia|traspaso|\btef\b|pago de tarjeta|pago tarjeta/.test(normalizar(m.descripcion));
}

/**
 * Calza cada cartola con la transferencia de su total. Puro: no escribe.
 * Una transferencia solo puede ser de una cartola: si cae en dos ventanas, no se elige.
 * La ventana es desde la facturación hasta el vencimiento más 5 días hábiles, y el mes de la
 * transferencia tiene que ser uno de los meses de esa ventana.
 */
export function calzarPagosDeCartola({ cartolas, transferencias, hoy, rechazados = new Set() }) {
  const preparadas = cartolas.map((c) => {
    const fin = c.vencimiento ? sumarDiasHabiles(c.vencimiento, 5) : null;
    return { ...c, fin, meses: c.facturacion && fin ? mesesEntre(c.facturacion, fin) : [] };
  });
  const enVentana = (t, c) => c.facturacion && c.fin && t.fecha >= c.facturacion && t.fecha <= c.fin && c.meses.includes(String(t.fecha).slice(0, 7));
  const calces = [];
  const problemas = [];
  const preguntas = [];
  const yaPagadas = [];
  const usados = new Set();

  for (const c of preparadas) {
    if (!c.facturacion || !c.vencimiento || !c.total) continue;
    const dentro = transferencias.filter((t) => enVentana(t, c) && !usados.has(t.id) && !rechazados.has(`${t.id}:${c.id}`));
    const deOtra = (t) => preparadas.some((otra) => otra.id !== c.id && otra.facturacion && enVentana(t, otra));
    const exactosTodos = dentro.filter((t) => Math.round(Number(t.monto)) === Math.round(Number(c.total)));
    const exactos = exactosTodos.filter((t) => !deOtra(t));
    const yaLigado = (t) => t.tipo_movimiento === 'pago_tarjeta' && Number(t.cuenta_destino_id) === Number(c.cuenta_id);
    const libres = exactos.filter((t) => !yaLigado(t));
    if (libres.length === 0 && exactos.length > 0) {
      for (const t of exactos) usados.add(t.id);
      // El pago ya estaba ligado: igual se anota en la cartola (así sus cuotas quedan pagadas)
      yaPagadas.push({ cartola: c, transferencia: exactos[0] });
      continue;
    }
    if (libres.length > 1) {
      for (const t of libres) usados.add(t.id);
      preguntas.push({ cartola: c, candidatos: libres });
      problemas.push({
        cartola: c,
        mensaje: `Cartola ${c.periodo} de ${c.nombre} por ${dinero(c.total)}: hay ${libres.length} cargos de ese monto. Hay que elegir uno en /pendientes, o ninguno.`,
        por_que: 'Más de un cargo con el total facturado en la ventana de esta cartola',
        accion: 'Preguntar en /pendientes cuál es el pago'
      });
      continue;
    }
    if (exactosTodos.length > 1 || (exactosTodos.length === 1 && exactos.length === 0)) {
      problemas.push({
        cartola: c,
        mensaje: `Cartola ${c.periodo} de ${c.nombre} por ${dinero(c.total)}: hay ${exactosTodos.length} cargo${exactosTodos.length === 1 ? '' : 's'} de ese monto y no queda uno solo para este período. No elijo.`,
        por_que: 'El mismo cargo cae en la ventana de otra cartola',
        accion: 'Preguntar cuál es el pago'
      });
      continue;
    }
    if (libres.length === 1 && esCargoTransferencia(libres[0])) {
      usados.add(libres[0].id);
      calces.push({ cartola: c, transferencia: libres[0] });
      continue;
    }
    if (libres.length === 1) {
      usados.add(libres[0].id);
      preguntas.push({ cartola: c, candidatos: libres });
      problemas.push({
        cartola: c,
        transferencia: libres[0],
        mensaje: preguntaDePago(libres[0], c),
        por_que: 'El monto y la fecha calzan, pero la glosa no dice transferencia ni pago de tarjeta',
        accion: 'Preguntar en /pendientes si es el pago'
      });
      continue;
    }
    const exclusivos = dentro.filter((t) => !deOtra(t));
    const distintos = exclusivos.filter((t) => esCargoTransferencia(t) && Math.round(Number(t.monto)) !== Math.round(Number(c.total)));
    if (distintos.length > 0) {
      for (const t of distintos) {
        const diferencia = Math.round(Number(t.monto) - Number(c.total));
        problemas.push({
          cartola: c,
          transferencia: t,
          mensaje: `Transferencia del ${fechaCL(t.fecha)} por ${dinero(t.monto)} no calza con el total facturado ${dinero(c.total)} de la cartola ${c.periodo}: diferencia ${dinero(diferencia)}.`,
          por_que: 'El monto no es el total facturado (pago parcial o mayor)',
          accion: 'No ligarla sola'
        });
      }
      continue;
    }
    const adelantada = c.sinVencer || String(c.vencimiento) >= String(hoy);
    if (!adelantada) {
      problemas.push({
        cartola: c,
        mensaje: `Cartola ${c.periodo} de ${c.nombre}: no hay transferencia por ${dinero(c.total)} y ya venció el ${fechaCL(c.vencimiento)}.`,
        por_que: 'La cartola venció y no apareció el pago por el total',
        accion: 'Revisar el pago en la cuenta de origen'
      });
    }
  }
  return { calces, problemas, preguntas, yaPagadas };
}

function periodoVisible(periodo) {
  const [anio, mes] = String(periodo ?? '').split('-');
  return mes && anio ? `${mes}-${anio}` : String(periodo ?? '');
}

function fechaCorta(iso) {
  const m = String(iso ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}-${m[2]}` : fechaCL(iso);
}

function preguntaDePago(cargo, cartola) {
  return `¿Este cargo de ${dinero(cargo.monto)} del ${fechaCorta(cargo.fecha)} en ${cartola.cuentaOrigen} es el pago de la cartola de la tarjeta ${cartola.ultimos4} del periodo ${periodoVisible(cartola.periodo)}?`;
}

/** Regla 4c, solo para el pago del total: el periodo o el mes de vencimiento son posteriores al mes actual. */
export function cartolaEnMesPosterior(cartola, hoy) {
  const mes = String(hoy).slice(0, 7);
  const periodo = String(cartola.periodo || cartola.facturacion || '').slice(0, 7);
  const mesVence = String(cartola.vencimiento || '').slice(0, 7);
  return Boolean((periodo && periodo > mes) || (mesVence && mesVence > mes));
}

function primerDiaDelMes(iso) {
  const m = String(iso ?? '').match(/^(\d{4})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-01` : null;
}

function preguntaAdelantada(cartola, hoy) {
  // El nombre del mes («enero»), no el número («01»)
  const mes = nombreDeMes(String(cartola.vencimiento).slice(0, 7));
  return `Hoy es ${fechaCorta(hoy)} y la última cartola de la tarjeta ${cartola.ultimos4} es del periodo ${periodoVisible(cartola.periodo)}. ¿La salto y la dejamos para ${mes}?`;
}

/** Diferencia entre dos saldos informados y los movimientos de por medio. El primero es el ancla. */
export function conciliarPuntos(nombre, puntos, movimientos) {
  const ordenados = [...puntos].sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
  const problemas = [];
  for (let i = 1; i < ordenados.length; i++) {
    const previo = ordenados[i - 1];
    const actual = ordenados[i];
    let neto = 0;
    for (const m of movimientos) {
      const f = String(m.fecha).slice(0, 10);
      if (f <= String(previo.fecha).slice(0, 10) || f > String(actual.fecha).slice(0, 10)) continue;
      neto += Number(m.delta);
    }
    const calculado = Number(previo.saldo) + neto;
    const diferencia = Math.round(Number(actual.saldo) - calculado);
    if (diferencia === 0) continue;
    problemas.push({
      tipo: 'saldo',
      cuenta: nombre,
      cuenta_id: actual.cuenta_id ?? null,
      fecha: String(actual.fecha).slice(0, 10),
      monto: diferencia,
      origen: actual.origen || 'captura',
      archivo: actual.archivo ?? null,
      mensaje: `Cuenta ${nombre}: saldo calculado ${dinero(calculado)} vs informado ${dinero(actual.saldo)} el ${fechaCL(actual.fecha)}, diferencia ${dinero(diferencia)}. Posible movimiento faltante entre el ${fechaCL(previo.fecha)} y el ${fechaCL(actual.fecha)}`,
      que_no_cuadra: 'El saldo informado no coincide con el saldo anterior más los movimientos del tramo',
      por_que: `Faltan o sobran ${dinero(diferencia)} entre el ${fechaCL(previo.fecha)} y el ${fechaCL(actual.fecha)}`,
      accion_sugerida: 'Revisar si falta un movimiento en ese tramo',
      estado: 'pendiente'
    });
  }
  return problemas;
}

function resolverRuta(relativa) {
  if (!relativa) return null;
  const raiz = rutaRaiz();
  const abs = path.resolve(raiz, String(relativa));
  return dentroDe(raiz, abs) ? abs : null;
}

async function leerBuffer(relativa) {
  const abs = resolverRuta(relativa);
  if (!abs) return { ok: false, causa: 'la ruta queda fuera del storage' };
  try {
    return { ok: true, buffer: await fs.readFile(abs), abs };
  } catch (error) {
    return { ok: false, causa: error.code === 'ENOENT' ? 'el archivo no está en el storage' : 'no pude leer el archivo' };
  }
}

function problemaBase(extra) {
  return {
    tipo: 'integridad', cuenta: null, cuenta_id: null, fecha: null, monto: null, origen: null, archivo: null,
    movimiento_id: null, que_no_cuadra: '', por_que: '', accion_sugerida: '', estado: 'pendiente', ...extra
  };
}

let corriendo = null;

export function sincronizacionEnCurso() {
  return corriendo !== null;
}

function validarPedido({ modo = 'revisar', desde = null, hasta = null } = {}) {
  if (!['revisar', 'aplicar'].includes(modo)) throw fallo('modo debe ser revisar o aplicar', 400);
  const fecha = (v, nombre) => {
    if (v === null || v === undefined || v === '') return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw fallo(`${nombre} debe ser AAAA-MM-DD`, 400);
    return String(v);
  };
  const d = fecha(desde, 'desde');
  const h = fecha(hasta, 'hasta');
  if (d && h && d > h) throw fallo('desde no puede ser posterior a hasta', 400);
  return { modo, desde: d, hasta: h };
}

function fechaAhora(ms = Date.now()) {
  const texto = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(new Date(ms));
  return texto.replace(' ', 'T');
}

export async function pedirSincronizacion(pedido = {}) {
  const opciones = validarPedido(pedido);
  if (corriendo) throw fallo('Ya hay una sincronización en curso');
  const query = await consulta();
  const ahora = Date.now();
  const [r] = await query(
    `INSERT INTO sincronizaciones (fecha, modo, desde_fecha, hasta_fecha, estado, resumen, detalle, creado)
     VALUES (?, ?, ?, ?, 'en_curso', ?, ?, ?)`,
    [fechaAhora(ahora), opciones.modo, opciones.desde, opciones.hasta, JSON.stringify({ fase: 'empezando', hecho: 0, total: 0 }), JSON.stringify({ problemas: [], cambios: [] }), ahora]
  );
  const id = Number(r.insertId);
  corriendo = ejecutar(id, opciones).finally(() => { corriendo = null; });
  return { id, estado: 'en_curso', modo: opciones.modo, desde: opciones.desde, hasta: opciones.hasta };
}

async function guardar(id, campos) {
  const query = await consulta();
  const sets = [];
  const params = [];
  for (const [k, v] of Object.entries(campos)) {
    sets.push(`${k} = ?`);
    params.push(v);
  }
  params.push(id);
  await query(`UPDATE sincronizaciones SET ${sets.join(', ')} WHERE id = ?`, params);
}

function resumir(problemas, modo) {
  const aplicados = problemas.filter((p) => p.estado === 'aplicado');
  const duplicados = aplicados.filter((p) => p.tipo === 'duplicado').length;
  const traspasos = aplicados.filter((p) => p.tipo === 'traspaso').length;
  const saldos = problemas.filter((p) => p.tipo === 'saldo');
  const abiertas = problemas.filter((p) => p.estado !== 'aplicado').length;
  const partes = [];
  if (duplicados) partes.push(`${duplicados} duplicado${duplicados === 1 ? '' : 's'} ligado${duplicados === 1 ? '' : 's'}`);
  const correcciones = aplicados.filter((p) => p.tipo === 'correccion').length;
  if (correcciones) partes.push(`${correcciones} corrección${correcciones === 1 ? '' : 'es'} de cartolas`);
  if (traspasos) partes.push(`${traspasos} traspaso${traspasos === 1 ? '' : 's'} calzado${traspasos === 1 ? '' : 's'}`);
  const pagosCartola = aplicados.filter((p) => p.tipo === 'pago_cartola').length;
  if (pagosCartola) partes.push(`${pagosCartola} pago${pagosCartola === 1 ? '' : 's'} de cartola ligado${pagosCartola === 1 ? '' : 's'}`);
  if (saldos.length) {
    const cuenta = saldos[0].cuenta || 'una cuenta';
    partes.push(`${saldos.length} diferencia${saldos.length === 1 ? '' : 's'} de saldo${saldos.length === 1 ? ` en ${cuenta}` : ''}`);
  }
  const texto = partes.length ? partes.join(', ') : (abiertas === 0 ? 'Todo cuadra' : `${abiertas} diferencia${abiertas === 1 ? '' : 's'} en espera`);
  return { modo, duplicados, traspasos, diferencias_saldo: saldos.length, problemas: problemas.length, aplicados: aplicados.length, pendientes: abiertas, texto, fase: 'lista' };
}

export async function ejecutar(id, opciones) {
  const problemas = [];
  const cambios = [];
  try {
    const query = await consulta();
    const { modo, desde, hasta } = opciones;
    if (modo === 'aplicar') {
      await guardar(id, { resumen: JSON.stringify({ fase: 'respaldo', hecho: 0, total: 0, texto: 'Creando el respaldo' }) });
      const respaldo = await crearRespaldo('sincronizacion');
      await guardar(id, { respaldo: respaldo.ruta });
      cambios.push({ tipo: 'respaldo', ruta: respaldo.ruta });
    }

    const [cuentas] = await query('SELECT id, nombre, nombre_mostrar, tipo, banco FROM cuentas');
    const nombreCuenta = new Map(cuentas.map((c) => [Number(c.id), c.nombre_mostrar || c.nombre]));
    const [movs] = await query(
      `SELECT id, cuenta_id, fecha, descripcion, monto, tipo, tipo_movimiento, importado_de, archivo_respaldo, huella, traspaso_id, estado_calce, duplicado_de, compra_cuota_id, numero_cuota
       FROM movimientos`
    );
    const movimientos = movs.map((m) => ({
      ...m,
      id: Number(m.id),
      cuenta_id: Number(m.cuenta_id),
      fecha: String(m.fecha).slice(0, 10),
      monto: Number(m.monto),
      texto: false,
      respaldo: false
    }));
    const [textos] = await query(`SELECT registro_id FROM mensajes_registro WHERE tipo = 'movimiento'`).catch(() => [[]]);
    const deTexto = new Set((textos || []).map((t) => Number(t.registro_id)));
    const [respaldosLigados] = await query('SELECT movimiento_id FROM respaldos_ingreso WHERE movimiento_id IS NOT NULL');
    const deRespaldo = new Set(respaldosLigados.map((r) => Number(r.movimiento_id)));
    for (const m of movimientos) {
      if (deTexto.has(m.id) && !m.importado_de && !m.huella) m.texto = true;
      if (deRespaldo.has(m.id)) m.respaldo = true;
    }

    await leerArchivos({ id, problemas, movimientos, nombreCuenta, desde, hasta, modo, cambios });
    await correccionesDeCartolas({ problemas, modo, cambios });
    await duplicadosCruzados({ problemas, movimientos, nombreCuenta, desde, hasta, modo, cambios });
    await traspasosDelRango({ id, problemas, movimientos, nombreCuenta, desde, hasta, modo, cambios });
    await pagosDeCartola({ id, problemas, nombreCuenta, desde, hasta, modo, cambios, hoy: fechaHoySantiago() });
    if (modo === 'aplicar') await (await import('./estadoCuotas.js')).recalcularContadores(fechaHoySantiago());
    await cuotasImpagasDeCartolas({ problemas, nombreCuenta, hoy: fechaHoySantiago() });
    await gastosFijosDeSincronizacion({ problemas, modo, cambios });
    await cuotasYAbonos({ problemas, nombreCuenta, desde, hasta, modo, cambios });
    await saldos({ problemas, nombreCuenta, desde, hasta });
    await integridad({ problemas, movimientos, nombreCuenta, desde, hasta });

    const resumen = resumir(problemas, modo);
    await guardar(id, { estado: 'lista', resumen: JSON.stringify(resumen), detalle: JSON.stringify({ problemas, cambios }) });
    return { id, estado: 'lista', resumen, problemas };
  } catch (error) {
    const d = describirError(error, 'sincronizar', 'la sincronización');
    problemas.push(problemaBase({
      tipo: 'archivo', mensaje: d.causa, que_no_cuadra: 'La sincronización se detuvo', por_que: d.causa, accion_sugerida: 'Reintentar', archivo: null
    }));
    await guardar(id, {
      estado: 'error',
      resumen: JSON.stringify({ fase: 'error', texto: d.causa, problemas: problemas.length }),
      detalle: JSON.stringify({ problemas, cambios })
    }).catch(() => {});
    return { id, estado: 'error' };
  }
}

async function leerArchivos({ id, problemas, movimientos, nombreCuenta, desde, hasta, modo, cambios }) {
  const query = await consulta();
  const archivos = [];
  const [cartolas] = await query('SELECT id, cuenta_id, ruta_archivo, periodo_desde, periodo_hasta, nombre_archivo FROM archivos_importados WHERE ruta_archivo IS NOT NULL');
  for (const c of cartolas) {
    if (c.periodo_hasta && desde && String(c.periodo_hasta).slice(0, 10) < desde) continue;
    if (c.periodo_desde && hasta && String(c.periodo_desde).slice(0, 10) > hasta) continue;
    archivos.push({ clase: 'cartola', ruta: c.ruta_archivo, cuenta_id: Number(c.cuenta_id), nombre: c.nombre_archivo || c.ruta_archivo });
  }
  const [capturas] = await query('SELECT id, cuenta_id, archivo, fecha, tipo FROM capturas_ahorro');
  for (const c of capturas) {
    if (!enRango(c.fecha, desde, hasta)) continue;
    archivos.push({ clase: 'captura', ruta: c.archivo, cuenta_id: Number(c.cuenta_id), nombre: c.archivo, fecha: String(c.fecha).slice(0, 10), tipo: c.tipo });
  }
  const [respaldos] = await query('SELECT id, archivo, fecha, tipo, movimiento_id, monto FROM respaldos_ingreso');
  for (const r of respaldos) {
    if (r.fecha && !enRango(r.fecha, desde, hasta)) continue;
    archivos.push({ clase: 'respaldo', ruta: r.archivo, nombre: r.archivo, fecha: r.fecha ? String(r.fecha).slice(0, 10) : null, tipo: r.tipo, movimiento_id: r.movimiento_id ? Number(r.movimiento_id) : null, monto: r.monto === null ? null : Number(r.monto), id: Number(r.id) });
  }

  const porHuella = new Map(movimientos.filter((m) => m.huella).map((m) => [m.huella, m]));
  const porClave = new Map();
  for (const m of movimientos) {
    if (m.duplicado_de) continue;
    const k = `${m.cuenta_id}|${claveMovimiento(m)}`;
    const lista = porClave.get(k) ?? [];
    lista.push(m);
    porClave.set(k, lista);
  }

  for (let i = 0; i < archivos.length; i++) {
    await guardar(id, { resumen: JSON.stringify({ fase: 'leyendo', hecho: i, total: archivos.length, texto: `Leyendo archivos (${i} de ${archivos.length})` }) });
    const archivo = archivos[i];
    const leido = await leerBuffer(archivo.ruta);
    if (!leido.ok) {
      problemas.push(problemaBase({
        tipo: 'archivo', origen: archivo.clase === 'cartola' ? 'cartola' : archivo.clase === 'captura' ? 'captura' : 'respaldo',
        archivo: archivo.ruta, cuenta_id: archivo.cuenta_id ?? null, cuenta: nombreCuenta.get(archivo.cuenta_id) ?? null,
        mensaje: `${path.basename(String(archivo.ruta))}: ${leido.causa}`,
        que_no_cuadra: 'El registro apunta a un archivo que no pude leer', por_que: leido.causa, accion_sugerida: 'Volver a subir el archivo'
      }));
      continue;
    }
    try {
      if (archivo.clase === 'cartola') await compararCartola(archivo, leido.buffer, { problemas, porClave, nombreCuenta, desde, hasta, modo, cambios });
      else if (archivo.clase === 'captura') await compararCaptura(archivo, leido.buffer, { problemas, porHuella, porClave, nombreCuenta, desde, hasta, modo, cambios });
      else await compararRespaldo(archivo, leido.buffer, { problemas, movimientos, nombreCuenta, modo, cambios });
    } catch (error) {
      const d = describirError(error, archivo.clase === 'captura' ? 'ocr' : 'leer', path.basename(String(archivo.ruta)));
      problemas.push(problemaBase({
        tipo: 'archivo', origen: archivo.clase, archivo: archivo.ruta, cuenta: nombreCuenta.get(archivo.cuenta_id) ?? null, cuenta_id: archivo.cuenta_id ?? null,
        mensaje: `${path.basename(String(archivo.ruta))}: ${d.causa}`, que_no_cuadra: 'El archivo no se pudo volver a leer', por_que: d.causa, accion_sugerida: 'Revisar el archivo'
      }));
    }
  }
  await archivosSueltos(problemas);
}

function tomarExacto(porClave, cuentaId, mov) {
  const k = `${cuentaId}|${claveMovimiento(mov)}`;
  const lista = porClave.get(k);
  if (!lista || lista.length === 0) return null;
  return lista.shift();
}

function tomarParecido(movimientosCuenta, mov) {
  return movimientosCuenta.find((m) => !m.duplicado_de && Math.round(m.monto) === Math.round(mov.monto) && m.tipo === mov.tipo
    && Math.abs((Date.parse(m.fecha) - Date.parse(mov.fecha)) / 86400000) <= 2 && glosaParecida(m.descripcion, mov.descripcion));
}

async function proponerNuevo(mov, archivo, { problemas, nombreCuenta, modo, cambios }) {
  const cuenta = nombreCuenta.get(mov.cuenta_id) ?? 'sin cuenta';
  problemas.push(problemaBase({
    tipo: 'movimiento_nuevo', cuenta, cuenta_id: mov.cuenta_id, fecha: mov.fecha, monto: mov.monto, origen: archivo.clase === 'cartola' ? 'cartola' : 'captura',
    archivo: archivo.ruta, mensaje: `${mov.descripcion} ${dinero(mov.monto)} del ${fechaCL(mov.fecha)} está en el archivo y no en los movimientos`,
    que_no_cuadra: 'El archivo trae un movimiento que no está registrado', por_que: 'No hay otro con el mismo monto, fecha cercana y glosa parecida',
    accion_sugerida: 'Confirmarlo en /pendientes', estado: 'pendiente'
  }));
  if (modo !== 'aplicar' || !mov.fecha || !mov.monto) return;
  const query = await consulta();
  const [carga] = await query(
    `INSERT INTO cargas (origen, estado, creada, actualizada, recordatorio) VALUES ('sync', 'en_espera', ?, ?, 0)`,
    [Date.now(), Date.now()]
  );
  const [esp] = await query(
    `INSERT INTO movimientos_en_espera
       (carga_id, orden, fecha, monto, tipo, descripcion, cuenta_id, cuenta_nombre, archivo, estado, motivo_codigo, motivo, preguntado)
     VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, 'pendiente', 'sincronizacion', 'La sincronización lo encontró en un archivo y no estaba registrado', 0)`,
    [carga.insertId, mov.fecha, Math.abs(mov.monto), mov.tipo, String(mov.descripcion).slice(0, 240), mov.cuenta_id, cuenta, archivo.ruta]
  );
  cambios.push({ tipo: 'espera', espera_id: Number(esp.insertId), carga_id: Number(carga.insertId) });
  await anotarHistorial('crear_espera', Number(esp.insertId), null, { fecha: mov.fecha, monto: mov.monto });
}

async function compararCartola(archivo, buffer, ctx) {
  const { analizarArchivo } = await import('./analisisArchivos.js');
  const ext = path.extname(String(archivo.ruta)).toLowerCase();
  const nombre = path.basename(String(archivo.ruta));
  const analisis = await analizarArchivo({ buffer, ext, nombre, sinIA: true });
  if (analisis.estado !== 'ok') {
    const causa = analisis.causa || 'las reglas locales no lo reconocieron';
    ctx.problemas.push(problemaBase({
      tipo: 'archivo', origen: 'cartola', archivo: archivo.ruta, cuenta_id: archivo.cuenta_id, cuenta: ctx.nombreCuenta.get(archivo.cuenta_id) ?? null,
      mensaje: `${nombre}: no reconocido. ${causa}`,
      que_no_cuadra: 'La cartola no se pudo volver a leer', por_que: causa, accion_sugerida: 'Revisar el archivo'
    }));
    return;
  }
  for (const m of analisis.movimientos) {
    const fecha = String(m.fecha).slice(0, 10);
    if (!enRango(fecha, ctx.desde, ctx.hasta)) continue;
    const propuesto = { fecha, monto: Number(m.monto), tipo: m.tipo, descripcion: m.descripcion, cuenta_id: archivo.cuenta_id };
    if (tomarExacto(ctx.porClave, archivo.cuenta_id, propuesto)) continue;
    const cuentaMovs = [];
    for (const grupo of ctx.porClave.values()) {
      for (const item of grupo) if (item.cuenta_id === archivo.cuenta_id) cuentaMovs.push(item);
    }
    const parecido = tomarParecido(cuentaMovs, propuesto);
    if (parecido) {
      const k = `${parecido.cuenta_id}|${claveMovimiento(parecido)}`;
      const grupo = ctx.porClave.get(k);
      if (grupo) {
        const i = grupo.indexOf(parecido);
        if (i >= 0) grupo.splice(i, 1);
      }
      continue;
    }
    await proponerNuevo(propuesto, archivo, ctx);
  }
}

async function compararCaptura(archivo, buffer, ctx) {
  if (archivo.tipo === 'reserva') return;
  const { leerImagenDetallada } = await import('./ocr.js');
  const { aliasActivos } = await aliasParaCaptura();
  const lectura = await leerImagenDetallada(buffer);
  const parseo = parsearTextoMercadoPago(lectura.texto, {
    fechaSubida: archivo.fecha || fechaHoySantiago(), aliasReserva: aliasActivos.reserva, aliasTitular: aliasActivos.titular, confianza: lectura.confianza
  });
  for (const fila of parseo.filas) {
    if (fila.duplicada || !fila.fecha || fila.monto === null) continue;
    if (!enRango(fila.fecha, ctx.desde, ctx.hasta)) continue;
    const huella = fila.huella || huellaFila(fila);
    if (huella && ctx.porHuella.has(huella)) continue;
    const propuesto = {
      fecha: fila.fecha, monto: Math.abs(Number(fila.monto)), tipo: Number(fila.monto) < 0 ? 'cargo' : 'abono',
      descripcion: [fila.subtitulo, fila.nombre].filter(Boolean).join(' · '), cuenta_id: archivo.cuenta_id
    };
    if (tomarExacto(ctx.porClave, archivo.cuenta_id, propuesto)) continue;
    const cuentaMovs = [];
    for (const grupo of ctx.porClave.values()) {
      for (const item of grupo) if (item.cuenta_id === archivo.cuenta_id) cuentaMovs.push(item);
    }
    if (tomarParecido(cuentaMovs, propuesto)) continue;
    await proponerNuevo(propuesto, archivo, ctx);
  }
}

async function aliasParaCaptura() {
  const query = await consulta();
  const [filas] = await query(`SELECT tipo, texto FROM alias_ahorro WHERE activo = 1`);
  return {
    aliasActivos: {
      reserva: filas.filter((f) => f.tipo === 'reserva').map((f) => f.texto),
      titular: filas.filter((f) => f.tipo === 'titular').map((f) => f.texto)
    }
  };
}

async function compararRespaldo(archivo, buffer, ctx) {
  if (archivo.movimiento_id && ctx.movimientos.some((m) => m.id === archivo.movimiento_id)) return;
  const { leerArchivo } = await import('./respaldosIngreso.js');
  const ext = path.extname(String(archivo.ruta)).toLowerCase();
  const leido = await leerArchivo({ buffer, ext }, { tipoSugerido: archivo.tipo });
  if (!leido.monto || !leido.fecha) {
    ctx.problemas.push(problemaBase({
      tipo: 'archivo', origen: 'respaldo', archivo: archivo.ruta, fecha: archivo.fecha, monto: archivo.monto,
      mensaje: `Respaldo ${path.basename(String(archivo.ruta))}: ${leido.causa || 'no pude leer monto y fecha'}`,
      que_no_cuadra: 'El respaldo no tiene un ingreso ligado y no se pudo volver a leer', por_que: leido.causa || 'faltan monto o fecha',
      accion_sugerida: 'Completar el respaldo a mano'
    }));
    return;
  }
  const parecido = ctx.movimientos.find((m) => m.tipo === 'abono' && Math.round(m.monto) === Math.round(Number(leido.monto))
    && Math.abs((Date.parse(m.fecha) - Date.parse(leido.fecha)) / 86400000) <= 3);
  ctx.problemas.push(problemaBase({
    tipo: 'abono', origen: 'respaldo', archivo: archivo.ruta, fecha: leido.fecha, monto: Number(leido.monto),
    mensaje: parecido
      ? `Respaldo del ${fechaCL(leido.fecha)} por ${dinero(leido.monto)} calza con el movimiento ${parecido.id}, pero no está ligado`
      : `Respaldo del ${fechaCL(leido.fecha)} por ${dinero(leido.monto)} no tiene un ingreso registrado`,
    que_no_cuadra: 'El respaldo no está ligado a su ingreso', por_que: parecido ? 'Hay un abono parecido sin este vínculo' : 'No hay un abono de ese monto',
    accion_sugerida: parecido ? 'Ligar el respaldo a ese ingreso' : 'Confirmar el ingreso en /pendientes',
    estado: 'pendiente', movimiento_id: parecido?.id ?? null
  }));
  if (ctx.modo === 'aplicar' && parecido) {
    const query = await consulta();
    await query('UPDATE respaldos_ingreso SET movimiento_id = ? WHERE id = ? AND movimiento_id IS NULL', [parecido.id, archivo.id]);
    ctx.problemas[ctx.problemas.length - 1].estado = 'aplicado';
    ctx.cambios.push({ tipo: 'respaldo', respaldo_id: archivo.id, antes: null, despues: parecido.id });
    await anotarHistorial('ligar_respaldo', archivo.id, { movimiento_id: null }, { movimiento_id: parecido.id });
  }
}

async function duplicadosCruzados({ problemas, movimientos, nombreCuenta, desde, hasta, modo, cambios }) {
  const vivos = movimientos.filter((m) => !m.duplicado_de && enRango(m.fecha, desde, hasta) && !m.traspaso_id);
  const usados = new Set();
  for (const a of vivos) {
    if (usados.has(a.id)) continue;
    const candidatos = vivos.filter((b) => b.id !== a.id && !usados.has(b.id) && b.cuenta_id === a.cuenta_id
      && origenDe(a) !== origenDe(b) && Math.round(a.monto) === Math.round(b.monto) && a.tipo === b.tipo
      && Math.abs((Date.parse(a.fecha) - Date.parse(b.fecha)) / 86400000) <= 2 && glosaParecida(a.descripcion, b.descripcion));
    if (candidatos.length !== 1) {
      if (candidatos.length > 1) {
        problemas.push(problemaBase({
          tipo: 'duplicado', cuenta: nombreCuenta.get(a.cuenta_id) ?? null, cuenta_id: a.cuenta_id, fecha: a.fecha, monto: a.monto,
          origen: origenDe(a), archivo: a.importado_de || a.archivo_respaldo || null, movimiento_id: a.id,
          mensaje: `${a.descripcion} ${dinero(a.monto)} del ${fechaCL(a.fecha)} se parece a varios movimientos: no lo marco solo`,
          que_no_cuadra: 'Hay más de un candidato a duplicado', por_que: 'La glosa y el monto coinciden con varios', accion_sugerida: 'Elegirlo en /pendientes'
        }));
      }
      continue;
    }
    const b = candidatos[0];
    const menor = calidadDe(a) === calidadDe(b) ? (a.id > b.id ? a : b) : (calidadDe(a) < calidadDe(b) ? a : b);
    const mayor = menor.id === a.id ? b : a;
    const origenMenor = origenDe(menor);
    const origenMayor = origenDe(mayor);
    const etiqueta = (o) => (o === 'captura' ? 'captura de MP' : o);
    const aplicado = modo === 'aplicar';
    problemas.push(problemaBase({
      tipo: 'duplicado', cuenta: nombreCuenta.get(menor.cuenta_id) ?? null, cuenta_id: menor.cuenta_id, fecha: menor.fecha, monto: menor.monto,
      origen: origenMenor, archivo: menor.importado_de || menor.archivo_respaldo || null, movimiento_id: menor.id,
      mensaje: `${menor.descripcion} ${dinero(menor.monto)} del ${fechaCL(menor.fecha)} aparece en ${etiqueta(origenMenor)} y en ${etiqueta(origenMayor)}: ${aplicado ? 'marcado como duplicado' : 'se marcaría como duplicado'}`,
      que_no_cuadra: 'El mismo movimiento está cargado desde dos orígenes', por_que: `Mismo monto, fecha a ±2 días, misma cuenta y glosa parecida. Se conserva el de ${etiqueta(origenMayor)}`,
      accion_sugerida: `Marcar el de ${etiqueta(origenMenor)} como duplicado, sin borrarlo`,
      estado: aplicado ? 'aplicado' : 'pendiente'
    }));
    usados.add(a.id);
    usados.add(b.id);
    if (!aplicado) continue;
    const query = await consulta();
    await query('UPDATE movimientos SET duplicado_de = ? WHERE id = ? AND duplicado_de IS NULL', [mayor.id, menor.id]);
    menor.duplicado_de = mayor.id;
    cambios.push({ tipo: 'duplicado', movimiento_id: menor.id, antes: null, despues: mayor.id });
    await anotarHistorial('marcar_duplicado', menor.id, { duplicado_de: null }, { duplicado_de: mayor.id });
  }
}

async function traspasosDelRango({ problemas, nombreCuenta, desde, hasta, modo, cambios }) {
  const antesMovs = modo === 'aplicar' ? await fotoMovimientos() : null;
  const antesEspera = modo === 'aplicar' ? await idsEspera() : new Set();
  const antesAhorro = modo === 'aplicar' ? await idsAhorro() : new Set();
  const plan = await detectarTraspasos({ desde: desde || '1990-01-01', hasta: hasta || '9999-12-31', escribir: modo === 'aplicar' });
  for (const par of plan.paresAltos ?? []) {
    const cuenta = nombreCuenta.get(par.salida.cuenta_id) ?? null;
    problemas.push(problemaBase({
      tipo: 'traspaso', cuenta, cuenta_id: par.salida.cuenta_id, fecha: par.salida.fecha, monto: par.salida.monto, origen: origenDe(par.salida),
      archivo: par.salida.importado_de || null, movimiento_id: par.salida.id,
      mensaje: `${par.salida.descripcion} ${dinero(par.salida.monto)} del ${fechaCL(par.salida.fecha)} calza con la entrada del ${fechaCL(par.entrada.fecha)}: ${modo === 'aplicar' ? 'traspaso ligado' : 'se ligaría'}`,
      que_no_cuadra: 'Una salida y una entrada del mismo monto entre cuentas propias', por_que: 'Alta confianza por la glosa y un solo candidato',
      accion_sugerida: 'Ligar los dos movimientos', estado: modo === 'aplicar' ? 'aplicado' : 'pendiente'
    }));
  }
  for (const par of plan.paresBajos ?? []) {
    problemas.push(problemaBase({
      tipo: 'traspaso', cuenta: nombreCuenta.get(par.salida.cuenta_id) ?? null, cuenta_id: par.salida.cuenta_id, fecha: par.salida.fecha, monto: par.salida.monto,
      origen: origenDe(par.salida), movimiento_id: par.salida.id,
      mensaje: `Posible traspaso de ${dinero(par.salida.monto)} el ${fechaCL(par.salida.fecha)}: quedó en espera`,
      que_no_cuadra: 'Hay más de un candidato o la glosa no alcanza', por_que: 'No lo ligo solo', accion_sugerida: 'Confirmarlo en /pendientes',
      estado: 'pendiente'
    }));
  }
  if (modo !== 'aplicar') return;
  const despues = await fotoMovimientos();
  for (const [id, antes] of antesMovs) {
    const ahora = despues.get(id);
    if (!ahora) continue;
    if (antes.traspaso_id === ahora.traspaso_id && antes.estado_calce === ahora.estado_calce && antes.tipo_movimiento === ahora.tipo_movimiento && antes.cuenta_destino_id === ahora.cuenta_destino_id) continue;
    cambios.push({ tipo: 'traspaso', movimiento_id: id, antes, despues: ahora });
    await anotarHistorial('ligar_traspaso', id, antes, ahora);
  }
  for (const esperaId of await idsEspera()) {
    if (!antesEspera.has(esperaId)) cambios.push({ tipo: 'espera', espera_id: esperaId });
  }
  for (const ahorroId of await idsAhorro()) {
    if (!antesAhorro.has(ahorroId)) cambios.push({ tipo: 'ahorro_nuevo', ahorro_id: ahorroId });
  }
}

async function fotoMovimientos() {
  const query = await consulta();
  const [filas] = await query('SELECT id, traspaso_id, estado_calce, tipo_movimiento, cuenta_destino_id FROM movimientos');
  return new Map(filas.map((f) => [Number(f.id), {
    traspaso_id: f.traspaso_id ?? null, estado_calce: f.estado_calce ?? null, tipo_movimiento: f.tipo_movimiento, cuenta_destino_id: f.cuenta_destino_id ?? null
  }]));
}

async function idsEspera() {
  const query = await consulta();
  const [filas] = await query(`SELECT id FROM movimientos_en_espera WHERE motivo_codigo IN ('posible_traspaso', 'traspaso_sin_par', 'sincronizacion')`);
  return new Set(filas.map((f) => Number(f.id)));
}

async function idsAhorro() {
  const query = await consulta();
  const [filas] = await query('SELECT id FROM movimientos_ahorro');
  return new Set(filas.map((f) => Number(f.id)));
}

const CLAVE_PAGO_TARJETA = 'pago_tarjeta_total';

async function pagosDeCartola({ id, problemas, nombreCuenta, desde, hasta, modo, cambios, hoy }) {
  const query = await consulta();
  const [prefs] = await query('SELECT valor FROM preferencias WHERE clave = ?', [CLAVE_PAGO_TARJETA]);
  let reglas = [];
  try { reglas = JSON.parse(prefs[0]?.valor || '[]'); } catch { reglas = []; }
  if (!Array.isArray(reglas) || reglas.length === 0) return;

  const [cuentas] = await query('SELECT id, nombre, nombre_mostrar, tipo, banco, ultimos4, ultimos4_cuenta FROM cuentas WHERE activa = 1');
  const [archivos] = await query('SELECT id, cuenta_id, ruta_archivo, periodo_desde, periodo_hasta FROM archivos_importados WHERE ruta_archivo IS NOT NULL');
  const [cargos] = await query(
    `SELECT id, cuenta_id, fecha, descripcion, monto, tipo, tipo_movimiento, cuenta_destino_id, duplicado_de
     FROM movimientos WHERE tipo = 'cargo' AND duplicado_de IS NULL`
  );
  const [postergadasFilas] = await query('SELECT archivo_id, hasta, modo, sincronizacion_id, creado FROM cartolas_postergadas');
  const postergadas = new Map(postergadasFilas.map((f) => [Number(f.archivo_id), {
    hasta: String(f.hasta).slice(0, 10), modo: f.modo, sincronizacion_id: f.sincronizacion_id, creado: f.creado
  }]));
  const [pagosPendientes] = await query(`SELECT datos FROM movimientos_en_espera WHERE motivo_codigo = 'pago_cartola' AND estado = 'pendiente'`);
  const conPreguntaDePago = new Set();
  for (const f of pagosPendientes) {
    try {
      const datos = JSON.parse(f.datos || '{}');
      if (datos.cartola_id) conPreguntaDePago.add(Number(datos.cartola_id));
    } catch { /* un dato ilegible no frena el resto */ }
  }

  for (const regla of reglas) {
    const digitos = String(regla.ultimos4 ?? '');
    const textoCuenta = normalizar(regla.cuenta ?? '');
    if (!/^\d{4}$/.test(digitos) || !textoCuenta) continue;
    const tarjetas = cuentas.filter((c) => String(c.tipo).startsWith('tarjeta') && (c.ultimos4 === digitos || c.ultimos4_cuenta === digitos));
    const origenes = cuentas.filter((c) => !String(c.tipo).startsWith('tarjeta') && c.tipo !== 'cuenta_credito' && [c.nombre, c.nombre_mostrar, c.banco].some((n) => normalizar(n).includes(textoCuenta)));
    if (tarjetas.length !== 1 || origenes.length !== 1) {
      problemas.push(problemaBase({
        tipo: 'pago_cartola',
        mensaje: `La preferencia de pago de la tarjeta ${digitos} desde «${regla.cuenta}» no apunta a una sola tarjeta y una sola cuenta.`,
        que_no_cuadra: 'La preferencia es ambigua',
        por_que: `${tarjetas.length} tarjeta(s) y ${origenes.length} cuenta(s)`,
        accion_sugerida: 'Dejar una sola tarjeta y una sola cuenta que calcen'
      }));
      continue;
    }
    const tarjeta = tarjetas[0];
    const origen = origenes[0];
    const [rechazos] = await query(`SELECT salida_id, entrada_id FROM calces_rechazados WHERE motivo = 'pago_cartola'`);
    const rechazados = new Set(rechazos.map((r) => `${Number(r.salida_id)}:${Number(r.entrada_id)}`));
    const transferencias = cargos.filter((m) => Number(m.cuenta_id) === Number(origen.id)).map((m) => ({
      ...m, id: Number(m.id), fecha: String(m.fecha).slice(0, 10), monto: Number(m.monto), cuenta_destino_id: m.cuenta_destino_id == null ? null : Number(m.cuenta_destino_id)
    }));

    const cartolas = [];
    for (const archivo of archivos.filter((a) => Number(a.cuenta_id) === Number(tarjeta.id))) {
      if (archivo.periodo_hasta && desde && String(archivo.periodo_hasta).slice(0, 10) < desde) continue;
      if (archivo.periodo_desde && hasta && String(archivo.periodo_desde).slice(0, 10) > hasta) continue;
      const leido = await leerBuffer(archivo.ruta_archivo);
      if (!leido.ok) continue;
      let texto = '';
      try {
        const ext = path.extname(String(archivo.ruta_archivo)).toLowerCase();
        if (ext === '.pdf') {
          const { extraerTextoPDF } = await import('./cartolas.js');
          texto = await extraerTextoPDF(leido.buffer);
        } else if (['.jpg', '.jpeg', '.png'].includes(ext)) {
          const { leerTextoDeImagen } = await import('./ocr.js');
          texto = await leerTextoDeImagen(leido.buffer);
        }
      } catch (error) {
        const d = describirError(error, 'leer', path.basename(String(archivo.ruta_archivo)));
        problemas.push(problemaBase({
          tipo: 'pago_cartola', origen: 'cartola', archivo: archivo.ruta_archivo, cuenta: nombreCuenta.get(Number(tarjeta.id)), cuenta_id: Number(tarjeta.id),
          mensaje: `No pude leer el total facturado de ${path.basename(String(archivo.ruta_archivo))}: ${d.causa}`,
          que_no_cuadra: 'La cartola no se pudo leer', por_que: d.causa, accion_sugerida: 'Revisar el archivo'
        }));
        continue;
      }
      const { facturacion, vencimiento } = datosDeEstado(texto);
      const total = montoTotalFacturado(texto);
      const nombre = nombreCuenta.get(Number(tarjeta.id)) ?? `tarjeta ${digitos}`;
      if (!facturacion || !vencimiento || !total) {
        problemas.push(problemaBase({
          tipo: 'pago_cartola', origen: 'cartola', archivo: archivo.ruta_archivo, cuenta: nombre, cuenta_id: Number(tarjeta.id),
          fecha: facturacion || vencimiento, monto: total,
          mensaje: `Cartola de ${nombre}: falta ${!total ? 'el monto total facturado' : 'la facturación o el vencimiento'}.`,
          que_no_cuadra: 'No alcancé a leer los datos del pago', por_que: 'El estado de cuenta no trae esas líneas', accion_sugerida: 'Revisar la cartola'
        }));
        continue;
      }
      if (modo === 'aplicar') await guardarDatosDeCartola(Number(archivo.id), { facturacion, vencimiento, total });
      const adelantada = cartolaSinVencer({ esEstadoTarjeta: true, vencimiento, facturacion, movimientos: [] }, hoy);
      cartolas.push({
        id: Number(archivo.id), cuenta_id: Number(tarjeta.id), nombre, archivo: archivo.ruta_archivo,
        facturacion, vencimiento, total, periodo: facturacion.slice(0, 7), sinVencer: adelantada.sinVencer || vencimiento >= hoy,
        ultimos4: digitos, cuentaOrigen: nombreCuenta.get(Number(origen.id)) ?? origen.nombre, cuentaOrigenId: Number(origen.id)
      });
    }

    const ultima = cartolas.reduce((mejor, c) => {
      if (!mejor) return c;
      if (String(c.facturacion) > String(mejor.facturacion)) return c;
      if (c.facturacion === mejor.facturacion && c.id > mejor.id) return c;
      return mejor;
    }, null);
    const vigentes = [];
    const confirmar = [];
    for (const c of cartolas) {
      const post = postergadas.get(c.id);
      const postergada = post && post.hasta > hoy;
      if (conPreguntaDePago.has(c.id)) continue;
      if (postergada && post.modo === 'saltar') continue;
      if (cartolaEnMesPosterior(c, hoy)) {
        if (postergada && post.modo === 'buscar') {
          confirmar.push(c);
          continue;
        }
        if (ultima && c.id === ultima.id) {
          const texto = preguntaAdelantada(c, hoy);
          problemas.push(problemaBase({
            tipo: 'pago_cartola', origen: 'cartola', archivo: c.archivo, cuenta: c.nombre, cuenta_id: c.cuenta_id,
            fecha: hoy, monto: c.total, mensaje: texto,
            que_no_cuadra: 'La cartola es de un mes posterior al actual',
            por_que: 'Su periodo o su vencimiento caen después de este mes',
            accion_sugerida: 'Saltarla hasta el mes de vencimiento, o buscar el pago y confirmarlo'
          }));
          if (modo === 'aplicar') await crearEsperaAdelantada(c, { sincronizacionId: id, hoy, cambios });
        }
        continue;
      }
      vigentes.push(c);
    }

    await volcarPagos({
      resultado: calzarPagosDeCartola({ cartolas: vigentes, transferencias, hoy, rechazados }),
      problemas, modo, cambios, id, query, tarjeta, origen, nombreCuenta, soloConfirmar: false
    });
    await volcarPagos({
      resultado: calzarPagosDeCartola({ cartolas: confirmar, transferencias, hoy, rechazados }),
      problemas, modo, cambios, id, query, tarjeta, origen, nombreCuenta, soloConfirmar: true
    });
  }
}

async function volcarPagos({ resultado, problemas, modo, cambios, id, query, tarjeta, origen, nombreCuenta, soloConfirmar }) {
  for (const p of resultado.problemas) {
    problemas.push(problemaBase({
      tipo: 'pago_cartola', origen: 'cartola', archivo: p.cartola.archivo, cuenta: p.cartola.nombre, cuenta_id: p.cartola.cuenta_id,
      fecha: p.transferencia?.fecha || p.cartola.vencimiento, monto: p.transferencia?.monto ?? p.cartola.total,
      mensaje: p.mensaje, que_no_cuadra: p.por_que, por_que: p.por_que, accion_sugerida: p.accion
    }));
  }
  const preguntas = [...(resultado.preguntas ?? [])];
  for (const calce of resultado.calces) {
    const t = calce.transferencia;
    if (soloConfirmar) {
      preguntas.push({ cartola: calce.cartola, candidatos: [t] });
      problemas.push(problemaBase({
        tipo: 'pago_cartola', origen: 'cartola', archivo: calce.cartola.archivo, cuenta: nombreCuenta.get(Number(origen.id)) ?? origen.nombre,
        cuenta_id: Number(origen.id), fecha: t.fecha, monto: t.monto, movimiento_id: t.id,
        mensaje: `Hay un cargo del ${fechaCL(t.fecha)} por ${dinero(t.monto)} que calza con la cartola ${calce.cartola.periodo}. Queda para confirmar en /pendientes. No la marqué como pagada.`,
        que_no_cuadra: 'El total facturado tiene un cargo del mismo monto, pero la cartola se buscó antes de su mes',
        por_que: 'Pediste buscar el pago ahora y hace falta tu confirmación',
        accion_sugerida: 'Confirmarlo en /pendientes'
      }));
      continue;
    }
    const aplicado = modo === 'aplicar';
    problemas.push(problemaBase({
      tipo: 'pago_cartola', origen: 'cartola', archivo: calce.cartola.archivo, cuenta: nombreCuenta.get(Number(origen.id)) ?? origen.nombre,
      cuenta_id: Number(origen.id), fecha: t.fecha, monto: t.monto, movimiento_id: t.id,
      mensaje: `Pago de la cartola ${calce.cartola.periodo} de ${calce.cartola.nombre}: transferencia del ${fechaCL(t.fecha)} por ${dinero(t.monto)} ${aplicado ? 'marcada como pago de esa cartola' : 'se marcaría como pago de esa cartola'}.`,
      que_no_cuadra: 'El total facturado tiene una transferencia del mismo monto en la cuenta de origen',
      por_que: 'Único candidato entre la facturación y el vencimiento más 5 días hábiles, en el período de esta cartola',
      accion_sugerida: 'Marcarlo como pago de tarjeta para que no cuente como gasto',
      estado: aplicado ? 'aplicado' : 'pendiente'
    }));
    if (!aplicado) continue;
    await registrarPagoDeCartola({ archivoId: calce.cartola.id, movimiento: t, origen: 'auto', cambios });
    await query('UPDATE movimientos SET tipo_movimiento = ?, cuenta_destino_id = ? WHERE id = ?', ['pago_tarjeta', tarjeta.id, t.id]);
    cambios.push({
      tipo: 'pago_tarjeta', movimiento_id: t.id,
      antes: { tipo_movimiento: t.tipo_movimiento, cuenta_destino_id: t.cuenta_destino_id },
      despues: { tipo_movimiento: 'pago_tarjeta', cuenta_destino_id: Number(tarjeta.id) }
    });
    await anotarHistorial('pago_cartola', t.id, { tipo_movimiento: t.tipo_movimiento, cuenta_destino_id: t.cuenta_destino_id }, { tipo_movimiento: 'pago_tarjeta', cuenta_destino_id: Number(tarjeta.id) });
  }
  if (!soloConfirmar && modo === 'aplicar') {
    for (const y of resultado.yaPagadas ?? []) await registrarPagoDeCartola({ archivoId: y.cartola.id, movimiento: y.transferencia, origen: 'auto', cambios });
  }
  for (const pregunta of preguntas) {
    if (modo !== 'aplicar') continue;
    await crearEsperaPago(pregunta, { sincronizacionId: id, cambios });
  }
}

/** El vencimiento, la facturación y el total facturado que se leyeron de la cartola: se guardan en su fila (solo completan lo que falta o cambió) */
async function guardarDatosDeCartola(archivoId, { facturacion, vencimiento, total }) {
  const query = await consulta();
  const fecha = (f) => (/^\d{4}-\d{2}-\d{2}$/.test(String(f ?? '')) ? String(f) : null);
  await query(
    `UPDATE archivos_importados SET vencimiento = COALESCE(?, vencimiento), facturacion = COALESCE(?, facturacion), total_facturado = COALESCE(?, total_facturado) WHERE id = ?`,
    [fecha(vencimiento), fecha(facturacion), Number.isFinite(Number(total)) && Number(total) > 0 ? Number(total) : null, archivoId]
  );
}

/**
 * Anota en la cartola el movimiento que la pagó (el total): sus cuotas pasan a «pagada» con esa fecha y ese movimiento. `cambios` recibe lo necesario para
 * deshacerlo. No hace nada si ya estaba anotado el mismo pago.
 */
async function registrarPagoDeCartola({ archivoId, movimiento, origen, cambios = null, sincronizacionId = null }) {
  if (!archivoId || !movimiento?.id) return false;
  const query = await consulta();
  const [filas] = await query('SELECT pago_movimiento_id, pago_fecha, pago_origen FROM archivos_importados WHERE id = ?', [archivoId]);
  if (!filas[0]) return false;
  if (Number(filas[0].pago_movimiento_id) === Number(movimiento.id)) return false;
  const antes = {
    pago_movimiento_id: filas[0].pago_movimiento_id == null ? null : Number(filas[0].pago_movimiento_id),
    pago_fecha: filas[0].pago_fecha ? String(filas[0].pago_fecha).slice(0, 10) : null,
    pago_origen: filas[0].pago_origen ?? null
  };
  const fecha = String(movimiento.fecha).slice(0, 10);
  await query('UPDATE archivos_importados SET pago_movimiento_id = ?, pago_fecha = ?, pago_origen = ? WHERE id = ?', [movimiento.id, fecha, origen, archivoId]);
  const cambio = { tipo: 'pago_cartola_registrado', archivo_id: archivoId, antes, despues: { pago_movimiento_id: Number(movimiento.id), pago_fecha: fecha, pago_origen: origen } };
  if (cambios) cambios.push(cambio);
  else await anexarCambio(sincronizacionId, cambio);
  return true;
}

/**
 * Busca el pago de cada cartola de tarjeta de crédito entre los movimientos ya cargados (por ejemplo, al terminar de cargar la cartola de la cuenta desde donde
 * se paga) y recalcula el contador de los pagos por partes. No hace nada si hay una sincronización en curso. Devuelve { texto, pagos, cuotasPagadas, preguntas, impagas }.
 */
export async function buscarPagosDeCartolasCargadas() {
  if (sincronizacionEnCurso()) return { texto: '', pagos: 0, cuotasPagadas: 0, preguntas: 0, impagas: 0 };
  const query = await consulta();
  const [cuentas] = await query('SELECT id, nombre, nombre_mostrar FROM cuentas');
  const nombreCuenta = new Map(cuentas.map((c) => [Number(c.id), c.nombre_mostrar || c.nombre]));
  const problemas = [];
  const cambios = [];
  const hoy = fechaHoySantiago();
  await pagosDeCartola({ id: null, problemas, nombreCuenta, desde: null, hasta: null, modo: 'aplicar', cambios, hoy });
  const { recalcularContadores, cuotasImpagas } = await import('./estadoCuotas.js');
  const recalculadas = await recalcularContadores(hoy);
  const pagos = cambios.filter((c) => c.tipo === 'pago_cartola_registrado').length;
  const preguntas = cambios.filter((c) => c.tipo === 'espera').length;
  const cuotasPagadas = recalculadas.reduce((s, c) => s + Math.max(0, c.despues - c.antes), 0);
  const impagas = (await cuotasImpagas(hoy)).length;
  const partes = [];
  if (pagos) partes.push(`Encontré el pago de ${pagos} ${pagos === 1 ? 'cartola' : 'cartolas'}${cuotasPagadas ? ` y ${cuotasPagadas} ${cuotasPagadas === 1 ? 'cuota quedó pagada' : 'cuotas quedaron pagadas'}` : ''}.`);
  if (preguntas) partes.push(`${preguntas} ${preguntas === 1 ? 'pago queda' : 'pagos quedan'} por confirmar en /pendientes.`);
  if (impagas) partes.push(`Quedan ${impagas} ${impagas === 1 ? 'cuota facturada e impaga' : 'cuotas facturadas e impagas'} (su cartola ya venció sin un pago registrado).`);
  return { texto: partes.join(' '), pagos, cuotasPagadas, preguntas, impagas };
}

/**
 * Gastos fijos: la misma detección que corre al terminar una carga, pero sobre todo el historial (una glosa en 3 o más meses seguidos con monto parecido, sin cuotas,
 * sin Mercado Crédito, sin lo descartado ni lo que ya es gasto fijo), y las preguntas «¿Incluye <gasto fijo>?» de las transferencias a su persona. En modo aplicar deja
 * las preguntas en /pendientes y en «Revisar en espera» (sin repetir las que ya están pendientes); en modo revisar solo salen en el informe, con la cantidad.
 */
async function gastosFijosDeSincronizacion({ problemas, modo, cambios }) {
  const gastos = await import('./gastosFijos.js');
  const hoy = fechaHoySantiago();
  if (modo === 'aplicar') {
    const creadas = [
      ...await gastos.proponerGastosFijos({ hoy, todoElHistorial: true }),
      ...await gastos.proponerPagosDePersona({ hoy })
    ];
    for (const c of creadas) {
      cambios.push({ tipo: 'espera', espera_id: c.esperaId, carga_id: c.cargaId });
      problemas.push(problemaBase({
        tipo: 'gasto_fijo', mensaje: c.texto, que_no_cuadra: 'Posible gasto fijo', por_que: 'Se repite o hay una transferencia a su persona',
        accion_sugerida: 'Responder en /pendientes o en «Revisar en espera»'
      }));
    }
    return;
  }
  const propuestas = await gastos.calcularPropuestas({ hoy, todoElHistorial: true });
  if (propuestas.length > 0) {
    problemas.push(problemaBase({
      tipo: 'gasto_fijo', mensaje: `${propuestas.length} ${propuestas.length === 1 ? 'glosa se repite' : 'glosas se repiten'} todos los meses y podr${propuestas.length === 1 ? 'ía' : 'ían'} ser gasto${propuestas.length === 1 ? '' : 's'} fijo${propuestas.length === 1 ? '' : 's'}: ${propuestas.slice(0, 4).map((p) => p.glosa).join(', ')}${propuestas.length > 4 ? '...' : ''}.`,
      que_no_cuadra: 'Posibles gastos fijos', por_que: 'La misma glosa en 3 o más meses seguidos con un monto parecido (±10 %)',
      accion_sugerida: 'Sincronizar en modo aplicar deja la pregunta en /pendientes'
    }));
  }
  const preguntas = await gastos.calcularPreguntasPersona({ hoy });
  if (preguntas.length > 0) {
    problemas.push(problemaBase({
      tipo: 'gasto_fijo', mensaje: `${preguntas.length} ${preguntas.length === 1 ? 'transferencia a la persona de un gasto fijo no calza' : 'transferencias a la persona de un gasto fijo no calzan'} en monto: se preguntará si incluyen ese gasto.`,
      que_no_cuadra: 'Transferencia con otro monto', por_que: 'Va a la persona del gasto fijo, pero el monto no coincide',
      accion_sugerida: 'Sincronizar en modo aplicar deja la pregunta en /pendientes'
    }));
  }
}

/** Las cuotas facturadas cuya cartola ya venció y no tiene pago: una observación por cartola, con sus compras */
async function cuotasImpagasDeCartolas({ problemas, nombreCuenta, hoy }) {
  const { cuotasImpagas } = await import('./estadoCuotas.js');
  const grupos = new Map();
  for (const q of await cuotasImpagas(hoy)) {
    const clave = `${q.cuenta_id}|${q.vencimiento ?? q.fecha_cargo?.slice(0, 7)}`;
    const g = grupos.get(clave) ?? { cuenta_id: q.cuenta_id, vencimiento: q.vencimiento, fecha_cargo: q.fecha_cargo, compras: [] };
    g.compras.push(`${q.nombre} ${q.numero}/${q.total}`);
    grupos.set(clave, g);
  }
  for (const g of grupos.values()) {
    const cuenta = nombreCuenta.get(g.cuenta_id) ?? 'tarjeta';
    const lista = g.compras.length > 4 ? `${g.compras.slice(0, 4).join(', ')} y ${g.compras.length - 4} más` : g.compras.join(', ');
    problemas.push(problemaBase({
      tipo: 'cuota_impaga', cuenta, cuenta_id: g.cuenta_id, fecha: g.vencimiento ?? g.fecha_cargo,
      mensaje: `La cartola de ${cuenta}${g.vencimiento ? ` que venció el ${fechaCL(g.vencimiento)}` : ''} no tiene un pago registrado: ${g.compras.length === 1 ? 'su cuota queda' : `sus ${g.compras.length} cuotas quedan`} facturada${g.compras.length === 1 ? '' : 's'} e impaga${g.compras.length === 1 ? '' : 's'} (${lista}).`,
      que_no_cuadra: 'Cartola vencida sin el pago del total', por_que: 'No encontré una transferencia por el total facturado ni la confirmaste',
      accion_sugerida: 'Cargar la cartola de la cuenta desde donde se pagó, o confirmar el pago en /pendientes'
    }));
  }
}

async function crearEsperaPago(pregunta, { sincronizacionId, cambios }) {
  const query = await consulta();
  const cartola = pregunta.cartola;
  const candidatos = pregunta.candidatos.map((t) => ({
    id: t.id, fecha: t.fecha, monto: Math.round(Number(t.monto)), descripcion: String(t.descripcion ?? '').slice(0, 80),
    tipo_movimiento: t.tipo_movimiento, cuenta_destino_id: t.cuenta_destino_id ?? null
  }));
  const [ya] = await query(
    `SELECT id FROM movimientos_en_espera WHERE motivo_codigo = 'pago_cartola' AND estado = 'pendiente' AND datos LIKE ?`,
    [`%"cartola_id":${cartola.id},%`]
  );
  if (ya.length > 0) return;
  const ahora = Date.now();
  const [carga] = await query(
    `INSERT INTO cargas (origen, estado, creada, actualizada, recordatorio) VALUES ('sync', 'en_espera', ?, ?, 0)`,
    [ahora, ahora]
  );
  const uno = candidatos.length === 1 ? candidatos[0] : null;
  const texto = uno
    ? preguntaDePago(uno, cartola)
    : `Hay ${candidatos.length} cargos de ${dinero(cartola.total)} que podrían ser el pago de la cartola de la tarjeta ${cartola.ultimos4} del periodo ${periodoVisible(cartola.periodo)}. ¿Cuál es?`;
  const descripcion = uno ? (uno.descripcion || texto) : texto;
  const motivo = uno ? texto.slice(0, 250) : 'Elige el cargo que paga esta cartola, o ninguno.';
  const datos = {
    sincronizacion_id: sincronizacionId, cartola_id: cartola.id, tarjeta_id: cartola.cuenta_id,
    ultimos4: cartola.ultimos4, periodo: cartola.periodo, cuenta_origen: cartola.cuentaOrigen, total: cartola.total, candidatos
  };
  const [esp] = await query(
    `INSERT INTO movimientos_en_espera
       (carga_id, orden, fecha, monto, tipo, descripcion, cuenta_id, cuenta_nombre, archivo, estado, motivo_codigo, motivo, datos, preguntado)
     VALUES (?, 0, ?, ?, 'cargo', ?, ?, ?, ?, 'pendiente', 'pago_cartola', ?, ?, 0)`,
    [carga.insertId, uno?.fecha || cartola.facturacion, cartola.total, descripcion, cartola.cuenta_id, cartola.nombre, String(cartola.archivo ?? '').slice(0, 255), motivo, JSON.stringify(datos)]
  );
  cambios.push({ tipo: 'espera', espera_id: Number(esp.insertId), carga_id: Number(carga.insertId) });
}

async function crearEsperaAdelantada(cartola, { sincronizacionId, hoy, cambios }) {
  const query = await consulta();
  const [ya] = await query(
    `SELECT id FROM movimientos_en_espera WHERE motivo_codigo = 'cartola_adelantada' AND estado = 'pendiente' AND datos LIKE ?`,
    [`%"cartola_id":${cartola.id},%`]
  );
  if (ya.length > 0) return;
  const hasta = primerDiaDelMes(cartola.vencimiento);
  const texto = preguntaAdelantada(cartola, hoy);
  const datos = {
    sincronizacion_id: sincronizacionId, cartola_id: cartola.id, tarjeta_id: cartola.cuenta_id,
    ultimos4: cartola.ultimos4, periodo: cartola.periodo, facturacion: cartola.facturacion, vencimiento: cartola.vencimiento,
    total: cartola.total, cuenta_origen: cartola.cuentaOrigen, cuenta_origen_id: cartola.cuentaOrigenId ?? null, archivo: cartola.archivo, hasta
  };
  const ahora = Date.now();
  const [carga] = await query(
    `INSERT INTO cargas (origen, estado, creada, actualizada, recordatorio) VALUES ('sync', 'en_espera', ?, ?, 0)`,
    [ahora, ahora]
  );
  const [esp] = await query(
    `INSERT INTO movimientos_en_espera
       (carga_id, orden, fecha, monto, tipo, descripcion, cuenta_id, cuenta_nombre, archivo, estado, motivo_codigo, motivo, datos, preguntado)
     VALUES (?, 0, ?, ?, 'cargo', ?, ?, ?, ?, 'pendiente', 'cartola_adelantada', ?, ?, 0)`,
    [carga.insertId, cartola.facturacion, cartola.total, texto, cartola.cuenta_id, cartola.nombre, String(cartola.archivo ?? '').slice(0, 255), 'Cartola de un mes posterior', JSON.stringify(datos)]
  );
  cambios.push({ tipo: 'espera', espera_id: Number(esp.insertId), carga_id: Number(carga.insertId) });
}

async function leerEsperaPago(id) {
  const query = await consulta();
  const [filas] = await query('SELECT * FROM movimientos_en_espera WHERE id = ?', [id]);
  const f = filas[0];
  if (!f || f.motivo_codigo !== 'pago_cartola') return null;
  let datos = {};
  try { datos = JSON.parse(f.datos || '{}'); } catch { datos = {}; }
  return { id: Number(f.id), estado: f.estado, movimiento_id: f.movimiento_id == null ? null : Number(f.movimiento_id), datos };
}

export async function confirmarPagoCartola(esperaId, movimientoId) {
  const espera = await leerEsperaPago(esperaId);
  if (!espera) return { ok: false, motivo: 'no_existe' };
  if (espera.estado === 'aceptado') return { ok: true, movimientoId: espera.movimiento_id };
  if (espera.estado !== 'pendiente') return { ok: false, motivo: 'no_existe' };
  const candidato = (espera.datos.candidatos ?? []).find((c) => Number(c.id) === Number(movimientoId));
  if (!candidato) return { ok: false, motivo: 'no_existe' };
  const query = await consulta();
  const [actuales] = await query('SELECT tipo_movimiento, cuenta_destino_id FROM movimientos WHERE id = ?', [candidato.id]);
  if (!actuales[0]) return { ok: false, motivo: 'no_existe' };
  const antes = {
    tipo_movimiento: actuales[0].tipo_movimiento,
    cuenta_destino_id: actuales[0].cuenta_destino_id == null ? null : Number(actuales[0].cuenta_destino_id)
  };
  await query('UPDATE movimientos SET tipo_movimiento = ?, cuenta_destino_id = ? WHERE id = ?', ['pago_tarjeta', espera.datos.tarjeta_id, candidato.id]);
  await query(`UPDATE movimientos_en_espera SET estado = 'aceptado', movimiento_id = ? WHERE id = ?`, [candidato.id, esperaId]);
  const cambio = {
    tipo: 'pago_tarjeta', movimiento_id: candidato.id,
    antes,
    despues: { tipo_movimiento: 'pago_tarjeta', cuenta_destino_id: espera.datos.tarjeta_id }
  };
  await anotarHistorial('pago_cartola', candidato.id, cambio.antes, cambio.despues);
  await anexarCambio(espera.datos.sincronizacion_id, cambio);
  if (espera.datos.cartola_id) {
    await registrarPagoDeCartola({ archivoId: Number(espera.datos.cartola_id), movimiento: { id: candidato.id, fecha: candidato.fecha }, origen: 'manual', sincronizacionId: espera.datos.sincronizacion_id });
    try { (await import('./estadoCuotas.js')).recalcularContadores?.(); } catch { /* el contador se recalcula en la próxima corrida */ }
  }
  const otros = (espera.datos.candidatos ?? []).filter((c) => Number(c.id) !== Number(candidato.id));
  if (otros.length > 0) await guardarRechazos(otros, espera.datos.cartola_id, espera.datos.sincronizacion_id);
  return { ok: true, movimientoId: candidato.id };
}

export async function rechazarPagoCartola(esperaId) {
  const espera = await leerEsperaPago(esperaId);
  if (!espera || espera.estado !== 'pendiente') return { ok: false };
  await guardarRechazos(espera.datos.candidatos ?? [], espera.datos.cartola_id, null);
  return { ok: true };
}

async function guardarRechazos(candidatos, cartolaId, sincronizacionId) {
  const query = await consulta();
  const { motorDB } = await import('./db.js');
  const ignore = motorDB === 'sqlite' ? 'INSERT OR IGNORE' : 'INSERT IGNORE';
  for (const c of candidatos) {
    await query(
      `${ignore} INTO calces_rechazados (salida_id, entrada_id, motivo, creado) VALUES (?, ?, 'pago_cartola', ?)`,
      [c.id, cartolaId, Date.now()]
    );
    if (sincronizacionId) {
      await anexarCambio(sincronizacionId, { tipo: 'rechazo_pago', salida_id: c.id, entrada_id: cartolaId });
    }
  }
}

async function leerEsperaAdelantada(id) {
  const query = await consulta();
  const [filas] = await query('SELECT * FROM movimientos_en_espera WHERE id = ?', [id]);
  const f = filas[0];
  if (!f || f.motivo_codigo !== 'cartola_adelantada') return null;
  let datos = {};
  try { datos = JSON.parse(f.datos || '{}'); } catch { datos = {}; }
  return { id: Number(f.id), estado: f.estado, datos };
}

async function guardarPostergacion({ archivoId, hasta, modo, sincronizacionId }) {
  const query = await consulta();
  const [previas] = await query('SELECT archivo_id, hasta, modo, sincronizacion_id, creado FROM cartolas_postergadas WHERE archivo_id = ?', [archivoId]);
  const antes = previas[0] ? {
    archivo_id: Number(previas[0].archivo_id), hasta: String(previas[0].hasta).slice(0, 10), modo: previas[0].modo,
    sincronizacion_id: previas[0].sincronizacion_id, creado: previas[0].creado
  } : null;
  await query('DELETE FROM cartolas_postergadas WHERE archivo_id = ?', [archivoId]);
  await query(
    'INSERT INTO cartolas_postergadas (archivo_id, hasta, modo, sincronizacion_id, creado) VALUES (?, ?, ?, ?, ?)',
    [archivoId, hasta, modo, sincronizacionId ?? null, Date.now()]
  );
  await anexarCambio(sincronizacionId, { tipo: 'postergar_cartola', archivo_id: archivoId, antes, hasta, modo });
}

export async function postergarCartolaAdelantada(esperaId) {
  const espera = await leerEsperaAdelantada(esperaId);
  if (!espera || espera.estado !== 'pendiente') return { ok: false };
  const hasta = espera.datos.hasta || primerDiaDelMes(espera.datos.vencimiento);
  if (!hasta) return { ok: false };
  await guardarPostergacion({
    archivoId: espera.datos.cartola_id, hasta, modo: 'saltar', sincronizacionId: espera.datos.sincronizacion_id
  });
  const query = await consulta();
  await query(`UPDATE movimientos_en_espera SET estado = 'aceptado' WHERE id = ?`, [esperaId]);
  return { ok: true, hasta };
}

export async function buscarPagoCartolaAhora(esperaId) {
  const espera = await leerEsperaAdelantada(esperaId);
  if (!espera || espera.estado !== 'pendiente') return { ok: false, texto: 'Esa pregunta ya no está pendiente.' };
  const datos = espera.datos;
  const hasta = datos.hasta || primerDiaDelMes(datos.vencimiento);
  await guardarPostergacion({
    archivoId: datos.cartola_id, hasta, modo: 'buscar', sincronizacionId: datos.sincronizacion_id
  });
  const query = await consulta();
  await query(`UPDATE movimientos_en_espera SET estado = 'aceptado' WHERE id = ?`, [esperaId]);
  const cartola = {
    id: datos.cartola_id, cuenta_id: datos.tarjeta_id, nombre: `tarjeta ${datos.ultimos4}`, archivo: datos.archivo,
    facturacion: datos.facturacion, vencimiento: datos.vencimiento, total: datos.total, periodo: datos.periodo,
    sinVencer: true, ultimos4: datos.ultimos4, cuentaOrigen: datos.cuenta_origen
  };
  const [cargos] = await query(
    `SELECT id, cuenta_id, fecha, descripcion, monto, tipo, tipo_movimiento, cuenta_destino_id, duplicado_de
     FROM movimientos WHERE tipo = 'cargo' AND duplicado_de IS NULL AND cuenta_id = ?`,
    [datos.cuenta_origen_id]
  );
  const [rechazos] = await query(`SELECT salida_id, entrada_id FROM calces_rechazados WHERE motivo = 'pago_cartola'`);
  const rechazados = new Set(rechazos.map((r) => `${Number(r.salida_id)}:${Number(r.entrada_id)}`));
  const transferencias = cargos.map((m) => ({
    ...m, id: Number(m.id), fecha: String(m.fecha).slice(0, 10), monto: Number(m.monto),
    cuenta_destino_id: m.cuenta_destino_id == null ? null : Number(m.cuenta_destino_id)
  }));
  const resultado = calzarPagosDeCartola({ cartolas: [cartola], transferencias, hoy: fechaHoySantiago(), rechazados });
  const preguntas = [...(resultado.preguntas ?? [])];
  for (const calce of resultado.calces) preguntas.push({ cartola: calce.cartola, candidatos: [calce.transferencia] });
  const cambios = [];
  for (const pregunta of preguntas) {
    await crearEsperaPago(pregunta, { sincronizacionId: datos.sincronizacion_id, cambios });
  }
  for (const c of cambios) await anexarCambio(datos.sincronizacion_id, c);
  if (preguntas.length > 0) return { ok: true, texto: 'Dejé la confirmación del pago en /pendientes. No la marqué como pagada.' };
  const distinto = (resultado.problemas ?? []).find((p) => p.transferencia);
  if (distinto) return { ok: true, texto: `${distinto.mensaje} No la marqué como pagada.` };
  return { ok: true, texto: 'No encontré un cargo por el total. No la marqué como pagada.' };
}

async function anexarCambio(sincronizacionId, cambio) {
  if (!sincronizacionId) return;
  const query = await consulta();
  const [filas] = await query('SELECT detalle, estado FROM sincronizaciones WHERE id = ?', [sincronizacionId]);
  if (!filas[0] || filas[0].estado === 'deshecha') return;
  const detalle = leerJson(filas[0].detalle, { problemas: [], cambios: [] });
  detalle.cambios = [...(detalle.cambios ?? []), cambio];
  await query('UPDATE sincronizaciones SET detalle = ? WHERE id = ?', [JSON.stringify(detalle), sincronizacionId]);
}

async function cuotasYAbonos({ problemas, nombreCuenta, desde, hasta, modo, cambios }) {
  const query = await consulta();
  // Las compras que salen de una cartola (tienen tarjeta) llevan el contador que dicen las cartolas: no se recalcula con los pagos ligados
  const [compras] = await query('SELECT id, alias, acreedor, total_cuotas, cuotas_pagadas, terminada FROM compras_cuotas WHERE cuenta_id IS NULL');
  const [pagos] = await query(`SELECT compra_cuota_id, COUNT(*) AS n FROM movimientos WHERE compra_cuota_id IS NOT NULL AND duplicado_de IS NULL GROUP BY compra_cuota_id`);
  const porCompra = new Map(pagos.map((p) => [Number(p.compra_cuota_id), Number(p.n)]));
  for (const c of compras) {
    const n = porCompra.get(Number(c.id)) ?? 0;
    const total = Number(c.total_cuotas);
    const guardadas = Number(c.cuotas_pagadas);
    if (n > total) {
      problemas.push(problemaBase({
        tipo: 'cuota', cuenta: c.acreedor, fecha: null, monto: null,
        mensaje: `${c.alias} (${c.acreedor}): hay ${n} pagos y el total es ${total}`,
        que_no_cuadra: 'Hay más cuotas pagadas que el total', por_que: 'Los movimientos ligados superan total_cuotas',
        accion_sugerida: 'Revisar los pagos ligados. No cambié el contador'
      }));
      continue;
    }
    if (n === guardadas) continue;
    problemas.push(problemaBase({
      tipo: 'cuota', cuenta: c.acreedor, mensaje: `${c.alias}: el contador dice ${guardadas} y hay ${n} pagos ligados`,
      que_no_cuadra: 'El contador de cuotas no coincide con los pagos', por_que: `${guardadas} guardadas y ${n} movimientos`,
      accion_sugerida: `Dejar el contador en ${n}`, estado: modo === 'aplicar' ? 'aplicado' : 'pendiente'
    }));
    if (modo !== 'aplicar') continue;
    await query('UPDATE compras_cuotas SET cuotas_pagadas = ?, terminada = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?', [n, n >= total ? 1 : 0, c.id]);
    cambios.push({ tipo: 'cuota', compra_id: Number(c.id), antes: { cuotas_pagadas: guardadas, terminada: Number(c.terminada) }, despues: { cuotas_pagadas: n, terminada: n >= total ? 1 : 0 } });
    await anotarHistorial('recalcular_cuota', Number(c.id), { cuotas_pagadas: guardadas, terminada: Number(c.terminada) }, { cuotas_pagadas: n, terminada: n >= total ? 1 : 0 });
  }

  const [abonos] = await query('SELECT id, deuda_id, monto, fecha, movimiento_id FROM abonos');
  const [usados] = await query('SELECT movimiento_id FROM abonos WHERE movimiento_id IS NOT NULL');
  const ocupados = new Set(usados.map((u) => Number(u.movimiento_id)));
  const [todosIds] = await query('SELECT id FROM movimientos');
  const existen = new Set(todosIds.map((m) => Number(m.id)));
  const [candidatos] = await query(
    `SELECT id, cuenta_id, fecha, descripcion, monto FROM movimientos
     WHERE tipo = 'cargo' AND tipo_movimiento = 'transferencia_terceros' AND duplicado_de IS NULL`
  );
  for (const a of abonos) {
    if (a.movimiento_id) {
      if (!existen.has(Number(a.movimiento_id))) {
        problemas.push(problemaBase({
          tipo: 'abono', fecha: String(a.fecha).slice(0, 10), monto: Number(a.monto),
          mensaje: `Abono de ${dinero(a.monto)} del ${fechaCL(a.fecha)} apunta a un movimiento que ya no existe`,
          que_no_cuadra: 'El abono tiene un movimiento_id que no está', por_que: 'El pago ligado desapareció', accion_sugerida: 'Volver a ligar el abono'
        }));
      }
      continue;
    }
    if (!enRango(a.fecha, desde, hasta)) continue;
    const fecha = String(a.fecha).slice(0, 10);
    const opciones = candidatos.filter((m) => !ocupados.has(Number(m.id)) && Math.round(Number(m.monto)) === Math.round(Number(a.monto))
      && Math.abs((Date.parse(String(m.fecha).slice(0, 10)) - Date.parse(fecha)) / 86400000) <= 2);
    if (opciones.length !== 1) {
      problemas.push(problemaBase({
        tipo: 'abono', fecha, monto: Number(a.monto),
        mensaje: `Abono de ${dinero(a.monto)} del ${fechaCL(fecha)} sin transferencia ligada${opciones.length > 1 ? ' (hay varias parecidas)' : ''}`,
        que_no_cuadra: 'El abono no tiene su transferencia', por_que: opciones.length > 1 ? 'Hay más de una transferencia del mismo monto' : 'No hay una transferencia de ese monto a ±2 días',
        accion_sugerida: 'Ligar la transferencia en /pendientes'
      }));
      continue;
    }
    const mov = opciones[0];
    problemas.push(problemaBase({
      tipo: 'abono', fecha, monto: Number(a.monto), cuenta_id: Number(mov.cuenta_id), cuenta: nombreCuenta.get(Number(mov.cuenta_id)) ?? null,
      movimiento_id: Number(mov.id), origen: 'manual',
      mensaje: `Abono de ${dinero(a.monto)} del ${fechaCL(fecha)} calza con la transferencia ${mov.id}: ${modo === 'aplicar' ? 'ligado' : 'se ligaría'}`,
      que_no_cuadra: 'El abono no estaba ligado a su transferencia', por_que: 'Mismo monto y fecha a ±2 días, una sola candidata',
      accion_sugerida: 'Ligar el abono a esa transferencia', estado: modo === 'aplicar' ? 'aplicado' : 'pendiente'
    }));
    if (modo !== 'aplicar') continue;
    await query('UPDATE abonos SET movimiento_id = ? WHERE id = ? AND movimiento_id IS NULL', [mov.id, a.id]);
    ocupados.add(Number(mov.id));
    cambios.push({ tipo: 'abono', abono_id: Number(a.id), antes: null, despues: Number(mov.id) });
    await anotarHistorial('ligar_abono', Number(a.id), { movimiento_id: null }, { movimiento_id: Number(mov.id) });
  }
}

async function saldos({ problemas, nombreCuenta, desde, hasta }) {
  const query = await consulta();
  const [dias] = await query('SELECT cuenta_id, fecha, saldo, etiqueta FROM saldos_dia');
  const porCuenta = new Map();
  for (const s of dias) {
    const lista = porCuenta.get(Number(s.cuenta_id)) ?? [];
    lista.push({ fecha: String(s.fecha).slice(0, 10), saldo: Number(s.saldo), cuenta_id: Number(s.cuenta_id), origen: 'captura', archivo: null });
    porCuenta.set(Number(s.cuenta_id), lista);
  }
  const [movs] = await query(
    `SELECT cuenta_id, fecha, monto, tipo FROM movimientos WHERE duplicado_de IS NULL AND (estado_calce IS NULL OR estado_calce = '' OR estado_calce = 'rechazado' OR estado_calce = 'pendiente' OR tipo_movimiento = 'transferencia_propia')`
  );
  for (const [cuentaId, puntos] of porCuenta) {
    const deltas = movs.filter((m) => Number(m.cuenta_id) === cuentaId).map((m) => ({
      fecha: String(m.fecha).slice(0, 10), delta: m.tipo === 'cargo' ? -Number(m.monto) : Number(m.monto)
    }));
    const hallados = conciliarPuntos(nombreCuenta.get(cuentaId) ?? `cuenta ${cuentaId}`, puntos, deltas)
      .filter((p) => enRango(p.fecha, desde, hasta));
    problemas.push(...hallados);
  }
  const [ahorros] = await query(`SELECT id, nombre, nombre_mostrar FROM cuentas WHERE tipo = 'ahorro' AND activa = 1`);
  for (const cuenta of ahorros) {
    const [puntos] = await query('SELECT fecha, saldo FROM saldos_ahorro WHERE cuenta_id = ?', [cuenta.id]);
    const [ops] = await query(
      `SELECT fecha, monto, tipo, nota FROM movimientos_ahorro WHERE cuenta_id = ? AND NOT (tipo = 'rendimiento' AND nota = 'Diferencia al corregir el saldo')`,
      [cuenta.id]
    );
    const deltas = ops.map((m) => ({
      fecha: String(m.fecha).slice(0, 10),
      delta: m.tipo === 'retiro' ? -Math.abs(Number(m.monto)) : Number(m.monto)
    }));
    problemas.push(...conciliarPuntos(cuenta.nombre_mostrar || cuenta.nombre, puntos.map((p) => ({
      fecha: String(p.fecha).slice(0, 10), saldo: Number(p.saldo), origen: 'captura', cuenta_id: Number(cuenta.id)
    })), deltas).filter((p) => enRango(p.fecha, desde, hasta)));
  }
}

async function integridad({ problemas, movimientos, nombreCuenta, desde, hasta }) {
  const query = await consulta();
  const [cuentas] = await query('SELECT id FROM cuentas');
  const ids = new Set(cuentas.map((c) => Number(c.id)));
  const hoy = fechaHoySantiago();
  const limite = sumarDias(hoy, 370);
  for (const m of movimientos) {
    if (!enRango(m.fecha, desde, hasta)) continue;
    if (!ids.has(m.cuenta_id)) {
      problemas.push(problemaBase({
        tipo: 'integridad', movimiento_id: m.id, fecha: m.fecha, monto: m.monto, origen: origenDe(m), archivo: m.importado_de || null,
        mensaje: `Movimiento ${m.id} (${m.descripcion}) no tiene una cuenta que exista`,
        que_no_cuadra: 'Movimiento sin cuenta', por_que: 'cuenta_id no está en cuentas', accion_sugerida: 'Asignarle una cuenta'
      }));
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(m.fecha) || m.fecha < '2000-01-01' || m.fecha > limite) {
      problemas.push(problemaBase({
        tipo: 'integridad', cuenta: nombreCuenta.get(m.cuenta_id) ?? null, cuenta_id: m.cuenta_id, movimiento_id: m.id, fecha: m.fecha, monto: m.monto, origen: origenDe(m),
        mensaje: `Movimiento ${m.id} tiene fecha fuera de rango (${m.fecha})`,
        que_no_cuadra: 'Fecha fuera de rango', por_que: 'Es anterior a 2000 o más de un año hacia adelante', accion_sugerida: 'Corregir la fecha'
      }));
    }
  }
  const [sueltos] = await query(
    `SELECT id, cuenta_id, fecha, monto, descripcion FROM movimientos WHERE estado_calce = 'pendiente' OR (traspaso_id IS NOT NULL AND traspaso_id IN (
       SELECT traspaso_id FROM movimientos WHERE traspaso_id IS NOT NULL GROUP BY traspaso_id HAVING COUNT(*) <> 2))`
  );
  for (const m of sueltos) {
    if (!enRango(m.fecha, desde, hasta)) continue;
    problemas.push(problemaBase({
      tipo: 'traspaso', cuenta: nombreCuenta.get(Number(m.cuenta_id)) ?? null, cuenta_id: Number(m.cuenta_id), fecha: String(m.fecha).slice(0, 10),
      monto: Number(m.monto), movimiento_id: Number(m.id), origen: 'manual',
      mensaje: `Traspaso con un solo lado: ${m.descripcion} ${dinero(m.monto)} del ${fechaCL(m.fecha)}`,
      que_no_cuadra: 'Falta el otro lado del traspaso', por_que: 'Quedó pendiente de calzar o el par no tiene dos movimientos',
      accion_sugerida: 'Esperar la otra cartola o confirmarlo en /pendientes'
    }));
  }
}

/**
 * Las correcciones de datos de cartolas (ver correccionesDatos.js): la tarjeta correcta de cada cartola, los abonos de tarjeta de crédito que eran ingreso
 * (pago_tarjeta) y las compras en cuotas como pagos por partes. En modo revisar solo cuentan; en aplicar cambian y quedan en `cambios` para deshacer.
 */
async function correccionesDeCartolas({ problemas, modo, cambios }) {
  const aplicar = modo === 'aplicar';
  const r = await ejecutarCorrecciones({ aplicar });
  const estado = aplicar ? 'aplicado' : 'pendiente';
  const hay = r.tarjeta.archivos > 0 || r.pagos.encontrados > 0 || r.esperas.encontrados > 0 || r.comprasDeCartola.contadores.length > 0 || r.comprasDeCartola.nombres.length > 0 || r.credito.creadas > 0 || r.credito.vinculadas > 0 || r.credito.leidos > 0 || r.credito.sinFacturado.length > 0 || (aplicar ? r.cuotas.creadas + r.cuotas.actualizadas + r.cuotas.ligados : r.cuotas.movimientos) > 0;
  if (!hay) return;
  const [, lineaPagos, lineaCredito, lineaEsperas, lineaCuotas, lineaCompras] = lineasDeCorrecciones(r);
  if (r.tarjeta.archivos > 0) {
    problemas.push(problemaBase({
      tipo: 'correccion', origen: 'cartola', mensaje: `${r.tarjeta.archivos} cartola(s) estaban en otra cuenta; ${r.tarjeta.movimientos} movimientos pasan a la tarjeta con esos últimos 4`,
      que_no_cuadra: 'Una cartola quedó en una cuenta distinta de la tarjeta con sus mismos últimos 4 dígitos', por_que: 'Existe una tarjeta (manual o automática) con esos dígitos',
      accion_sugerida: 'Pasar sus movimientos a esa tarjeta', estado
    }));
  }
  if (r.pagos.encontrados > 0) {
    problemas.push(problemaBase({
      tipo: 'correccion', origen: 'cartola', mensaje: lineaPagos, que_no_cuadra: 'Abonos de una tarjeta de crédito contados como ingreso',
      por_que: 'En una cartola de tarjeta de crédito los abonos y pagos son pagos a la tarjeta, no ingresos', accion_sugerida: 'Reclasificarlos como pago_tarjeta', estado
    }));
  }
  if (r.credito.sinFacturado.length > 0) {
    problemas.push(problemaBase({
      tipo: 'correccion', origen: 'cartola', mensaje: `No pude leer el monto facturado de ${r.credito.sinFacturado.length} cartola(s) de tarjeta (${r.credito.sinFacturado.slice(0, 3).join(', ')}): quedó vacío, no se inventó un monto`,
      que_no_cuadra: 'Falta el monto total facturado de una cartola', por_que: 'No encontré «MONTO TOTAL FACTURADO A PAGAR» con un monto legible', accion_sugerida: 'Revisar la cartola', estado: 'pendiente'
    }));
  }
  if (r.credito.creadas > 0 || r.credito.vinculadas > 0) {
    problemas.push(problemaBase({
      tipo: 'correccion', origen: 'cartola', mensaje: lineaCredito, que_no_cuadra: 'Una tarjeta de crédito sin su cuenta de crédito',
      por_que: 'La cartola trae los datos de la cuenta (cupo, titular, saldos) pero la tarjeta no tenía cuenta vinculada', accion_sugerida: 'Crear la cuenta de crédito automática y vincularla', estado
    }));
  }
  if (r.comprasDeCartola.contadores.length > 0 || r.comprasDeCartola.nombres.length > 0) {
    problemas.push(problemaBase({
      tipo: 'correccion', origen: 'cartola', mensaje: lineaCompras, que_no_cuadra: 'El contador o el nombre de una compra en cuotas de cartola no sale de las cartolas',
      por_que: 'El contador es la cuota x/y más alta de las cartolas (o los pagos encontrados, si fueran más) y el nombre es la glosa sin «tasa int», porcentajes ni «cuota x/y»', accion_sugerida: 'Recalcular el contador y limpiar el nombre', estado
    }));
  }
  if (r.esperas.encontrados > 0) {
    problemas.push(problemaBase({
      tipo: 'correccion', origen: 'cartola', mensaje: lineaEsperas, que_no_cuadra: 'Abonos de una tarjeta de crédito esperando una respuesta',
      por_que: 'En una cartola de tarjeta de crédito los abonos y pagos son pagos a la tarjeta: no se preguntan', accion_sugerida: 'Guardarlos como pago_tarjeta', estado
    }));
  }
  if ((aplicar ? r.cuotas.creadas + r.cuotas.actualizadas + r.cuotas.ligados : r.cuotas.movimientos) > 0) {
    problemas.push(problemaBase({
      tipo: 'correccion', origen: 'cartola', mensaje: lineaCuotas, que_no_cuadra: 'Compras en cuotas de una tarjeta que no son un pago por partes',
      por_que: 'La glosa trae la cuota (01/06, CUOTA 3 DE 12...); la misma compra en varias cartolas es un solo pago por partes', accion_sugerida: 'Crear o actualizar el pago por partes', estado
    }));
  }
  if (!aplicar) return;
  for (const d of r.tarjeta.detalle) cambios.push({ tipo: 'correccion_tarjeta', ruta: d.ruta, archivo_id: d.archivo_id, de: d.de, a: d.a });
  if (r.pagos.ids.length > 0) cambios.push({ tipo: 'correccion_pagos', ids: r.pagos.ids });
  for (const n of r.comprasDeCartola.nombres) cambios.push({ tipo: 'correccion_nombre_cuota', compra_id: n.id, antes: n.antes });
  if (r.credito.tarjetasVinculadas.length > 0 || r.credito.ids.length > 0) cambios.push({ tipo: 'correccion_credito', tarjetas: r.credito.tarjetasVinculadas, cuentas: r.credito.ids });
  if (r.cuotas.creadasIds.length > 0 || r.cuotas.movimientosLigados.length > 0) {
    cambios.push({ tipo: 'correccion_cuotas', compras: r.cuotas.creadasIds, movimientos: r.cuotas.movimientosLigados });
  }
}

async function archivosSueltos(problemas) {
  const query = await consulta();
  const referenciados = new Set();
  const registrar = (ruta) => {
    if (!ruta) return;
    const texto = String(ruta).replace(/\\/g, '/');
    referenciados.add(texto);
    const abs = resolverRuta(texto);
    if (abs) referenciados.add(path.relative(rutaRaiz(), abs).split(path.sep).join('/'));
  };
  const [a] = await query('SELECT ruta_archivo FROM archivos_importados');
  const [b] = await query('SELECT archivo FROM capturas_ahorro');
  const [c] = await query('SELECT archivo FROM respaldos_ingreso');
  const [d] = await query('SELECT archivo FROM saldos_ahorro WHERE archivo IS NOT NULL');
  const [e] = await query(`SELECT importado_de, archivo_respaldo FROM movimientos WHERE importado_de IS NOT NULL OR (archivo_respaldo IS NOT NULL AND archivo_respaldo <> '')`);
  // Los archivos que se subieron por Carga viven en cargas.archivos (JSON con la ruta de cada uno)
  const [g] = await query('SELECT archivos FROM cargas WHERE archivos IS NOT NULL');
  for (const f of a) registrar(f.ruta_archivo);
  for (const f of b) registrar(f.archivo);
  for (const f of c) registrar(f.archivo);
  for (const f of d) registrar(f.archivo);
  for (const f of e) {
    registrar(f.importado_de);
    registrar(f.archivo_respaldo);
  }
  for (const f of g) {
    try {
      for (const a of JSON.parse(f.archivos) ?? []) registrar(a?.ruta);
    } catch {
      // un JSON dañado no impide revisar el resto
    }
  }
  for (const ruta of referenciados) {
    const leido = await leerBuffer(ruta);
    if (!leido.ok) {
      problemas.push(problemaBase({
        tipo: 'archivo', archivo: ruta, origen: ruta.includes('finanzas/ahorros') ? 'captura' : 'cartola',
        mensaje: `Registro sin archivo: ${path.basename(ruta)}`, que_no_cuadra: 'Hay un registro cuyo archivo no está', por_que: leido.causa, accion_sugerida: 'Volver a subir el archivo'
      }));
    }
  }
  const enDisco = [];
  await caminar(rutaRaiz(), rutaRaiz(), enDisco);
  let sueltos = 0;
  for (const rel of enDisco) {
    if (referenciados.has(rel)) continue;
    sueltos += 1;
    if (sueltos <= 30) {
      problemas.push(problemaBase({
        tipo: 'archivo', archivo: rel, origen: rel.includes('finanzas/ahorros') ? 'captura' : 'cartola',
        mensaje: `Archivo sin registro: ${rel}`, que_no_cuadra: 'El archivo está en el storage y ninguna tabla lo cita',
        por_que: `Busqué en ${TABLAS_BUSCADAS}: no aparece en ninguna`, accion_sugerida: 'Revisar si sobra o si falta el registro'
      }));
    }
  }
  if (sueltos > 30) {
    problemas.push(problemaBase({
      tipo: 'archivo', mensaje: `Hay ${sueltos} archivos sin registro. Mostré los primeros 30.`,
      que_no_cuadra: 'Archivos sin registro', por_que: `Están en el storage y no en ${TABLAS_BUSCADAS}`, accion_sugerida: 'Revisar el storage'
    }));
  }
}

async function caminar(dir, raiz, salida) {
  let entradas = [];
  try {
    entradas = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entradas) {
    if (dir === raiz && (e.name === 'respaldos' || e.name === 'tmp')) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) await caminar(abs, raiz, salida);
    else if (e.isFile()) salida.push(path.relative(raiz, abs).split(path.sep).join('/'));
  }
}

async function anotarHistorial(accion, registroId, antes, despues) {
  const query = await consulta();
  await query(
    `INSERT INTO historial_cambios (creado_ms, accion, tipo, registro_id, antes, despues) VALUES (?, ?, 'sincronizacion', ?, ?, ?)`,
    [Date.now(), accion, registroId ?? null, antes ? JSON.stringify(antes) : null, despues ? JSON.stringify(despues) : null]
  );
}

export async function listarSincronizaciones(limite = 30) {
  const query = await consulta();
  const [filas] = await query('SELECT id, fecha, modo, desde_fecha, hasta_fecha, estado, resumen, respaldo, creado FROM sincronizaciones ORDER BY id DESC LIMIT ?', [Math.min(100, Math.max(1, limite))]);
  return filas.map(publicoLista);
}

export async function obtenerSincronizacion(id) {
  const query = await consulta();
  const [filas] = await query('SELECT * FROM sincronizaciones WHERE id = ?', [id]);
  if (!filas[0]) return null;
  return publicoDetalle(filas[0]);
}

function leerJson(texto, vacio) {
  try { return texto ? JSON.parse(texto) : vacio; } catch { return vacio; }
}

function publicoLista(f) {
  return {
    id: Number(f.id), fecha: f.fecha, modo: f.modo, desde: f.desde_fecha ?? null, hasta: f.hasta_fecha ?? null,
    estado: f.estado, resumen: leerJson(f.resumen, {}), respaldo: f.respaldo ?? null
  };
}

function publicoDetalle(f) {
  const detalle = leerJson(f.detalle, { problemas: [], cambios: [] });
  return { ...publicoLista(f), problemas: detalle.problemas ?? [], cambios: (detalle.cambios ?? []).length };
}

export async function deshacerSincronizacion(id) {
  if (corriendo) throw fallo('Hay una sincronización en curso');
  const query = await consulta();
  const [filas] = await query('SELECT * FROM sincronizaciones WHERE id = ?', [id]);
  const f = filas[0];
  if (!f) throw fallo('No encontré esa sincronización', 404);
  if (f.estado === 'deshecha') throw fallo('Esa sincronización ya está deshecha');
  if (f.modo !== 'aplicar' || f.estado !== 'lista') throw fallo('Solo se deshace una sincronización aplicada que terminó');
  const detalle = leerJson(f.detalle, { cambios: [] });
  for (const c of [...(detalle.cambios ?? [])].reverse()) {
    if (c.tipo === 'duplicado') await query('UPDATE movimientos SET duplicado_de = NULL WHERE id = ?', [c.movimiento_id]);
    else if (c.tipo === 'cuota') await query('UPDATE compras_cuotas SET cuotas_pagadas = ?, terminada = ? WHERE id = ?', [c.antes.cuotas_pagadas, c.antes.terminada ? 1 : 0, c.compra_id]);
    else if (c.tipo === 'abono') await query('UPDATE abonos SET movimiento_id = NULL WHERE id = ?', [c.abono_id]);
    else if (c.tipo === 'respaldo') await query('UPDATE respaldos_ingreso SET movimiento_id = NULL WHERE id = ?', [c.respaldo_id]);
    else if (c.tipo === 'traspaso') {
      await query(
        'UPDATE movimientos SET traspaso_id = ?, estado_calce = ?, tipo_movimiento = ?, cuenta_destino_id = ? WHERE id = ?',
        [c.antes.traspaso_id, c.antes.estado_calce, c.antes.tipo_movimiento, c.antes.cuenta_destino_id, c.movimiento_id]
      );
    } else if (c.tipo === 'ahorro_nuevo') await query(`DELETE FROM movimientos_ahorro WHERE id = ? AND nota = 'traspaso'`, [c.ahorro_id]);
    else if (c.tipo === 'espera') await query(`UPDATE movimientos_en_espera SET estado = 'descartado', motivo = 'Sincronización deshecha' WHERE id = ? AND estado = 'pendiente'`, [c.espera_id]);
    else if (c.tipo === 'correccion_pagos') {
      await query(`UPDATE movimientos SET tipo_movimiento = 'ingreso' WHERE tipo_movimiento = 'pago_tarjeta' AND id IN (${c.ids.map(() => '?').join(', ')})`, c.ids);
    } else if (c.tipo === 'correccion_tarjeta') {
      await query('UPDATE movimientos SET cuenta_id = ? WHERE importado_de = ? AND cuenta_id = ?', [c.de, c.ruta, c.a]);
      await query('UPDATE archivos_importados SET cuenta_id = ? WHERE id = ?', [c.de, c.archivo_id]);
    } else if (c.tipo === 'correccion_nombre_cuota') {
      await query('UPDATE compras_cuotas SET alias = ? WHERE id = ?', [c.antes, c.compra_id]);
    } else if (c.tipo === 'correccion_credito') {
      // Las tarjetas vuelven a quedar sin cuenta y las cuentas de crédito que se crearon se quitan (no tienen movimientos propios)
      if (c.tarjetas?.length) await query(`UPDATE cuentas SET cuenta_vinculada_id = NULL WHERE id IN (${c.tarjetas.map(() => '?').join(', ')})`, c.tarjetas);
      if (c.cuentas?.length) await query(`DELETE FROM cuentas WHERE tipo = 'cuenta_credito' AND id IN (${c.cuentas.map(() => '?').join(', ')}) AND id NOT IN (SELECT cuenta_id FROM movimientos)`, c.cuentas);
    } else if (c.tipo === 'correccion_cuotas') {
      if (c.movimientos?.length) await query(`UPDATE movimientos SET compra_cuota_id = NULL, numero_cuota = NULL WHERE id IN (${c.movimientos.map(() => '?').join(', ')})`, c.movimientos);
      if (c.compras?.length) await query(`DELETE FROM compras_cuotas WHERE id IN (${c.compras.map(() => '?').join(', ')})`, c.compras);
    } else if (c.tipo === 'pago_tarjeta') {
      await query('UPDATE movimientos SET tipo_movimiento = ?, cuenta_destino_id = ? WHERE id = ?', [c.antes.tipo_movimiento, c.antes.cuenta_destino_id, c.movimiento_id]);
    } else if (c.tipo === 'pago_cartola_registrado') {
      await query('UPDATE archivos_importados SET pago_movimiento_id = ?, pago_fecha = ?, pago_origen = ? WHERE id = ?', [c.antes.pago_movimiento_id, c.antes.pago_fecha, c.antes.pago_origen, c.archivo_id]);
    } else if (c.tipo === 'rechazo_pago') {
      await query(`DELETE FROM calces_rechazados WHERE salida_id = ? AND entrada_id = ? AND motivo = 'pago_cartola'`, [c.salida_id, c.entrada_id]);
    } else if (c.tipo === 'postergar_cartola') {
      await query('DELETE FROM cartolas_postergadas WHERE archivo_id = ?', [c.archivo_id]);
      if (c.antes) {
        await query(
          'INSERT INTO cartolas_postergadas (archivo_id, hasta, modo, sincronizacion_id, creado) VALUES (?, ?, ?, ?, ?)',
          [c.antes.archivo_id, c.antes.hasta, c.antes.modo, c.antes.sincronizacion_id ?? null, c.antes.creado ?? Date.now()]
        );
      }
    }
  }
  await query(`UPDATE sincronizaciones SET estado = 'deshecha' WHERE id = ?`, [id]);
  await (await import('./estadoCuotas.js')).recalcularContadores();
  return obtenerSincronizacion(id);
}
