# Modelli locali: hardware, catalogo, raccomandazioni, download

Implementa la parte "Modelli locali" di `architettura.md` (comandi Tauri `models_*`). Codice in
`src-tauri/src/models/`, UI in `ui/src/screens/LocalModels.tsx`.

## Pezzi

| File | Ruolo |
| --- | --- |
| `hardware.rs` | RAM, CPU, GPU/VRAM (NVIDIA via `nvidia-smi`, Apple Silicon, AMD su Linux), disco libero, idoneità al fine-tuning, build di llama-server consigliata |
| `bandwidth.json` | Banda di memoria pubblicata dai produttori, per stimare i token/s |
| `catalog.json` | Catalogo incorporato, **generato** da `build/catalog/gen_catalog.py` (dimensioni, SHA-256, revisione fissata da Hugging Face) a partire da `build/catalog/seed.json` |
| `recommend.rs` | Per ogni modello sceglie la quantizzazione, il contesto servibile e stima la velocità |
| `download.rs` | Download da Hugging Face con ripresa (`Range`), verifica SHA-256, proxy e mirror (`HF_ENDPOINT`) |

## Regole di raccomandazione

Per ogni modello, tra le quantizzazioni (dalla più piccola alla più grande) che stanno in memoria e su disco:

1. la più grande stimata ≥ 10 token/s;
2. altrimenti la più grande entro il 90% della più veloce;
3. se non si può stimare nessuna velocità: la più piccola.

Ordine: prima i modelli "adatti" (≥ 10 token/s), poi i "lenti", poi i "non adatti"; dentro ogni gruppo per `editorial_rank`.
Il contesto servito è quello del modello (max 128K), dimezzato finché la KV cache sta in memoria, minimo 16K.

La velocità è una **stima** (decodifica limitata dalla banda di memoria, efficienza 65% su GPU e 55% su CPU): va sostituita da un benchmark misurato.

## Limiti noti

- `editorial_rank` è un ordinamento editoriale, **non** un benchmark: va sostituito con le valutazioni AION.
- `tool_tested` è `false` per tutti i modelli finché non passano il test di tool calling di AION.
- Su Windows si rilevano solo le GPU NVIDIA: AMD e Intel sono trattate come solo CPU (con avviso nella UI).
- Non ancora: avvio/arresto di llama-server, rilevamento di Ollama e LM Studio, cartella modelli configurabile, catalogo firmato.
- Provato solo su macOS (Apple Silicon). Windows e Linux compilano per costruzione ma non sono stati eseguiti.

## Aggiornare il catalogo

```bash
python3 -I build/catalog/gen_catalog.py
```

Poi rivedere il diff di `catalog.json`: le revisioni Hugging Face sono fissate a un commit.
