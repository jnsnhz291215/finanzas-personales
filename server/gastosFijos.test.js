import { calzarFijos, totalesDeFijos, aplicaEnMes, fechaEsperada, detectarRepetidos, textoPropuesta, estadoDeFijoTexto } from './gastosFijos.js';
import { calcularPlan } from './planAhorro.js';

const fijo = (extra = {}) => ({ id: 1, nombre: 'Netflix', monto: 9990, activo: true, monto_aproximado: false, frecuencia: 'mensual', dia_pago: 5, palabras_clave: null, creado_en: '2026-01-10', ...extra });
const cargo = (id, fecha, descripcion, monto, extra = {}) => ({ id, fecha, descripcion, monto, gasto_fijo_id: null, compra_cuota_id: null, ...extra });

describe('estado del mes de un gasto fijo', () => {
  test('cobrado cuando hay un cargo con su glosa y su monto; pendiente (con fecha esperada) si no', () => {
    const [cobrado] = calzarFijos({ fijos: [fijo()], movimientos: [cargo(10, '2026-11-05', 'NETFLIX.COM 123', 9990)], mes: '2026-11', hoy: '2026-11-25' });
    expect(cobrado.estado).toBe('cobrado');
    expect(cobrado.movimiento_id).toBe(10);
    const [pendiente] = calzarFijos({ fijos: [fijo()], movimientos: [], mes: '2026-11', hoy: '2026-11-25' });
    expect(pendiente.estado).toBe('pendiente');
    expect(pendiente.fecha_esperada).toBe('2026-11-05');
    expect(pendiente.atrasado).toBe(true);
  });

  test('un monto distinto no se da por cobrado, salvo que sea aproximado y esté dentro de ±10 %', () => {
    const mov = [cargo(10, '2026-11-05', 'NETFLIX', 10500)];
    expect(calzarFijos({ fijos: [fijo()], movimientos: mov, mes: '2026-11', hoy: '2026-11-25' })[0].estado).toBe('pendiente');
    expect(calzarFijos({ fijos: [fijo()], movimientos: mov, mes: '2026-11', hoy: '2026-11-25' })[0].cobro_distinto.monto).toBe(10500);
    expect(calzarFijos({ fijos: [fijo({ monto_aproximado: true })], movimientos: mov, mes: '2026-11', hoy: '2026-11-25' })[0].estado).toBe('cobrado');
  });

  test('la glosa de calce manda sobre el nombre, y una cuota (pago por partes) nunca calza', () => {
    const f = fijo({ nombre: 'Internet', monto: 25990, palabras_clave: 'vtr, movistar' });
    expect(calzarFijos({ fijos: [f], movimientos: [cargo(1, '2026-11-10', 'PAGO MOVISTAR', 25990)], mes: '2026-11', hoy: '2026-11-25' })[0].estado).toBe('cobrado');
    expect(calzarFijos({ fijos: [f], movimientos: [cargo(1, '2026-11-10', 'PAGO MOVISTAR', 25990, { compra_cuota_id: 3 })], mes: '2026-11', hoy: '2026-11-25' })[0].estado).toBe('pendiente');
  });

  test('un movimiento solo cuenta para un gasto fijo; pausado y no_aplica no suman', () => {
    const fijos = [fijo(), fijo({ id: 2, nombre: 'Netflix 2' }), fijo({ id: 3, nombre: 'Seguro', monto: 50000, frecuencia: 'anual', mes_inicio: 3 }), fijo({ id: 4, nombre: 'Gym', activo: false })];
    const r = calzarFijos({ fijos, movimientos: [cargo(10, '2026-11-05', 'NETFLIX.COM', 9990)], mes: '2026-11', hoy: '2026-11-25' });
    expect(r.map(g => g.estado)).toEqual(['cobrado', 'pendiente', 'no_aplica', 'pausado']);
    expect(totalesDeFijos(r)).toMatchObject({ total: 19980, cobrado: 9990, pendiente: 9990, cantidad: 2 });
    expect(estadoDeFijoTexto(r[0])).toBe('Cobrado el 05-11 por $9.990');
  });

  test('frecuencia y fecha esperada', () => {
    expect(aplicaEnMes(fijo({ frecuencia: 'trimestral', mes_inicio: 3, creado_en: '2026-03-01' }), '2026-06')).toBe(true);
    expect(aplicaEnMes(fijo({ frecuencia: 'trimestral', mes_inicio: 3, creado_en: '2026-03-01' }), '2026-07')).toBe(false);
    expect(fechaEsperada(fijo({ dia_pago: 31 }), '2026-02')).toBe('2026-02-28');
    expect(fechaEsperada(fijo({ dia_pago: null }), '2026-02')).toBeNull();
  });
});

describe('detección de gastos fijos', () => {
  const meses = ['2026-08', '2026-09', '2026-10', '2026-11'];
  test('3 o más meses seguidos con un monto parecido se proponen; con menos o con cuotas, no', () => {
    const netflix = meses.map((m, i) => cargo(i + 1, `${m}-05`, 'NETFLIX.COM 123', 9990 + i * 100, { cuenta_id: 4 }));
    const p = detectarRepetidos({ cargos: netflix });
    expect(p).toHaveLength(1);
    expect(p[0].meses).toHaveLength(4);
    expect(textoPropuesta(p[0])).toContain('~$');
    expect(detectarRepetidos({ cargos: netflix.slice(0, 2) })).toHaveLength(0);
    expect(detectarRepetidos({ cargos: meses.map((m, i) => cargo(i + 1, `${m}-05`, `APPLE STORE ${i + 1}/12`, 20000)) })).toHaveLength(0);
    expect(detectarRepetidos({ cargos: netflix.map((c, i) => ({ ...c, monto: 5000 + i * 3000 })) })).toHaveLength(0);
  });

  test('no propone lo que ya es un gasto fijo ni lo descartado', () => {
    const netflix = meses.map((m, i) => cargo(i + 1, `${m}-05`, 'NETFLIX.COM', 9990));
    expect(detectarRepetidos({ cargos: netflix, fijos: [fijo()] })).toHaveLength(0);
    expect(detectarRepetidos({ cargos: netflix, descartados: new Set(['netflix com']) })).toHaveLength(0);
  });
});

describe('plan con gastos fijos del mes', () => {
  test('el disponible descuenta lo cobrado de verdad más lo pendiente', () => {
    const plan = { ingreso_base: 1000000, pct_fijos: 50, pct_libres: 30, pct_ahorro: 20 };
    const sin = calcularPlan({ plan, gastosFijos: [fijo({ monto: 100000 })], hoy: '2026-11-10' });
    const con = calcularPlan({ plan, gastosFijos: [fijo({ monto: 100000 })], hoy: '2026-11-10', fijosMes: { cobrado: 90000, pendiente: 20000 } });
    expect(sin.fijos.real).toBe(100000);
    expect(con.fijos.real).toBe(110000);
    expect(con.disponible).toBe(sin.disponible - 10000);
  });
});

describe('persona y dato clave', () => {
  const tel = fijo({ id: 5, nombre: 'Telefonía', monto: 9990, destinatario: 'Mamá', palabras_clave: null });
  test('una transferencia a la persona con un monto parecido es el pago; con otro monto queda para preguntar', () => {
    const igual = calzarFijos({ fijos: [tel], movimientos: [cargo(1, '2026-11-06', 'TRANSFERENCIA A MAMA', 10200)], mes: '2026-11', hoy: '2026-11-25' })[0];
    expect(igual.estado).toBe('cobrado');
    const otra = calzarFijos({ fijos: [tel], movimientos: [cargo(1, '2026-11-06', 'TRANSFERENCIA A MAMA', 24000)], mes: '2026-11', hoy: '2026-11-25' })[0];
    expect(otra.estado).toBe('pendiente');
    expect(otra.transferencias_persona).toEqual([{ movimiento_id: 1, fecha: '2026-11-06', monto: 24000 }]);
  });

  test('una respuesta «No» no se vuelve a preguntar y un «Sí» deja el gasto pagado', () => {
    const mov = [cargo(1, '2026-11-06', 'TRANSFERENCIA A MAMA', 24000)];
    const no = calzarFijos({ fijos: [tel], movimientos: mov, mes: '2026-11', hoy: '2026-11-25', rechazados: new Set(['1:5']) })[0];
    expect(no.transferencias_persona).toEqual([]);
    const si = calzarFijos({ fijos: [tel], movimientos: mov, mes: '2026-11', hoy: '2026-11-25', pagos: new Map([[5, { movimiento_id: 1, fecha: '2026-11-06', monto: 9990 }]]) })[0];
    expect(si.estado).toBe('cobrado');
    expect(si.monto_cobrado).toBe(9990);
  });

  test('el dato clave se busca primero, sin importar mayúsculas ni tildes', () => {
    const f = fijo({ id: 6, nombre: 'Plan celular', monto: 15000, dato_clave: 'vivian' });
    const r = calzarFijos({ fijos: [f], movimientos: [cargo(1, '2026-11-08', 'TEF A VIVIÁN PEREZ', 15200)], mes: '2026-11', hoy: '2026-11-25' })[0];
    expect(r.estado).toBe('cobrado');
  });
});
