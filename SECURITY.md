# Politica di sicurezza

## Versioni supportate

AION Desktop è in sviluppo prima della release: le correzioni di sicurezza vanno sul branch predefinito.
Dopo la prima release verranno corrette l'ultima versione e, se serve, la precedente.

## Segnalare una vulnerabilità

**Non aprire una issue o una PR per problemi di sicurezza.**

Usa la [segnalazione privata di GitHub](https://github.com/AION-by-ASA-Computer/AION_Desktop/security/advisories/new)
oppure scrivi ai maintainer di ASA Computer tramite i canali interni.

Indica:

- descrizione del problema e impatto
- passi per riprodurlo
- versione o commit interessato
- correzione suggerita, se ce l'hai

Rispondiamo entro pochi giorni lavorativi.

## Cosa è sensibile in questo progetto

- **Chiavi API dei provider e token delle istanze AION**: stanno solo nel portachiavi del sistema operativo. Non devono comparire in file, log, `auth.json` o WebView.
- **pi**: è il binario ufficiale alla versione esatta di `pi/version.json`, verificato con sha256, sempre avviato con `PI_OFFLINE=1`.
- **Login con istanza AION**: passa dal browser di sistema con PKCE.
- **Catena di fornitura**: dipendenze controllate da OSV-Scanner, Trivy e cargo-deny; azioni GitHub fissate per SHA; Dependabot aggiorna le versioni.

Se un segreto finisce per errore in un commit, consideralo compromesso: ruotalo subito, poi segnala l'accaduto.
