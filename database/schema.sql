-- Base de Datos para Finanzas Personales de Juan
-- MariaDB / MySQL
-- IMPORTANTE: Esta es una base de datos totalmente separada e independiente
-- No compartir con ninguna otra aplicación

CREATE DATABASE IF NOT EXISTS finanzas_personales_juan CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE finanzas_personales_juan;

-- Tabla de Usuario (un solo usuario)
CREATE TABLE IF NOT EXISTS usuario (
  id INT PRIMARY KEY AUTO_INCREMENT,
  nombre VARCHAR(100) NOT NULL,
  email VARCHAR(100) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Tabla de Cuentas y Tarjetas
CREATE TABLE IF NOT EXISTS cuentas (
  id INT PRIMARY KEY AUTO_INCREMENT,
  nombre VARCHAR(150) NOT NULL,
  tipo ENUM('cuenta_corriente', 'cuenta_vista', 'cuenta_ahorro', 'tarjeta_credito', 'tarjeta_debito', 'efectivo', 'ahorro', 'cuenta_credito') NOT NULL,
  banco VARCHAR(100),
  numero_cuenta VARCHAR(50),
  ultimos4 VARCHAR(4) NULL,
  ultimos4_cuenta VARCHAR(4) NULL,
  titular VARCHAR(150) NULL,
  cupo_total DECIMAL(15,2) DEFAULT NULL,
  cupo_utilizado DECIMAL(15,2) NULL,
  cupo_disponible DECIMAL(15,2) NULL,
  monto_facturado DECIMAL(15,2) NULL,
  monto_minimo DECIMAL(15,2) NULL,
  fecha_facturacion DATE NULL,
  fecha_vencimiento DATE NULL,
  dia_facturacion INT DEFAULT NULL,
  dia_vencimiento INT DEFAULT NULL,
  activa BOOLEAN DEFAULT TRUE,
  predeterminada BOOLEAN NOT NULL DEFAULT FALSE,
  notas TEXT,
  nombre_mostrar VARCHAR(150) NULL,
  origen VARCHAR(12) NOT NULL DEFAULT 'manual',
  cuenta_vinculada_id INT NULL,
  historial_desde DATE NULL,
  es_principal BOOLEAN NOT NULL DEFAULT FALSE,
  creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_cuenta_vinculada FOREIGN KEY (cuenta_vinculada_id) REFERENCES cuentas(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Tabla de Categorías
CREATE TABLE IF NOT EXISTS categorias (
  id INT PRIMARY KEY AUTO_INCREMENT,
  nombre VARCHAR(100) NOT NULL UNIQUE,
  color VARCHAR(7) DEFAULT '#6B7280',
  icono VARCHAR(50) DEFAULT 'fa-folder',
  creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Insertar categorías por defecto
INSERT INTO categorias (nombre, color, icono) VALUES
('Supermercado', '#10B981', 'fa-shopping-cart'),
('Transporte', '#3B82F6', 'fa-bus'),
('Comida', '#F59E0B', 'fa-utensils'),
('Cuentas y Servicios', '#EF4444', 'fa-file-invoice-dollar'),
('Suscripciones', '#8B5CF6', 'fa-sync'),
('Salud', '#EC4899', 'fa-heartbeat'),
('Entretenimiento', '#14B8A6', 'fa-film'),
('Educación', '#6366F1', 'fa-graduation-cap'),
('Vivienda', '#F97316', 'fa-home'),
('Ingresos', '#22C55E', 'fa-arrow-down'),
('Otros', '#6B7280', 'fa-ellipsis-h')
ON DUPLICATE KEY UPDATE nombre=nombre;

-- Tabla de Reglas de Autocategorización
CREATE TABLE IF NOT EXISTS reglas_categoria (
  id INT PRIMARY KEY AUTO_INCREMENT,
  texto_buscar VARCHAR(255) NOT NULL,
  categoria_id INT NOT NULL,
  activa BOOLEAN DEFAULT TRUE,
  creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (categoria_id) REFERENCES categorias(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Tabla de Movimientos
CREATE TABLE IF NOT EXISTS movimientos (
  id INT PRIMARY KEY AUTO_INCREMENT,
  cuenta_id INT NOT NULL,
  fecha DATE NOT NULL,
  descripcion VARCHAR(255) NOT NULL,
  monto DECIMAL(15,2) NOT NULL,
  tipo ENUM('cargo', 'abono') NOT NULL,
  tipo_movimiento ENUM('compra', 'pago_tarjeta', 'transferencia_propia', 'transferencia_terceros', 'ingreso', 'otro') NOT NULL DEFAULT 'compra',
  cuenta_destino_id INT NULL,
  compra_cuota_id INT NULL,
  numero_cuota SMALLINT NULL,
  gasto_fijo_id INT NULL,
  categoria_id INT,
  persona_prestamo VARCHAR(100) DEFAULT NULL,
  es_prestamo BOOLEAN DEFAULT FALSE,
  notas TEXT,
  archivo_respaldo VARCHAR(255) DEFAULT NULL,
  importado_de VARCHAR(255) DEFAULT NULL,
  traspaso_id VARCHAR(36) NULL,
  estado_calce VARCHAR(20) NULL,
  hora VARCHAR(5) NULL,
  huella VARCHAR(160) NULL,
  duplicado_de INT NULL,
  creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (cuenta_id) REFERENCES cuentas(id) ON DELETE CASCADE,
  FOREIGN KEY (categoria_id) REFERENCES categorias(id) ON DELETE SET NULL,
  FOREIGN KEY (cuenta_destino_id) REFERENCES cuentas(id) ON DELETE SET NULL,
  INDEX idx_tipo_movimiento (tipo_movimiento),
  INDEX idx_cuenta_destino (cuenta_destino_id),
  INDEX idx_fecha (fecha),
  INDEX idx_cuenta (cuenta_id),
  INDEX idx_categoria (categoria_id),
  INDEX idx_prestamo (es_prestamo, persona_prestamo)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Compras en cuotas a una persona o tarjeta ajena (por ejemplo, un MacBook en 12 cuotas)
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
  dato_clave VARCHAR(100) NULL,
  glosa_original VARCHAR(255) NULL,
  terminada BOOLEAN NOT NULL DEFAULT FALSE,
  activa BOOLEAN NOT NULL DEFAULT TRUE,
  creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_activa_terminada (activa, terminada)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Cada pago de cuota es un movimiento ligado a su compra (movimientos se crea antes)
ALTER TABLE movimientos
  ADD INDEX idx_movimientos_compra_cuota (compra_cuota_id),
  ADD CONSTRAINT fk_movimientos_compra_cuota
    FOREIGN KEY (compra_cuota_id) REFERENCES compras_cuotas(id) ON DELETE SET NULL;

-- Plan de ahorro mensual (una sola fila) y gastos fijos
CREATE TABLE IF NOT EXISTS plan_ahorro (
  id TINYINT PRIMARY KEY DEFAULT 1,
  ingreso_base DECIMAL(15,2) NULL,
  pct_fijos DECIMAL(5,2) NOT NULL DEFAULT 50,
  pct_libres DECIMAL(5,2) NOT NULL DEFAULT 30,
  pct_ahorro DECIMAL(5,2) NOT NULL DEFAULT 20,
  actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT IGNORE INTO plan_ahorro (id) VALUES (1);

CREATE TABLE IF NOT EXISTS gastos_fijos (
  id INT PRIMARY KEY AUTO_INCREMENT,
  nombre VARCHAR(100) NOT NULL,
  monto DECIMAL(15,2) NOT NULL,
  dia_pago TINYINT NULL,
  categoria_id INT NULL,
  cuenta_id INT NULL,
  palabras_clave VARCHAR(255) NULL,
  destinatario VARCHAR(100) NULL,
  destinatario_id INT NULL,
  frecuencia VARCHAR(12) NOT NULL DEFAULT 'mensual',
  mes_inicio TINYINT NULL,
  monto_aproximado BOOLEAN NOT NULL DEFAULT FALSE,
  dato_clave VARCHAR(100) NULL,
  activo BOOLEAN NOT NULL DEFAULT TRUE,
  creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (categoria_id) REFERENCES categorias(id) ON DELETE SET NULL,
  FOREIGN KEY (cuenta_id) REFERENCES cuentas(id) ON DELETE SET NULL,
  INDEX idx_activo (activo)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- El pago de un gasto fijo en un mes confirmado con una transferencia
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Glosas que se propusieron como gasto fijo y se dijo que no (no se vuelven a proponer)
CREATE TABLE IF NOT EXISTS fijos_descartados (
  clave VARCHAR(100) PRIMARY KEY,
  creado BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Mis datos de transferencia (los que entrego para que me depositen), uno por cuenta o institución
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Tabla de Pagos de Préstamos (para liquidar deudas entre personas)
CREATE TABLE IF NOT EXISTS pagos_prestamos (
  id INT PRIMARY KEY AUTO_INCREMENT,
  persona VARCHAR(100) NOT NULL,
  monto DECIMAL(15,2) NOT NULL,
  fecha DATE NOT NULL,
  notas TEXT,
  creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_persona (persona)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Tabla de Archivos Importados (para evitar duplicados)
CREATE TABLE IF NOT EXISTS archivos_importados (
  id INT PRIMARY KEY AUTO_INCREMENT,
  nombre_archivo VARCHAR(255) NOT NULL,
  hash_archivo VARCHAR(64) NOT NULL,
  cuenta_id INT,
  cantidad_movimientos INT DEFAULT 0,
  fecha_importacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  ruta_archivo VARCHAR(500),
  vencimiento DATE NULL,
  facturacion DATE NULL,
  total_facturado DECIMAL(15,2) NULL,
  pago_movimiento_id INT NULL,
  pago_fecha DATE NULL,
  pago_origen VARCHAR(12) NULL,
  cupo_total DECIMAL(15,2) NULL,
  cupo_utilizado DECIMAL(15,2) NULL,
  cupo_disponible DECIMAL(15,2) NULL,
  titular VARCHAR(150) NULL,
  minimo_pagar DECIMAL(15,2) NULL,
  datos_version SMALLINT NULL,
  periodo_desde DATE NULL,
  periodo_hasta DATE NULL,
  cargos_leidos INT NULL,
  marcados_mios INT NULL,
  ignorados INT NULL,
  FOREIGN KEY (cuenta_id) REFERENCES cuentas(id) ON DELETE SET NULL,
  INDEX idx_hash (hash_archivo)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Cargos leídos de cartolas de tarjetas de terceros (para reconocer compras que se repiten cada mes)
CREATE TABLE IF NOT EXISTS cargos_cartola (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Mensajes de Telegram que crearon cada registro (para eliminar/corregir respondiéndoles)
CREATE TABLE IF NOT EXISTS mensajes_registro (
  id INT PRIMARY KEY AUTO_INCREMENT,
  chat_id BIGINT NOT NULL,
  message_id BIGINT NOT NULL,
  tipo VARCHAR(30) NOT NULL,
  registro_id INT NOT NULL,
  creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_mensajes_registro_msg (chat_id, message_id),
  INDEX idx_mensajes_registro_reg (tipo, registro_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Historial de eliminaciones y correcciones hechas desde el bot (permite deshacer por 24 h)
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Clasificación elegida para las transferencias a cada destinatario (gasto, préstamo o pago)
CREATE TABLE IF NOT EXISTS destinatarios_transferencia (
  id INT PRIMARY KEY AUTO_INCREMENT,
  clave VARCHAR(100) NOT NULL UNIQUE,
  nombre VARCHAR(100) NOT NULL,
  clasificacion VARCHAR(20) NOT NULL,
  actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Botones con vencimiento (por ejemplo "Deshacer"): el bot los quita solos al vencer, también después de reiniciar
CREATE TABLE IF NOT EXISTS botones_temporales (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Mensajes del chat de las últimas 48 h (los que el bot envía y los que recibe), para que /limpiar pueda borrarlos
CREATE TABLE IF NOT EXISTS mensajes_chat (
  id INT PRIMARY KEY AUTO_INCREMENT,
  chat_id BIGINT NOT NULL,
  message_id BIGINT NOT NULL,
  fecha BIGINT NOT NULL,
  origen VARCHAR(10) NOT NULL,
  UNIQUE KEY uq_mensajes_chat (chat_id, message_id),
  INDEX idx_mensajes_chat_fecha (fecha)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Renombrar y agrupar compras en cuotas (solo para mostrar y sumar; el emparejamiento con cartolas usa siempre alias/alias_cartola)
ALTER TABLE compras_cuotas ADD COLUMN IF NOT EXISTS nombre_mostrar VARCHAR(100) NULL;
ALTER TABLE compras_cuotas ADD COLUMN IF NOT EXISTS grupo_id INT NULL;

CREATE TABLE IF NOT EXISTS grupos_cuotas (
  id INT PRIMARY KEY AUTO_INCREMENT,
  nombre VARCHAR(100) NOT NULL,
  acreedor VARCHAR(100) NOT NULL,
  creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Deudas con abonos libres (lo que le debes a una persona, sin cuotas fijas); cada abono se liga al movimiento de la transferencia
CREATE TABLE IF NOT EXISTS deudas (
  id INT PRIMARY KEY AUTO_INCREMENT,
  acreedor VARCHAR(100) NOT NULL,
  descripcion VARCHAR(200) NULL,
  alias VARCHAR(200) NULL,
  monto_total DECIMAL(15,2) NOT NULL,
  fecha_inicio DATE NULL,
  activa BOOLEAN NOT NULL DEFAULT TRUE,
  creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_deudas_activa (activa)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS abonos (
  id INT PRIMARY KEY AUTO_INCREMENT,
  deuda_id INT NOT NULL,
  movimiento_id INT NULL,
  monto DECIMAL(15,2) NOT NULL,
  fecha DATE NOT NULL,
  archivo VARCHAR(500) NULL,
  creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_abonos_deuda (deuda_id),
  INDEX idx_abonos_movimiento (movimiento_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sesiones de la app (API /api/v1): solo el hash del refresh token, nunca el token. Fechas en milisegundos.
CREATE TABLE IF NOT EXISTS sesiones_app (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Ahorros por captura (Mercado Pago) y calce de traspasos. historial_desde y es_principal viven en cuentas.
CREATE TABLE IF NOT EXISTS saldos_ahorro (
  id INT PRIMARY KEY AUTO_INCREMENT,
  cuenta_id INT NOT NULL,
  fecha VARCHAR(10) NOT NULL,
  saldo DECIMAL(15,2) NOT NULL,
  origen VARCHAR(12) NOT NULL,
  archivo VARCHAR(300) NULL,
  hash VARCHAR(64) NULL,
  nota VARCHAR(300) NULL,
  creado BIGINT NOT NULL,
  UNIQUE KEY uq_saldos_ahorro_hash (hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS movimientos_ahorro (
  id INT PRIMARY KEY AUTO_INCREMENT,
  cuenta_id INT NOT NULL,
  fecha VARCHAR(10) NOT NULL,
  monto DECIMAL(15,2) NOT NULL,
  tipo VARCHAR(20) NOT NULL,
  movimiento_id INT NULL,
  nota VARCHAR(300) NULL,
  creado BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS capturas_ahorro (
  id INT PRIMARY KEY AUTO_INCREMENT,
  cuenta_id INT NOT NULL,
  tipo VARCHAR(20) NOT NULL,
  fecha VARCHAR(10) NOT NULL,
  archivo VARCHAR(300) NOT NULL,
  hash VARCHAR(64) NOT NULL,
  nota VARCHAR(300) NULL,
  creado BIGINT NOT NULL,
  UNIQUE KEY uq_capturas_ahorro_hash (hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS saldos_dia (
  id INT PRIMARY KEY AUTO_INCREMENT,
  cuenta_id INT NOT NULL,
  fecha VARCHAR(10) NOT NULL,
  saldo DECIMAL(15,2) NOT NULL,
  etiqueta VARCHAR(20) NOT NULL,
  captura_id INT NULL,
  creado BIGINT NOT NULL,
  UNIQUE KEY uq_saldos_dia (cuenta_id, fecha, etiqueta)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS alias_ahorro (
  id INT PRIMARY KEY AUTO_INCREMENT,
  tipo VARCHAR(20) NOT NULL,
  texto VARCHAR(150) NOT NULL,
  activo TINYINT NOT NULL DEFAULT 1,
  UNIQUE KEY uq_alias_ahorro (tipo, texto)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS calces_rechazados (
  id INT PRIMARY KEY AUTO_INCREMENT,
  salida_id INT NOT NULL,
  entrada_id INT NOT NULL,
  motivo VARCHAR(40) NULL,
  creado BIGINT NOT NULL,
  UNIQUE KEY uq_calces_rechazados (salida_id, entrada_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS preferencias (
  clave VARCHAR(60) PRIMARY KEY,
  valor VARCHAR(200) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Informes de sincronizar. El detalle (problemas y cambios reversibles) va en JSON.
CREATE TABLE IF NOT EXISTS sincronizaciones (
  id INT PRIMARY KEY AUTO_INCREMENT,
  fecha VARCHAR(20) NOT NULL,
  modo VARCHAR(12) NOT NULL,
  desde_fecha VARCHAR(10) NULL,
  hasta_fecha VARCHAR(10) NULL,
  estado VARCHAR(12) NOT NULL,
  resumen LONGTEXT NULL,
  detalle LONGTEXT NULL,
  respaldo VARCHAR(200) NULL,
  creado BIGINT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
