/**
 * Dos borrados parciales, con el mismo flujo del borrado total (respaldo previo completo, código de Telegram y una frase de confirmación; si el respaldo falla
 * no se borra nada; al terminar dicen cuántas filas borraron por tabla):
 *
 *  «movimientos»  (frase BORRAR MOVIMIENTOS, /borrarmovimientos): borra los movimientos y lo que depende de ellos: los movimientos en espera, los calces rechazados,
 *                 las cartolas postergadas, las sincronizaciones, los registros de qué mensaje creó cada movimiento, el historial de cambios y la memoria de las
 *                 cartolas ya importadas (archivos_importados y cargos_cartola: sin ellos la misma cartola se puede volver a subir). Se CONSERVAN los pagos por partes,
 *                 las deudas, los ahorros, las cargas y los respaldos de ingreso; lo que apuntaba a un movimiento borrado queda en NULL y los contadores de cuotas se
 *                 recalculan (se descuentan los pagos que se borraron).
 *  «datos»        (frase BORRAR DATOS, /borrardatos): todo lo anterior y además las cargas (con sus archivos), los pagos por partes (compras en cuotas y sus grupos), las
 *                 deudas y abonos, los respaldos de ingreso (con sus archivos) y los ahorros (capturas con sus archivos, saldos y movimientos). Se CONSERVAN las cuentas y
 *                 tarjetas (y sus vínculos y la cuenta principal), alias_ahorro, las preferencias (incluida pago_tarjeta_total), las categorías, las reglas de categoría,
 *                 los gastos fijos, los datos de transferencia y las sesiones.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { rutaRaiz, dentroDe } from './storage.js';
import { crearRespaldo } from './reset.js';
import { enTransaccion } from './transaccion.js';
import { nombreRespaldoBorrado, validarCarpetaStorage, borradoEnCurso } from './borradoTotal.js';
import { describirError } from './telegram/errores.js';

const MOVIMIENTOS = [
  'fijos_pagos',
  'fijos_descartados',
  'calces_rechazados',
  'cartolas_postergadas',
  'sincronizaciones',
  'movimientos_en_espera',
  'mensajes_registro',
  'historial_cambios',
  'cargos_cartola',
  'archivos_importados',
  'movimientos'
];

// Lo que apunta a un movimiento y se conserva: queda en NULL al borrarlos
const REFERENCIAS_A_MOVIMIENTOS = [['abonos', 'movimiento_id'], ['respaldos_ingreso', 'movimiento_id'], ['movimientos_ahorro', 'movimiento_id']];

export const BORRADOS_PARCIALES = {
  movimientos: {
    frase: 'BORRAR MOVIMIENTOS',
    accion: 'borrar_movimientos',
    titulo: 'BORRAR SOLO LOS MOVIMIENTOS',
    tablas: MOVIMIENTOS,
    conserva: 'pagos por partes, deudas, ahorros, cargas, respaldos de ingreso, cuentas y tarjetas'
  },
  datos: {
    frase: 'BORRAR DATOS',
    accion: 'borrar_datos',
    titulo: 'BORRAR LOS DATOS (conservando cuentas y tarjetas)',
    tablas: [
      'movimientos_ahorro', 'saldos_dia', 'saldos_ahorro', 'capturas_ahorro', 'abonos',
      ...MOVIMIENTOS.filter(t => t !== 'movimientos'), 'movimientos',
      'respaldos_ingreso', 'cargas', 'compras_cuotas', 'grupos_cuotas', 'deudas'
    ],
    conserva: 'cuentas, tarjetas y sus vínculos, la cuenta principal, alias de ahorro, preferencias, categorías, reglas de categoría y sesiones'
  }
};

export const esTipoParcial = (tipo) => Object.hasOwn(BORRADOS_PARCIALES, tipo);
export const fraseDeBorradoParcialCorrecta = (tipo, texto) => esTipoParcial(tipo) && typeof texto === 'string' && texto.trim() === BORRADOS_PARCIALES[tipo].frase;

let enCursoParcial = false;
export const borradoParcialEnCurso = () => enCursoParcial;

async function consulta() {
  return (await import('./db.js')).query;
}

const rm = (ruta) => fs.rm(ruta, { recursive: true, force: true });

/** Cuenta los archivos de una carpeta (para decir cuántos se borraron) */
async function contarArchivos(dir) {
  let n = 0;
  let entradas = [];
  try {
    entradas = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entradas) n += e.isDirectory() ? await contarArchivos(path.join(dir, e.name)) : 1;
  return n;
}

/**
 * Borra los archivos de las cargas (los que dicen cargas.archivos), los respaldos de ingreso y las capturas de ahorro. Va DESPUÉS de la transacción: un
 * archivo suelto de más no hace daño, pero uno borrado de menos sí dejaría una fila apuntando a la nada.
 */
async function borrarArchivosDeDatos(rutasDeCargas) {
  const raiz = validarCarpetaStorage(rutaRaiz());
  let borrados = 0;
  let fallidos = 0;
  for (const rel of rutasDeCargas) {
    try {
      const abs = path.resolve(raiz, rel);
      if (!dentroDe(raiz, abs)) continue;
      await fs.rm(abs);
      borrados++;
    } catch (error) {
      if (error.code !== 'ENOENT') fallidos++;
    }
  }
  for (const carpeta of [path.join(raiz, 'respaldos_ingreso'), path.join(raiz, 'finanzas', 'ahorros')]) {
    if (!dentroDe(raiz, carpeta)) continue;
    try {
      borrados += await contarArchivos(carpeta);
      await rm(carpeta);
    } catch {
      fallidos++;
    }
  }
  return { borrados, fallidos };
}

/**
 * Hace el borrado parcial `tipo` ('movimientos' | 'datos'). Devuelve
 *   { tipo, respaldo: { ruta }, tablas: { tabla: filas }, filas, archivos, archivosFallidos, referencias: { 'tabla.columna': n }, cuotasRecalculadas, conserva }
 * Si algo falla antes de borrar lanza con `paso` 'respaldo' (no se borró nada) o 'borrado' (la transacción se deshizo).
 */
export async function borrarParcial(tipo, { origen = 'desconocido' } = {}) {
  if (!esTipoParcial(tipo)) throw Object.assign(new Error('tipo de borrado no válido'), { paso: 'borrado', estado: 400, esValidacion: true });
  if (enCursoParcial || borradoEnCurso()) throw Object.assign(new Error('ya hay un borrado en curso'), { paso: 'borrado', estado: 409, esValidacion: true });
  enCursoParcial = true;
  const registro = (texto) => console.error(`[borrado-parcial] ${texto}`);
  const def = BORRADOS_PARCIALES[tipo];
  try {
    registro(`inicio (${tipo}, origen: ${origen})`);
    validarCarpetaStorage(rutaRaiz());
    const query = await consulta();
    const { motorDB } = await import('./db.js');

    // 1. Respaldo completo (el mismo del borrado total): si falla, no se borra nada
    let respaldo;
    try {
      respaldo = await crearRespaldo('borrado', { nombre: nombreRespaldoBorrado() });
    } catch (error) {
      registro(`falló el respaldo, no se borró nada (${error.codigo ?? error.code ?? error.name})`);
      throw Object.assign(error, { paso: 'respaldo', objeto: 'el respaldo previo al borrado' });
    }

    // Las rutas de los archivos de las cargas, antes de que las filas desaparezcan
    let rutasDeCargas = [];
    if (tipo === 'datos') {
      const [filas] = await query('SELECT archivos FROM cargas WHERE archivos IS NOT NULL');
      for (const f of filas) {
        try {
          for (const a of JSON.parse(f.archivos) ?? []) if (a?.ruta) rutasDeCargas.push(String(a.ruta));
        } catch {
          // un JSON dañado no impide el resto
        }
      }
    }

    // 2. La base de datos, en una transacción
    const tablas = {};
    const referencias = {};
    let cuotasRecalculadas = 0;
    try {
      await enTransaccion(async (q) => {
        if (motorDB === 'sqlite') await q('PRAGMA defer_foreign_keys = ON');
        else await q('SET FOREIGN_KEY_CHECKS = 0');
        try {
          // Cuántos pagos ligados tiene cada compra, para descontarlos del contador
          const { filas: ligados } = await q('SELECT compra_cuota_id, COUNT(*) AS n FROM movimientos WHERE compra_cuota_id IS NOT NULL GROUP BY compra_cuota_id');
          // Lo que se conserva y apuntaba a un movimiento: queda en NULL
          if (tipo === 'movimientos') {
            for (const [tabla, columna] of REFERENCIAS_A_MOVIMIENTOS) {
              const r = await q(`UPDATE ${tabla} SET ${columna} = NULL WHERE ${columna} IS NOT NULL`);
              if (r.cambios) referencias[`${tabla}.${columna}`] = r.cambios;
            }
          }
          for (const t of def.tablas) tablas[t] = (await q(`DELETE FROM ${t}`)).cambios ?? 0;
          // Los contadores de cuotas se recalculan solo si las compras se conservan
          if (tipo === 'movimientos') {
            for (const l of ligados) {
              const { filas } = await q('SELECT total_cuotas, cuotas_pagadas FROM compras_cuotas WHERE id = ?', [l.compra_cuota_id]);
              if (!filas[0]) continue;
              const nuevo = Math.max(0, Number(filas[0].cuotas_pagadas) - Number(l.n));
              await q('UPDATE compras_cuotas SET cuotas_pagadas = ?, terminada = ?, actualizado_en = CURRENT_TIMESTAMP WHERE id = ?', [nuevo, nuevo >= Number(filas[0].total_cuotas) ? 1 : 0, l.compra_cuota_id]);
              cuotasRecalculadas++;
            }
          }
        } finally {
          if (motorDB !== 'sqlite') await q('SET FOREIGN_KEY_CHECKS = 1');
        }
      });
    } catch (error) {
      registro(`falló el borrado de la base, se deshizo (${error.code ?? error.name})`);
      throw Object.assign(error, { paso: 'borrado', objeto: 'los datos' });
    }

    // 3. Los archivos de lo que se borró (solo en «datos»)
    let archivos = { borrados: 0, fallidos: 0 };
    if (tipo === 'datos') {
      try {
        archivos = await borrarArchivosDeDatos(rutasDeCargas);
      } catch {
        archivos = { borrados: 0, fallidos: 1 };
      }
    }

    const resumen = {
      tipo,
      respaldo: { ruta: respaldo.ruta },
      tablas,
      filas: Object.values(tablas).reduce((s, n) => s + n, 0),
      archivos: archivos.borrados,
      archivosFallidos: archivos.fallidos,
      referencias,
      cuotasRecalculadas,
      conserva: def.conserva
    };
    registro(`terminado (${tipo}): ${resumen.filas} filas, ${resumen.archivos} archivos`);
    return resumen;
  } finally {
    enCursoParcial = false;
  }
}

/** El resumen en líneas de texto plano: las filas por tabla */
export function lineasDeResumenParcial(r) {
  const con = Object.entries(r.tablas).filter(([, n]) => n > 0).map(([t, n]) => `${t}: ${n}`);
  const refs = Object.entries(r.referencias ?? {}).map(([k, n]) => `${k}: ${n}`);
  return [
    `Filas borradas: ${r.filas}`,
    ...(con.length > 0 ? [con.join(' · ')] : ['No había nada que borrar.']),
    ...(r.tipo === 'datos' ? [`Archivos borrados: ${r.archivos}${r.archivosFallidos ? ` (no pude borrar ${r.archivosFallidos})` : ''}`] : []),
    ...(refs.length > 0 ? [`Referencias que quedaron en NULL: ${refs.join(' · ')}`] : []),
    ...(r.tipo === 'movimientos' ? [`Contadores de cuotas recalculados: ${r.cuotasRecalculadas}`] : []),
    `Respaldo: ${r.respaldo.ruta}`,
    `Se conservan: ${r.conserva}.`
  ];
}

export function describirFalloParcial(error) {
  const paso = error?.paso ?? 'borrado';
  const d = describirError(error, paso === 'respaldo' ? 'respaldo' : 'borrar_todo', error?.objeto ?? 'los datos', { registrar: true });
  return { paso, causa: d.causa, mensaje: d.plano };
}
