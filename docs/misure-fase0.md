# Misure della fase 0

Documento di lavoro: raccoglie i numeri che chiudono la fase 0 (vedi "Roadmap a fasi" in
`docs/architettura.md`). Le righe marcate **da misurare** richiedono l'app in esecuzione e non sono
ancora state rilevate.

## Dimensione del bundle (macOS, `pnpm build`, Vite 8)

Rilevata il 2026-12-14 con il submodule `vendor/aion-agent` a `c860fcd`.

| File | Dimensione | gzip |
|---|---|---|
| `index-*.js` (chunk iniziale) | 1.698 kB | 510 kB |
| `index-*.css` | 282 kB | 40 kB |

Altri chunk caricati su richiesta (grazie allo shim `next/dynamic`): `mermaid.core` ~626 kB,
`mermaid-parser` ~677 kB, `cpp` (shiki) ~785 kB, `cytoscape` ~441 kB.

Note:

- Il chunk iniziale supera la soglia di 500 kB di Vite. Contiene tra l'altro `recharts`, importato
  in modo statico da `SessionCharts` dentro chat-ui. Il bundle viene caricato da disco dalla
  WebView, quindi il costo è il parsing, non la rete: va misurato (tempo al primo rendering) prima
  di decidere se serve un budget o uno split.
- Per ridurlo senza toccare chat-ui si può rimpiazzare con un alias il modulo dei grafici di
  sessione con uno shim lazy (`ui/src/shims/`).

## RAM a riposo e durante un turno

**Da misurare** (Activity Monitor o `ps`, a app avviata con `pnpm tauri dev`/build di produzione):

| Processo | A riposo | Durante un turno |
|---|---|---|
| Shell Tauri (Rust) | | |
| WebView (WebKit WebContent) | | |
| pi (`pi --mode rpc`) | | |
| Totale | | |

## Gate Windows

**Da fare su un PC Windows** prima di chiudere la fase: stesso `pnpm tauri build`, avvio di pi,
salvataggio di una chiave nel Credential Manager (feature `windows-native` di `keyring`), un turno
in streaming, rotta `/models` ricaricata.

## Verifiche automatiche (2026-12-14)

- `pnpm exec tsc -b`: 0 errori.
- `pnpm lint`: pulito.
- `pnpm test`: 27 test (traduttore pi→chat-ui, client pi, router).
- `cargo test`: 10 test (incluso `pi_answers_get_state` contro il pi reale, portachiavi simulato).
- Controllo a mano nel browser (senza Tauri): le tre schermate si caricano, il cambio lingua
  it/en e tema chiaro/scuro funzionano; gli errori `invoke`/`transformCallback` sono attesi fuori
  dalla shell Tauri.
