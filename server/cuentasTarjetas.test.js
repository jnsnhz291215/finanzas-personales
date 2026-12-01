import { validarAlta, validarCambios, agruparCuentas, sugerirVinculo, serializarCuenta, digitosDe, columnaDigitos } from './cuentasTarjetas.js';
import { origenInicial } from './origenCuentas.js';
import { formatearCuentasAgrupadas, tecladoDeLista } from './telegram/cuentasTarjetasBot.js';
import { sugerenciaVinculoCartola } from './telegram/cartolasBot.js';

const fila = (o) => ({ activa: 1, predeterminada: 0, origen: 'manual', cuenta_vinculada_id: null, movimientos: 0, ...o });

describe('alta', () => {
  test('una tarjeta con sus datos', () => {
    const v = validarAlta({ nombre: ' Visa  Juan ', tipo: 'tarjeta_credito', banco: 'Banco de Chile', ultimos4: '5678', cuenta_id: 3 }, 'tarjeta');
    expect(v).toMatchObject({ nombre: 'Visa Juan', tipo: 'tarjeta_credito', ultimos4: '5678', cuenta_id: 3, titular: null, nombre_mostrar: null });
  });

  test('rechaza un tipo de la otra familia y un número largo', () => {
    expect(() => validarAlta({ nombre: 'X', tipo: 'tarjeta_credito' }, 'cuenta')).toThrow(/tipo debe ser/);
    expect(() => validarAlta({ nombre: 'X', tipo: 'cuenta_vista', ultimos4: '1234567890' }, 'cuenta')).toThrow(/4 dígitos/);
    expect(() => validarAlta({ tipo: 'cuenta_vista' }, 'cuenta')).toThrow(/nombre es obligatorio/);
  });
});

describe('cambios', () => {
  test('en una automática renombrar solo cambia el nombre que se muestra', () => {
    const c = validarCambios({ nombre: 'Tarjeta de la tía' }, fila({ id: 1, tipo: 'tarjeta_credito', origen: 'automatico' }));
    expect(c).toEqual({ nombre_mostrar: 'Tarjeta de la tía' });
  });

  test('una automática no cambia banco, tipo ni últimos 4', () => {
    const auto = fila({ id: 1, tipo: 'tarjeta_credito', origen: 'automatico' });
    for (const campo of [{ banco: 'X' }, { tipo: 'tarjeta_debito' }, { ultimos4: '1111' }]) {
      expect(() => validarCambios(campo, auto)).toThrow(/no se puede cambiar/);
    }
    expect(validarCambios({ activa: false }, auto)).toEqual({ activa: 0 });
  });

  test('una manual sí: y los dígitos van a la columna de su tipo', () => {
    expect(validarCambios({ ultimos4: '4321' }, fila({ id: 1, tipo: 'tarjeta_debito' }))).toEqual({ ultimos4: '4321' });
    expect(validarCambios({ ultimos4: '4321', nombre: 'Mi cuenta' }, fila({ id: 2, tipo: 'cuenta_vista' }))).toEqual({ ultimos4_cuenta: '4321', nombre: 'Mi cuenta' });
    expect(columnaDigitos('tarjeta_credito')).toBe('ultimos4');
    expect(columnaDigitos('cuenta_corriente')).toBe('ultimos4_cuenta');
    expect(() => validarCambios({ tipo: 'tarjeta_credito' }, fila({ id: 3, tipo: 'cuenta_vista' }))).toThrow(/no se convierte/);
    expect(() => validarCambios({}, fila({ id: 3, tipo: 'cuenta_vista' }))).toThrow(/ningún cambio/);
  });
});

describe('agrupar por origen', () => {
  const filas = [
    fila({ id: 1, nombre: 'Cuenta Juan', tipo: 'cuenta_corriente', ultimos4_cuenta: '1234', banco: 'Banco de Chile' }),
    fila({ id: 2, nombre: 'Visa', tipo: 'tarjeta_credito', ultimos4: '5678', cuenta_vinculada_id: 1 }),
    fila({ id: 3, nombre: 'Suelta', tipo: 'tarjeta_debito', ultimos4: '9999' }),
    fila({ id: 4, nombre: 'Crédito Valeska ****8263', tipo: 'tarjeta_credito', ultimos4: '8263', origen: 'automatico', cuenta_vinculada_id: 1 }),
    fila({ id: 5, nombre: 'Débito', tipo: 'tarjeta_debito', ultimos4: '4444', ultimos4_cuenta: '1234', banco: 'Banco de Chile' })
  ];

  test('cada tarjeta bajo su cuenta, y las sueltas (o de otro origen) aparte', () => {
    const { cuentas, agrupado } = agruparCuentas(filas);
    expect(cuentas).toHaveLength(5);
    expect(agrupado.manual.cuentas[0].tarjetas.map(t => t.id)).toEqual([2]);
    expect(agrupado.manual.sin_cuenta.map(t => t.id)).toEqual([3, 5]);
    expect(agrupado.automatico.cuentas).toEqual([]);
    expect(agrupado.automatico.sin_cuenta.map(t => [t.id, t.cuenta_vinculada.nombre, t.cuenta_vinculada.origen])).toEqual([[4, 'Cuenta Juan', 'manual']]);
  });

  test('una tarjeta suelta con el número de cuenta de otra trae la sugerencia, sin aplicarla', () => {
    const { agrupado } = agruparCuentas(filas);
    const t5 = agrupado.manual.sin_cuenta.find(t => t.id === 5);
    expect(t5.vinculo_sugerido).toEqual({ cuenta_id: 1, nombre: 'Cuenta Juan' });
    expect(t5.cuenta_vinculada_id).toBeNull();
    expect(sugerirVinculo(filas[2], [filas[0]])).toBeNull();
  });

  test('la API usa ultimos4 para ambos y nombre_mostrar si lo hay', () => {
    const c = serializarCuenta(fila({ id: 1, nombre: 'Real', nombre_mostrar: 'Bonito', tipo: 'cuenta_vista', ultimos4_cuenta: '1234' }));
    expect(c).toMatchObject({ nombre: 'Bonito', nombre_real: 'Real', ultimos4: '1234', clase: 'cuenta' });
    expect(digitosDe({ tipo: 'tarjeta_credito', ultimos4: '5678', ultimos4_cuenta: '1234' })).toBe('5678');
  });
});

describe('origen de las que ya existían', () => {
  test('automática solo con cartolas y nombre puesto por el sistema', () => {
    const valeska = { nombre: 'Crédito Valeska ****8263', tipo: 'tarjeta_credito', titular: 'Valeska', ultimos4: '8263' };
    expect(origenInicial(valeska, { tieneCartolas: true })).toBe('automatico');
    expect(origenInicial(valeska, { tieneCartolas: false })).toBe('manual');
    expect(origenInicial({ nombre: 'Tarjeta de Valeska', tipo: 'tarjeta_credito' }, { tieneCartolas: true })).toBe('automatico');
    expect(origenInicial({ nombre: 'Mi tarjeta favorita', tipo: 'tarjeta_credito', ultimos4: '8263' }, { tieneCartolas: true })).toBe('manual');
  });
});

describe('/cuentas en Telegram', () => {
  const { agrupado } = agruparCuentas([
    fila({ id: 1, nombre: 'Cuenta Juan', tipo: 'cuenta_corriente', ultimos4_cuenta: '1234' }),
    fila({ id: 2, nombre: 'Visa', tipo: 'tarjeta_credito', ultimos4: '5678', cuenta_vinculada_id: 1 }),
    fila({ id: 3, nombre: 'Suelta', tipo: 'tarjeta_debito', ultimos4: '9999' }),
    fila({ id: 4, nombre: 'Crédito Valeska', tipo: 'tarjeta_credito', ultimos4: '8263', origen: 'automatico' })
  ]);

  test('agrupa por origen y deja el orden de las tarjetas para los botones', () => {
    const { texto, tarjetas } = formatearCuentasAgrupadas(agrupado);
    expect(texto.indexOf('Manual')).toBeLessThan(texto.indexOf('Automático'));
    expect(texto).toContain('****5678');
    expect(texto).toContain('Sin cuenta');
    expect(tarjetas.map(t => t.id)).toEqual([2, 3, 4]);
  });

  test('un botón para vincular o cambiar/desvincular por tarjeta, y Cerrar', () => {
    const { tarjetas } = formatearCuentasAgrupadas(agrupado);
    const teclado = tecladoDeLista(tarjetas);
    expect(teclado[0].map(b => b.callback_data)).toEqual(['ctt_2', 'ctd_2']);
    expect(teclado[1].map(b => b.callback_data)).toEqual(['ctt_3']);
    expect(teclado.at(-1).some(b => b.callback_data === 'cerrar_x')).toBe(true);
    expect(teclado.flat().every(b => Buffer.byteLength(b.callback_data) <= 64)).toBe(true);
  });
});

describe('cartola de una tarjeta con la cuenta asociada', () => {
  const cuentas = [
    { id: 1, tipo: 'cuenta_corriente', ultimos4_cuenta: '1234', banco: 'Banco de Chile' },
    { id: 2, tipo: 'tarjeta_credito', ultimos4: '5678', banco: 'Banco de Chile', cuenta_vinculada_id: null }
  ];
  const ultimos4 = [{ digitos: '5678', tipo: 'tarjeta' }, { digitos: '1234', tipo: 'cuenta' }];

  test('sugiere el vínculo si la cuenta existe y la tarjeta no tiene cuenta', () => {
    expect(sugerenciaVinculoCartola(ultimos4, cuentas[1], cuentas)).toMatchObject({ digitos: '1234', cuenta: { id: 1 } });
  });

  test('no sugiere si ya está vinculada, si la cuenta no existe o si no es tarjeta', () => {
    expect(sugerenciaVinculoCartola(ultimos4, { ...cuentas[1], cuenta_vinculada_id: 1 }, cuentas)).toBeNull();
    expect(sugerenciaVinculoCartola([{ digitos: '0000', tipo: 'cuenta' }], cuentas[1], cuentas)).toBeNull();
    expect(sugerenciaVinculoCartola(ultimos4, cuentas[0], cuentas)).toBeNull();
  });
});
