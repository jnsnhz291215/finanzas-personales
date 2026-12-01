import 'dart:async';

import 'package:file_picker/file_picker.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../api/modelos.dart';
import '../estado/proveedores.dart';
import '../formato.dart';
import '../tema.dart';
import '../ui/shell.dart';
import 'revisar_en_espera.dart';
import '../ui/zona_arrastre.dart';
import '../ui/widgets.dart';

const _extensiones = ['pdf', 'jpg', 'jpeg', 'png'];
const _maxArchivos = 30;

/// Un archivo que se está subiendo: pendiente, subiendo (con su avance), recibido por el servidor o con error.
class _Subida {
  _Subida(this.archivo);

  final ArchivoSubido archivo;
  String estado = 'pendiente';
  double avance = 0;
  String? error;
}

/// Carga de archivos y texto en formato chat: abajo se sube; arriba están las cargas como burbujas (lo que subiste y la respuesta del sistema). Primero se suben
/// y guardan TODOS los archivos (con su progreso, uno por uno) y solo cuando todos están recibidos empieza el análisis, en el servidor y en segundo plano: cerrar la página
/// después de «todos recibidos» no corta nada. El resultado queda en «Revisar en espera» y llega un aviso por Telegram.
class PantallaCarga extends ConsumerStatefulWidget {
  const PantallaCarga({super.key});

  @override
  ConsumerState<PantallaCarga> createState() => _PantallaCargaState();
}

class _PantallaCargaState extends ConsumerState<PantallaCarga> {
  final _texto = TextEditingController();
  final _scroll = ScrollController();
  final List<ArchivoSubido> _adjuntos = [];
  Timer? _reloj;
  bool _subiendo = false;
  Object? _error;
  int _vistas = 0;

  // La subida en curso: la carga abierta en el servidor y el estado de cada archivo
  int? _cargaAbierta;
  List<_Subida> _subidas = [];

  @override
  void initState() {
    super.initState();
    // Mientras algo se analiza, se refresca cada 3 segundos
    _reloj = Timer.periodic(const Duration(seconds: 3), (_) {
      final cargas = ref.read(cargasProvider).value;
      if (cargas != null && cargas.any((c) => c.analizando)) ref.invalidate(cargasProvider);
    });
  }

  @override
  void dispose() {
    _reloj?.cancel();
    _texto.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _elegirArchivos() async {
    try {
      final r = await FilePicker.platform.pickFiles(allowMultiple: true, type: FileType.custom, allowedExtensions: _extensiones, withData: true);
      if (r == null) return;
      setState(() {
        for (final f in r.files) {
          if (f.bytes != null) _adjuntos.add(ArchivoSubido(nombre: f.name, bytes: f.bytes!));
        }
        _limitar();
      });
    } catch (e) {
      setState(() => _error = e);
    }
  }

  /// Los archivos que se soltaron en cualquier parte de la pantalla (web: eventos del navegador; escritorio: desktop_drop)
  Future<void> _soltaron(List<ArchivoArrastrado> archivos, int rechazados) async {
    if (!mounted) return;
    setState(() {
      _adjuntos.addAll([for (final a in archivos) ArchivoSubido(nombre: a.nombre, bytes: a.bytes)]);
      if (rechazados > 0) _error = const ApiError(paso: 'cargas', causa: 'Solo se aceptan PDF e imágenes (jpg, jpeg, png).');
      _limitar();
    });
  }

  /// Hasta 30 archivos por carga (el resto no se agrega) y 15 MB cada uno.
  void _limitar() {
    _adjuntos.removeWhere((a) => a.bytes.length > 15 * 1024 * 1024);
    if (_adjuntos.length > _maxArchivos) {
      _adjuntos.removeRange(_maxArchivos, _adjuntos.length);
      _error = const ApiError(paso: 'cargas', causa: 'Máximo 30 archivos por carga (hasta 15 MB cada uno): dejé los primeros 30.');
    }
  }

  /// Fase 1: se abre la carga y se sube cada archivo, con su progreso. Fase 2: solo si todos quedaron recibidos, empieza el análisis en el servidor.
  /// Si un archivo falla (se cortó la red, por ejemplo), los demás siguen y se puede reintentar sin volver a mandar los que ya llegaron.
  Future<void> _enviar() async {
    if (_subiendo || (_adjuntos.isEmpty && _texto.text.trim().isEmpty && _subidas.isEmpty)) return;
    setState(() {
      _subiendo = true;
      _error = null;
      if (_subidas.isEmpty) _subidas = [for (final a in _adjuntos) _Subida(a)];
      for (final s in _subidas.where((s) => s.estado == 'error')) {
        s.estado = 'pendiente';
        s.error = null;
      }
    });
    final repo = ref.read(repositorioProvider);
    try {
      _cargaAbierta ??= await repo.abrirCarga(texto: _texto.text);
      ref.invalidate(cargasProvider);
      for (final s in _subidas.where((s) => s.estado != 'recibido')) {
        if (!mounted) return;
        setState(() {
          s.estado = 'subiendo';
          s.avance = 0;
        });
        try {
          await repo.subirArchivoACarga(_cargaAbierta!, s.archivo, alProgreso: (enviados, total) {
            if (mounted && total > 0) setState(() => s.avance = enviados / total);
          });
          if (mounted) setState(() => s.estado = 'recibido');
        } catch (e) {
          if (mounted) {
            setState(() {
              s.estado = 'error';
              s.error = ApiError.desde(e).causa;
            });
          }
        }
      }
      if (_subidas.every((s) => s.estado == 'recibido')) await _iniciar();
    } catch (e) {
      _error = e;
    } finally {
      if (mounted) setState(() => _subiendo = false);
    }
  }

  /// «Todos recibidos»: empieza el análisis en el servidor. Desde aquí cerrar la página no corta nada.
  Future<void> _iniciar() async {
    final id = _cargaAbierta;
    if (id == null) return;
    await ref.read(repositorioProvider).iniciarCarga(id);
    _texto.clear();
    _adjuntos.clear();
    _subidas = [];
    _cargaAbierta = null;
    ref.invalidate(cargasProvider);
  }

  /// Algunos archivos no subieron: se deja de lado lo que falló y se analiza lo que sí llegó.
  Future<void> _iniciarConLosRecibidos() async {
    setState(() {
      _subidas.removeWhere((s) => s.estado != 'recibido');
      _error = null;
    });
    try {
      if (_subidas.isEmpty && _cargaAbierta != null) {
        await ref.read(repositorioProvider).cancelarCarga(_cargaAbierta!);
        _subidas = [];
        _cargaAbierta = null;
        _adjuntos.clear();
        ref.invalidate(cargasProvider);
        return;
      }
      await _iniciar();
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _reanalizar(Carga c) async {
    try {
      await ref.read(repositorioProvider).reanalizarCarga(c.id);
      ref.invalidate(cargasProvider);
      ref.invalidate(enEsperaProvider);
    } catch (e) {
      if (mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  Future<void> _elegirCuenta(Carga c, int cuentaId) async {
    try {
      final n = await ref.read(repositorioProvider).asignarCuentaACarga(c.id, cuentaId);
      ref.invalidate(cargasProvider);
      ref.invalidate(enEsperaProvider);
      if (mounted) avisar(context, 'Listo: puse la cuenta a $n movimiento${n == 1 ? '' : 's'}.');
    } catch (e) {
      if (mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  Future<void> _cancelar(Carga c) async {
    try {
      await ref.read(repositorioProvider).cancelarCarga(c.id);
      ref.invalidate(cargasProvider);
    } catch (e) {
      if (mounted) avisar(context, ApiError.desde(e).causa);
    }
  }

  void _bajar(int cantidad) {
    if (cantidad == _vistas) return;
    _vistas = cantidad;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
    });
  }

  @override
  Widget build(BuildContext context) {
    final cargas = ref.watch(cargasProvider);
    final lista = cargas.value;

    Widget historial;
    if (lista == null) {
      historial = cargas.hasError
          ? ErrorVista(error: cargas.error!, onReintentar: () => ref.invalidate(cargasProvider))
          : const CargandoVista();
    } else if (lista.isEmpty) {
      historial = const VacioVista(
        icono: FontAwesomeIcons.fileArrowUp,
        texto: 'Sube cartolas (PDF o imagen) y, si quieres, escribe de qué cuenta son, por ejemplo «credito 8263».\nLas reviso aquí y las resuelves en Telegram.',
      );
    } else {
      // De la más antigua a la más nueva: lo último queda abajo, junto al campo de texto
      final orden = lista.reversed.toList();
      _bajar(orden.length * 10 + orden.where((c) => c.analizando).length);
      historial = ListView(
        controller: _scroll,
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
        children: [for (final c in orden) _Conversacion(carga: c, alCancelar: () => _cancelar(c), alReanalizar: () => _reanalizar(c), alElegirCuenta: (id) => _elegirCuenta(c, id))],
      );
    }

    return Scaffold(
      appBar: appBarSeccion(context, 'Carga', actions: [
        IconButton(
          tooltip: 'Revisar en espera',
          onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const PantallaRevisarEnEspera(), fullscreenDialog: true)),
          icon: const FaIcon(FontAwesomeIcons.tableList, size: 18),
        ),
      ]),
      body: ZonaArrastre(
        extensiones: _extensiones,
        alSoltar: _soltaron,
        texto: 'Suelta aquí los archivos',
        child: ContenidoCentrado(
          child: Column(children: [
            Expanded(child: historial),
            const Divider(height: 1),
            _Compositor(
              texto: _texto,
              adjuntos: _adjuntos,
              subidas: _subidas,
              subiendo: _subiendo,
              error: _error,
              alAdjuntar: _elegirArchivos,
              alQuitar: (a) => setState(() => _adjuntos.remove(a)),
              alEnviar: _enviar,
              alIniciarConLosRecibidos: _iniciarConLosRecibidos,
            ),
          ]),
        ),
      ),
    );
  }
}

class _Compositor extends StatelessWidget {
  const _Compositor({
    required this.texto,
    required this.adjuntos,
    required this.subidas,
    required this.subiendo,
    required this.error,
    required this.alAdjuntar,
    required this.alQuitar,
    required this.alEnviar,
    required this.alIniciarConLosRecibidos,
  });

  final TextEditingController texto;
  final List<ArchivoSubido> adjuntos;

  /// La subida en curso, archivo por archivo (vacía si no se está subiendo nada).
  final List<_Subida> subidas;
  final bool subiendo;
  final Object? error;
  final VoidCallback alAdjuntar;
  final ValueChanged<ArchivoSubido> alQuitar;
  final VoidCallback alEnviar;
  final VoidCallback alIniciarConLosRecibidos;

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (error != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: ErrorBanner(error: ApiError.desde(error!))),
          if (subidas.isNotEmpty) ...[
            // Fase 1: el progreso de cada archivo (subiendo, recibido, error)
            ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 220),
              child: SingleChildScrollView(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  for (final s in subidas)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 4),
                      child: Row(children: [
                        switch (s.estado) {
                          'recibido' => FaIcon(FontAwesomeIcons.circleCheck, size: 13, color: colorIngreso(context)),
                          'error' => FaIcon(FontAwesomeIcons.circleExclamation, size: 13, color: tema.colorScheme.error),
                          'subiendo' => const SizedBox(width: 13, height: 13, child: CircularProgressIndicator(strokeWidth: 2)),
                          _ => const FaIcon(FontAwesomeIcons.clock, size: 13),
                        },
                        const SizedBox(width: 8),
                        Expanded(
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Text(s.archivo.nombre, overflow: TextOverflow.ellipsis, style: tema.textTheme.bodySmall),
                            if (s.estado == 'subiendo') LinearProgressIndicator(value: s.avance, minHeight: 3),
                            if (s.estado == 'error') Text(s.error ?? 'No se pudo subir', style: TextStyle(fontSize: 12, color: tema.colorScheme.error)),
                          ]),
                        ),
                        const SizedBox(width: 8),
                        Text(
                          switch (s.estado) { 'recibido' => 'Recibido', 'subiendo' => 'Subiendo ${(s.avance * 100).round()}%', 'error' => 'Error', _ => 'En espera' },
                          style: tema.textTheme.bodySmall,
                        ),
                      ]),
                    ),
                ]),
              ),
            ),
            Padding(
              padding: const EdgeInsets.only(bottom: 8, top: 4),
              child: subidas.any((s) => s.estado == 'error') && !subiendo
                  ? Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                      Text('No se analiza nada hasta que lleguen todos.', style: tema.textTheme.bodySmall),
                      FilledButton.tonalIcon(onPressed: alEnviar, icon: const FaIcon(FontAwesomeIcons.rotateRight, size: 13), label: const Text('Reintentar los que fallaron')),
                      TextButton(onPressed: alIniciarConLosRecibidos, child: const Text('Seguir solo con los recibidos')),
                    ])
                  : Text(
                      subiendo
                          ? 'Subiendo ${subidas.where((s) => s.estado == 'recibido').length} de ${subidas.length}. Cuando lleguen todos empieza el análisis en el servidor: puedes cerrar la página después.'
                          : 'Listo para subir.',
                      style: tema.textTheme.bodySmall,
                    ),
            ),
          ] else if (adjuntos.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Wrap(spacing: 6, runSpacing: 6, children: [
                for (final a in adjuntos)
                  InputChip(
                    avatar: const FaIcon(FontAwesomeIcons.file, size: 13),
                    label: Text(a.nombre, overflow: TextOverflow.ellipsis),
                    onDeleted: () => alQuitar(a),
                  ),
              ]),
            ),
          Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
            IconButton(tooltip: 'Adjuntar archivos', onPressed: (subiendo || subidas.isNotEmpty) ? null : alAdjuntar, icon: const FaIcon(FontAwesomeIcons.paperclip, size: 18)),
            Expanded(
              child: TextField(
                controller: texto,
                minLines: 1,
                maxLines: 4,
                maxLength: 500,
                decoration: const InputDecoration(hintText: 'Texto opcional: «debito falabella», «credito 8263»', counterText: ''),
                onSubmitted: (_) => alEnviar(),
              ),
            ),
            const SizedBox(width: 4),
            IconButton.filled(
              tooltip: 'Subir',
              onPressed: subiendo ? null : alEnviar,
              icon: subiendo
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                  : const FaIcon(FontAwesomeIcons.paperPlane, size: 16),
            ),
          ]),
          Text(
            'PDF o imágenes, hasta 30 archivos de 15 MB. Primero se suben todos y después se analizan en el servidor. En escritorio puedes arrastrarlos aquí.',
            style: tema.textTheme.bodySmall,
          ),
        ]),
      ),
    );
  }
}

/// Lo que subiste (a la derecha) y la respuesta del sistema (a la izquierda)
class _Conversacion extends ConsumerWidget {
  const _Conversacion({required this.carga, required this.alCancelar, required this.alReanalizar, required this.alElegirCuenta});

  final Carga carga;
  final VoidCallback alCancelar;
  final VoidCallback alReanalizar;
  final ValueChanged<int> alElegirCuenta;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tema = Theme.of(context);
    final c = carga;
    final hora = '${fechaCLDe(c.creada)} ${c.creada.hour.toString().padLeft(2, '0')}:${c.creada.minute.toString().padLeft(2, '0')}';

    return Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Column(children: [
        // Lo que subiste
        _Burbuja(
          derecha: true,
          color: tema.colorScheme.primaryContainer,
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            for (final a in c.archivos)
              Padding(
                padding: const EdgeInsets.only(bottom: 2),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  const FaIcon(FontAwesomeIcons.file, size: 13),
                  const SizedBox(width: 6),
                  Flexible(child: Text(a.nombre)),
                ]),
              ),
            if (c.texto != null) Text('«${c.texto}»'),
            Text(hora, style: tema.textTheme.bodySmall),
          ]),
        ),
        const SizedBox(height: 6),
        // La respuesta del sistema
        _Burbuja(
          derecha: false,
          color: tema.colorScheme.surfaceContainerHighest,
          child: _Respuesta(carga: c, alCancelar: alCancelar, alReanalizar: alReanalizar, alElegirCuenta: alElegirCuenta),
        ),
      ]),
    );
  }
}

class _Burbuja extends StatelessWidget {
  const _Burbuja({required this.derecha, required this.color, required this.child});

  final bool derecha;
  final Color color;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Align(
      alignment: derecha ? Alignment.centerRight : Alignment.centerLeft,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * 0.85 > 560 ? 560 : MediaQuery.sizeOf(context).width * 0.85),
        child: Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(14)),
          child: child,
        ),
      ),
    );
  }
}

class _Respuesta extends ConsumerWidget {
  const _Respuesta({required this.carga, required this.alCancelar, required this.alReanalizar, required this.alElegirCuenta});

  final Carga carga;
  final VoidCallback alCancelar;
  final VoidCallback alReanalizar;
  final ValueChanged<int> alElegirCuenta;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tema = Theme.of(context);
    final c = carga;
    final fallidos = c.archivos.where((a) => a.fallo).toList();

    Widget estado;
    switch (c.estado) {
      case 'subiendo' || 'en_cola' || 'analizando':
        // El análisis corre en el servidor: se puede cerrar la página y el resultado queda en «Revisar en espera» (y llega el aviso por Telegram)
        final hechos = c.archivos.where((a) => !['recibido', 'analizando'].contains(a.estado)).length;
        estado = Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(mainAxisSize: MainAxisSize.min, children: [
            const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
            const SizedBox(width: 10),
            Flexible(
              child: Text(switch (c.estado) {
                'subiendo' => 'Subiendo archivos: ${c.archivos.length} recibidos hasta ahora.',
                'en_cola' => 'Todos recibidos. Esperando su turno para analizarse en el servidor...',
                _ => 'Analizando en el servidor: $hechos de ${c.archivos.length} archivos.',
              }),
            ),
            const SizedBox(width: 8),
            TextButton(onPressed: alCancelar, child: const Text('Cancelar')),
          ]),
          if (c.estado != 'subiendo')
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text('Puedes cerrar la página: te aviso por Telegram y el resultado queda en «Revisar en espera».', style: tema.textTheme.bodySmall),
            ),
          // El estado de cada archivo
          for (final a in c.archivos)
            Padding(
              padding: const EdgeInsets.only(top: 3),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                switch (a.estado) {
                  'ok' => FaIcon(FontAwesomeIcons.circleCheck, size: 12, color: colorIngreso(context)),
                  'recibido' => const FaIcon(FontAwesomeIcons.clock, size: 12),
                  'analizando' => const SizedBox(width: 12, height: 12, child: CircularProgressIndicator(strokeWidth: 2)),
                  _ => FaIcon(FontAwesomeIcons.circleExclamation, size: 12, color: tema.colorScheme.error),
                },
                const SizedBox(width: 6),
                Flexible(child: Text('${a.nombre} · ${_etiquetaArchivo(a.estado)}', style: tema.textTheme.bodySmall)),
              ]),
            ),
        ]);
      case 'error':
        estado = Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            FaIcon(FontAwesomeIcons.circleExclamation, size: 15, color: tema.colorScheme.error),
            const SizedBox(width: 8),
            Text('No pude analizar la carga', style: TextStyle(fontWeight: FontWeight.w700, color: tema.colorScheme.error)),
          ]),
          Text('${c.errorPaso ?? 'analizar'}: ${c.errorCausa ?? 'sin detalle'}'),
        ]);
      case 'cancelada':
        estado = const Row(mainAxisSize: MainAxisSize.min, children: [FaIcon(FontAwesomeIcons.ban, size: 14), SizedBox(width: 8), Text('Carga cancelada')]);
      case 'terminada':
        final ok = (c.porEstado['aceptado'] ?? 0) + (c.porEstado['editado'] ?? 0);
        estado = Row(mainAxisSize: MainAxisSize.min, children: [
          const FaIcon(FontAwesomeIcons.circleCheck, size: 15),
          const SizedBox(width: 8),
          Flexible(child: Text(c.movimientos == 0 ? 'Carga terminada: no encontré movimientos nuevos.' : 'Carga terminada: $ok aceptados, ${c.porEstado['descartado'] ?? 0} descartados.')),
        ]);
      default:
        final extras = [
          if (c.duplicados > 0) '${c.duplicados} posible${c.duplicados == 1 ? '' : 's'} duplicado${c.duplicados == 1 ? '' : 's'}',
          if (c.sinVencer > 0) '${c.sinVencer} de cartola sin vencer',
        ];
        estado = Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            const FaIcon(FontAwesomeIcons.listCheck, size: 15),
            const SizedBox(width: 8),
            Flexible(
              child: Text(
                'Carga lista: ${c.movimientos} movimiento${c.movimientos == 1 ? '' : 's'}${extras.isEmpty ? '' : ', ${extras.join(', ')}'}',
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
          ]),
          const SizedBox(height: 6),
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Padding(padding: EdgeInsets.only(top: 3), child: FaIcon(FontAwesomeIcons.paperPlane, size: 12)),
            const SizedBox(width: 8),
            Expanded(child: Text('Resuélvelos en Telegram con /pendientes', style: tema.textTheme.bodySmall)),
          ]),
        ]);
    }

    final pregunta = c.preguntaCuenta;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      estado,
      if (!c.analizando)
        for (final a in fallidos)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text('${a.paso ?? 'analizar'} · ${a.nombre}: ${a.causa ?? 'no se pudo leer'}', style: TextStyle(color: tema.colorScheme.error, fontSize: 13)),
          ),
      // El texto de la carga no calzó con una sola cuenta: se elige UNA vez para toda la carga
      if (pregunta != null && c.estado == 'en_espera')
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(
              pregunta.estado == 'ambigua'
                  ? '«${pregunta.texto}» calza con más de una cuenta. ¿De cuál son los movimientos que quedaron sin cuenta?'
                  : 'No encontré ninguna cuenta que calce con «${pregunta.texto}». ¿De cuál son los movimientos que quedaron sin cuenta?',
              style: tema.textTheme.bodyMedium,
            ),
            const SizedBox(height: 6),
            Wrap(spacing: 6, runSpacing: 6, children: [
              for (final cuenta in pregunta.candidatos.isNotEmpty
                  ? pregunta.candidatos
                  : [for (final x in ref.watch(cuentasProvider).value ?? const <Cuenta>[]) (id: x.id, nombre: x.etiqueta)])
                ActionChip(label: Text(cuenta.nombre), onPressed: () => alElegirCuenta(cuenta.id)),
            ]),
          ]),
        ),
      if (c.reanalizable && ['en_espera', 'terminada', 'error'].contains(c.estado))
        Padding(
          padding: const EdgeInsets.only(top: 6),
          child: TextButton.icon(
            onPressed: alReanalizar,
            icon: const FaIcon(FontAwesomeIcons.rotateRight, size: 13),
            label: const Text('Reanalizar'),
          ),
        ),
      if (c.movimientos > 0 && c.estado != 'analizando' && c.estado != 'cancelada') _Movimientos(cargaId: c.id, cantidad: c.movimientos),
    ]);
  }
}

/// Los movimientos en espera de una carga, solo lectura (se carga el detalle al abrirlo)
class _Movimientos extends ConsumerStatefulWidget {
  const _Movimientos({required this.cargaId, required this.cantidad});

  final int cargaId;
  final int cantidad;

  @override
  ConsumerState<_Movimientos> createState() => _MovimientosState();
}

class _MovimientosState extends ConsumerState<_Movimientos> {
  bool _abierto = false;

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      TextButton.icon(
        onPressed: () => setState(() => _abierto = !_abierto),
        icon: FaIcon(_abierto ? FontAwesomeIcons.chevronUp : FontAwesomeIcons.chevronDown, size: 12),
        label: Text(_abierto ? 'Ocultar movimientos' : 'Ver los ${widget.cantidad} movimientos'),
      ),
      if (_abierto)
        ref.watch(cargaDetalleProvider(widget.cargaId)).when(
              loading: () => const Padding(padding: EdgeInsets.all(8), child: LinearProgressIndicator()),
              error: (e, _) => ErrorBanner(error: ApiError.desde(e)),
              data: (c) => Column(children: [
                for (final m in c.lista ?? const <MovimientoEspera>[])
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(m.descripcion, maxLines: 2, overflow: TextOverflow.ellipsis),
                          Text(
                            [
                              fechaCL(m.fecha),
                              '${m.tipo == 'abono' ? '+' : '-'}${clp(m.monto)}',
                              if (m.categoria != null) m.categoria!,
                              if (m.cuenta != null) m.cuenta!,
                              if (m.cuota != null) 'cuota ${m.cuota}',
                            ].join(' · '),
                            style: tema.textTheme.bodySmall,
                          ),
                          if (m.motivo != null)
                            Text(m.motivo!, style: TextStyle(fontSize: 12, fontStyle: FontStyle.italic, color: tema.colorScheme.tertiary)),
                        ]),
                      ),
                      const SizedBox(width: 8),
                      Chip(label: Text(_etiquetaEstado(m.estado)), visualDensity: VisualDensity.compact),
                    ]),
                  ),
              ]),
            ),
    ]);
  }
}

String _etiquetaArchivo(String e) => switch (e) {
      'recibido' => 'recibido, esperando su turno',
      'analizando' => 'analizando',
      'ok' => 'listo',
      'repetido' => 'idéntico a otro de la carga',
      'ya_importada' => 'idéntico a una cartola ya importada',
      'escaneado' => 'escaneado, sin texto',
      'no_reconocido' => 'formato desconocido',
      _ => 'no se pudo leer',
    };

String _etiquetaEstado(String e) => switch (e) {
      'aceptado' => 'Aceptado',
      'descartado' => 'Descartado',
      'editado' => 'Editado',
      _ => 'En espera',
    };
