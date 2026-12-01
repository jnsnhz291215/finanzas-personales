import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../estado/proveedores.dart';
import '../formato.dart';
import '../tema.dart';
import '../ui/shell.dart';
import '../ui/widgets.dart';

/// Solo lo que otros te deben (préstamos que hiciste). Lo que tú debes está en «Pagos por partes».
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
              const SizedBox(height: 16),
              Text('Lo que tú debes (cuotas y abonos) está en «Pagos por partes».', style: Theme.of(context).textTheme.bodySmall),
            ]),
          ),
        ),
      ),
    );
  }
}
