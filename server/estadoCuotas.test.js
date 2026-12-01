import { estadosDeCuotas, contarPagadas, numerosFaltantes, estadoDeVista } from './estadoCuotas.js';
import { lineaDeCompra } from './cargas/resumenCuotas.js';
import { textoOtrosCobros, tecladoOtrosCobros, paginar, LINEAS_POR_PAGINA } from './telegram/cargasBot.js';

const HOY = '2026-12-01';

describe('estado de cada cuota', () => {
  test('una cuota facturada se separa por el vencimiento de su cartola y solo la pagada cuenta', () => {
    expect(estadoDeVista({ numero: 4, fecha: '2026-11-12', vencimiento: '2026-12-05' }, HOY).estado).toBe('facturada_sin_vencer');
    expect(estadoDeVista({ numero: 2, fecha: '2026-10-12', vencimiento: '2026-11-05' }, HOY).estado).toBe('facturada_impaga');
    const pagada = estadoDeVista({ numero: 2, fecha: '2026-10-12', vencimiento: '2026-11-05', pago_fecha: '2026-11-04', pago_movimiento_id: 9, pago_origen: 'auto' }, HOY);
    expect(pagada.estado).toBe('pagada');
    expect(pagada.pago).toEqual({ fecha: '2026-11-04', movimiento_id: 9, origen: 'auto' });
  });

  test('las anteriores a la primera cartola están pagadas, las intermedias sin cartola y las siguientes futuras', () => {
    const e = estadosDeCuotas({
      total: 6, hoy: HOY,
      vistas: [
        { numero: 2, fecha: '2026-10-12', vencimiento: '2026-11-05', pago_movimiento_id: 9 },
        { numero: 4, fecha: '2026-11-12', vencimiento: '2026-12-05' }
      ]
    });
    expect(e.map(x => x.estado)).toEqual(['pagada', 'pagada', 'sin_cartola', 'facturada_sin_vencer', 'futura', 'futura']);
    expect(e[0].anterior).toBe(true);
    // el contador sigue los pagos encontrados, no la cuota más alta vista
    expect(contarPagadas(e)).toBe(2);
  });

  test('los números intermedios que faltan', () => {
    expect(numerosFaltantes([2, 4])).toEqual([3]);
    expect(numerosFaltantes([1, 2, 3])).toEqual([]);
    expect(numerosFaltantes([5])).toEqual([]);
  });
});

describe('la línea de cada compra', () => {
  test('dice cuántas van facturadas, la que no vence y la que falta', () => {
    const linea = lineaDeCompra({
      nombre: 'Apple', monto: 20000, total: 12, facturadas: 7, faltantes: [3], impagas: 0,
      sinVencer: [{ numero: 7, fecha: '2026-11-12', vence: '2026-12-05' }]
    });
    expect(linea).toBe('Apple, cuota de $20.000, 7 de 12 facturadas; la de noviembre está facturada pero todavía no vence, así que no se da por pagada; falta la cuota 3/12 (no aparece en ninguna cartola cargada)');
  });
});

describe('otros cobros, por páginas de 30 líneas', () => {
  const grupos = Array.from({ length: 70 }, (_, i) => ({ clave: `g${i}`, glosa: `COBRO ${i}`, tipo: 'cargo', total: 1000 + i, n: 2, ids: [i], cuenta: null, duda: false }));

  test('paginar y numerar sin repetir', () => {
    expect(paginar(grupos).map(p => p.length)).toEqual([LINEAS_POR_PAGINA, LINEAS_POR_PAGINA, 10]);
    const texto = textoOtrosCobros(grupos, { pagina: 1 });
    expect(texto).toContain('página 2 de 3');
    expect(texto).toContain('31. COBRO 30');
    expect(texto).not.toContain('30. COBRO 29');
  });

  test('los botones: sí todos, uno por uno, marcar; y la navegación', () => {
    const botones = tecladoOtrosCobros(grupos, 5, { pagina: 1 }).flat().map(b => b.text);
    expect(botones).toEqual(expect.arrayContaining(['Sí, todos', 'Revisar uno por uno', 'Marcar cuáles no', 'Anterior', 'Siguiente']));
    const marcando = tecladoOtrosCobros(grupos, 5, { pagina: 0, modoMarcar: true, marcados: new Set(['g0']) }).flat();
    expect(marcando.some(b => b.callback_data === 'epK_5_0' && b.text.startsWith('✗'))).toBe(true);
    expect(marcando.some(b => b.callback_data === 'epG_5')).toBe(true);
  });
});
