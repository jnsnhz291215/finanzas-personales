import 'package:desktop_drop/desktop_drop.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api/api_error.dart';
import '../api/modelos.dart';
import '../api/repositorio.dart' show fechaApi;
import '../estado/proveedores.dart';
import '../formato.dart';
import '../tema.dart';
import '../ui/shell.dart';
import '../ui/widgets.dart';

const _extensiones = ['pdf', 'jpg', 'jpeg', 'png'];

/// Respaldos de ingresos: arriba el último sueldo y el último abono; abajo los respaldos (liquidaciones, comprobantes y capturas) agrupados por mes.
/// Subir uno lee el archivo en el servidor (reglas locales, sin IA) y muestra lo detectado para confirmarlo o editarlo, con la opción de ligarlo a un
/// ingreso que ya existe o crearlo (nunca se crea solo).
class PantallaRespaldos extends ConsumerStatefulWidget {
  const PantallaRespaldos({super.key});

  @override
  ConsumerState<PantallaRespaldos> createState() => _PantallaRespaldosState();
}

class _PantallaRespaldosState extends ConsumerState<PantallaRespaldos> {
  bool _arrastrando = false;
  bool _leyendo = false;
  String? _filtro;

  void _refrescar() {
    ref.invalidate(respaldosProvider);
    ref.invalidate(ultimosIngresosProvider);
    ref.invalidate(resumenProvider);
  }

  Future<void> _elegir() async {
    try {
      final r = await FilePicker.platform.pickFiles(type: FileType.custom, allowedExtensions: _extensiones, withData: true);
      final f = r?.files.first;
      if (f?.bytes == null) return;
      await _subir(ArchivoSubido(nombre: f!.name, bytes: f.bytes!));
    } catch (e) {
      if (mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  Future<void> _soltaron(DropDetails d) async {
    setState(() => _arrastrando = false);
    for (final item in d.items) {
      if (item is! DropFileItem || !_extensiones.contains(item.name.split('.').last.toLowerCase())) continue;
      await _subir(ArchivoSubido(nombre: item.name, bytes: await item.file.readAsBytes()));
      return;
    }
    if (mounted) avisar(context, 'Solo se aceptan PDF e imágenes (jpg, jpeg, png).');
  }

  Future<void> _subir(ArchivoSubido archivo) async {
    setState(() => _leyendo = true);
    DeteccionRespaldo? deteccion;
    try {
      deteccion = await ref.read(repositorioProvider).leerRespaldo(archivo);
    } catch (e) {
      if (mounted) avisar(context, ApiError.desde(e).causa);
    } finally {
      if (mounted) setState(() => _leyendo = false);
    }
    if (deteccion == null || !mounted) return;
    final guardado = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (_) => _Formulario(archivo: archivo, deteccion: deteccion),
    );
    if (guardado == true) _refrescar();
  }

  @override
  Widget build(BuildContext context) {
    final respaldos = ref.watch(respaldosProvider);
    final ultimos = ref.watch(ultimosIngresosProvider);
    final tema = Theme.of(context);

    final lista = (respaldos.value ?? const <RespaldoIngreso>[]).where((r) => _filtro == null || r.tipo == _filtro).toList();
    final porMes = <String, List<RespaldoIngreso>>{};
    for (final r in lista) {
      porMes.putIfAbsent((r.fecha ?? '').length >= 7 ? r.fecha!.substring(0, 7) : 'sin_fecha', () => []).add(r);
    }

    return Scaffold(
      appBar: appBarSeccion(context, 'Respaldos', actions: [
        IconButton(tooltip: 'Subir un respaldo', onPressed: _leyendo ? null : _elegir, icon: const FaIcon(FontAwesomeIcons.fileArrowUp, size: 18)),
      ]),
      body: DropTarget(
        onEnter: (_) => setState(() => _arrastrando = true),
        onLeave: () => setState(() => _arrastrando = false),
        onDrop: _soltaron,
        child: Stack(children: [
          ContenidoCentrado(
            child: RefreshIndicator(
              onRefresh: () async {
                _refrescar();
                await ref.read(respaldosProvider.future);
              },
              child: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 96), physics: const AlwaysScrollableScrollPhysics(), children: [
                // Las dos tarjetas fijas
                LayoutBuilder(builder: (context, c) {
                  final ancho = c.maxWidth >= 560 ? (c.maxWidth - 12) / 2 : c.maxWidth;
                  final u = ultimos.value;
                  return Wrap(spacing: 12, runSpacing: 12, children: [
                    SizedBox(width: ancho, child: _TarjetaUltimo(titulo: 'Último sueldo', icono: FontAwesomeIcons.moneyCheckDollar, dato: u?.sueldo, cargando: ultimos.isLoading)),
                    SizedBox(width: ancho, child: _TarjetaUltimo(titulo: 'Último abono', icono: FontAwesomeIcons.arrowDown, dato: u?.abono, cargando: ultimos.isLoading)),
                  ]);
                }),
                if (_leyendo) const Padding(padding: EdgeInsets.only(top: 12), child: LinearProgressIndicator()),
                const SizedBox(height: 12),
                Wrap(spacing: 8, children: [
                  ChoiceChip(label: const Text('Todos'), selected: _filtro == null, onSelected: (_) => setState(() => _filtro = null)),
                  for (final e in tiposDeRespaldo.entries)
                    ChoiceChip(label: Text(e.value), selected: _filtro == e.key, onSelected: (_) => setState(() => _filtro = e.key)),
                ]),
                if (respaldos.hasError && respaldos.value == null)
                  Padding(padding: const EdgeInsets.only(top: 24), child: ErrorVista(error: respaldos.error!, onReintentar: _refrescar))
                else if (respaldos.value == null)
                  const Padding(padding: EdgeInsets.only(top: 48), child: CargandoVista())
                else if (lista.isEmpty)
                  const Padding(
                    padding: EdgeInsets.only(top: 32),
                    child: VacioVista(
                      icono: FontAwesomeIcons.folderOpen,
                      texto: 'Aún no hay respaldos. Sube una liquidación de sueldo, un comprobante o una captura del abono (también puedes arrastrar el archivo aquí).',
                    ),
                  )
                else
                  for (final e in porMes.entries) ...[
                    TituloSeccion(_tituloMes(e.key)),
                    for (final r in e.value) _FilaRespaldo(respaldo: r, alCambiar: _refrescar),
                  ],
              ]),
            ),
          ),
          if (_arrastrando)
            Positioned.fill(
              child: IgnorePointer(
                child: Container(
                  color: tema.colorScheme.primary.withValues(alpha: 0.12),
                  alignment: Alignment.center,
                  child: Text('Suelta aquí el respaldo', style: tema.textTheme.titleLarge),
                ),
              ),
            ),
        ]),
      ),
    );
  }
}

String _tituloMes(String clave) {
  final f = DateTime.tryParse('$clave-01');
  return f == null ? 'Sin fecha' : nombreMes(f);
}

class _TarjetaUltimo extends StatelessWidget {
  const _TarjetaUltimo({required this.titulo, required this.icono, required this.dato, required this.cargando});

  final String titulo;
  final FaIconData icono;
  final UltimoIngreso? dato;
  final bool cargando;

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            FaIcon(icono, size: 14, color: colorIngreso(context)),
            const SizedBox(width: 8),
            Text(titulo, style: tema.textTheme.labelLarge),
          ]),
          const SizedBox(height: 6),
          if (dato == null)
            Text(cargando ? 'Leyendo...' : 'Todavía no hay', style: tema.textTheme.bodyMedium)
          else ...[
            Text(clp(dato!.monto), style: tema.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700, color: colorIngreso(context))),
            Text('${fechaCL(dato!.fecha)} · ${dato!.haceTexto}${dato!.emisor == null ? '' : ' · ${dato!.emisor}'}', style: tema.textTheme.bodySmall),
          ],
        ]),
      ),
    );
  }
}

class _FilaRespaldo extends ConsumerWidget {
  const _FilaRespaldo({required this.respaldo, required this.alCambiar});

  final RespaldoIngreso respaldo;
  final VoidCallback alCambiar;

  Future<void> _abrir(BuildContext context, WidgetRef ref) async {
    try {
      final url = await ref.read(repositorioProvider).enlaceRespaldo(respaldo.id);
      if (!await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication) && context.mounted) avisar(context, 'No pude abrir el archivo.');
    } catch (e) {
      if (context.mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  Future<void> _borrar(BuildContext context, WidgetRef ref) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Eliminar respaldo'),
        content: const Text('Se borra el registro y también el archivo del servidor. El ingreso ligado, si lo hay, no se toca.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancelar')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Eliminar')),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    try {
      await ref.read(repositorioProvider).borrarRespaldo(respaldo.id);
      alCambiar();
    } catch (e) {
      if (context.mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final r = respaldo;
    final detalle = [
      if (r.fecha != null) fechaCL(r.fecha!),
      if (r.emisor != null) r.emisor!,
      if (r.periodo != null) 'período ${r.periodo}',
      r.movimientoId != null ? 'ligado a un ingreso' : 'sin ingreso ligado',
    ].join(' · ');
    return Card(
      child: ListTile(
        leading: _VistaPrevia(respaldo: r),
        title: Text('${tiposDeRespaldo[r.tipo] ?? r.tipo}${r.monto == null ? '' : ' · ${clp(r.monto!)}'}', style: const TextStyle(fontWeight: FontWeight.w600)),
        subtitle: Text(detalle),
        onTap: () => _abrir(context, ref),
        trailing: PopupMenuButton<String>(
          icon: const FaIcon(FontAwesomeIcons.ellipsisVertical, size: 16),
          onSelected: (a) async {
            if (a == 'ver') await _abrir(context, ref);
            if (a == 'editar' && context.mounted) {
              final guardado = await showDialog<bool>(context: context, barrierDismissible: false, builder: (_) => _Formulario(existente: r));
              if (guardado == true) alCambiar();
            }
            if (a == 'borrar' && context.mounted) await _borrar(context, ref);
          },
          itemBuilder: (_) => const [
            PopupMenuItem(value: 'ver', child: Text('Ver el archivo')),
            PopupMenuItem(value: 'editar', child: Text('Editar')),
            PopupMenuItem(value: 'borrar', child: Text('Eliminar')),
          ],
        ),
      ),
    );
  }
}

/// La vista previa: la imagen misma o un icono de PDF (el PDF se abre en el visor del navegador o del sistema)
class _VistaPrevia extends ConsumerWidget {
  const _VistaPrevia({required this.respaldo});

  final RespaldoIngreso respaldo;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tema = Theme.of(context);
    Widget caja(Widget hijo) => ClipRRect(borderRadius: BorderRadius.circular(8), child: SizedBox(width: 48, height: 48, child: hijo));
    if (!respaldo.esImagen) {
      return caja(ColoredBox(color: tema.colorScheme.errorContainer, child: Center(child: FaIcon(FontAwesomeIcons.filePdf, size: 22, color: tema.colorScheme.onErrorContainer))));
    }
    return ref.watch(bytesRespaldoProvider(respaldo.id)).when(
          loading: () => caja(const Center(child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)))),
          error: (_, _) => caja(ColoredBox(color: tema.colorScheme.surfaceContainerHighest, child: const Center(child: FaIcon(FontAwesomeIcons.image, size: 20)))),
          data: (bytes) => caja(Image.memory(Uint8List.fromList(bytes), fit: BoxFit.cover, errorBuilder: (_, _, _) => const Center(child: FaIcon(FontAwesomeIcons.image, size: 20)))),
        );
  }
}

/// Confirmar o editar lo detectado de un archivo nuevo, o editar un respaldo ya guardado.
class _Formulario extends ConsumerStatefulWidget {
  const _Formulario({this.archivo, this.deteccion, this.existente});

  final ArchivoSubido? archivo;
  final DeteccionRespaldo? deteccion;
  final RespaldoIngreso? existente;

  @override
  ConsumerState<_Formulario> createState() => _FormularioState();
}

enum _Ingreso { ninguno, ligar, crear }

class _FormularioState extends ConsumerState<_Formulario> {
  final _clave = GlobalKey<FormState>();
  late String _tipo;
  late DateTime? _fecha;
  late final TextEditingController _monto;
  late final TextEditingController _emisor;
  late final TextEditingController _periodo;
  late final TextEditingController _descripcion;
  _Ingreso _ingreso = _Ingreso.ninguno;
  int? _ligarA;
  int? _cuentaId;
  bool _guardando = false;
  Object? _error;

  bool get _editando => widget.existente != null;
  DeteccionRespaldo? get _d => widget.deteccion;

  @override
  void initState() {
    super.initState();
    final e = widget.existente;
    _tipo = e?.tipo ?? _d?.tipo ?? 'sueldo';
    final f = e?.fecha ?? _d?.fecha;
    _fecha = f == null ? null : DateTime.tryParse(f);
    final m = e?.monto ?? _d?.monto;
    _monto = TextEditingController(text: m == null ? '' : '$m');
    _emisor = TextEditingController(text: e?.emisor ?? _d?.emisor ?? '');
    _periodo = TextEditingController(text: e?.periodo ?? _d?.periodo ?? '');
    _descripcion = TextEditingController(text: e?.descripcion ?? '');
    if (!_editando && (_d?.cercanos.isNotEmpty ?? false)) {
      _ingreso = _Ingreso.ligar;
      _ligarA = _d!.cercanos.first.id;
    }
  }

  @override
  void dispose() {
    for (final c in [_monto, _emisor, _periodo, _descripcion]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _elegirFecha() async {
    final f = await showDatePicker(
      context: context,
      initialDate: _fecha ?? DateTime.now(),
      firstDate: DateTime(2000),
      lastDate: DateTime.now().add(const Duration(days: 1)),
      locale: const Locale('es', 'CL'),
    );
    if (f != null) setState(() => _fecha = f);
  }

  Future<void> _guardar() async {
    if (!_clave.currentState!.validate()) return;
    if (_fecha == null) {
      setState(() => _error = const ApiError(paso: 'respaldos_ingreso', causa: 'Elige la fecha: no pude leerla del archivo.'));
      return;
    }
    setState(() {
      _guardando = true;
      _error = null;
    });
    try {
      final repo = ref.read(repositorioProvider);
      final monto = montoDeTexto(_monto.text)!;
      if (_editando) {
        await repo.editarRespaldo(widget.existente!.id, {
          'tipo': _tipo,
          'fecha': fechaApi(_fecha!),
          'monto': monto,
          'emisor': _emisor.text.trim(),
          'periodo': _periodo.text.trim(),
          'descripcion': _descripcion.text.trim(),
        });
      } else {
        final aviso = await repo.guardarRespaldo(
          widget.archivo!,
          datos: {
            'tipo': _tipo,
            'fecha': fechaApi(_fecha!),
            'monto': '$monto',
            if (_emisor.text.trim().isNotEmpty) 'emisor': _emisor.text.trim(),
            if (_tipo == 'sueldo' && _periodo.text.trim().isNotEmpty) 'periodo': _periodo.text.trim(),
            if (_descripcion.text.trim().isNotEmpty) 'descripcion': _descripcion.text.trim(),
          },
          ligarA: _ingreso == _Ingreso.ligar ? _ligarA : null,
          crearIngreso: _ingreso == _Ingreso.crear,
          cuentaId: _cuentaId,
        );
        if (aviso != null && mounted) avisar(context, aviso);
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
    final tema = Theme.of(context);
    final cuentas = ref.watch(cuentasProvider).value?.where((c) => !(c.tipo ?? '').startsWith('tarjeta') && c.tipo != 'efectivo').toList() ?? const <Cuenta>[];
    final d = _d;
    return AlertDialog(
      title: Text(_editando ? 'Editar respaldo' : 'Confirmar respaldo'),
      content: SizedBox(
        width: 460,
        child: SingleChildScrollView(
          child: Form(
            key: _clave,
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (!_editando) ...[
                Text(widget.archivo!.nombre, style: tema.textTheme.bodySmall),
                if (d?.causa != null)
                  Padding(padding: const EdgeInsets.only(top: 6), child: Text('No pude leer los datos (${d!.causa}): complétalos a mano.', style: TextStyle(color: tema.colorScheme.tertiary))),
                if (d?.rechazo != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text('${d!.rechazo}.${d.cercanos.isEmpty ? '' : ' Puedes guardarla ligada al ingreso que vino en la cartola.'}', style: TextStyle(color: tema.colorScheme.error)),
                  ),
                if (d?.aviso != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(d!.aviso!, style: tema.textTheme.bodySmall)),
                const SizedBox(height: 12),
              ],
              DropdownButtonFormField<String>(
                initialValue: _tipo,
                decoration: const InputDecoration(labelText: 'Tipo'),
                items: [for (final e in tiposDeRespaldo.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
                onChanged: (v) => setState(() => _tipo = v ?? _tipo),
              ),
              const SizedBox(height: 12),
              OutlinedButton.icon(
                onPressed: _elegirFecha,
                icon: const FaIcon(FontAwesomeIcons.calendarDays, size: 16),
                label: Text(_fecha == null ? 'Elegir la fecha' : 'Fecha: ${fechaCLDe(_fecha!)}'),
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _monto,
                keyboardType: TextInputType.number,
                inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[\d.]'))],
                decoration: InputDecoration(labelText: _tipo == 'sueldo' ? 'Monto líquido' : 'Monto', prefixText: r'$ '),
                validator: (v) => montoDeTexto(v ?? '') == null ? 'Escribe el monto' : null,
              ),
              const SizedBox(height: 12),
              TextFormField(controller: _emisor, decoration: InputDecoration(labelText: _tipo == 'sueldo' ? 'Empleador' : 'Quién lo envió (opcional)')),
              if (_tipo == 'sueldo') ...[
                const SizedBox(height: 12),
                TextFormField(
                  controller: _periodo,
                  decoration: const InputDecoration(labelText: 'Período (AAAA-MM)', hintText: '2026-11'),
                  validator: (v) => (v ?? '').trim().isEmpty || RegExp(r'^\d{4}-(0[1-9]|1[0-2])$').hasMatch(v!.trim()) ? null : 'Usa el formato AAAA-MM',
                ),
              ],
              const SizedBox(height: 12),
              TextFormField(controller: _descripcion, decoration: const InputDecoration(labelText: 'Descripción (opcional)')),
              if (!_editando) ...[
                const SizedBox(height: 16),
                Text('Ingreso en tus movimientos', style: tema.textTheme.titleSmall),
                RadioGroup<_Ingreso>(
                  groupValue: _ingreso,
                  onChanged: (v) => setState(() => _ingreso = v ?? _Ingreso.ninguno),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    const RadioListTile<_Ingreso>(contentPadding: EdgeInsets.zero, value: _Ingreso.ninguno, title: Text('Solo guardar el respaldo')),
                    if (d != null && d.cercanos.isNotEmpty)
                      RadioListTile<_Ingreso>(
                        contentPadding: EdgeInsets.zero,
                        value: _Ingreso.ligar,
                        title: Text('Ligar al ingreso del ${fechaCL(d.cercanos.first.fecha)}'),
                        subtitle: Text(d.cercanos.first.descripcion),
                      ),
                    const RadioListTile<_Ingreso>(contentPadding: EdgeInsets.zero, value: _Ingreso.crear, title: Text('Crear el ingreso')),
                  ]),
                ),
                if (_ingreso == _Ingreso.crear)
                  DropdownButtonFormField<int>(
                    initialValue: _cuentaId,
                    decoration: const InputDecoration(labelText: 'Cuenta donde cayó'),
                    items: [for (final c in cuentas) DropdownMenuItem(value: c.id, child: Text(c.etiqueta))],
                    onChanged: (v) => setState(() => _cuentaId = v),
                    validator: (v) => _ingreso == _Ingreso.crear && v == null ? 'Elige la cuenta' : null,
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
