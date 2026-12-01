import Database from 'better-sqlite3';
import bcrypt from 'bcrypt';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import path from 'path';
import { nombreAutomatico, esNombreSoloDigitos } from './telegram/cuentas.js';
import { origenInicial } from './origenCuentas.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();

let db;

export async function getConnection() {
  if (!db) {
    db = new Database(path.join(__dirname, '../finanzas.db'));
    db.pragma('journal_mode = WAL');
  }
  return db;
}

export async function inicializarDB() {
  try {
    const database = await getConnection();
    
    // Crear tablas
    database.exec(`
      CREATE TABLE IF NOT EXISTS usuario (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nombre TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        creado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
        actualizado_en DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS cuentas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nombre TEXT NOT NULL,
        tipo TEXT NOT NULL CHECK(tipo IN ('cuenta_corriente', 'cuenta_vista', 'cuenta_ahorro', 'tarjeta_credito', 'tarjeta_debito', 'efectivo', 'ahorro', 'cuenta_credito')),
        banco TEXT,
        numero_cuenta TEXT,
        cupo_total REAL,
        dia_facturacion INTEGER,
        dia_vencimiento INTEGER,
        activa INTEGER DEFAULT 1,
        notas TEXT,
        creado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
        actualizado_en DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS categorias (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nombre TEXT NOT NULL UNIQUE,
        color TEXT DEFAULT '#6B7280',
        icono TEXT DEFAULT 'fa-folder',
        creado_en DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS reglas_categoria (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        texto_buscar TEXT NOT NULL,
        categoria_id INTEGER NOT NULL,
        activa INTEGER DEFAULT 1,
        creado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (categoria_id) REFERENCES categorias(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS movimientos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        cuenta_id INTEGER NOT NULL,
        fecha DATE NOT NULL,
        descripcion TEXT NOT NULL,
        monto REAL NOT NULL,
        tipo TEXT NOT NULL CHECK(tipo IN ('cargo', 'abono')),
        categoria_id INTEGER,
        persona_prestamo TEXT,
        es_prestamo INTEGER DEFAULT 0,
        notas TEXT,
        archivo_respaldo TEXT,
        importado_de TEXT,
        creado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
        actualizado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (cuenta_id) REFERENCES cuentas(id) ON DELETE CASCADE,
        FOREIGN KEY (categoria_id) REFERENCES categorias(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS pagos_prestamos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        persona TEXT NOT NULL,
        monto REAL NOT NULL,
        fecha DATE NOT NULL,
        notas TEXT,
        creado_en DATETIME DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS archivos_importados (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nombre_archivo TEXT NOT NULL,
        hash_archivo TEXT NOT NULL,
        cuenta_id INTEGER,
        cantidad_movimientos INTEGER DEFAULT 0,
        fecha_importacion DATETIME DEFAULT CURRENT_TIMESTAMP,
        ruta_archivo TEXT,
        FOREIGN KEY (cuenta_id) REFERENCES cuentas(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_movimientos_fecha ON movimientos(fecha);
      CREATE INDEX IF NOT EXISTS idx_movimientos_cuenta ON movimientos(cuenta_id);
      CREATE INDEX IF NOT EXISTS idx_movimientos_categoria ON movimientos(categoria_id);
      CREATE INDEX IF NOT EXISTS idx_movimientos_prestamo ON movimientos(es_prestamo, persona_prestamo);
      CREATE INDEX IF NOT EXISTS idx_prestamos_persona ON pagos_prestamos(persona);
      CREATE INDEX IF NOT EXISTS idx_archivos_hash ON archivos_importados(hash_archivo);
    `);

    // Migración: tipo_movimiento y cuenta_destino_id
    migrarTipoMovimiento(database);

    // Migración: ultimos4 y titular en cuentas
    migrarDatosCuenta(database);

    // Migración: tipo 'efectivo' en cuentas (reconstruye la tabla si el CHECK no lo incluye)
    migrarTipoEfectivo(database);

    // Migración: ultimos4_cuenta (últimos 4 del número de cuenta, distinto de ultimos4 de la tarjeta)
    migrarUltimos4Cuenta(database);
    migrarPeriodoArchivos(database);
    migrarCargosCartola(database);
    migrarBotonesTemporales(database);
    migrarCargas(database);
    migrarRespaldosIngreso(database);
    migrarMensajesChat(database);
    migrarSesionesApp(database);
    migrarRegistros(database);
    migrarDestinatarios(database);

    // Migración: tabla datos_transferencia
    migrarDatosTransferencia(database);

    // Migración: plan de ahorro y gastos fijos
    migrarPlanAhorro(database);

    // Migración: compras en cuotas y su vínculo con movimientos
    migrarComprasCuotas(database);
    migrarCuotasYDeudas(database);

    // Migración: destinatario de los gastos fijos y la marca de pago de un gasto fijo en movimientos
    migrarGastoFijoDestinatario(database);

    // Migración: cuenta predeterminada y nombres que eran solo dígitos
    migrarEdicionCuentas(database);

    // Migración: cuentas y tarjetas (origen, cuenta vinculada y nombre para mostrar)
    migrarCuentasTarjetas(database);
    migrarPagosPorPartes(database);
    console.log('Migración: dato clave a buscar (compras_cuotas.dato_clave y gastos_fijos.dato_clave)');
    try {
      migrarDatoClave(database);
    } catch (error) {
      const envuelto = new Error(`Migración «dato clave a buscar» falló en compras_cuotas.dato_clave o gastos_fijos.dato_clave: ${error.message}`);
      envuelto.code = error.code;
      throw envuelto;
    }
    console.log('Migración: glosa original de la compra en cuotas (compras_cuotas.glosa_original)');
    try {
      const columnas = database.prepare('PRAGMA table_info(compras_cuotas)').all().map(c => c.name);
      if (!columnas.includes('glosa_original')) database.exec('ALTER TABLE compras_cuotas ADD COLUMN glosa_original TEXT');
    } catch (error) {
      const envuelto = new Error(`Migración «glosa original de la compra en cuotas» falló en compras_cuotas.glosa_original: ${error.message}`);
      envuelto.code = error.code;
      throw envuelto;
    }
    console.log('Migración: pagos de gastos fijos por mes (fijos_pagos)');
    try {
      migrarPagosDeFijos(database);
    } catch (error) {
      const envuelto = new Error(`Migración «pagos de gastos fijos por mes» falló en fijos_pagos: ${error.message}`);
      envuelto.code = error.code;
      throw envuelto;
    }
    console.log('Migración: tipo de cuenta ahorro (cuentas.tipo)');
    try {
      migrarTipoAhorro(database);
    } catch (error) {
      const envuelto = new Error(`Migración «tipo de cuenta ahorro» falló en cuentas.tipo: ${error.message}`);
      envuelto.code = error.code;
      throw envuelto;
    }
    const { migrarAhorros } = await import('./migracionAhorros.js');
    await migrarAhorros(async (sql, params = []) => {
      const sentencia = database.prepare(sql);
      if (sentencia.reader) return { filas: params.length ? sentencia.all(...params) : sentencia.all() };
      const r = params.length ? sentencia.run(...params) : sentencia.run();
      return { filas: [], cambios: r.changes, insertId: Number(r.lastInsertRowid) };
    }, 'sqlite');

    console.log('Migración: cuenta de crédito de una tarjeta (cuentas.tipo cuenta_credito y sus columnas de cupo)');
    try {
      migrarCuentaCredito(database);
    } catch (error) {
      const envuelto = new Error(`Migración «cuenta de crédito de una tarjeta» falló en cuentas.tipo o sus columnas de cupo: ${error.message}`);
      envuelto.code = error.code;
      throw envuelto;
    }
    console.log('Migración: datos de la cuenta en las cartolas (archivos_importados.cupo_total, cupo_utilizado, cupo_disponible y titular)');
    try {
      migrarDatosDeCuentaEnCartolas(database);
    } catch (error) {
      const envuelto = new Error(`Migración «datos de la cuenta en las cartolas» falló en archivos_importados: ${error.message}`);
      envuelto.code = error.code;
      throw envuelto;
    }

    // Insertar categorías por defecto
    const categorias = [
      ['Supermercado', '#10B981', 'fa-shopping-cart'],
      ['Transporte', '#3B82F6', 'fa-bus'],
      ['Comida', '#F59E0B', 'fa-utensils'],
      ['Cuentas y Servicios', '#EF4444', 'fa-file-invoice-dollar'],
      ['Suscripciones', '#8B5CF6', 'fa-sync'],
      ['Salud', '#EC4899', 'fa-heartbeat'],
      ['Entretenimiento', '#14B8A6', 'fa-film'],
      ['Educación', '#6366F1', 'fa-graduation-cap'],
      ['Vivienda', '#F97316', 'fa-home'],
      ['Ingresos', '#22C55E', 'fa-arrow-down'],
      ['Otros', '#6B7280', 'fa-ellipsis-h']
    ];

    const insertCat = database.prepare('INSERT OR IGNORE INTO categorias (nombre, color, icono) VALUES (?, ?, ?)');
    for (const cat of categorias) {
      insertCat.run(cat);
    }

    // Verificar usuario
    const usuario = database.prepare('SELECT * FROM usuario LIMIT 1').get();
    
    if (!usuario) {
      const passwordHash = await bcrypt.hash(process.env.ADMIN_PASSWORD || 'demo123', 10);
      database.prepare('INSERT INTO usuario (nombre, email, password_hash) VALUES (?, ?, ?)').run(
        'Juan', 'juan@finanzas.cl', passwordHash
      );
      console.log('✓ Usuario administrador creado (email: juan@finanzas.cl)');
    }

    console.log('✓ Base de datos SQLite inicializada');
    return database;
  } catch (error) {
    console.error('Error al inicializar base de datos:', error.message);
    throw error;
  }
}

const TIPOS_CUENTA_SQL = "'cuenta_corriente', 'cuenta_vista', 'cuenta_ahorro', 'tarjeta_credito', 'tarjeta_debito', 'efectivo', 'ahorro', 'cuenta_credito'";

// Columnas conocidas de cuentas (en el orden de la tabla reconstruida)
const COLUMNAS_CUENTAS = [
  'id', 'nombre', 'tipo', 'banco', 'numero_cuenta', 'cupo_total', 'dia_facturacion',
  'dia_vencimiento', 'activa', 'notas', 'creado_en', 'actualizado_en', 'ultimos4', 'titular', 'ultimos4_cuenta'
  // (origen, cuenta_vinculada_id y nombre_mostrar se agregan después, con migrarCuentasTarjetas)
];

/**
 * Migración idempotente (SQLite): admite el tipo 'efectivo' en cuentas.
 *
 * SQLite no permite modificar un CHECK, así que se reconstruye la tabla con el procedimiento
 * oficial: foreign_keys=OFF (fuera de la transacción), crear cuentas_nueva, copiar todo,
 * borrar la vieja, renombrar, recrear índices y triggers, y foreign_key_check. Con las
 * llaves foráneas apagadas el DROP no dispara el borrado en cascada de movimientos.
 * Si algo falla: rollback, la tabla queda como estaba y se registra solo el código del error.
 */
/**
 * Migración idempotente (SQLite): admite el tipo 'ahorro' (la reserva, distinta de cuenta_ahorro).
 * Reconstruye la tabla solo si el CHECK todavía no lo incluye, copiando todas las columnas que ya tenga.
 */
function migrarTipoAhorro(database) {
  const fila = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cuentas'").get();
  if (!fila?.sql || fila.sql.includes("'ahorro'")) return;
  const sqlNueva = fila.sql
    .replace(/CREATE TABLE(?: IF NOT EXISTS)?\s+"?cuentas"?/i, 'CREATE TABLE cuentas_nueva')
    .replace(/CHECK\s*\(\s*tipo\s+IN\s*\(([^)]*)\)\s*\)/i, (_m, lista) => `CHECK(tipo IN (${lista.trim()}, 'ahorro'))`);
  if (!sqlNueva.includes('cuentas_nueva') || !sqlNueva.includes("'ahorro'")) {
    console.error('Migración de tipo ahorro omitida: no pude reescribir el CHECK');
    return;
  }
  const objetos = database.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'cuentas' AND type IN ('index', 'trigger') AND sql IS NOT NULL").all().map((o) => o.sql);
  database.pragma('foreign_keys = OFF');
  try {
    const reconstruir = database.transaction(() => {
      database.exec('DROP TABLE IF EXISTS cuentas_nueva');
      database.exec(sqlNueva);
      const actuales = database.prepare('PRAGMA table_info(cuentas)').all().map((c) => c.name);
      const nuevas = database.prepare('PRAGMA table_info(cuentas_nueva)').all().map((c) => c.name);
      const comunes = actuales.filter((c) => nuevas.includes(c));
      const lista = comunes.map((c) => `"${c}"`).join(', ');
      database.exec(`INSERT INTO cuentas_nueva (${lista}) SELECT ${lista} FROM cuentas`);
      const antes = database.prepare('SELECT COUNT(*) AS n FROM cuentas').get().n;
      const despues = database.prepare('SELECT COUNT(*) AS n FROM cuentas_nueva').get().n;
      if (antes !== despues) throw new Error('la copia de cuentas quedó incompleta');
      database.exec('DROP TABLE cuentas');
      database.exec('ALTER TABLE cuentas_nueva RENAME TO cuentas');
      for (const sql of objetos) database.exec(sql);
      if (database.prepare('PRAGMA foreign_key_check').all().length > 0) throw new Error('foreign_key_check encontró referencias rotas');
    });
    reconstruir();
  } catch (error) {
    console.error('Error al migrar cuentas (ahorro):', error.code ?? error.message);
  } finally {
    database.pragma('foreign_keys = ON');
  }
}

/**
 * Migración idempotente (SQLite): admite el tipo 'cuenta_credito' (la cuenta de crédito que se detecta desde la cartola de una tarjeta) y agrega las columnas de
 * cupo de `cuentas` (NULL por defecto). Reconstruye la tabla solo si el CHECK todavía no lo incluye, copiando todas las columnas que ya tenga.
 */
function migrarCuentaCredito(database) {
  const fila = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cuentas'").get();
  if (fila?.sql && !fila.sql.includes("'cuenta_credito'")) {
    const sqlNueva = fila.sql
      .replace(/CREATE TABLE(?: IF NOT EXISTS)?\s+"?cuentas"?/i, 'CREATE TABLE cuentas_nueva')
      .replace(/CHECK\s*\(\s*tipo\s+IN\s*\(([^)]*)\)\s*\)/i, (_m, lista) => `CHECK(tipo IN (${lista.trim()}, 'cuenta_credito'))`);
    if (!sqlNueva.includes('cuentas_nueva') || !sqlNueva.includes("'cuenta_credito'")) throw new Error('no pude reescribir el CHECK de cuentas.tipo');
    const objetos = database.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'cuentas' AND type IN ('index', 'trigger') AND sql IS NOT NULL").all().map((o) => o.sql);
    database.pragma('foreign_keys = OFF');
    try {
      database.transaction(() => {
        database.exec('DROP TABLE IF EXISTS cuentas_nueva');
        database.exec(sqlNueva);
        const actuales = database.prepare('PRAGMA table_info(cuentas)').all().map((c) => c.name);
        const nuevas = database.prepare('PRAGMA table_info(cuentas_nueva)').all().map((c) => c.name);
        const lista = actuales.filter((c) => nuevas.includes(c)).map((c) => `"${c}"`).join(', ');
        database.exec(`INSERT INTO cuentas_nueva (${lista}) SELECT ${lista} FROM cuentas`);
        const antes = database.prepare('SELECT COUNT(*) AS n FROM cuentas').get().n;
        const despues = database.prepare('SELECT COUNT(*) AS n FROM cuentas_nueva').get().n;
        if (antes !== despues) throw new Error('la copia de cuentas quedó incompleta');
        database.exec('DROP TABLE cuentas');
        database.exec('ALTER TABLE cuentas_nueva RENAME TO cuentas');
        for (const sql of objetos) database.exec(sql);
        if (database.prepare('PRAGMA foreign_key_check').all().length > 0) throw new Error('foreign_key_check encontró referencias rotas');
      })();
    } finally {
      database.pragma('foreign_keys = ON');
    }
  }
  const columnas = database.prepare('PRAGMA table_info(cuentas)').all().map((c) => c.name);
  for (const [nombre, def] of [['cupo_utilizado', 'REAL'], ['cupo_disponible', 'REAL'], ['monto_facturado', 'REAL'], ['monto_minimo', 'REAL'], ['fecha_facturacion', 'TEXT'], ['fecha_vencimiento', 'TEXT']]) {
    if (!columnas.includes(nombre)) database.exec(`ALTER TABLE cuentas ADD COLUMN ${nombre} ${def}`);
  }
}

/** Lo que trae la cartola sobre la cuenta de la tarjeta (cupo y titular), en archivos_importados (SQLite) */
function migrarDatosDeCuentaEnCartolas(database) {
  const columnas = database.prepare('PRAGMA table_info(archivos_importados)').all().map((c) => c.name);
  for (const [nombre, def] of [['cupo_total', 'REAL'], ['cupo_utilizado', 'REAL'], ['cupo_disponible', 'REAL'], ['titular', 'TEXT'], ['minimo_pagar', 'REAL'], ['datos_version', 'INTEGER']]) {
    if (!columnas.includes(nombre)) database.exec(`ALTER TABLE archivos_importados ADD COLUMN ${nombre} ${def}`);
  }
}

function migrarTipoEfectivo(database) {
  const fila = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cuentas'").get();
  if (!fila || fila.sql.includes("'efectivo'")) return; // ya admite efectivo

  const columnasActuales = database.prepare('PRAGMA table_info(cuentas)').all().map(c => c.name);
  const desconocidas = columnasActuales.filter(c => !COLUMNAS_CUENTAS.includes(c));
  if (desconocidas.length > 0) {
    // No se reconstruye para no perder una columna que esta migración no conoce
    console.error('Migración de cuentas omitida: la tabla tiene columnas no previstas');
    return;
  }

  // Índices y triggers de cuentas (los índices automáticos no tienen sql y no se recrean)
  const objetos = database
    .prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'cuentas' AND type IN ('index', 'trigger') AND sql IS NOT NULL")
    .all()
    .map(o => o.sql);

  const columnasCopia = COLUMNAS_CUENTAS.filter(c => columnasActuales.includes(c)).join(', ');

  // PRAGMA foreign_keys no se puede cambiar dentro de una transacción
  database.pragma('foreign_keys = OFF');
  try {
    if (database.pragma('foreign_keys', { simple: true }) !== 0) {
      throw new Error('no se pudo desactivar foreign_keys');
    }

    const reconstruir = database.transaction(() => {
      database.exec('DROP TABLE IF EXISTS cuentas_nueva');
      database.exec(`
        CREATE TABLE cuentas_nueva (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          nombre TEXT NOT NULL,
          tipo TEXT NOT NULL CHECK(tipo IN (${TIPOS_CUENTA_SQL})),
          banco TEXT,
          numero_cuenta TEXT,
          cupo_total REAL,
          dia_facturacion INTEGER,
          dia_vencimiento INTEGER,
          activa INTEGER DEFAULT 1,
          notas TEXT,
          creado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
          actualizado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
          ultimos4 TEXT,
          titular TEXT,
          ultimos4_cuenta TEXT
        )
      `);
      database.exec(`INSERT INTO cuentas_nueva (${columnasCopia}) SELECT ${columnasCopia} FROM cuentas`);

      const antes = database.prepare('SELECT COUNT(*) AS n FROM cuentas').get().n;
      const despues = database.prepare('SELECT COUNT(*) AS n FROM cuentas_nueva').get().n;
      if (antes !== despues) throw new Error('la copia de cuentas quedó incompleta');

      database.exec('DROP TABLE cuentas');
      database.exec('ALTER TABLE cuentas_nueva RENAME TO cuentas');
      for (const sql of objetos) database.exec(sql);

      // Las llaves foráneas de movimientos, archivos_importados, etc. deben seguir válidas
      if (database.prepare('PRAGMA foreign_key_check').all().length > 0) {
        throw new Error('foreign_key_check encontró referencias rotas');
      }
    });
    reconstruir();
    console.log("✓ Tabla cuentas actualizada: admite el tipo 'efectivo'");
  } catch (error) {
    // Rollback automático; solo el código o el nombre del error, sin datos
    console.error('Error al migrar cuentas (efectivo):', error.code ?? error.message);
  } finally {
    database.pragma('foreign_keys = ON');
  }
}

/**
 * Migración idempotente (SQLite): compras_cuotas (compras pagadas en cuotas a una persona o
 * tarjeta ajena) y, en movimientos, compra_cuota_id y numero_cuota para ligar cada pago.
 */
function migrarComprasCuotas(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS compras_cuotas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      alias TEXT NOT NULL,
      alias_cartola TEXT,
      acreedor TEXT NOT NULL,
      monto_total REAL,
      monto_cuota REAL NOT NULL,
      total_cuotas INTEGER NOT NULL,
      cuotas_pagadas INTEGER NOT NULL DEFAULT 0,
      fecha_inicio DATE,
      dia_pago INTEGER,
      terminada INTEGER NOT NULL DEFAULT 0,
      activa INTEGER NOT NULL DEFAULT 1,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
      actualizado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_compras_cuotas_activa ON compras_cuotas(activa, terminada);
  `);

  const columnas = database.prepare('PRAGMA table_info(movimientos)').all().map(c => c.name);
  if (!columnas.includes('compra_cuota_id')) {
    database.exec('ALTER TABLE movimientos ADD COLUMN compra_cuota_id INTEGER REFERENCES compras_cuotas(id) ON DELETE SET NULL');
  }
  if (!columnas.includes('numero_cuota')) {
    database.exec('ALTER TABLE movimientos ADD COLUMN numero_cuota INTEGER');
  }
  database.exec('CREATE INDEX IF NOT EXISTS idx_movimientos_compra_cuota ON movimientos(compra_cuota_id)');
}

/**
 * Migración idempotente (SQLite): agrega ultimos4_cuenta a cuentas, los últimos 4 dígitos del
 * número de cuenta (ultimos4 es el de la tarjeta). Nunca se guardan números completos.
 */
/**
 * Migración idempotente (SQLite): nombre_mostrar y grupo_id en compras_cuotas, grupos_cuotas (agrupar compras solo para mostrar y sumar), y las
 * deudas con abonos libres (deudas y abonos).
 */
function migrarCuotasYDeudas(database) {
  const columnas = database.prepare('PRAGMA table_info(compras_cuotas)').all().map(c => c.name);
  if (!columnas.includes('nombre_mostrar')) database.exec('ALTER TABLE compras_cuotas ADD COLUMN nombre_mostrar TEXT');
  if (!columnas.includes('grupo_id')) database.exec('ALTER TABLE compras_cuotas ADD COLUMN grupo_id INTEGER');
  database.exec(`
    CREATE TABLE IF NOT EXISTS grupos_cuotas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      acreedor TEXT NOT NULL,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS deudas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      acreedor TEXT NOT NULL,
      descripcion TEXT,
      alias TEXT,
      monto_total REAL NOT NULL,
      fecha_inicio DATE,
      activa INTEGER NOT NULL DEFAULT 1,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_deudas_activa ON deudas(activa);
    CREATE TABLE IF NOT EXISTS abonos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deuda_id INTEGER NOT NULL,
      movimiento_id INTEGER,
      monto REAL NOT NULL,
      fecha DATE NOT NULL,
      archivo TEXT,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_abonos_deuda ON abonos(deuda_id);
    CREATE INDEX IF NOT EXISTS idx_abonos_movimiento ON abonos(movimiento_id);
  `);
}

/** Migración idempotente (SQLite): sesiones de la app (refresh tokens hasheados) para la API /api/v1 */
function migrarSesionesApp(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS sesiones_app (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      dispositivo TEXT NOT NULL,
      ip TEXT,
      chat_id INTEGER NOT NULL,
      creado_en INTEGER NOT NULL,
      ultimo_uso INTEGER NOT NULL,
      expira_en INTEGER NOT NULL,
      revocada INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_sesiones_app_activas ON sesiones_app(revocada, expira_en);
  `);
}

/** Migración idempotente (SQLite): mensajes del chat (ids de Telegram de las últimas 48 h, para /limpiar) */
function migrarMensajesChat(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS mensajes_chat (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      fecha INTEGER NOT NULL,
      origen TEXT NOT NULL,
      UNIQUE (chat_id, message_id)
    );
    CREATE INDEX IF NOT EXISTS idx_mensajes_chat_fecha ON mensajes_chat(fecha);
  `);
}

/** Migración idempotente (SQLite): botones con vencimiento (el bot los quita solos al vencer, también tras reiniciar) */
function migrarBotonesTemporales(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS botones_temporales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      vence_en INTEGER NOT NULL,
      texto TEXT,
      aviso TEXT NOT NULL,
      acciones TEXT,
      permanentes TEXT,
      UNIQUE (chat_id, message_id)
    );
    CREATE INDEX IF NOT EXISTS idx_botones_temporales_vence ON botones_temporales(vence_en);
  `);
}

/**
 * Migración idempotente (SQLite): «Pagos por partes». Las deudas con abonos libres (tabla deudas: lo que tú debes) son la modalidad 'abono_libre' y las
 * compras en cuotas la 'cuota_fija'; no se movió ni se copió ninguna fila (ver pagosPorPartes.js). Lo único que cambia es deudas.grupo_id, para que una
 * deuda también pueda ir en un grupo (grupos_cuotas) como las compras.
 */
function migrarPagosPorPartes(database) {
  // La tarjeta de la que viene una compra en cuotas leída de una cartola
  const comprasCols = database.prepare('PRAGMA table_info(compras_cuotas)').all().map(c => c.name);
  if (!comprasCols.includes('cuenta_id')) database.exec('ALTER TABLE compras_cuotas ADD COLUMN cuenta_id INTEGER');
  const columnas = database.prepare('PRAGMA table_info(deudas)').all().map(c => c.name);
  if (!columnas.includes('grupo_id')) {
    database.exec('ALTER TABLE deudas ADD COLUMN grupo_id INTEGER');
    const n = database.prepare('SELECT COUNT(*) AS n FROM deudas').get().n;
    console.log(`✓ Pagos por partes: ${n} deuda(s) ya son abono_libre; filas movidas: 0`);
  }
}

/**
 * Migración idempotente (SQLite): respaldos_ingreso (liquidaciones de sueldo, comprobantes de abono y capturas de la app del banco). El archivo vive en
 * Storage/respaldos_ingreso/AAAA/MM/; `hash` evita guardar dos veces el mismo; `rut` va siempre enmascarado y de las cuentas solo los últimos 4.
 */
function migrarRespaldosIngreso(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS respaldos_ingreso (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tipo TEXT NOT NULL DEFAULT 'otro',
      fecha TEXT,
      monto REAL,
      emisor TEXT,
      periodo TEXT,
      descripcion TEXT,
      cuenta_id INTEGER,
      archivo TEXT NOT NULL,
      nombre_original TEXT,
      hash TEXT NOT NULL UNIQUE,
      mime TEXT,
      movimiento_id INTEGER,
      rut TEXT,
      ultimos4_cuenta TEXT,
      origen TEXT NOT NULL DEFAULT 'app',
      creado INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_respaldos_ingreso_tipo ON respaldos_ingreso(tipo, fecha);
  `);
}

/**
 * Migración idempotente (SQLite): cargas (archivos y texto subidos desde la app o Telegram, analizados en segundo plano) y movimientos_en_espera (lo que se
 * detectó en ellas y todavía no se guardó como movimiento). carga_id es NULL en los que nacen de una cartola enviada directo por Telegram.
 */
function migrarCargas(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS cargas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      origen TEXT NOT NULL DEFAULT 'app',
      estado TEXT NOT NULL DEFAULT 'analizando',
      creada INTEGER NOT NULL,
      actualizada INTEGER NOT NULL,
      texto TEXT,
      archivos TEXT,
      resumen TEXT,
      error_paso TEXT,
      error_causa TEXT,
      aviso_chat_id INTEGER,
      aviso_message_id INTEGER,
      recordatorio INTEGER NOT NULL DEFAULT 1,
      ultimo_recordatorio TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_cargas_estado ON cargas(estado);
    CREATE TABLE IF NOT EXISTS movimientos_en_espera (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      carga_id INTEGER,
      orden INTEGER NOT NULL DEFAULT 0,
      fecha TEXT NOT NULL,
      monto REAL NOT NULL,
      tipo TEXT NOT NULL DEFAULT 'cargo',
      descripcion TEXT,
      categoria_id INTEGER,
      categoria_nombre TEXT,
      cuenta_id INTEGER,
      cuenta_nombre TEXT,
      cuota_actual INTEGER,
      cuota_total INTEGER,
      compra_cuota_id INTEGER,
      archivo TEXT,
      estado TEXT NOT NULL DEFAULT 'pendiente',
      movimiento_id INTEGER,
      motivo_codigo TEXT,
      motivo TEXT,
      vence TEXT,
      preguntado INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_espera_carga ON movimientos_en_espera(carga_id);
    CREATE INDEX IF NOT EXISTS idx_espera_estado ON movimientos_en_espera(estado);
  `);
}

/** Migración idempotente (SQLite): período, cargos leídos, marcados como míos e ignorados de cada cartola importada */
function migrarCargosCartola(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS cargos_cartola (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cuenta_id INTEGER NOT NULL,
      hash_archivo TEXT NOT NULL,
      fecha TEXT NOT NULL,
      descripcion TEXT NOT NULL,
      monto REAL NOT NULL,
      cuota_actual INTEGER,
      cuota_total INTEGER,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_cargos_cartola_cuenta ON cargos_cartola(cuenta_id);
    CREATE INDEX IF NOT EXISTS idx_cargos_cartola_hash ON cargos_cartola(hash_archivo);
  `);
}

function migrarPeriodoArchivos(database) {
  const columnas = database.prepare('PRAGMA table_info(archivos_importados)').all().map(c => c.name);
  for (const [nombre, tipo] of [['periodo_desde', 'TEXT'], ['periodo_hasta', 'TEXT'], ['cargos_leidos', 'INTEGER'], ['marcados_mios', 'INTEGER'], ['ignorados', 'INTEGER'],
    // El vencimiento y la facturación de una cartola de tarjeta de crédito y su pago (la transferencia del total o una confirmación a mano)
    ['vencimiento', 'TEXT'], ['facturacion', 'TEXT'], ['total_facturado', 'REAL'], ['pago_movimiento_id', 'INTEGER'], ['pago_fecha', 'TEXT'], ['pago_origen', 'TEXT']]) {
    if (!columnas.includes(nombre)) database.exec(`ALTER TABLE archivos_importados ADD COLUMN ${nombre} ${tipo}`);
  }
}

function migrarUltimos4Cuenta(database) {
  const columnas = database.prepare('PRAGMA table_info(cuentas)').all().map(c => c.name);
  if (!columnas.includes('ultimos4_cuenta')) {
    database.exec('ALTER TABLE cuentas ADD COLUMN ultimos4_cuenta TEXT');
  }
}

/**
 * Migración idempotente (SQLite): mensajes_registro (qué mensaje de Telegram creó cada registro,
 * para poder responderle) e historial_cambios (eliminaciones y correcciones, para deshacer).
 */
function migrarRegistros(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS mensajes_registro (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      tipo TEXT NOT NULL,
      registro_id INTEGER NOT NULL,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_mensajes_registro_msg ON mensajes_registro(chat_id, message_id);
    CREATE INDEX IF NOT EXISTS idx_mensajes_registro_reg ON mensajes_registro(tipo, registro_id);

    CREATE TABLE IF NOT EXISTS historial_cambios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fecha DATETIME DEFAULT CURRENT_TIMESTAMP,
      creado_ms INTEGER NOT NULL,
      accion TEXT NOT NULL,
      tipo TEXT NOT NULL,
      registro_id INTEGER,
      chat_id INTEGER,
      antes TEXT,
      despues TEXT,
      deshecho INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_historial_cambios_reg ON historial_cambios(tipo, registro_id);
  `);
}

/**
 * Migración idempotente (SQLite): cuentas.predeterminada (la cuenta que se usa por defecto al registrar un gasto) y renombra
 * las cuentas cuyo nombre son solo dígitos (se guardaron con el número de la tarjeta como nombre) con el formato
 * "Crédito Valeska ****8263".
 */
function migrarEdicionCuentas(database) {
  const columnas = database.prepare('PRAGMA table_info(cuentas)').all().map(c => c.name);
  if (!columnas.includes('predeterminada')) database.exec('ALTER TABLE cuentas ADD COLUMN predeterminada INTEGER NOT NULL DEFAULT 0');

  const cuentas = database.prepare('SELECT id, nombre, tipo, titular, ultimos4, ultimos4_cuenta FROM cuentas').all();
  const renombrar = database.prepare('UPDATE cuentas SET nombre = ? WHERE id = ?');
  for (const c of cuentas.filter(x => esNombreSoloDigitos(x.nombre))) {
    renombrar.run(nombreAutomatico({ tipo: c.tipo, titular: c.titular, ultimos4: c.ultimos4, ultimos4Cuenta: c.ultimos4_cuenta }), c.id);
  }
}

/**
 * Migración idempotente (SQLite): «Cuentas y tarjetas». cuentas.origen ('manual' | 'automatico': quién la creó), cuentas.cuenta_vinculada_id (la cuenta
 * de una tarjeta; una cuenta puede tener varias tarjetas y una tarjeta puede existir sin cuenta) y cuentas.nombre_mostrar (cómo se muestra en la app;
 * el nombre real no cambia). Las que ya existían: 'automatico' solo si tienen cartolas y un nombre puesto por el sistema (ver origenInicial). El
 * relleno corre una sola vez, cuando se crea la columna origen.
 */
function migrarCuentasTarjetas(database) {
  const columnas = database.prepare('PRAGMA table_info(cuentas)').all().map(c => c.name);
  if (!columnas.includes('nombre_mostrar')) database.exec('ALTER TABLE cuentas ADD COLUMN nombre_mostrar TEXT');
  if (!columnas.includes('cuenta_vinculada_id')) database.exec('ALTER TABLE cuentas ADD COLUMN cuenta_vinculada_id INTEGER REFERENCES cuentas(id) ON DELETE SET NULL');
  if (!columnas.includes('origen')) {
    database.exec("ALTER TABLE cuentas ADD COLUMN origen TEXT NOT NULL DEFAULT 'manual'");
    const cuentas = database.prepare(
      `SELECT c.id, c.nombre, c.tipo, c.titular, c.ultimos4, c.ultimos4_cuenta,
              EXISTS (SELECT 1 FROM archivos_importados a WHERE a.cuenta_id = c.id) AS tiene_cartolas
       FROM cuentas c`
    ).all();
    const marcar = database.prepare("UPDATE cuentas SET origen = 'automatico' WHERE id = ?");
    for (const c of cuentas) {
      if (origenInicial(c, { tieneCartolas: Number(c.tiene_cartolas) === 1 }) === 'automatico') marcar.run(c.id);
    }
  }
}

/**
 * Migración idempotente (SQLite): a quién se le paga cada gasto fijo (gastos_fijos.destinatario y destinatario_id, este
 * último el enlace con destinatarios_transferencia si existe) y movimientos.gasto_fijo_id, la transferencia marcada como el
 * pago de un gasto fijo (para no contarla otra vez en el plan).
 */
/** «Dato clave a buscar»: texto opcional con el que se buscan primero los pagos de una compra en cuotas o de un gasto fijo (SQLite) */
function migrarDatoClave(database) {
  for (const tabla of ['compras_cuotas', 'gastos_fijos']) {
    const columnas = database.prepare(`PRAGMA table_info(${tabla})`).all().map(c => c.name);
    if (!columnas.includes('dato_clave')) database.exec(`ALTER TABLE ${tabla} ADD COLUMN dato_clave TEXT`);
  }
}

/** El pago de un gasto fijo en un mes confirmado con una transferencia (SQLite) */
function migrarPagosDeFijos(database) {
  database.exec(`CREATE TABLE IF NOT EXISTS fijos_pagos (
    gasto_fijo_id INTEGER NOT NULL,
    mes TEXT NOT NULL,
    movimiento_id INTEGER,
    fecha TEXT NOT NULL,
    monto REAL NOT NULL,
    origen TEXT NOT NULL,
    creado INTEGER NOT NULL,
    PRIMARY KEY (gasto_fijo_id, mes)
  )`);
}

function migrarGastoFijoDestinatario(database) {
  const fijos = database.prepare('PRAGMA table_info(gastos_fijos)').all().map(c => c.name);
  if (!fijos.includes('destinatario')) database.exec('ALTER TABLE gastos_fijos ADD COLUMN destinatario TEXT');
  if (!fijos.includes('destinatario_id')) database.exec('ALTER TABLE gastos_fijos ADD COLUMN destinatario_id INTEGER');
  // Frecuencia (mensual por defecto), mes desde el que cuenta un gasto no mensual y si el monto es aproximado
  if (!fijos.includes('frecuencia')) database.exec(`ALTER TABLE gastos_fijos ADD COLUMN frecuencia TEXT NOT NULL DEFAULT 'mensual'`);
  if (!fijos.includes('mes_inicio')) database.exec('ALTER TABLE gastos_fijos ADD COLUMN mes_inicio INTEGER');
  if (!fijos.includes('monto_aproximado')) database.exec('ALTER TABLE gastos_fijos ADD COLUMN monto_aproximado INTEGER NOT NULL DEFAULT 0');
  // Las glosas que se propusieron como gasto fijo y se dijo que no
  database.exec('CREATE TABLE IF NOT EXISTS fijos_descartados (clave TEXT PRIMARY KEY, creado INTEGER NOT NULL)');

  const movimientos = database.prepare('PRAGMA table_info(movimientos)').all().map(c => c.name);
  if (!movimientos.includes('gasto_fijo_id')) database.exec('ALTER TABLE movimientos ADD COLUMN gasto_fijo_id INTEGER');
  database.exec('CREATE INDEX IF NOT EXISTS idx_movimientos_gasto_fijo ON movimientos(gasto_fijo_id)');
}

/**
 * Migración idempotente (SQLite): destinatarios_transferencia, la clasificación que Juan eligió para las
 * transferencias a cada destinatario (gasto, préstamo o pago), para no volver a preguntar.
 */
function migrarDestinatarios(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS destinatarios_transferencia (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      clave TEXT NOT NULL UNIQUE,
      nombre TEXT NOT NULL,
      clasificacion TEXT NOT NULL,
      actualizado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

/**
 * Migración idempotente (SQLite): plan_ahorro (una sola fila, id = 1) y gastos_fijos.
 * La suma de porcentajes (100) se valida en la API: un CHECK sobre REAL fallaría por
 * redondeo de decimales.
 */
function migrarPlanAhorro(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS plan_ahorro (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      ingreso_base REAL,
      pct_fijos REAL NOT NULL DEFAULT 50,
      pct_libres REAL NOT NULL DEFAULT 30,
      pct_ahorro REAL NOT NULL DEFAULT 20,
      actualizado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    INSERT OR IGNORE INTO plan_ahorro (id) VALUES (1);

    CREATE TABLE IF NOT EXISTS gastos_fijos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      monto REAL NOT NULL,
      dia_pago INTEGER,
      categoria_id INTEGER REFERENCES categorias(id) ON DELETE SET NULL,
      cuenta_id INTEGER REFERENCES cuentas(id) ON DELETE SET NULL,
      palabras_clave TEXT,
      activo INTEGER NOT NULL DEFAULT 1,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
      actualizado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_gastos_fijos_activo ON gastos_fijos(activo);
  `);

  // Bases que ya tenían gastos_fijos sin palabras_clave
  const columnas = database.prepare('PRAGMA table_info(gastos_fijos)').all().map(c => c.name);
  if (!columnas.includes('palabras_clave')) {
    database.exec('ALTER TABLE gastos_fijos ADD COLUMN palabras_clave TEXT');
  }
}

/**
 * Migración idempotente (SQLite): tabla datos_transferencia, con mis propios datos para que
 * me depositen. Va aparte de cuentas porque cuenta_id es opcional (puede haber datos de una
 * cuenta que no uso para movimientos) y porque la API de cuentas devuelve todas sus columnas.
 */
function migrarDatosTransferencia(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS datos_transferencia (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cuenta_id INTEGER REFERENCES cuentas(id) ON DELETE SET NULL,
      alias TEXT NOT NULL,
      nombre_titular TEXT NOT NULL,
      rut TEXT NOT NULL,
      banco TEXT NOT NULL,
      tipo_cuenta TEXT NOT NULL CHECK(tipo_cuenta IN ('corriente', 'vista', 'rut', 'ahorro')),
      numero_cuenta TEXT NOT NULL,
      email TEXT,
      activo INTEGER NOT NULL DEFAULT 1,
      creado_en DATETIME DEFAULT CURRENT_TIMESTAMP,
      actualizado_en DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_datos_transferencia_banco_numero ON datos_transferencia(banco, numero_cuenta);
    CREATE INDEX IF NOT EXISTS idx_datos_transferencia_cuenta ON datos_transferencia(cuenta_id);
  `);
}

/**
 * Migración idempotente (SQLite): agrega ultimos4 (solo los 4 últimos dígitos de una
 * tarjeta o cuenta; nunca el número completo) y titular a cuentas.
 */
function migrarDatosCuenta(database) {
  const columnas = database.prepare('PRAGMA table_info(cuentas)').all().map(c => c.name);
  if (!columnas.includes('ultimos4')) {
    database.exec('ALTER TABLE cuentas ADD COLUMN ultimos4 TEXT');
  }
  if (!columnas.includes('titular')) {
    database.exec('ALTER TABLE cuentas ADD COLUMN titular TEXT');
  }
}

/**
 * Migración idempotente (SQLite): agrega tipo_movimiento y cuenta_destino_id a movimientos.
 * Registros existentes: abono -> ingreso, cargo -> compra.
 */
function migrarTipoMovimiento(database) {
  const migrar = database.transaction(() => {
    const columnas = database.prepare('PRAGMA table_info(movimientos)').all().map(c => c.name);

    if (!columnas.includes('tipo_movimiento')) {
      database.exec(`
        ALTER TABLE movimientos ADD COLUMN tipo_movimiento TEXT NOT NULL DEFAULT 'compra'
          CHECK(tipo_movimiento IN ('compra', 'pago_tarjeta', 'transferencia_propia', 'transferencia_terceros', 'ingreso', 'otro'))
      `);
    }

    if (!columnas.includes('cuenta_destino_id')) {
      database.exec('ALTER TABLE movimientos ADD COLUMN cuenta_destino_id INTEGER REFERENCES cuentas(id) ON DELETE SET NULL');
    }

    // Backfill y reparación: un abono clasificado como compra (por ejemplo, importado
    // por una ruta que aún no informa tipo_movimiento) pasa a ingreso
    database.exec("UPDATE movimientos SET tipo_movimiento = 'ingreso' WHERE tipo = 'abono' AND tipo_movimiento = 'compra'");

    database.exec('CREATE INDEX IF NOT EXISTS idx_movimientos_tipo_movimiento ON movimientos(tipo_movimiento)');
    database.exec('CREATE INDEX IF NOT EXISTS idx_movimientos_destino ON movimientos(cuenta_destino_id)');
  });
  migrar();
}

export async function query(sql, params = []) {
  const database = await getConnection();
  
  // Convertir SQL de MySQL a SQLite
  sql = sql.replace(/`/g, '')
    .replace(/MONTH\(([\w.]+)\)/g, 'CAST(strftime(\'%m\', $1) AS INTEGER)')
    .replace(/YEAR\(([\w.]+)\)/g, 'CAST(strftime(\'%Y\', $1) AS INTEGER)')
    .replace(/DATE_SUB\(NOW\(\), INTERVAL (\d+) MONTH\)/g, 'date(\'now\', \'-$1 months\')')
    .replace(/CURRENT_DATE/g, 'date(\'now\')')
    .replace(/NOW\(\)/g, 'datetime(\'now\')');

  try {
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      const stmt = database.prepare(sql);
      const rows = params.length > 0 ? stmt.all(...params) : stmt.all();
      return [rows];
    } else if (sql.trim().toUpperCase().startsWith('INSERT')) {
      const stmt = database.prepare(sql);
      const result = params.length > 0 ? stmt.run(...params) : stmt.run();
      return [{ insertId: result.lastInsertRowid }];
    } else if (sql.trim().toUpperCase().startsWith('UPDATE') || 
               sql.trim().toUpperCase().startsWith('DELETE')) {
      const stmt = database.prepare(sql);
      const result = params.length > 0 ? stmt.run(...params) : stmt.run();
      return [{ affectedRows: result.changes }];
    } else {
      database.exec(sql);
      return [{}];
    }
  } catch (error) {
    console.error('SQL Error:', error.message, 'Query:', sql);
    throw error;
  }
}
