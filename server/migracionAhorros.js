/**
 * Migración idempotente (SQLite y MariaDB): ahorros por captura, cuenta principal y calce de traspasos.
 *
 * - cuentas.tipo admite 'ahorro' (distinto de cuenta_ahorro, que sigue siendo la cuenta de ahorro del banco).
 * - cuentas.historial_desde y cuentas.es_principal.
 * - movimientos.traspaso_id, estado_calce, hora y huella (la huella descarta filas repetidas de capturas que se solapan).
 * - saldos_ahorro, movimientos_ahorro, capturas_ahorro (el archivo), saldos_dia (disponible y saldo del día, para conciliar),
 *   alias_ahorro (reserva y titular, configurables), calces_rechazados (un par que el usuario dijo que no es el mismo) y preferencias.
 * - Si no existen, crea «Mercado Pago (disponible)» y «Ahorro Mercado Pago (xdelol)», con historial desde 2026-08-13.
 *
 * `q(sql, params)` devuelve { filas, cambios, insertId }. En SQLite el CHECK de tipo se amplía antes, en db-sqlite.js.
 */

import { ALIAS_INICIALES } from './aliasAhorro.js';

const NOMBRE_DISPONIBLE = 'Mercado Pago (disponible)';
const NOMBRE_AHORRO = 'Ahorro Mercado Pago (xdelol)';
const HISTORIAL_MP = '2026-08-13';

async function columnas(q, tabla, motor) {
  if (motor === 'sqlite') {
    const { filas } = await q(`PRAGMA table_info(${tabla})`);
    return filas.map((c) => c.name);
  }
  const { filas } = await q(
    `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [tabla]
  );
  return filas.map((c) => c.name ?? c.NAME);
}

async function agregar(q, tabla, motor, definiciones) {
  const actuales = await columnas(q, tabla, motor);
  for (const [nombre, tipo] of definiciones) {
    if (!actuales.includes(nombre)) await q(`ALTER TABLE ${tabla} ADD COLUMN ${nombre} ${tipo}`);
  }
}

async function asegurarTipoMariaDB(q) {
  const { filas } = await q(
    `SELECT COLUMN_TYPE AS tipo FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cuentas' AND COLUMN_NAME = 'tipo'`
  );
  if (filas.length === 0 || String(filas[0].tipo).includes("'ahorro'")) return;
  await q(
    `ALTER TABLE cuentas MODIFY COLUMN tipo
       ENUM('cuenta_corriente', 'cuenta_vista', 'cuenta_ahorro', 'tarjeta_credito', 'tarjeta_debito', 'efectivo', 'ahorro', 'cuenta_credito') NOT NULL`
  );
}

function tablas(motor) {
  const pk = motor === 'sqlite' ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'INT PRIMARY KEY AUTO_INCREMENT';
  const dinero = motor === 'sqlite' ? 'REAL NOT NULL' : 'DECIMAL(15,2) NOT NULL';
  const creado = motor === 'sqlite' ? 'INTEGER NOT NULL' : 'BIGINT NOT NULL';
  const engine = motor === 'sqlite' ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';
  const t = (n) => (motor === 'sqlite' ? 'TEXT' : `VARCHAR(${n})`);
  return [
    `CREATE TABLE IF NOT EXISTS saldos_ahorro (
      id ${pk}, cuenta_id INTEGER NOT NULL, fecha ${t(10)} NOT NULL, saldo ${dinero},
      origen ${t(12)} NOT NULL, archivo ${t(300)}, hash ${t(64)} UNIQUE, nota ${t(300)}, creado ${creado}
    )${engine}`,
    `CREATE TABLE IF NOT EXISTS movimientos_ahorro (
      id ${pk}, cuenta_id INTEGER NOT NULL, fecha ${t(10)} NOT NULL, monto ${dinero},
      tipo ${t(20)} NOT NULL, movimiento_id INTEGER, nota ${t(300)}, creado ${creado}
    )${engine}`,
    `CREATE TABLE IF NOT EXISTS capturas_ahorro (
      id ${pk}, cuenta_id INTEGER NOT NULL, tipo ${t(20)} NOT NULL, fecha ${t(10)} NOT NULL,
      archivo ${t(300)} NOT NULL, hash ${t(64)} NOT NULL UNIQUE, nota ${t(300)}, creado ${creado}
    )${engine}`,
    `CREATE TABLE IF NOT EXISTS saldos_dia (
      id ${pk}, cuenta_id INTEGER NOT NULL, fecha ${t(10)} NOT NULL, saldo ${dinero},
      etiqueta ${t(20)} NOT NULL, captura_id INTEGER, creado ${creado},
      UNIQUE(cuenta_id, fecha, etiqueta)
    )${engine}`,
    `CREATE TABLE IF NOT EXISTS alias_ahorro (
      id ${pk}, tipo ${t(20)} NOT NULL, texto ${t(150)} NOT NULL, activo INTEGER NOT NULL DEFAULT 1,
      UNIQUE(tipo, texto)
    )${engine}`,
    `CREATE TABLE IF NOT EXISTS calces_rechazados (
      id ${pk}, salida_id INTEGER NOT NULL, entrada_id INTEGER NOT NULL, motivo ${t(40)}, creado ${creado},
      UNIQUE(salida_id, entrada_id)
    )${engine}`,
    `CREATE TABLE IF NOT EXISTS preferencias (
      clave ${t(60)} PRIMARY KEY, valor ${t(200)}
    )${engine}`
  ];
}

async function indiceHuella(q, motor) {
  if (motor === 'sqlite') {
    await q('CREATE UNIQUE INDEX IF NOT EXISTS idx_movimientos_huella ON movimientos(huella)');
    await q('CREATE INDEX IF NOT EXISTS idx_movimientos_traspaso ON movimientos(traspaso_id)');
    return;
  }
  const { filas } = await q(
    `SELECT INDEX_NAME AS nombre FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'movimientos' AND INDEX_NAME = 'idx_movimientos_huella'`
  );
  if (filas.length === 0) await q('CREATE UNIQUE INDEX idx_movimientos_huella ON movimientos (huella)');
  const { filas: traspaso } = await q(
    `SELECT INDEX_NAME AS nombre FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'movimientos' AND INDEX_NAME = 'idx_movimientos_traspaso'`
  );
  if (traspaso.length === 0) await q('CREATE INDEX idx_movimientos_traspaso ON movimientos (traspaso_id)');
}

/**
 * Cómo se ve «sin fecha» sin comparar un DATE/DATETIME con ''.
 * En MariaDB estricto `columna = ''` aborta el arranque (ER_TRUNCATED_WRONG_VALUE).
 * Si la columna todavía es texto, el vacío pasa a NULL y después solo se mira IS NULL.
 */
async function condicionFechaVacia(q, motor, tabla, columna) {
  if (motor !== 'mariadb') return `(${columna} IS NULL OR ${columna} = '')`;
  const { filas } = await q(
    `SELECT DATA_TYPE AS tipo FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [tabla, columna]
  );
  const fila = filas[0] ?? {};
  const tipo = String(fila.tipo ?? fila.TIPO ?? fila.DATA_TYPE ?? '').toLowerCase();
  const esFecha = !tipo || tipo === 'date' || tipo === 'datetime' || tipo === 'timestamp';
  if (!esFecha) await q(`UPDATE ${tabla} SET ${columna} = NULL WHERE ${columna} = ''`);
  return `${columna} IS NULL`;
}

async function sembrar(q, motor) {
  const ignore = motor === 'sqlite' ? 'INSERT OR IGNORE' : 'INSERT IGNORE';
  const insertarCuenta = async (nombre, tipo) => {
    const { filas } = await q('SELECT id FROM cuentas WHERE nombre = ?', [nombre]);
    if (filas.length > 0) return;
    await q(
      `INSERT INTO cuentas (nombre, tipo, banco, origen, historial_desde, activa) VALUES (?, ?, 'Mercado Pago', 'manual', ?, 1)`,
      [nombre, tipo, HISTORIAL_MP]
    );
  };
  await insertarCuenta(NOMBRE_DISPONIBLE, 'cuenta_vista');
  await insertarCuenta(NOMBRE_AHORRO, 'ahorro');
  const sinFecha = await condicionFechaVacia(q, motor, 'cuentas', 'historial_desde');
  await q(
    `UPDATE cuentas SET historial_desde = ? WHERE nombre IN (?, ?) AND ${sinFecha}`,
    [HISTORIAL_MP, NOMBRE_DISPONIBLE, NOMBRE_AHORRO]
  );
  for (const alias of ALIAS_INICIALES) {
    await q(`${ignore} INTO alias_ahorro (tipo, texto, activo) VALUES (?, ?, 1)`, [alias.tipo, alias.texto]);
  }
  const { filas: pago } = await q(`SELECT clave FROM preferencias WHERE clave = 'pago_tarjeta_total'`);
  if (pago.length === 0) {
    await q(
      `INSERT INTO preferencias (clave, valor) VALUES ('pago_tarjeta_total', ?)`,
      [JSON.stringify([{ ultimos4: '8263', cuenta: 'Falabella' }])]
    );
  }
}

async function paso(nombre, tabla, columna, fn) {
  console.log(`Migración: ${nombre} (${tabla}.${columna})`);
  try {
    await fn();
  } catch (error) {
    const envuelto = new Error(`Migración «${nombre}» falló en ${tabla}.${columna}: ${error.message}`);
    envuelto.code = error.code;
    throw envuelto;
  }
}

/** La llama el arranque de cada motor. Idempotente: un paso ya aplicado no se repite. */
export async function migrarAhorros(q, motor) {
  const texto = motor === 'sqlite' ? 'TEXT' : 'VARCHAR(160)';
  const fecha = motor === 'sqlite' ? 'TEXT' : 'DATE';
  const flag = motor === 'sqlite' ? 'INTEGER NOT NULL DEFAULT 0' : 'TINYINT NOT NULL DEFAULT 0';
  if (motor === 'mariadb') await paso('tipo de cuenta ahorro', 'cuentas', 'tipo', () => asegurarTipoMariaDB(q));
  await paso('columnas de cuentas', 'cuentas', 'historial_desde', () => agregar(q, 'cuentas', motor, [['historial_desde', fecha], ['es_principal', flag]]));
  await paso('columnas de traspaso', 'movimientos', 'traspaso_id', () => agregar(q, 'movimientos', motor, [
    ['traspaso_id', motor === 'sqlite' ? 'TEXT' : 'VARCHAR(36)'],
    ['estado_calce', motor === 'sqlite' ? 'TEXT' : 'VARCHAR(20)'],
    ['hora', motor === 'sqlite' ? 'TEXT' : 'VARCHAR(5)'],
    ['huella', texto]
  ]));
  await paso('datos de espera', 'movimientos_en_espera', 'datos', async () => {
    const espera = await columnas(q, 'movimientos_en_espera', motor);
    if (!espera.includes('datos')) await q('ALTER TABLE movimientos_en_espera ADD COLUMN datos TEXT');
  });
  await paso('tablas de ahorro', 'saldos_ahorro', 'fecha', async () => {
    for (const sql of tablas(motor)) await q(sql);
  });
  await paso('índices de movimientos', 'movimientos', 'huella', () => indiceHuella(q, motor));
  await paso('sembrar cuentas y preferencias', 'cuentas', 'historial_desde', () => sembrar(q, motor));
  await paso('duplicado de movimiento', 'movimientos', 'duplicado_de', () => agregar(q, 'movimientos', motor, [['duplicado_de', 'INTEGER']]));
  const pk = motor === 'sqlite' ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'INT PRIMARY KEY AUTO_INCREMENT';
  const engine = motor === 'sqlite' ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';
  const largo = motor === 'sqlite' ? 'TEXT' : 'LONGTEXT';
  await paso('tabla de sincronizaciones', 'sincronizaciones', 'fecha', () => q(
    `CREATE TABLE IF NOT EXISTS sincronizaciones (
      id ${pk},
      fecha ${motor === 'sqlite' ? 'TEXT' : 'VARCHAR(20)'} NOT NULL,
      modo ${motor === 'sqlite' ? 'TEXT' : 'VARCHAR(12)'} NOT NULL,
      desde_fecha ${motor === 'sqlite' ? 'TEXT' : 'VARCHAR(10)'},
      hasta_fecha ${motor === 'sqlite' ? 'TEXT' : 'VARCHAR(10)'},
      estado ${motor === 'sqlite' ? 'TEXT' : 'VARCHAR(12)'} NOT NULL,
      resumen ${largo},
      detalle ${largo},
      respaldo ${motor === 'sqlite' ? 'TEXT' : 'VARCHAR(200)'},
      creado ${motor === 'sqlite' ? 'INTEGER NOT NULL' : 'BIGINT NOT NULL'}
    )${engine}`
  ));
  await paso('tabla de cartolas postergadas', 'cartolas_postergadas', 'hasta', () => q(
    `CREATE TABLE IF NOT EXISTS cartolas_postergadas (
      archivo_id INTEGER PRIMARY KEY,
      hasta ${motor === 'sqlite' ? 'TEXT' : 'VARCHAR(10)'} NOT NULL,
      modo ${motor === 'sqlite' ? 'TEXT' : 'VARCHAR(12)'} NOT NULL,
      sincronizacion_id INTEGER,
      creado ${motor === 'sqlite' ? 'INTEGER NOT NULL' : 'BIGINT NOT NULL'}
    )${engine}`
  ));
}

/** Tras un borrado total: las cuentas de Mercado Pago y los alias vuelven a crearse si faltan. */
export async function sembrarSiFaltan() {
  const { query, motorDB } = await import('./db.js');
  const q = async (sql, params = []) => {
    const [resultado] = await query(sql, params);
    if (Array.isArray(resultado)) return { filas: resultado, cambios: 0, insertId: null };
    return { filas: [], cambios: resultado?.affectedRows ?? resultado?.cambios ?? 0, insertId: resultado?.insertId ?? null };
  };
  await sembrar(q, motorDB);
}
