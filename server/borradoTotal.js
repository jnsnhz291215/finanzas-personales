/**
 * Borrado total del sistema: elimina TODOS los datos del usuario. Lo usan la API (POST /api/v1/sistema/borrado/confirmar) y el bot (/borrartodo),
 * siempre después de confirmar con un código que llega por Telegram (ver codigosBorrado.js).
 *
 * borrarTodo() hace, en este orden:
 *   1. Respaldo completo en <storage>/respaldos/borrado-AAAAMMDD-HHMMSS/: copia de la base de datos (SQLite: finanzas.db; MariaDB: volcado .sql) con
 *      todas las tablas, un .tar.gz de los archivos subidos (cartolas, comprobantes y el resto de storage, sin respaldos/ ni tmp/) y contenido.json
 *      con las filas por tabla. Si el respaldo falla NO se borra nada.
 *   2. Borra todas las tablas de datos en una transacción (hijos antes que padres) y recrea las semillas de una instalación nueva (categorías
 *      base y plan de ahorro por defecto). No toca el esquema.
 *   3. Borra los archivos subidos de storage (todo salvo respaldos/) y recrea las carpetas base.
 *   4. Cierra todas las sesiones de la app (sesiones_app).
 *
 * Qué tablas se borran, cuáles no y por qué: ver TABLAS_A_BORRAR, TABLAS_QUE_SE_CONSERVAN y planDeBorrado. Una tabla que aparezca en la base y no
 * esté clasificada se borra igual (es un borrado total) y se informa como «no clasificada».
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { rutaRaiz, ensureStorageDirs } from './storage.js';
import { crearRespaldo, CATEGORIAS_BASE, fraseCorrecta } from './reset.js';
import { enTransaccion } from './transaccion.js';
import { describirError } from './telegram/errores.js';

async function bd() {
  return import('./db.js');
}

/** Tablas de datos que se vacían, en orden: los hijos antes que los padres (por las claves foráneas) */
export const TABLAS_A_BORRAR = [
  'saldos_dia',          // saldos de Mercado Pago (disponible) leídos de las capturas, para conciliar
  'saldos_ahorro',       // anclas del saldo de ahorro (captura de la reserva o ingreso manual)
  'movimientos_ahorro',  // depósitos, retiros y rendimientos; antes que movimientos, al que pueden apuntar
  'capturas_ahorro',     // archivos de las capturas (Storage/finanzas/ahorros/)
  'alias_ahorro',        // nombres configurables de la reserva y de Juan
  'fijos_pagos',         // pago de un gasto fijo en un mes (apunta a un movimiento)
  'fijos_descartados',   // glosas que se dijo que no son gasto fijo
  'calces_rechazados',   // pares que el usuario dijo que no son el mismo traspaso
  'preferencias',        // avisos ya enviados (por ejemplo, el recordatorio de captura)
  'sincronizaciones',    // informes de sincronizar (el detalle vive en la fila; no hay archivos propios)
  'cartolas_postergadas', // cartola adelantada que se dejó para el mes de vencimiento
  'respaldos_ingreso',   // liquidaciones y comprobantes de ingreso (sus archivos van en el storage, que también se vacía)
  'movimientos_en_espera',
  'cargas',
  'abonos',              // abonos de las deudas con abonos libres
  'botones_temporales',  // vencimientos de botones del bot
  'mensajes_chat',       // ids de mensajes del chat (para /limpiar)
  'mensajes_registro',   // qué mensaje de Telegram creó cada registro
  'historial_cambios',   // historial de eliminaciones y correcciones
  'cargos_cartola',      // cargos leídos de cartolas (memoria de compras que se repiten)
  'pagos_prestamos',     // pagos de préstamos
  'movimientos',
  'archivos_importados', // cartolas procesadas
  'gastos_fijos',
  'datos_transferencia',
  'destinatarios_transferencia',
  'reglas_categoria',
  'compras_cuotas',
  'grupos_cuotas',
  'deudas',
  'cuentas',
  'categorias'           // se vuelven a crear las de una instalación nueva
];

/** Tablas que NO se borran, con el motivo */
export const TABLAS_QUE_SE_CONSERVAN = {
  usuario: 'es la credencial del administrador de la web antigua, no un dato financiero',
  plan_ahorro: 'es una fila única de configuración: no se borra, vuelve a sus valores por defecto'
};

/** Las sesiones no se borran: se cierran (revocada = 1) al final */
export const TABLA_SESIONES = 'sesiones_app';

/** Frase que hay que escribir para confirmar el borrado total (la misma de /reset) */
export const FRASE_BORRADO = 'BORRAR TODO';
export const fraseDeBorradoCorrecta = (texto) => fraseCorrecta(texto, 'todo');

/**
 * Clasifica las tablas que existen en la base: cuáles se borran (en orden), cuáles se conservan, cuáles se cierran y cuáles no están
 * clasificadas (se borran al principio, por si son hijas de alguna). Función pura.
 */
export function planDeBorrado(existentes) {
  const hay = new Set(existentes.map(t => String(t).toLowerCase()));
  const conocidas = new Set([...TABLAS_A_BORRAR, ...Object.keys(TABLAS_QUE_SE_CONSERVAN), TABLA_SESIONES]);
  const noClasificadas = [...hay].filter(t => !conocidas.has(t)).sort();
  return {
    borrar: [...noClasificadas, ...TABLAS_A_BORRAR.filter(t => hay.has(t))],
    conservar: Object.keys(TABLAS_QUE_SE_CONSERVAN).filter(t => hay.has(t)),
    cerrar: hay.has(TABLA_SESIONES) ? [TABLA_SESIONES] : [],
    noClasificadas
  };
}

const pad = (n) => String(n).padStart(2, '0');

/** Nombre de la carpeta del respaldo en hora de Chile: borrado-20261125-143005 */
export function nombreRespaldoBorrado(ahora = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(ahora).map(x => [x.type, x.value])
  );
  return `borrado-${p.year}${p.month}${p.day}-${pad(p.hour)}${pad(p.minute)}${pad(p.second)}`;
}

export const esNombreRespaldoBorrado = (nombre) => /^borrado-\d{8}-\d{6}$/.test(String(nombre ?? ''));

/**
 * Una carpeta de storage sobre la que es seguro vaciar archivos: absoluta y no la raíz del disco ni la carpeta personal. Si no, lanza (nunca se
 * borra nada en una ruta dudosa).
 */
export function validarCarpetaStorage(ruta) {
  const r = path.resolve(String(ruta ?? ''));
  const partes = r.split(path.sep).filter(Boolean);
  if (!path.isAbsolute(String(ruta ?? '')) || partes.length < 2 || r === path.resolve(os.homedir())) {
    throw Object.assign(new Error('la carpeta de storage no es segura para vaciarla'), { paso: 'archivos' });
  }
  return r;
}

// ---------------------------------------------------------------------------
// Lectura del esquema y conteos
// ---------------------------------------------------------------------------

/** Nombres de las tablas que existen en la base (sin las internas de SQLite) */
export async function tablasDelEsquema() {
  const { query, motorDB } = await bd();
  if (motorDB === 'sqlite') {
    const [filas] = await query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
    return filas.map(f => f.name);
  }
  const [filas] = await query(
    "SELECT TABLE_NAME AS nombre FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME"
  );
  return filas.map(f => f.nombre ?? f.TABLE_NAME);
}

async function contarTabla(tabla) {
  const { query } = await bd();
  const [filas] = await query(`SELECT COUNT(*) AS n FROM ${tabla}`);
  return Number(filas[0]?.n ?? 0);
}

/** Cuántos archivos hay en una carpeta (recursivo), sin contar la carpeta respaldos/ de la raíz */
async function contarArchivos(carpeta, { raiz = true } = {}) {
  let total = 0;
  let entradas;
  try {
    entradas = await fs.readdir(carpeta, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entradas) {
    if (raiz && e.name === 'respaldos') continue;
    if (e.isDirectory()) total += await contarArchivos(path.join(carpeta, e.name), { raiz: false });
    else if (e.isFile()) total++;
  }
  return total;
}

/** Lo que se borraría: filas por tabla y archivos (para mostrar antes de pedir el código) */
export async function contarTodo() {
  const plan = planDeBorrado(await tablasDelEsquema());
  const tablas = {};
  for (const t of plan.borrar) tablas[t] = await contarTabla(t);
  const sesiones = plan.cerrar.length > 0 ? await contarSesionesActivas() : 0;
  return { tablas, filas: Object.values(tablas).reduce((s, n) => s + n, 0), archivos: await contarArchivos(validarCarpetaStorage(rutaRaiz())), sesiones };
}

async function contarSesionesActivas() {
  const { query } = await bd();
  const [filas] = await query('SELECT COUNT(*) AS n FROM sesiones_app WHERE revocada = 0');
  return Number(filas[0]?.n ?? 0);
}

// ---------------------------------------------------------------------------
// Borrado
// ---------------------------------------------------------------------------

const PLAN_POR_DEFECTO_SQL = 'UPDATE plan_ahorro SET ingreso_base = NULL, pct_fijos = 50, pct_libres = 30, pct_ahorro = 20 WHERE id = 1';

/** Borra las tablas en una transacción. Devuelve las filas borradas por tabla. En SQLite incluye las semillas; en MariaDB van después (ver sembrar). */
async function borrarTablas(tablas) {
  const { motorDB } = await bd();
  const borradas = {};
  await enTransaccion(async (q) => {
    if (motorDB === 'sqlite') await q('PRAGMA defer_foreign_keys = ON');
    else await q('SET FOREIGN_KEY_CHECKS = 0');
    try {
      for (const t of tablas) borradas[t] = (await q(`DELETE FROM ${t}`)).cambios ?? 0;
      await q(PLAN_POR_DEFECTO_SQL);
      if (motorDB === 'sqlite') {
        // Que los números de id vuelvan a empezar en 1, como en una instalación nueva
        for (const t of tablas) await q('DELETE FROM sqlite_sequence WHERE name = ?', [t]);
        for (const c of CATEGORIAS_BASE) await q('INSERT INTO categorias (nombre, color, icono) VALUES (?, ?, ?)', c);
      }
    } finally {
      if (motorDB !== 'sqlite') await q('SET FOREIGN_KEY_CHECKS = 1');
    }
  });

  if (motorDB !== 'sqlite') {
    // ALTER TABLE confirma implícitamente, por eso va después de la transacción
    const { getConnection } = await bd();
    const pool = await getConnection();
    for (const t of tablas) await pool.query(`ALTER TABLE ${t} AUTO_INCREMENT = 1`);
    for (const c of CATEGORIAS_BASE) await pool.query('INSERT INTO categorias (nombre, color, icono) VALUES (?, ?, ?)', c);
  }
  return borradas;
}

/** Vacía storage salvo respaldos/ (y recrea las carpetas base). Devuelve { borrados, fallidos }. */
export async function vaciarStorageSalvoRespaldos() {
  const raiz = validarCarpetaStorage(rutaRaiz());
  let borrados = 0;
  let fallidos = 0;
  let entradas = [];
  try {
    entradas = await fs.readdir(raiz);
  } catch {
    entradas = [];
  }
  for (const nombre of entradas) {
    if (nombre === 'respaldos') continue;
    const ruta = path.join(raiz, nombre);
    try {
      borrados += await contarArchivos(ruta, { raiz: false }) || 1;
      await fs.rm(ruta, { recursive: true, force: true });
    } catch {
      fallidos++;
    }
  }
  await ensureStorageDirs();
  return { borrados, fallidos };
}

async function cerrarSesiones() {
  const { revocarTodas } = await import('./api/sesiones.js');
  return revocarTodas();
}

let enCurso = false;
export const borradoEnCurso = () => enCurso;

/**
 * Borra todos los datos. Devuelve el resumen
 *   { respaldo: { ruta, tablas }, tablas: { tabla: filas }, filas, archivos, archivosFallidos, sesionesCerradas, conservadas, noClasificadas, semillas }
 * Si algo falla antes de borrar, lanza un error con `paso` y no deja nada borrado: 'respaldo' (no se borró nada) o 'borrado' (la transacción se deshizo).
 */
export async function borrarTodo({ origen = 'desconocido' } = {}) {
  if (enCurso) throw Object.assign(new Error('ya hay un borrado en curso'), { paso: 'borrado', estado: 409 });
  enCurso = true;
  const registro = (texto) => console.error(`[borrado] ${texto}`);
  try {
    registro(`inicio (origen: ${origen})`);
    const carpeta = validarCarpetaStorage(rutaRaiz());
    const plan = planDeBorrado(await tablasDelEsquema());
    const antes = await contarTodo();

    // 1. Respaldo completo: si falla, no se borra nada
    let respaldo;
    try {
      respaldo = await crearRespaldo('borrado', { nombre: nombreRespaldoBorrado() });
      await fs.writeFile(
        path.join(respaldo.absoluta, 'contenido.json'),
        JSON.stringify({ creado: new Date().toISOString(), origen, tablas: antes.tablas, archivos: antes.archivos }, null, 2),
        { mode: 0o600 }
      );
    } catch (error) {
      registro(`falló el respaldo, no se borró nada (${error.codigo ?? error.code ?? error.name})`);
      throw Object.assign(error, { paso: 'respaldo', objeto: 'el respaldo previo al borrado' });
    }

    // 2. Borrado de la base de datos (una transacción)
    let tablas;
    try {
      tablas = await borrarTablas(plan.borrar);
      await (await import('./migracionAhorros.js')).sembrarSiFaltan();
    } catch (error) {
      registro(`falló el borrado de la base, se deshizo (${error.code ?? error.name})`);
      throw Object.assign(error, { paso: 'borrado', objeto: 'los datos' });
    }

    // 3. Archivos subidos
    let archivos = { borrados: 0, fallidos: 0 };
    try {
      archivos = await vaciarStorageSalvoRespaldos();
    } catch (error) {
      registro(`no se pudieron borrar los archivos (${error.code ?? error.name})`);
      archivos = { borrados: 0, fallidos: 1 };
    }

    // 4. Sesiones de la app: al final
    const sesionesCerradas = await cerrarSesiones().catch(() => 0);

    const resumen = {
      respaldo: { ruta: respaldo.ruta, tablas: antes.tablas },
      tablas,
      filas: Object.values(tablas).reduce((s, n) => s + n, 0),
      // Los archivos que había (sin contar las carpetas base que se recrean ni los respaldos)
      archivos: antes.archivos,
      archivosFallidos: archivos.fallidos,
      sesionesCerradas,
      conservadas: plan.conservar,
      noClasificadas: plan.noClasificadas,
      semillas: { categorias: CATEGORIAS_BASE.length, planAhorro: 'valores por defecto' }
    };
    registro(`terminado: ${resumen.filas} filas, ${resumen.archivos} archivos, ${sesionesCerradas} sesiones cerradas (storage: ${path.basename(carpeta)})`);
    return resumen;
  } finally {
    enCurso = false;
  }
}

/** El resumen en líneas de texto plano (para Telegram) */
export function lineasDeResumen(r) {
  const con = Object.entries(r.tablas).filter(([, n]) => n > 0).map(([t, n]) => `${t}: ${n}`);
  return [
    `Filas borradas: ${r.filas}`,
    ...(con.length > 0 ? [con.join(' · ')] : []),
    `Archivos borrados: ${r.archivos}${r.archivosFallidos ? ` (no pude borrar ${r.archivosFallidos} carpeta(s))` : ''}`,
    `Sesiones de la app cerradas: ${r.sesionesCerradas}`,
    `Respaldo: ${r.respaldo.ruta}`,
    `Se recrearon las ${r.semillas.categorias} categorías base y el plan de ahorro con sus valores por defecto.`
  ];
}

/** Describe un error del borrado para el usuario: paso y causa */
export function describirFalloBorrado(error) {
  const paso = error?.paso ?? 'borrado';
  if (paso === 'respaldo' && error?.comando) {
    const completa = String(error.causaDump || 'sin detalle del volcado');
    const causa = completa.length > 1500 ? `${completa.slice(0, 1500)}… (el resto está en el log)` : completa;
    const mensaje = `Paso ${paso}. Comando: ${error.comando}. Causa: ${causa}`;
    return { paso, causa, mensaje };
  }
  const d = describirError(error, paso === 'respaldo' ? 'respaldo' : 'borrar_todo', error?.objeto ?? 'los datos', { registrar: true });
  return { paso, causa: d.causa, mensaje: d.plano };
}
