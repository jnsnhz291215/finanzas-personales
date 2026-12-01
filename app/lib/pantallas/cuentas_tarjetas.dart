import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../api/modelos.dart';
import '../estado/proveedores.dart';
import '../formato.dart';
import '../ui/shell.dart';
import '../ui/widgets.dart';

/// Cuentas y tarjetas, en dos pestañas: Manual (las creaste tú) y Automático (las creó una cartola). Cada tarjeta va bajo su cuenta y las que no tienen
/// cuenta, en «Sin cuenta». Una automática se puede renombrar, vincular y desactivar, pero no cambiar de banco, tipo ni últimos 4.
class PantallaCuentasTarjetas extends ConsumerWidget {
  const PantallaCuentasTarjetas({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final datos = ref.watch(cuentasAgrupadasProvider);
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: appBarSeccion(
          context,
          'Cuentas y tarjetas',
          bottom: const TabBar(tabs: [Tab(text: 'Manual'), Tab(text: 'Automático')]),
        ),
        floatingActionButton: FloatingActionButton.extended(
          onPressed: datos.hasValue ? () => _abrirFormulario(context, ref, datos.requireValue) : null,
          icon: const FaIcon(FontAwesomeIcons.plus, size: 16),
          label: const Text('Agregar'),
        ),
        body: ContenidoCentrado(
          child: datos.when(
            loading: () => const CargandoVista(),
            error: (e, _) => ErrorVista(error: e, onReintentar: () => ref.invalidate(cuentasAgrupadasProvider)),
            data: (d) => TabBarView(children: [
              _Origen(grupo: d.manual, datos: d, vacio: 'No tienes cuentas ni tarjetas manuales. Agrega una con el botón.'),
              _Origen(grupo: d.automatico, datos: d, vacio: 'Todavía no hay cuentas ni tarjetas automáticas: aparecen solas al procesar una cartola.'),
            ]),
          ),
        ),
      ),
    );
  }
}

Future<void> _abrirFormulario(BuildContext context, WidgetRef ref, CuentasAgrupadas datos, {CuentaItem? existente}) async {
  final guardado = await showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (_) => _Formulario(datos: datos, existente: existente),
  );
  if (guardado == true) _refrescar(ref);
}

void _refrescar(WidgetRef ref) {
  ref.invalidate(cuentasAgrupadasProvider);
  ref.invalidate(cuentasProvider);
  ref.invalidate(resumenProvider);
}

class _Origen extends ConsumerWidget {
  const _Origen({required this.grupo, required this.datos, required this.vacio});

  final GrupoOrigen grupo;
  final CuentasAgrupadas datos;
  final String vacio;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return RefreshIndicator(
      onRefresh: () async => ref.refresh(cuentasAgrupadasProvider.future),
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 96),
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          if (grupo.vacio)
            Padding(padding: const EdgeInsets.only(top: 48), child: VacioVista(icono: FontAwesomeIcons.wallet, texto: vacio))
          else ...[
            if (grupo.cuentas.isNotEmpty) const TituloSeccion('Cuentas'),
            for (final c in grupo.cuentas) _TarjetaCuenta(cuenta: c, datos: datos),
            if (grupo.sinCuenta.isNotEmpty) const TituloSeccion('Sin cuenta'),
            for (final t in grupo.sinCuenta) Card(child: _FilaItem(item: t, datos: datos)),
          ],
        ],
      ),
    );
  }
}

class _TarjetaCuenta extends StatelessWidget {
  const _TarjetaCuenta({required this.cuenta, required this.datos});

  final CuentaItem cuenta;
  final CuentasAgrupadas datos;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Column(children: [
        _FilaItem(item: cuenta, datos: datos),
        for (final t in cuenta.tarjetas)
          Padding(
            padding: const EdgeInsets.only(left: 28),
            child: Column(children: [const Divider(height: 1), _FilaItem(item: t, datos: datos, anidada: true)]),
          ),
      ]),
    );
  }
}

enum _Accion { editar, vincular, desvincular, borrar, principal }

bool _puedeSerPrincipal(CuentaItem item) =>
    !item.esTarjeta && item.tipo != 'ahorro' && item.tipo != 'cuenta_ahorro' && item.tipo != 'efectivo' && item.tipo != 'cuenta_credito';

/// El cupo, el saldo y las fechas de la cartola más reciente, en una o dos líneas (vacío si la cartola no los trajo).
List<String> _lineasDeCredito(CreditoInfo? c) {
  if (c == null || c.vacio) return const [];
  return [
    [
      if (c.cupoTotal != null) 'Cupo ${clp(c.cupoTotal!)}',
      if (c.cupoUtilizado != null) 'utilizado ${clp(c.cupoUtilizado!)}',
      if (c.cupoDisponible != null) 'disponible ${clp(c.cupoDisponible!)}',
    ].join(' · '),
    [
      if (c.montoFacturado != null) 'Facturado ${clp(c.montoFacturado!)}',
      if (c.montoMinimo != null) 'mínimo ${clp(c.montoMinimo!)}',
      if (c.fechaFacturacion != null) 'facturación ${fechaCL(c.fechaFacturacion!)}',
      if (c.fechaVencimiento != null) 'vence ${fechaCL(c.fechaVencimiento!)}',
    ].join(' · '),
  ].where((l) => l.isNotEmpty).toList();
}

class _FilaItem extends ConsumerWidget {
  const _FilaItem({required this.item, required this.datos, this.anidada = false});

  final CuentaItem item;
  final CuentasAgrupadas datos;

  /// La tarjeta va bajo su cuenta: el grupo ya dice de cuál es y el cupo y el facturado van en el encabezado de la cuenta.
  final bool anidada;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final detalle = [
      etiquetaDeTipo(item.tipo),
      if (item.banco != null) item.banco!,
      if (item.titular != null) 'titular ${item.titular}',
    ].join(' · ');
    final sugerida = item.esTarjeta && item.cuentaVinculadaId == null && item.sugeridaCuentaId != null;
    // Una cuenta de crédito (o la tarjeta vinculada a una) muestra su cupo y sus saldos
    final credito = anidada ? const <String>[] : _lineasDeCredito(item.credito);

    return Column(children: [
      ListTile(
        leading: FaIcon(
          item.tipo == 'ahorro' ? FontAwesomeIcons.piggyBank : (item.esTarjeta || item.tipo == 'cuenta_credito' ? FontAwesomeIcons.creditCard : FontAwesomeIcons.buildingColumns),
          size: 18,
        ),
        title: Row(children: [
          Flexible(child: Text(item.etiqueta, overflow: TextOverflow.ellipsis)),
          if (item.esPrincipal) ...[
            const SizedBox(width: 6),
            FaIcon(FontAwesomeIcons.solidStar, size: 12, color: Theme.of(context).colorScheme.primary),
          ],
        ]),
        subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(detalle),
          for (final l in credito) Text(l, style: Theme.of(context).textTheme.bodySmall),
          if (item.tarjetasDeOtroOrigen.isNotEmpty) Text('Tarjeta: ${item.tarjetasDeOtroOrigen.join(', ')}', style: Theme.of(context).textTheme.bodySmall),
        ]),
        trailing: PopupMenuButton<_Accion>(
          tooltip: 'Acciones',
          icon: const FaIcon(FontAwesomeIcons.ellipsisVertical, size: 16),
          onSelected: (a) => _alSeleccionar(context, ref, a),
          itemBuilder: (_) => [
            const PopupMenuItem(value: _Accion.editar, child: Text('Editar')),
            if (item.esTarjeta)
              PopupMenuItem(value: _Accion.vincular, child: Text(item.cuentaVinculadaId == null ? 'Vincular a cuenta' : 'Cambiar de cuenta')),
            if (item.esTarjeta && item.cuentaVinculadaId != null) const PopupMenuItem(value: _Accion.desvincular, child: Text('Desvincular')),
            if (_puedeSerPrincipal(item) && !item.esPrincipal) const PopupMenuItem(value: _Accion.principal, child: Text('Marcar como principal')),
            if (item.tipo != 'efectivo') PopupMenuItem(value: _Accion.borrar, child: Text(item.movimientos > 0 ? 'Desactivar' : 'Eliminar')),
          ],
        ),
      ),
      if (sugerida)
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 8, 8),
          child: Row(children: [
            Expanded(child: Text('Parece ser de ${item.sugeridaCuentaNombre}', style: Theme.of(context).textTheme.bodySmall)),
            TextButton(onPressed: () => _vincular(context, ref, item.sugeridaCuentaId!), child: const Text('Vincular')),
          ]),
        ),
    ]);
  }

  Future<void> _alSeleccionar(BuildContext context, WidgetRef ref, _Accion accion) async {
    switch (accion) {
      case _Accion.editar:
        await _abrirFormulario(context, ref, datos, existente: item);
      case _Accion.vincular:
        final cuentaId = await _elegirCuenta(context);
        if (cuentaId != null && context.mounted) await _vincular(context, ref, cuentaId);
      case _Accion.desvincular:
        await _ejecutar(context, ref, () => ref.read(repositorioProvider).desvincularTarjeta(item.id), '${item.nombre} quedó sin cuenta.');
      case _Accion.borrar:
        await _borrar(context, ref);
      case _Accion.principal:
        await _ejecutar(context, ref, () => ref.read(repositorioProvider).marcarPrincipal(item.id), '${item.nombre} es tu cuenta principal.');
    }
  }

  Future<void> _vincular(BuildContext context, WidgetRef ref, int cuentaId) =>
      _ejecutar(context, ref, () => ref.read(repositorioProvider).vincularTarjeta(item.id, cuentaId), '${item.nombre} quedó vinculada.');

  Future<int?> _elegirCuenta(BuildContext context) {
    return showDialog<int>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Vincular ${item.nombre}'),
        content: SizedBox(
          width: 420,
          child: datos.cuentasParaVincular.isEmpty
              ? const Text('No tienes cuentas a las que vincularla. Crea una con «Agregar».')
              : ListView(shrinkWrap: true, children: [
                  for (final c in datos.cuentasParaVincular)
                    ListTile(
                      leading: const FaIcon(FontAwesomeIcons.buildingColumns, size: 16),
                      title: Text(c.etiqueta),
                      subtitle: Text('${etiquetaDeTipo(c.tipo)} · ${c.esAutomatica ? 'automática' : 'manual'}'),
                      selected: c.id == item.cuentaVinculadaId,
                      onTap: () => Navigator.pop(ctx, c.id),
                    ),
                ]),
        ),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancelar'))],
      ),
    );
  }

  Future<void> _borrar(BuildContext context, WidgetRef ref) async {
    final conMovimientos = item.movimientos > 0;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(conMovimientos ? 'Desactivar ${item.nombre}' : 'Eliminar ${item.nombre}'),
        content: Text(conMovimientos
            ? 'Tiene ${item.movimientos} movimiento(s): se desactiva y se conservan. Deja de aparecer aquí y en las listas.'
            : 'No tiene movimientos: se elimina. Si tiene cartolas o gastos fijos que dependen de ella, solo se desactiva.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancelar')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(conMovimientos ? 'Desactivar' : 'Eliminar')),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    try {
      final accion = await ref.read(repositorioProvider).borrarCuentaOTarjeta(item);
      _refrescar(ref);
      if (context.mounted) avisar(context, accion == 'eliminada' ? '${item.nombre} eliminada.' : '${item.nombre} desactivada.');
    } catch (e) {
      if (context.mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  Future<void> _ejecutar(BuildContext context, WidgetRef ref, Future<void> Function() accion, String ok) async {
    try {
      await accion();
      _refrescar(ref);
      if (context.mounted) avisar(context, ok);
    } catch (e) {
      if (context.mounted) avisar(context, ApiError.desde(e).causa);
    }
  }
}

/// Alta y edición. En una automática el banco, el tipo y los últimos 4 no se editan (con eso las cartolas la reconocen).
class _Formulario extends ConsumerStatefulWidget {
  const _Formulario({required this.datos, this.existente});

  final CuentasAgrupadas datos;
  final CuentaItem? existente;

  @override
  ConsumerState<_Formulario> createState() => _FormularioState();
}

class _FormularioState extends ConsumerState<_Formulario> {
  final _clave = GlobalKey<FormState>();
  late bool _tarjeta;
  late String _tipo;
  late final TextEditingController _nombre;
  late final TextEditingController _nombreMostrar;
  late final TextEditingController _banco;
  late final TextEditingController _titular;
  late final TextEditingController _ultimos4;
  int? _cuentaId;
  bool _guardando = false;
  Object? _error;

  CuentaItem? get _e => widget.existente;
  bool get _editando => _e != null;
  bool get _bloqueada => _e?.esAutomatica ?? false;

  @override
  void initState() {
    super.initState();
    _tarjeta = _e?.esTarjeta ?? false;
    _tipo = _e?.tipo ?? 'cuenta_corriente';
    // En una automática el nombre que se edita es el que se muestra; en una manual, el real
    _nombre = TextEditingController(text: _e == null ? '' : (_e!.esAutomatica ? _e!.nombre : _e!.nombreReal));
    _nombreMostrar = TextEditingController(text: _e?.nombreMostrar ?? '');
    _banco = TextEditingController(text: _e?.banco ?? '');
    _titular = TextEditingController(text: _e?.titular ?? '');
    _ultimos4 = TextEditingController(text: _e?.ultimos4 ?? '');
  }

  @override
  void dispose() {
    for (final c in [_nombre, _nombreMostrar, _banco, _titular, _ultimos4]) {
      c.dispose();
    }
    super.dispose();
  }

  Map<String, String> get _tipos => _tarjeta ? tiposDeTarjeta : tiposDeCuenta;

  void _cambiarClase(bool tarjeta) {
    setState(() {
      _tarjeta = tarjeta;
      _tipo = _tipos.keys.first;
      _cuentaId = null;
    });
  }

  Map<String, dynamic> _cuerpo() {
    String? texto(TextEditingController c) => c.text.trim().isEmpty ? null : c.text.trim();
    if (!_editando) {
      return {
        'nombre': _nombre.text.trim(),
        'tipo': _tipo,
        'banco': ?texto(_banco),
        'titular': ?texto(_titular),
        'ultimos4': ?texto(_ultimos4),
        if (_tarjeta) 'cuenta_id': ?_cuentaId,
      };
    }
    // Al editar solo se manda lo que cambió
    final e = _e!;
    final cambios = <String, dynamic>{};
    final nombreActual = e.esAutomatica ? e.nombre : e.nombreReal;
    if (_nombre.text.trim() != nombreActual) cambios['nombre'] = _nombre.text.trim();
    if (_titular.text.trim() != (e.titular ?? '')) cambios['titular'] = _titular.text.trim();
    if (!e.esAutomatica) {
      if (_nombreMostrar.text.trim() != (e.nombreMostrar ?? '')) cambios['nombre_mostrar'] = _nombreMostrar.text.trim();
      if (_banco.text.trim() != (e.banco ?? '')) cambios['banco'] = _banco.text.trim();
      if (_tipo != e.tipo) cambios['tipo'] = _tipo;
      if (_ultimos4.text.trim() != (e.ultimos4 ?? '')) cambios['ultimos4'] = _ultimos4.text.trim();
    }
    return cambios;
  }

  Future<void> _guardar() async {
    if (!_clave.currentState!.validate()) return;
    final cuerpo = _cuerpo();
    if (_editando && cuerpo.isEmpty) {
      Navigator.pop(context, false);
      return;
    }
    setState(() {
      _guardando = true;
      _error = null;
    });
    try {
      final repo = ref.read(repositorioProvider);
      if (_editando) {
        await repo.editarCuentaOTarjeta(_e!, cuerpo);
      } else {
        await repo.crearCuentaOTarjeta(tarjeta: _tarjeta, datos: cuerpo);
      }
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _guardando = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(_editando ? 'Editar ${_e!.nombre}' : 'Agregar cuenta o tarjeta'),
      content: SizedBox(
        width: 440,
        child: SingleChildScrollView(
          child: Form(
            key: _clave,
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (!_editando) ...[
                SegmentedButton<bool>(
                  segments: const [
                    ButtonSegment(value: false, label: Text('Cuenta'), icon: FaIcon(FontAwesomeIcons.buildingColumns, size: 14)),
                    ButtonSegment(value: true, label: Text('Tarjeta'), icon: FaIcon(FontAwesomeIcons.creditCard, size: 14)),
                  ],
                  selected: {_tarjeta},
                  onSelectionChanged: (s) => _cambiarClase(s.first),
                ),
                const SizedBox(height: 12),
              ],
              if (_bloqueada) ...[
                Text(
                  'La creó una cartola: puedes renombrarla y cambiar su titular. El banco, el tipo y los últimos 4 dígitos no se cambian porque con eso se reconoce.',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 12),
              ],
              DropdownButtonFormField<String>(
                key: ValueKey('tipo_$_tarjeta'),
                initialValue: _tipo,
                decoration: const InputDecoration(labelText: 'Tipo'),
                items: [for (final e in {..._tipos, if (!_tipos.containsKey(_tipo)) _tipo: etiquetaDeTipo(_tipo)}.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
                onChanged: _bloqueada ? null : (v) => setState(() => _tipo = v ?? _tipo),
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _nombre,
                // En una cuenta automática el nombre que se edita es el que se muestra: el real lo puso la cartola y no cambia
                decoration: InputDecoration(labelText: _bloqueada ? 'Nombre para mostrar' : 'Nombre'),
                validator: (v) => (v ?? '').trim().isEmpty ? 'Escribe un nombre' : null,
              ),
              const SizedBox(height: 12),
              TextFormField(controller: _banco, enabled: !_bloqueada, decoration: const InputDecoration(labelText: 'Banco')),
              const SizedBox(height: 12),
              TextFormField(controller: _titular, decoration: const InputDecoration(labelText: 'Titular (opcional)')),
              const SizedBox(height: 12),
              TextFormField(
                controller: _ultimos4,
                enabled: !_bloqueada,
                keyboardType: TextInputType.number,
                maxLength: 4,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                decoration: const InputDecoration(labelText: 'Últimos 4 dígitos (opcional)', counterText: '', helperText: 'Nunca el número completo'),
                validator: (v) => (v ?? '').isEmpty || v!.length == 4 ? null : 'Deben ser exactamente 4 dígitos',
              ),
              if (_editando && !_bloqueada) ...[
                const SizedBox(height: 12),
                TextFormField(
                  controller: _nombreMostrar,
                  decoration: const InputDecoration(labelText: 'Nombre para mostrar (opcional)'),
                ),
              ],
              if (_tarjeta && !_editando) ...[
                const SizedBox(height: 12),
                DropdownButtonFormField<int?>(
                  initialValue: _cuentaId,
                  decoration: const InputDecoration(labelText: 'Vincular a una cuenta (opcional)'),
                  items: [
                    const DropdownMenuItem<int?>(value: null, child: Text('Sin cuenta')),
                    for (final c in widget.datos.cuentasParaVincular) DropdownMenuItem<int?>(value: c.id, child: Text(c.etiqueta)),
                  ],
                  onChanged: (v) => setState(() => _cuentaId = v),
                ),
              ],
              if (_error != null) ...[const SizedBox(height: 12), ErrorBanner(error: ApiError.desde(_error!))],
            ]),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: _guardando ? null : () => Navigator.pop(context, false), child: const Text('Cancelar')),
        FilledButton(onPressed: _guardando ? null : _guardar, child: Text(_guardando ? 'Guardando...' : 'Guardar')),
      ],
    );
  }
}
