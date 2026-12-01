// Arrastre de archivos con los eventos del navegador (web). desktop_drop no recibe nada en web, así que se escuchan los eventos de la ventana.
import 'dart:js_interop';
import 'dart:typed_data';

import 'package:web/web.dart' as web;

import 'arrastrar_tipos.dart';

/// Escucha dragenter/dragover/dragleave/drop de la ventana (solo cuando lo que se arrastra trae archivos). Devuelve la función que deja de escuchar.
void Function() registrarArrastre({required void Function(bool encima) alCambiar, required Future<void> Function(List<ArchivoArrastrado> archivos) alSoltar}) {
  var contador = 0;

  bool traeArchivos(web.DragEvent e) {
    final tipos = e.dataTransfer?.types;
    if (tipos == null) return false;
    return tipos.toDart.any((t) => t.toDart == 'Files');
  }

  final entrar = ((web.DragEvent e) {
    if (!traeArchivos(e)) return;
    e.preventDefault();
    contador++;
    alCambiar(true);
  }).toJS;
  // Sin preventDefault en dragover el navegador no deja soltar
  final sobre = ((web.DragEvent e) {
    if (!traeArchivos(e)) return;
    e.preventDefault();
  }).toJS;
  final salir = ((web.DragEvent e) {
    if (!traeArchivos(e)) return;
    contador--;
    if (contador <= 0) {
      contador = 0;
      alCambiar(false);
    }
  }).toJS;
  final soltar = ((web.DragEvent e) {
    if (!traeArchivos(e)) return;
    e.preventDefault();
    contador = 0;
    alCambiar(false);
    final lista = e.dataTransfer?.files;
    if (lista == null) return;
    () async {
      final archivos = <ArchivoArrastrado>[];
      for (var i = 0; i < lista.length; i++) {
        final f = lista.item(i);
        if (f == null) continue;
        final buffer = await f.arrayBuffer().toDart;
        archivos.add(ArchivoArrastrado(nombre: f.name, bytes: Uint8List.view(buffer.toDart)));
      }
      await alSoltar(archivos);
    }();
  }).toJS;

  web.window.addEventListener('dragenter', entrar);
  web.window.addEventListener('dragover', sobre);
  web.window.addEventListener('dragleave', salir);
  web.window.addEventListener('drop', soltar);
  return () {
    web.window.removeEventListener('dragenter', entrar);
    web.window.removeEventListener('dragover', sobre);
    web.window.removeEventListener('dragleave', salir);
    web.window.removeEventListener('drop', soltar);
  };
}
