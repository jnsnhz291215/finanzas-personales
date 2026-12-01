/**
 * Origen de una cuenta o tarjeta: 'manual' (la creó el usuario con /savecard, la app o la web) o 'automatico' (la creó el procesamiento de una cartola).
 * Funciones puras, sin base de datos (las usan las migraciones de db.js y db-sqlite.js).
 */

import { nombreAutomatico } from './telegram/cuentas.js';

export const ORIGENES = ['manual', 'automatico'];

const TIPO_CORTO = { cuenta_corriente: 'cuenta_corriente', cuenta_vista: 'cuenta_vista', cuenta_ahorro: 'ahorro', tarjeta_credito: 'credito', tarjeta_debito: 'debito', efectivo: 'efectivo', cuenta_credito: 'credito' };

/**
 * Cómo se decide el origen de una cuenta que ya existía cuando se agregó la columna `origen`: es 'automatico' solo si (1) tiene al menos una cartola
 * importada y (2) su nombre es el que le pone el sistema solo: el de nombreAutomatico («Crédito Valeska ****8263») o «Tarjeta de <titular>». Una cuenta
 * con cartolas pero con un nombre que el usuario eligió queda 'manual' (la adoptó él), y una sin cartolas también.
 */
export function origenInicial(cuenta, { tieneCartolas = false } = {}) {
  if (!tieneCartolas) return 'manual';
  const nombre = String(cuenta?.nombre ?? '').trim().toLowerCase();
  if (!nombre) return 'manual';
  if (/^tarjeta de /.test(nombre)) return 'automatico';
  // El nombre automático se arma con el tipo corto del parser («credito»); las migraciones antiguas usaron el tipo de la tabla, así que valen los dos
  const esperados = new Set([TIPO_CORTO[cuenta.tipo], cuenta.tipo].filter(Boolean).map(tipo => nombreAutomatico({
    tipo, titular: cuenta.titular ?? null, ultimos4: cuenta.ultimos4 ?? null, ultimos4Cuenta: cuenta.ultimos4_cuenta ?? null
  }).toLowerCase()));
  return esperados.has(nombre) ? 'automatico' : 'manual';
}
