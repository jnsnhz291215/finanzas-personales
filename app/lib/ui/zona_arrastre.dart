import 'package:desktop_drop/desktop_drop.dart';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:material_ui/material_ui.dart';

import 'arrastrar_otro.dart' if (dart.library.js_interop) 'arrastrar_web.dart' as nativo;
import 'arrastrar_tipos.dart';

export 'arrastrar_tipos.dart';

/// Una zona donde se pueden soltar archivos. En la web usa el arrastre del navegador (los eventos de la ventana: desktop_drop no recibe nada ahí) y en
/// escritorio, desktop_drop. Mientras algo se arrastra encima, dibuja un borde visible y un texto. `extensiones`: las que se aceptan (sin punto).
class ZonaArrastre extends StatefulWidget {
  const ZonaArrastre({super.key, required this.child, required this.alSoltar, this.extensiones = const [], this.texto = 'Suelta aquí los archivos'});

  final Widget child;

  /// Los archivos aceptados; los demás se descartan y `rechazados` dice cuántos eran.
  final Future<void> Function(List<ArchivoArrastrado> archivos, int rechazados) alSoltar;
  final List<String> extensiones;
  final String texto;

  @override
  State<ZonaArrastre> createState() => _EstadoZonaArrastre();
}

class _EstadoZonaArrastre extends State<ZonaArrastre> {
  bool _encima = false;
  void Function()? _cancelar;

  @override
  void initState() {
    super.initState();
    if (kIsWeb) {
      _cancelar = nativo.registrarArrastre(
        alCambiar: (v) {
          if (mounted) setState(() => _encima = v);
        },
        alSoltar: _recibir,
      );
    }
  }

  @override
  void dispose() {
    _cancelar?.call();
    super.dispose();
  }

  Future<void> _recibir(List<ArchivoArrastrado> todos) async {
    final aceptados = widget.extensiones.isEmpty
        ? todos
        : todos.where((a) => widget.extensiones.contains(a.nombre.split('.').last.toLowerCase())).toList();
    if (mounted) await widget.alSoltar(aceptados, todos.length - aceptados.length);
  }

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    final contenido = Stack(children: [
      widget.child,
      if (_encima)
        Positioned.fill(
          child: IgnorePointer(
            child: Container(
              margin: const EdgeInsets.all(6),
              decoration: BoxDecoration(
                color: tema.colorScheme.primary.withValues(alpha: 0.10),
                border: Border.all(color: tema.colorScheme.primary, width: 3),
                borderRadius: BorderRadius.circular(16),
              ),
              alignment: Alignment.center,
              child: Text(widget.texto, style: tema.textTheme.titleLarge),
            ),
          ),
        ),
    ]);
    if (kIsWeb) return contenido;
    return DropTarget(
      onEnter: (_) => setState(() => _encima = true),
      onLeave: () => setState(() => _encima = false),
      onDrop: (d) async {
        setState(() => _encima = false);
        final lista = <ArchivoArrastrado>[];
        for (final item in d.items) {
          if (item is DropFileItem) lista.add(ArchivoArrastrado(nombre: item.name, bytes: await item.file.readAsBytes()));
        }
        final otros = d.items.length - lista.length;
        final aceptados = widget.extensiones.isEmpty
            ? lista
            : lista.where((a) => widget.extensiones.contains(a.nombre.split('.').last.toLowerCase())).toList();
        if (mounted) await widget.alSoltar(aceptados, otros + lista.length - aceptados.length);
      },
      child: contenido,
    );
  }
}
