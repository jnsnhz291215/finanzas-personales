import { elegirCuentaPorTexto, leerTextoDeCarga } from './cuentaPorTexto.js';

const cuentas = [
  { id: 1, nombre: 'Cuenta corriente Falabella', banco: 'Falabella', tipo: 'cuenta_corriente', ultimos4_cuenta: '5796' },
  { id: 2, nombre: 'Débito Falabella', banco: 'Falabella', tipo: 'tarjeta_debito', ultimos4: '6958', cuenta_vinculada_id: 1 },
  { id: 3, nombre: 'Credito chile', banco: 'Banco de Chile', tipo: 'tarjeta_credito', ultimos4: '8263' },
  { id: 4, nombre: 'Débito Chile', banco: 'Banco de Chile', tipo: 'tarjeta_debito', ultimos4: '1111' }
];

describe('el texto de la carga elige la cuenta', () => {
  test('«debito falabella» da la tarjeta débito ····6958, sin importar mayúsculas ni tildes', () => {
    for (const t of ['debito falabella', 'DÉBITO FALABELLA', 'Débito  Falabella']) {
      const r = elegirCuentaPorTexto(t, cuentas);
      expect(r.estado).toBe('unica');
      expect(r.cuenta.id).toBe(2);
    }
  });

  test('por últimos 4 y por tipo', () => {
    expect(elegirCuentaPorTexto('credito 8263', cuentas).cuenta.id).toBe(3);
    expect(elegirCuentaPorTexto('6958', cuentas).cuenta.id).toBe(2);
    expect(elegirCuentaPorTexto('cuenta corriente falabella', cuentas).cuenta.id).toBe(1);
  });

  test('si calza con más de una o con ninguna, se pregunta (una vez para toda la carga)', () => {
    expect(elegirCuentaPorTexto('falabella', cuentas).estado).toBe('ambigua');
    expect(elegirCuentaPorTexto('debito', cuentas).candidatos).toHaveLength(2);
    expect(elegirCuentaPorTexto('visa', cuentas).estado).toBe('ninguna');
    expect(elegirCuentaPorTexto('estas son mis cartolas', cuentas).estado).toBe('sin_texto');
  });

  test('lee tipos, dígitos y palabras', () => {
    const l = leerTextoDeCarga('tarjeta de crédito Banco Chile ····8263');
    expect([...l.tipos]).toEqual(['tarjeta_credito']);
    expect(l.digitos).toEqual(['8263']);
    expect(l.palabras).toEqual(['chile']);
  });
});
