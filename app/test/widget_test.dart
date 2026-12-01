import 'package:finanzas_app/api/api_error.dart';
import 'package:finanzas_app/formato.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';

void main() {
  setUpAll(() async => initializeDateFormatting('es_CL'));

  test('los montos salen en pesos chilenos con separador de miles', () {
    expect(clp(12500), r'$12.500');
    expect(clp(1416324), r'$1.416.324');
    expect(clp(-5500), contains('5.500'));
  });

  test('un monto escrito a mano se interpreta como pesos enteros', () {
    expect(montoDeTexto('12.500'), 12500);
    expect(montoDeTexto(r'$ 1.000.000'), 1000000);
    expect(montoDeTexto(''), isNull);
    expect(montoDeTexto('0'), isNull);
  });

  test('las fechas y los meses salen en español', () {
    expect(fechaCL('2026-11-05'), '05-11-2026');
    expect(nombreMes(DateTime(2026, 11)), 'Noviembre 2026');
    expect(mesApi(DateTime(2026, 3)), '2026-03');
  });

  test('un error de la API conserva su paso y su causa', () {
    const e = ApiError(paso: 'red', causa: 'Solo accesible desde la red local o Tailscale', estado: 403);
    expect(e.esRed, isTrue);
    expect(e.toString(), 'red: Solo accesible desde la red local o Tailscale');
  });
}
