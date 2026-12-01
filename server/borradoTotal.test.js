import { planDeBorrado, nombreRespaldoBorrado, esNombreRespaldoBorrado, fraseDeBorradoCorrecta, validarCarpetaStorage, TABLAS_A_BORRAR, lineasDeResumen } from './borradoTotal.js';
import { emitirCodigoDeConfirmacion, verificarCodigoDeConfirmacion, hayCodigoPara, limiteSolicitudesBorrado } from './codigosBorrado.js';
import { etiquetaDeRespaldo } from './telegram/borradoTotalBot.js';

describe('plan de borrado', () => {
  test('borra las tablas de datos, conserva usuario y plan_ahorro y cierra las sesiones', () => {
    const p = planDeBorrado(['usuario', 'plan_ahorro', 'sesiones_app', 'movimientos', 'cuentas', 'categorias']);
    expect(p.borrar).toEqual(['movimientos', 'cuentas', 'categorias']);
    expect(p.conservar).toEqual(['usuario', 'plan_ahorro']);
    expect(p.cerrar).toEqual(['sesiones_app']);
    expect(p.noClasificadas).toEqual([]);
  });

  test('una tabla nueva sin clasificar se borra primero y se avisa', () => {
    const p = planDeBorrado(['movimientos', 'tabla_nueva']);
    expect(p.borrar[0]).toBe('tabla_nueva');
    expect(p.noClasificadas).toEqual(['tabla_nueva']);
  });

  test('las hijas se borran antes que sus padres', () => {
    expect(TABLAS_A_BORRAR.indexOf('abonos')).toBeLessThan(TABLAS_A_BORRAR.indexOf('deudas'));
    expect(TABLAS_A_BORRAR.indexOf('movimientos')).toBeLessThan(TABLAS_A_BORRAR.indexOf('cuentas'));
  });
});

describe('respaldo y frase', () => {
  test('el nombre del respaldo tiene la fecha en hora de Chile y se reconoce', () => {
    const n = nombreRespaldoBorrado(new Date('2026-11-25T17:30:05Z'));
    expect(n).toBe('borrado-20261125-143005');
    expect(esNombreRespaldoBorrado(n)).toBe(true);
    expect(esNombreRespaldoBorrado('../etc')).toBe(false);
    expect(etiquetaDeRespaldo(n)).toBe('25-11-2026 14:30');
  });

  test('solo vale la frase exacta', () => {
    expect(fraseDeBorradoCorrecta('BORRAR TODO')).toBe(true);
    expect(fraseDeBorradoCorrecta('borrar todo')).toBe(false);
    expect(fraseDeBorradoCorrecta('BORRAR')).toBe(false);
  });

  test('no vacía una carpeta peligrosa', () => {
    expect(() => validarCarpetaStorage('/')).toThrow();
    expect(() => validarCarpetaStorage('relativa/carpeta')).toThrow();
    expect(validarCarpetaStorage('/home/basalto/storage')).toBe('/home/basalto/storage');
  });

  test('el resumen en líneas', () => {
    const l = lineasDeResumen({
      tablas: { movimientos: 3, cuentas: 0 }, filas: 3, archivos: 2, archivosFallidos: 0, sesionesCerradas: 1,
      respaldo: { ruta: 'respaldos/borrado-1' }, semillas: { categorias: 11 }
    });
    expect(l.join('\n')).toContain('Filas borradas: 3');
    expect(l.join('\n')).toContain('movimientos: 3');
    expect(l.join('\n')).not.toContain('cuentas: 0');
  });
});

describe('código de confirmación', () => {
  test('sirve una vez, solo para su acción, y vence', () => {
    const t0 = 1_000_000;
    const c = emitirCodigoDeConfirmacion('borrar', t0);
    expect(c).toMatch(/^\d{6}$/);
    expect(hayCodigoPara('borrar', t0 + 1000)).toBe(true);
    expect(verificarCodigoDeConfirmacion(c, 'restaurar:x', t0 + 1000).ok).toBe(false);
    expect(verificarCodigoDeConfirmacion(c, 'borrar', t0 + 2000).ok).toBe(true);
    expect(verificarCodigoDeConfirmacion(c, 'borrar', t0 + 3000)).toEqual({ ok: false, motivo: 'sin_codigo' });

    const d = emitirCodigoDeConfirmacion('borrar', t0);
    expect(verificarCodigoDeConfirmacion(d, 'borrar', t0 + 5 * 60 * 1000 + 1)).toEqual({ ok: false, motivo: 'vencido' });
  });

  test('se anula tras 5 intentos fallidos', () => {
    const t0 = 2_000_000;
    emitirCodigoDeConfirmacion('borrar', t0);
    for (let i = 0; i < 4; i++) expect(verificarCodigoDeConfirmacion('000000', 'borrar', t0).motivo).toBe('incorrecto');
    expect(verificarCodigoDeConfirmacion('000000', 'borrar', t0).motivo).toBe('agotado');
    expect(hayCodigoPara('borrar', t0)).toBe(false);
  });

  test('pedir códigos tiene un tope de 3 por hora', () => {
    const t0 = 3_000_000;
    expect(limiteSolicitudesBorrado.intentar('prueba', t0).ok).toBe(true);
    expect(limiteSolicitudesBorrado.intentar('prueba', t0).ok).toBe(true);
    expect(limiteSolicitudesBorrado.intentar('prueba', t0).ok).toBe(true);
    expect(limiteSolicitudesBorrado.intentar('prueba', t0).ok).toBe(false);
    expect(limiteSolicitudesBorrado.intentar('prueba', t0 + 61 * 60 * 1000).ok).toBe(true);
  });
});
