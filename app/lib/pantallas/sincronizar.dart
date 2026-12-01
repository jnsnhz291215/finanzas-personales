import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../api/modelos.dart';
import '../estado/proveedores.dart';
import '../ui/widgets.dart';

/// Panel de sincronización: rango, modo, progreso, informe por cuenta e historial con Deshacer.
class DialogoSincronizar extends ConsumerStatefulWidget {
  const DialogoSincronizar({super.key});

  @override
  ConsumerState<DialogoSincronizar> createState() => _DialogoSincronizarState();
}

class _DialogoSincronizarState extends ConsumerState<DialogoSincronizar> {
  final _desde = TextEditingController();
  final _hasta = TextEditingController();
  String _modo = 'revisar';
  bool _ejecutando = false;
  Sincronizacion? _actual;
  List<Sincronizacion> _historial = [];
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _cargarHistorial();
  }

  @override
  void dispose() {
    _timer?.cancel();
    _desde.dispose();
    _hasta.dispose();
    super.dispose();
  }

  Future<void> _cargarHistorial() async {
    try {
      final lista = await ref.read(repositorioProvider).sincronizaciones();
      if (mounted) setState(() => _historial = lista);
    } catch (_) {}
  }

  Future<void> _ejecutar() async {
    setState(() => _ejecutando = true);
    try {
      final creada = await ref.read(repositorioProvider).iniciarSincronizacion(modo: _modo, desde: _desde.text.trim(), hasta: _hasta.text.trim());
      setState(() => _actual = creada);
      _timer?.cancel();
      _timer = Timer.periodic(const Duration(seconds: 2), (_) => _seguir(creada.id));
    } catch (e) {
      if (mounted) avisar(context, ApiError.desde(e).causa);
      if (mounted) setState(() => _ejecutando = false);
    }
  }

  Future<void> _seguir(int id) async {
    try {
      final fila = await ref.read(repositorioProvider).sincronizacion(id);
      if (!mounted) return;
      setState(() => _actual = fila);
      if (!fila.enCurso) {
        _timer?.cancel();
        setState(() => _ejecutando = false);
        await _cargarHistorial();
      }
    } catch (e) {
      _timer?.cancel();
      if (mounted) {
        setState(() => _ejecutando = false);
        avisar(context, ApiError.desde(e).causa);
      }
    }
  }

  Future<void> _deshacer(int id) async {
    try {
      await ref.read(repositorioProvider).deshacerSincronizacion(id);
      await _cargarHistorial();
      if (mounted) avisar(context, 'Deshice lo aplicado. Los movimientos siguen.');
    } catch (e) {
      if (mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ancho = MediaQuery.sizeOf(context).width;
    return Dialog(
      child: SizedBox(
        width: ancho >= 700 ? 640 : ancho - 32,
        height: 560,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              const FaIcon(FontAwesomeIcons.arrowsRotate, size: 16),
              const SizedBox(width: 8),
              Text('Sincronizar', style: Theme.of(context).textTheme.titleLarge),
              const Spacer(),
              IconButton(tooltip: 'Cerrar', onPressed: () => Navigator.pop(context), icon: const FaIcon(FontAwesomeIcons.xmark, size: 16)),
            ]),
            const SizedBox(height: 8),
            Row(children: [
              Expanded(child: TextField(controller: _desde, decoration: const InputDecoration(labelText: 'Desde (AAAA-MM-DD)', hintText: 'Todo'))),
              const SizedBox(width: 8),
              Expanded(child: TextField(controller: _hasta, decoration: const InputDecoration(labelText: 'Hasta', hintText: 'Todo'))),
            ]),
            const SizedBox(height: 8),
            SegmentedButton<String>(
              segments: const [
                ButtonSegment(value: 'revisar', label: Text('Revisar')),
                ButtonSegment(value: 'aplicar', label: Text('Aplicar')),
              ],
              selected: {_modo},
              onSelectionChanged: _ejecutando ? null : (s) => setState(() => _modo = s.first),
            ),
            const SizedBox(height: 8),
            Align(
              alignment: Alignment.centerLeft,
              child: FilledButton.icon(
                onPressed: _ejecutando ? null : _ejecutar,
                icon: const FaIcon(FontAwesomeIcons.arrowsRotate, size: 14),
                label: const Text('Ejecutar'),
              ),
            ),
            if (_actual?.enCurso == true) ...[
              const SizedBox(height: 8),
              const LinearProgressIndicator(),
              Text('${_actual?.resumen['texto'] ?? 'Trabajando'}', style: Theme.of(context).textTheme.bodySmall),
            ],
            if (_actual != null && !_actual!.enCurso) _Estado(sync: _actual!),
            const SizedBox(height: 8),
            Expanded(
              child: ListView(children: [
                if (_actual != null) ..._grupos(context, _actual!),
                const SizedBox(height: 12),
                Text('Anteriores', style: Theme.of(context).textTheme.titleSmall),
                for (final s in _historial)
                  ListTile(
                    dense: true,
                    title: Text('${s.fecha} · ${s.modo} · ${s.estado}'),
                    subtitle: Text('${s.resumen['texto'] ?? ''}'),
                    trailing: s.modo == 'aplicar' && s.estado == 'lista'
                        ? TextButton(onPressed: () => _deshacer(s.id), child: const Text('Deshacer'))
                        : null,
                    onTap: () async {
                      final completa = await ref.read(repositorioProvider).sincronizacion(s.id);
                      if (mounted) setState(() => _actual = completa);
                    },
                  ),
              ]),
            ),
          ]),
        ),
      ),
    );
  }

  List<Widget> _grupos(BuildContext context, Sincronizacion sync) {
    final porCuenta = <String, List<ProblemaSync>>{};
    for (final p in sync.problemas) {
      porCuenta.putIfAbsent(p.cuenta ?? 'General', () => []).add(p);
    }
    return [
      for (final entrada in porCuenta.entries) ...[
        Padding(padding: const EdgeInsets.only(top: 8), child: Text(entrada.key, style: Theme.of(context).textTheme.titleSmall)),
        for (final p in entrada.value)
          ListTile(
            dense: true,
            title: Text(p.mensaje),
            subtitle: Text('${p.estado ?? ''} ${p.archivo ?? ''}'.trim()),
            trailing: p.movimientoId != null
                ? TextButton(onPressed: () { Navigator.pop(context); context.go('/movimientos'); }, child: const Text('Movimiento'))
                : (p.archivo != null && p.archivo!.contains('finanzas/ahorros')
                    ? TextButton(onPressed: () { Navigator.pop(context); context.go('/ahorros'); }, child: const Text('Archivo'))
                    : null),
          ),
      ],
    ];
  }
}

class _Estado extends StatelessWidget {
  const _Estado({required this.sync});
  final Sincronizacion sync;

  @override
  Widget build(BuildContext context) {
    final abiertas = sync.problemas.isEmpty ? (sync.resumen['pendientes'] as num?)?.toInt() ?? 0 : sync.abiertas;
    final cuadra = sync.estado != 'error' && abiertas == 0;
    final color = cuadra ? const Color(0xFF1B7F4E) : Theme.of(context).colorScheme.error;
    final texto = cuadra ? 'Todo cuadra' : '$abiertas diferencias';
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Text(texto, style: Theme.of(context).textTheme.titleMedium?.copyWith(color: color, fontWeight: FontWeight.w700)),
    );
  }
}
