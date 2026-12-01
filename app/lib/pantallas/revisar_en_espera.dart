import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../api/modelos.dart';
import '../estado/proveedores.dart';
import '../formato.dart';
import '../tema.dart';
import '../ui/widgets.dart';

/// «Revisar en espera»: lo que dejaron las cargas, en una tabla. Una fila por grupo (la misma glosa y cuenta) o por movimiento, en el mismo orden de /pendientes
/// en Telegram: primero los grupos más grandes, después las dudas y al final los sueltos. Las acciones masivas valen para los marcados. Lo que se resuelve aquí no se
/// vuelve a preguntar en Telegram, y al revés (los dos leen el mismo estado).
class PantallaRevisarEnEspera extends ConsumerStatefulWidget {
  const PantallaRevisarEnEspera({super.key});

  @override
  ConsumerState<PantallaRevisarEnEspera> createState() => _EstadoRevisarEnEspera();
}

class _EstadoRevisarEnEspera extends ConsumerState<PantallaRevisarEnEspera> {
  final Set<String> _marcados = {};
  bool _recordar = false;
  bool _trabajando = false;

  void _refrescar() {
    ref.invalidate(enEsperaProvider);
    ref.invalidate(cargasProvider);
    ref.invalidate(resumenProvider);
  }

  List<int> _idsDe(List<ItemEnEspera> items, Set<String> claves) => [for (final i in items) if (claves.contains(i.clave)) ...i.ids];

  /// Aplica una acción a esos movimientos y avisa cuántos se procesaron y cuántos se omitieron (porque ya se habían resuelto o tenían una duda)
  Future<void> _aplicar(String accion, List<int> ids, {int? categoriaId, int? cuentaId, bool recordar = false}) async {
    if (ids.isEmpty || _trabajando) return;
    setState(() => _trabajando = true);
    try {
      final r = await ref.read(repositorioProvider).accionEnEspera(accion, ids, categoriaId: categoriaId, cuentaId: cuentaId, recordar: recordar);
      _marcados.clear();
      _refrescar();
      if (mounted) {
        final verbo = switch (accion) {
          'aceptar' => 'Aceptados',
          'descartar' => 'Descartados',
          'categoria' => 'Con categoría nueva',
          _ => 'Con cuenta nueva',
        };
        avisar(context, '$verbo: ${r.procesados}${r.omitidos > 0 ? ' · omitidos: ${r.omitidos} (ya resueltos o con una duda por revisar)' : ''}');
      }
    } catch (e) {
      if (mounted) avisar(context, ApiError.desde(e).causa);
    } finally {
      if (mounted) setState(() => _trabajando = false);
    }
  }

  Future<void> _cambiarCategoria(List<int> ids) async {
    final categorias = ref.read(categoriasProvider).value ?? const <Categoria>[];
    int? elegida;
    var recordar = _recordar;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setD) => AlertDialog(
          title: const Text('Cambiar categoría'),
          content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            DropdownButtonFormField<int>(
              initialValue: elegida,
              decoration: const InputDecoration(labelText: 'Categoría'),
              items: [for (final c in categorias) DropdownMenuItem(value: c.id, child: Text(c.nombre))],
              onChanged: (v) => setD(() => elegida = v),
            ),
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              value: recordar,
              onChanged: (v) => setD(() => recordar = v ?? false),
              title: const Text('Recordar para esta glosa'),
              subtitle: const Text('Crea una regla: las próximas cargas la aplican solas.'),
            ),
          ]),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancelar')),
            FilledButton(onPressed: elegida == null ? null : () => Navigator.pop(ctx, true), child: const Text('Aplicar')),
          ],
        ),
      ),
    );
    if (ok == true && elegida != null) {
      _recordar = recordar;
      await _aplicar('categoria', ids, categoriaId: elegida, recordar: recordar);
    }
  }

  Future<void> _cambiarCuenta(List<int> ids) async {
    final cuentas = ref.read(cuentasProvider).value ?? const <Cuenta>[];
    int? elegida;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setD) => AlertDialog(
          title: const Text('Cambiar cuenta'),
          content: DropdownButtonFormField<int>(
            initialValue: elegida,
            decoration: const InputDecoration(labelText: 'Cuenta'),
            items: [for (final c in cuentas) DropdownMenuItem(value: c.id, child: Text(c.etiqueta))],
            onChanged: (v) => setD(() => elegida = v),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancelar')),
            FilledButton(onPressed: elegida == null ? null : () => Navigator.pop(ctx, true), child: const Text('Aplicar')),
          ],
        ),
      ),
    );
    if (ok == true && elegida != null) await _aplicar('cuenta', ids, cuentaId: elegida);
  }

  Future<void> _descartar(List<int> ids) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Descartar'),
        content: Text('Se descartan ${ids.length} movimiento(s): no se guardan. ¿Seguimos?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancelar')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Descartar')),
        ],
      ),
    );
    if (ok == true) await _aplicar('descartar', ids);
  }

  @override
  Widget build(BuildContext context) {
    final items = ref.watch(enEsperaProvider);
    final categorias = ref.watch(categoriasProvider).value ?? const <Categoria>[];
    final tema = Theme.of(context);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Revisar en espera'),
        actions: [IconButton(tooltip: 'Actualizar', onPressed: _refrescar, icon: const FaIcon(FontAwesomeIcons.rotateRight, size: 16))],
      ),
      body: items.when(
        loading: () => const CargandoVista(),
        error: (e, _) => ErrorVista(error: e, onReintentar: _refrescar),
        data: (lista) {
          if (lista.isEmpty) {
            return const VacioVista(icono: FontAwesomeIcons.circleCheck, texto: 'No hay nada en espera. Lo que subas en Carga aparece aquí cuando termine de analizarse.');
          }
          final marcadosIds = _idsDe(lista, _marcados);
          final todos = _marcados.length == lista.length;
          return Column(children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
              child: Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                Text(
                  _marcados.isEmpty ? '${lista.length} filas' : '${_marcados.length} marcadas (${marcadosIds.length} movimientos)',
                  style: tema.textTheme.titleSmall,
                ),
                FilledButton.icon(
                  onPressed: marcadosIds.isEmpty || _trabajando ? null : () => _aplicar('aceptar', marcadosIds),
                  icon: const FaIcon(FontAwesomeIcons.check, size: 14),
                  label: const Text('Aceptar'),
                ),
                OutlinedButton.icon(
                  onPressed: marcadosIds.isEmpty || _trabajando ? null : () => _cambiarCategoria(marcadosIds),
                  icon: const FaIcon(FontAwesomeIcons.tag, size: 14),
                  label: const Text('Cambiar categoría'),
                ),
                OutlinedButton.icon(
                  onPressed: marcadosIds.isEmpty || _trabajando ? null : () => _cambiarCuenta(marcadosIds),
                  icon: const FaIcon(FontAwesomeIcons.buildingColumns, size: 14),
                  label: const Text('Cambiar cuenta'),
                ),
                OutlinedButton.icon(
                  onPressed: marcadosIds.isEmpty || _trabajando ? null : () => _descartar(marcadosIds),
                  icon: const FaIcon(FontAwesomeIcons.trashCan, size: 14),
                  label: const Text('Descartar'),
                ),
                if (_trabajando) const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
              ]),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
              child: CheckboxListTile(
                contentPadding: EdgeInsets.zero,
                dense: true,
                controlAffinity: ListTileControlAffinity.leading,
                value: _recordar,
                onChanged: (v) => setState(() => _recordar = v ?? false),
                title: const Text('Recordar la categoría para esa glosa al cambiarla en una fila (crea una regla para las próximas cargas)'),
              ),
            ),
            Expanded(
              child: SingleChildScrollView(
                child: SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: DataTable(
                    showCheckboxColumn: true,
                    onSelectAll: (v) => setState(() {
                      _marcados.clear();
                      if (v == true && !todos) _marcados.addAll(lista.map((i) => i.clave));
                    }),
                    columns: const [
                      DataColumn(label: Text('Fecha')),
                      DataColumn(label: Text('Glosa')),
                      DataColumn(label: Text('Monto'), numeric: true),
                      DataColumn(label: Text('Cuenta')),
                      DataColumn(label: Text('Categoría')),
                    ],
                    rows: [
                      for (final i in lista)
                        DataRow(
                          selected: _marcados.contains(i.clave),
                          onSelectChanged: (v) => setState(() => v == true ? _marcados.add(i.clave) : _marcados.remove(i.clave)),
                          cells: [
                            DataCell(Text(i.esGrupo && i.fechaHasta != i.fecha ? '${fechaCL(i.fecha)} a ${fechaCL(i.fechaHasta ?? i.fecha)}' : fechaCL(i.fecha))),
                            DataCell(ConstrainedBox(
                              constraints: const BoxConstraints(maxWidth: 320),
                              child: Row(mainAxisSize: MainAxisSize.min, children: [
                                if (i.duda)
                                  Padding(
                                    padding: const EdgeInsets.only(right: 6),
                                    child: Tooltip(message: i.motivo ?? 'Duda', child: FaIcon(FontAwesomeIcons.triangleExclamation, size: 13, color: tema.colorScheme.error)),
                                  ),
                                Flexible(child: Text(i.descripcion, overflow: TextOverflow.ellipsis)),
                                if (i.esGrupo)
                                  Padding(padding: const EdgeInsets.only(left: 6), child: Chip(label: Text('${i.n}'), visualDensity: VisualDensity.compact, padding: EdgeInsets.zero)),
                              ]),
                            )),
                            DataCell(Text('${i.tipo == 'abono' ? '+' : '-'}${clp(i.total)}', style: TextStyle(color: i.tipo == 'abono' ? colorIngreso(context) : colorGasto(context)))),
                            DataCell(Text(i.cuenta ?? 'Sin cuenta', style: i.cuenta == null ? TextStyle(color: tema.colorScheme.error) : null)),
                            DataCell(DropdownButton<int>(
                              value: categorias.any((c) => c.id == i.categoriaId) ? i.categoriaId : null,
                              hint: const Text('Sin categoría'),
                              underline: const SizedBox.shrink(),
                              items: [for (final c in categorias) DropdownMenuItem(value: c.id, child: Text(c.nombre))],
                              onChanged: _trabajando ? null : (v) => v == null ? null : _aplicar('categoria', i.ids, categoriaId: v, recordar: _recordar),
                            )),
                          ],
                        ),
                    ],
                  ),
                ),
              ),
            ),
          ]);
        },
      ),
    );
  }
}
