import 'package:intl/intl.dart';

const String _localeApp = 'es_CL';

final NumberFormat _clp = NumberFormat.currency(locale: _localeApp, symbol: r'$', decimalDigits: 0);

/// Pesos chilenos con separador de miles: 12500 -> $12.500 (los negativos llevan el signo: -$12.500).
String clp(num monto) => _clp.format(monto);

/// "2026-11-05" -> "05-11-2026" (si no es una fecha, tal cual).
String fechaCL(String iso) {
  final f = DateTime.tryParse(iso);
  return f == null ? iso : DateFormat('dd-MM-yyyy', _localeApp).format(f);
}

String fechaCLDe(DateTime f) => DateFormat('dd-MM-yyyy', _localeApp).format(f);

/// Un mes como "noviembre 2026" (con la primera letra en mayúscula).
String nombreMes(DateTime f) {
  final t = DateFormat('MMMM yyyy', _localeApp).format(f);
  return t.isEmpty ? t : t[0].toUpperCase() + t.substring(1);
}

/// El mes de una fecha como lo pide la API: AAAA-MM.
String mesApi(DateTime f) => '${f.year.toString().padLeft(4, '0')}-${f.month.toString().padLeft(2, '0')}';

/// Interpreta lo que se escribe en un campo de monto ("12.500", "12500", "$ 12.500") como pesos enteros; null si no es un monto.
int? montoDeTexto(String texto) {
  final limpio = texto.replaceAll(RegExp(r'[^\d]'), '');
  if (limpio.isEmpty) return null;
  final n = int.tryParse(limpio);
  return (n == null || n <= 0) ? null : n;
}
