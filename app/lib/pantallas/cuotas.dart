import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/modelos.dart';
import '../estado/proveedores.dart';
import '../formato.dart';
import '../ui/shell.dart';
import '../ui/widgets.dart';

/// Compras en cuotas: con el nombre mostrado, agrupadas por grupo y por titular, con progreso N/total y totales.
class PantallaCuotas extends ConsumerWidget {
  const PantallaCuotas({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cuotas = ref.watch(cuotasProvider);
    return Scaffold(
      appBar: appBarSeccion(context, 'Cuotas'),
      body: ContenidoCentrado(
        child: cuotas.when(
          loading: () => const CargandoVista(),
          error: (e, _) => ErrorVista(error: e, onReintentar: () => ref.invalidate(cuotasProvider)),
          data: (c) => RefreshIndicator(
            onRefresh: () async => ref.refresh(cuotasProvider.future),
            child: c.compras.isEmpty
                ? ListView(children: const [SizedBox(height: 80), VacioVista(icono: FontAwesomeIcons.creditCard, texto: 'No tienes compras en cuotas.')])
                : _Lista(cuotas: c),
          ),
        ),
      ),
    );
  }
}

class _Lista extends StatelessWidget {
  const _Lista({required this.cuotas});

  final Cuotas cuotas;

  @override
  Widget build(BuildContext context) {
    final porId = {for (final c in cuotas.compras) c.id: c};
    final titulares = <String>[...cuotas.titulares.map((t) => t.titular)];
    for (final c in cuotas.compras) {
      if (!titulares.contains(c.acreedor)) titulares.add(c.acreedor);
    }
    return ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 24), physics: const AlwaysScrollableScrollPhysics(), children: [
      LayoutBuilder(builder: (context, c) {
        final ancho = c.maxWidth >= 520 ? (c.maxWidth - 12) / 2 : c.maxWidth;
        return Wrap(spacing: 12, runSpacing: 12, children: [
          SizedBox(width: ancho, child: DatoGrande(etiqueta: 'Total pagado', valor: clp(cuotas.totalPagado), icono: FontAwesomeIcons.circleCheck)),
          SizedBox(width: ancho, child: DatoGrande(etiqueta: 'Se debe', valor: clp(cuotas.totalSeDebe), icono: FontAwesomeIcons.hourglassHalf)),
        ]);
      }),
      for (final titular in titulares) ..._seccionTitular(context, titular, porId),
    ]);
  }

  List<Widget> _seccionTitular(BuildContext context, String titular, Map<int, Compra> porId) {
    final suyas = cuotas.compras.where((c) => c.acreedor == titular).toList();
    if (suyas.isEmpty) return const [];
    final tot = cuotas.titulares.where((t) => t.titular == titular).firstOrNull;
    final grupos = cuotas.grupos.where((g) => g.acreedor == titular).toList();
    final enGrupo = {for (final g in grupos) for (final id in g.compras) id};
    final sueltas = suyas.where((c) => !enGrupo.contains(c.id)).toList()..sort((a, b) => (a.terminada ? 1 : 0).compareTo(b.terminada ? 1 : 0));
    final tema = Theme.of(context);
    return [
      TituloSeccion(
        titular,
        extra: tot == null ? null : Text('pagado ${clp(tot.pagado)} · se debe ${clp(tot.seDebe)}', style: tema.textTheme.bodySmall),
      ),
      for (final g in grupos)
        Card(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                const FaIcon(FontAwesomeIcons.layerGroup, size: 16),
                const SizedBox(width: 8),
                Expanded(child: Text(g.nombre, style: tema.textTheme.titleMedium)),
              ]),
              const SizedBox(height: 4),
              Text('Cuota mensual ${clp(g.cuotaMensual)} · pagado ${clp(g.pagado)} · se debe ${clp(g.seDebe)}', style: tema.textTheme.bodySmall),
              const Divider(),
              for (final id in g.compras) if (porId[id] != null) _FilaCompra(compra: porId[id]!, dentroDeGrupo: true),
            ]),
          ),
        ),
      if (sueltas.isNotEmpty)
        Card(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
            child: Column(children: [for (final c in sueltas) _FilaCompra(compra: c)]),
          ),
        ),
    ];
  }
}

class _FilaCompra extends StatelessWidget {
  const _FilaCompra({required this.compra, this.dentroDeGrupo = false});

  final Compra compra;
  final bool dentroDeGrupo;

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(
            child: Text.rich(TextSpan(children: [
              TextSpan(text: compra.nombre, style: tema.textTheme.titleSmall),
              // Si le pusiste otro nombre, el real (el que empareja con las cartolas) va entre paréntesis
              if (compra.tieneOtroNombre) TextSpan(text: '  (${compra.nombreReal})', style: tema.textTheme.bodySmall),
            ])),
          ),
          Text(compra.terminada ? 'Terminada' : '${compra.cuotasPagadas}/${compra.totalCuotas}', style: const TextStyle(fontWeight: FontWeight.w700)),
        ]),
        const SizedBox(height: 6),
        LinearProgressIndicator(value: compra.terminada ? 1 : compra.progreso, minHeight: 6, borderRadius: BorderRadius.circular(3)),
        const SizedBox(height: 6),
        Text(
          'Cuota ${clp(compra.montoCuota)} · pagado ${clp(compra.pagado)}${compra.terminada ? '' : ' · se debe ${clp(compra.seDebe)}'}',
          style: tema.textTheme.bodySmall,
        ),
      ]),
    );
  }
}
