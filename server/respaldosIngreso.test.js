import { interpretarTexto, revisarCaptura, validarDatos, diasEntre, textoHace, preguntaIngresoBase, fechasEnTexto } from './respaldosIngreso.js';
import { tipoPedidoPorTexto, textoUltimos, textoBorrador, tecladoBorrador } from './telegram/respaldosIngresoBot.js';

const liquidacion = `LIQUIDACIÓN DE SUELDO
Empleador: Empresa Ejemplo SpA
RUT: 76.123.456-7
Período: noviembre 2026
Fecha de pago: 28/11/2026
Total haberes   $1.500.000
Total descuentos   $300.000
Líquido a pagar   $1.200.000
N° de cuenta 00123456789`;

describe('lectura de una liquidación', () => {
  test('saca tipo, fecha, monto líquido, empleador y período; el RUT sale enmascarado y la cuenta con 4 dígitos', () => {
    expect(interpretarTexto(liquidacion, { anioActual: 2026 })).toEqual({
      tipo: 'sueldo', fecha: '2026-11-28', monto: 1200000, emisor: 'Empresa Ejemplo SpA', periodo: '2026-11', rut: '76.***.***-7', ultimos4_cuenta: '6789'
    });
  });

  test('si hay dos montos distintos y no es seguro cuál, queda vacío', () => {
    expect(interpretarTexto('Abono\nMonto: $10.000\nTotal: $20.000', { anioActual: 2026 }).monto).toBe(10000);
    expect(interpretarTexto('Liquidación de sueldo\nLíquido a pagar $1.200.000\nAlcance líquido $1.100.000', { anioActual: 2026 }).monto).toBeNull();
  });

  test('un comprobante de abono', () => {
    const r = interpretarTexto('Comprobante de transferencia\nHas recibido una transferencia\nFecha: 29 de noviembre de 2026\nMonto: $350.000\nRemitente: Juan Pérez', { anioActual: 2026 });
    expect(r).toMatchObject({ tipo: 'abono', fecha: '2026-11-29', monto: 350000, emisor: 'Juan Pérez' });
  });

  test('el tipo que dice el usuario manda', () => {
    expect(interpretarTexto('Monto: $50.000', { tipoSugerido: 'abono', anioActual: 2026 })).toMatchObject({ tipo: 'abono', monto: 50000 });
  });

  test('fechas en dos formatos', () => {
    expect(fechasEnTexto('el 5 de diciembre de 2026 y el 06/12/26', 2026)).toEqual(['2026-12-05', '2026-12-06']);
  });
});

describe('capturas y validación', () => {
  test('una captura solo vale si el abono es de este mes', () => {
    expect(revisarCaptura({ ext: '.png', fecha: '2026-10-05' }, '2026-12-01')).toEqual({ ok: false, mensaje: 'Este abono es de octubre. Para meses cerrados el respaldo es la cartola' });
    expect(revisarCaptura({ ext: '.jpg', fecha: '2026-12-01' }, '2026-12-01').ok).toBe(true);
    expect(revisarCaptura({ ext: '.pdf', fecha: '2026-10-05' }, '2026-12-01').ok).toBe(true);
    expect(revisarCaptura({ ext: '.png', fecha: null }, '2026-12-01').ok).toBe(true);
  });

  test('validar los datos de un respaldo', () => {
    expect(validarDatos({ tipo: 'sueldo', fecha: '2026-11-28', monto: '1.200.000', periodo: '2026-11' })).toMatchObject({ monto: 1200000, periodo: '2026-11' });
    expect(() => validarDatos({ tipo: 'sueldo', fecha: '2026-11-28' })).toThrow(/monto/);
    expect(() => validarDatos({ tipo: 'sueldo', fecha: '28-11-2026', monto: 1000 })).toThrow(/fecha/);
    expect(() => validarDatos({ tipo: 'regalo', fecha: '2026-11-28', monto: 1000 })).toThrow(/tipo/);
    expect(() => validarDatos({ tipo: 'sueldo', fecha: '2026-11-28', monto: 1000, periodo: '2026-13' })).toThrow(/periodo/);
    expect(validarDatos({ emisor: 'Pago 12.345.678-9' }, { completo: false }).emisor).toBe('Pago 12.***.***-9');
  });

  test('días y la pregunta del plan', () => {
    expect(diasEntre('2026-11-28', '2026-12-01')).toBe(3);
    expect(textoHace(0)).toBe('hoy');
    expect(textoHace(3)).toBe('hace 3 días');
    expect(preguntaIngresoBase({ monto: 1200000, fecha: '2026-11-28' })).toBe('¿Usar tu último sueldo ($1.200.000 del 28-11-2026) como ingreso base?');
  });
});

describe('Telegram', () => {
  test('qué pide el texto que acompaña al archivo', () => {
    expect(tipoPedidoPorTexto('sueldo noviembre')).toBe('sueldo');
    expect(tipoPedidoPorTexto('Liquidación de sueldo')).toBe('sueldo');
    expect(tipoPedidoPorTexto('abono')).toBe('abono');
    expect(tipoPedidoPorTexto('abono de Juan')).toBe('abono');
    expect(tipoPedidoPorTexto('abono a mi mamá')).toBeNull();
    expect(tipoPedidoPorTexto('cartola de la 8263')).toBeNull();
  });

  test('/sueldo y la confirmación con botones', () => {
    const texto = textoUltimos({ sueldo: { monto: 1200000, fecha: '2026-11-28', hace_dias: 3, emisor: 'Empresa' }, abono: null });
    expect(texto).toContain('Último sueldo:</b> $1.200.000 · 28-11-2026 (hace 3 días)');
    expect(texto).toContain('Último abono:</b> todavía no hay');

    const b = { ext: '.png', datos: { tipo: 'sueldo', fecha: '2026-12-01', monto: 1200000, emisor: 'Empresa', periodo: '2026-11' }, detectado: { fuente: 'ocr' }, cercanos: [{ id: 5, fecha: '2026-12-01', descripcion: 'ABONO SUELDO' }] };
    expect(textoBorrador(b)).toContain('Sube la captura antes de fin de mes.');
    const botones = tecladoBorrador('k1', b).flat().map(x => x.callback_data);
    expect(botones).toEqual(['ris_k1', 'ril_k1_5', 'rit_k1', 'rix_k1']);
    expect(tecladoBorrador('k1', { ...b, cercanos: [] }).flat().map(x => x.callback_data)).toContain('ric_k1');
  });
});
