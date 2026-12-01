import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../api/modelos.dart';
import '../estado/proveedores.dart';
import '../formato.dart';
import '../tema.dart';
import '../ui/shell.dart';
import '../ui/widgets.dart';

class PantallaResumen extends ConsumerWidget {
  const PantallaResumen({super.key});

  Future<void> _elegirMes(BuildContext context, WidgetRef ref) async {
    final hoy = DateTime.now();
    final meses = [for (var i = 0; i < 36; i++) DateTime(hoy.year, hoy.month - i)];
    final elegido = await showDialog<DateTime>(
      context: context,
      builder: (ctx) => SimpleDialog(
        title: const Text('Elegir mes'),
        children: [
          SizedBox(
            width: 320,
            height: 360,
            child: ListView(children: [for (final m in meses) ListTile(title: Text(nombreMes(m)), onTap: () => Navigator.pop(ctx, m))]),
          ),
        ],
      ),
    );
    if (elegido != null) ref.read(mesProvider.notifier).elegir(elegido);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final mes = ref.watch(mesProvider);
    final hoy = DateTime.now();
    final esActual = mes.year == hoy.year && mes.month == hoy.month;
    final resumen = ref.watch(resumenProvider);

    return Scaffold(
      appBar: appBarSeccion(context, 'Resumen'),
      body: ContenidoCentrado(
        child: Column(children: [
          // Selector de mes
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              IconButton(tooltip: 'Mes anterior', onPressed: ref.read(mesProvider.notifier).anterior, icon: const FaIcon(FontAwesomeIcons.chevronLeft, size: 16)),
              TextButton.icon(
                onPressed: () => _elegirMes(context, ref),
                icon: const FaIcon(FontAwesomeIcons.calendarDays, size: 16),
                label: Text(nombreMes(mes), style: Theme.of(context).textTheme.titleMedium),
              ),
              IconButton(
                tooltip: 'Mes siguiente',
                onPressed: esActual ? null : ref.read(mesProvider.notifier).siguiente,
                icon: const FaIcon(FontAwesomeIcons.chevronRight, size: 16),
              ),
            ]),
          ),
          Expanded(
            child: resumen.when(
              loading: () => const CargandoVista(),
              error: (e, _) => ErrorVista(error: e, onReintentar: () => ref.invalidate(resumenProvider)),
              data: (r) => RefreshIndicator(
                onRefresh: () async => ref.refresh(resumenProvider.future),
                child: _ContenidoResumen(resumen: r),
              ),
            ),
          ),
        ]),
      ),
    );
  }
}

class _ContenidoResumen extends StatelessWidget {
  const _ContenidoResumen({required this.resumen});

  final Resumen resumen;

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    final totalGastos = resumen.gastosPorCategoria.fold<num>(0, (s, c) => s + c.total);
    final plan = resumen.plan;
    final sueldo = resumen.ultimoSueldo;
    return ListView(padding: const EdgeInsets.fromLTRB(16, 0, 16, 24), children: [
      if (resumen.avisoPrincipal != null)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Text(resumen.avisoPrincipal!, style: tema.textTheme.bodyMedium),
        ),
      if (resumen.cuentaPrincipal != null)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Row(children: [
            FaIcon(FontAwesomeIcons.star, size: 13, color: tema.colorScheme.outline),
            const SizedBox(width: 8),
            Text('Cuenta principal: ${resumen.cuentaPrincipal}', style: tema.textTheme.bodySmall),
          ]),
        ),
      if (sueldo != null)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Row(children: [
            FaIcon(FontAwesomeIcons.moneyCheckDollar, size: 13, color: tema.colorScheme.outline),
            const SizedBox(width: 8),
            Text('Último sueldo: ${clp(sueldo.monto)} · ${fechaCL(sueldo.fecha)} (${sueldo.haceTexto})', style: tema.textTheme.bodySmall),
          ]),
        ),
      LayoutBuilder(builder: (context, c) {
        final ancho = c.maxWidth >= 640 ? (c.maxWidth - 24) / 3 : c.maxWidth;
        Widget caja(Widget w) => SizedBox(width: ancho, child: w);
        return Wrap(spacing: 12, runSpacing: 12, children: [
          caja(DatoGrande(etiqueta: 'Ingresos', valor: clp(resumen.ingresos), color: colorIngreso(context), icono: FontAwesomeIcons.arrowDown)),
          caja(DatoGrande(etiqueta: 'Gastos', valor: clp(resumen.gastos), color: colorGasto(context), icono: FontAwesomeIcons.arrowUp)),
          caja(DatoGrande(
            etiqueta: 'Saldo',
            valor: clp(resumen.saldo),
            color: resumen.saldo >= 0 ? colorIngreso(context) : colorGasto(context),
            icono: FontAwesomeIcons.scaleBalanced,
          )),
          if (resumen.muestraAhorro)
            caja(DatoGrande(
              etiqueta: 'Ahorro',
              valor: resumen.ahorroSinDatos || resumen.ahorroTotal == null ? 'Sin datos' : clp(resumen.ahorroTotal!),
              icono: FontAwesomeIcons.piggyBank,
              color: colorIngreso(context),
            )),
          if (resumen.otrosAbonos != null)
            caja(DatoGrande(etiqueta: 'Otros abonos', valor: clp(resumen.otrosAbonos!), icono: FontAwesomeIcons.arrowRight)),
        ]);
      }),
      // Lo que debes (saldos de los pagos por partes) y lo que te deben: dos datos separados
      if (resumen.totalDebes != null && resumen.totalTeDeben != null)
        Padding(
          padding: const EdgeInsets.only(top: 12),
          child: LayoutBuilder(builder: (context, c) {
            final ancho = c.maxWidth >= 520 ? (c.maxWidth - 12) / 2 : c.maxWidth;
            return Wrap(spacing: 12, runSpacing: 12, children: [
              SizedBox(width: ancho, child: DatoGrande(etiqueta: 'Debes', valor: clp(resumen.totalDebes!), color: colorGasto(context), icono: FontAwesomeIcons.coins)),
              SizedBox(width: ancho, child: DatoGrande(etiqueta: 'Te deben', valor: clp(resumen.totalTeDeben!), color: colorIngreso(context), icono: FontAwesomeIcons.handHoldingDollar)),
            ]);
          }),
        ),
      if (resumen.gastosFijos != null && (resumen.gastosFijos!['cantidad'] as num? ?? 0) > 0) ...[
        const TituloSeccion('Gastos fijos'),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                const FaIcon(FontAwesomeIcons.calendarCheck, size: 16),
                const SizedBox(width: 10),
                Expanded(child: Text('Total del mes: ${clp(resumen.gastosFijos!['total'] as num)}', style: tema.textTheme.titleMedium)),
              ]),
              const SizedBox(height: 6),
              Text('Ya cobrado: ${clp(resumen.gastosFijos!['cobrado'] as num)} (${resumen.gastosFijos!['cobrados']})'),
              Text('Pendiente: ${clp(resumen.gastosFijos!['pendiente'] as num)} (${resumen.gastosFijos!['pendientes']})'
                  '${(resumen.gastosFijos!['atrasados'] as num? ?? 0) > 0 ? ' · ${resumen.gastosFijos!['atrasados']} atrasado(s)' : ''}'),
              Align(alignment: Alignment.centerRight, child: TextButton(onPressed: () => context.go('/gastos-fijos'), child: const Text('Ver gastos fijos'))),
            ]),
          ),
        ),
      ],
      if (plan != null && plan['disponible'] != null) ...[
        const TituloSeccion('Plan de ahorro'),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Disponible para gastar: ${clp(plan['disponible'] as num)}', style: tema.textTheme.titleMedium),
              if (plan['disponiblePorDia'] != null) Text('Por día: ${clp(plan['disponiblePorDia'] as num)}'),
              if (plan['alertas'] is List)
                for (final a in (plan['alertas'] as List)) _AlertaPlan(alerta: a),
            ]),
          ),
        ),
      ],
      const TituloSeccion('Gastos por categoría'),
      if (resumen.gastosPorCategoria.isEmpty)
        const VacioVista(icono: FontAwesomeIcons.chartPie, texto: 'Sin gastos en este mes.')
      else
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(children: [
              for (final c in resumen.gastosPorCategoria)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Row(children: [Expanded(child: Text(c.categoria)), Text(clp(c.total), style: const TextStyle(fontWeight: FontWeight.w600))]),
                    const SizedBox(height: 4),
                    LinearProgressIndicator(value: totalGastos <= 0 ? 0 : (c.total / totalGastos).clamp(0, 1).toDouble(), minHeight: 6, borderRadius: BorderRadius.circular(3)),
                  ]),
                ),
            ]),
          ),
        ),
      if (resumen.tarjetas.isNotEmpty) ...[
        const TituloSeccion('Tarjetas de crédito'),
        for (final t in resumen.tarjetas)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  const FaIcon(FontAwesomeIcons.solidCreditCard, size: 16),
                  const SizedBox(width: 8),
                  Expanded(child: Text(t.ultimos4 == null ? t.nombre : '${t.nombre} ····${t.ultimos4}', style: tema.textTheme.titleSmall)),
                ]),
                const SizedBox(height: 8),
                Text('Usado este mes: ${clp(t.usado)}'),
                if (t.cupo != null) ...[
                  Text('Cupo: ${clp(t.cupo!)} · disponible ${clp(t.disponible ?? 0)}'),
                  const SizedBox(height: 6),
                  LinearProgressIndicator(value: ((t.porcentaje ?? 0) / 100).clamp(0, 1).toDouble(), minHeight: 6, borderRadius: BorderRadius.circular(3)),
                ],
              ]),
            ),
          ),
      ],
    ]);
  }
}

/// Una alerta del plan de ahorro: icono y color según el nivel (info, aviso, crítica) y solo el mensaje, nunca el objeto crudo.
class _AlertaPlan extends ConsumerWidget {
  const _AlertaPlan({required this.alerta});

  final Object? alerta;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tema = Theme.of(context);
    final String nivel;
    final String mensaje;
    if (alerta is Map) {
      final m = alerta as Map;
      nivel = '${m['nivel'] ?? 'info'}';
      mensaje = '${m['mensaje'] ?? ''}';
    } else {
      nivel = 'info';
      mensaje = '${alerta ?? ''}';
    }
    if (mensaje.trim().isEmpty) return const SizedBox.shrink();
    final (icono, color) = switch (nivel) {
      'critica' => (FontAwesomeIcons.circleExclamation, tema.colorScheme.error),
      'aviso' || 'advertencia' => (FontAwesomeIcons.triangleExclamation, const Color(0xFFB7791F)),
      _ => (FontAwesomeIcons.circleInfo, tema.colorScheme.primary),
    };
    // «¿Usar tu último sueldo como ingreso base?»: la alerta trae una acción que se puede hacer con un botón
    final accion = alerta is Map && (alerta as Map)['accion'] is Map ? Map<String, dynamic>.from((alerta as Map)['accion'] as Map) : null;
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Padding(padding: const EdgeInsets.only(top: 3, right: 8), child: FaIcon(icono, size: 14, color: color)),
          Expanded(child: Text(mensaje, style: TextStyle(color: color))),
        ]),
        if (accion != null && accion['tipo'] == 'usar_ultimo_sueldo')
          Padding(
            padding: const EdgeInsets.only(left: 22, top: 4),
            child: OutlinedButton.icon(
              onPressed: () async {
                try {
                  await ref.read(repositorioProvider).usarUltimoSueldo();
                  ref.invalidate(resumenProvider);
                  if (context.mounted) avisar(context, 'Listo: el ingreso base del plan es tu último sueldo.');
                } catch (e) {
                  if (context.mounted) avisar(context, ApiError.desde(e).causa);
                }
              },
              icon: const FaIcon(FontAwesomeIcons.moneyCheckDollar, size: 14),
              label: const Text('Usar como ingreso base'),
            ),
          ),
      ]),
    );
  }
}
