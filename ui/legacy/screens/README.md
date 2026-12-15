# ui/src/screens

Schermate nuove, che non esistono in chat-ui: Login, Modelli (provider e locali), Fine-tuning, skill imparate,
Impostazioni, primo avvio guidato e diagnostica.

Cornici: `DesktopMainShell.tsx` è la copia desktop del `MainShell` di chat-ui (chat e schermate con la lista delle
conversazioni a sinistra) e aggiunge sotto la sidebar la barra dei pulsanti AION Desktop (`DESKTOP_NAV`: per un nuovo
pulsante si aggiunge una riga lì e una rotta in `App.tsx`). `DesktopShell.tsx` è la cornice minimale delle altre schermate.
