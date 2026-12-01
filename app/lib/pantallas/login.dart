import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../estado/proveedores.dart';
import '../ui/widgets.dart';

/// Login sin contraseña: se pide un código, llega por Telegram y se escribe aquí; al completar los 6 dígitos se envía solo.
class PantallaLogin extends ConsumerStatefulWidget {
  const PantallaLogin({super.key});

  @override
  ConsumerState<PantallaLogin> createState() => _EstadoLogin();
}

class _EstadoLogin extends ConsumerState<PantallaLogin> {
  final _codigo = TextEditingController();
  final _foco = FocusNode();
  bool _enviando = false;
  bool _verificando = false;
  bool _pidioCodigo = false;
  ApiError? _error;

  @override
  void dispose() {
    _codigo.dispose();
    _foco.dispose();
    super.dispose();
  }

  String get _dispositivo => kIsWeb ? 'App web' : 'App ${defaultTargetPlatform.name}';

  Future<void> _pedirCodigo() async {
    setState(() {
      _enviando = true;
      _error = null;
    });
    try {
      await ref.read(repositorioProvider).solicitarCodigo();
      if (!mounted) return;
      setState(() => _pidioCodigo = true);
      _foco.requestFocus();
    } catch (e) {
      if (mounted) setState(() => _error = ApiError.desde(e));
    } finally {
      if (mounted) setState(() => _enviando = false);
    }
  }

  Future<void> _verificar(String codigo) async {
    if (_verificando) return;
    setState(() {
      _verificando = true;
      _error = null;
    });
    try {
      final tokens = await ref.read(repositorioProvider).verificar(codigo, dispositivo: _dispositivo);
      await ref.read(authProvider.notifier).iniciar(tokens);
    } catch (e) {
      if (!mounted) return;
      _codigo.clear();
      setState(() => _error = ApiError.desde(e));
      _foco.requestFocus();
    } finally {
      if (mounted) setState(() => _verificando = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    final bloqueado = _error?.esLimite == true;
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                FaIcon(FontAwesomeIcons.wallet, size: 48, color: tema.colorScheme.primary),
                const SizedBox(height: 12),
                Text('Finanzas', style: tema.textTheme.headlineMedium, textAlign: TextAlign.center),
                const SizedBox(height: 8),
                const Text(
                  'Entra con un código de 6 dígitos que te mando por Telegram. No hay contraseña.',
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 28),
                FilledButton.icon(
                  onPressed: (_enviando || _verificando || bloqueado) ? null : _pedirCodigo,
                  icon: _enviando
                      ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                      : const FaIcon(FontAwesomeIcons.paperPlane, size: 16),
                  label: Text(_pidioCodigo ? 'Enviar otro código a Telegram' : 'Enviar código a Telegram'),
                ),
                if (_pidioCodigo) ...[
                  const SizedBox(height: 8),
                  Text('Te mandé un código por Telegram. Vale 5 minutos y se usa una sola vez.', style: tema.textTheme.bodySmall, textAlign: TextAlign.center),
                ],
                const SizedBox(height: 24),
                TextField(
                  controller: _codigo,
                  focusNode: _foco,
                  enabled: !_verificando && !bloqueado,
                  keyboardType: TextInputType.number,
                  textAlign: TextAlign.center,
                  maxLength: 6,
                  autofillHints: const [AutofillHints.oneTimeCode],
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  style: tema.textTheme.headlineMedium?.copyWith(letterSpacing: 10, fontFeatures: const [FontFeature.tabularFigures()]),
                  decoration: InputDecoration(
                    labelText: 'Código de 6 dígitos',
                    counterText: '',
                    suffixIcon: _verificando
                        ? const Padding(padding: EdgeInsets.all(12), child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)))
                        : null,
                  ),
                  // Al completar los 6 dígitos se envía solo
                  onChanged: (v) {
                    if (v.length == 6) _verificar(v);
                  },
                ),
                if (_error != null) ...[
                  const SizedBox(height: 16),
                  ErrorBanner(error: _error!),
                  if (_error!.esLimite && _error!.reintentarEnSeg != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text('Puedes volver a intentarlo en ${(_error!.reintentarEnSeg! / 60).ceil()} minuto(s).', style: tema.textTheme.bodySmall),
                    ),
                  if (_error!.esRed)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text('Conéctate a la red local o a Tailscale y vuelve a intentar.', style: tema.textTheme.bodySmall),
                    ),
                ],
              ]),
            ),
          ),
        ),
      ),
    );
  }
}
