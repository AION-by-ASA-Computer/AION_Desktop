# Piano di implementazione — Automazioni (prompt pianificati)

> Piano realizzato in 6 passi sul ramo `automations` (2026-12-21). Descrizione tecnica del risultato:
> `docs/architettura.md` § "Automazioni". Porting delle schermate: `docs/ui-port-manifest.md` § "Porting delle automazioni".
> Da leggere prima: `docs/architettura.md` § "Ciclo di vita di pi" e § "Permessi dell'agente", `docs/piano-fase-6-storage.md` (indice SQLite).

## Context

In AION (server) le automazioni sono `scheduled_jobs`: un prompt, un profilo e un'espressione cron che il
backend Python esegue da solo. Il desktop non ha backend Python (`CLAUDE.md`), e finora pi parlava solo con
la chat aperta. Le automazioni dovevano quindi vivere nella shell Rust, che resta viva anche con la finestra
chiusa, e avviare pi senza UI.

Esito: l'utente crea un'automazione (pagina `/schedules` o tab del progetto), e all'ora prevista l'app, aperta o
nel tray, esegue il prompt, salva una chat normale, registra l'esito nello storico e manda una notifica.

## Decisioni prese con l'utente

- **Pianificatore nella shell + tray**: niente pianificatore del sistema operativo; l'app resta nel tray (con
  avvio al login) finché esiste un'automazione abilitata.
- **Perimetro v1**: pagina personale `/schedules` e tab Automazioni nel progetto. Niente tool dell'agente per
  creare automazioni dalla chat.
- **Modalità permessi per automazione** (`ask`, `auto`, `full`, default `auto`): ognuna sceglie quanto lasciar fare
  all'agente senza supervisione.

## Decisioni di progetto (con motivo)

| Tema | Decisione | Perché |
| --- | --- | --- |
| Orologio | Tick ogni 30 s che confronta l'orologio reale con `next_run_at` | Un timer lungo si ferma con la sospensione; il confronto rende il recupero automatico |
| Esecuzioni perse | Una sola run `catchup` entro 6 h, oltre `skipped` | Un riepilogo mattutino consegnato il giorno dopo è rumore; le run saltate restano visibili nello storico |
| Concorrenza | Al massimo 2 run; un'automazione già in corso salta la nuova | I modelli locali servono una richiesta alla volta |
| Processo pi | Uno dedicato per run, file in `pi/aion-runs/<run_id>/` | Il pi condiviso serve la chat aperta e scrive i file `active-*` globali: una run lo corromperebbe |
| Conferme | Gate non interattivo: Ask → negato → `needs_confirmation` col nome del tool | Nessuno può rispondere; meglio fermarsi che agire |
| Chat | Chat normale (`fixed` riusata o `new`), metadati `source=scheduled_job` | L'utente la apre e la continua come ogni altra |
| Ciclo di vita | Tray + chiusura nel tray con ≥1 automazione abilitata; su macOS policy `Accessory` a finestra nascosta; avvio al login di default on con ≥1 automazione (override in `shell-settings.json`, `--background`); le build debug non toccano le voci di login | Senza processo vivo le run non partono; in debug si registrerebbe il binario di sviluppo |
| Costanti | Tick, finestra, limite di run, timeout (30 min) sono costanti nel codice | Si trasformano in impostazioni solo se servono |
| UI | Porta `schedules` con adapter shell e memory | Stessa regola degli altri porti: il browser `ui-dev` e i test girano senza shell |

## Passi realizzati

| # | Contenuto | Commit |
| --- | --- | --- |
| 1 | Livello dati: schema v4 (`automations`, `automation_runs`), cron con ora legale, store | `cb335b5` |
| 2 | Esecuzione senza finestra: pi dedicato, gate non interattivo, comandi Tauri | `373a37b` |
| 3 | Pianificatore: tick a orologio reale, recupero coalescente, finestra di recupero, tetto di 2 run | `bd49aa1` |
| 4 | Ciclo di vita: tray, chiusura nel tray, avvio al login, notifiche di fine run | `540bb63` |
| 5 | UI: porta e adapter, schermate portate, pagina `/schedules`, tab del progetto, i18n it/en, test | `7af8890` |
| 6 | Documentazione (questo file, `architettura.md`, manifest, `PLAN.md`) e verifica finale del ramo | — |

## Fuori dalla v1

- Tool dell'agente `create_scheduled_job` (creare automazioni dalla chat).
- Voci del sistema operativo che svegliano il PC o avviano l'app (launchd, Task Scheduler): con app chiusa del tutto
  o PC in sospensione non parte nulla; al risveglio vale la finestra di recupero di 6 h.
- Membri, condivisione e automazioni di spazio Azienda.

## Lacune note e seguiti

1. **Chat delle run solo testo**: il runner salva prompt e risposta, ma non ricostruisce le card dei tool.
2. **Nessun badge "programmata" nell'intestazione della chat** (i metadati `source=scheduled_job` ci sono già).
3. ~~Il clic sulla notifica non apre la chat~~: risolto con `src-tauri/src/notifications.rs` (vedi `architettura.md`, Notifiche di sistema).
4. **Nessun campo modello per automazione**: usa il modello del profilo.
5. **Nessun "Esegui ora" nel menu del tray**.
6. **Niente verificato con `pnpm tauri dev` e un provider reale**: i test coprono il runner con pi vero e un
   server di modello finto, lo scheduler con orologio finto e la UI con adapter in memoria; tray, avvio al login,
   notifiche e policy `Accessory` di macOS non sono stati provati a mano.
7. **Interruttore dell'avvio automatico**: nell'adapter in memoria (`ui-dev`) mostra il valore di default, non quello reale.
8. **Manifest**: rigenerare `ui/scripts/port-closure.mjs` oggi cambia anche righe non legate alle automazioni
   (il submodule vendor è a un commit diverso da `c860fcd` riportato nel file): rigenerare solo dopo aver riallineato il vendor.

## Verifica

- `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` da `src-tauri/`;
  `pnpm --filter ui lint | test | build` dalla radice.
- Prova reale (da fare): `pnpm tauri dev` con una chiave provider, automazione ogni minuto, finestra chiusa nel tray,
  notifica a fine run, chat salvata; poi uscita completa, riapertura dopo qualche ora e controllo di `catchup`/`skipped`.
