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

/// Primero lo que te deben y después lo que debes (con abonos y un botón para registrar un abono).
class PantallaDeudas extends ConsumerWidget {
  const PantallaDeudas({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final deudas = ref.watch(deudasProvider);
    return Scaffold(
      appBar: appBarSeccion(context, 'Deudas'),
      body: ContenidoCentrado(
        child: deudas.when(
          loading: () => const CargandoVista(),
          error: (e, _) => ErrorVista(error: e, onReintentar: () => ref.invalidate(deudasProvider)),
          data: (d) => RefreshIndicator(
            onRefresh: () async => ref.refresh(deudasProvider.future),
            child: ListView(padding: const EdgeInsets.fromLTRB(16, 0, 16, 24), physics: const AlwaysScrollableScrollPhysics(), children: [
              TituloSeccion('Te deben', extra: Text(clp(d.totalTeDeben), style: const TextStyle(fontWeight: FontWeight.w700))),
              if (d.teDeben.isEmpty)
                const Card(child: Padding(padding: EdgeInsets.all(16), child: Text('Nadie te debe plata.')))
              else
                for (final t in d.teDeben)
                  Card(
                    child: ListTile(
                      leading: const FaIcon(FontAwesomeIcons.userClock, size: 18),
                      title: Text(t.persona),
                      subtitle: Text('Prestado ${clp(t.prestado)} · pagado ${clp(t.pagado)}'),
                      trailing: Text(clp(t.saldo), style: TextStyle(fontWeight: FontWeight.w700, color: colorIngreso(context))),
                    ),
                  ),
              TituloSeccion('Debes', extra: Text(clp(d.totalDebes), style: const TextStyle(fontWeight: FontWeight.w700))),
              if (d.debes.isEmpty)
                const Card(child: Padding(padding: EdgeInsets.all(16), child: Text('No debes nada.')))
              else
                for (final x in d.debes) _TarjetaDebes(debes: x),
            ]),
          ),
        ),
      ),
    );
  }
}

class _TarjetaDebes extends ConsumerWidget {
  const _TarjetaDebes({required this.debes});

  final Debes debes;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tema = Theme.of(context);
    if (!debes.esDeudaLibre) {
      // Un saldo a favor de otra persona por un préstamo: solo se muestra
      return Card(
        child: ListTile(
          leading: const FaIcon(FontAwesomeIcons.userClock, size: 18),
          title: Text(debes.persona),
          trailing: Text(clp(debes.pendiente), style: TextStyle(fontWeight: FontWeight.w700, color: colorGasto(context))),
        ),
      );
    }
    final avance = debes.montoTotal <= 0 ? 0.0 : (debes.abonado / debes.montoTotal).clamp(0, 1).toDouble();
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            const FaIcon(FontAwesomeIcons.handHoldingDollar, size: 18),
            const SizedBox(width: 10),
            Expanded(child: Text(debes.descripcion == null ? debes.persona : '${debes.persona} (${debes.descripcion})', style: tema.textTheme.titleMedium)),
            Text(clp(debes.pendiente), style: TextStyle(fontWeight: FontWeight.w700, color: colorGasto(context))),
          ]),
          const SizedBox(height: 8),
          LinearProgressIndicator(value: avance, minHeight: 6, borderRadius: BorderRadius.circular(3)),
          const SizedBox(height: 6),
          Text(
            'Total ${clp(debes.montoTotal)} · abonado ${clp(debes.abonado)}'
            '${debes.ultimoAbono == null ? '' : ' · último abono ${fechaCL(debes.ultimoAbono!)}'}',
            style: tema.textTheme.bodySmall,
          ),
          const SizedBox(height: 8),
          Wrap(spacing: 8, children: [
            FilledButton.tonalIcon(
              onPressed: () => _registrarAbono(context, ref),
              icon: const FaIcon(FontAwesomeIcons.circlePlus, size: 14),
              label: const Text('Registrar abono'),
            ),
            TextButton.icon(
              onPressed: () => showModalBottomSheet<void>(context: context, isScrollControlled: true, builder: (_) => _HojaAbonos(debes: debes)),
              icon: const FaIcon(FontAwesomeIcons.listUl, size: 14),
              label: const Text('Ver abonos'),
            ),
          ]),
        ]),
      ),
    );
  }

  Future<void> _registrarAbono(BuildContext context, WidgetRef ref) async {
    final hecho = await showDialog<bool>(context: context, builder: (_) => _FormularioAbono(debes: debes));
    if (hecho == true) {
      ref.invalidate(deudasProvider);
      ref.invalidate(abonosProvider(debes.id!));
      if (context.mounted) avisar(context, 'Abono registrado');
    }
  }
}

/// Los abonos de una deuda.
class _HojaAbonos extends ConsumerWidget {
  const _HojaAbonos({required this.debes});

  final Debes debes;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final abonos = ref.watch(abonosProvider(debes.id!));
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.7),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Padding(padding: const EdgeInsets.all(16), child: Text('Abonos a ${debes.persona}', style: Theme.of(context).textTheme.titleMedium)),
          Flexible(
            child: abonos.when(
              loading: () => const Padding(padding: EdgeInsets.all(32), child: CargandoVista()),
              error: (e, _) => ErrorVista(error: e, onReintentar: () => ref.invalidate(abonosProvider(debes.id!))),
              data: (lista) => lista.isEmpty
                  ? const Padding(padding: EdgeInsets.all(32), child: Text('Todavía no hay abonos.'))
                  : ListView(shrinkWrap: true, children: [
                      for (final a in lista)
                        ListTile(
                          leading: const FaIcon(FontAwesomeIcons.moneyBillTransfer, size: 18),
                          title: Text(clp(a.monto)),
                          subtitle: Text('${fechaCL(a.fecha)}${a.movimientoId == null ? ' · sin transferencia ligada' : ''}${a.conComprobante ? ' · con comprobante' : ''}'),
                        ),
                    ]),
            ),
          ),
        ]),
      ),
    );
  }
}

class _FormularioAbono extends ConsumerStatefulWidget {
  const _FormularioAbono({required this.debes});

  final Debes debes;

  @override
  ConsumerState<_FormularioAbono> createState() => _EstadoFormularioAbono();
}

class _EstadoFormularioAbono extends ConsumerState<_FormularioAbono> {
  final _clave = GlobalKey<FormState>();
  final _monto = TextEditingController();
  final _movimiento = TextEditingController();
  DateTime _fecha = DateTime.now();
  // Por defecto el abono crea también la transferencia (el gasto) y la liga, todo en una transacción
  bool _crearTransferencia = true;
  int? _cuentaId; // null = la cuenta predeterminada
  bool _guardando = false;
  ApiError? _error;

  @override
  void dispose() {
    _monto.dispose();
    _movimiento.dispose();
    super.dispose();
  }

  Future<void> _guardar(int? cuentaId) async {
    if (!_clave.currentState!.validate()) return;
    if (_crearTransferencia && cuentaId == null) return;
    setState(() {
      _guardando = true;
      _error = null;
    });
    try {
      await ref.read(repositorioProvider).registrarAbono(
            widget.debes.id!,
            monto: montoDeTexto(_monto.text)!,
            fecha: _fecha,
            crearTransferencia: _crearTransferencia,
            cuentaId: cuentaId,
            movimientoId: int.tryParse(_movimiento.text.trim()),
          );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) setState(() => _error = ApiError.desde(e));
    } finally {
      if (mounted) setState(() => _guardando = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final cuentas = ref.watch(cuentasProvider);
    final lista = cuentas.value ?? const <Cuenta>[];
    final defecto = lista.isEmpty ? null : lista.firstWhere((c) => c.predeterminada, orElse: () => lista.first);
    final cuentaElegida = _cuentaId ?? defecto?.id;
    final faltaCuenta = _crearTransferencia && cuentaElegida == null;

    return AlertDialog(
      title: Text('Abono a ${widget.debes.persona}'),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Form(
            key: _clave,
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text('Pendiente: ${clp(widget.debes.pendiente)}'),
              const SizedBox(height: 12),
              TextFormField(
                controller: _monto,
                keyboardType: TextInputType.number,
                inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[\d.]'))],
                decoration: const InputDecoration(labelText: 'Monto del abono', prefixText: r'$ '),
                validator: (v) => montoDeTexto(v ?? '') == null ? 'Escribe un monto mayor que 0' : null,
              ),
              const SizedBox(height: 12),
              OutlinedButton.icon(
                onPressed: () async {
                  final f = await showDatePicker(
                    context: context,
                    initialDate: _fecha,
                    firstDate: DateTime(2000),
                    lastDate: DateTime.now().add(const Duration(days: 1)),
                    locale: const Locale('es', 'CL'),
                  );
                  if (f != null) setState(() => _fecha = f);
                },
                icon: const FaIcon(FontAwesomeIcons.calendarDays, size: 16),
                label: Text('Fecha: ${fechaCLDe(_fecha)}'),
              ),
              const SizedBox(height: 8),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                value: _crearTransferencia,
                onChanged: (v) => setState(() => _crearTransferencia = v),
                title: const Text('Registrar también la transferencia'),
                subtitle: const Text('Crea el gasto y lo liga al abono. La transferencia es el gasto; el abono solo la vincula, así que no se cuenta doble.'),
              ),
              if (_crearTransferencia) ...[
                const SizedBox(height: 4),
                if (cuentas.hasError)
                  ErrorBanner(error: ApiError.desde(cuentas.error!))
                else if (cuentas.isLoading)
                  const LinearProgressIndicator()
                else if (lista.isEmpty)
                  const Text('No tienes cuentas activas: crea una desde Telegram con /savecard.')
                else
                  DropdownButtonFormField<int>(
                    key: ValueKey(cuentaElegida),
                    initialValue: cuentaElegida,
                    decoration: const InputDecoration(labelText: 'Cuenta desde la que transferiste'),
                    items: [for (final c in lista) DropdownMenuItem<int>(value: c.id, child: Text(c.etiqueta))],
                    onChanged: (v) => setState(() => _cuentaId = v),
                  ),
              ] else
                TextFormField(
                  controller: _movimiento,
                  keyboardType: TextInputType.number,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  decoration: const InputDecoration(
                    labelText: 'ID de la transferencia (opcional)',
                    helperMaxLines: 3,
                    helperText: 'Si ya registraste la transferencia en Movimientos, pon su ID; si no, el abono queda sin transferencia ligada.',
                  ),
                ),
              if (_error != null) ...[const SizedBox(height: 16), ErrorBanner(error: _error!)],
            ]),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: _guardando ? null : () => Navigator.pop(context, false), child: const Text('Cancelar')),
        FilledButton(
          onPressed: _guardando || faltaCuenta ? null : () => _guardar(cuentaElegida),
          child: _guardando ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Registrar'),
        ),
      ],
    );
  }
}
