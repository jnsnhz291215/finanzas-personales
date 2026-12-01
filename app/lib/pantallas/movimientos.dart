import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../api/modelos.dart';
import '../api/repositorio.dart';
import '../estado/proveedores.dart';
import '../formato.dart';
import '../tema.dart';
import '../ui/shell.dart';
import '../ui/widgets.dart';
import 'movimiento_form.dart';

/// Lista paginada con scroll infinito, filtros por fecha y categoría, alta y borrado con confirmación.
class PantallaMovimientos extends ConsumerStatefulWidget {
  const PantallaMovimientos({super.key});

  @override
  ConsumerState<PantallaMovimientos> createState() => _EstadoMovimientos();
}

class _EstadoMovimientos extends ConsumerState<PantallaMovimientos> {
  final _scroll = ScrollController();

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      // Al llegar cerca del final se pide la página siguiente
      if (_scroll.hasClients && _scroll.position.pixels >= _scroll.position.maxScrollExtent - 300) {
        ref.read(movimientosProvider.notifier).cargarMas();
      }
    });
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _elegirFechas(FiltrosMovimientos filtros) async {
    final hoy = DateTime.now();
    final rango = await showDateRangePicker(
      context: context,
      firstDate: DateTime(2000),
      lastDate: DateTime(hoy.year + 1),
      initialDateRange: filtros.desde != null && filtros.hasta != null ? DateTimeRange(start: filtros.desde!, end: filtros.hasta!) : null,
      locale: const Locale('es', 'CL'),
    );
    if (rango != null) {
      ref.read(movimientosProvider.notifier).aplicarFiltros(filtros.copiar(desde: rango.start, hasta: rango.end));
    }
  }

  Future<void> _nuevo() async {
    final creado = await showDialog<bool>(context: context, builder: (_) => const FormularioMovimiento());
    if (creado == true && mounted) {
      avisar(context, 'Movimiento guardado');
      ref.read(movimientosProvider.notifier).refrescar();
      ref.invalidate(resumenProvider);
    }
  }

  Future<void> _borrar(Movimiento m) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Eliminar movimiento'),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('${m.descripcion}\n${clp(m.monto)} · ${fechaCL(m.fecha)}', style: const TextStyle(fontWeight: FontWeight.w600)),
          const SizedBox(height: 12),
          const Text('Si era el pago de una cuota, el contador de esa compra retrocede.'),
          const SizedBox(height: 8),
          const Text('Ojo: deshacer solo existe desde Telegram. Desde la app no se puede recuperar.'),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancelar')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: Theme.of(ctx).colorScheme.error, foregroundColor: Theme.of(ctx).colorScheme.onError),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Eliminar'),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    try {
      await ref.read(repositorioProvider).eliminarMovimiento(m.id);
      ref.read(movimientosProvider.notifier).quitar(m.id);
      ref.invalidate(resumenProvider);
      if (mounted) avisar(context, 'Movimiento eliminado');
    } catch (e) {
      final error = ApiError.desde(e);
      if (mounted) avisar(context, '${error.paso}: ${error.causa}');
    }
  }

  @override
  Widget build(BuildContext context) {
    final estado = ref.watch(movimientosProvider);
    final categorias = ref.watch(categoriasProvider);
    final filtros = estado.filtros;
    final nombreCategoria = categorias.maybeWhen(
      data: (lista) => lista.where((c) => c.id == filtros.categoriaId).map((c) => c.nombre).firstOrNull,
      orElse: () => null,
    );

    return Scaffold(
      appBar: appBarSeccion(context, 'Movimientos'),
      floatingActionButton: FloatingActionButton.extended(onPressed: _nuevo, icon: const FaIcon(FontAwesomeIcons.plus, size: 16), label: const Text('Nuevo')),
      body: ContenidoCentrado(
        child: Column(children: [
          // Filtros
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
            child: Align(
              alignment: Alignment.centerLeft,
              child: Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                ActionChip(
                  avatar: const FaIcon(FontAwesomeIcons.calendarDays, size: 14),
                  label: Text(filtros.desde == null ? 'Fechas' : '${fechaCLDe(filtros.desde!)} a ${fechaCLDe(filtros.hasta ?? filtros.desde!)}'),
                  onPressed: () => _elegirFechas(filtros),
                ),
                PopupMenuButton<int?>(
                  tooltip: 'Filtrar por categoría',
                  onSelected: (id) => ref.read(movimientosProvider.notifier).aplicarFiltros(
                        id == null ? filtros.copiar(sinCategoria: true) : filtros.copiar(categoriaId: id),
                      ),
                  itemBuilder: (_) => [
                    const PopupMenuItem<int?>(value: null, child: Text('Todas las categorías')),
                    ...?categorias.value?.map((c) => PopupMenuItem<int?>(value: c.id, child: Text(c.nombre))),
                  ],
                  child: Chip(avatar: const FaIcon(FontAwesomeIcons.tag, size: 14), label: Text(nombreCategoria ?? 'Categoría')),
                ),
                if (!filtros.vacios)
                  TextButton.icon(
                    onPressed: () => ref.read(movimientosProvider.notifier).aplicarFiltros(const FiltrosMovimientos()),
                    icon: const FaIcon(FontAwesomeIcons.xmark, size: 14),
                    label: const Text('Quitar filtros'),
                  ),
                if (estado.total > 0) Text('${estado.total} en total', style: Theme.of(context).textTheme.bodySmall),
              ]),
            ),
          ),
          Expanded(child: _cuerpo(estado)),
        ]),
      ),
    );
  }

  Widget _cuerpo(MovimientosEstado estado) {
    if (estado.items.isEmpty) {
      if (estado.cargando) return const CargandoVista();
      if (estado.error != null) return ErrorVista(error: estado.error!, onReintentar: () => ref.read(movimientosProvider.notifier).refrescar());
      return const VacioVista(icono: FontAwesomeIcons.receipt, texto: 'No hay movimientos con estos filtros.');
    }
    return RefreshIndicator(
      onRefresh: () => ref.read(movimientosProvider.notifier).refrescar(),
      child: ListView.separated(
        controller: _scroll,
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.only(bottom: 96),
        itemCount: estado.items.length + 1,
        separatorBuilder: (_, _) => const Divider(height: 1),
        itemBuilder: (context, i) {
          if (i == estado.items.length) {
            if (estado.cargando) return const Padding(padding: EdgeInsets.all(20), child: Center(child: CircularProgressIndicator()));
            if (estado.error != null) {
              return Padding(
                padding: const EdgeInsets.all(16),
                child: Column(children: [
                  ErrorBanner(error: estado.error!),
                  TextButton(onPressed: () => ref.read(movimientosProvider.notifier).cargarMas(), child: const Text('Reintentar')),
                ]),
              );
            }
            return estado.hayMas ? const SizedBox(height: 24) : const Padding(padding: EdgeInsets.all(20), child: Center(child: Text('No hay más movimientos')));
          }
          return _FilaMovimiento(
            m: estado.items[i],
            alBorrar: () => _borrar(estado.items[i]),
            alDesligar: estado.items[i].traspasoId == null
                ? null
                : () async {
                    try {
                      await ref.read(repositorioProvider).desligarTraspaso(estado.items[i].id);
                      await ref.read(movimientosProvider.notifier).refrescar();
                    } catch (e) {
                      if (context.mounted) avisar(context, ApiError.desde(e).causa);
                    }
                  },
          );
        },
      ),
    );
  }
}

class _FilaMovimiento extends StatelessWidget {
  const _FilaMovimiento({required this.m, required this.alBorrar, this.alDesligar});

  final Movimiento m;
  final VoidCallback alBorrar;
  final VoidCallback? alDesligar;

  @override
  Widget build(BuildContext context) {
    final color = m.esCargo ? colorGasto(context) : colorIngreso(context);
    final detalle = [fechaCL(m.fecha), m.categoria?.nombre, m.cuenta?.etiqueta, if (m.traspasoId != null) 'Traspaso'].whereType<String>().join(' · ');
    final icono = m.ahorroTipo != null
        ? FontAwesomeIcons.piggyBank
        : m.traspasoId != null
            ? FontAwesomeIcons.rightLeft
            : (m.esCargo ? FontAwesomeIcons.arrowUp : FontAwesomeIcons.arrowDown);
    return ListTile(
      leading: CircleAvatar(
        backgroundColor: color.withValues(alpha: 0.12),
        child: FaIcon(icono, size: 14, color: color),
      ),
      title: Text(m.descripcion, maxLines: 2, overflow: TextOverflow.ellipsis),
      subtitle: Text(detalle),
      trailing: Row(mainAxisSize: MainAxisSize.min, children: [
        Text('${m.esCargo ? '-' : '+'}${clp(m.monto)}', style: TextStyle(color: color, fontWeight: FontWeight.w700)),
        if (alDesligar != null) IconButton(tooltip: 'Desligar traspaso', onPressed: alDesligar, icon: const FaIcon(FontAwesomeIcons.rightLeft, size: 16)),
        IconButton(tooltip: 'Eliminar', onPressed: alBorrar, icon: const FaIcon(FontAwesomeIcons.trashCan, size: 16)),
      ]),
    );
  }
}
