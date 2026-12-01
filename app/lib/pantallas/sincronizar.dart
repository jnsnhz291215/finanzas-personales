import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../api/modelos.dart';
import '../estado/proveedores.dart';
import '../ui/widgets.dart';

/// Informe de sincronización: lo que no cuadra por cuenta y el historial con Deshacer. No tiene Desde, Hasta ni modo: se llega por «Sincronizar»
/// (que sincroniza todo el historial en modo aplicar) o por «Ver» en el aviso. El modo revisar con fechas queda en la API y en /sincronizar de Telegram.
class DialogoSincronizar extends ConsumerStatefulWidget {
  const DialogoSincronizar({super.key, this.inicial});

  /// La sincronización que se muestra al abrir.
  final Sincronizacion? inicial;

  @override
  ConsumerState<DialogoSincronizar> createState() => _DialogoSincronizarState();
}

class _DialogoSincronizarState extends ConsumerState<DialogoSincronizar> {
  Sincronizacion? _actual;
  List<Sincronizacion> _historial = [];
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _actual = widget.inicial;
    _cargarHistorial();
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _cargarHistorial() async {
    try {
      final lista = await ref.read(repositorioProvider).sincronizaciones();
      if (mounted) setState(() => _historial = lista);
    } catch (_) {}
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

/// El botón «Sincronizar»: pregunta «¿Sincronizar?» (Sí / No) y, con Sí, corre en modo aplicar sobre todo el historial (el servidor deja un respaldo antes) y
/// avisa el resultado, por ejemplo «Sincronizado: 3 corregidos, 2 en Pendientes». Si quedaron cosas por revisar, el aviso trae «Ver» y abre el informe.
Future<void> confirmarYSincronizar(BuildContext context) async {
  final repo = ProviderScope.containerOf(context).read(repositorioProvider);
  final messenger = ScaffoldMessenger.of(context);
  final navigator = Navigator.of(context, rootNavigator: true);
  final ok = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: const Text('¿Sincronizar?'),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('No')),
        FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Sí')),
      ],
    ),
  );
  if (ok != true) return;
  messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(const SnackBar(content: Text('Sincronizando...'), duration: Duration(minutes: 5)));
  try {
    final creada = await repo.iniciarSincronizacion(modo: 'aplicar');
    Sincronizacion fila = creada;
    // Se espera a que termine (cada 2 segundos, hasta 15 minutos)
    for (var i = 0; i < 450 && fila.enCurso; i++) {
      await Future<void>.delayed(const Duration(seconds: 2));
      fila = await repo.sincronizacion(creada.id);
    }
    final aplicados = (fila.resumen['aplicados'] as num?)?.toInt() ?? 0;
    final pendientes = (fila.resumen['pendientes'] as num?)?.toInt() ?? 0;
    messenger.hideCurrentSnackBar();
    final texto = fila.estado == 'error'
        ? 'No pude terminar de sincronizar: ${fila.resumen['texto'] ?? 'error'}'
        : 'Sincronizado: $aplicados corregidos, $pendientes en Pendientes';
    final terminada = fila;
    messenger.showSnackBar(SnackBar(
      content: Text(texto),
      duration: const Duration(seconds: 12),
      action: (pendientes > 0 || fila.estado == 'error')
          ? SnackBarAction(
              label: 'Ver',
              onPressed: () => showDialog<void>(context: navigator.context, builder: (_) => DialogoSincronizar(inicial: terminada)),
            )
          : null,
    ));
  } catch (e) {
    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(ApiError.desde(e).causa)));
  }
}
