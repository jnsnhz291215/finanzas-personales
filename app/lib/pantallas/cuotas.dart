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

/// Pagos por partes: todo lo que pagas en partes. «En cuotas» (compras con tarjeta o con alguien: nombre mostrado, grupos y titulares, con progreso N/total) y
/// «Abonos libres» (por ejemplo lo que le debes a tu mamá: progreso por monto, con un botón para registrar abonos).
class PantallaCuotas extends ConsumerWidget {
  const PantallaCuotas({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cuotas = ref.watch(cuotasProvider);
    return Scaffold(
      appBar: appBarSeccion(context, 'Pagos por partes'),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => _nuevoAbonoLibre(context, ref),
        icon: const FaIcon(FontAwesomeIcons.plus, size: 16),
        label: const Text('Abono libre nuevo'),
      ),
      body: ContenidoCentrado(
        child: cuotas.when(
          loading: () => const CargandoVista(),
          error: (e, _) => ErrorVista(error: e, onReintentar: () => ref.invalidate(cuotasProvider)),
          data: (c) => RefreshIndicator(
            onRefresh: () async => ref.refresh(cuotasProvider.future),
            child: c.compras.isEmpty && c.abonosLibres.isEmpty && c.prestamosQueDebes.isEmpty
                ? ListView(children: const [
                    SizedBox(height: 80),
                    VacioVista(icono: FontAwesomeIcons.coins, texto: 'No tienes pagos por partes.\nCrea un abono libre con el botón, por ejemplo «le debo 300 mil a mi mamá».'),
                  ])
                : _Lista(cuotas: c),
          ),
        ),
      ),
    );
  }
}

Future<void> _nuevoAbonoLibre(BuildContext context, WidgetRef ref) async {
  final creado = await showDialog<bool>(context: context, barrierDismissible: false, builder: (_) => const _FormularioNuevoAbonoLibre());
  if (creado == true) {
    ref.invalidate(cuotasProvider);
    ref.invalidate(resumenProvider);
    if (context.mounted) avisar(context, 'Abono libre creado');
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
          SizedBox(
            width: ancho,
            child: DatoGrande(
              etiqueta: 'Total pagado',
              valor: clp(cuotas.totalPagado + cuotas.abonosLibres.fold<num>(0, (s, a) => s + a.abonado)),
              icono: FontAwesomeIcons.circleCheck,
            ),
          ),
          SizedBox(width: ancho, child: DatoGrande(etiqueta: 'Se debe', valor: clp(cuotas.totalGeneralSeDebe), icono: FontAwesomeIcons.hourglassHalf)),
        ]);
      }),
      if (cuotas.compras.isNotEmpty) const TituloSeccion('En cuotas'),
      for (final titular in titulares) ..._seccionTitular(context, titular, porId),
      if (cuotas.abonosLibres.isNotEmpty) ...[
        const TituloSeccion('Abonos libres'),
        for (final a in cuotas.abonosLibres) _TarjetaAbonoLibre(debes: a),
      ],
      if (cuotas.prestamosQueDebes.isNotEmpty) ...[
        const TituloSeccion('Préstamos que debes'),
        for (final p in cuotas.prestamosQueDebes)
          Card(
            child: ListTile(
              leading: const FaIcon(FontAwesomeIcons.userClock, size: 18),
              title: Text(p.persona),
              trailing: Text(clp(p.saldo), style: TextStyle(fontWeight: FontWeight.w700, color: colorGasto(context))),
            ),
          ),
      ],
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

class _FilaCompra extends ConsumerWidget {
  const _FilaCompra({required this.compra, this.dentroDeGrupo = false});

  final Compra compra;
  final bool dentroDeGrupo;

  /// «Dato clave a buscar»: al calzar pagos se buscan primero los movimientos cuya glosa o destinatario lo contenga. Vacío lo quita.
  Future<void> _editarDato(BuildContext context, WidgetRef ref) async {
    final controlador = TextEditingController(text: compra.datoClave ?? '');
    final dato = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Dato clave a buscar'),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(compra.nombre, style: Theme.of(ctx).textTheme.titleSmall),
          const SizedBox(height: 8),
          TextField(
            controller: controlador,
            autofocus: true,
            maxLength: 100,
            decoration: const InputDecoration(
              labelText: 'Por ejemplo Vivian',
              helperText: 'Se buscan primero los movimientos cuya glosa o destinatario lo contenga, sin importar mayúsculas ni tildes. Vacío: todo funciona como siempre.',
              helperMaxLines: 3,
            ),
          ),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cancelar')),
          FilledButton(onPressed: () => Navigator.pop(ctx, controlador.text.trim()), child: const Text('Guardar')),
        ],
      ),
    );
    controlador.dispose();
    if (dato == null) return;
    try {
      await ref.read(repositorioProvider).editarDatoClaveDeCuota(compra.id, dato);
      ref.invalidate(cuotasProvider);
      if (context.mounted) avisar(context, dato.isEmpty ? 'Dato clave quitado' : 'Dato clave guardado');
    } catch (e) {
      if (context.mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tema = Theme.of(context);
    final cabecera = Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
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
      Align(
        alignment: Alignment.centerLeft,
        child: TextButton.icon(
          onPressed: () => _editarDato(context, ref),
          icon: const FaIcon(FontAwesomeIcons.magnifyingGlass, size: 12),
          label: Text(compra.datoClave == null ? 'Dato clave a buscar' : 'Dato clave: ${compra.datoClave}'),
        ),
      ),
    ]);
    // Las compras que salen de una cartola muestran el estado de cada cuota (pagada con su fecha y su movimiento, facturada, impaga o futura)
    if (!compra.deCartola || compra.cuotasDetalle.isEmpty) {
      return Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: cabecera);
    }
    return ExpansionTile(
      tilePadding: EdgeInsets.zero,
      childrenPadding: const EdgeInsets.only(bottom: 8),
      title: cabecera,
      children: [
        if (compra.notaContador != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Padding(padding: EdgeInsets.only(top: 2), child: FaIcon(FontAwesomeIcons.circleInfo, size: 13)),
              const SizedBox(width: 8),
              Expanded(child: Text(compra.notaContador!, style: tema.textTheme.bodySmall)),
            ]),
          ),
        Wrap(spacing: 6, runSpacing: 6, children: [for (final q in compra.cuotasDetalle) _ChipCuota(cuota: q, total: compra.totalCuotas)]),
      ],
    );
  }
}

/// El estado de una cuota: pagada (con la fecha y el movimiento de pago), facturada sin vencer, facturada impaga, futura o sin cartola.
class _ChipCuota extends StatelessWidget {
  const _ChipCuota({required this.cuota, required this.total});

  final CuotaDetalle cuota;
  final int total;

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    final (icono, color) = switch (cuota.estado) {
      'pagada' => (FontAwesomeIcons.circleCheck, colorIngreso(context)),
      'facturada_sin_vencer' => (FontAwesomeIcons.clock, tema.colorScheme.tertiary),
      'facturada_impaga' => (FontAwesomeIcons.circleExclamation, tema.colorScheme.error),
      'sin_cartola' => (FontAwesomeIcons.fileCircleQuestion, tema.colorScheme.error),
      _ => (FontAwesomeIcons.circle, tema.colorScheme.outline),
    };
    final detalle = StringBuffer(cuota.etiqueta);
    if (cuota.estado == 'pagada') {
      if (cuota.anterior) {
        detalle.write(' antes de las cartolas cargadas');
      } else {
        if (cuota.pagoFecha != null) detalle.write(' el ${fechaCL(cuota.pagoFecha!)}');
        if (cuota.pagoMovimientoId != null) detalle.write(' · movimiento #${cuota.pagoMovimientoId}');
      }
    } else if (cuota.vencimiento != null && cuota.estado != 'futura') {
      detalle.write(' · su cartola vence el ${fechaCL(cuota.vencimiento!)}');
    }
    return Tooltip(
      message: detalle.toString(),
      child: Chip(
        visualDensity: VisualDensity.compact,
        avatar: FaIcon(icono, size: 12, color: color),
        label: Text('${cuota.numero}/$total · ${cuota.etiqueta}${cuota.estado == 'pagada' && cuota.pagoFecha != null ? ' ${fechaCL(cuota.pagoFecha!)}' : ''}', style: tema.textTheme.labelSmall),
      ),
    );
  }
}

/// Un abono libre: progreso por monto, lo que falta y los botones para registrar un abono y ver los abonos.
class _TarjetaAbonoLibre extends ConsumerWidget {
  const _TarjetaAbonoLibre({required this.debes});

  final PagoLibre debes;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tema = Theme.of(context);
    final avance = debes.progreso;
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
      ref.invalidate(cuotasProvider);
      ref.invalidate(resumenProvider);
      ref.invalidate(abonosProvider(debes.id));
      if (context.mounted) avisar(context, 'Abono registrado');
    }
  }
}

/// Los abonos de una deuda.
class _HojaAbonos extends ConsumerWidget {
  const _HojaAbonos({required this.debes});

  final PagoLibre debes;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final abonos = ref.watch(abonosProvider(debes.id));
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.7),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Padding(padding: const EdgeInsets.all(16), child: Text('Abonos a ${debes.persona}', style: Theme.of(context).textTheme.titleMedium)),
          Flexible(
            child: abonos.when(
              loading: () => const Padding(padding: EdgeInsets.all(32), child: CargandoVista()),
              error: (e, _) => ErrorVista(error: e, onReintentar: () => ref.invalidate(abonosProvider(debes.id))),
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

  final PagoLibre debes;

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
            widget.debes.id,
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


/// Crear un abono libre: a quién le debes, cuánto y, si quieres, cómo lo llamas.
class _FormularioNuevoAbonoLibre extends ConsumerStatefulWidget {
  const _FormularioNuevoAbonoLibre();

  @override
  ConsumerState<_FormularioNuevoAbonoLibre> createState() => _EstadoNuevoAbonoLibre();
}

class _EstadoNuevoAbonoLibre extends ConsumerState<_FormularioNuevoAbonoLibre> {
  final _clave = GlobalKey<FormState>();
  final _acreedor = TextEditingController();
  final _total = TextEditingController();
  final _nombre = TextEditingController();
  bool _guardando = false;
  ApiError? _error;

  @override
  void dispose() {
    _acreedor.dispose();
    _total.dispose();
    _nombre.dispose();
    super.dispose();
  }

  Future<void> _guardar() async {
    if (!_clave.currentState!.validate()) return;
    setState(() {
      _guardando = true;
      _error = null;
    });
    try {
      await ref.read(repositorioProvider).crearAbonoLibre(
            acreedor: _acreedor.text.trim(),
            total: montoDeTexto(_total.text)!,
            nombre: _nombre.text.trim().isEmpty ? null : _nombre.text.trim(),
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
    return AlertDialog(
      title: const Text('Abono libre nuevo'),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Form(
            key: _clave,
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              const Text('Algo que le debes a una persona y vas pagando con abonos de cualquier monto.'),
              const SizedBox(height: 12),
              TextFormField(
                controller: _acreedor,
                decoration: const InputDecoration(labelText: 'A quién le debes', hintText: 'Mamá'),
                validator: (v) => (v ?? '').trim().isEmpty ? 'Escribe a quién le debes' : null,
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _total,
                keyboardType: TextInputType.number,
                inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[\d.]'))],
                decoration: const InputDecoration(labelText: 'Total que debes', prefixText: r'$ '),
                validator: (v) => montoDeTexto(v ?? '') == null ? 'Escribe un monto mayor que 0' : null,
              ),
              const SizedBox(height: 12),
              TextFormField(controller: _nombre, decoration: const InputDecoration(labelText: 'Nombre (opcional)', hintText: 'Préstamo del auto')),
              if (_error != null) ...[const SizedBox(height: 16), ErrorBanner(error: _error!)],
            ]),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: _guardando ? null : () => Navigator.pop(context, false), child: const Text('Cancelar')),
        FilledButton(onPressed: _guardando ? null : _guardar, child: _guardando ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Crear')),
      ],
    );
  }
}
