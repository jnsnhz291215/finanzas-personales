import 'dart:async';

import 'package:desktop_drop/desktop_drop.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../api/modelos.dart';
import '../estado/proveedores.dart';
import '../formato.dart';
import '../ui/shell.dart';
import '../ui/widgets.dart';

const _extensiones = ['pdf', 'jpg', 'jpeg', 'png'];

/// Carga de archivos y texto en formato chat: abajo se sube; arriba están las cargas como burbujas (lo que subiste y la respuesta del sistema). El
/// servidor las analiza y deja cada movimiento «en espera»; se resuelven en Telegram con /pendientes.
class PantallaCarga extends ConsumerStatefulWidget {
  const PantallaCarga({super.key});

  @override
  ConsumerState<PantallaCarga> createState() => _PantallaCargaState();
}

class _PantallaCargaState extends ConsumerState<PantallaCarga> {
  final _texto = TextEditingController();
  final _scroll = ScrollController();
  final List<ArchivoSubido> _adjuntos = [];
  Timer? _reloj;
  bool _subiendo = false;
  bool _arrastrando = false;
  Object? _error;
  int _vistas = 0;

  @override
  void initState() {
    super.initState();
    // Mientras algo se analiza, se refresca cada 3 segundos
    _reloj = Timer.periodic(const Duration(seconds: 3), (_) {
      final cargas = ref.read(cargasProvider).value;
      if (cargas != null && cargas.any((c) => c.analizando)) ref.invalidate(cargasProvider);
    });
  }

  @override
  void dispose() {
    _reloj?.cancel();
    _texto.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _elegirArchivos() async {
    try {
      final r = await FilePicker.platform.pickFiles(allowMultiple: true, type: FileType.custom, allowedExtensions: _extensiones, withData: true);
      if (r == null) return;
      setState(() {
        for (final f in r.files) {
          if (f.bytes != null) _adjuntos.add(ArchivoSubido(nombre: f.name, bytes: f.bytes!));
        }
      });
    } catch (e) {
      setState(() => _error = e);
    }
  }

  Future<void> _soltaron(DropDetails d) async {
    final nuevos = <ArchivoSubido>[];
    var otros = 0;
    for (final item in d.items) {
      if (item is! DropFileItem) {
        otros++;
        continue;
      }
      final ext = item.name.split('.').last.toLowerCase();
      if (!_extensiones.contains(ext)) {
        otros++;
        continue;
      }
      nuevos.add(ArchivoSubido(nombre: item.name, bytes: await item.file.readAsBytes()));
    }
    if (!mounted) return;
    setState(() {
      _arrastrando = false;
      _adjuntos.addAll(nuevos);
      if (otros > 0) _error = const ApiError(paso: 'cargas', causa: 'Solo se aceptan PDF e imágenes (jpg, jpeg, png).');
    });
  }

  Future<void> _enviar() async {
    if (_subiendo || (_adjuntos.isEmpty && _texto.text.trim().isEmpty)) return;
    setState(() {
      _subiendo = true;
      _error = null;
    });
    try {
      await ref.read(repositorioProvider).subirCarga(texto: _texto.text, archivos: List.of(_adjuntos));
      _texto.clear();
      _adjuntos.clear();
      ref.invalidate(cargasProvider);
    } catch (e) {
      _error = e;
    } finally {
      if (mounted) setState(() => _subiendo = false);
    }
  }

  Future<void> _cancelar(Carga c) async {
    try {
      await ref.read(repositorioProvider).cancelarCarga(c.id);
      ref.invalidate(cargasProvider);
    } catch (e) {
      if (mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  void _bajar(int cantidad) {
    if (cantidad == _vistas) return;
    _vistas = cantidad;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
    });
  }

  @override
  Widget build(BuildContext context) {
    final cargas = ref.watch(cargasProvider);
    final lista = cargas.value;
    final hayAnalizando = lista?.any((c) => c.analizando) ?? false;
    final tema = Theme.of(context);

    Widget historial;
    if (lista == null) {
      historial = cargas.hasError
          ? ErrorVista(error: cargas.error!, onReintentar: () => ref.invalidate(cargasProvider))
          : const CargandoVista();
    } else if (lista.isEmpty) {
      historial = const VacioVista(
        icono: FontAwesomeIcons.fileArrowUp,
        texto: 'Sube cartolas (PDF o imagen) y, si quieres, escribe de qué cuenta son, por ejemplo «credito 8263».\nLas reviso aquí y las resuelves en Telegram.',
      );
    } else {
      // De la más antigua a la más nueva: lo último queda abajo, junto al campo de texto
      final orden = lista.reversed.toList();
      _bajar(orden.length * 10 + orden.where((c) => c.analizando).length);
      historial = ListView(
        controller: _scroll,
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
        children: [for (final c in orden) _Conversacion(carga: c, alCancelar: () => _cancelar(c))],
      );
    }

    return Scaffold(
      appBar: appBarSeccion(context, 'Carga'),
      body: DropTarget(
        onEnter: (_) => setState(() => _arrastrando = true),
        onLeave: () => setState(() => _arrastrando = false),
        onDrop: _soltaron,
        child: Stack(children: [
          ContenidoCentrado(
            child: Column(children: [
              Expanded(child: historial),
              const Divider(height: 1),
              _Compositor(
                texto: _texto,
                adjuntos: _adjuntos,
                subiendo: _subiendo,
                bloqueado: hayAnalizando,
                error: _error,
                alAdjuntar: _elegirArchivos,
                alQuitar: (a) => setState(() => _adjuntos.remove(a)),
                alEnviar: _enviar,
              ),
            ]),
          ),
          if (_arrastrando)
            Positioned.fill(
              child: IgnorePointer(
                child: Container(
                  color: tema.colorScheme.primary.withValues(alpha: 0.12),
                  alignment: Alignment.center,
                  child: Text('Suelta aquí los archivos', style: tema.textTheme.titleLarge),
                ),
              ),
            ),
        ]),
      ),
    );
  }
}

class _Compositor extends StatelessWidget {
  const _Compositor({
    required this.texto,
    required this.adjuntos,
    required this.subiendo,
    required this.bloqueado,
    required this.error,
    required this.alAdjuntar,
    required this.alQuitar,
    required this.alEnviar,
  });

  final TextEditingController texto;
  final List<ArchivoSubido> adjuntos;
  final bool subiendo;

  /// Ya hay una carga analizándose: el servidor solo acepta una a la vez.
  final bool bloqueado;
  final Object? error;
  final VoidCallback alAdjuntar;
  final ValueChanged<ArchivoSubido> alQuitar;
  final VoidCallback alEnviar;

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (error != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: ErrorBanner(error: ApiError.desde(error!))),
          if (adjuntos.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Wrap(spacing: 6, runSpacing: 6, children: [
                for (final a in adjuntos)
                  InputChip(
                    avatar: const FaIcon(FontAwesomeIcons.file, size: 13),
                    label: Text(a.nombre, overflow: TextOverflow.ellipsis),
                    onDeleted: () => alQuitar(a),
                  ),
              ]),
            ),
          Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
            IconButton(tooltip: 'Adjuntar archivos', onPressed: subiendo ? null : alAdjuntar, icon: const FaIcon(FontAwesomeIcons.paperclip, size: 18)),
            Expanded(
              child: TextField(
                controller: texto,
                minLines: 1,
                maxLines: 4,
                maxLength: 500,
                decoration: const InputDecoration(hintText: 'Texto opcional: «credito 8263»', counterText: ''),
                onSubmitted: (_) => alEnviar(),
              ),
            ),
            const SizedBox(width: 4),
            IconButton.filled(
              tooltip: bloqueado ? 'Hay una carga analizándose: espera a que termine' : 'Enviar',
              onPressed: (subiendo || bloqueado) ? null : alEnviar,
              icon: subiendo
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                  : const FaIcon(FontAwesomeIcons.paperPlane, size: 16),
            ),
          ]),
          Text(
            'PDF o imágenes, hasta 10 archivos de 15 MB. En escritorio puedes arrastrarlos aquí.',
            style: tema.textTheme.bodySmall,
          ),
        ]),
      ),
    );
  }
}

/// Lo que subiste (a la derecha) y la respuesta del sistema (a la izquierda)
class _Conversacion extends ConsumerWidget {
  const _Conversacion({required this.carga, required this.alCancelar});

  final Carga carga;
  final VoidCallback alCancelar;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tema = Theme.of(context);
    final c = carga;
    final hora = '${fechaCLDe(c.creada)} ${c.creada.hour.toString().padLeft(2, '0')}:${c.creada.minute.toString().padLeft(2, '0')}';

    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Column(children: [
        // Lo que subiste
        _Burbuja(
          derecha: true,
          color: tema.colorScheme.primaryContainer,
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            for (final a in c.archivos)
              Padding(
                padding: const EdgeInsets.only(bottom: 2),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  const FaIcon(FontAwesomeIcons.file, size: 13),
                  const SizedBox(width: 6),
                  Flexible(child: Text(a.nombre)),
                ]),
              ),
            if (c.texto != null) Text('«${c.texto}»'),
            Text(hora, style: tema.textTheme.bodySmall),
          ]),
        ),
        const SizedBox(height: 6),
        // La respuesta del sistema
        _Burbuja(
          derecha: false,
          color: tema.colorScheme.surfaceContainerHighest,
          child: _Respuesta(carga: c, alCancelar: alCancelar),
        ),
      ]),
    );
  }
}

class _Burbuja extends StatelessWidget {
  const _Burbuja({required this.derecha, required this.color, required this.child});

  final bool derecha;
  final Color color;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Align(
      alignment: derecha ? Alignment.centerRight : Alignment.centerLeft,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * 0.85 > 560 ? 560 : MediaQuery.sizeOf(context).width * 0.85),
        child: Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(14)),
          child: child,
        ),
      ),
    );
  }
}

class _Respuesta extends ConsumerWidget {
  const _Respuesta({required this.carga, required this.alCancelar});

  final Carga carga;
  final VoidCallback alCancelar;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tema = Theme.of(context);
    final c = carga;
    final fallidos = c.archivos.where((a) => a.fallo).toList();

    Widget estado;
    switch (c.estado) {
      case 'analizando':
        estado = Row(mainAxisSize: MainAxisSize.min, children: [
          const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
          const SizedBox(width: 10),
          const Text('Analizando...'),
          const SizedBox(width: 8),
          TextButton(onPressed: alCancelar, child: const Text('Cancelar')),
        ]);
      case 'error':
        estado = Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            FaIcon(FontAwesomeIcons.circleExclamation, size: 15, color: tema.colorScheme.error),
            const SizedBox(width: 8),
            Text('No pude analizar la carga', style: TextStyle(fontWeight: FontWeight.w700, color: tema.colorScheme.error)),
          ]),
          Text('${c.errorPaso ?? 'analizar'}: ${c.errorCausa ?? 'sin detalle'}'),
        ]);
      case 'cancelada':
        estado = const Row(mainAxisSize: MainAxisSize.min, children: [FaIcon(FontAwesomeIcons.ban, size: 14), SizedBox(width: 8), Text('Carga cancelada')]);
      case 'terminada':
        final ok = (c.porEstado['aceptado'] ?? 0) + (c.porEstado['editado'] ?? 0);
        estado = Row(mainAxisSize: MainAxisSize.min, children: [
          const FaIcon(FontAwesomeIcons.circleCheck, size: 15),
          const SizedBox(width: 8),
          Flexible(child: Text(c.movimientos == 0 ? 'Carga terminada: no encontré movimientos nuevos.' : 'Carga terminada: $ok aceptados, ${c.porEstado['descartado'] ?? 0} descartados.')),
        ]);
      default:
        final extras = [
          if (c.duplicados > 0) '${c.duplicados} posible${c.duplicados == 1 ? '' : 's'} duplicado${c.duplicados == 1 ? '' : 's'}',
          if (c.sinVencer > 0) '${c.sinVencer} de cartola sin vencer',
        ];
        estado = Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            const FaIcon(FontAwesomeIcons.listCheck, size: 15),
            const SizedBox(width: 8),
            Flexible(
              child: Text(
                'Carga lista: ${c.movimientos} movimiento${c.movimientos == 1 ? '' : 's'}${extras.isEmpty ? '' : ', ${extras.join(', ')}'}',
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
          ]),
          const SizedBox(height: 6),
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Padding(padding: EdgeInsets.only(top: 3), child: FaIcon(FontAwesomeIcons.paperPlane, size: 12)),
            const SizedBox(width: 8),
            Expanded(child: Text('Resuélvelos en Telegram con /pendientes', style: tema.textTheme.bodySmall)),
          ]),
        ]);
    }

    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      estado,
      for (final a in fallidos)
        Padding(
          padding: const EdgeInsets.only(top: 6),
          child: Text('${a.paso ?? 'analizar'} · ${a.nombre}: ${a.causa ?? 'no se pudo leer'}', style: TextStyle(color: tema.colorScheme.error, fontSize: 13)),
        ),
      if (c.movimientos > 0 && c.estado != 'analizando' && c.estado != 'cancelada') _Movimientos(cargaId: c.id, cantidad: c.movimientos),
    ]);
  }
}

/// Los movimientos en espera de una carga, solo lectura (se carga el detalle al abrirlo)
class _Movimientos extends ConsumerStatefulWidget {
  const _Movimientos({required this.cargaId, required this.cantidad});

  final int cargaId;
  final int cantidad;

  @override
  ConsumerState<_Movimientos> createState() => _MovimientosState();
}

class _MovimientosState extends ConsumerState<_Movimientos> {
  bool _abierto = false;

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      TextButton.icon(
        onPressed: () => setState(() => _abierto = !_abierto),
        icon: FaIcon(_abierto ? FontAwesomeIcons.chevronUp : FontAwesomeIcons.chevronDown, size: 12),
        label: Text(_abierto ? 'Ocultar movimientos' : 'Ver los ${widget.cantidad} movimientos'),
      ),
      if (_abierto)
        ref.watch(cargaDetalleProvider(widget.cargaId)).when(
              loading: () => const Padding(padding: EdgeInsets.all(8), child: LinearProgressIndicator()),
              error: (e, _) => ErrorBanner(error: ApiError.desde(e)),
              data: (c) => Column(children: [
                for (final m in c.lista ?? const <MovimientoEspera>[])
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(m.descripcion, maxLines: 2, overflow: TextOverflow.ellipsis),
                          Text(
                            [
                              fechaCL(m.fecha),
                              '${m.tipo == 'abono' ? '+' : '-'}${clp(m.monto)}',
                              if (m.categoria != null) m.categoria!,
                              if (m.cuenta != null) m.cuenta!,
                              if (m.cuota != null) 'cuota ${m.cuota}',
                            ].join(' · '),
                            style: tema.textTheme.bodySmall,
                          ),
                          if (m.motivo != null)
                            Text(m.motivo!, style: TextStyle(fontSize: 12, fontStyle: FontStyle.italic, color: tema.colorScheme.tertiary)),
                        ]),
                      ),
                      const SizedBox(width: 8),
                      Chip(label: Text(_etiquetaEstado(m.estado)), visualDensity: VisualDensity.compact),
                    ]),
                  ),
              ]),
            ),
    ]);
  }
}

String _etiquetaEstado(String e) => switch (e) {
      'aceptado' => 'Aceptado',
      'descartado' => 'Descartado',
      'editado' => 'Editado',
      _ => 'En espera',
    };
