# python/aion_extract

Server MCP di estrazione di testo e tabelle da PDF e documenti Office, avviato da pi solo quando serve.
Pacchetti con licenze permissive: MarkItDown, pdfminer.six, mammoth, python-pptx, openpyxl, pypdfium2.
Esclusi: pymupdf-layout, poppler.

## Estrazione dei PDF caricati in chat

`extract_pdf.py` converte un PDF in Markdown con **pymupdf4llm** (basato su pymupdf, AGPL-3.0). È una
scelta deliberata del progetto: il repository è pubblico, quindi gli obblighi AGPL sono rispettabili.
La shell Tauri (`src-tauri/src/extract.rs`) lo esegue all'upload con `uv run --with pymupdf4llm`
(oppure con un `python3` che ha già i pacchetti) e scrive `<nome>.pdf.md` accanto al PDF; l'agente
legge quel file. Se il runtime Python manca, l'upload riesce comunque, senza testo estratto.
