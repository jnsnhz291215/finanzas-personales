import 'dart:typed_data';

/// Un archivo soltado en la ventana (nombre y contenido).
class ArchivoArrastrado {
  const ArchivoArrastrado({required this.nombre, required this.bytes});

  final String nombre;
  final Uint8List bytes;
}
