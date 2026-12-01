/**
 * Restaurar un respaldo hecho por el borrado total (respaldos/borrado-AAAAMMDD-HHMMSS/). Lo usa la tarea «Restaurar respaldo» de /mantenimiento, siempre
 * con confirmación y código de Telegram.
 *
 *  - Antes de restaurar se hace OTRO respaldo del estado de ahora (respaldos/antes-de-restaurar-AAAAMMDD-HHMMSS/) para poder volver atrás.
 *  - SQLite: se copian de vuelta TODAS las tablas del respaldo (menos usuario) con las claves foráneas apagadas durante la copia.
 *    MariaDB: se importa el .sql con mysql (sin shell; la contraseña va en un archivo de opciones temporal).
 *    Sirve el volcado de mariadb-dump/mysqldump y el de Node (DROP TABLE, CREATE TABLE e INSERT por fila).
 *  - Los archivos: se borra el storage actual (salvo respaldos/) y se descomprime el .tar.gz del respaldo.
 *  - Las sesiones de la app se cierran al final (las del respaldo no deben revivir).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { rutaRaiz, ensureStorageDirs } from './storage.js';
import {
  carpetaRespaldos, crearRespaldo, ejecutar, conArchivoDeOpciones, importarVolcado, NOMBRE_BD_SQLITE, NOMBRE_BD_MARIADB, NOMBRE_STORAGE
} from './reset.js';
import { esNombreRespaldoBorrado, nombreRespaldoBorrado, vaciarStorageSalvoRespaldos, validarCarpetaStorage } from './borradoTotal.js';

async function bd() {
  return import('./db.js');
}

async function tamano(ruta) {
  try {
    return (await fs.stat(ruta)).size;
  } catch {
    return 0;
  }
}

/** Los `n` respaldos de borrado más recientes: [{ nombre, ruta, absoluta, filas, archivos, tieneBD, tieneArchivos }] */
export async function listarRespaldosDeBorrado(n = 5) {
  const { motorDB } = await bd();
  const archivoBD = motorDB === 'sqlite' ? NOMBRE_BD_SQLITE : NOMBRE_BD_MARIADB;
  let entradas = [];
  try {
    entradas = await fs.readdir(carpetaRespaldos(), { withFileTypes: true });
  } catch {
    return [];
  }
  const nombres = entradas.filter(e => e.isDirectory() && esNombreRespaldoBorrado(e.name)).map(e => e.name).sort().reverse();
  const lista = [];
  for (const nombre of nombres) {
    if (lista.length >= n) break;
    const absoluta = path.join(carpetaRespaldos(), nombre);
    if (await tamano(path.join(absoluta, archivoBD)) === 0) continue;
    let contenido = {};
    try {
      contenido = JSON.parse(await fs.readFile(path.join(absoluta, 'contenido.json'), 'utf8'));
    } catch {
      // un respaldo sin contenido.json igual se puede restaurar
    }
    lista.push({
      nombre,
      ruta: `respaldos/${nombre}`,
      absoluta,
      archivoBD,
      filas: Object.values(contenido.tablas ?? {}).reduce((s, v) => s + Number(v || 0), 0),
      archivos: Number(contenido.archivos ?? 0),
      tieneBD: true,
      tieneArchivos: await tamano(path.join(absoluta, NOMBRE_STORAGE)) > 0
    });
  }
  return lista;
}

async function restaurarBDSqlite(rutaBD) {
  const { getConnection } = await bd();
  const db = await getConnection();
  db.pragma('foreign_keys = OFF');
  db.prepare('ATTACH DATABASE ? AS respaldo').run(rutaBD);
  try {
    const nombres = (esquema) => db.prepare(`SELECT name FROM ${esquema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all().map(t => t.name);
    const columnas = (esquema, tabla) => db.pragma(`${esquema}.table_info(${tabla})`).map(c => c.name);
    const enRespaldo = new Set(nombres('respaldo'));
    const restauradas = [];
    db.transaction(() => {
      for (const tabla of nombres('main')) {
        // La credencial del administrador de la web antigua no se toca
        if (tabla === 'usuario') continue;
        db.prepare(`DELETE FROM main.${tabla}`).run();
        if (!enRespaldo.has(tabla)) continue;
        const delRespaldo = columnas('respaldo', tabla);
        const comunes = columnas('main', tabla).filter(c => delRespaldo.includes(c));
        if (comunes.length === 0) continue;
        const lista = comunes.join(', ');
        db.prepare(`INSERT INTO main.${tabla} (${lista}) SELECT ${lista} FROM respaldo.${tabla}`).run();
        restauradas.push(tabla);
      }
      if (db.prepare("SELECT 1 FROM respaldo.sqlite_master WHERE name = 'sqlite_sequence'").get()) {
        db.prepare('DELETE FROM main.sqlite_sequence').run();
        db.prepare('INSERT INTO main.sqlite_sequence (name, seq) SELECT name, seq FROM respaldo.sqlite_sequence').run();
      }
    })();
    return restauradas;
  } finally {
    db.prepare('DETACH DATABASE respaldo').run();
    db.pragma('foreign_keys = ON');
  }
}

/**
 * Restaura el respaldo `nombre` (borrado-AAAAMMDD-HHMMSS). Devuelve { respaldoPrevio: { ruta }, restaurado: { ruta, filas, archivos } } o lanza con `paso`.
 */
export async function restaurarRespaldo(nombre, { origen = 'desconocido' } = {}) {
  // El nombre sale de una lista cerrada: nunca una ruta que escriba el usuario
  if (!esNombreRespaldoBorrado(nombre)) throw Object.assign(new Error('nombre de respaldo no válido'), { paso: 'restaurar', estado: 400 });
  const respaldo = (await listarRespaldosDeBorrado(1000)).find(r => r.nombre === nombre);
  if (!respaldo) throw Object.assign(new Error('ese respaldo no existe o no tiene la copia de la base de datos'), { paso: 'restaurar', estado: 404 });
  validarCarpetaStorage(rutaRaiz());
  const registro = (texto) => console.error(`[restaurar] ${texto}`);
  registro(`inicio (origen: ${origen}, respaldo: ${nombre})`);

  // Antes de tocar nada: otro respaldo del estado de ahora
  let previo;
  try {
    previo = await crearRespaldo('antes-de-restaurar', { nombre: nombreRespaldoBorrado().replace(/^borrado-/, 'antes-de-restaurar-') });
  } catch (error) {
    throw Object.assign(error, { paso: 'respaldo', objeto: 'el respaldo previo a restaurar' });
  }

  const { motorDB } = await bd();
  try {
    if (motorDB === 'sqlite') {
      await restaurarBDSqlite(path.join(respaldo.absoluta, respaldo.archivoBD));
    } else {
      await conArchivoDeOpciones(opciones => importarVolcado(opciones, path.join(respaldo.absoluta, respaldo.archivoBD)));
    }
  } catch (error) {
    registro(`falló la restauración de la base (${error.codigo ?? error.code ?? error.name}); el respaldo previo está en ${previo.ruta}`);
    throw Object.assign(error, { paso: 'restaurar', objeto: 'la base de datos' });
  }

  if (respaldo.tieneArchivos) {
    try {
      await vaciarStorageSalvoRespaldos();
      await ejecutar('tar', ['-xzf', path.join(respaldo.absoluta, NOMBRE_STORAGE), '-C', rutaRaiz()]);
      await ensureStorageDirs();
    } catch (error) {
      throw Object.assign(error, { paso: 'restaurar', objeto: 'los archivos (la base ya se restauró)' });
    }
  }

  const { revocarTodas } = await import('./api/sesiones.js');
  await revocarTodas().catch(() => 0);
  registro('terminada');
  return { respaldoPrevio: { ruta: previo.ruta }, restaurado: { ruta: respaldo.ruta, filas: respaldo.filas, archivos: respaldo.archivos } };
}
