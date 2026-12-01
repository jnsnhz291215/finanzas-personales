import { resumenPago, nombreDeDeuda } from './pagosPorPartes.js';
import { interpretarDeuda } from './telegram/deudasTexto.js';

describe('resumen común de un pago por partes', () => {
  test('una cuota fija: N/total, saldo y próximo pago', () => {
    const detalle = {
      compra: { id: 3, alias: 'Mac', nombre_mostrar: 'Mac de la tía', acreedor: 'Tía', grupo_id: 2, dia_pago: 5, total_cuotas: 12, cuotas_pagadas: 6, monto_cuota: 85000 },
      total: 12, pagadas: 6, cuota: 85000, pagado: 510000, debe: 510000, quedan: 6, terminada: false
    };
    const r = resumenPago(detalle, { hoy: '2026-12-01' });
    expect(r).toMatchObject({
      id: 3, modalidad: 'cuota_fija', nombre: 'Mac de la tía', nombre_real: 'Mac', total: 1020000, pagado: 510000, saldo: 510000, grupo_id: 2,
      progreso: { tipo: 'cuotas', actual: 6, total: 12, porcentaje: 50 }
    });
    expect(r.proximo_pago).toEqual({ numero: 7, monto: 85000, fecha: '2026-12-05' });
  });

  test('una compra terminada no tiene próximo pago', () => {
    const detalle = { compra: { id: 4, alias: 'TV', acreedor: 'Banco', total_cuotas: 3, cuotas_pagadas: 3, monto_cuota: 10000 }, total: 3, pagadas: 3, cuota: 10000, pagado: 30000, debe: 0, quedan: 0, terminada: true };
    const r = resumenPago(detalle, { hoy: '2026-12-01' });
    expect(r.proximo_pago).toBeNull();
    expect(r.terminada).toBe(true);
    expect(r.saldo).toBe(0);
  });

  test('un abono libre: pagado, saldo y porcentaje, sin próximo pago', () => {
    const deuda = { id: 1, acreedor: 'Mamá', descripcion: 'Préstamo del auto', monto_total: 300000, abonado: 80000, pendiente: 220000, ultimoAbono: '2026-11-20', activa: true, grupo_id: null };
    const r = resumenPago({ ...deuda, modalidad: 'abono_libre' });
    expect(r).toMatchObject({
      modalidad: 'abono_libre', nombre: 'Préstamo del auto', nombre_real: 'Mamá', total: 300000, pagado: 80000, saldo: 220000, terminada: false, ultimo_pago: '2026-11-20',
      progreso: { tipo: 'monto', actual: 80000, total: 300000, porcentaje: 27 }
    });
    expect(r.proximo_pago).toBeNull();
    expect(nombreDeDeuda({ acreedor: 'Mamá', descripcion: null })).toBe('Mamá');
  });

  test('un abono libre pagado por completo queda terminado', () => {
    const r = resumenPago({ id: 2, acreedor: 'Pedro', descripcion: null, monto_total: 50000, abonado: 50000, activa: true, modalidad: 'abono_libre' });
    expect(r.terminada).toBe(true);
    expect(r.progreso.porcentaje).toBe(100);
  });
});

describe('frases de abonos libres', () => {
  test('«le debo 300 mil a mi mamá» crea el pago', () => {
    expect(interpretarDeuda('le debo 300 mil a mi mamá')).toEqual({ tipo: 'crear', persona: 'Mamá', total: 300000 });
  });

  test('«le transferí 50 mil a mi mamá de lo que le debo» es un abono con transferencia', () => {
    expect(interpretarDeuda('le transferí 50 mil a mi mamá de lo que le debo')).toMatchObject({ tipo: 'abono', persona: 'Mamá', monto: 50000, esTransferencia: true });
  });

  test('«son 50 de 300.000» es un abono sin decir a quién (50 se lee en miles)', () => {
    expect(interpretarDeuda('son 50 de 300.000')).toEqual({ tipo: 'abono', persona: null, monto: 50000, deTotal: 300000, esTransferencia: false });
    expect(interpretarDeuda('son 50.000 de 300.000 que me quedan')).toMatchObject({ persona: null, monto: 50000, deTotal: 300000 });
    expect(interpretarDeuda('son 500 de 300')).toBeNull();
  });
});
