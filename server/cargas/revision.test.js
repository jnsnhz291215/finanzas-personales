import { esDudaReal, razonDeDuda, claveDeGrupo, ordenarYAgrupar, textoResultadoSinDudas } from './revision.js';
import { glosaNormalizada, glosaVisible, fragmentoParaRegla, tipoMovimientoDeCartola, cuotaDe, mismoValorCuota, cuotasPagadasSegunCartola } from '../reglasCartola.js';
import { textoGrupo, tecladoGrupo, tecladoMovimiento, textoMovimiento } from '../telegram/cargasBot.js';
import { BORRADOS_PARCIALES, fraseDeBorradoParcialCorrecta } from '../borradoParcial.js';

const mov = (id, descripcion, extra = {}) => ({
  id, carga_id: 1, fecha: '2026-08-10', monto: 2855, tipo: 'cargo', descripcion, cuenta_id: 4, cuenta: 'Credito chile', categoria_id: null, categoria: null, motivo_codigo: 'categoria_incierta', ...extra
});

describe('glosas', () => {
  test('la glosa normalizada no depende de números, fechas ni espacios', () => {
    expect(glosaNormalizada('COMISION  ADMINISTRACION MENSUAL 08/2026')).toBe(glosaNormalizada('comisión administración mensual  10'));
    expect(glosaNormalizada('MERCADOLIBRE 03/06')).toBe('mercadolibre');
    expect(glosaNormalizada('Tienda CUOTA 3 DE 12')).toBe('tienda');
    expect(glosaVisible('COMISION ADMINISTRACION MENSUAL 123')).toBe('COMISION ADMINISTRACION MENSUAL');
  });

  test('el texto fijo para una regla conserva tildes y sirve para buscar dentro de la descripción', () => {
    const f = fragmentoParaRegla('COMISIÓN ADMINISTRACION MENSUAL 08/2026');
    expect(f).toBe('comisión administracion mensual');
    expect('comisión administracion mensual 08/2026'.includes(f)).toBe(true);
    expect(fragmentoParaRegla('123 45')).toBeNull();
  });
});

describe('cartolas de tarjeta de crédito', () => {
  test('los abonos de una tarjeta de crédito son pago_tarjeta; en otra cuenta, ingreso', () => {
    expect(tipoMovimientoDeCartola({ tipo: 'abono', cuentaTipo: 'tarjeta_credito' })).toBe('pago_tarjeta');
    expect(tipoMovimientoDeCartola({ tipo: 'abono', cuentaTipo: 'cuenta_corriente' })).toBe('ingreso');
    expect(tipoMovimientoDeCartola({ tipo: 'cargo', cuentaTipo: 'tarjeta_credito' })).toBe('compra');
  });

  test('cuotas: la columna del parser o la glosa, el valor con 1 % de margen y la cuota anterior si la cartola no vence', () => {
    expect(cuotaDe({ descripcion: 'X', cuota: { actual: 2, total: 6 } })).toEqual({ actual: 2, total: 6 });
    expect(cuotaDe({ descripcion: 'MERCADOLIBRE 03/06' })).toEqual({ actual: 3, total: 6 });
    expect(cuotaDe({ descripcion: 'COMISION MENSUAL' })).toBeNull();
    expect(mismoValorCuota(20000, 20150)).toBe(true);
    expect(mismoValorCuota(20000, 21000)).toBe(false);
    expect(cuotasPagadasSegunCartola(3)).toBe(3);
    expect(cuotasPagadasSegunCartola(3, { sinVencer: true })).toBe(2);
  });
});

describe('revisión de lo que está en espera', () => {
  test('una categoría faltante o incierta no es una duda; un duplicado o una cuenta incierta sí', () => {
    expect(esDudaReal(mov(1, 'A'))).toBe(false);
    expect(esDudaReal(mov(1, 'A', { motivo_codigo: null }))).toBe(false);
    expect(esDudaReal(mov(1, 'A', { motivo_codigo: 'duplicado' }))).toBe(true);
    expect(esDudaReal(mov(1, 'A', { cuenta_id: null }))).toBe(true);
    expect(razonDeDuda(mov(1, 'A', { motivo_codigo: 'duplicado' }))).toBe('posible duplicado');
    expect(razonDeDuda(mov(1, 'A', { cuenta_id: null }))).toBe('cuenta incierta');
  });

  test('agrupa por glosa y cuenta; no mezcla cuentas ni sentidos ni los flujos especiales', () => {
    expect(claveDeGrupo(mov(1, 'UBER TRIP 123'))).toBe(claveDeGrupo(mov(2, 'UBER TRIP 456')));
    expect(claveDeGrupo(mov(1, 'UBER TRIP 123'))).not.toBe(claveDeGrupo(mov(2, 'UBER TRIP 456', { cuenta_id: 5 })));
    expect(claveDeGrupo(mov(1, 'UBER TRIP 123'))).not.toBe(claveDeGrupo(mov(2, 'UBER TRIP 456', { tipo: 'abono' })));
    expect(claveDeGrupo(mov(1, 'TRASPASO', { motivo_codigo: 'posible_traspaso' }))).toBeNull();
  });

  test('el orden: grupos grandes, después las dudas y al final los sueltos (con categoría antes que sin ella)', () => {
    const lista = [
      mov(1, 'KIOSCO', { cuenta_id: null, motivo_codigo: 'sin_cuenta' }),
      mov(2, 'PANADERIA'),
      mov(3, 'FARMACIA', { categoria_id: 3, categoria: 'Salud', motivo_codigo: null }),
      ...[4, 5].map(i => mov(i, `UBER TRIP ${i}`)),
      ...[6, 7, 8, 9].map(i => mov(i, `COMISION ADMINISTRACION MENSUAL ${i}`)),
      mov(10, 'NETFLIX', { motivo_codigo: 'duplicado' })
    ];
    const items = ordenarYAgrupar(lista);
    expect(items.map(i => [i.grupo ? 'G' : 'u', i.n, i.representante.descripcion.split(' ')[0]])).toEqual([
      ['G', 4, 'COMISION'], ['G', 2, 'UBER'], ['u', 1, 'KIOSCO'], ['u', 1, 'NETFLIX'], ['u', 1, 'FARMACIA'], ['u', 1, 'PANADERIA']
    ]);
    // «Ver uno por uno» deshace un grupo
    expect(ordenarYAgrupar(lista, { sinAgrupar: new Set([claveDeGrupo(lista[3])]) }).filter(i => i.grupo).length).toBe(1);
  });

  test('el texto de un grupo y sus botones', () => {
    const [g] = ordenarYAgrupar([6, 7, 8, 9, 10, 11].map(i => mov(i, `COMISION ADMINISTRACION MENSUAL ${i}`, { monto: 2855 })));
    const texto = textoGrupo(g, { encabezado: '<b>Revisión · 0 de 6</b>' });
    expect(texto).toContain('<b>COMISION ADMINISTRACION MENSUAL</b> · 6 movimientos · $17.130 en total');
    expect(tecladoGrupo(g, 1).flat().map(b => b.text)).toEqual(
      ['Aceptar todos', 'Cambiar categoría', 'Ver uno por uno', 'Descartar todos', 'Aceptar todos los que quedan sin dudas', 'Cerrar']
    );
    expect(tecladoGrupo(g, 1, { recordar: 3 }).flat().some(b => b.text === 'Recordar para esta glosa' && b.callback_data === `epR_${g.representante.id}_3`)).toBe(true);
    expect(tecladoMovimiento(mov(1, 'A'), 1, { recordar: 3 }).flat().some(b => b.callback_data === 'epR_1_3')).toBe(true);
    expect(textoMovimiento(mov(1, 'A'), { encabezado: '<b>Revisión · 1 de 2</b>' })).toContain('Revisión · 1 de 2');
  });

  test('el resultado de aceptar sin dudas dice cuántos y por qué quedan', () => {
    expect(textoResultadoSinDudas({ aceptados: 50, quedan: [{ id: 1, razon: 'posible duplicado' }, { id: 2, razon: 'cuenta incierta' }], porRazon: { 'posible duplicado': 1, 'cuenta incierta': 1 } }))
      .toBe('Acepté 50. Quedan 2: 1 posible duplicado, 1 cuenta incierta.');
    expect(textoResultadoSinDudas({ aceptados: 3, quedan: [], porRazon: {} })).toBe('Acepté 3. No queda ninguno.');
  });
});

describe('borrados parciales', () => {
  test('cada tipo tiene su frase exacta y conserva lo que dice la tarea', () => {
    expect(fraseDeBorradoParcialCorrecta('movimientos', 'BORRAR MOVIMIENTOS')).toBe(true);
    expect(fraseDeBorradoParcialCorrecta('movimientos', 'BORRAR DATOS')).toBe(false);
    expect(fraseDeBorradoParcialCorrecta('datos', 'BORRAR DATOS')).toBe(true);
    expect(fraseDeBorradoParcialCorrecta('todo', 'BORRAR TODO')).toBe(false);
    const mov = BORRADOS_PARCIALES.movimientos.tablas;
    const datos = BORRADOS_PARCIALES.datos.tablas;
    for (const t of ['movimientos', 'movimientos_en_espera', 'calces_rechazados', 'cartolas_postergadas', 'sincronizaciones']) expect(mov).toContain(t);
    for (const t of ['compras_cuotas', 'deudas', 'abonos', 'cargas', 'respaldos_ingreso', 'capturas_ahorro', 'saldos_ahorro', 'movimientos_ahorro']) {
      expect(mov).not.toContain(t);
      expect(datos).toContain(t);
    }
    for (const t of ['cuentas', 'categorias', 'reglas_categoria', 'preferencias', 'alias_ahorro', 'sesiones_app']) {
      expect(mov).not.toContain(t);
      expect(datos).not.toContain(t);
    }
    // los hijos se borran antes que el padre
    expect(datos.indexOf('abonos')).toBeLessThan(datos.indexOf('deudas'));
    expect(datos.indexOf('movimientos')).toBeLessThan(datos.indexOf('compras_cuotas'));
  });
});
