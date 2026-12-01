/**
 * Lectura y registro de cartolas, compartido por la API web (routes/importar.js) y el bot.
 * Las funciones de parseo se movieron desde importar.js sin cambios de lógica.
 * La BD se importa de forma diferida para poder cargar las funciones puras sin base de datos.
 */

import crypto from 'crypto';
import { parse } from 'csv-parse/sync';
import xlsx from 'xlsx';
import pdfParse from 'pdf-parse';
import { resolverTipos } from './tiposMovimiento.js';
import { buscarBanco, normalizar } from './telegram/cuentas.js';

// Parsear CSV
export function parsearCSV(buffer, encoding = 'utf8') {
  const content = buffer.toString(encoding);
  return parse(content, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
    relax_column_count: true
  });
}

// Parsear Excel
export function parsearExcel(buffer) {
  const workbook = xlsx.read(buffer, { type: 'buffer' });
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  return xlsx.utils.sheet_to_json(sheet);
}

// Parsear PDF (básico - extrae texto y busca patrones)
export async function parsearPDF(buffer) {
  const data = await pdfParse(buffer);
  const lineas = data.text.split('\n').filter(l => l.trim());
  
  // Intentar detectar movimientos con patrones comunes
  const movimientos = [];
  const patronFecha = /(\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/;
  const patronMonto = /\$?\s*([\d.,]+)/;
  
  for (let i = 0; i < lineas.length; i++) {
    const linea = lineas[i];
    const matchFecha = linea.match(patronFecha);
    const matchMonto = linea.match(patronMonto);
    
    if (matchFecha && matchMonto) {
      movimientos.push({
        fecha_raw: matchFecha[1],
        descripcion: linea.replace(patronFecha, '').replace(patronMonto, '').trim(),
        monto_raw: matchMonto[1]
      });
    }
  }
  
  return movimientos;
}

// Normalizar fecha
export function normalizarFecha(fechaStr) {
  if (!fechaStr) return null;
  
  // Intentar varios formatos
  const formatos = [
    /(\d{1,2})[-/](\d{1,2})[-/](\d{4})/,  // DD-MM-YYYY o DD/MM/YYYY
    /(\d{1,2})[-/](\d{1,2})[-/](\d{2})/,  // DD-MM-YY o DD/MM/YY
    /(\d{4})[-/](\d{1,2})[-/](\d{1,2})/   // YYYY-MM-DD
  ];
  
  for (const formato of formatos) {
    const match = fechaStr.match(formato);
    if (match) {
      let dia, mes, anio;
      
      if (match[1].length === 4) {
        // YYYY-MM-DD
        anio = match[1];
        mes = match[2].padStart(2, '0');
        dia = match[3].padStart(2, '0');
      } else {
        // DD-MM-YYYY o DD-MM-YY
        dia = match[1].padStart(2, '0');
        mes = match[2].padStart(2, '0');
        anio = match[3];
        
        if (anio.length === 2) {
          anio = parseInt(anio) < 50 ? `20${anio}` : `19${anio}`;
        }
      }
      
      return `${anio}-${mes}-${dia}`;
    }
  }
  
  return null;
}

// Normalizar monto
export function normalizarMonto(montoStr) {
  if (!montoStr) return 0;
  
  const str = montoStr.toString().trim();
  // Eliminar símbolos de moneda y espacios
  const limpio = str.replace(/[$\s]/g, '').replace(/\./g, '').replace(',', '.');
  return parseFloat(limpio) || 0;
}

// Detectar formato automáticamente
export function detectarFormato(datos) {
  if (!datos || datos.length === 0) return null;
  
  const primeraFila = datos[0];
  const columnas = Object.keys(primeraFila).map(k => k.toLowerCase());
  
  // Banco de Chile
  if (columnas.some(c => c.includes('fecha') && c.includes('contable')) ||
      columnas.some(c => c.includes('cargo') || c.includes('abono'))) {
    return {
      banco: 'Banco de Chile',
      mapeo: {
        fecha: columnas.find(c => c.includes('fecha')),
        descripcion: columnas.find(c => c.includes('descripcion') || c.includes('detalle') || c.includes('glosa')),
        cargo: columnas.find(c => c.includes('cargo')),
        abono: columnas.find(c => c.includes('abono'))
      }
    };
  }
  
  // Banco Falabella / CMR
  if (columnas.some(c => c.includes('establecimiento')) ||
      columnas.some(c => c.includes('comercio'))) {
    return {
      banco: 'Banco Falabella',
      mapeo: {
        fecha: columnas.find(c => c.includes('fecha')),
        descripcion: columnas.find(c => c.includes('establecimiento') || c.includes('comercio') || c.includes('descripcion')),
        monto: columnas.find(c => c.includes('monto') || c.includes('importe'))
      }
    };
  }
  
  // Formato genérico
  return {
    banco: 'Genérico',
    mapeo: {
      fecha: columnas.find(c => c.includes('fecha')),
      descripcion: columnas.find(c => c.includes('descripcion') || c.includes('detalle') || c.includes('concepto')),
      monto: columnas.find(c => c.includes('monto') || c.includes('importe') || c.includes('valor')),
      cargo: columnas.find(c => c.includes('cargo') || c.includes('debe')),
      abono: columnas.find(c => c.includes('abono') || c.includes('haber'))
    }
  };
}

// Procesar datos según formato
export function procesarDatos(datos, formato, mapeoCustom = null) {
  const mapeo = mapeoCustom || formato.mapeo;
  const movimientos = [];
  
  for (const fila of datos) {
    let fecha = null;
    let descripcion = '';
    let monto = 0;
    let tipo = 'cargo';
    
    // Extraer fecha
    if (mapeo.fecha) {
      fecha = normalizarFecha(fila[mapeo.fecha]);
    }
    
    // Extraer descripción
    if (mapeo.descripcion) {
      descripcion = fila[mapeo.descripcion] || '';
    }
    
    // Extraer monto y tipo
    if (mapeo.cargo && mapeo.abono) {
      const cargo = normalizarMonto(fila[mapeo.cargo]);
      const abono = normalizarMonto(fila[mapeo.abono]);
      
      if (cargo > 0) {
        monto = cargo;
        tipo = 'cargo';
      } else if (abono > 0) {
        monto = abono;
        tipo = 'abono';
      }
    } else if (mapeo.monto) {
      monto = Math.abs(normalizarMonto(fila[mapeo.monto]));
      
      // Detectar si es cargo o abono por el signo o columnas adicionales
      if (fila[mapeo.monto] && fila[mapeo.monto].toString().includes('-')) {
        tipo = 'cargo';
      } else {
        tipo = 'abono';
      }
    }
    
    if (fecha && descripcion && monto > 0) {
      movimientos.push({
        fecha,
        descripcion: descripcion.trim(),
        monto,
        tipo
      });
    }
  }
  
  return movimientos;
}

// ---------------------------------------------------------------------------
// Análisis y registro
// ---------------------------------------------------------------------------

/** Hash sha256 de un buffer (igual al del archivo en disco) */
export function calcularHashBuffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

/**
 * Lee una cartola según su extensión. Devuelve { datos, esManual }; los PDF siempre requieren
 * revisión manual. Lanza si el archivo no se puede leer.
 */
export async function leerCartola(buffer, ext) {
  let datos = [];
  let esManual = false;

  if (ext === '.csv') {
    try {
      datos = parsearCSV(buffer);
    } catch (e) {
      // Intentar con otra codificación
      datos = parsearCSV(buffer, 'latin1');
    }
  } else if (['.xlsx', '.xls'].includes(ext)) {
    datos = parsearExcel(buffer);
  } else if (ext === '.pdf') {
    datos = await parsearPDF(buffer);
    esManual = true;
  }

  return { datos, esManual };
}

/** Lee la cartola y detecta formato y movimientos: { formato, movimientos, esManual, datos } */
export async function analizarCartola(buffer, ext) {
  const { datos, esManual } = await leerCartola(buffer, ext);
  const formato = datos.length > 0 ? detectarFormato(datos) : null;
  const movimientos = formato && !esManual ? procesarDatos(datos, formato) : [];
  // Solo los últimos 4 dígitos de tarjeta o cuenta que aparezcan (para reconocer la cuenta)
  const ultimos4 = buscarUltimos4(textoInicialArchivo(buffer, ext));
  return { formato, movimientos, esManual, datos, ultimos4 };
}

/** Fecha de importación de una cartola con ese hash, o null si no se ha importado */
export async function cartolaYaImportada(hash) {
  const { query } = await import('./db.js');
  const [existentes] = await query('SELECT * FROM archivos_importados WHERE hash_archivo = ?', [hash]);
  return existentes.length > 0 ? existentes[0] : null;
}

/** Fecha (YYYY-MM-DD) del último movimiento de una cartola: el mes al que pertenece su archivo */
export function fechaFinDeMovimientos(movimientos) {
  const fechas = (movimientos ?? []).map(m => String(m.fecha).slice(0, 10)).filter(Boolean).sort();
  return fechas[fechas.length - 1] ?? null;
}

/** Clave con la que se reconoce el mismo movimiento en dos cartolas: fecha, tipo, monto y descripción normalizada */
export function claveMovimiento(m) {
  const descripcion = String(m.descripcion ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  return `${String(m.fecha).slice(0, 10)}|${m.tipo}|${Math.round(Number(m.monto))}|${descripcion}`;
}

/**
 * Separa los movimientos que ya existen. Cuenta repeticiones: si la cuenta tiene 1 compra igual y la cartola trae 2,
 * se importa 1 (la segunda es otra compra real); si no hay ninguna, se importan las 2.
 * Devuelve { nuevos, duplicados }.
 */
export function separarDuplicados(movimientos, existentes) {
  const disponibles = new Map();
  for (const e of existentes) {
    const k = claveMovimiento(e);
    disponibles.set(k, (disponibles.get(k) ?? 0) + 1);
  }
  const nuevos = [];
  let duplicados = 0;
  for (const m of movimientos) {
    const k = claveMovimiento(m);
    const n = disponibles.get(k) ?? 0;
    if (n > 0) {
      disponibles.set(k, n - 1);
      duplicados++;
    } else {
      nuevos.push(m);
    }
  }
  return { nuevos, duplicados };
}

/**
 * Registra los movimientos de una cartola (con la autocategorización por reglas) y el archivo
 * importado. `archivo` es la ruta relativa a la raíz del almacenamiento.
 * Devuelve { importados, registrados: [{ id, fecha, descripcion, monto, tipo }] }.
 */
export async function registrarImportacion({ archivo, hash, cuentaId, movimientos: todos, resumen = null, sinVencer = false, cuotas = true, vencimiento = null, facturacion = null, datosCuenta = null }) {
  const { query } = await import('./db.js');
  const path = (await import('path')).default;
  const { tipoMovimientoDeCartola } = await import('./reglasCartola.js');
  // En una tarjeta de crédito los abonos y pagos son pagos a la tarjeta, no ingresos
  const [cuentas] = await query('SELECT id, nombre, nombre_mostrar, titular, tipo FROM cuentas WHERE id = ?', [cuentaId]);
  const cuenta = cuentas[0] ?? null;

  // Dos cartolas que se traslapan (por ejemplo el mismo mes en dos envíos) no duplican cargos: los que ya están
  // en la cuenta (misma fecha, monto, tipo y descripción) se descartan
  let movimientos = todos;
  let duplicados = 0;
  if (todos.length > 0) {
    const fechas = todos.map(m => String(m.fecha).slice(0, 10)).sort();
    const [existentes] = await query(
      'SELECT fecha, descripcion, monto, tipo FROM movimientos WHERE cuenta_id = ? AND fecha >= ? AND fecha <= ?',
      [cuentaId, fechas[0], fechas[fechas.length - 1]]
    );
    ({ nuevos: movimientos, duplicados } = separarDuplicados(todos, existentes));
  }

  // Aplicar autocategorización a los movimientos
  const [reglas] = await query('SELECT * FROM reglas_categoria WHERE activa = true');

  const registrados = [];
  for (const mov of movimientos) {
    // Buscar categoría automática
    let categoria_id = null;
    const descripcionLower = mov.descripcion.toLowerCase();

    for (const regla of reglas) {
      if (descripcionLower.includes(regla.texto_buscar.toLowerCase())) {
        categoria_id = regla.categoria_id;
        break;
      }
    }

    const [insercion] = await query(
      `INSERT INTO movimientos (cuenta_id, fecha, descripcion, monto, tipo, tipo_movimiento, categoria_id, importado_de)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      // abono -> ingreso, cargo -> compra
      [cuentaId, mov.fecha, mov.descripcion, mov.monto, mov.tipo, tipoMovimientoDeCartola({ tipo: mov.tipo, cuentaTipo: cuenta?.tipo }), categoria_id, archivo]
    );
    registrados.push({
      id: insercion.insertId, fecha: mov.fecha, descripcion: mov.descripcion, monto: mov.monto, tipo: mov.tipo, cuota: mov.cuota ?? null,
      tipo_movimiento: tipoMovimientoDeCartola({ tipo: mov.tipo, cuentaTipo: cuenta?.tipo })
    });
  }

  // Período que cubre la cartola (de todo lo que traía, no solo de lo que se importó)
  const base = resumen?.movimientosLeidos ?? todos;
  const fechasCartola = base.map(m => String(m.fecha).slice(0, 10)).sort();
  const periodo = { desde: fechasCartola[0] ?? null, hasta: fechasCartola[fechasCartola.length - 1] ?? null };

  // Registrar archivo importado
  const [registro] = await query(
    `INSERT INTO archivos_importados
       (nombre_archivo, hash_archivo, cuenta_id, cantidad_movimientos, ruta_archivo, periodo_desde, periodo_hasta, cargos_leidos, marcados_mios, ignorados, vencimiento, facturacion,
        cupo_total, cupo_utilizado, cupo_disponible, total_facturado, titular, minimo_pagar, datos_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      path.basename(archivo), hash, cuentaId, registrados.length, archivo,
      periodo.desde, periodo.hasta, resumen?.cargosLeidos ?? null, resumen?.marcadosMios ?? null, resumen?.ignorados ?? null,
      /^\d{4}-\d{2}-\d{2}$/.test(String(vencimiento ?? '')) ? vencimiento : null, /^\d{4}-\d{2}-\d{2}$/.test(String(facturacion ?? '')) ? facturacion : null,
      datosCuenta?.cupoTotal ?? null, datosCuenta?.cupoUtilizado ?? null, datosCuenta?.cupoDisponible ?? null, datosCuenta?.montoFacturado ?? null,
      datosCuenta?.titular ? String(datosCuenta.titular).slice(0, 150) : null, datosCuenta?.montoMinimo ?? null, VERSION_LECTURA_DE_CUENTA
    ]
  );

  // Un respaldo de ingreso (liquidación, captura del abono) que estaba esperando esta cartola se liga al abono que calce; no se crea nada nuevo
  await (await import('./respaldosIngreso.js')).ligarConMovimientos(registrados.filter(r => r.tipo_movimiento !== 'pago_tarjeta'));
  // Las compras en cuotas de una tarjeta de crédito son pagos por partes (una sola fila por compra, aunque salga en varias cartolas)
  if (cuotas && cuenta?.tipo === 'tarjeta_credito') {
    try {
      await (await import('./cuotasDeCartola.js')).registrarCuotasDeCartola({ cuenta, movimientos: registrados, sinVencer });
    } catch (error) {
      console.error('Error al registrar las cuotas de la cartola:', error.code ?? error.name);
    }
  }
  try {
    await (await import('./traspasos.js')).detectarTraspasos();
  } catch (error) {
    console.error('Error al buscar traspasos:', error.code ?? error.name);
  }
  // La cuenta de crédito de la tarjeta (cupo, saldo y fechas de la cartola más reciente): se crea y se vincula si la tarjeta no tiene cuenta
  if (cuenta?.tipo === 'tarjeta_credito') {
    try {
      await (await import('./cuentaDeCredito.js')).sincronizarCuentaDeCredito(cuentaId);
    } catch (error) {
      console.error('Error al sincronizar la cuenta de crédito:', error.code ?? error.name);
    }
  }
  // Si una glosa ya se repite en 3 o más meses, se propone como gasto fijo (la pregunta queda en /pendientes y en la app). Sin esperar.
  import('./gastosFijos.js').then(async g => { await g.proponerGastosFijos(); await g.proponerPagosDePersona(); }).catch(error => console.error('Error al proponer gastos fijos:', error.code ?? error.name));

  return { importados: registrados.length, registrados, archivoId: registro.insertId, duplicados };
}

// ---------------------------------------------------------------------------
// PDF: reglas sobre el texto y, si no alcanzan, interpretación con Gemini
// ---------------------------------------------------------------------------

/** Texto completo de un PDF (vacío si no tiene texto, por ejemplo un escaneo) */
export async function extraerTextoPDF(buffer) {
  const data = await pdfParse(buffer);
  return String(data.text ?? '');
}

const PALABRAS_ABONO = /\b(abono|dep[oó]sito|sueldo|remuneraci|devoluci|reembolso|transferencia\s+(?:de|desde|recibida)|pago\s+recibido)/i;
const PALABRAS_CARGO = /\b(cargo|compra|pago|giro|comisi[oó]n|retiro|impuesto|transferencia\s+(?:a|hacia|enviada)|avance)/i;

/**
 * Movimientos a partir del texto de un PDF con reglas. Solo se aceptan líneas con una fecha y
 * exactamente un monto (si hay dos, probablemente uno es el saldo y es ambiguo). El tipo sale
 * del signo del monto o de palabras como "abono" o "compra".
 * @returns {{ movimientos: Array, lineasCandidatas: number, sinTipo: number }}
 */
/**
 * Fila de un estado de cuenta de tarjeta de crédito, como la entrega el texto del PDF:
 *   <LUGAR><dd/mm/aaaa><código> <DESCRIPCIÓN> [TASA INT. x,xx%] $ <monto operación> $ <monto total><NN>/<TT> $ <valor cuota>
 * El código de operación va pegado a la fecha y el número de cuota (NN/TT) va pegado al segundo monto, por eso el parser
 * genérico (una fecha y un solo monto) la saltaba. Devuelve { fecha, descripcion, monto, tipo: 'cargo', cuota } o null.
 * `monto` es el valor de la cuota (lo que se cobra ese mes); `cuota` = { actual, total, valorCuota, montoOperacion, tasa }.
 * Una fila 01/01 es una compra a una sola cuota: sin `cuota`.
 */
const FILA_TARJETA = /(?<!\d)(\d{2})[/-](\d{2})[/-](\d{2,18})\s+(.+?)\s+\$\s*(-?\d{1,3}(?:\.\d{3})*)\s*\$\s*(-?\d{1,3}(?:\.\d{3})*)(\d{2})\/(\d{2})\s*\$\s*(-?\d{1,3}(?:\.\d{3})*)\s*$/;

/** ¿La fecha YYYY-MM-DD existe y tiene un año entre 2000 y el año actual + 1? */
export function fechaPlausible(fecha, anioActual = new Date().getFullYear()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fecha ?? ''));
  if (!m) return false;
  const [anio, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (anio < 2000 || anio > anioActual + 1 || mes < 1 || mes > 12 || dia < 1 || dia > 31) return false;
  const d = new Date(Date.UTC(anio, mes - 1, dia));
  return d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

/**
 * La fecha de una fila de tarjeta viene como dd/mm/aa o dd/mm/aaaa y el código de la operación pegado justo después
 * ("02/09/26" + "0212345678" = "02/09/260212345678"). `resto` son los dígitos que siguen a "dd/mm/". Se prueba con un año de 4 dígitos y,
 * si no queda entre 2000 y el año actual + 1, con uno de 2; el largo de lo pegado ayuda a elegir (2 + 10 de código = 12, 4 + 10 = 14).
 * Devuelve YYYY-MM-DD o null si ninguna de las dos lecturas es una fecha razonable.
 */
export function fechaDeFilaTarjeta(dia, mes, resto, anioActual = new Date().getFullYear()) {
  const con4 = `${resto.slice(0, 4)}-${mes}-${dia}`;
  const con2 = `20${resto.slice(0, 2)}-${mes}-${dia}`;
  const ok4 = resto.length >= 4 && fechaPlausible(con4, anioActual);
  const ok2 = fechaPlausible(con2, anioActual);
  if (ok4 && ok2) {
    // Las dos sirven: el largo de lo pegado decide (12 = año de 2 dígitos + código de 10; 14 = año de 4 + código de 10)
    if (resto.length === 12) return con2;
    return con4;
  }
  if (ok4) return con4;
  if (ok2) return con2;
  return null;
}

/**
 * `fechaRespaldo`: fecha que se usa (la del período de la cartola) cuando la de la fila no es una fecha razonable; sin ella, esa fila se descarta.
 */
export function parsearFilaTarjeta(linea, { fechaRespaldo = null, anioActual = new Date().getFullYear() } = {}) {
  const m = FILA_TARJETA.exec(String(linea));
  if (!m) return null;
  const fecha = fechaDeFilaTarjeta(m[1], m[2], m[3], anioActual) ?? (fechaPlausible(fechaRespaldo, anioActual) ? fechaRespaldo : null);
  const [, , , , descripcionCruda, textoOperacion, , textoActual, textoTotal, textoCuota] = m;
  const actual = Number(textoActual);
  const total = Number(textoTotal);
  // Un monto negativo (por ejemplo "MONTO CANCELADO") es un abono
  const abono = textoCuota.startsWith('-');
  const valorCuota = Math.abs(normalizarMonto(textoCuota.replace('-', '')));
  const montoOperacion = Math.abs(normalizarMonto(textoOperacion.replace('-', '')));
  const descripcion = descripcionCruda.replace(/\s+/g, ' ').trim();
  // Cuota 00/NN: la compra se hizo pero todavía no se cobra ninguna cuota; no es un cargo de este mes
  if (!fecha || !(valorCuota > 0) || !descripcion || !(total >= 1) || actual < 1 || actual > total) return null;

  const tasa = /\bTASA\s+INT\.?\s*([\d.,]+)\s*%/i.exec(descripcion)?.[1] ?? null;
  const movimiento = { fecha, descripcion, monto: valorCuota, tipo: abono ? 'abono' : 'cargo' };
  if (total >= 2 && !abono) {
    movimiento.descripcion = `${descripcion} ${String(actual).padStart(2, '0')}/${String(total).padStart(2, '0')}`;
    movimiento.cuota = { actual, total, valorCuota, montoOperacion, tasa };
  }
  return movimiento;
}

/**
 * Fecha del período de una cartola de tarjeta ("PERÍODO ... 02/09/26 ... 17/09/26"): la última fecha razonable de las líneas que
 * hablan de período o de facturación. Sirve de respaldo para una fila cuya fecha no se pudo leer. null si no la encuentra.
 */
export function fechaDePeriodoEnTexto(texto, anioActual = new Date().getFullYear()) {
  let ultima = null;
  for (const linea of String(texto).split('\n')) {
    if (!/per[ií]odo|factura|vencimiento|emisi[oó]n|estado\s+de\s+cuenta/i.test(linea) || FILA_TARJETA.test(linea)) continue;
    for (const m of linea.matchAll(/(?<!\d)(\d{2})[/-](\d{2})[/-](\d{4}|\d{2})(?!\d)/g)) {
      const fecha = `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2]}-${m[1]}`;
      if (fechaPlausible(fecha, anioActual) && (!ultima || fecha > ultima)) ultima = fecha;
    }
  }
  return ultima;
}

/**
 * Fechas de un estado de cuenta de tarjeta: { vencimiento, facturacion } en AAAA-MM-DD (null la que no encuentra). Busca en las líneas que hablan de
 * vencimiento o de pago, y de facturación, cierre o emisión; acepta el año con 2 o 4 dígitos y la fecha en la misma línea o en la siguiente.
 */
export function fechasDeFacturacion(texto, anioActual = new Date().getFullYear()) {
  const lineas = String(texto ?? '').split('\n');
  const fechaDe = (i) => {
    for (const linea of [lineas[i], lineas[i + 1]]) {
      const m = /(?<!\d)(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?!\d)/.exec(linea ?? '');
      if (!m) continue;
      const fecha = `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      if (fechaPlausible(fecha, anioActual)) return fecha;
    }
    return null;
  };
  let vencimiento = null;
  let facturacion = null;
  lineas.forEach((linea, i) => {
    if (!vencimiento && /vencimiento|vence\b|pagar\s+hasta|fecha\s+de\s+pago/i.test(linea)) vencimiento = fechaDe(i);
    if (!facturacion && /fecha\s+estado\s+de\s+cuenta|facturaci[oó]n|fecha\s+de\s+cierre|fecha\s+de\s+emisi[oó]n|facturado\s+al/i.test(linea)) facturacion = fechaDe(i);
  });
  return { vencimiento, facturacion };
}

/**
 * Los datos de la cuenta de crédito que trae un estado de cuenta de tarjeta, con el formato de Banco de Chile (el texto del PDF; sirve igual con pdftotext -layout):
 *   NOMBRE DEL TITULAR / FECHA ESTADO DE CUENTA / la fila «CUPO TOTAL $ total $ utilizado $ disponible» (no «CUPO TOTAL AVANCE EN EFECTIVO») /
 *   PERÍODO FACTURADO desde hasta / PAGAR HASTA fecha / «MONTO TOTAL FACTURADO A PAGAR» (el valor está en la misma línea o en la siguiente) / «MONTO MÍNIMO A PAGAR».
 * Devuelve { titular, cupoTotal, cupoUtilizado, cupoDisponible, montoFacturado, montoMinimo, fechaEstadoCuenta, periodoDesde, periodoHasta, vencimiento } (null lo que no encuentra).
 *  - El monto facturado es SIEMPRE el de «MONTO TOTAL FACTURADO A PAGAR». Nunca el de «MONTO FACTURADO A PAGAR (PERÍODO ANTERIOR)», ni el pagado, ni sumas parciales: si
 *    no se puede leer queda null (no se inventa un monto).
 *  - Si el estado no tiene esas etiquetas, se prueban las de otros formatos (cupo utilizado, cupo disponible, total a pagar), siempre con un monto que lleve «$».
 * Nunca devuelve un número de cuenta ni de tarjeta.
 */
/** La versión del lector de los datos de la cuenta: las cartolas ya leídas con una anterior se vuelven a leer en «Corregir datos de cartolas» */
export const VERSION_LECTURA_DE_CUENTA = 2;

export function datosDeCuentaCredito(texto, anioActual = new Date().getFullYear()) {
  const lineas = String(texto ?? '').split('\n');
  const norm = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  // Los montos van con «$» (con o sin espacio, y pueden venir pegados: «$ 2.295.717$ 724.283»); una fecha no es un monto
  const montosDe = (linea, desde = 0) => [...String(linea ?? '').slice(desde).matchAll(/\$\s*(-?\d{1,3}(?:\.\d{3})*)(?!\d)/g)].map(m => Number(m[1].replace(/\./g, ''))).filter(Number.isFinite);
  const fechasDe = (linea) => [...String(linea ?? '').matchAll(/(?<!\d)(\d{1,2})[/-](\d{1,2})[/-](20\d{2}|\d{2}(?!\d))/g)]
    .map(m => `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`).filter(f => fechaPlausible(f, anioActual));
  const resultado = {
    titular: null, cupoTotal: null, cupoUtilizado: null, cupoDisponible: null, montoFacturado: null, montoMinimo: null,
    fechaEstadoCuenta: null, periodoDesde: null, periodoHasta: null, vencimiento: null
  };

  // El valor de una etiqueta: el primer monto después de ella en la misma línea o, si no hay, en la línea siguiente
  const valorDe = (i, indiceEtiqueta, { permitirCero = false } = {}) => {
    for (const [linea, desde] of [[lineas[i], indiceEtiqueta], [lineas[i + 1], 0]]) {
      const v = montosDe(linea, desde).find(n => (permitirCero ? n >= 0 : n > 0));
      if (v !== undefined) return v;
    }
    return null;
  };
  const buscar = (re, { excluir = null } = {}) => {
    for (let i = 0; i < lineas.length; i++) {
      const n = norm(lineas[i]);
      const m = re.exec(n);
      if (!m || (excluir && excluir.test(n))) continue;
      return { i, fin: m.index + m[0].length };
    }
    return null;
  };

  // Fechas
  const estado = buscar(/fecha\s*estado\s*de\s*cuenta/);
  if (estado) resultado.fechaEstadoCuenta = fechasDe(lineas[estado.i])[0] ?? fechasDe(lineas[estado.i + 1])[0] ?? null;
  const periodo = buscar(/per[ií]odo\s*facturado/);
  if (periodo) {
    const f = fechasDe(lineas[periodo.i]).length >= 2 ? fechasDe(lineas[periodo.i]) : fechasDe(lineas[periodo.i + 1]);
    if (f.length >= 2) [resultado.periodoDesde, resultado.periodoHasta] = f;
  }
  const hasta = buscar(/pagar\s*hasta/);
  if (hasta) resultado.vencimiento = fechasDe(lineas[hasta.i])[0] ?? fechasDe(lineas[hasta.i + 1])[0] ?? null;

  // El cupo: la fila que empieza con «CUPO TOTAL» (no «CUPO TOTAL AVANCE») trae total, utilizado y disponible, en ese orden
  for (let i = 0; i < lineas.length && resultado.cupoTotal === null; i++) {
    if (!/^\s*cupo\s*total(?!\s*avance)/.test(norm(lineas[i]))) continue;
    let montos = montosDe(lineas[i]);
    if (montos.length < 3) montos = montosDe(lineas[i + 1]);
    if (montos.length >= 3) [resultado.cupoTotal, resultado.cupoUtilizado, resultado.cupoDisponible] = montos;
  }
  // Otros formatos: cada cupo con su propia etiqueta
  if (resultado.cupoTotal === null) {
    const etiquetas = { cupoTotal: /cupo\s*total(?!\s*avance)|limite\s*de\s*credito|cupo\s*aprobado/, cupoUtilizado: /cupo\s*utilizado|cupo\s*usado/, cupoDisponible: /cupo\s*disponible/ };
    for (const [clave, re] of Object.entries(etiquetas)) {
      const b = buscar(re);
      if (b) resultado[clave] = valorDe(b.i, b.fin, { permitirCero: clave !== 'cupoTotal' });
    }
  }

  // El monto facturado: «MONTO TOTAL FACTURADO A PAGAR». Las líneas del período anterior y el mínimo no cuentan.
  const total = buscar(/monto\s*total\s*facturado\s*a\s*pagar/, { excluir: /anterior/ })
    ?? buscar(/total\s*facturado|total\s*a\s*pagar/, { excluir: /anterior|minimo|pagado/ });
  if (total) resultado.montoFacturado = valorDe(total.i, total.fin);
  const minimo = buscar(/monto\s*minimo\s*a\s*pagar|pago\s*minimo/);
  if (minimo) resultado.montoMinimo = valorDe(minimo.i, minimo.fin);

  // El titular: «NOMBRE DEL TITULAR  VALESKA ...» (u otras formas), solo letras
  const NOMBRE = /^\s*(?:nombre\s+del\s+titular\s*:?\s*|(?:titular(?:\s+de\s+la\s+tarjeta)?|nombre|se[ñn]or(?:\(a\)|a)?|sr\.?\(?a?\)?\.?)\s*:?\s+)([A-Za-zÁÉÍÓÚÜÑáéíóúüñ' ]{5,80})\s*$/i;
  for (const linea of lineas) {
    const m = NOMBRE.exec(linea);
    if (!m) continue;
    const nombre = m[1].replace(/\s+/g, ' ').trim();
    if (nombre.split(' ').length >= 2 && !/banco|tarjeta|cuenta|cartola|estado|credito|titular/i.test(norm(nombre))) {
      resultado.titular = nombre;
      break;
    }
  }
  return resultado;
}

/**
 * Lo que se lee del texto de un estado de cuenta de tarjeta: { vencimiento, facturacion, datosCuenta }. La fecha de facturación es la de «FECHA ESTADO DE CUENTA» y el
 * vencimiento la de «PAGAR HASTA» cuando el estado las trae; si no, las de fechasDeFacturacion (otros formatos).
 */
export function datosDeEstado(texto) {
  const fechas = fechasDeFacturacion(texto);
  const datosCuenta = datosDeCuentaCredito(texto);
  return {
    vencimiento: datosCuenta.vencimiento ?? fechas.vencimiento,
    facturacion: datosCuenta.fechaEstadoCuenta ?? fechas.facturacion,
    datosCuenta
  };
}

/** El monto de «MONTO TOTAL FACTURADO A PAGAR» de un estado de cuenta (null si no se puede leer: no se inventa) */
export const montoTotalFacturadoDeEstado = (texto) => datosDeCuentaCredito(texto).montoFacturado;

/** ¿El texto es el de un estado de cuenta de tarjeta de crédito? Filas con cuota NN/TT y tasa, o sus encabezados típicos */
export function esTextoDeEstadoTarjeta(texto, filasTarjeta = 0) {
  if (filasTarjeta > 0) return true;
  const t = String(texto);
  return /tasa\s+int/i.test(t) && /\d{2}\/\d{2}\s*\$/.test(t) ||
    /(?:pago\s+m[ií]nimo|cupo\s+(?:utilizado|total|disponible)|monto\s+(?:total\s+)?facturado)/i.test(t) && /tarjeta/i.test(t);
}

export function movimientosDesdeTextoPDF(texto, { anioActual = new Date().getFullYear() } = {}) {
  const movimientos = [];
  let lineasCandidatas = 0;
  let sinTipo = 0;
  let filasTarjeta = 0;
  // Una fila de tarjeta sin fecha legible usa la del período de la cartola (o, si no se encuentra, la última fecha legible de sus filas)
  const respaldoPeriodo = fechaDePeriodoEnTexto(texto, anioActual);
  const sinFecha = [];

  const patronFecha = /(\d{1,2}[-/]\d{1,2}[-/]\d{2,4})/;
  const patronMonto = /([-+(]?)\s*\$?\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d{4,})\)?(\s*-)?/g;

  for (const linea of String(texto).split('\n')) {
    // Estado de cuenta de tarjeta: la fila trae la cuota y varios montos
    const fila = parsearFilaTarjeta(linea, { fechaRespaldo: respaldoPeriodo, anioActual });
    if (fila) {
      lineasCandidatas++;
      filasTarjeta++;
      movimientos.push(fila);
      continue;
    }
    // Una fila de tarjeta cuya fecha no se pudo leer y sin período: se resuelve al final con las demás filas
    if (!respaldoPeriodo) {
      const sinRespaldo = parsearFilaTarjeta(linea, { fechaRespaldo: '2000-01-01', anioActual });
      if (sinRespaldo && sinRespaldo.fecha === '2000-01-01') {
        lineasCandidatas++;
        filasTarjeta++;
        sinFecha.push(sinRespaldo);
        movimientos.push(sinRespaldo);
        continue;
      }
    }

    const matchFecha = linea.match(patronFecha);
    if (!matchFecha) continue;

    const resto = linea.replace(matchFecha[0], ' ');
    const montos = [...resto.matchAll(patronMonto)];
    if (montos.length === 0) continue;
    lineasCandidatas++;
    if (montos.length !== 1) continue; // ambiguo (monto y saldo)

    const [textoMonto, signoPrevio, numero, signoFinal] = montos[0];
    const monto = Math.abs(normalizarMonto(numero));
    const fecha = normalizarFecha(matchFecha[1]);
    const descripcion = resto.replace(textoMonto, ' ').replace(/\s+/g, ' ').trim();
    if (!fecha || !fechaPlausible(fecha, anioActual) || !(monto > 0) || !descripcion) continue;

    let tipo = null;
    if (signoPrevio === '-' || signoPrevio === '(' || signoFinal) tipo = 'cargo';
    else if (signoPrevio === '+') tipo = 'abono';
    else if (PALABRAS_ABONO.test(descripcion)) tipo = 'abono';
    else if (PALABRAS_CARGO.test(descripcion)) tipo = 'cargo';

    if (!tipo) {
      sinTipo++;
      continue;
    }
    movimientos.push({ fecha, descripcion, monto, tipo });
  }

  if (sinFecha.length > 0) {
    const legibles = movimientos.filter(m => !sinFecha.includes(m)).map(m => m.fecha).sort();
    const ultima = legibles[legibles.length - 1] ?? null;
    for (const m of sinFecha) m.fecha = ultima;
    // Sin ninguna fecha legible en toda la cartola esas filas no se pueden ubicar: se descartan
    if (!ultima) for (const m of sinFecha) movimientos.splice(movimientos.indexOf(m), 1);
  }

  return { movimientos, lineasCandidatas, sinTipo, filasTarjeta, esEstadoTarjeta: esTextoDeEstadoTarjeta(texto, filasTarjeta) };
}

/**
 * Enmascara números de cuenta y RUT antes de mandar texto a un servicio externo. Los montos
 * (con puntos de miles) y las fechas se conservan.
 */
export function enmascararTextoCartola(texto) {
  return String(texto)
    .replace(/\b\d{1,2}(?:\.\d{3}){2}-[\dkK]\b/g, '[rut]')
    .replace(/\b\d{7,8}-[\dkK]\b/g, '[rut]')
    .replace(/\b(rut|r\.u\.t\.?)\s*:?\s*[\d.\-kK]+/gi, '$1 [rut]')
    .replace(/\b(cuenta|cta\.?|n[°ºo]\.?|n[uú]mero)(\s+(?:corriente|vista|rut|ahorro|de))?\s*:?\s*\d[\d\- ]{5,}\d/gi, '$1$2 [cuenta]')
    .replace(/\d(?:[ -]?\d){12,18}/g, '[número]')
    .replace(/\d{9,}/g, '[cuenta]');
}

/**
 * El texto de una cartola para el log de PM2: sin RUT, correos ni números de cuenta o de tarjeta completos (también los que traen X: «XXXX XXX2 0320 8263»).
 * Solo se deja a la vista el final (····8263) para poder reconocer de qué tarjeta es.
 */
export function enmascararParaLog(texto) {
  return enmascararTextoCartola(String(texto ?? ''))
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[correo]')
    .replace(/\b(?:[Xx*•\d]{4}[ -]?){2,3}[Xx*•\d]{0,4}(\d{4})\b/g, '[tarjeta ····$1]')
    .replace(/\b\d{9,}\b/g, '[número]');
}

function fechaISOValida(texto) {
  if (typeof texto !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false;
  const [a, m, d] = texto.split('-').map(Number);
  const f = new Date(Date.UTC(a, m - 1, d));
  return f.getUTCFullYear() === a && f.getUTCMonth() === m - 1 && f.getUTCDate() === d;
}

/**
 * Valida movimientos devueltos por una IA contra el texto original: fecha real, monto entero
 * positivo, tipo cargo/abono y, para evitar datos inventados, el monto debe aparecer en el texto.
 * Descarta los que no cumplen; devuelve { movimientos, descartados }.
 */
export function validarMovimientosIA(lista, textoOriginal) {
  const digitos = String(textoOriginal).replace(/[^\d]/g, '');
  const movimientos = [];
  let descartados = 0;

  for (const m of Array.isArray(lista) ? lista : []) {
    const monto = typeof m?.monto === 'number' ? Math.round(m.monto) : NaN;
    const descripcion = typeof m?.descripcion === 'string' ? m.descripcion.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    const valido =
      fechaISOValida(m?.fecha) && Number.isFinite(monto) && monto > 0 && descripcion &&
      (m.tipo === 'cargo' || m.tipo === 'abono') && digitos.includes(String(monto));
    if (valido) movimientos.push({ fecha: m.fecha, descripcion, monto, tipo: m.tipo });
    else descartados++;
  }
  return { movimientos, descartados };
}

const MIN_MOVIMIENTOS_REGLAS = 3;
// Un PDF con menos de este largo de texto (sin contar espacios) se considera escaneado
const MIN_CARACTERES_TEXTO_PDF = 50;

/** ¿El texto extraído de un PDF es tan corto que probablemente es una imagen escaneada? */
export function pdfSinTexto(texto) {
  return String(texto ?? '').replace(/\s/g, '').length < MIN_CARACTERES_TEXTO_PDF;
}

/**
 * Analiza un PDF de cartola. Primero con reglas; si no alcanzan (menos de 3 movimientos o alguna
 * línea sin tipo claro) y se entrega `interpretarConIA`, manda a esa función SOLO el texto ya
 * enmascarado. Devuelve { movimientos, origen: 'reglas' | 'ia' | null, legible }.
 * `legible` es false si el PDF no tiene texto extraíble; en ese caso `escaneado` es true cuando
 * el PDF se leyó pero casi no trae texto (una imagen escaneada).
 */
export async function analizarPDF(buffer, { interpretarConIA = null } = {}) {
  let texto = '';
  try {
    texto = await extraerTextoPDF(buffer);
  } catch (error) {
    return { movimientos: [], origen: null, legible: false, escaneado: false, banco: null, ultimos4: [], diagnostico: { extractor: 'pdf-parse', lineas: [], fallo: String(error?.message ?? 'no se pudo extraer el texto').slice(0, 120) } };
  }
  const lineasDeLog = () => enmascararParaLog(texto).split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 30);
  if (pdfSinTexto(texto)) return { movimientos: [], origen: null, legible: false, escaneado: true, banco: null, ultimos4: [], diagnostico: { extractor: 'pdf-parse', lineas: lineasDeLog() } };

  // Banco o institución que aparece primero en el texto (sirve para sugerir la cuenta)
  const banco = buscarBanco(normalizar(texto))?.nombre ?? null;
  // Últimos 4 dígitos de tarjeta o cuenta del encabezado (nunca el número completo)
  const ultimos4 = buscarUltimos4(texto);

  const reglas = movimientosDesdeTextoPDF(texto);
  // En un estado de cuenta de tarjeta las líneas sin tipo son encabezados con fechas (el período), no movimientos
  if (reglas.movimientos.length >= MIN_MOVIMIENTOS_REGLAS && (reglas.sinTipo === 0 || reglas.filasTarjeta > 0)) {
    return { movimientos: reglas.movimientos, origen: 'reglas', legible: true, banco, ultimos4, esEstadoTarjeta: reglas.esEstadoTarjeta, ...datosDeEstado(texto) };
  }

  const ia = { intentada: false, fallo: null, devolvio: null };
  if (interpretarConIA) {
    ia.intentada = true;
    const lista = await interpretarConIA(enmascararTextoCartola(texto), (fallo) => { ia.fallo = fallo; });
    ia.devolvio = Array.isArray(lista) ? lista.length : null;
    const { movimientos } = validarMovimientosIA(lista, texto);
    if (movimientos.length > 0) return { movimientos, origen: 'ia', legible: true, banco, ultimos4, ...datosDeEstado(texto) };
  }

  return {
    movimientos: [], origen: null, legible: true, banco, ultimos4, esEstadoTarjeta: reglas.esEstadoTarjeta,
    // Para decir la causa exacta y dejar el rastro en el log: qué extractor se usó, qué vieron las reglas y la IA, y las primeras líneas (enmascaradas)
    diagnostico: { extractor: 'pdf-parse', lineas: lineasDeLog(), caracteres: texto.length, reglas: { movimientos: reglas.movimientos.length, sinTipo: reglas.sinTipo, filasTarjeta: reglas.filasTarjeta ?? 0 }, ia }
  };
}

/** Lee el texto de una cartola ya extraído (por ejemplo el OCR de una foto): solo reglas, sin IA. */
export function analizarTexto(texto) {
  const banco = buscarBanco(normalizar(texto))?.nombre ?? null;
  const reglas = movimientosDesdeTextoPDF(texto);
  return { movimientos: reglas.movimientos, banco, ultimos4: buscarUltimos4(texto), sinTipo: reglas.sinTipo, esEstadoTarjeta: reglas.esEstadoTarjeta, ...datosDeEstado(texto) };
}

// ---------------------------------------------------------------------------
// Últimos 4 dígitos de la tarjeta o de la cuenta que aparecen en la cartola
// ---------------------------------------------------------------------------

// Cuánto del comienzo del archivo se revisa (ahí están el encabezado y los datos de la cuenta)
const LARGO_ENCABEZADO = 6000;

// Línea que parece un movimiento: una fecha y un monto (con separador de miles o con $)
const FECHA_EN_LINEA = /\b\d{1,2}[/\-.]\d{1,2}(?:[/\-.]\d{2,4})?\b/;
const MONTO_EN_LINEA = /\$\s?\d|\b\d{1,3}(?:\.\d{3})+\b/;

/**
 * Parte de la cartola que va antes de la primera línea que parece un movimiento (fecha y monto):
 * el encabezado con los datos de la cuenta. Si no hay ninguna línea así, es todo el texto.
 * Sirve para no confundir una descripción de movimiento ("transferencia a cuenta 1234...") con
 * el número de cuenta de la cartola.
 */
export function encabezadoCartola(texto) {
  const original = String(texto ?? '');
  let posicion = 0;
  for (const linea of original.split('\n')) {
    if (FECHA_EN_LINEA.test(linea) && MONTO_EN_LINEA.test(linea)) return original.slice(0, posicion);
    posicion += linea.length + 1;
  }
  return original;
}

/**
 * Busca en un texto los últimos 4 dígitos de una tarjeta o de una cuenta: "**** 1234",
 * "XXXX-1234", "terminada en 1234", "N° cuenta 00-123-45678". Devuelve solo esos 4 dígitos,
 * con su tipo: [{ digitos, tipo: 'tarjeta' | 'cuenta' }], sin repetidos y en orden de aparición.
 * Nunca devuelve ni conserva el número completo, y no registra nada en consola.
 */
export function buscarUltimos4(texto) {
  const original = String(texto ?? '').slice(0, LARGO_ENCABEZADO);
  const hallazgos = [];
  const ocupados = [];
  const libre = (ini, fin) => !ocupados.some(([a, b]) => ini < b && fin > a);

  const agregar = (indice, fin, digitos, tipo) => {
    if (!/^\d{4}$/.test(digitos) || !libre(indice, fin)) return;
    ocupados.push([indice, fin]);
    hallazgos.push({ indice, digitos, tipo });
  };

  // Los números de cuenta solo se buscan en el encabezado (antes del primer movimiento); las
  // máscaras de tarjeta pueden estar en cualquier parte de los primeros LARGO_ENCABEZADO caracteres
  const cabecera = encabezadoCartola(original);

  // 1. Número de cuenta: se toman solo los 4 últimos dígitos del número que sigue a "cuenta"
  const cuenta = /\b(?:n[°ºo]\.?\s*(?:de\s+)?(?:cuenta|cta\.?)|(?:cuenta|cta\.?)(?:\s+(?:corriente|vista|rut|de\s+ahorro|cte\.?))?(?:\s*(?:n[°ºo]\.?|nro\.?|n[uú]mero))?)\s*:?\s*([\dxX*•][\dxX*•\-. ]{3,28}\d)/gi;
  for (const m of cabecera.matchAll(cuenta)) {
    // Una fecha después de "cuenta" no es un número de cuenta
    if (/^\d{1,2}[-. ]\d{1,2}[-. ]\d{2,4}$/.test(m[1].trim())) continue;
    const digitos = m[1].replace(/\D/g, '');
    if (digitos.length >= 4) agregar(m.index, m.index + m[0].length, digitos.slice(-4), 'cuenta');
  }

  // 2. "cuenta terminada en 1234" y "terminada en 1234" (tarjeta)
  const terminada = /\b(?:(cuenta)\s+)?(?:terminad[ao]s?|termina|final(?:iza)?)\s+en\s+(\d{4})(?!\d)/gi;
  for (const m of original.matchAll(terminada)) {
    if (m[1] && m.index >= cabecera.length) continue; // "cuenta terminada en" dentro de un movimiento
    agregar(m.index, m.index + m[0].length, m[2], m[1] ? 'cuenta' : 'tarjeta');
  }
  for (const m of original.matchAll(/\bfinal\s+(\d{4})(?!\d)/gi)) {
    agregar(m.index, m.index + m[0].length, m[1], 'tarjeta');
  }

  // 3. Máscaras de tarjeta: "**** 1234", "XXXX-1234", "XXXX XXXX XXXX 1234", "•••• 1234"
  const mascara = /(?:(?:\*{2,}|[xX]{3,}|•{2,})[\s\-.]*)+(\d{4})(?!\d)/g;
  for (const m of original.matchAll(mascara)) {
    agregar(m.index, m.index + m[0].length, m[1], 'tarjeta');
  }

  const vistos = new Set();
  return hallazgos
    .sort((a, b) => a.indice - b.indice)
    .map(({ digitos, tipo }) => ({ digitos, tipo }))
    .filter(h => {
      const clave = `${h.tipo}:${h.digitos}`;
      if (vistos.has(clave)) return false;
      vistos.add(clave);
      return true;
    })
    .slice(0, 4);
}

/** Texto del comienzo de un CSV o Excel (donde suele estar el encabezado de la cartola) */
function textoInicialArchivo(buffer, ext) {
  try {
    if (ext === '.csv') return buffer.toString('utf8').slice(0, LARGO_ENCABEZADO);
    if (['.xlsx', '.xls'].includes(ext)) {
      const libro = xlsx.read(buffer, { type: 'buffer' });
      return xlsx.utils.sheet_to_csv(libro.Sheets[libro.SheetNames[0]]).slice(0, LARGO_ENCABEZADO);
    }
  } catch {
    // si no se puede leer, simplemente no hay dígitos que detectar
  }
  return '';
}
