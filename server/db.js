import dotenv from 'dotenv';
dotenv.config();

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { nombreAutomatico, esNombreSoloDigitos } from './telegram/cuentas.js';
import { origenInicial } from './origenCuentas.js';
import { elegirMotor, variablesFaltantesMariaDB, sentenciasDeEsquema } from './motorDB.js';

// Motor de BD según DB_ENGINE ('sqlite' por defecto, 'mariadb' en el servidor)
const MOTOR_ELEGIDO = elegirMotor();

if (MOTOR_ELEGIDO === 'mariadb') {
  const faltantes = variablesFaltantesMariaDB();
  if (faltantes.length > 0) {
    throw new Error(`DB_ENGINE=mariadb necesita estas variables de entorno: ${faltantes.join(', ')}`);
  }
}
// Solo el motor, nunca host, usuario ni contraseña
console.log(`✓ Motor de base de datos: ${MOTOR_ELEGIDO}`);

let dbModule;
// Motor de BD en uso: 'sqlite' o 'mariadb' (lo usa el reset del bot para respaldar y borrar)
let motor = 'sqlite';
// La misma conexión que usa el pool. El respaldo la lee de aquí y no vuelve a abrir el .env.
let datosConexion = null;

if (MOTOR_ELEGIDO === 'mariadb') {
  // Usar MySQL en producción
  const mysql = (await import('mysql2/promise')).default;
  const bcrypt = (await import('bcrypt')).default;
  
  const config = {
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'finanzas_personales_juan',
    charset: 'utf8mb4',
    // Mismos tipos que entrega SQLite, que es con lo que se escribió el resto de la app: fechas como
    // texto ('2026-11-25', no un Date) y DECIMAL como número (no como texto '5500.00')
    dateStrings: true,
    decimalNumbers: true,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
  };
  datosConexion = {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database
  };

  let pool;

  /**
   * Migración idempotente (MariaDB): agrega 'efectivo' al ENUM de cuentas.tipo.
   */
  async function migrarTipoEfectivo(connection) {
    const [filas] = await connection.query(
      `SELECT COLUMN_TYPE AS tipo FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cuentas' AND COLUMN_NAME = 'tipo'`
    );
    if (filas.length === 0 || String(filas[0].tipo).includes("'efectivo'")) return;

    await connection.query(
      `ALTER TABLE cuentas MODIFY COLUMN tipo
         ENUM('cuenta_corriente', 'cuenta_vista', 'cuenta_ahorro', 'tarjeta_credito', 'tarjeta_debito', 'efectivo') NOT NULL`
    );
  }

  /**
   * Migración idempotente (MariaDB): compras_cuotas y, en movimientos, compra_cuota_id y
   * numero_cuota para ligar cada pago a su compra.
   */
  async function migrarComprasCuotas(connection) {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS compras_cuotas (
        id INT PRIMARY KEY AUTO_INCREMENT,
        alias VARCHAR(100) NOT NULL,
        alias_cartola VARCHAR(100) NULL,
        acreedor VARCHAR(100) NOT NULL,
        monto_total DECIMAL(15,2) NULL,
        monto_cuota DECIMAL(15,2) NOT NULL,
        total_cuotas SMALLINT NOT NULL,
        cuotas_pagadas SMALLINT NOT NULL DEFAULT 0,
        fecha_inicio DATE NULL,
        dia_pago TINYINT NULL,
        terminada BOOLEAN NOT NULL DEFAULT FALSE,
        activa BOOLEAN NOT NULL DEFAULT TRUE,
        creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_activa_terminada (activa, terminada)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    const [existentes] = await connection.query(
      `SELECT COLUMN_NAME AS nombre FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'movimientos'
         AND COLUMN_NAME IN ('compra_cuota_id', 'numero_cuota')`
    );
    const columnas = existentes.map(c => c.nombre);
    if (!columnas.includes('compra_cuota_id')) {
      await connection.query(
        `ALTER TABLE movimientos ADD COLUMN compra_cuota_id INT NULL,
           ADD INDEX idx_movimientos_compra_cuota (compra_cuota_id),
           ADD CONSTRAINT fk_movimientos_compra_cuota
             FOREIGN KEY (compra_cuota_id) REFERENCES compras_cuotas(id) ON DELETE SET NULL`
      );
    }
    if (!columnas.includes('numero_cuota')) {
      await connection.query('ALTER TABLE movimientos ADD COLUMN numero_cuota SMALLINT NULL');
    }
  }

  /** Migración idempotente (MariaDB): memoria de los cargos de cartolas de tarjetas de terceros */
  async function migrarCargosCartola(connection) {
    await connection.query(
      `CREATE TABLE IF NOT EXISTS cargos_cartola (
        id INT PRIMARY KEY AUTO_INCREMENT,
        cuenta_id INT NOT NULL,
        hash_archivo VARCHAR(64) NOT NULL,
        fecha DATE NOT NULL,
        descripcion VARCHAR(255) NOT NULL,
        monto DECIMAL(15,2) NOT NULL,
        cuota_actual INT NULL,
        cuota_total INT NULL,
        creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_cargos_cartola_cuenta (cuenta_id),
        INDEX idx_cargos_cartola_hash (hash_archivo)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
  }

  /**
   * Migración idempotente (MariaDB): nombre_mostrar y grupo_id en compras_cuotas, grupos_cuotas (agrupar compras solo para mostrar y sumar), y las
   * deudas con abonos libres (deudas y abonos).
   */
  async function migrarCuotasYDeudas(connection) {
    const [filas] = await connection.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'compras_cuotas'`
    );
    const columnas = filas.map(f => f.COLUMN_NAME);
    if (!columnas.includes('nombre_mostrar')) await connection.query('ALTER TABLE compras_cuotas ADD COLUMN nombre_mostrar VARCHAR(100) NULL');
    if (!columnas.includes('grupo_id')) await connection.query('ALTER TABLE compras_cuotas ADD COLUMN grupo_id INT NULL');
    await connection.query(
      `CREATE TABLE IF NOT EXISTS grupos_cuotas (
        id INT PRIMARY KEY AUTO_INCREMENT,
        nombre VARCHAR(100) NOT NULL,
        acreedor VARCHAR(100) NOT NULL,
        creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
    await connection.query(
      `CREATE TABLE IF NOT EXISTS deudas (
        id INT PRIMARY KEY AUTO_INCREMENT,
        acreedor VARCHAR(100) NOT NULL,
        descripcion VARCHAR(200) NULL,
        alias VARCHAR(200) NULL,
        monto_total DECIMAL(15,2) NOT NULL,
        fecha_inicio DATE NULL,
        activa BOOLEAN NOT NULL DEFAULT TRUE,
        creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_deudas_activa (activa)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
    await connection.query(
      `CREATE TABLE IF NOT EXISTS abonos (
        id INT PRIMARY KEY AUTO_INCREMENT,
        deuda_id INT NOT NULL,
        movimiento_id INT NULL,
        monto DECIMAL(15,2) NOT NULL,
        fecha DATE NOT NULL,
        archivo VARCHAR(500) NULL,
        creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_abonos_deuda (deuda_id),
        INDEX idx_abonos_movimiento (movimiento_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
  }

  /** Migración idempotente (MariaDB): sesiones de la app (refresh tokens hasheados) para la API /api/v1 */
  async function migrarSesionesApp(connection) {
    await connection.query(
      `CREATE TABLE IF NOT EXISTS sesiones_app (
        id INT PRIMARY KEY AUTO_INCREMENT,
        token_hash VARCHAR(64) NOT NULL,
        dispositivo VARCHAR(100) NOT NULL,
        ip VARCHAR(64) NULL,
        chat_id BIGINT NOT NULL,
        creado_en BIGINT NOT NULL,
        ultimo_uso BIGINT NOT NULL,
        expira_en BIGINT NOT NULL,
        revocada TINYINT NOT NULL DEFAULT 0,
        UNIQUE KEY uq_sesiones_app_token (token_hash),
        INDEX idx_sesiones_app_activas (revocada, expira_en)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
  }

  /** Migración idempotente (MariaDB): mensajes del chat (ids de Telegram de las últimas 48 h, para /limpiar) */
  async function migrarMensajesChat(connection) {
    await connection.query(
      `CREATE TABLE IF NOT EXISTS mensajes_chat (
        id INT PRIMARY KEY AUTO_INCREMENT,
        chat_id BIGINT NOT NULL,
        message_id BIGINT NOT NULL,
        fecha BIGINT NOT NULL,
        origen VARCHAR(10) NOT NULL,
        UNIQUE KEY uq_mensajes_chat (chat_id, message_id),
        INDEX idx_mensajes_chat_fecha (fecha)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
  }

  /** Migración idempotente (MariaDB): botones con vencimiento (el bot los quita solos al vencer, también tras reiniciar) */
  async function migrarBotonesTemporales(connection) {
    await connection.query(
      `CREATE TABLE IF NOT EXISTS botones_temporales (
        id INT PRIMARY KEY AUTO_INCREMENT,
        chat_id BIGINT NOT NULL,
        message_id BIGINT NOT NULL,
        vence_en BIGINT NOT NULL,
        texto TEXT NULL,
        aviso VARCHAR(200) NOT NULL,
        acciones TEXT NULL,
        permanentes TEXT NULL,
        UNIQUE KEY uq_botones_temporales_mensaje (chat_id, message_id),
        INDEX idx_botones_temporales_vence (vence_en)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
  }

  /**
   * Migración idempotente (MariaDB): «Pagos por partes». Las deudas con abonos libres (tabla deudas: lo que tú debes) son la modalidad 'abono_libre' y las
   * compras en cuotas la 'cuota_fija'; no se movió ni se copió ninguna fila (ver pagosPorPartes.js). Lo único que cambia es deudas.grupo_id, para que
   * una deuda también pueda ir en un grupo (grupos_cuotas) como las compras.
   */
  async function migrarPagosPorPartes(connection) {
    const [filas] = await connection.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'deudas' AND COLUMN_NAME = 'grupo_id'`
    );
    // La tarjeta de la que viene una compra en cuotas leída de una cartola
    const [cc] = await connection.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'compras_cuotas' AND COLUMN_NAME = 'cuenta_id'`
    );
    if (cc.length === 0) await connection.query('ALTER TABLE compras_cuotas ADD COLUMN cuenta_id INT NULL');
    if (filas.length === 0) {
      await connection.query('ALTER TABLE deudas ADD COLUMN grupo_id INT NULL');
      const [n] = await connection.query('SELECT COUNT(*) AS n FROM deudas');
      console.log(`✓ Pagos por partes: ${n[0].n} deuda(s) ya son abono_libre; filas movidas: 0`);
    }
  }

  /**
   * Migración idempotente (MariaDB): respaldos_ingreso (liquidaciones de sueldo, comprobantes de abono y capturas de la app del banco). El archivo vive
   * en Storage/respaldos_ingreso/AAAA/MM/; `hash` evita guardar dos veces el mismo; `rut` va siempre enmascarado y de las cuentas solo los últimos 4.
   */
  async function migrarRespaldosIngreso(connection) {
    await connection.query(
      `CREATE TABLE IF NOT EXISTS respaldos_ingreso (
        id INT PRIMARY KEY AUTO_INCREMENT,
        tipo VARCHAR(10) NOT NULL DEFAULT 'otro',
        fecha VARCHAR(10) NULL,
        monto DECIMAL(15,2) NULL,
        emisor VARCHAR(150) NULL,
        periodo VARCHAR(7) NULL,
        descripcion VARCHAR(300) NULL,
        cuenta_id INT NULL,
        archivo VARCHAR(300) NOT NULL,
        nombre_original VARCHAR(150) NULL,
        hash VARCHAR(64) NOT NULL,
        mime VARCHAR(60) NULL,
        movimiento_id INT NULL,
        rut VARCHAR(20) NULL,
        ultimos4_cuenta VARCHAR(4) NULL,
        origen VARCHAR(10) NOT NULL DEFAULT 'app',
        creado BIGINT NOT NULL,
        UNIQUE KEY uq_respaldos_ingreso_hash (hash),
        INDEX idx_respaldos_ingreso_tipo (tipo, fecha)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
  }

  /**
   * Migración idempotente (MariaDB): cargas (archivos y texto subidos desde la app o Telegram, analizados en segundo plano) y movimientos_en_espera
   * (lo que se detectó en ellas y todavía no se guardó como movimiento). carga_id es NULL en los movimientos en espera que nacen de una cartola
   * enviada directo por Telegram (cartola sin vencer: pago no confirmado).
   */
  async function migrarCargas(connection) {
    await connection.query(
      `CREATE TABLE IF NOT EXISTS cargas (
        id INT PRIMARY KEY AUTO_INCREMENT,
        origen VARCHAR(10) NOT NULL DEFAULT 'app',
        estado VARCHAR(12) NOT NULL DEFAULT 'analizando',
        creada BIGINT NOT NULL,
        actualizada BIGINT NOT NULL,
        texto TEXT NULL,
        archivos TEXT NULL,
        resumen TEXT NULL,
        error_paso VARCHAR(60) NULL,
        error_causa VARCHAR(300) NULL,
        aviso_chat_id BIGINT NULL,
        aviso_message_id BIGINT NULL,
        recordatorio TINYINT NOT NULL DEFAULT 1,
        ultimo_recordatorio VARCHAR(10) NULL,
        INDEX idx_cargas_estado (estado)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
    await connection.query(
      `CREATE TABLE IF NOT EXISTS movimientos_en_espera (
        id INT PRIMARY KEY AUTO_INCREMENT,
        carga_id INT NULL,
        orden INT NOT NULL DEFAULT 0,
        fecha VARCHAR(10) NOT NULL,
        monto DECIMAL(15,2) NOT NULL,
        tipo VARCHAR(10) NOT NULL DEFAULT 'cargo',
        descripcion TEXT NULL,
        categoria_id INT NULL,
        categoria_nombre VARCHAR(100) NULL,
        cuenta_id INT NULL,
        cuenta_nombre VARCHAR(150) NULL,
        cuota_actual INT NULL,
        cuota_total INT NULL,
        compra_cuota_id INT NULL,
        archivo VARCHAR(255) NULL,
        estado VARCHAR(12) NOT NULL DEFAULT 'pendiente',
        movimiento_id INT NULL,
        motivo_codigo VARCHAR(30) NULL,
        motivo VARCHAR(255) NULL,
        vence VARCHAR(10) NULL,
        preguntado TINYINT NOT NULL DEFAULT 0,
        INDEX idx_espera_carga (carga_id),
        INDEX idx_espera_estado (estado)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
  }

  /** Migración idempotente (MariaDB): período, cargos leídos, marcados como míos e ignorados de cada cartola importada */
  async function migrarPeriodoArchivos(connection) {
    const [filas] = await connection.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'archivos_importados'`
    );
    const columnas = filas.map(f => f.COLUMN_NAME);
    for (const [nombre, tipo] of [['periodo_desde', 'DATE'], ['periodo_hasta', 'DATE'], ['cargos_leidos', 'INT'], ['marcados_mios', 'INT'], ['ignorados', 'INT'],
      // El vencimiento y la facturación de una cartola de tarjeta de crédito y su pago (la transferencia del total o una confirmación a mano)
      ['vencimiento', 'DATE'], ['facturacion', 'DATE'], ['total_facturado', 'DECIMAL(15,2)'], ['pago_movimiento_id', 'INT'], ['pago_fecha', 'DATE'], ['pago_origen', 'VARCHAR(12)']]) {
      if (!columnas.includes(nombre)) await connection.query(`ALTER TABLE archivos_importados ADD COLUMN ${nombre} ${tipo} NULL`);
    }
  }

  /**
   * Migración idempotente (MariaDB): agrega ultimos4_cuenta a cuentas, los últimos 4 dígitos del
   * número de cuenta (ultimos4 es el de la tarjeta). Nunca se guardan números completos.
   */
  async function migrarUltimos4Cuenta(connection) {
    const [existe] = await connection.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cuentas' AND COLUMN_NAME = 'ultimos4_cuenta'`
    );
    if (existe.length === 0) {
      await connection.query('ALTER TABLE cuentas ADD COLUMN ultimos4_cuenta VARCHAR(4) NULL AFTER ultimos4');
    }
  }

  /**
   * Migración idempotente (MariaDB): mensajes_registro (mensaje de Telegram que creó cada registro)
   * e historial_cambios (eliminaciones y correcciones, para deshacer).
   */
  async function migrarRegistros(connection) {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS mensajes_registro (
        id INT PRIMARY KEY AUTO_INCREMENT,
        chat_id BIGINT NOT NULL,
        message_id BIGINT NOT NULL,
        tipo VARCHAR(30) NOT NULL,
        registro_id INT NOT NULL,
        creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_mensajes_registro_msg (chat_id, message_id),
        INDEX idx_mensajes_registro_reg (tipo, registro_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS historial_cambios (
        id INT PRIMARY KEY AUTO_INCREMENT,
        fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        creado_ms BIGINT NOT NULL,
        accion VARCHAR(20) NOT NULL,
        tipo VARCHAR(30) NOT NULL,
        registro_id INT NULL,
        chat_id BIGINT NULL,
        antes LONGTEXT NULL,
        despues LONGTEXT NULL,
        deshecho BOOLEAN NOT NULL DEFAULT FALSE,
        INDEX idx_historial_cambios_reg (tipo, registro_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }

  /**
   * Migración idempotente (MariaDB): cuentas.predeterminada (la cuenta que se usa por defecto al registrar un gasto) y renombra
   * las cuentas cuyo nombre son solo dígitos (se guardaron con el número de la tarjeta como nombre) con el formato
   * "Crédito Valeska ****8263".
   */
  async function migrarEdicionCuentas(connection) {
    const [existe] = await connection.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cuentas' AND COLUMN_NAME = 'predeterminada'`
    );
    if (existe.length === 0) await connection.query('ALTER TABLE cuentas ADD COLUMN predeterminada BOOLEAN NOT NULL DEFAULT FALSE');

    const [cuentas] = await connection.query('SELECT id, nombre, tipo, titular, ultimos4, ultimos4_cuenta FROM cuentas');
    for (const c of cuentas.filter(x => esNombreSoloDigitos(x.nombre))) {
      await connection.query('UPDATE cuentas SET nombre = ? WHERE id = ?', [
        nombreAutomatico({ tipo: c.tipo, titular: c.titular, ultimos4: c.ultimos4, ultimos4Cuenta: c.ultimos4_cuenta }), c.id
      ]);
    }
  }

  /**
   * Migración idempotente (MariaDB): «Cuentas y tarjetas». cuentas.origen ('manual' | 'automatico': quién la creó), cuentas.cuenta_vinculada_id (la
   * cuenta de una tarjeta; una cuenta puede tener varias tarjetas y una tarjeta puede existir sin cuenta) y cuentas.nombre_mostrar (cómo se muestra
   * en la app; el nombre real no cambia). Las que ya existían: 'automatico' solo si tienen cartolas y un nombre puesto por el sistema (ver origenInicial).
   * El relleno corre una sola vez, cuando se crea la columna origen.
   */
  async function migrarCuentasTarjetas(connection) {
    const [filas] = await connection.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cuentas'`
    );
    const columnas = filas.map(f => f.COLUMN_NAME ?? f.column_name);
    if (!columnas.includes('nombre_mostrar')) await connection.query('ALTER TABLE cuentas ADD COLUMN nombre_mostrar VARCHAR(150) NULL');
    if (!columnas.includes('cuenta_vinculada_id')) {
      await connection.query('ALTER TABLE cuentas ADD COLUMN cuenta_vinculada_id INT NULL');
      await connection.query('ALTER TABLE cuentas ADD CONSTRAINT fk_cuenta_vinculada FOREIGN KEY (cuenta_vinculada_id) REFERENCES cuentas(id) ON DELETE SET NULL');
    }
    if (!columnas.includes('origen')) {
      await connection.query("ALTER TABLE cuentas ADD COLUMN origen VARCHAR(12) NOT NULL DEFAULT 'manual'");
      const [cuentas] = await connection.query(
        `SELECT c.id, c.nombre, c.tipo, c.titular, c.ultimos4, c.ultimos4_cuenta,
                EXISTS (SELECT 1 FROM archivos_importados a WHERE a.cuenta_id = c.id) AS tiene_cartolas
         FROM cuentas c`
      );
      for (const c of cuentas) {
        if (origenInicial(c, { tieneCartolas: Number(c.tiene_cartolas) === 1 }) === 'automatico') {
          await connection.query("UPDATE cuentas SET origen = 'automatico' WHERE id = ?", [c.id]);
        }
      }
    }
  }

  /**
   * Migración idempotente (MariaDB): a quién se le paga cada gasto fijo (gastos_fijos.destinatario y destinatario_id, este
   * último el enlace con destinatarios_transferencia si existe) y movimientos.gasto_fijo_id, la transferencia marcada como el
   * pago de un gasto fijo (para no contarla otra vez en el plan).
   */
  async function migrarGastoFijoDestinatario(connection) {
    const [filas] = await connection.query(
      `SELECT TABLE_NAME AS tabla, COLUMN_NAME AS columna FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND ((TABLE_NAME = 'gastos_fijos' AND COLUMN_NAME IN ('destinatario', 'destinatario_id'))
           OR (TABLE_NAME = 'movimientos' AND COLUMN_NAME = 'gasto_fijo_id'))`
    );
    const tiene = (tabla, columna) => filas.some(f => f.tabla === tabla && f.columna === columna);
    if (!tiene('gastos_fijos', 'destinatario')) await connection.query('ALTER TABLE gastos_fijos ADD COLUMN destinatario VARCHAR(100) NULL');
    if (!tiene('gastos_fijos', 'destinatario_id')) await connection.query('ALTER TABLE gastos_fijos ADD COLUMN destinatario_id INT NULL');
    // Frecuencia (mensual por defecto), mes desde el que cuenta un gasto no mensual y si el monto es aproximado
    const [extra] = await connection.query(
      `SELECT COLUMN_NAME AS columna FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'gastos_fijos'
         AND COLUMN_NAME IN ('frecuencia', 'mes_inicio', 'monto_aproximado')`
    );
    const tieneExtra = (c) => extra.some(f => f.columna === c);
    if (!tieneExtra('frecuencia')) await connection.query(`ALTER TABLE gastos_fijos ADD COLUMN frecuencia VARCHAR(12) NOT NULL DEFAULT 'mensual'`);
    if (!tieneExtra('mes_inicio')) await connection.query('ALTER TABLE gastos_fijos ADD COLUMN mes_inicio TINYINT NULL');
    if (!tieneExtra('monto_aproximado')) await connection.query('ALTER TABLE gastos_fijos ADD COLUMN monto_aproximado BOOLEAN NOT NULL DEFAULT FALSE');
    // Las glosas que se propusieron como gasto fijo y se dijo que no
    await connection.query(`CREATE TABLE IF NOT EXISTS fijos_descartados (
      clave VARCHAR(100) PRIMARY KEY,
      creado BIGINT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    if (!tiene('movimientos', 'gasto_fijo_id')) {
      await connection.query('ALTER TABLE movimientos ADD COLUMN gasto_fijo_id INT NULL, ADD INDEX idx_movimientos_gasto_fijo (gasto_fijo_id)');
    }
  }

  /**
   * Migración idempotente (MariaDB): «dato clave a buscar», un texto opcional (por ejemplo «Vivian») con el que se buscan primero los pagos de una compra en
   * cuotas o de un gasto fijo. Columnas NULL por defecto.
   */
  async function migrarDatoClave(connection) {
    const [filas] = await connection.query(
      `SELECT TABLE_NAME AS tabla FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'dato_clave' AND TABLE_NAME IN ('compras_cuotas', 'gastos_fijos')`
    );
    for (const tabla of ['compras_cuotas', 'gastos_fijos']) {
      if (!filas.some(f => f.tabla === tabla)) await connection.query(`ALTER TABLE ${tabla} ADD COLUMN dato_clave VARCHAR(100) NULL`);
    }
  }

  /**
   * Migración idempotente (MariaDB): fijos_pagos, el pago de un gasto fijo en un mes que se confirmó con una transferencia (la fecha es la del movimiento,
   * nunca vacía).
   */
  async function migrarPagosDeFijos(connection) {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS fijos_pagos (
        gasto_fijo_id INT NOT NULL,
        mes CHAR(7) NOT NULL,
        movimiento_id INT NULL,
        fecha DATE NOT NULL,
        monto DECIMAL(15,2) NOT NULL,
        origen VARCHAR(12) NOT NULL,
        creado BIGINT NOT NULL,
        PRIMARY KEY (gasto_fijo_id, mes),
        INDEX idx_fijos_pagos_movimiento (movimiento_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }

  /**
   * Migración idempotente (MariaDB): el tipo 'cuenta_credito' (la cuenta de crédito que se detecta desde la cartola de una tarjeta) y las columnas de cupo de
   * `cuentas`, todas NULL por defecto (nunca '' en un DATE).
   */
  async function migrarCuentaCredito(connection) {
    const [tipo] = await connection.query(
      `SELECT COLUMN_TYPE AS tipo FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cuentas' AND COLUMN_NAME = 'tipo'`
    );
    if (tipo.length > 0 && !String(tipo[0].tipo).includes("'cuenta_credito'")) {
      await connection.query(`ALTER TABLE cuentas MODIFY COLUMN tipo ENUM('cuenta_corriente', 'cuenta_vista', 'cuenta_ahorro', 'tarjeta_credito', 'tarjeta_debito', 'efectivo', 'ahorro', 'cuenta_credito') NOT NULL`);
    }
    const [filas] = await connection.query(
      `SELECT COLUMN_NAME AS columna FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cuentas'
         AND COLUMN_NAME IN ('cupo_utilizado', 'cupo_disponible', 'monto_facturado', 'monto_minimo', 'fecha_facturacion', 'fecha_vencimiento')`
    );
    const columnas = [['cupo_utilizado', 'DECIMAL(15,2)'], ['cupo_disponible', 'DECIMAL(15,2)'], ['monto_facturado', 'DECIMAL(15,2)'], ['monto_minimo', 'DECIMAL(15,2)'], ['fecha_facturacion', 'DATE'], ['fecha_vencimiento', 'DATE']];
    for (const [nombre, def] of columnas) {
      if (!filas.some(f => f.columna === nombre)) await connection.query(`ALTER TABLE cuentas ADD COLUMN ${nombre} ${def} NULL`);
    }
  }

  /** Migración idempotente (MariaDB): lo que trae la cartola sobre la cuenta de la tarjeta (cupo y titular), en archivos_importados, NULL por defecto */
  async function migrarDatosDeCuentaEnCartolas(connection) {
    const [filas] = await connection.query(
      `SELECT COLUMN_NAME AS columna FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'archivos_importados'
         AND COLUMN_NAME IN ('cupo_total', 'cupo_utilizado', 'cupo_disponible', 'titular', 'minimo_pagar', 'datos_version')`
    );
    for (const [nombre, def] of [['cupo_total', 'DECIMAL(15,2)'], ['cupo_utilizado', 'DECIMAL(15,2)'], ['cupo_disponible', 'DECIMAL(15,2)'], ['titular', 'VARCHAR(150)'], ['minimo_pagar', 'DECIMAL(15,2)'], ['datos_version', 'SMALLINT']]) {
      if (!filas.some(f => f.columna === nombre)) await connection.query(`ALTER TABLE archivos_importados ADD COLUMN ${nombre} ${def} NULL`);
    }
  }

  /**
   * Migración idempotente (MariaDB): destinatarios_transferencia, la clasificación que Juan eligió para las
   * transferencias a cada destinatario (gasto, préstamo o pago), para no volver a preguntar.
   */
  async function migrarDestinatarios(connection) {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS destinatarios_transferencia (
        id INT PRIMARY KEY AUTO_INCREMENT,
        clave VARCHAR(100) NOT NULL UNIQUE,
        nombre VARCHAR(100) NOT NULL,
        clasificacion VARCHAR(20) NOT NULL,
        actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }

  /**
   * Migración idempotente (MariaDB): plan_ahorro (una sola fila, id = 1) y gastos_fijos.
   */
  async function migrarPlanAhorro(connection) {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS plan_ahorro (
        id TINYINT PRIMARY KEY DEFAULT 1,
        ingreso_base DECIMAL(15,2) NULL,
        pct_fijos DECIMAL(5,2) NOT NULL DEFAULT 50,
        pct_libres DECIMAL(5,2) NOT NULL DEFAULT 30,
        pct_ahorro DECIMAL(5,2) NOT NULL DEFAULT 20,
        actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        CHECK (id = 1)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await connection.query('INSERT IGNORE INTO plan_ahorro (id) VALUES (1)');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS gastos_fijos (
        id INT PRIMARY KEY AUTO_INCREMENT,
        nombre VARCHAR(100) NOT NULL,
        monto DECIMAL(15,2) NOT NULL,
        dia_pago TINYINT NULL,
        categoria_id INT NULL,
        cuenta_id INT NULL,
        palabras_clave VARCHAR(255) NULL,
        activo BOOLEAN NOT NULL DEFAULT TRUE,
        creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (categoria_id) REFERENCES categorias(id) ON DELETE SET NULL,
        FOREIGN KEY (cuenta_id) REFERENCES cuentas(id) ON DELETE SET NULL,
        INDEX idx_activo (activo)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // Bases que ya tenían gastos_fijos sin palabras_clave
    const [existe] = await connection.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'gastos_fijos' AND COLUMN_NAME = 'palabras_clave'`
    );
    if (existe.length === 0) {
      await connection.query('ALTER TABLE gastos_fijos ADD COLUMN palabras_clave VARCHAR(255) NULL AFTER cuenta_id');
    }
  }

  /**
   * Migración idempotente (MariaDB): tabla datos_transferencia, con mis propios datos para que
   * me depositen. Va aparte de cuentas porque cuenta_id es opcional y porque la API de cuentas
   * devuelve todas sus columnas.
   */
  async function migrarDatosTransferencia(connection) {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS datos_transferencia (
        id INT PRIMARY KEY AUTO_INCREMENT,
        cuenta_id INT NULL,
        alias VARCHAR(100) NOT NULL,
        nombre_titular VARCHAR(150) NOT NULL,
        rut VARCHAR(12) NOT NULL,
        banco VARCHAR(100) NOT NULL,
        tipo_cuenta ENUM('corriente', 'vista', 'rut', 'ahorro') NOT NULL,
        numero_cuenta VARCHAR(30) NOT NULL,
        email VARCHAR(150) NULL,
        activo BOOLEAN NOT NULL DEFAULT TRUE,
        creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (cuenta_id) REFERENCES cuentas(id) ON DELETE SET NULL,
        INDEX idx_banco_numero (banco, numero_cuenta)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }

  /**
   * Migración idempotente (MariaDB): agrega ultimos4 (solo los 4 últimos dígitos de una
   * tarjeta o cuenta; nunca el número completo) y titular a cuentas.
   */
  async function migrarDatosCuenta(connection) {
    const [existentes] = await connection.query(
      `SELECT COLUMN_NAME AS nombre FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'cuentas'
         AND COLUMN_NAME IN ('ultimos4', 'titular')`
    );
    const columnas = existentes.map(c => c.nombre);

    if (!columnas.includes('ultimos4')) {
      await connection.query('ALTER TABLE cuentas ADD COLUMN ultimos4 VARCHAR(4) NULL AFTER numero_cuenta');
    }
    if (!columnas.includes('titular')) {
      await connection.query('ALTER TABLE cuentas ADD COLUMN titular VARCHAR(150) NULL AFTER ultimos4');
    }
  }

  /**
   * Migración idempotente (MariaDB): agrega tipo_movimiento y cuenta_destino_id a movimientos.
   * Registros existentes: abono -> ingreso, cargo -> compra.
   */
  async function migrarTipoMovimiento(connection) {
    const [existentes] = await connection.query(
      `SELECT COLUMN_NAME AS nombre FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'movimientos'
         AND COLUMN_NAME IN ('tipo_movimiento', 'cuenta_destino_id')`
    );
    const columnas = existentes.map(c => c.nombre);

    if (!columnas.includes('tipo_movimiento')) {
      await connection.query(
        `ALTER TABLE movimientos ADD COLUMN tipo_movimiento
           ENUM('compra', 'pago_tarjeta', 'transferencia_propia', 'transferencia_terceros', 'ingreso', 'otro')
           NOT NULL DEFAULT 'compra' AFTER tipo,
           ADD INDEX idx_tipo_movimiento (tipo_movimiento)`
      );
    }

    if (!columnas.includes('cuenta_destino_id')) {
      await connection.query(
        `ALTER TABLE movimientos ADD COLUMN cuenta_destino_id INT NULL AFTER cuenta_id,
           ADD INDEX idx_cuenta_destino (cuenta_destino_id),
           ADD CONSTRAINT fk_movimientos_cuenta_destino
             FOREIGN KEY (cuenta_destino_id) REFERENCES cuentas(id) ON DELETE SET NULL`
      );
    }

    // Backfill y reparación (idempotente): un abono clasificado como compra pasa a ingreso
    await connection.query(
      "UPDATE movimientos SET tipo_movimiento = 'ingreso' WHERE tipo = 'abono' AND tipo_movimiento = 'compra'"
    );
  }

  /**
   * Crea las tablas base si faltan, a partir de database/schema.sql (así funciona con una base vacía).
   * Todas las sentencias son idempotentes; las categorías por defecto solo se insertan si la tabla
   * está vacía, para no resucitar las que se borraron.
   */
  async function crearEsquemaBase(connection) {
    const ruta = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../database/schema.sql');
    const sentencias = sentenciasDeEsquema(await fs.readFile(ruta, 'utf8'));
    for (const sentencia of sentencias) {
      if (/^INSERT\s+INTO\s+categorias\b/i.test(sentencia)) {
        const [filas] = await connection.query('SELECT COUNT(*) AS n FROM categorias');
        if (Number(filas[0].n) > 0) continue;
      }
      await connection.query(sentencia);
    }
  }

  /** Clave foránea de movimientos.compra_cuota_id a compras_cuotas (schema.sql la agrega con un ALTER no idempotente) */
  async function asegurarClaveCompraCuota(connection) {
    const [filas] = await connection.query(
      `SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'movimientos'
         AND CONSTRAINT_NAME = 'fk_movimientos_compra_cuota'`
    );
    if (filas.length > 0) return;
    await connection.query(
      `ALTER TABLE movimientos ADD CONSTRAINT fk_movimientos_compra_cuota
         FOREIGN KEY (compra_cuota_id) REFERENCES compras_cuotas(id) ON DELETE SET NULL`
    );
  }

  // Funciones sueltas (sin `this`): index.js y el resto de la app las importan desestructuradas
  async function getConnection() {
    if (!pool) {
      pool = mysql.createPool(config);
    }
    return pool;
  }

  async function inicializarDB() {
      try {
        const connection = await getConnection();
        await connection.query('SELECT 1');
        console.log('✓ Conexión a MariaDB/MySQL establecida');

        await crearEsquemaBase(connection);
        await migrarTipoMovimiento(connection);
        await migrarDatosCuenta(connection);
        await migrarTipoEfectivo(connection);
        await migrarUltimos4Cuenta(connection);
        await migrarPeriodoArchivos(connection);
        await migrarCargosCartola(connection);
        await migrarBotonesTemporales(connection);
        await migrarCargas(connection);
        await migrarRespaldosIngreso(connection);
        await migrarMensajesChat(connection);
        await migrarSesionesApp(connection);
        await migrarRegistros(connection);
        await migrarDestinatarios(connection);
        await migrarDatosTransferencia(connection);
        await migrarPlanAhorro(connection);
        await migrarComprasCuotas(connection);
        await migrarCuotasYDeudas(connection);
        await migrarGastoFijoDestinatario(connection);
        await migrarEdicionCuentas(connection);
        await migrarCuentasTarjetas(connection);
        await migrarPagosPorPartes(connection);
        console.log('Migración: dato clave a buscar (compras_cuotas.dato_clave y gastos_fijos.dato_clave)');
        try {
          await migrarDatoClave(connection);
        } catch (error) {
          const envuelto = new Error(`Migración «dato clave a buscar» falló en compras_cuotas.dato_clave o gastos_fijos.dato_clave: ${error.message}`);
          envuelto.code = error.code;
          throw envuelto;
        }
        console.log('Migración: glosa original de la compra en cuotas (compras_cuotas.glosa_original)');
        try {
          const [col] = await connection.query(
            `SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'compras_cuotas' AND COLUMN_NAME = 'glosa_original'`
          );
          if (col.length === 0) await connection.query('ALTER TABLE compras_cuotas ADD COLUMN glosa_original VARCHAR(255) NULL');
        } catch (error) {
          const envuelto = new Error(`Migración «glosa original de la compra en cuotas» falló en compras_cuotas.glosa_original: ${error.message}`);
          envuelto.code = error.code;
          throw envuelto;
        }
        console.log('Migración: pagos de gastos fijos por mes (fijos_pagos)');
        try {
          await migrarPagosDeFijos(connection);
        } catch (error) {
          const envuelto = new Error(`Migración «pagos de gastos fijos por mes» falló en fijos_pagos: ${error.message}`);
          envuelto.code = error.code;
          throw envuelto;
        }
        console.log('Migración: clave de compra en cuota (movimientos.compra_cuota_id)');
        try {
          await asegurarClaveCompraCuota(connection);
        } catch (error) {
          const envuelto = new Error(`Migración «clave de compra en cuota» falló en movimientos.compra_cuota_id: ${error.message}`);
          envuelto.code = error.code;
          throw envuelto;
        }
        const { migrarAhorros } = await import('./migracionAhorros.js');
        await migrarAhorros(async (sql, params = []) => {
          const [resultado] = await connection.query(sql, params);
          return Array.isArray(resultado)
            ? { filas: resultado, cambios: 0, insertId: null }
            : { filas: [], cambios: resultado?.affectedRows ?? 0, insertId: resultado?.insertId ?? null };
        }, 'mariadb');

        console.log('Migración: cuenta de crédito de una tarjeta (cuentas.tipo cuenta_credito y sus columnas de cupo)');
        try {
          await migrarCuentaCredito(connection);
        } catch (error) {
          const envuelto = new Error(`Migración «cuenta de crédito de una tarjeta» falló en cuentas.tipo o sus columnas de cupo: ${error.message}`);
          envuelto.code = error.code;
          throw envuelto;
        }
        console.log('Migración: datos de la cuenta en las cartolas (archivos_importados.cupo_total, cupo_utilizado, cupo_disponible y titular)');
        try {
          await migrarDatosDeCuentaEnCartolas(connection);
        } catch (error) {
          const envuelto = new Error(`Migración «datos de la cuenta en las cartolas» falló en archivos_importados: ${error.message}`);
          envuelto.code = error.code;
          throw envuelto;
        }

        const [usuarios] = await connection.query('SELECT * FROM usuario LIMIT 1');
        
        if (usuarios.length === 0) {
          const passwordHash = await bcrypt.hash(process.env.ADMIN_PASSWORD || 'cambiar123', 10);
          await connection.query(
            'INSERT INTO usuario (nombre, email, password_hash) VALUES (?, ?, ?)',
            ['Juan', 'juan@finanzas.cl', passwordHash]
          );
          console.log('✓ Usuario administrador creado (email: juan@finanzas.cl)');
        }
        
        return connection;
      } catch (error) {
        // index.js muestra el motivo (describirErrorBD) y reintenta: aquí solo se propaga
        throw error;
      }
  }

  async function query(sql, params) {
    const connection = await getConnection();
    return connection.query(sql, params);
  }

  motor = 'mariadb';
  dbModule = { getConnection, inicializarDB, query };
} else {
  // Usar SQLite (para desarrollo/demo)
  console.log('⚠ Usando SQLite (desarrollo). Para MariaDB define DB_ENGINE=mariadb y las variables DB_*.');
  dbModule = await import('./db-sqlite.js');
}

export const { getConnection, inicializarDB, query } = dbModule;
export const motorDB = motor;

/** Host, puerto, usuario, contraseña y base que ya usa el pool. Null si el motor es SQLite. */
export function configDeConexion() {
  return datosConexion;
}
