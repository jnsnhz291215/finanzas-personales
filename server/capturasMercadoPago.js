/**
 * Lectura de las capturas de Mercado Pago a partir del texto del OCR (tesseract, español). No llama al OCR ni a la base:
 * recibe el texto ya leído y devuelve filas, saldos del disponible y, si es la pantalla de la reserva, el saldo total.
 *
 * «Hoy» es la fecha de subida (America/Santiago). «Ayer» es el día anterior. Un día sin año («30 de noviembre») usa el año
 * de la subida y, si esa fecha quedaría en el futuro, el año anterior. Las filas repetidas se distinguen por fecha, hora,
 * monto y nombre (huella).
 */

import { normalizar } from './telegram/cuentas.js';
import { construirFecha, sumarDias } from './telegram/fechas.js';
import { coincideAlguno } from './aliasAhorro.js';

const MESES = [
  ['enero', 1], ['febrero', 2], ['marzo', 3], ['abril', 4], ['mayo', 5], ['junio', 6],
  ['julio', 7], ['agosto', 8], ['septiembre', 9], ['setiembre', 9], ['octubre', 10],
  ['noviembre', 11], ['diciembre', 12]
];

const SUBTITULOS = [
  'dinero reservado', 'dinero retirado', 'transferencia recibida', 'transferencia enviada', 'pago de cuota'
];

const ETIQUETAS = {
  deposito_ahorro: 'Depósito al ahorro',
  retiro_ahorro: 'Retiro del ahorro',
  traspaso: 'Posible traspaso',
  cuota_mp: 'Abono a un pago por partes',
  gasto: 'Gasto',
  ingreso: 'Ingreso',
  desconocido: 'Sin clasificar'
};

export function huellaFila({ fecha, hora, monto, nombre }) {
  if (!fecha || !hora || monto === null || monto === undefined || !nombre) return null;
  return `${fecha}|${hora}|${Math.round(Number(monto))}|${normalizar(nombre)}`;
}

function mesDe(palabra) {
  const n = normalizar(palabra);
  return MESES.find(([nombre]) => n.startsWith(nombre.slice(0, 3)))?.[1] ?? null;
}

function fechaDeEncabezado(linea, fechaSubida) {
  const n = normalizar(linea).replace(/[,.]/g, ' ').replace(/\s+/g, ' ').trim();
  if (n === 'hoy') return fechaSubida;
  if (n === 'ayer') return sumarDias(fechaSubida, -1);
  const sinDia = n.replace(/^(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\s+/, '');
  const m = sinDia.match(/^(\d{1,2})\s+de\s+([a-z]+)(?:\s+de\s+(\d{4}))?$/);
  if (!m) return null;
  const mes = mesDe(m[2]);
  if (!mes) return null;
  let anio = m[3] ? Number(m[3]) : Number(String(fechaSubida).slice(0, 4));
  let fecha = construirFecha(anio, mes, Number(m[1]));
  if (fecha && !m[3] && fecha > fechaSubida) fecha = construirFecha(anio - 1, mes, Number(m[1]));
  return fecha;
}

function normalizarHora(texto) {
  const m = /(\d{1,2})[:.](\d{2})/.exec(String(texto ?? ''));
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** Monto chileno. Con signo: movimiento. Sin signo: saldo. null si la línea no es un monto. */
export function leerMonto(linea) {
  const compacta = String(linea ?? '').replace(/\s+/g, '');
  const m = compacta.match(/^([+\-−–])?\$?(\d{1,3}(?:\.\d{3})+|\d+)$/);
  if (!m) return null;
  const valor = Number(m[2].replace(/\./g, ''));
  if (!Number.isFinite(valor)) return null;
  const negativo = m[1] && m[1] !== '+';
  return { monto: negativo ? -valor : valor, conSigno: Boolean(m[1]) };
}

function esSubtitulo(linea) {
  const n = normalizar(linea);
  return SUBTITULOS.find((s) => n.includes(s)) ?? null;
}

function etiquetaSaldo(linea) {
  const n = normalizar(linea);
  if (n === 'disponible' || n.startsWith('disponible ')) return 'disponible';
  if (n.startsWith('saldo del dia')) return 'saldo_dia';
  return null;
}

function clasificar(fila, { aliasReserva, aliasTitular }) {
  const sub = normalizar(fila.subtitulo ?? '');
  const nombre = fila.nombre ?? '';
  if (sub.includes('dinero reservado') && coincideAlguno(nombre, aliasReserva)) return 'deposito_ahorro';
  if (sub.includes('dinero retirado') && coincideAlguno(nombre, aliasReserva)) return 'retiro_ahorro';
  if ((sub.includes('transferencia recibida') || sub.includes('transferencia enviada')) && coincideAlguno(nombre, aliasTitular)) return 'traspaso';
  if (normalizar(nombre).includes('creditos de mercado pago') && sub.includes('pago de cuota')) return 'cuota_mp';
  if (fila.monto < 0) return 'gasto';
  if (fila.monto > 0) return 'ingreso';
  return 'desconocido';
}

function filaVacia() {
  return { nombre: null, subtitulo: null, monto: null, conSigno: false, hora: null };
}

/**
 * @param {string} texto texto del OCR
 * @param {{ fechaSubida: string, aliasReserva?: string[], aliasTitular?: string[], confianza?: number }} opciones
 */
export function parsearTextoMercadoPago(texto, { fechaSubida, aliasReserva = [], aliasTitular = [], confianza = 100 } = {}) {
  const lineas = String(texto ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const umbralBajo = Number(confianza) < 55;
  let fecha = null;
  let saldoEtiqueta = null;
  let actual = filaVacia();
  const filas = [];
  const saldosDia = [];
  const montosSueltos = [];

  const cerrar = (forzar) => {
    if (!actual.nombre && actual.monto === null) {
      actual = filaVacia();
      return;
    }
    const completa = Boolean(actual.nombre && actual.monto !== null && actual.conSigno && actual.hora && fecha);
    const monto = actual.monto === null ? null : actual.monto;
    const fila = {
      fecha,
      hora: actual.hora,
      nombre: actual.nombre,
      subtitulo: actual.subtitulo,
      monto,
      conSigno: actual.conSigno,
      segura: completa && !umbralBajo && !forzar,
      clase: null,
      etiqueta: null,
      huella: null
    };
    if (fila.nombre && fila.monto !== null) {
      fila.clase = clasificar(fila, { aliasReserva, aliasTitular });
      fila.etiqueta = ETIQUETAS[fila.clase] ?? ETIQUETAS.desconocido;
      fila.huella = huellaFila(fila);
      if (!fila.huella) fila.segura = false;
      filas.push(fila);
    }
    actual = filaVacia();
  };

  for (const linea of lineas) {
    const n = normalizar(linea);
    if (n.includes('movimientos de tu dinero')) continue;

    const encabezado = fechaDeEncabezado(linea, fechaSubida);
    if (encabezado) {
      cerrar(true);
      fecha = encabezado;
      saldoEtiqueta = null;
      continue;
    }

    const junto = linea.match(/^(disponible|saldo del d[ií]a)\s+(.+)$/i);
    const etiqueta = etiquetaSaldo(junto ? junto[1] : linea);
    if (etiqueta && !junto) {
      saldoEtiqueta = etiqueta === 'disponible' && fecha && fecha !== fechaSubida ? 'saldo_dia' : etiqueta;
      continue;
    }
    if (junto && etiqueta) {
      saldoEtiqueta = etiqueta === 'disponible' && fecha && fecha !== fechaSubida ? 'saldo_dia' : etiqueta;
    }

    const lineaMonto = junto ? junto[2] : linea;
    const horaSuelta = /^(\d{1,2})[:.](\d{2})$/.test(lineaMonto.replace(/\s/g, ''));
    const partido = lineaMonto.match(/^(.*?)(\d{1,2}[:.]\d{2})\s*$/);
    const hora = horaSuelta ? normalizarHora(lineaMonto) : (partido && leerMonto(partido[1]) ? normalizarHora(partido[2]) : null);
    const textoMonto = hora && partido && !horaSuelta ? partido[1] : lineaMonto;
    const monto = horaSuelta ? null : leerMonto(textoMonto);

    if (monto && !monto.conSigno && !actual.nombre) {
      if (fecha) {
        const etiquetaFinal = saldoEtiqueta ?? (fecha === fechaSubida ? 'disponible' : 'saldo_dia');
        saldosDia.push({ fecha, saldo: monto.monto, etiqueta: etiquetaFinal });
      } else {
        montosSueltos.push(monto.monto);
      }
      saldoEtiqueta = null;
      continue;
    }

    if (monto && actual.nombre) {
      actual.monto = monto.monto;
      actual.conSigno = monto.conSigno;
      if (hora) {
        actual.hora = hora;
        cerrar(false);
      }
      continue;
    }
    if (monto && monto.conSigno) {
      actual.monto = monto.monto;
      actual.conSigno = true;
      if (hora) {
        actual.hora = hora;
        cerrar(false);
      }
      continue;
    }

    if (horaSuelta && hora) {
      actual.hora = hora;
      cerrar(false);
      continue;
    }

    const sub = esSubtitulo(linea);
    if (sub) {
      actual.subtitulo = sub;
      continue;
    }

    if (actual.nombre && (actual.monto !== null || actual.subtitulo)) {
      cerrar(true);
    }
    actual.nombre = linea.replace(/\s+/g, ' ').trim();
  }
  cerrar(true);

  const vistas = new Set();
  for (const fila of filas) {
    if (!fila.huella) continue;
    if (vistas.has(fila.huella)) {
      fila.duplicada = true;
      fila.segura = false;
    } else {
      vistas.add(fila.huella);
      fila.duplicada = false;
    }
  }

  const titulo = /movimientos de tu dinero/i.test(String(texto ?? ''));
  const conHora = filas.some((f) => f.hora);
  const aliasVisto = aliasReserva.some((a) => normalizar(texto).includes(normalizar(a)));
  let tipo = 'desconocido';
  let saldoReserva = null;
  if (titulo || conHora) tipo = 'movimientos';
  else if (aliasVisto) {
    const candidatos = [...montosSueltos, ...saldosDia.map((s) => s.saldo), ...filas.map((f) => f.monto)].filter((n) => Number(n) > 0);
    if (candidatos.length > 0) {
      tipo = 'reserva';
      saldoReserva = Math.max(...candidatos);
    }
  }

  return {
    tipo,
    saldoReserva,
    saldosDia: tipo === 'reserva' ? [] : saldosDia,
    filas: tipo === 'reserva' ? [] : filas,
    confianza: Number(confianza) || 0
  };
}
