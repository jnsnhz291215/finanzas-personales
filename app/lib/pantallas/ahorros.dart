import 'dart:typed_data';

import 'package:desktop_drop/desktop_drop.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../api/modelos.dart';
import '../api/repositorio.dart' show fechaApi;
import '../estado/proveedores.dart';
import '../formato.dart';
import '../tema.dart';
import '../ui/shell.dart';
import '../ui/widgets.dart';

const _extensiones = ['jpg', 'jpeg', 'png'];

/// Saldo del ahorro en Mercado Pago, la variación del mes, el historial desde la fecha conocida y las capturas.
class PantallaAhorros extends ConsumerStatefulWidget {
  const PantallaAhorros({super.key});

  @override
  ConsumerState<PantallaAhorros> createState() => _PantallaAhorrosState();
}

class _PantallaAhorrosState extends ConsumerState<PantallaAhorros> {
  bool _arrastrando = false;
  bool _leyendo = false;

  void _refrescar() {
    ref.invalidate(ahorrosProvider);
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
    if (mounted) avisar(context, 'Solo se aceptan imágenes (jpg, jpeg, png).');
  }

  Future<void> _subir(ArchivoSubido archivo) async {
    setState(() => _leyendo = true);
    VistaCaptura? vista;
    try {
      vista = await ref.read(repositorioProvider).leerCapturaAhorro(archivo);
    } catch (e) {
      if (mounted) avisar(context, ApiError.desde(e).causa);
    } finally {
      if (mounted) setState(() => _leyendo = false);
    }
    if (vista == null || !mounted) return;
    final decision = await showDialog<_Decision>(
      context: context,
      barrierDismissible: false,
      builder: (_) => _Confirmar(vista: vista!),
    );
    if (decision == null || !decision.guardar || !mounted) return;
    try {
      await ref.read(repositorioProvider).confirmarCapturaAhorro(archivo, crearCuota: decision.crearCuota, cuotasFaltan: decision.cuotas);
      _refrescar();
      if (mounted) avisar(context, 'Captura guardada.');
    } catch (e) {
      if (mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  Future<void> _manual() async {
    final hoy = DateTime.now();
    final fecha = TextEditingController(text: fechaApi(hoy));
    final saldo = TextEditingController();
    final nota = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Saldo manual'),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          TextField(controller: fecha, decoration: const InputDecoration(labelText: 'Fecha (AAAA-MM-DD)')),
          TextField(controller: saldo, decoration: const InputDecoration(labelText: 'Saldo'), keyboardType: TextInputType.number),
          TextField(controller: nota, decoration: const InputDecoration(labelText: 'Nota')),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancelar')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Guardar')),
        ],
      ),
    );
    final monto = num.tryParse(saldo.text.replaceAll('.', '').replaceAll(',', ''));
    final f = fecha.text.trim();
    final notaTexto = nota.text;
    fecha.dispose();
    saldo.dispose();
    nota.dispose();
    if (ok != true || monto == null || !mounted) return;
    try {
      await ref.read(repositorioProvider).saldoManualAhorro(fecha: f, saldo: monto, nota: notaTexto);
    } catch (e) {
      if (mounted) avisar(context, ApiError.desde(e).causa);
      return;
    }
    _refrescar();
  }

  @override
  Widget build(BuildContext context) {
    final datos = ref.watch(ahorrosProvider);
    return Scaffold(
      appBar: appBarSeccion(context, 'Ahorros', actions: [
        IconButton(tooltip: 'Saldo manual', onPressed: _manual, icon: const FaIcon(FontAwesomeIcons.pen, size: 16)),
        IconButton(tooltip: 'Subir captura', onPressed: _leyendo ? null : _elegir, icon: const FaIcon(FontAwesomeIcons.fileArrowUp, size: 18)),
      ]),
      body: DropTarget(
        onEnter: (_) => setState(() => _arrastrando = true),
        onLeave: () => setState(() => _arrastrando = false),
        onDrop: _soltaron,
        child: Stack(children: [
          ContenidoCentrado(
            child: datos.when(
              loading: () => const CargandoVista(),
              error: (e, _) => ErrorVista(error: e, onReintentar: () => ref.invalidate(ahorrosProvider)),
              data: (a) => RefreshIndicator(
                onRefresh: () async => ref.refresh(ahorrosProvider.future),
                child: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 32), physics: const AlwaysScrollableScrollPhysics(), children: [
                  if (_leyendo) const LinearProgressIndicator(),
                  LayoutBuilder(builder: (context, c) {
                    final ancho = c.maxWidth >= 560 ? (c.maxWidth - 12) / 2 : c.maxWidth;
                    final saldo = a.sinDatos || a.saldo == null ? 'Sin datos' : clp(a.saldo!);
                    final variacion = a.variacion == null ? 'Sin datos' : clp(a.variacion!);
                    return Wrap(spacing: 12, runSpacing: 12, children: [
                      SizedBox(width: ancho, child: DatoGrande(etiqueta: 'Saldo', valor: saldo, icono: FontAwesomeIcons.piggyBank, color: colorIngreso(context))),
                      SizedBox(width: ancho, child: DatoGrande(etiqueta: 'Variación del mes', valor: variacion, icono: FontAwesomeIcons.arrowTrendUp)),
                    ]);
                  }),
                  if (a.historialDesde != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 12, bottom: 4),
                      child: Text('Historial desde ${fechaCL(a.historialDesde!)}', style: Theme.of(context).textTheme.bodySmall),
                    ),
                  SizedBox(height: 160, child: a.historial.isEmpty ? const Center(child: Text('Sin datos')) : _Grafico(puntos: a.historial)),
                  const TituloSeccion('Capturas'),
                  if (a.capturas.isEmpty) const Text('Todavía no hay capturas.'),
                  for (final cap in a.capturas) _Captura(captura: cap),
                ]),
              ),
            ),
          ),
          if (_arrastrando)
            const Positioned.fill(child: ColoredBox(color: Color(0x331565C0), child: Center(child: Text('Suelta la captura')))),
        ]),
      ),
    );
  }
}

class _Decision {
  const _Decision({required this.guardar, this.crearCuota = false, this.cuotas});
  final bool guardar;
  final bool crearCuota;
  final int? cuotas;
}

class _Confirmar extends StatefulWidget {
  const _Confirmar({required this.vista});
  final VistaCaptura vista;
  @override
  State<_Confirmar> createState() => _ConfirmarState();
}

class _ConfirmarState extends State<_Confirmar> {
  late bool _crear = widget.vista.cuotaNueva;
  final _cuotas = TextEditingController(text: '1');

  @override
  void dispose() {
    _cuotas.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final v = widget.vista;
    return AlertDialog(
      title: const Text('Confirmar captura'),
      content: SizedBox(
        width: 420,
        child: ListView(shrinkWrap: true, children: [
          Text(v.tipo == 'reserva' ? 'Saldo de la reserva ${v.saldoReserva == null ? '' : clp(v.saldoReserva!)}' : '${v.filas.length} fila(s)'),
          if (v.inseguras > 0) Text('${v.inseguras} quedan en espera para /pendientes.', style: Theme.of(context).textTheme.bodySmall),
          for (final f in v.filas.where((x) => !x.duplicada).take(8))
            ListTile(
              dense: true,
              title: Text(f.nombre.isEmpty ? 'Sin nombre' : f.nombre),
              subtitle: Text('${f.etiqueta ?? ''}${f.segura ? '' : ' · para confirmar'}'),
              trailing: f.monto == null ? null : Text(clp(f.monto!)),
            ),
          if (v.cuotaNueva) ...[
            SwitchListTile(contentPadding: EdgeInsets.zero, title: const Text('Crear pago por partes de Mercado Pago'), value: _crear, onChanged: (x) => setState(() => _crear = x)),
            if (_crear) TextField(controller: _cuotas, decoration: const InputDecoration(labelText: 'Cuotas que faltan, contando este pago'), keyboardType: TextInputType.number),
          ],
        ]),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context, const _Decision(guardar: false)), child: const Text('Cancelar')),
        FilledButton(
          onPressed: () => Navigator.pop(context, _Decision(guardar: true, crearCuota: _crear, cuotas: int.tryParse(_cuotas.text))),
          child: const Text('Guardar'),
        ),
      ],
    );
  }
}

class _Grafico extends StatelessWidget {
  const _Grafico({required this.puntos});
  final List<PuntoAhorro> puntos;
  @override
  Widget build(BuildContext context) {
    final color = Theme.of(context).colorScheme.primary;
    return CustomPaint(painter: _Linea(puntos.map((p) => p.saldo.toDouble()).toList(), color), child: const SizedBox.expand());
  }
}

class _Linea extends CustomPainter {
  _Linea(this.valores, this.color);
  final List<double> valores;
  final Color color;
  @override
  void paint(Canvas canvas, Size size) {
    if (valores.isEmpty) return;
    final min = valores.reduce((a, b) => a < b ? a : b);
    final max = valores.reduce((a, b) => a > b ? a : b);
    final alto = (max - min).abs() < 1 ? 1.0 : max - min;
    final paint = Paint()
      ..color = color
      ..strokeWidth = 2
      ..style = PaintingStyle.stroke;
    final path = Path();
    for (var i = 0; i < valores.length; i++) {
      final x = valores.length == 1 ? size.width / 2 : i / (valores.length - 1) * size.width;
      final y = size.height - ((valores[i] - min) / alto) * (size.height - 8) - 4;
      if (i == 0) {
        path.moveTo(x, y);
      } else {
        path.lineTo(x, y);
      }
    }
    canvas.drawPath(path, paint);
  }

  @override
  bool shouldRepaint(covariant _Linea old) => old.valores != valores;
}

class _Captura extends ConsumerWidget {
  const _Captura({required this.captura});
  final CapturaAhorro captura;
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return ListTile(
      leading: const FaIcon(FontAwesomeIcons.image, size: 16),
      title: Text(captura.tipo == 'reserva' ? 'Reserva' : 'Movimientos'),
      subtitle: Text(fechaCL(captura.fecha)),
      onTap: () async {
        try {
          final bytes = await ref.read(repositorioProvider).bytesCaptura(captura.cuentaId, captura.id);
          if (!context.mounted) return;
          await showDialog<void>(
            context: context,
            builder: (ctx) => AlertDialog(
              content: InteractiveViewer(child: Image.memory(bytes is Uint8List ? bytes : Uint8List.fromList(bytes))),
              actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Cerrar'))],
            ),
          );
        } catch (e) {
          if (context.mounted) avisar(context, ApiError.desde(e).causa);
        }
      },
    );
  }
}
