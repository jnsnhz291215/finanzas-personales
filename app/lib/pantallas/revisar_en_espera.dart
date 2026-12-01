import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../api/modelos.dart';
import '../estado/proveedores.dart';
import '../formato.dart';
import '../tema.dart';
import '../ui/widgets.dart';

/// «Revisar en espera»: lo que dejaron las cargas, en dos secciones como en Telegram.
///  - Compras en cuotas: una línea por compra (comercio + valor de la cuota + total de cuotas) con «Confirmar todas», «Revisar una por una» y «Ninguna es mía».
///  - Otros cobros: lo que no es cuota, agrupado por glosa (cantidad y total), con «Sí, todos», «Revisar uno por uno» y «Marcar cuáles no». Es una tabla: una fila por
///    grupo (la misma glosa y cuenta) o por movimiento; las acciones masivas valen para los marcados.
/// Lo que se resuelve aquí no se vuelve a preguntar en Telegram, y al revés (los dos leen el mismo estado).
class PantallaRevisarEnEspera extends ConsumerStatefulWidget {
  const PantallaRevisarEnEspera({super.key});

  @override
  ConsumerState<PantallaRevisarEnEspera> createState() => _EstadoRevisarEnEspera();
}

class _EstadoRevisarEnEspera extends ConsumerState<PantallaRevisarEnEspera> {
  final Set<String> _marcados = {};
  bool _recordar = false;
  bool _trabajando = false;

  // «Marcar cuáles no»: las filas marcadas NO son tuyas (se descartan y el resto se acepta)
  bool _marcarCuales = false;
  // «Revisar uno por uno»: aparece, en cada fila, aceptar o descartar
  bool _unoPorUno = false;

  void _refrescar() {
    ref.invalidate(enEsperaProvider);
    ref.invalidate(cargasProvider);
    ref.invalidate(resumenProvider);
  }

  List<int> _idsDe(List<ItemEnEspera> items, Set<String> claves) => [for (final i in items) if (claves.contains(i.clave)) ...i.ids];

  /// Aplica una acción a esos movimientos y avisa cuántos se procesaron y cuántos se omitieron (porque ya se habían resuelto o tenían una duda)
  Future<void> _aplicar(String accion, List<int> ids, {int? categoriaId, int? cuentaId, bool recordar = false, bool buscarPagos = false}) async {
    if (ids.isEmpty || _trabajando) return;
    setState(() => _trabajando = true);
    try {
      final r = await ref.read(repositorioProvider).accionEnEspera(accion, ids, categoriaId: categoriaId, cuentaId: cuentaId, recordar: recordar, buscarPagos: buscarPagos);
      _marcados.clear();
      _marcarCuales = false;
      _refrescar();
      if (buscarPagos) ref.invalidate(cuotasProvider);
      if (mounted) {
        final verbo = switch (accion) {
          'aceptar' || 'aceptar_junto' => 'Aceptados',
          'descartar' => 'Descartados',
          'categoria' => 'Con categoría nueva',
          _ => 'Con cuenta nueva',
        };
        avisar(context, '$verbo: ${r.procesados}${r.omitidos > 0 ? ' · omitidos: ${r.omitidos} (ya resueltos o con una duda por revisar)' : ''}${r.pagos == null ? '' : '. ${r.pagos}'}');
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

  /// «Ninguna es mía»: descarta todas las cuotas detectadas (antes pregunta)
  Future<void> _descartarCuotas(List<int> ids) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Ninguna es mía'),
        content: Text('Se descartan ${ids.length} cuota(s): no se guardan. ¿Seguimos?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancelar')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Descartar')),
        ],
      ),
    );
    if (ok == true) await _aplicar('descartar', ids);
  }

  /// «Listo» de «Marcar cuáles no»: descarta las marcadas y acepta el resto (de las que no tienen dudas)
  Future<void> _resolverMarcando(List<ItemEnEspera> otros) async {
    final descartar = _idsDe(otros, _marcados);
    final aceptar = [for (final i in otros) if (!_marcados.contains(i.clave) && !i.duda) ...i.ids];
    if (descartar.isNotEmpty) await _aplicar('descartar', descartar);
    if (aceptar.isNotEmpty) await _aplicar('aceptar', aceptar);
  }

  /// Las preguntas de gasto fijo traen sus propios botones: Sí, No y, en una transferencia, «Sí, junto con otra cosa».
  bool _esPreguntaDeFijo(ItemEnEspera i) => i.motivoCodigo == 'pago_fijo_persona' || i.motivoCodigo == 'propuesta_fijo';

  Widget _seccionCuotas(BuildContext context, List<CompraEnEspera> cuotas) {
    final tema = Theme.of(context);
    final todas = [for (final c in cuotas) ...c.ids];
    return Card(
      margin: const EdgeInsets.fromLTRB(16, 8, 16, 8),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            const FaIcon(FontAwesomeIcons.layerGroup, size: 16),
            const SizedBox(width: 10),
            Expanded(child: Text('Compras en cuotas · ${cuotas.length} ${cuotas.length == 1 ? 'compra' : 'compras'}, ${todas.length} ${todas.length == 1 ? 'cuota' : 'cuotas'}', style: tema.textTheme.titleMedium)),
          ]),
          const SizedBox(height: 4),
          Text('¿Son tuyas? Al confirmar se crean o actualizan sus pagos por partes y se busca el pago de sus cartolas.', style: tema.textTheme.bodySmall),
          const SizedBox(height: 8),
          Wrap(spacing: 8, runSpacing: 8, children: [
            FilledButton.icon(
              onPressed: _trabajando ? null : () => _aplicar('aceptar', todas, buscarPagos: true),
              icon: const FaIcon(FontAwesomeIcons.check, size: 14),
              label: const Text('Confirmar todas'),
            ),
            OutlinedButton.icon(
              onPressed: _trabajando ? null : () => _descartarCuotas(todas),
              icon: const FaIcon(FontAwesomeIcons.ban, size: 14),
              label: const Text('Ninguna es mía'),
            ),
          ]),
          const SizedBox(height: 8),
          for (final c in cuotas)
            ExpansionTile(
              tilePadding: EdgeInsets.zero,
              childrenPadding: const EdgeInsets.only(left: 8, bottom: 8),
              title: Text('${c.linea}.', style: tema.textTheme.bodyMedium),
              subtitle: Text('${c.cuenta ?? 'Sin cuenta'} · revisar una por una', style: tema.textTheme.bodySmall),
              children: [
                for (final q in c.pendientes)
                  ListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    title: Text('Cuota ${q.numero}/${c.totalCuotas} · ${clp(q.monto)}'),
                    subtitle: Text(
                      'Cargada el ${fechaCL(q.fecha)}${q.vence == null ? '' : ' · su cartola vence el ${fechaCL(q.vence!)}'}'
                      '${q.estado == 'facturada_sin_vencer' ? ' · todavía no vence: no se da por pagada' : ''}',
                    ),
                    trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                      IconButton(tooltip: 'Confirmar', onPressed: _trabajando ? null : () => _aplicar('aceptar', [q.id], buscarPagos: true), icon: const FaIcon(FontAwesomeIcons.check, size: 15)),
                      IconButton(tooltip: 'No es mía', onPressed: _trabajando ? null : () => _aplicar('descartar', [q.id]), icon: const FaIcon(FontAwesomeIcons.trashCan, size: 15)),
                    ]),
                  ),
              ],
            ),
        ]),
      ),
    );
  }

  Widget _seccionOtros(BuildContext context, List<ItemEnEspera> lista, List<Categoria> categorias) {
    final tema = Theme.of(context);
    final marcadosIds = _idsDe(lista, _marcados);
    final todos = _marcados.length == lista.length;
    // Solo cargos: un abono no es un cobro
    final cargos = lista.where((i) => i.tipo != 'abono').toList();
    final cobros = cargos.fold<int>(0, (s, i) => s + i.n);
    final sinDudas = [for (final i in lista) if (!i.duda) ...i.ids];
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
        child: Row(children: [
          const FaIcon(FontAwesomeIcons.receipt, size: 16),
          const SizedBox(width: 10),
          Expanded(child: Text('Otros cobros · $cobros ${cobros == 1 ? 'cobro' : 'cobros'} en ${cargos.length} ${cargos.length == 1 ? 'glosa' : 'glosas'}', style: tema.textTheme.titleMedium)),
        ]),
      ),
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
        child: Text('¿Estos cobros son correctos? ¿Son tuyos?', style: tema.textTheme.bodySmall),
      ),
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
        child: Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          FilledButton.icon(
            onPressed: sinDudas.isEmpty || _trabajando ? null : () => _aplicar('aceptar', sinDudas),
            icon: const FaIcon(FontAwesomeIcons.check, size: 14),
            label: const Text('Sí, todos'),
          ),
          OutlinedButton.icon(
            onPressed: () => setState(() => _unoPorUno = !_unoPorUno),
            icon: FaIcon(FontAwesomeIcons.listCheck, size: 14, color: _unoPorUno ? tema.colorScheme.primary : null),
            label: Text(_unoPorUno ? 'Ocultar uno por uno' : 'Revisar uno por uno'),
          ),
          OutlinedButton.icon(
            onPressed: () => setState(() {
              _marcarCuales = !_marcarCuales;
              _marcados.clear();
            }),
            icon: FaIcon(FontAwesomeIcons.squareCheck, size: 14, color: _marcarCuales ? tema.colorScheme.primary : null),
            label: Text(_marcarCuales ? 'Cancelar marcado' : 'Marcar cuáles no'),
          ),
          if (_marcarCuales)
            FilledButton.icon(
              onPressed: _trabajando ? null : () => _resolverMarcando(lista),
              icon: const FaIcon(FontAwesomeIcons.circleCheck, size: 14),
              label: Text(_marcados.isEmpty ? 'Listo: aceptar todos' : 'Listo: descartar ${_marcados.length} y aceptar el resto'),
            ),
          if (_trabajando) const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
        ]),
      ),
      if (_marcarCuales)
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
          child: Text('Marca las filas que NO son tuyas.', style: tema.textTheme.bodySmall?.copyWith(color: tema.colorScheme.error)),
        ),
      if (!_marcarCuales)
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
          child: Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
            Text(_marcados.isEmpty ? 'Marca filas para actuar sobre varias' : '${_marcados.length} marcadas (${marcadosIds.length} movimientos)', style: tema.textTheme.titleSmall),
            OutlinedButton.icon(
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
      SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: DataTable(
          showCheckboxColumn: true,
          onSelectAll: (v) => setState(() {
            _marcados.clear();
            if (v == true && !todos) _marcados.addAll(lista.map((i) => i.clave));
          }),
          columns: [
            const DataColumn(label: Text('Fecha')),
            const DataColumn(label: Text('Glosa')),
            const DataColumn(label: Text('Monto'), numeric: true),
            const DataColumn(label: Text('Cuenta')),
            const DataColumn(label: Text('Categoría')),
            if (_unoPorUno || lista.any(_esPreguntaDeFijo)) const DataColumn(label: Text('Este')),
          ],
          rows: [
            for (final i in lista)
              DataRow(
                selected: _marcados.contains(i.clave),
                color: _marcados.contains(i.clave) && _marcarCuales ? WidgetStatePropertyAll(tema.colorScheme.errorContainer) : null,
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
                      Flexible(child: Text(i.pregunta ?? i.descripcion, overflow: TextOverflow.ellipsis, maxLines: i.pregunta == null ? 1 : 3)),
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
                  if (_unoPorUno || lista.any(_esPreguntaDeFijo))
                    DataCell(
                      i.motivoCodigo == 'pago_fijo_persona'
                          // «Transferencia a <persona> por $X en <mes>. ¿Incluye <gasto fijo> ($Y)?»: Sí, No o Sí, junto con otra cosa
                          ? Row(mainAxisSize: MainAxisSize.min, children: [
                              TextButton(onPressed: _trabajando ? null : () => _aplicar('aceptar', i.ids), child: const Text('Sí')),
                              TextButton(onPressed: _trabajando ? null : () => _aplicar('descartar', i.ids), child: const Text('No')),
                              TextButton(onPressed: _trabajando ? null : () => _aplicar('aceptar_junto', i.ids), child: const Text('Sí, junto con otra cosa')),
                            ])
                          : (_unoPorUno || i.motivoCodigo == 'propuesta_fijo')
                              ? Row(mainAxisSize: MainAxisSize.min, children: [
                                  IconButton(tooltip: i.motivoCodigo == 'propuesta_fijo' ? 'Sí, es un gasto fijo' : 'Aceptar', onPressed: _trabajando ? null : () => _aplicar('aceptar', i.ids), icon: const FaIcon(FontAwesomeIcons.check, size: 15)),
                                  IconButton(tooltip: i.motivoCodigo == 'propuesta_fijo' ? 'No' : 'Descartar', onPressed: _trabajando ? null : () => _aplicar('descartar', i.ids), icon: const FaIcon(FontAwesomeIcons.trashCan, size: 15)),
                                ])
                              : const SizedBox.shrink(),
                    ),
                ],
              ),
          ],
        ),
      ),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final datos = ref.watch(enEsperaProvider);
    final categorias = ref.watch(categoriasProvider).value ?? const <Categoria>[];

    return Scaffold(
      appBar: AppBar(
        title: const Text('Revisar en espera'),
        actions: [IconButton(tooltip: 'Actualizar', onPressed: _refrescar, icon: const FaIcon(FontAwesomeIcons.rotateRight, size: 16))],
      ),
      body: datos.when(
        loading: () => const CargandoVista(),
        error: (e, _) => ErrorVista(error: e, onReintentar: _refrescar),
        data: (d) {
          if (d.vacio) {
            return const VacioVista(icono: FontAwesomeIcons.circleCheck, texto: 'No hay nada en espera. Lo que subas en Carga aparece aquí cuando termine de analizarse.');
          }
          return ListView(children: [
            if (d.cuotas.isNotEmpty) _seccionCuotas(context, d.cuotas),
            if (d.otros.isNotEmpty) _seccionOtros(context, d.otros, categorias),
            const SizedBox(height: 24),
          ]);
        },
      ),
    );
  }
}
