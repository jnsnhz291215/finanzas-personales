/**
 * Compras en cuotas: interpretación de mensajes (alta, pago de cuota, consultas), validación
 * de la cuota que se paga y calce con el texto de las cartolas. Funciones puras, sin BD.
 *
 * Ejemplos:
 *   /cuotas nueva mac 12 cuotas de 85 mil tía, pagadas 6
 *   compré el mac en 12 cuotas de 85 mil con la tarjeta de la tía
 *   pagué cuota tía mac 6/12 · pague cuota mac 7/12 · pagué la cuota del mac
 *   cuánto le debo a mi tía · cuántas cuotas me quedan del mac
 */

import { analizarMonto } from './parser.js';
import { construirFecha } from './fechas.js';

export function normalizar(texto) {
  return String(texto ?? '').normalize('NFC').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

// Palabras de relleno que no identifican la compra ni a quién se le debe
const PALABRAS_VACIAS = new Set([
  'compre', 'comprar', 'compra', 'el', 'la', 'los', 'las', 'un', 'una', 'mi', 'mis', 'en', 'con', 'de', 'del',
  'al', 'a', 'y', 'para', 'tarjeta', 'cuota', 'cuotas', 'nueva', 'nuevo', 'pagadas', 'pagada', 'pagado',
  'pague', 'pago', 'pagando', 'debito', 'credito', 'cmr', 'efectivo', 'transferencia', 'hoy', 'ayer', 'anteayer',
  'mensuales', 'mensual', 'por'
]);

function tokens(texto) {
  return normalizar(texto)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(t => t && !PALABRAS_VACIAS.has(t));
}

// ---------------------------------------------------------------------------
// Alta
// ---------------------------------------------------------------------------

/** ¿Es un mensaje libre de alta? ("compré el mac en 12 cuotas de 85 mil ...") */
export function detectarAltaCuotas(texto) {
  const original = String(texto ?? '').trim();
  if (!original || original.startsWith('/')) return false;
  const norm = normalizar(original);
  return /\bcompr\w*\b/.test(norm) && /\b\d{1,3}\s*cuotas\b/.test(norm);
}

/**
 * Interpreta el alta de una compra en cuotas (con o sin "/cuotas nueva" delante).
 * @returns {{ alias, acreedor, totalCuotas, montoCuota, montoTotal, cuotasPagadas, diaPago, aliasCartola }}
 * Cada campo es null si no se encontró; el bot pregunta lo que falte.
 */
export function parsearAltaCuotas(texto) {
  let original = String(texto ?? '').normalize('NFC').replace(/^\s*\/cuotas?(?:@\w+)?\s*/i, '').replace(/^\s*nueva\s+/i, '');
  let norm = normalizar(original);
  if (norm.length !== original.length) norm = original.toLowerCase();

  // Se "borra" un tramo con espacios en ambas copias para conservar los índices
  const quitar = (inicio, fin) => {
    const blanco = ' '.repeat(fin - inicio);
    original = original.slice(0, inicio) + blanco + original.slice(fin);
    norm = norm.slice(0, inicio) + blanco + norm.slice(fin);
  };
  const montoDespues = (desde) => {
    const analisis = analizarMonto(original.slice(desde));
    return analisis && analisis.inicio <= 1 ? analisis : null;
  };

  const r = {
    alias: null,
    acreedor: null,
    totalCuotas: null,
    montoCuota: null,
    montoTotal: null,
    cuotasPagadas: null,
    diaPago: null,
    aliasCartola: null
  };

  // Alias de varias palabras entre comillas: "macbook pro" (macbook-pro ya viene como una palabra)
  let aliasEntreComillas = null;
  let m = /["“”]([^"“”]+)["“”]/.exec(original);
  if (m) {
    aliasEntreComillas = m[1].replace(/\s+/g, ' ').trim().toLowerCase() || null;
    quitar(m.index, m.index + m[0].length);
  }

  // Alias con el que aparece en la cartola: "cartola valeska"
  m = /\bcartola\s+(\p{L}[\p{L}\p{N}]*)/u.exec(norm);
  if (m) {
    r.aliasCartola = normalizar(m[1]);
    quitar(m.index, m.index + m[0].length);
  }

  // Cuotas ya pagadas: "pagadas 6", "6 pagadas", "llevo 6"
  m = /\bpagad[ao]s?\s+(\d{1,3})\b|\b(\d{1,3})\s+pagad[ao]s?\b|\bllevo\s+(\d{1,3})\b/.exec(norm);
  if (m) {
    r.cuotasPagadas = parseInt(m[1] ?? m[2] ?? m[3], 10);
    quitar(m.index, m.index + m[0].length);
  }

  // Monto total opcional: "total 1.020.000"
  m = /\btotal\s+/.exec(norm);
  if (m) {
    const monto = montoDespues(m.index + m[0].length);
    if (monto) {
      r.montoTotal = monto.monto;
      quitar(m.index, m.index + m[0].length + monto.fin);
    }
  }

  // Día de pago opcional: "día 5", "paga el 5", "vence el 5"
  m = /\b(?:dia(?:\s+de\s+pago)?|paga(?:r)?\s+el|vence\s+el)\s+(\d{1,2})\b/.exec(norm);
  if (m) {
    const dia = parseInt(m[1], 10);
    if (dia >= 1 && dia <= 31) r.diaPago = dia;
    quitar(m.index, m.index + m[0].length);
  }

  // "12 cuotas de 85 mil"
  m = /\b(\d{1,3})\s*cuotas?\b(?:\s+(?:mensuales\s+)?de\s+)?/.exec(norm);
  if (m) {
    const total = parseInt(m[1], 10);
    if (total >= 1 && total <= 120) r.totalCuotas = total;
    const monto = montoDespues(m.index + m[0].length);
    if (monto) {
      r.montoCuota = monto.monto;
      quitar(m.index, m.index + m[0].length + monto.fin);
    } else {
      quitar(m.index, m.index + m[0].length);
    }
  } else {
    // "cuotas de 85 mil" sin la cantidad
    m = /\bcuotas?\s+de\s+/.exec(norm);
    if (m) {
      const monto = montoDespues(m.index + m[0].length);
      if (monto) {
        r.montoCuota = monto.monto;
        quitar(m.index, m.index + m[0].length + monto.fin);
      }
    }
  }

  // Lo que queda: la primera palabra es la compra (alias) y el resto, a quién se le debe
  const palabras = original
    .split(/\s+/)
    .map(p => p.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(p => p && !PALABRAS_VACIAS.has(normalizar(p)));
  if (aliasEntreComillas) {
    r.alias = aliasEntreComillas;
    if (palabras.length > 0) r.acreedor = palabras.join(' ');
  } else {
    if (palabras.length > 0) r.alias = palabras[0].toLowerCase();
    if (palabras.length > 1) r.acreedor = palabras.slice(1).join(' ');
  }

  return r;
}

// ---------------------------------------------------------------------------
// Pago de cuota
// ---------------------------------------------------------------------------

/**
 * Interpreta "pagué cuota tía mac 6/12", "pague cuota mac 7/12" o "pagué la cuota del mac".
 * @returns {{ numero: number|null, total: number|null, monto: number|null, palabras: string[] }|null}
 * null si el mensaje no es un pago de cuota. `palabras` identifican la compra (alias o persona).
 */
export function parsearPagoCuota(texto) {
  const original = String(texto ?? '').normalize('NFC').trim();
  if (!original || original.startsWith('/')) return null;
  const norm = normalizar(original);
  const marca = /\bpag(?:ue|o|ando)\s+(?:la\s+|una\s+|otra\s+|mi\s+)?cuota\b/.exec(norm);
  if (!marca) return null;

  let resto = original.slice(marca.index + marca[0].length);

  let numero = null;
  let total = null;
  const nm = /(\d{1,3})\s*\/\s*(\d{1,3})/.exec(resto);
  if (nm) {
    numero = parseInt(nm[1], 10);
    total = parseInt(nm[2], 10);
    resto = resto.replace(nm[0], ' ');
  }

  // Monto opcional ("85 mil", "$85.000")
  let monto = null;
  const analisis = analizarMonto(resto);
  if (analisis) {
    monto = analisis.monto;
    resto = resto.slice(0, analisis.inicio) + ' ' + resto.slice(analisis.fin);
  }

  // "cuota 6" (solo un número chico, que no sea parte de un monto)
  if (numero === null) {
    const solo = /^\s*(?:numero\s+|n\s*)?(\d{1,2})\b/.exec(normalizar(resto));
    if (solo) {
      numero = parseInt(solo[1], 10);
      resto = resto.replace(/\d{1,2}/, ' ');
    }
  }

  return { numero, total, monto, palabras: tokens(resto) };
}

/**
 * Valida la cuota que se quiere pagar contra la compra.
 * @param {{total_cuotas:number, cuotas_pagadas:number, terminada?:boolean}} compra
 * @returns {{ numero:number, errores:string[], avisos:string[] }}
 * Sin número se asume la siguiente (pagadas + 1).
 */
export function validarPagoCuota(compra, { numero = null, total = null } = {}) {
  const errores = [];
  const avisos = [];
  const siguiente = Number(compra.cuotas_pagadas) + 1;
  const efectivo = numero ?? siguiente;

  if (compra.terminada) errores.push('Esta compra ya está terminada: todas sus cuotas están pagadas.');
  if (total !== null && total !== Number(compra.total_cuotas)) {
    errores.push(`El total no coincide: esta compra tiene ${compra.total_cuotas} cuotas.`);
  }
  if (efectivo > Number(compra.total_cuotas)) {
    errores.push(`La cuota ${efectivo} supera el total de ${compra.total_cuotas} cuotas.`);
  } else if (efectivo < 1) {
    errores.push('El número de cuota debe ser 1 o mayor.');
  } else if (efectivo <= Number(compra.cuotas_pagadas)) {
    avisos.push(`La cuota ${efectivo} ya estaba pagada.`);
  } else if (efectivo !== siguiente) {
    avisos.push(`La siguiente cuota esperada es la ${siguiente}, no la ${efectivo}.`);
  }

  return { numero: efectivo, errores, avisos };
}

/**
 * Busca las compras que calzan con las palabras del mensaje (alias o a quién se le debe),
 * sin tildes ni mayúsculas. Sin palabras devuelve todas las compras dadas.
 */
export function buscarCompras(compras, palabras) {
  if (!palabras || palabras.length === 0) return compras;
  return compras.filter(c => {
    const claves = [...tokens(c.alias), ...tokens(c.nombre_mostrar ?? ''), ...tokens(c.acreedor)];
    const alias = `${normalizar(c.alias)} ${normalizar(c.nombre_mostrar ?? '')}`;
    const acreedor = normalizar(c.acreedor);
    return palabras.every(p =>
      claves.some(k => k === p || k.startsWith(p) || p.startsWith(k)) || alias.includes(p) || acreedor.includes(p)
    );
  });
}

// ---------------------------------------------------------------------------
// Consultas sin comando
// ---------------------------------------------------------------------------

/**
 * "cuánto le debo a mi tía" -> { tipo: 'acreedor', termino: 'tia' };
 * "cuántas cuotas me quedan del mac" -> { tipo: 'compra', termino: 'mac' }.
 * Nunca si el mensaje trae un número o un monto.
 */
export function detectarConsultaCuotas(texto) {
  const original = String(texto ?? '').trim();
  if (!original || original.startsWith('/') || /\d/.test(original) || analizarMonto(original)) return null;
  const norm = normalizar(original).replace(/[?¿!¡.,]/g, ' ').replace(/\s+/g, ' ').trim();

  // "cuotas", "mis cuotas", "que cuotas tengo": la lista completa
  if (/^(?:mis\s+)?cuotas(?:\s+pendientes)?$|^(?:que|cuales)\s+cuotas\s+(?:tengo|debo|me\s+quedan)$|^compras\s+en\s+cuotas$/.test(norm)) {
    return { tipo: 'lista', termino: null };
  }

  let m = /\bcuanto\s+(?:le\s+)?debo\s+(?:a|al)\s+(.+)$/.exec(norm);
  if (m) return { tipo: 'acreedor', termino: tokens(m[1]).join(' ') || null };

  m = /\bcuanto\s+(?:me\s+)?debo\s+(?:de|del|de\s+la)\s+(.+)$/.exec(norm);
  if (m) return { tipo: 'compra', termino: tokens(m[1]).join(' ') || null };

  m = /\bcuanto\s+(?:le\s+)?debo\s+(?:a|al)\s+(.+)$/.exec(norm);
  if (m) return { tipo: 'acreedor', termino: tokens(m[1]).join(' ') || null };

  m = /\bcuantas\s+cuotas\s+(?:me\s+)?(?:quedan|faltan)(?:\s+(?:de|del|de\s+la)\s+(.+))?$/.exec(norm);
  if (m) return { tipo: 'compra', termino: m[1] ? tokens(m[1]).join(' ') || null : null };

  m = /\bcuanto\s+(?:me\s+)?falta(?:\s+por\s+pagar)?(?:\s+(?:de|del|de\s+la)\s+(.+))?$/.exec(norm);
  if (m) return { tipo: 'compra', termino: m[1] ? tokens(m[1]).join(' ') || null : null };

  return null;
}

// ---------------------------------------------------------------------------
// Resumen y fechas
// ---------------------------------------------------------------------------

/** Próxima fecha de pago (YYYY-MM-DD) según el día del mes, desde `hoy`; null sin día de pago */
export function proximaFechaPago(diaPago, hoy) {
  if (!diaPago) return null;
  let [anio, mes] = hoy.split('-').map(Number);
  for (let i = 0; i < 2; i++) {
    const diasMes = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
    const fecha = construirFecha(anio, mes, Math.min(Number(diaPago), diasMes));
    if (fecha && fecha >= hoy) return fecha;
    mes += 1;
    if (mes > 12) {
      mes = 1;
      anio += 1;
    }
  }
  return null;
}

/** Lo que falta de una compra: cuotas restantes, monto pendiente y próxima cuota */
export function resumenCompra(compra, hoy) {
  const total = Number(compra.total_cuotas);
  const pagadas = Number(compra.cuotas_pagadas);
  const restantes = Math.max(0, total - pagadas);
  const montoCuota = Number(compra.monto_cuota);
  return {
    pagadas,
    total,
    restantes,
    montoCuota,
    montoPendiente: restantes * montoCuota,
    proximaCuota: restantes > 0 ? pagadas + 1 : null,
    proximaFecha: restantes > 0 ? proximaFechaPago(compra.dia_pago, hoy) : null
  };
}

// ---------------------------------------------------------------------------
// Calce con la cartola
// ---------------------------------------------------------------------------

/**
 * Compras en curso cuyo alias_cartola aparece en la descripción de un movimiento (por ejemplo
 * "transferencia a Valeska"). Es solo una pista: quien la use debe preguntar, nunca asignar solo.
 */
/** Las compras cuyo «dato clave a buscar» aparece en el texto (sin importar mayúsculas ni tildes). Sin dato clave, ninguna. */
export function comprasPorDatoClave(texto, compras) {
  const t = ` ${normalizar(texto).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  return compras.filter(c => {
    const dato = normalizar(c.dato_clave ?? '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return dato.length >= 2 && t.includes(` ${dato} `);
  });
}

export function calzarConCartola(descripcion, compras) {
  const texto = ` ${normalizar(descripcion).replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  // El «dato clave a buscar» va primero: si alguna compra lo tiene y aparece en la glosa, solo esas
  const porDato = comprasPorDatoClave(descripcion, compras);
  if (porDato.length > 0) return porDato;
  return compras.filter(c => {
    const alias = normalizar(c.alias_cartola ?? '').trim();
    return alias.length >= 3 && texto.includes(` ${alias} `);
  });
}

/**
 * Líneas "Valeska: cuotas del mes $130.000 · pagado $85.000 · pendiente $45.000" por titular. `titulares` viene de
 * resumenMensualPorTitular(); `dinero` da formato a un monto y `esc` escapa el nombre (HTML).
 */
const mayuscula = (t) => { const s = String(t ?? '').trim(); return s ? s[0].toUpperCase() + s.slice(1) : s; };

/**
 * Cada compra con lo pagado y lo que se debe. Pagado = el mayor entre la suma real de los pagos ligados a la compra y cuotas
 * pagadas x valor de la cuota. Se debe = total de la compra menos lo pagado (nunca negativo). `pagosReales`: Map compraId -> suma.
 */
export function detalleCompra(c, pagosReales = new Map()) {
  const total = Number(c.total_cuotas);
  const pagadas = Number(c.cuotas_pagadas);
  const cuota = Number(c.monto_cuota);
  const totalCompra = c.monto_total ? Number(c.monto_total) : cuota * total;
  const real = pagosReales.get(Number(c.id)) ?? 0;
  // El mayor entre lo registrado y cuotas pagadas x cuota: pagos registrados a medias no lo dejan por debajo
  const pagado = Math.max(real, pagadas * cuota);
  const terminada = Boolean(c.terminada) || pagadas >= total;
  return { compra: c, total, pagadas, cuota, pagado, debe: terminada ? 0 : Math.max(0, totalCompra - pagado), quedan: Math.max(0, total - pagadas), terminada };
}

/** Nombre con que se muestra una compra: el que le puso el usuario (nombre_mostrar) o, si no, el real (alias) */
export const nombreDeCompra = (c) => c.nombre_mostrar || c.alias;

/** "Mac (Apple)": el nombre mostrado y, entre paréntesis, el nombre real cuando es distinto */
export function nombreConReal(c) {
  const mostrado = mayuscula(nombreDeCompra(c));
  return c.nombre_mostrar && normalizar(c.nombre_mostrar).trim() !== normalizar(c.alias).trim() ? `${mostrado} (${mayuscula(c.alias)})` : mostrado;
}

/** "Macbook 6/12 · cuota $X · pagado $Y · se debe $Z · quedan N cuotas" o "Macbook 12/12 · pagado $Y · terminada" */
export function lineaDetalleCompra(d, dinero, esc = (t) => t) {
  const nombre = esc(nombreConReal(d.compra));
  if (d.terminada) return `${nombre} ${d.total}/${d.total} · pagado ${dinero(d.pagado)} · terminada`;
  return `${nombre} ${d.pagadas}/${d.total} · cuota ${dinero(d.cuota)} · pagado ${dinero(d.pagado)} · se debe ${dinero(d.debe)} · ` +
    `${d.quedan === 1 ? 'queda 1 cuota' : `quedan ${d.quedan} cuotas`}`;
}

/**
 * Todas las compras en cuotas (activas y terminadas), agrupadas por titular: primero las activas y después las terminadas,
 * con el total pagado y lo que se debe de cada grupo y un total general. Devuelve las líneas (sin cortar ninguna).
 */
/** Líneas de un grupo de compras: el total del grupo y debajo cada compra con su propio avance */
function lineasDeGrupo(grupo, items, dinero, esc) {
  const activas = items.filter(d => !d.terminada);
  const cuotaMensual = activas.reduce((s, d) => s + d.cuota, 0);
  const pagado = items.reduce((s, d) => s + d.pagado, 0);
  const debe = items.reduce((s, d) => s + d.debe, 0);
  const lineas = [
    activas.length > 0
      ? `<b>${esc(mayuscula(grupo.nombre))}</b> · cuota ${dinero(cuotaMensual)} · pagado ${dinero(pagado)} · se debe ${dinero(debe)}`
      : `<b>${esc(mayuscula(grupo.nombre))}</b> · pagado ${dinero(pagado)} · terminado`
  ];
  for (const d of [...items].sort((a, b) => Number(a.terminada) - Number(b.terminada) || nombreDeCompra(a.compra).localeCompare(nombreDeCompra(b.compra)))) {
    lineas.push(`   ${esc(nombreConReal(d.compra))} ${d.pagadas}/${d.total} ${dinero(d.cuota)}${d.terminada ? ' · terminada' : ''}`);
  }
  return lineas;
}

export function lineasListaCuotas(compras, pagosReales, dinero, esc = (t) => t, gruposDeCuotas = []) {
  const grupos = new Map();
  for (const c of compras) {
    const clave = normalizar(c.acreedor).trim();
    const g = grupos.get(clave) ?? { titular: c.acreedor, items: [] };
    g.items.push(detalleCompra(c, pagosReales));
    grupos.set(clave, g);
  }
  const lineas = [];
  let pagadoTotal = 0;
  let debeTotal = 0;
  for (const g of [...grupos.values()].sort((a, b) => a.titular.localeCompare(b.titular))) {
    // Las compras agrupadas (solo visual y de totales) se muestran juntas bajo el nombre de su grupo
    const nombreGrupos = new Map(gruposDeCuotas.map(gr => [Number(gr.id), gr]));
    const enGrupo = new Map();
    const sueltas = [];
    for (const d of g.items) {
      const gid = d.compra.grupo_id;
      if (gid && nombreGrupos.has(Number(gid))) enGrupo.set(Number(gid), [...(enGrupo.get(Number(gid)) ?? []), d]);
      else sueltas.push(d);
    }
    const porNombre = (a, b) => nombreDeCompra(a.compra).localeCompare(nombreDeCompra(b.compra));
    const activas = sueltas.filter(d => !d.terminada).sort(porNombre);
    const terminadas = sueltas.filter(d => d.terminada).sort(porNombre);
    const pagado = g.items.reduce((s, d) => s + d.pagado, 0);
    const debe = g.items.reduce((s, d) => s + d.debe, 0);
    pagadoTotal += pagado;
    debeTotal += debe;
    lineas.push(`<b>${esc(g.titular)}</b>`);
    for (const [gid, items] of [...enGrupo.entries()].sort((a, b) => nombreGrupos.get(a[0]).nombre.localeCompare(nombreGrupos.get(b[0]).nombre))) {
      lineas.push(...lineasDeGrupo(nombreGrupos.get(gid), items, dinero, esc));
    }
    for (const d of [...activas, ...terminadas]) lineas.push(lineaDetalleCompra(d, dinero, esc));
    lineas.push(`Total pagado ${dinero(pagado)} · se debe ${dinero(debe)}`, '');
  }
  lineas.push(`<b>Total general</b>: pagado ${dinero(pagadoTotal)} · se debe ${dinero(debeTotal)}`);
  return lineas;
}

/** Junta líneas en mensajes de a lo más `limite` caracteres sin cortar ninguna línea */
export function partirEnMensajes(lineas, limite = 3500) {
  const mensajes = [];
  let actual = '';
  for (const linea of lineas) {
    if (actual && actual.length + linea.length + 1 > limite) {
      mensajes.push(actual.trimEnd());
      actual = '';
    }
    actual += `${linea}\n`;
  }
  if (actual.trim()) mensajes.push(actual.trimEnd());
  return mensajes;
}

export function lineasPorTitular(titulares, dinero, esc = (t) => t) {
  return titulares.map(t =>
    `<b>${esc(t.titular)}</b>: cuotas del mes ${dinero(t.cuotasMes)} · pagado ${dinero(t.pagado)} · pendiente ${dinero(t.pendiente)}`
  );
}
