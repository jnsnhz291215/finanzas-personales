/**
 * Cargas en Telegram: el aviso cuando termina el análisis de lo que subiste desde la app, la revisión uno por uno de los movimientos en espera,
 * /pendientes y los recordatorios (20:00 hora de Santiago, una vez al día, mientras queden pendientes).
 *
 * Botones (prefijo ep): epr_<carga|0> revisar · epl_x más tarde · epo_x recordatorio sí/no · epa_<mov> aceptar · epd_<mov> descartar ·
 * epc_<mov> cambiar categoría · epk_<mov>_<cat> elegir categoría · epu_<mov> cambiar cuenta · epv_<mov>_<cuenta> elegir cuenta · epm_<mov> editar monto ·
 * ept_<carga> aceptar todos los que quedan sin dudas · epy_<mov> «sí, ya la pagué» · epn_<mov> «no, aún no» · epz_<mov> corregir cuántas van pagadas ·
 * epw_<mov>_<n> elegir cuántas · epq_<mov>_<cargo> elegir el cargo que paga la cartola ·
 * eps_<mov> saltar una cartola adelantada · epx_<mov> buscar su pago ahora.
 * Por bloques (el número es la carga): epC confirmar todas las compras en cuotas · epV revisar una por una · epN ninguna es mía (pregunta) · epD sí, descartarlas · epW volver ·
 * epO sí, todos (otros cobros) · epU revisar uno por uno · epM marcar cuáles no · epK_<carga>_<n> marcar/desmarcar la fila n · epG listo (descarta lo marcado y acepta el resto) ·
 * epP_<carga>_<página> cambiar de página (30 líneas por página, en el mismo mensaje).
 * epQ_<carga>_<cuenta> la cuenta de los movimientos de esa carga que quedaron sin cuenta (la pregunta única de la carga cuando su texto no calzó con una sola).
 * Grupos (la misma glosa y cuenta): epe_<rep> aceptar todos · epg_<rep> cambiar categoría · epi_<rep>_<cat> elegir categoría · epj_<rep> ver uno por uno ·
 * epp_<rep> descartar todos · epR_<mov>_<cat> recordar la categoría para esa glosa (crea una regla).
 * Toda la revisión ocurre en UN solo mensaje que se edita (editMessageText) con un contador; no se manda un «Aceptado» por cada uno.
 * Las preguntas llevan botones temporales (botonesTemporales.js): vencen a los 15 minutos y /pendientes las retoma.
 */

import { botonCerrar } from './cerrar.js';
import { describirError } from './errores.js';
import { fechaHoySantiago } from './fechas.js';
import { listarCategorias, listarCuentasConBanco } from '../gestion.js';
import { obtenerCompra, fijarCuotasPagadas } from '../cuotas.js';
import { fechaDMA, textoPreguntaSinVencer, nombreDeMes } from '../cartolaAdelantada.js';
import { glosaVisible } from '../reglasCartola.js';
import { resumirCuotas, agruparOtrosCobros } from '../cargas/resumenCuotas.js';
import { pendientesDeTodas, ordenarYAgrupar, esFlujoEspecial, aceptarSinDudas, textoResultadoSinDudas, recordarRegla, claveDeGrupo, esDudaReal, razonDeDuda } from '../cargas/revision.js';
import {
  cargasEnEspera, obtenerCarga, movimientosPendientes, obtenerEspera, editarEspera, aceptarEspera, descartarEspera, guardarDatosEspera, posponerHastaVencer, fijarEstadoCarga, cerrarSiCompleta,
  guardarAviso, asignarCuentaACarga, fijarRecordatorio, marcarRecordatorioEnviado, vencidosPorPreguntar, marcarRepreguntado, registrarAlTerminar, registrarCancelador
} from '../cargas/cargas.js';

const VIDA_PREGUNTA_MS = 15 * 60 * 1000;
const ZONA = 'America/Santiago';
const HORA_RECORDATORIO = 20;

// ---------------------------------------------------------------------------
// Texto (funciones puras)
// ---------------------------------------------------------------------------

const dinero = (n) => `$${Math.round(Number(n)).toLocaleString('es-CL')}`;

/** "hace 5 minutos", "hace 2 horas", "hace 3 días" */
export function haceCuanto(desdeMs, ahoraMs = Date.now()) {
  const min = Math.max(0, Math.round((ahoraMs - desdeMs) / 60000));
  if (min < 60) return `hace ${min} ${min === 1 ? 'minuto' : 'minutos'}`;
  const horas = Math.round(min / 60);
  if (horas < 24) return `hace ${horas} ${horas === 1 ? 'hora' : 'horas'}`;
  const dias = Math.round(horas / 24);
  return `hace ${dias} ${dias === 1 ? 'día' : 'días'}`;
}

/** "5-12-2026 a las 14:30" en hora de Santiago */
export function fechaYHora(ms) {
  const hora = new Intl.DateTimeFormat('es-CL', { timeZone: ZONA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
  return `${fechaDMA(fechaHoySantiago(new Date(ms)))} a las ${hora}`;
}

/** Hora (0-23) de Santiago */
export function horaSantiago(ahora = new Date()) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: ZONA, hour: '2-digit', hourCycle: 'h23' }).format(ahora));
}

/**
 * El texto del aviso. Con una carga: «Se terminó de validar los archivos que subiste el D-M-AAAA a las HH:MM (hace X). ¿Quieres terminar el proceso
 * ahora?»; con varias, un solo mensaje que las lista (fecha, hace cuánto y cantidad de movimientos). `cargas` trae `creada` y `pendientes`.
 */
export function textoAviso(cargas, ahoraMs = Date.now(), esc = (t) => t) {
  if (cargas.length === 1) {
    const c = cargas[0];
    const dup = c.resumen?.duplicados ? `, ${c.resumen.duplicados} posible${c.resumen.duplicados === 1 ? '' : 's'} duplicado${c.resumen.duplicados === 1 ? '' : 's'}` : '';
    return `Se terminó de validar los archivos que subiste el ${fechaYHora(c.creada)} (${haceCuanto(c.creada, ahoraMs)}). ¿Quieres terminar el proceso ahora?\n` +
      `<i>${c.pendientes} movimiento${c.pendientes === 1 ? '' : 's'} en espera${dup}.</i>`;
  }
  return 'Tienes cargas validadas esperando que las termines:\n' +
    cargas.map(c => `• ${esc(fechaYHora(c.creada))} (${haceCuanto(c.creada, ahoraMs)}): ${c.pendientes} movimiento${c.pendientes === 1 ? '' : 's'}`).join('\n') +
    '\n¿Cuál quieres terminar ahora?';
}

export function tecladoAviso(cargas, recordatorio) {
  const filas = cargas.length === 1
    ? [[{ text: 'Sí, revisar ahora', callback_data: `epr_${cargas[0].id}` }, { text: 'Más tarde', callback_data: 'epl_x' }]]
    : [
      ...cargas.map(c => [{ text: `Revisar ${fechaYHora(c.creada)}`.slice(0, 40), callback_data: `epr_${c.id}` }]),
      [{ text: 'Más tarde', callback_data: 'epl_x' }]
    ];
  filas.push([{ text: recordatorio ? 'Apagar recordatorio diario' : 'Activar recordatorio diario', callback_data: 'epo_x' }]);
  filas.push(botonCerrar());
  return filas;
}

/** La pregunta de un movimiento en espera */
export function textoMovimiento(m, { indice, total, encabezado = null }, esc = (t) => t) {
  const cuota = m.cuota ? ` · cuota ${m.cuota.numero}/${m.cuota.total}` : '';
  return [
    encabezado ?? `<b>Movimiento ${indice} de ${total}</b>`,
    `${esc(m.fecha.split('-').reverse().join('-'))} · <b>${dinero(m.monto)}</b> (${m.tipo === 'abono' ? 'abono' : 'cargo'})${cuota}`,
    esc(m.descripcion),
    `Categoría: ${m.categoria ? esc(m.categoria) : 'sin categoría'}`,
    `Cuenta: ${m.cuenta ? esc(m.cuenta) : 'sin cuenta'}`,
    ...(m.motivo ? [`<i>Duda: ${esc(m.motivo)}</i>`] : [])
  ].join('\n');
}

export function tecladoMovimiento(m, cargaId, { recordar = null } = {}) {
  if (m.motivo_codigo === 'posible_traspaso') {
    return [
      [{ text: 'Sí es el mismo', callback_data: `epa_${m.id}` }, { text: 'No son distintos', callback_data: `epd_${m.id}` }],
      botonCerrar()
    ];
  }
  if (m.motivo_codigo === 'traspaso_sin_par') {
    return [
      [{ text: 'Sigo esperando el otro lado', callback_data: `epa_${m.id}` }, { text: 'No es un traspaso', callback_data: `epd_${m.id}` }],
      botonCerrar()
    ];
  }
  if (m.motivo_codigo === 'cuota_mp') {
    return [
      [{ text: 'Crear el pago por partes', callback_data: `epa_${m.id}` }, { text: 'Es un gasto', callback_data: `eph_${m.id}` }],
      botonCerrar()
    ];
  }
  if (m.motivo_codigo === 'pago_fijo_persona') {
    return [
      [{ text: 'Sí', callback_data: `epa_${m.id}` }, { text: 'No', callback_data: `epd_${m.id}` }],
      [{ text: 'Sí, junto con otra cosa', callback_data: `epJ_${m.id}` }],
      botonCerrar()
    ];
  }
  if (m.motivo_codigo === 'propuesta_fijo') {
    return [
      [{ text: 'Sí, marcarlo como fijo', callback_data: `epa_${m.id}` }, { text: 'No', callback_data: `epd_${m.id}` }],
      botonCerrar()
    ];
  }
  if (m.motivo_codigo === 'cartola_adelantada') {
    return [
      [{ text: 'Sí, dejar para después', callback_data: `eps_${m.id}` }],
      [{ text: 'No, buscar el pago ahora', callback_data: `epx_${m.id}` }],
      botonCerrar()
    ];
  }
  if (m.motivo_codigo === 'pago_cartola') {
    const candidatos = m.datos?.candidatos ?? [];
    if (candidatos.length <= 1) {
      return [
        [{ text: 'Sí', callback_data: `epa_${m.id}` }, { text: 'No', callback_data: `epd_${m.id}` }],
        botonCerrar()
      ];
    }
    const etiqueta = (c) => {
      const f = String(c.fecha ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
      const dia = f ? `${f[3]}-${f[2]}` : String(c.fecha ?? '');
      const glosa = String(c.descripcion ?? '').replace(/\s+/g, ' ').slice(0, 22);
      return `${dia} ${dinero(c.monto)} ${glosa}`.trim().slice(0, 60);
    };
    return [
      ...candidatos.map((c) => [{ text: etiqueta(c), callback_data: `epq_${m.id}_${c.id}` }]),
      [{ text: 'Ninguno', callback_data: `epd_${m.id}` }],
      botonCerrar()
    ];
  }
  if (m.motivo_codigo === 'cartola_sin_vencer' && m.compra_cuota_id) {
    return [
      [{ text: 'Sí, ya la pagué', callback_data: `epy_${m.id}` }, { text: 'No, aún no', callback_data: `epn_${m.id}` }],
      [{ text: 'Corregir: van … pagadas', callback_data: `epz_${m.id}` }],
      botonCerrar()
    ];
  }
  return [
    [{ text: 'Aceptar', callback_data: `epa_${m.id}` }, { text: 'Descartar', callback_data: `epd_${m.id}` }],
    [{ text: 'Cambiar categoría', callback_data: `epc_${m.id}` }, { text: 'Cambiar cuenta', callback_data: `epu_${m.id}` }],
    [{ text: 'Editar monto', callback_data: `epm_${m.id}` }],
    ...(recordar ? [[{ text: 'Recordar para esta glosa', callback_data: `epR_${m.id}_${recordar}` }]] : []),
    [{ text: 'Aceptar todos los que quedan sin dudas', callback_data: `ept_${cargaId ?? 0}` }],
    botonCerrar()
  ];
}

/** El texto de un grupo: «COMISION ADMINISTRACION MENSUAL · 6 movimientos · $17.130 en total» */
export function textoGrupo(grupo, { encabezado }, esc = (t) => t) {
  const r = grupo.representante;
  const fechas = grupo.movimientos.map(m => m.fecha).sort();
  const corta = (f) => f.split('-').reverse().slice(0, 2).join('-');
  return [
    encabezado,
    `<b>${esc(glosaVisible(r.descripcion))}</b> · ${grupo.n} movimientos · ${dinero(grupo.total)} en total`,
    `${r.tipo === 'abono' ? 'Abonos' : 'Cargos'} del ${corta(fechas[0])}${fechas.at(-1) !== fechas[0] ? ` al ${corta(fechas.at(-1))}` : ''}`,
    `Cuenta: ${r.cuenta ? esc(r.cuenta) : 'sin cuenta'}`,
    `Categoría: ${grupo.movimientos.every(m => m.categoria_id === r.categoria_id) && r.categoria ? esc(r.categoria) : 'sin categoría'}`,
    ...(grupo.duda ? [`<i>Duda: ${esc(grupo.movimientos.filter(esDudaReal).map(razonDeDuda).filter((x, i, a) => a.indexOf(x) === i).join(', '))}</i>`] : [])
  ].join('\n');
}

export function tecladoGrupo(grupo, cargaId, { recordar = null } = {}) {
  const rep = grupo.representante.id;
  return [
    [{ text: 'Aceptar todos', callback_data: `epe_${rep}` }, { text: 'Cambiar categoría', callback_data: `epg_${rep}` }],
    [{ text: 'Ver uno por uno', callback_data: `epj_${rep}` }, { text: 'Descartar todos', callback_data: `epp_${rep}` }],
    ...(recordar ? [[{ text: 'Recordar para esta glosa', callback_data: `epR_${rep}_${recordar}` }]] : []),
    [{ text: 'Aceptar todos los que quedan sin dudas', callback_data: `ept_${cargaId ?? 0}` }],
    botonCerrar()
  ];
}

// ---------------------------------------------------------------------------
// Revisión por bloques: compras en cuotas y otros cobros
// ---------------------------------------------------------------------------

/** Cuántas líneas caben en una página del mensaje «¿Estos cobros son correctos?» */
export const LINEAS_POR_PAGINA = 30;
const MAX_COMPRAS_EN_MENSAJE = 25;

/** El mensaje con todas las compras en cuotas detectadas, una línea por compra */
export function textoResumenCuotas(compras, { encabezado = null, nota = null } = {}, esc = (t) => t) {
  const cuotas = compras.reduce((s, c) => s + c.n, 0);
  const visibles = compras.slice(0, MAX_COMPRAS_EN_MENSAJE);
  return [
    ...(encabezado ? [encabezado] : []),
    `<b>Compras en cuotas</b> · ${compras.length} ${compras.length === 1 ? 'compra' : 'compras'}, ${cuotas} ${cuotas === 1 ? 'cuota' : 'cuotas'} en esta carga`,
    '',
    ...visibles.map(c => `• ${esc(c.linea)}.`),
    ...(compras.length > visibles.length ? [`… y ${compras.length - visibles.length} más.`] : []),
    '',
    '¿Son tuyas? Al confirmar creo o actualizo sus pagos por partes.',
    ...(nota ? [`<i>${esc(nota)}</i>`] : [])
  ].join('\n');
}

export function tecladoResumenCuotas(cargaId) {
  return [
    [{ text: 'Confirmar todas', callback_data: `epC_${cargaId ?? 0}` }],
    [{ text: 'Revisar una por una', callback_data: `epV_${cargaId ?? 0}` }, { text: 'Ninguna es mía', callback_data: `epN_${cargaId ?? 0}` }],
    botonCerrar()
  ];
}

/** Las páginas de una lista de grupos (30 líneas cada una) */
export function paginar(lista, porPagina = LINEAS_POR_PAGINA) {
  const paginas = [];
  for (let i = 0; i < lista.length; i += porPagina) paginas.push(lista.slice(i, i + porPagina));
  return paginas.length > 0 ? paginas : [[]];
}

/** El mensaje «¿Estos cobros son correctos? ¿Son tuyos?», con los cobros agrupados por glosa normalizada (cantidad y total) */
export function textoOtrosCobros(grupos, { pagina = 0, marcados = new Set(), modoMarcar = false, conDudas = 0, nota = null } = {}, esc = (t) => t) {
  const paginas = paginar(grupos);
  const p = Math.min(Math.max(0, pagina), paginas.length - 1);
  // El encabezado cuenta solo cargos, en positivo: un abono no es un cobro (los de tarjeta de crédito son pago_tarjeta y ni llegan aquí)
  const cargos = grupos.filter(g => g.tipo !== 'abono');
  const abonos = grupos.length - cargos.length;
  const cobros = cargos.reduce((s, g) => s + g.n, 0);
  const total = cargos.reduce((s, g) => s + Math.abs(g.total), 0);
  const lineas = paginas[p].map((g, i) => {
    const num = p * LINEAS_POR_PAGINA + i + 1;
    const marca = marcados.has(g.clave) ? '✗ ' : '';
    return `${marca}${num}. ${esc(g.glosa)} · ${g.n} ${g.n === 1 ? 'cobro' : 'cobros'} · ${g.tipo === 'abono' ? '+' : ''}${dinero(g.total)}${g.cuenta ? ` · ${esc(g.cuenta)}` : ''}`;
  });
  return [
    `<b>¿Estos cobros son correctos? ¿Son tuyos?</b>`,
    `${cobros} ${cobros === 1 ? 'cobro' : 'cobros'} en ${cargos.length} ${cargos.length === 1 ? 'glosa' : 'glosas'} · ${dinero(total)}${paginas.length > 1 ? ` · página ${p + 1} de ${paginas.length}` : ''}`,
    ...(abonos > 0 ? [`<i>Además ${abonos} ${abonos === 1 ? 'glosa de abonos' : 'glosas de abonos'} de otras cuentas, que no suman.</i>`] : []),
    '',
    ...lineas,
    ...(modoMarcar ? ['', 'Toca el número de los que NO son tuyos (✗); después «Listo».'] : []),
    ...(conDudas > 0 ? ['', `<i>Hay ${conDudas} con dudas (duplicado, cuenta incierta...): esos los reviso después uno por uno.</i>`] : []),
    ...(nota ? [`<i>${esc(nota)}</i>`] : [])
  ].join('\n');
}

export function tecladoOtrosCobros(grupos, cargaId, { pagina = 0, modoMarcar = false, marcados = new Set() } = {}) {
  const id = cargaId ?? 0;
  const paginas = paginar(grupos);
  const p = Math.min(Math.max(0, pagina), paginas.length - 1);
  const filas = [];
  if (modoMarcar) {
    const numeros = paginas[p].map((g, i) => ({ text: `${marcados.has(g.clave) ? '✗ ' : ''}${p * LINEAS_POR_PAGINA + i + 1}`, callback_data: `epK_${id}_${p * LINEAS_POR_PAGINA + i}` }));
    for (let i = 0; i < numeros.length; i += 6) filas.push(numeros.slice(i, i + 6));
  }
  if (paginas.length > 1) {
    filas.push([
      ...(p > 0 ? [{ text: 'Anterior', callback_data: `epP_${id}_${p - 1}` }] : []),
      ...(p < paginas.length - 1 ? [{ text: 'Siguiente', callback_data: `epP_${id}_${p + 1}` }] : [])
    ]);
  }
  if (modoMarcar) filas.push([{ text: marcados.size > 0 ? `Listo: descartar ${marcados.size} y aceptar el resto` : 'Listo: aceptar todos', callback_data: `epG_${id}` }]);
  else {
    filas.push([{ text: 'Sí, todos', callback_data: `epO_${id}` }]);
    filas.push([{ text: 'Revisar uno por uno', callback_data: `epU_${id}` }, { text: 'Marcar cuáles no', callback_data: `epM_${id}` }]);
  }
  filas.push(botonCerrar());
  return filas;
}

// ---------------------------------------------------------------------------
// Módulo
// ---------------------------------------------------------------------------

export function crearCargasBot(ctx) {
  const { bot, enviar, editar, responderCallback, esc, esChatAutorizado } = ctx;
  const registro = (t) => console.error(`[cargas/bot] ${t}`);

  // chatId -> { cargaId }: la carga que se está revisando
  const revisiones = new Map();
  // chatId -> movimientoId: esperando que se escriba el monto nuevo
  const esperandoMonto = new Map();
  const esperandoCuotas = new Map();

  const chatPrincipal = () => ctx.chatId();

  async function borrarMensaje(chatId, messageId) {
    try {
      await bot.deleteMessage(chatId, messageId);
    } catch {
      // ya no existe
    }
  }

  async function conVencimiento(chatId, texto, teclado, acciones = null) {
    const enviado = await enviar(chatId, texto, { reply_markup: { inline_keyboard: teclado } });
    ctx.botonesTemporales?.registrar({
      chatId, messageId: enviado?.message_id, venceEn: Date.now() + VIDA_PREGUNTA_MS, texto,
      aviso: 'Estos botones ya no están disponibles: /pendientes retoma la revisión.',
      acciones: acciones ?? teclado.flat().map(b => b.callback_data).filter(Boolean)
    });
    return enviado;
  }

  // ----- Aviso -----

  /**
   * Avisa que hay cargas listas. Si ya hay un aviso del mismo día para otra carga en espera, se actualiza ese mismo mensaje con la lista completa; si ya
   * no se puede editar, se borra y se manda uno nuevo.
   */
  async function avisar(carga) {
    const chatId = chatPrincipal();
    if (!chatId) return;
    // Los archivos que no se pudieron leer o eran idénticos a otros: el aviso dice cuáles y por qué
    const problemas = (carga.archivos ?? []).filter(a => a.estado && a.estado !== 'ok').slice(0, 8);
    const lineaProblemas = problemas.length
      ? `\n\n${problemas.map(a => `• ${esc(a.nombre)}: ${esc(a.causa ?? a.estado)}`).join('\n')}`
      : '';
    if (carga.estado === 'error') {
      await enviar(chatId, `No pude analizar la carga del ${esc(fechaYHora(carga.creada))}.\n${esc(carga.error?.paso ?? 'analizar')}: ${esc(carga.error?.causa ?? 'sin detalle')}${lineaProblemas}`, {
        reply_markup: { inline_keyboard: [botonCerrar()] }
      });
      return;
    }
    if (carga.estado === 'terminada') {
      await enviar(chatId, `Terminé de analizar la carga del ${esc(fechaYHora(carga.creada))}: no encontré movimientos nuevos.${lineaProblemas}`, { reply_markup: { inline_keyboard: [botonCerrar()] } });
      return;
    }
    await actualizarAviso(chatId, { nueva: carga });
    if (lineaProblemas) await enviar(chatId, `Algunos archivos de esa carga no se analizaron:${lineaProblemas}`, { reply_markup: { inline_keyboard: [botonCerrar()] } });
    // El texto de la carga no calzó con una sola cuenta: se pregunta UNA vez para toda la carga (no por movimiento)
    const pregunta = carga.resumen?.pregunta_cuenta;
    if (pregunta) {
      let candidatos = pregunta.candidatos ?? [];
      if (candidatos.length === 0) candidatos = (await listarCuentasConBanco()).map(c => ({ id: Number(c.id), nombre: c.nombre })).slice(0, 12);
      await enviar(chatId,
        `${pregunta.estado === 'ambigua' ? `«${esc(pregunta.texto)}» calza con más de una cuenta` : `No encontré ninguna cuenta que calce con «${esc(pregunta.texto)}»`}. ` +
        'Elige de cuál son los movimientos de esa carga que quedaron sin cuenta (una sola vez para todos):',
        { reply_markup: { inline_keyboard: [...candidatos.map(c => [{ text: String(c.nombre).slice(0, 40), callback_data: `epQ_${carga.id}_${c.id}` }]), botonCerrar()] } }
      );
    }
  }

  async function actualizarAviso(chatId, { nueva = null, texto = null } = {}) {
    const lista = await cargasEnEspera();
    if (lista.length === 0) return;
    const hoy = fechaHoySantiago();
    const previa = lista.find(c => c.aviso && c.id !== nueva?.id && fechaHoySantiago(new Date(c.creada)) === hoy);
    const recordatorio = lista.every(c => c.recordatorio);
    const cuerpo = (texto ?? textoAviso(lista, Date.now(), esc));
    const opciones = { reply_markup: { inline_keyboard: tecladoAviso(lista, recordatorio) } };

    let enviado = null;
    if (previa?.aviso) {
      const editado = await editar(cuerpo, { chat_id: previa.aviso.chat_id, message_id: previa.aviso.message_id, ...opciones });
      if (editado) enviado = { message_id: previa.aviso.message_id };
      else await borrarMensaje(previa.aviso.chat_id, previa.aviso.message_id);
    }
    if (!enviado) enviado = await enviar(chatId, cuerpo, opciones);
    if (enviado?.message_id) for (const c of lista) await guardarAviso(c.id, chatId, enviado.message_id);
  }

  // ----- Revisión: un solo mensaje que se edita, con un contador -----

  /** La sesión de revisión del chat: { cargaId, messageId, total, nota, sinAgrupar, recordar } */
  async function abrirSesion(chatId, cargaId, messageId = null, etapa = 'detalle') {
    const pendientes = await pendientesDeTodas({ cargaId });
    // etapa: 'cuotas' (el resumen de compras en cuotas) -> 'otros' (los demás cobros, agrupados) -> 'detalle' (uno por uno o por grupo, lo que quede)
    const sesion = { cargaId, messageId, total: pendientes.length, nota: null, sinAgrupar: new Set(), recordar: null, etapa, pagina: 0, marcar: false, marcados: new Set() };
    revisiones.set(chatId, sesion);
    return sesion;
  }

  async function revisar(chatId, cargaId) {
    const carga = await obtenerCarga(cargaId);
    if (!carga || ['cancelada', 'terminada', 'error'].includes(carga.estado)) {
      await enviar(chatId, 'Esa carga ya no está pendiente.');
      return;
    }
    await abrirSesion(chatId, cargaId, null, 'cuotas');
    if (carga.estado === 'en_espera') await fijarEstadoCarga(cargaId, 'resolviendo');
    registro(`revisión de la carga ${cargaId}`);
    await avanzar(chatId);
  }

  /** Pinta (o repinta) el mensaje de la revisión: lo edita y, si ya no se puede editar, manda uno nuevo */
  async function pintar(chatId, sesion, texto, teclado) {
    const opciones = { reply_markup: { inline_keyboard: teclado } };
    let enviado = null;
    if (sesion.messageId) {
      const editado = await editar(texto, { chat_id: chatId, message_id: sesion.messageId, ...opciones });
      if (editado) enviado = { message_id: sesion.messageId };
    }
    if (!enviado) enviado = await enviar(chatId, texto, opciones);
    if (enviado?.message_id) {
      sesion.messageId = enviado.message_id;
      ctx.botonesTemporales?.registrar({
        chatId, messageId: enviado.message_id, venceEn: Date.now() + VIDA_PREGUNTA_MS, texto,
        aviso: 'Estos botones ya no están disponibles: /pendientes retoma la revisión.',
        acciones: teclado.flat().map(b => b.callback_data).filter(Boolean)
      });
    }
  }

  /**
   * Muestra lo que sigue: primero los grupos más grandes, después las dudas reales y al final los sueltos. `nota` es una línea con lo último que pasó.
   * `enfocar`: un movimiento que se acaba de cambiar (categoría, cuenta, monto): se vuelve a mostrar ese mismo en vez de saltar a otro.
   */
  async function avanzar(chatId, nota = null, { enfocar = null } = {}) {
    const sesion = revisiones.get(chatId);
    if (!sesion) return;
    if (nota !== null) sesion.nota = nota || null;
    const pendientes = await pendientesDeTodas({ cargaId: sesion.cargaId });
    const revisados = Math.max(0, sesion.total - pendientes.length);
    const encabezado = `<b>Revisión · ${revisados} de ${sesion.total}</b>`;
    const lineaNota = sesion.nota ? `\n<i>${esc(sesion.nota)}</i>` : '';

    if (pendientes.length === 0) {
      revisiones.delete(chatId);
      let resumen = `Revisé ${sesion.total}.`;
      if (sesion.cargaId) {
        const carga = await obtenerCarga(sesion.cargaId);
        const n = (e) => carga.movimientos.filter(m => m.estado === e).length;
        await fijarEstadoCarga(sesion.cargaId, 'terminada');
        resumen = `Listo: terminé la carga. Aceptados ${n('aceptado') + n('editado')}, descartados ${n('descartado')}.`;
      }
      const final = `${resumen}${lineaNota}`;
      if (sesion.messageId) {
        const editado = await editar(final, { chat_id: chatId, message_id: sesion.messageId, reply_markup: { inline_keyboard: [botonCerrar()] } });
        if (!editado) await enviar(chatId, final, { reply_markup: { inline_keyboard: [botonCerrar()] } });
      } else await enviar(chatId, final, { reply_markup: { inline_keyboard: [botonCerrar()] } });
      return;
    }

    if (!enfocar && sesion.etapa !== 'detalle' && await pintarEtapa(chatId, sesion, pendientes, lineaNota)) return;

    const items = ordenarYAgrupar(pendientes, { sinAgrupar: sesion.sinAgrupar });
    const it = (enfocar ? items.find(x => x.ids.includes(Number(enfocar))) : null) ?? items[0];
    const recordar = sesion.recordar && it.ids.includes(sesion.recordar.id) ? sesion.recordar.cat : null;
    if (sesion.recordar && !recordar) sesion.recordar = null;
    if (it.grupo) {
      await pintar(chatId, sesion, `${textoGrupo(it, { encabezado }, esc)}${lineaNota}`, tecladoGrupo(it, sesion.cargaId, { recordar }));
    } else {
      await pintar(chatId, sesion, `${textoMovimiento(it.representante, { encabezado }, esc)}${lineaNota}`, tecladoMovimiento(it.representante, sesion.cargaId, { recordar }));
    }
  }

  // ----- Etapas: compras en cuotas y otros cobros, por bloques -----

  /** Los cobros que se revisan en bloque en la etapa «otros»: ni cuotas de tarjeta, ni flujos especiales, ni dudas reales */
  async function cobrosEnBloque(pendientes) {
    const { restantes } = await resumirCuotas(pendientes);
    const libres = restantes.filter(m => !esFlujoEspecial(m));
    return { sinDudas: libres.filter(m => !esDudaReal(m)), conDudas: libres.filter(esDudaReal).length };
  }

  /** Pinta el mensaje de la etapa actual; false si ya no hay nada que mostrar en ella (y pasa a la siguiente) */
  async function pintarEtapa(chatId, sesion, pendientes, lineaNota) {
    if (sesion.etapa === 'cuotas') {
      const { compras } = await resumirCuotas(pendientes);
      if (compras.length > 0) {
        sesion.compras = compras;
        const cuerpo = textoResumenCuotas(compras, { nota: sesion.nota }, esc);
        await pintar(chatId, sesion, cuerpo, tecladoResumenCuotas(sesion.cargaId));
        return true;
      }
      sesion.etapa = 'otros';
    }
    if (sesion.etapa === 'otros') {
      const { sinDudas, conDudas } = await cobrosEnBloque(pendientes);
      if (sinDudas.length > 0) {
        const grupos = agruparOtrosCobros(sinDudas, { glosaVisible, claveDeGrupo, esDudaReal });
        sesion.grupos = grupos;
        sesion.pagina = Math.min(sesion.pagina ?? 0, paginar(grupos).length - 1);
        await pintar(chatId, sesion, textoOtrosCobros(grupos, { pagina: sesion.pagina, marcados: sesion.marcados, modoMarcar: sesion.marcar, conDudas, nota: sesion.nota }, esc),
          tecladoOtrosCobros(grupos, sesion.cargaId, { pagina: sesion.pagina, modoMarcar: sesion.marcar, marcados: sesion.marcados }));
        return true;
      }
      sesion.etapa = 'detalle';
    }
    return false;
  }

  /** Cierra el mensaje de una etapa (sin botones) y pasa a la siguiente en un mensaje nuevo */
  async function pasarA(chatId, sesion, etapa, textoCierre) {
    if (sesion.messageId && textoCierre) await editar(textoCierre, { chat_id: chatId, message_id: sesion.messageId, reply_markup: { inline_keyboard: [] } });
    sesion.messageId = null;
    sesion.etapa = etapa;
    sesion.nota = null;
    sesion.pagina = 0;
    sesion.marcar = false;
    sesion.marcados = new Set();
    await avanzar(chatId);
  }

  /** «Confirmar todas»: acepta las cuotas de todas las compras detectadas (crea o actualiza sus pagos por partes) y busca el pago de sus cartolas */
  async function confirmarCuotas(chatId, cargaId) {
    const sesion = revisiones.get(chatId);
    const { compras } = await resumirCuotas(await pendientesDeTodas({ cargaId: cargaId || null }));
    let aceptadas = 0;
    let fallidas = 0;
    for (const c of compras) {
      for (const id of c.ids) {
        const r = await aceptarEspera(id, { forzarCuota: true });
        if (r.ok) aceptadas++;
        else fallidas++;
      }
    }
    const creadas = compras.filter(c => !c.compra_id).length;
    let pagos = '';
    try {
      const sincro = await import('../sincronizacion.js');
      const r = await sincro.buscarPagosDeCartolasCargadas?.();
      if (r?.texto) pagos = ` ${r.texto}`;
    } catch (error) {
      registro(`búsqueda de pagos fallida (${error.code ?? error.name})`);
    }
    const texto = `<b>Compras en cuotas</b>: confirmé ${aceptadas} ${aceptadas === 1 ? 'cuota' : 'cuotas'} de ${compras.length} ${compras.length === 1 ? 'compra' : 'compras'} (${creadas} ${creadas === 1 ? 'nueva' : 'nuevas'}, ${compras.length - creadas} ya existían).${fallidas ? ` No pude con ${fallidas}: quedan para revisar.` : ''}${esc(pagos)}`;
    if (sesion) await pasarA(chatId, sesion, 'otros', texto);
  }

  /** «Ninguna es mía»: descarta todas las cuotas detectadas (después de confirmarlo) */
  async function descartarCuotas(chatId, cargaId) {
    const sesion = revisiones.get(chatId);
    const { compras } = await resumirCuotas(await pendientesDeTodas({ cargaId: cargaId || null }));
    let n = 0;
    for (const c of compras) for (const id of c.ids) { await descartarEspera(id); n++; }
    if (sesion) await pasarA(chatId, sesion, 'otros', `<b>Compras en cuotas</b>: descarté ${n} ${n === 1 ? 'cuota' : 'cuotas'} (no eran tuyas).`);
  }

  /** «Sí, todos» / «Listo» de los otros cobros: acepta los no marcados y descarta los marcados */
  async function resolverOtros(chatId, cargaId) {
    const sesion = revisiones.get(chatId);
    const { sinDudas } = await cobrosEnBloque(await pendientesDeTodas({ cargaId: cargaId || null }));
    const grupos = agruparOtrosCobros(sinDudas, { glosaVisible, claveDeGrupo, esDudaReal });
    let aceptados = 0;
    let descartados = 0;
    let quedan = 0;
    for (const g of grupos) {
      const descartar = sesion?.marcados?.has(g.clave);
      for (const id of g.ids) {
        if (descartar) { await descartarEspera(id); descartados++; continue; }
        const r = await aceptarEspera(id);
        if (r.ok) aceptados++;
        else quedan++;
      }
    }
    const texto = `<b>Otros cobros</b>: acepté ${aceptados}${descartados ? `, descarté ${descartados}` : ''}${quedan ? `; quedan ${quedan} para revisar uno por uno` : ''}.`;
    if (sesion) await pasarA(chatId, sesion, 'detalle', texto);
  }

  /** Lo que se resolvió: se sigue con lo que viene. Un «Aceptado» o «Descartado» suelto no se manda: el contador ya lo dice. */
  async function resolver(chatId, messageId, textoFinal) {
    const silencio = /^(Aceptado: lo guardé como movimiento\.|Descartado\.)$/.test(textoFinal ?? '');
    await avanzar(chatId, silencio ? '' : textoFinal);
  }

  /** Los movimientos pendientes que forman el mismo grupo que `rep` (misma glosa, cuenta y sentido, en su carga) */
  async function miembrosDelGrupo(repId) {
    const rep = await obtenerEspera(repId);
    if (!rep || rep.estado !== 'pendiente') return [];
    const clave = claveDeGrupo(rep);
    if (!clave) return [rep];
    return (await pendientesDeTodas({ cargaId: rep.carga_id })).filter(m => claveDeGrupo(m) === clave);
  }

  async function aceptar(chatId, messageId, id, opciones = {}) {
    const r = await aceptarEspera(id, opciones);
    if (r.motivo === 'faltan_cuotas') {
      esperandoCuotas.set(chatId, id);
      await editar('¿Cuántas cuotas faltan, contando este pago? Escribe el número.', { chat_id: chatId, message_id: messageId });
      return undefined;
    }
    if (r.ok) return resolver(chatId, messageId, r.ligado ? 'Listo: lo marqué como pago de esa cartola.' : 'Aceptado: lo guardé como movimiento.');
    if (r.motivo === 'ya_resuelto') return resolver(chatId, messageId, '');
    if (r.motivo === 'sin_cuenta') {
      await editar('No sé de qué cuenta es: elige una.', { chat_id: chatId, message_id: messageId });
      return elegirCuenta(chatId, messageId, id);
    }
    if (r.motivo === 'duplicada') return resolver(chatId, messageId, 'Esa cuota ya estaba registrada: no la dupliqué.');
    if (r.motivo === 'cuota_no_calza') {
      await editar(`Esta cuota no es la que toca (toca la ${r.esperada}). ¿La registro igual y dejo el contador en ese número?`, {
        chat_id: chatId, message_id: messageId,
        reply_markup: { inline_keyboard: [[{ text: 'Sí, registrar igual', callback_data: `epf_${id}` }, { text: 'Descartar', callback_data: `epd_${id}` }]] }
      });
      return undefined;
    }
    return resolver(chatId, messageId, 'No pude guardarlo.');
  }

  async function elegirCategoria(chatId, messageId, id, { grupo = false } = {}) {
    const categorias = await listarCategorias();
    const filas = [];
    for (let i = 0; i < categorias.length && i < 24; i += 2) {
      filas.push(categorias.slice(i, i + 2).map(c => ({ text: c.nombre.slice(0, 24), callback_data: `${grupo ? 'epi' : 'epk'}_${id}_${c.id}` })));
    }
    filas.push([{ text: 'Volver', callback_data: `epb_${id}` }, ...botonCerrar()]);
    await editar(grupo ? '¿Qué categoría le pongo a todo el grupo?' : '¿Qué categoría le pongo?', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: filas } });
  }

  async function elegirCuenta(chatId, messageId, id) {
    const cuentas = await listarCuentasConBanco();
    const filas = cuentas.slice(0, 20).map(c => [{ text: `${c.nombre}${c.ultimos4 ? ` ****${c.ultimos4}` : ''}`.slice(0, 40), callback_data: `epv_${id}_${c.id}` }]);
    filas.push([{ text: 'Volver', callback_data: `epb_${id}` }, ...botonCerrar()]);
    await editar('¿De qué cuenta es?', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: filas } });
  }

  /** «Aceptar todos los que quedan sin dudas»: una categoría faltante o incierta no es una duda; se acepta como «Sin categoría» */
  async function aceptarLosSinDudas(chatId, cargaId) {
    const r = await aceptarSinDudas({ cargaId: cargaId || null });
    registro(`aceptados sin dudas: ${r.aceptados}, quedan ${r.quedan.length}`);
    await avanzar(chatId, textoResultadoSinDudas(r));
  }

  async function aceptarGrupo(chatId, repId) {
    const miembros = await miembrosDelGrupo(repId);
    let aceptados = 0;
    const quedan = {};
    for (const m of miembros) {
      const r = await aceptarEspera(m.id);
      if (r.ok) aceptados++;
      else quedan[r.motivo === 'sin_cuenta' ? 'cuenta incierta' : 'no se pudo guardar'] = (quedan[r.motivo === 'sin_cuenta' ? 'cuenta incierta' : 'no se pudo guardar'] ?? 0) + 1;
    }
    const resto = Object.entries(quedan).map(([razon, n]) => `${n} ${razon}`).join(', ');
    await avanzar(chatId, `Acepté ${aceptados} de ${miembros.length}${resto ? `; quedan: ${resto}` : ''}.`);
  }

  // ----- Cartola sin vencer -----

  async function textoSinVencer(m) {
    const compra = m.compra_cuota_id ? await obtenerCompra(m.compra_cuota_id) : null;
    return textoPreguntaSinVencer({ mes: m.fecha.slice(0, 7), vence: m.vence, numero: m.cuota?.numero, total: m.cuota?.total, compra: compra?.alias ?? m.descripcion });
  }

  async function yaPague(chatId, messageId, id) {
    const r = await aceptarEspera(id, { forzarCuota: true });
    const texto = r.ok ? 'Listo: registré la cuota como pagada.' : r.motivo === 'duplicada' ? 'Esa cuota ya estaba registrada.' : 'No pude registrar la cuota: falta la cuenta.';
    return resolver(chatId, messageId, texto);
  }

  async function aunNo(chatId, messageId, id) {
    await posponerHastaVencer(id);
    const m = await obtenerEspera(id);
    return resolver(chatId, messageId, `Entendido: la cuota queda en espera${m?.vence ? ` hasta su vencimiento (${fechaDMA(m.vence)}) y ese día te vuelvo a preguntar una vez` : ''}. El contador no cambia.`);
  }

  async function corregir(chatId, messageId, id) {
    const m = await obtenerEspera(id);
    const compra = m?.compra_cuota_id ? await obtenerCompra(m.compra_cuota_id) : null;
    if (!compra) return resolver(chatId, messageId, 'No encontré la compra en cuotas.');
    const total = Number(compra.total_cuotas);
    const numeros = [];
    for (let n = Math.max(0, Number(compra.cuotas_pagadas) - 2); n <= Math.min(total, Number(compra.cuotas_pagadas) + 3); n++) numeros.push(n);
    await editar(`¿Cuántas cuotas de <b>${esc(compra.alias)}</b> van pagadas? (hoy ${compra.cuotas_pagadas}/${total})`, {
      chat_id: chatId, message_id: messageId,
      reply_markup: { inline_keyboard: [numeros.map(n => ({ text: String(n), callback_data: `epw_${id}_${n}` })), botonCerrar()] }
    });
    return undefined;
  }

  // ----- Callbacks y texto -----

  async function manejarCallback(cb, chatId, data) {
    const m = /^ep([a-zA-Z])_(.+)$/.exec(data);
    if (!m) return false;
    if (!esChatAutorizado(chatId)) {
      await responderCallback(cb.id, { text: 'No autorizado' });
      return true;
    }
    const messageId = cb.message.message_id;
    const [, tipo, resto] = m;
    await responderCallback(cb.id, {});
    try {
      const [a, b] = resto.split('_');
      const id = Number(a);
      // Un botón de un mensaje viejo (o tras reiniciar el bot): la revisión se retoma desde ese movimiento, en ese mismo mensaje
      if (!['r', 'l', 'o', 'Q'].includes(tipo) && !revisiones.has(chatId)) {
        const deCarga = 'tCVNDWOUMKGP'.includes(tipo);
        const carga = deCarga ? id : (await obtenerEspera(id))?.carga_id ?? null;
        await abrirSesion(chatId, carga || null, messageId, 'CVNDW'.includes(tipo) ? 'cuotas' : 'OUMKGP'.includes(tipo) ? 'otros' : 'detalle');
      }
      switch (tipo) {
        // Bloques: compras en cuotas (C V N D W) y otros cobros (O U M K G P); el número es la carga
        // La respuesta a la pregunta única de la carga: de qué cuenta son los movimientos que quedaron sin cuenta
        case 'Q': {
          const r = await asignarCuentaACarga(id, Number(b));
          await editar(`Listo: puse <b>${esc(r.cuenta)}</b> a ${r.asignados} movimiento${r.asignados === 1 ? '' : 's'} de esa carga.`, { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
          break;
        }
        // «Sí, junto con otra cosa»: la transferencia incluía un gasto fijo y algo más
        case 'J': {
          const r = await aceptarEspera(id, { junto: true });
          await resolver(chatId, messageId, r.ok ? 'Listo: el gasto fijo de ese mes queda pagado (el resto de la transferencia sigue como gasto).' : 'No pude registrarlo.');
          break;
        }
        case 'C': await confirmarCuotas(chatId, id); break;
        case 'V': {
          const sesion = revisiones.get(chatId);
          if (sesion) { sesion.etapa = 'detalle'; sesion.messageId = messageId; }
          await avanzar(chatId, '');
          break;
        }
        case 'N': {
          const cuotas = (await resumirCuotas(await pendientesDeTodas({ cargaId: id || null }))).compras.reduce((s, c) => s + c.n, 0);
          await editar(`¿Descarto las ${cuotas} cuotas detectadas? No se guardan.`, {
            chat_id: chatId, message_id: messageId,
            reply_markup: { inline_keyboard: [[{ text: 'Sí, descartarlas', callback_data: `epD_${id}` }, { text: 'Volver', callback_data: `epW_${id}` }]] }
          });
          break;
        }
        case 'D': await descartarCuotas(chatId, id); break;
        case 'W': await avanzar(chatId, ''); break;
        case 'O': await resolverOtros(chatId, id); break;
        case 'U': {
          const sesion = revisiones.get(chatId);
          if (sesion) { sesion.etapa = 'detalle'; sesion.messageId = messageId; }
          await avanzar(chatId, '');
          break;
        }
        case 'M': {
          const sesion = revisiones.get(chatId);
          if (sesion) { sesion.marcar = true; sesion.marcados = new Set(); }
          await avanzar(chatId, '');
          break;
        }
        case 'K': {
          const sesion = revisiones.get(chatId);
          const g = sesion?.grupos?.[Number(b)];
          if (g) sesion.marcados.has(g.clave) ? sesion.marcados.delete(g.clave) : sesion.marcados.add(g.clave);
          await avanzar(chatId, '');
          break;
        }
        case 'G': await resolverOtros(chatId, id); break;
        case 'P': {
          const sesion = revisiones.get(chatId);
          if (sesion) sesion.pagina = Number(b) || 0;
          await avanzar(chatId, '');
          break;
        }
        case 'r': {
          let cargaId = id;
          if (!cargaId) cargaId = (await cargasEnEspera())[0]?.id;
          if (!cargaId) return (await editar('No hay nada pendiente.', { chat_id: chatId, message_id: messageId }), true);
          await editar('Empiezo la revisión.', { chat_id: chatId, message_id: messageId });
          await revisar(chatId, cargaId);
          break;
        }
        case 'l':
          await editar('Entendido: queda en espera. /pendientes la retoma cuando quieras.', { chat_id: chatId, message_id: messageId });
          break;
        case 'o': {
          const lista = await cargasEnEspera();
          const activar = !lista.every(c => c.recordatorio);
          for (const c of lista) await fijarRecordatorio(c.id, activar);
          await actualizarAviso(chatId);
          break;
        }
        case 'a': await aceptar(chatId, messageId, id); break;
        case 'h': {
          const actual = await obtenerEspera(id);
          await guardarDatosEspera(id, { ...(actual?.datos ?? {}), como_gasto: true, clase: 'gasto' });
          await aceptar(chatId, messageId, id);
          break;
        }
        case 'f': await aceptar(chatId, messageId, id, { forzarCuota: true }); break;
        case 'd': await descartarEspera(id); await resolver(chatId, messageId, 'Descartado.'); break;
        case 'c': await elegirCategoria(chatId, messageId, id); break;
        case 'g': await elegirCategoria(chatId, messageId, id, { grupo: true }); break;
        case 'k': {
          const categorias = await listarCategorias();
          const cat = categorias.find(c => c.id === Number(b));
          if (cat) {
            await editarEspera(id, { categoria_id: cat.id, categoria: cat.nombre });
            const sesion = revisiones.get(chatId);
            if (sesion) sesion.recordar = { id, cat: cat.id };
          }
          await avanzar(chatId, '', { enfocar: id });
          break;
        }
        case 'i': {
          // La categoría para todo el grupo
          const categorias = await listarCategorias();
          const cat = categorias.find(c => c.id === Number(b));
          if (cat) {
            for (const mm of await miembrosDelGrupo(id)) await editarEspera(mm.id, { categoria_id: cat.id, categoria: cat.nombre });
            const sesion = revisiones.get(chatId);
            if (sesion) sesion.recordar = { id, cat: cat.id };
          }
          await avanzar(chatId, '', { enfocar: id });
          break;
        }
        case 'R': {
          // «Recordar para esta glosa»: crea una regla de categoría que las próximas cargas aplican solas
          const mov = await obtenerEspera(id);
          const r = mov ? await recordarRegla(mov.descripcion, Number(b)) : { ok: false, error: 'El movimiento ya no existe' };
          const sesion = revisiones.get(chatId);
          if (sesion) sesion.recordar = null;
          await avanzar(chatId, r.ok ? `Regla ${r.yaExistia ? 'ya existía' : 'creada'}: «${r.fragmento}» → ${r.categoria}. Las próximas cargas la aplican solas${r.aplicadas ? ` (y puse la categoría a ${r.aplicadas} que esperaban)` : ''}.` : `No pude crear la regla: ${r.error}.`, { enfocar: id });
          break;
        }
        case 'e': await aceptarGrupo(chatId, id); break;
        case 'p': {
          const miembros = await miembrosDelGrupo(id);
          for (const mm of miembros) await descartarEspera(mm.id);
          await avanzar(chatId, `Descarté ${miembros.length}.`);
          break;
        }
        case 'j': {
          // Ver uno por uno: ese grupo se deshace para esta revisión
          const mov = await obtenerEspera(id);
          const sesion = revisiones.get(chatId);
          const clave = mov ? claveDeGrupo(mov) : null;
          if (sesion && clave) sesion.sinAgrupar.add(clave);
          await avanzar(chatId, '', { enfocar: id });
          break;
        }
        case 'u': await elegirCuenta(chatId, messageId, id); break;
        case 'v': {
          const cuentas = await listarCuentasConBanco();
          const cuenta = cuentas.find(c => c.id === Number(b));
          if (cuenta) await editarEspera(id, { cuenta_id: cuenta.id, cuenta: cuenta.nombre });
          await avanzar(chatId, '', { enfocar: id });
          break;
        }
        case 'b': await avanzar(chatId, null, { enfocar: id }); break;
        case 'm':
          esperandoMonto.set(chatId, id);
          await editar('Escribe el monto correcto (solo el número, por ejemplo 12500).', { chat_id: chatId, message_id: messageId });
          break;
        case 't': await aceptarLosSinDudas(chatId, id); break;
        case 'y': await yaPague(chatId, messageId, id); break;
        case 'n': await aunNo(chatId, messageId, id); break;
        case 'z': await corregir(chatId, messageId, id); break;
        case 'q': {
          const r = await aceptarEspera(id, { movimientoPagoId: Number(b) });
          await resolver(chatId, messageId, r.ok ? 'Listo: lo marqué como pago de esa cartola.' : 'No pude ligarlo.');
          break;
        }
        case 's': {
          const r = await aceptarEspera(id);
          const hasta = r.hasta ? r.hasta.split('-').reverse().join('-') : '';
          await resolver(chatId, messageId, r.ok && hasta ? `Listo: la salto hasta el ${hasta}.` : (r.ok ? 'Ya estaba postergada.' : 'No pude postergarla.'));
          break;
        }
        case 'x': {
          const espera = await obtenerEspera(id);
          const r = await (await import('../sincronizacion.js')).buscarPagoCartolaAhora(id);
          if (espera?.carga_id) await cerrarSiCompleta(espera.carga_id);
          await resolver(chatId, messageId, r.texto || 'No pude buscar el pago.');
          break;
        }
        case 'w': {
          const mov = await obtenerEspera(id);
          const compra = mov?.compra_cuota_id ? await fijarCuotasPagadas(mov.compra_cuota_id, Number(b)) : null;
          await descartarEspera(id);
          await resolver(chatId, messageId, compra ? `Listo: ${compra.alias} queda con ${compra.cuotas_pagadas} pagadas.` : 'No encontré la compra.');
          break;
        }
        default:
          return false;
      }
    } catch (error) {
      await editar(describirError(error, 'resolver', 'el movimiento').usuario, { chat_id: chatId, message_id: messageId });
    }
    return true;
  }

  /** El monto nuevo que se escribe en el chat */
  async function manejarTexto(msg) {
    const chatId = msg.chat.id;
    const cuotaId = esperandoCuotas.get(chatId);
    if (cuotaId && msg.text) {
      esperandoCuotas.delete(chatId);
      const numero = Number(String(msg.text).replace(/[^\d]/g, ''));
      if (!Number.isInteger(numero) || numero < 1 || numero > 120) {
        await enviar(chatId, 'Escribe cuántas cuotas faltan, contando este pago (un número entre 1 y 120).');
        esperandoCuotas.set(chatId, cuotaId);
        return true;
      }
      const r = await aceptarEspera(cuotaId, { cuotasFaltan: numero });
      await enviar(chatId, r.ok ? 'Listo: creé el pago por partes de Mercado Pago y registré este abono.' : 'No pude crear el pago por partes.');
      return true;
    }
    const id = esperandoMonto.get(chatId);
    if (!id || !msg.text) return false;
    esperandoMonto.delete(chatId);
    const numero = Number(msg.text.replace(/[^\d]/g, ''));
    if (!Number.isFinite(numero) || numero <= 0) {
      await enviar(chatId, 'No entendí ese monto. Toca «Editar monto» de nuevo.');
      return true;
    }
    await editarEspera(id, { monto: numero });
    if (revisiones.has(chatId)) {
      await avanzar(chatId, '', { enfocar: id });
      return true;
    }
    const m = await obtenerEspera(id);
    await abrirSesion(chatId, m?.carga_id ?? null);
    await avanzar(chatId, '', { enfocar: id });
    return true;
  }

  /** /pendientes: retoma la revisión */
  async function pendientes(chatId) {
    const lista = await cargasEnEspera();
    if (lista.length === 0) {
      await enviar(chatId, 'No tienes cargas pendientes.', { reply_markup: { inline_keyboard: [botonCerrar()] } });
      return;
    }
    if (lista.length === 1) return revisar(chatId, lista[0].id);
    await enviar(chatId, textoAviso(lista, Date.now(), esc), { reply_markup: { inline_keyboard: tecladoAviso(lista, lista.every(c => c.recordatorio)) } });
    return undefined;
  }

  /** /cancelar (cancelarTodo): detiene la revisión y deja lo que falta en espera */
  async function cancelarFlujo(chatId) {
    let n = 0;
    if (esperandoMonto.delete(chatId)) n++;
    if (esperandoCuotas.delete(chatId)) n++;
    const sesion = revisiones.get(chatId);
    if (sesion) {
      revisiones.delete(chatId);
      const carga = await obtenerCarga(sesion.cargaId);
      if (carga?.estado === 'resolviendo') await fijarEstadoCarga(sesion.cargaId, 'en_espera');
      n++;
    }
    return n;
  }

  // ----- Recordatorios -----

  async function tic() {
    const chatId = chatPrincipal();
    if (!chatId) return;
    const hoy = fechaHoySantiago();
    // 1. Recordatorio diario de las 20:00: una vez al día, con el texto actualizado
    if (horaSantiago() >= HORA_RECORDATORIO) {
      const lista = (await cargasEnEspera()).filter(c => c.recordatorio && c.ultimo_recordatorio !== hoy && c.estado === 'en_espera');
      if (lista.length > 0) {
        await marcarRecordatorioEnviado(lista.map(c => c.id), hoy);
        await actualizarAviso(chatId);
      }
    }
    // 2. Cuotas de cartolas sin vencer que ya vencieron: se vuelve a preguntar una sola vez
    for (const m of await vencidosPorPreguntar(hoy)) {
      await marcarRepreguntado(m.id);
      const texto = (await textoSinVencer(m)).replace('aún no vence', 'ya venció');
      await conVencimiento(chatId, `${esc(texto)}`, tecladoMovimiento(m, m.carga_id ?? 0));
    }
  }

  function iniciar() {
    registrarAlTerminar((carga) => avisar(carga));
    registrarCancelador(async () => {
      const chatId = chatPrincipal();
      if (chatId) await cancelarFlujo(chatId);
    });
    const temporizador = setInterval(() => tic().catch(error => registro(`recordatorio fallido (${error.code ?? error.name})`)), 5 * 60 * 1000);
    temporizador.unref?.();
  }

  function configurarComandos() {
    bot.onText(/^\/pendientes(?:@\w+)?\s*$/i, async (msg) => {
      const chatId = msg.chat.id;
      if (!esChatAutorizado(chatId)) {
        await enviar(chatId, 'No estás autorizado para usar este bot.');
        return;
      }
      try {
        await pendientes(chatId);
      } catch (error) {
        await enviar(chatId, describirError(error, 'consultar', 'las cargas pendientes').usuario);
      }
    });
  }

  return { configurarComandos, manejarCallback, manejarTexto, cancelarFlujo, iniciar, avisar, tic, nombreDeMes };
}
