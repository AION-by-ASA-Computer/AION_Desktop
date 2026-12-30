# python/aion_extract

Server MCP di estrazione di testo e tabelle da PDF e documenti Office, avviato da pi solo quando serve.
Pacchetti con licenze permissive: MarkItDown, pdfminer.six, mammoth, python-pptx, openpyxl, pypdfium2.
Esclusi: pymupdf-layout, poppler.

## Estrazione dei PDF caricati in chat

`extract_pdf.py` converte un PDF in Markdown con **pymupdf4llm** (basato su pymupdf, AGPL-3.0). È una
scelta deliberata del progetto: il repository è pubblico, quindi gli obblighi AGPL sono rispettabili.
La shell Tauri (`src-tauri/src/extract.rs`) lo esegue all'upload con
`uv run --with pymupdf4llm==0.3.4 --with pymupdf==1.28.2` (oppure con un `python3` che ha già i
pacchetti) e scrive `<nome>.pdf.md` accanto al PDF; l'agente legge quel file. Se il runtime Python
manca, l'upload riesce comunque, senza testo estratto.

### Versioni fissate

| Pacchetto | Versione | Perché |
| --- | --- | --- |
| `pymupdf4llm` | `0.3.4` | Ultima versione senza `pymupdf_layout` obbligatorio (licenza non commerciale, vietato dal progetto). Le successive lo richiedono. |
| `pymupdf` | `1.28.2` | Versione recente con pacchetti pronti per tutte e sei le piattaforme (Windows, macOS, Linux; x64 e arm64). |

Le versioni stanno in tre punti che devono restare uguali: `extract.rs` (argomenti di uv),
`extract_pdf.py` (`PINNED`, protegge il ripiego su Python di sistema, uscita 5 se non corrispondono)
e questo file. `scripts/check_project_constraints.py` lo controlla in CI e vieta `pymupdf_layout`.

I due pacchetti non stanno in nessun manifest e **non sono inclusi nell'installer**: li scarica uv al primo PDF.
La licenza (AGPL-3.0, repository pubblico senza `LICENSE`) è una decisione aperta, con pypdfium2/pdfminer.six come
alternativa: vedi [docs/architettura.md](../../docs/architettura.md#decisione-aperta-licenza-del-progetto-e-pymupdf).

## Estrazione dei file Office caricati in chat

`extract_office.py` converte Word, Excel e PowerPoint (`.docx`, `.xlsx`, `.pptx` e le varianti con macro)
in Markdown, con lo stesso meccanismo dei PDF: la shell lo esegue all'upload e scrive `<nome>.docx.md`
accanto al file. I formati vecchi (`.doc`, `.xls`, `.ppt`) non sono supportati.

| Pacchetto | Versione | Licenza | Uso |
| --- | --- | --- | --- |
| `mammoth` | `1.13.1` | BSD-2-Clause | Word in HTML |
| `markdownify` | `1.2.4` | MIT | HTML in Markdown |
| `openpyxl` | `3.1.5` | MIT | Excel |
| `python-pptx` | `1.0.2` | MIT | PowerPoint |

Sono le librerie che usa MarkItDown, prese direttamente: MarkItDown installa anche onnxruntime, che pesa
decine di MB e qui non serve. Le versioni stanno in `extract.rs` e in `extract_office.py` (`PINNED`), con lo
stesso controllo in CI. Di ogni foglio Excel si scrivono al massimo 5000 righe; le immagini sono escluse.

### Quale uv viene usato

In ordine: l'uv incluso nell'app (`<risorse>/uv/`, scaricato da `build/fetch-sidecars.mjs`),
la variabile `AION_UV_BIN`, un `uv` trovato nelle cartelle d'installazione abituali. Cache e Python
gestito da uv stanno in `<dati app>/extract/` (`uv-cache/`, `uv-python/`): la prima estrazione
scarica Python e i pacchetti (timeout di 10 minuti), le successive non usano la rete.
