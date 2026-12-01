import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../estado/proveedores.dart';
import '../formato.dart';
import '../ui/widgets.dart';

/// Formulario simple para crear un movimiento: monto, tipo, categoría, descripción y fecha (más la cuenta, que la API exige).
class FormularioMovimiento extends ConsumerStatefulWidget {
  const FormularioMovimiento({super.key});

  @override
  ConsumerState<FormularioMovimiento> createState() => _EstadoFormulario();
}

class _EstadoFormulario extends ConsumerState<FormularioMovimiento> {
  final _clave = GlobalKey<FormState>();
  final _monto = TextEditingController();
  final _descripcion = TextEditingController();
  final _cuentaManual = TextEditingController();
  String _tipo = 'cargo';
  int? _categoriaId; // null = automática (las reglas de siempre)
  int? _cuentaId;
  DateTime _fecha = DateTime.now();
  bool _guardando = false;
  ApiError? _error;

  @override
  void dispose() {
    _monto.dispose();
    _descripcion.dispose();
    _cuentaManual.dispose();
    super.dispose();
  }

  Future<void> _elegirFecha() async {
    final f = await showDatePicker(
      context: context,
      initialDate: _fecha,
      firstDate: DateTime(2000),
      lastDate: DateTime.now().add(const Duration(days: 1)),
      locale: const Locale('es', 'CL'),
    );
    if (f != null) setState(() => _fecha = f);
  }

  Future<void> _guardar(bool hayCuentas) async {
    if (!_clave.currentState!.validate()) return;
    final cuentaId = hayCuentas ? _cuentaId : int.tryParse(_cuentaManual.text.trim());
    setState(() {
      _guardando = true;
      _error = null;
    });
    try {
      await ref.read(repositorioProvider).crearMovimiento(
            cuentaId: cuentaId!,
            monto: montoDeTexto(_monto.text)!,
            tipo: _tipo,
            descripcion: _descripcion.text.trim(),
            fecha: _fecha,
            categoriaId: _categoriaId,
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
    final categorias = ref.watch(categoriasProvider);
    final cuentas = ref.watch(cuentasProvider);
    final lista = cuentas.value ?? const [];
    final hayCuentas = lista.isNotEmpty;

    return AlertDialog(
      title: const Text('Nuevo movimiento'),
      content: SizedBox(
        width: 440,
        child: SingleChildScrollView(
          child: Form(
            key: _clave,
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              SegmentedButton<String>(
                segments: const [
                  ButtonSegment(value: 'cargo', label: Text('Gasto'), icon: FaIcon(FontAwesomeIcons.arrowUp, size: 14)),
                  ButtonSegment(value: 'abono', label: Text('Ingreso'), icon: FaIcon(FontAwesomeIcons.arrowDown, size: 14)),
                ],
                selected: {_tipo},
                onSelectionChanged: (s) => setState(() => _tipo = s.first),
              ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _monto,
                keyboardType: TextInputType.number,
                inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[\d.]'))],
                decoration: const InputDecoration(labelText: 'Monto', prefixText: r'$ '),
                validator: (v) => montoDeTexto(v ?? '') == null ? 'Escribe un monto mayor que 0' : null,
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _descripcion,
                textCapitalization: TextCapitalization.sentences,
                maxLength: 255,
                decoration: const InputDecoration(labelText: 'Descripción'),
                validator: (v) => (v ?? '').trim().isEmpty ? 'Escribe una descripción' : null,
              ),
              const SizedBox(height: 4),
              DropdownButtonFormField<int?>(
                initialValue: _categoriaId,
                decoration: const InputDecoration(labelText: 'Categoría'),
                items: [
                  const DropdownMenuItem<int?>(value: null, child: Text('Automática (según las reglas)')),
                  ...?categorias.value?.map((c) => DropdownMenuItem<int?>(value: c.id, child: Text(c.nombre))),
                ],
                onChanged: (v) => setState(() => _categoriaId = v),
              ),
              const SizedBox(height: 12),
              if (hayCuentas)
                DropdownButtonFormField<int>(
                  initialValue: _cuentaId,
                  decoration: const InputDecoration(labelText: 'Cuenta'),
                  items: [for (final c in lista) DropdownMenuItem<int>(value: c.id, child: Text(c.etiqueta))],
                  onChanged: (v) => setState(() => _cuentaId = v),
                  validator: (v) => v == null ? 'Elige una cuenta' : null,
                )
              else
                TextFormField(
                  controller: _cuentaManual,
                  keyboardType: TextInputType.number,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  decoration: InputDecoration(
                    labelText: 'ID de la cuenta',
                    helperMaxLines: 3,
                    helperText: cuentas.isLoading
                        ? 'Buscando tus cuentas...'
                        : 'La API todavía no lista las cuentas: escribe el número de la cuenta (el que ves en Telegram).',
                  ),
                  validator: (v) => int.tryParse((v ?? '').trim()) == null ? 'Escribe el ID de la cuenta' : null,
                ),
              const SizedBox(height: 12),
              OutlinedButton.icon(
                onPressed: _elegirFecha,
                icon: const FaIcon(FontAwesomeIcons.calendarDays, size: 16),
                label: Text('Fecha: ${fechaCLDe(_fecha)}'),
              ),
              if (_error != null) ...[const SizedBox(height: 16), ErrorBanner(error: _error!)],
            ]),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: _guardando ? null : () => Navigator.pop(context, false), child: const Text('Cancelar')),
        FilledButton(
          onPressed: _guardando ? null : () => _guardar(hayCuentas),
          child: _guardando ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Guardar'),
        ),
      ],
    );
  }
}
