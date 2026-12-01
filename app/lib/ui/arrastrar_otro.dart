// Fuera de la web no hay eventos del navegador: el arrastre lo atiende desktop_drop (ver zona_arrastre.dart).
import 'arrastrar_tipos.dart';

void Function() registrarArrastre({required void Function(bool encima) alCambiar, required Future<void> Function(List<ArchivoArrastrado> archivos) alSoltar}) {
  return () {};
}
