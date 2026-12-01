import { cartolaSinVencer, textoPreguntaSinVencer, fechaDMA, nombreDeMes } from '../cartolaAdelantada.js';
import { marcarDuplicados, ultimos4DeTextos } from './analizarLote.js';
import { haceCuanto, textoAviso, tecladoAviso, tecladoMovimiento, textoMovimiento } from '../telegram/cargasBot.js';
import { fechasDeFacturacion } from '../cartolas.js';

describe('cartola adelantada', () => {
  const hoy = '2026-12-01';

  test('vence después de hoy: facturada, no pagada', () => {
    const r = cartolaSinVencer({ esEstadoTarjeta: true, vencimiento: '2026-12-10', movimientos: [{ fecha: '2026-11-20' }] }, hoy);
    expect(r).toEqual({ sinVencer: true, vence: '2026-12-10', mes: '2026-11' });
  });

  test('facturación posterior a hoy o cartola del mes siguiente', () => {
    expect(cartolaSinVencer({ esEstadoTarjeta: true, facturacion: '2026-12-15', movimientos: [] }, hoy).sinVencer).toBe(true);
    expect(cartolaSinVencer({ esEstadoTarjeta: true, movimientos: [{ fecha: '2027-01-03' }] }, hoy).sinVencer).toBe(true);
  });

  test('una cartola ya vencida, o que no es de tarjeta, no es adelantada', () => {
    expect(cartolaSinVencer({ esEstadoTarjeta: true, vencimiento: '2026-11-25', facturacion: '2026-11-10', movimientos: [{ fecha: '2026-11-10' }] }, hoy).sinVencer).toBe(false);
    expect(cartolaSinVencer({ esEstadoTarjeta: false, vencimiento: '2027-01-02', movimientos: [] }, hoy).sinVencer).toBe(false);
  });

  test('la pregunta', () => {
    expect(textoPreguntaSinVencer({ mes: '2026-12', vence: '2026-12-10', numero: 3, total: 12, compra: 'Apple' }))
      .toBe('La cartola de diciembre aún no vence (vence el 10-12-2026). ¿Ya pagaste la cuota 3/12 de Apple?');
    expect(fechaDMA('2026-01-05')).toBe('5-1-2026');
    expect(nombreDeMes('2026-02')).toBe('febrero');
  });

  test('lee el vencimiento y la facturación del texto del estado de cuenta', () => {
    const f = fechasDeFacturacion('Estado de cuenta\nFecha de facturación: 10/11/2026\nFecha de vencimiento 05/12/2026\n', 2026);
    expect(f).toEqual({ vencimiento: '2026-12-05', facturacion: '2026-11-10' });
  });
});

describe('análisis del lote', () => {
  test('marca como duplicado lo que ya existe, contando repeticiones', () => {
    const base = { fecha: '2026-11-15', tipo: 'cargo', monto: 1000, descripcion: 'Café' };
    const marcas = marcarDuplicados([base, { ...base }, { ...base, monto: 2000 }], [{ ...base }]);
    expect(marcas).toEqual([true, false, false]);
  });

  test('el texto que acompaña la carga dice la cuenta', () => {
    expect(ultimos4DeTextos(['credito 8263'])).toEqual([{ digitos: '8263', tipo: 'tarjeta' }]);
    expect(ultimos4DeTextos(['hola'])).toEqual([]);
  });
});

describe('avisos de Telegram', () => {
  const ahora = new Date('2026-12-01T18:00:00Z').getTime();

  test('hace cuánto', () => {
    expect(haceCuanto(ahora - 5 * 60000, ahora)).toBe('hace 5 minutos');
    expect(haceCuanto(ahora - 60000, ahora)).toBe('hace 1 minuto');
    expect(haceCuanto(ahora - 3 * 3600000, ahora)).toBe('hace 3 horas');
    expect(haceCuanto(ahora - 50 * 3600000, ahora)).toBe('hace 2 días');
  });

  test('una carga: el texto pedido y los botones', () => {
    const c = { id: 7, creada: new Date('2026-12-01T17:30:00Z').getTime(), pendientes: 14, resumen: { duplicados: 3 }, recordatorio: true };
    const texto = textoAviso([c], ahora);
    expect(texto).toContain('Se terminó de validar los archivos que subiste el 1-12-2026 a las 14:30 (hace 30 minutos). ¿Quieres terminar el proceso ahora?');
    expect(texto).toContain('14 movimientos en espera, 3 posibles duplicados');
    const botones = tecladoAviso([c], true).flat();
    expect(botones.map(b => b.text)).toEqual(expect.arrayContaining(['Sí, revisar ahora', 'Más tarde', 'Cerrar']));
    expect(botones.some(b => b.callback_data === 'epr_7')).toBe(true);
  });

  test('varias cargas: un solo mensaje con un botón por carga', () => {
    const cargas = [
      { id: 1, creada: ahora - 3600000, pendientes: 4 },
      { id: 2, creada: ahora - 600000, pendientes: 1 }
    ];
    const texto = textoAviso(cargas, ahora);
    expect(texto).toContain('4 movimientos');
    expect(texto).toContain('1 movimiento');
    expect(tecladoAviso(cargas, false).flat().filter(b => b.callback_data.startsWith('epr_'))).toHaveLength(2);
  });

  test('un movimiento: botones normales, o los de la cartola sin vencer', () => {
    const m = { id: 5, fecha: '2026-11-05', monto: 12500, tipo: 'cargo', descripcion: 'Uber', categoria: null, cuenta: 'Visa', cuota: null, motivo: 'Categoría incierta', motivo_codigo: 'categoria_incierta' };
    expect(textoMovimiento(m, { indice: 2, total: 14 })).toContain('Movimiento 2 de 14');
    const normales = tecladoMovimiento(m, 9).flat().map(b => b.callback_data);
    expect(normales).toEqual(expect.arrayContaining(['epa_5', 'epd_5', 'epc_5', 'epu_5', 'epm_5', 'ept_9']));
    const sinVencer = tecladoMovimiento({ ...m, motivo_codigo: 'cartola_sin_vencer', compra_cuota_id: 3 }, 9).flat();
    expect(sinVencer.map(b => b.text)).toEqual(['Sí, ya la pagué', 'No, aún no', 'Corregir: van … pagadas', 'Cerrar']);
    expect(sinVencer.every(b => Buffer.byteLength(b.callback_data) <= 64)).toBe(true);
  });
});
