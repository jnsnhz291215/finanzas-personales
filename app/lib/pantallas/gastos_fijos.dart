import 'package:flutter/services.dart';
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

const _frecuencias = {
  'mensual': 'Mensual',
  'bimestral': 'Cada 2 meses',
  'trimestral': 'Cada 3 meses',
  'semestral': 'Cada 6 meses',
  'anual': 'Anual',
};

/// «Gastos fijos»: lo que pagas todos los meses, con su estado de este mes (cobrado o pendiente y la fecha esperada). Se pueden agregar, editar, pausar y eliminar.
/// Los pagos por partes (cuotas) no son gastos fijos y no aparecen aquí.
class PantallaGastosFijos extends ConsumerWidget {
  const PantallaGastosFijos({super.key});

  void _refrescar(WidgetRef ref) {
    ref.invalidate(gastosFijosProvider);
    ref.invalidate(resumenProvider);
  }

  Future<void> _formulario(BuildContext context, WidgetRef ref, {GastoFijo? existente}) async {
    final hecho = await showDialog<bool>(context: context, builder: (_) => _FormularioFijo(existente: existente));
    if (hecho == true) {
      _refrescar(ref);
      if (context.mounted) avisar(context, existente == null ? 'Gasto fijo agregado' : 'Cambios guardados');
    }
  }

  Future<void> _pausar(BuildContext context, WidgetRef ref, GastoFijo g) async {
    try {
      await ref.read(repositorioProvider).editarGastoFijo(g.id, {'activo': !g.activo});
      _refrescar(ref);
      if (context.mounted) avisar(context, g.activo ? 'Pausado: ya no cuenta en el plan' : 'Reactivado');
    } catch (e) {
      if (context.mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  Future<void> _eliminar(BuildContext context, WidgetRef ref, GastoFijo g) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Eliminar gasto fijo'),
        content: Text('Se elimina «${g.nombre}». Los movimientos no se tocan. Si solo quieres que no cuente por un tiempo, mejor pausarlo.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancelar')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Eliminar')),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ref.read(repositorioProvider).eliminarGastoFijo(g.id);
      _refrescar(ref);
      if (context.mounted) avisar(context, 'Gasto fijo eliminado');
    } catch (e) {
      if (context.mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final datos = ref.watch(gastosFijosProvider);
    return Scaffold(
      appBar: appBarSeccion(context, 'Gastos fijos'),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => _formulario(context, ref),
        icon: const FaIcon(FontAwesomeIcons.plus, size: 16),
        label: const Text('Agregar'),
      ),
      body: ContenidoCentrado(
        child: datos.when(
          loading: () => const CargandoVista(),
          error: (e, _) => ErrorVista(error: e, onReintentar: () => ref.invalidate(gastosFijosProvider)),
          data: (d) => RefreshIndicator(
            onRefresh: () async => ref.refresh(gastosFijosProvider.future),
            child: ListView(padding: const EdgeInsets.fromLTRB(16, 0, 16, 96), physics: const AlwaysScrollableScrollPhysics(), children: [
              TituloSeccion('Este mes (${d.mes.split('-').reversed.join('-')})', extra: Text(clp(d.total), style: const TextStyle(fontWeight: FontWeight.w700))),
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('Ya cobrado: ${clp(d.cobrado)}', style: TextStyle(color: colorIngreso(context))),
                    Text('Pendiente: ${clp(d.pendiente)}', style: TextStyle(color: colorGasto(context))),
                  ]),
                ),
              ),
              const SizedBox(height: 8),
              if (d.gastos.isEmpty)
                const VacioVista(icono: FontAwesomeIcons.calendarCheck, texto: 'Aún no tienes gastos fijos. Agrega el arriendo, Netflix, el internet...')
              else
                for (final g in d.gastos)
                  _TarjetaFijo(
                    gasto: g,
                    onEditar: () => _formulario(context, ref, existente: g),
                    onPausar: () => _pausar(context, ref, g),
                    onEliminar: () => _eliminar(context, ref, g),
                  ),
              const SizedBox(height: 8),
              Text(
                'Los pagos por partes (cuotas) no son gastos fijos: están en «Pagos por partes». Si una glosa se repite varios meses, te propongo marcarla como gasto fijo en «Revisar en espera».',
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ]),
          ),
        ),
      ),
    );
  }
}

class _TarjetaFijo extends StatelessWidget {
  const _TarjetaFijo({required this.gasto, required this.onEditar, required this.onPausar, required this.onEliminar});

  final GastoFijo gasto;
  final VoidCallback onEditar;
  final VoidCallback onPausar;
  final VoidCallback onEliminar;

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    final g = gasto;
    final (icono, color, texto) = switch (g.estado) {
      'cobrado' => (FontAwesomeIcons.circleCheck, colorIngreso(context), 'Cobrado${g.fechaCobro == null ? '' : ' el ${fechaCL(g.fechaCobro!)}'}${g.montoCobrado == null ? '' : ' por ${clp(g.montoCobrado!)}'}'),
      'pausado' => (FontAwesomeIcons.circlePause, tema.colorScheme.outline, 'Pausado'),
      'no_aplica' => (FontAwesomeIcons.circleMinus, tema.colorScheme.outline, 'No toca este mes'),
      _ => (
          g.atrasado ? FontAwesomeIcons.circleExclamation : FontAwesomeIcons.clock,
          g.atrasado ? tema.colorScheme.error : tema.colorScheme.tertiary,
          'Pendiente${g.fechaEsperada == null ? '' : ', se espera el ${fechaCL(g.fechaEsperada!)}'}${g.atrasado ? ' (atrasado)' : ''}'
        ),
    };
    final detalle = [
      if (g.frecuencia != 'mensual') _frecuencias[g.frecuencia] ?? g.frecuencia,
      if (g.diaPago != null) 'día ${g.diaPago}',
      if (g.categoria != null) g.categoria!,
      if (g.cuenta != null) g.cuenta!,
      if (g.destinatario != null) 'a ${g.destinatario}',
      if (g.datoClave != null) 'dato: ${g.datoClave}',
      if (g.glosa != null) 'glosa: ${g.glosa}',
    ].join(' · ');
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 4, 12),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Padding(padding: const EdgeInsets.only(top: 3), child: FaIcon(icono, size: 18, color: color)),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(g.nombre, style: tema.textTheme.titleSmall),
              Text(texto, style: tema.textTheme.bodySmall?.copyWith(color: color)),
              if (g.cobroDistinto != null)
                Text('Hay un cobro de ${clp(g.cobroDistinto!)} con esa glosa que no calza en monto: no lo doy por cobrado.', style: tema.textTheme.bodySmall),
              if (detalle.isNotEmpty) Text(detalle, style: tema.textTheme.bodySmall),
            ]),
          ),
          Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
            Text('${g.montoAproximado ? '~' : ''}${clp(g.monto)}', style: const TextStyle(fontWeight: FontWeight.w700)),
            PopupMenuButton<String>(
              tooltip: 'Acciones',
              icon: const FaIcon(FontAwesomeIcons.ellipsisVertical, size: 16),
              onSelected: (v) => switch (v) {
                'editar' => onEditar(),
                'pausar' => onPausar(),
                _ => onEliminar(),
              },
              itemBuilder: (_) => [
                const PopupMenuItem(value: 'editar', child: Text('Editar')),
                PopupMenuItem(value: 'pausar', child: Text(g.activo ? 'Pausar' : 'Reactivar')),
                const PopupMenuItem(value: 'eliminar', child: Text('Eliminar')),
              ],
            ),
          ]),
        ]),
      ),
    );
  }
}

/// Agregar o editar un gasto fijo.
class _FormularioFijo extends ConsumerStatefulWidget {
  const _FormularioFijo({this.existente});

  final GastoFijo? existente;

  @override
  ConsumerState<_FormularioFijo> createState() => _EstadoFormularioFijo();
}

class _EstadoFormularioFijo extends ConsumerState<_FormularioFijo> {
  late final TextEditingController _nombre;
  late final TextEditingController _monto;
  late final TextEditingController _dia;
  late final TextEditingController _glosa;
  late final TextEditingController _persona;
  late final TextEditingController _dato;
  late bool _aproximado;
  late String _frecuencia;
  int? _categoriaId;
  int? _cuentaId;
  bool _guardando = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final g = widget.existente;
    _nombre = TextEditingController(text: g?.nombre ?? '');
    _monto = TextEditingController(text: g == null ? '' : g.monto.round().toString());
    _dia = TextEditingController(text: g?.diaPago?.toString() ?? '');
    _glosa = TextEditingController(text: g?.glosa ?? '');
    _persona = TextEditingController(text: g?.destinatario ?? '');
    _dato = TextEditingController(text: g?.datoClave ?? '');
    _aproximado = g?.montoAproximado ?? false;
    _frecuencia = g?.frecuencia ?? 'mensual';
    _categoriaId = g?.categoriaId;
    _cuentaId = g?.cuentaId;
  }

  @override
  void dispose() {
    _nombre.dispose();
    _monto.dispose();
    _dia.dispose();
    _glosa.dispose();
    _persona.dispose();
    _dato.dispose();
    super.dispose();
  }

  Future<void> _guardar() async {
    final nombre = _nombre.text.trim();
    final monto = int.tryParse(_monto.text.replaceAll(RegExp(r'[^\d]'), ''));
    final dia = _dia.text.trim().isEmpty ? null : int.tryParse(_dia.text.trim());
    if (nombre.isEmpty) return setState(() => _error = 'Escribe el nombre');
    if (monto == null || monto <= 0) return setState(() => _error = 'El monto debe ser mayor que 0');
    if (_dia.text.trim().isNotEmpty && (dia == null || dia < 1 || dia > 31)) return setState(() => _error = 'El día va entre 1 y 31');
    setState(() {
      _guardando = true;
      _error = null;
    });
    final cuerpo = <String, dynamic>{
      'nombre': nombre,
      'monto': monto,
      'monto_aproximado': _aproximado,
      'dia_pago': dia,
      'categoria_id': _categoriaId,
      'cuenta_id': _cuentaId,
      'frecuencia': _frecuencia,
      'glosa': _glosa.text.trim(),
      'destinatario': _persona.text.trim(),
      'dato_clave': _dato.text.trim(),
    };
    try {
      final repo = ref.read(repositorioProvider);
      if (widget.existente == null) {
        await repo.crearGastoFijo(cuerpo);
      } else {
        await repo.editarGastoFijo(widget.existente!.id, cuerpo);
      }
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() {
          _guardando = false;
          _error = ApiError.desde(e).causa;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final categorias = ref.watch(categoriasProvider).value ?? const <Categoria>[];
    final cuentas = ref.watch(cuentasProvider).value ?? const <Cuenta>[];
    return AlertDialog(
      title: Text(widget.existente == null ? 'Agregar gasto fijo' : 'Editar gasto fijo'),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            TextField(controller: _nombre, decoration: const InputDecoration(labelText: 'Nombre (por ejemplo Netflix)')),
            TextField(
              controller: _monto,
              keyboardType: TextInputType.number,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: const InputDecoration(labelText: 'Monto', prefixText: r'$ '),
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              value: _aproximado,
              onChanged: (v) => setState(() => _aproximado = v),
              title: const Text('El monto es aproximado'),
              subtitle: const Text('Se da por cobrado si el cargo está dentro de ±10 %.'),
            ),
            TextField(
              controller: _dia,
              keyboardType: TextInputType.number,
              inputFormatters: [FilteringTextInputFormatter.digitsOnly],
              decoration: const InputDecoration(labelText: 'Día de cobro (1 a 31, opcional)'),
            ),
            DropdownButtonFormField<String>(
              initialValue: _frecuencia,
              decoration: const InputDecoration(labelText: 'Frecuencia'),
              items: [for (final e in _frecuencias.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
              onChanged: (v) => setState(() => _frecuencia = v ?? 'mensual'),
            ),
            DropdownButtonFormField<int?>(
              initialValue: categorias.any((c) => c.id == _categoriaId) ? _categoriaId : null,
              decoration: const InputDecoration(labelText: 'Categoría (opcional)'),
              items: [const DropdownMenuItem<int?>(value: null, child: Text('Sin categoría')), for (final c in categorias) DropdownMenuItem<int?>(value: c.id, child: Text(c.nombre))],
              onChanged: (v) => setState(() => _categoriaId = v),
            ),
            DropdownButtonFormField<int?>(
              initialValue: cuentas.any((c) => c.id == _cuentaId) ? _cuentaId : null,
              decoration: const InputDecoration(labelText: 'Cuenta o tarjeta con que se paga (opcional)'),
              items: [const DropdownMenuItem<int?>(value: null, child: Text('Sin cuenta')), for (final c in cuentas) DropdownMenuItem<int?>(value: c.id, child: Text(c.etiqueta))],
              onChanged: (v) => setState(() => _cuentaId = v),
            ),
            TextField(
              controller: _glosa,
              decoration: const InputDecoration(labelText: 'Glosa para reconocerlo en cartolas (opcional)', helperText: 'Si no la pones, se usa el nombre. Varias, separadas por coma.'),
            ),
            TextField(
              controller: _persona,
              decoration: const InputDecoration(
                labelText: 'Persona a quien se le paga (opcional)',
                helperText: 'Por ejemplo mamá, si le transfieres la telefonía. Se usa para buscar el pago en las cartolas.',
              ),
            ),
            TextField(
              controller: _dato,
              decoration: const InputDecoration(
                labelText: 'Dato clave a buscar (opcional)',
                helperText: 'Se buscan primero los movimientos cuya glosa o destinatario lo contenga, sin importar mayúsculas ni tildes.',
              ),
            ),
            if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: Theme.of(context).colorScheme.error))),
          ]),
        ),
      ),
      actions: [
        TextButton(onPressed: _guardando ? null : () => Navigator.pop(context, false), child: const Text('Cancelar')),
        FilledButton(onPressed: _guardando ? null : _guardar, child: Text(_guardando ? 'Guardando...' : 'Guardar')),
      ],
    );
  }
}
