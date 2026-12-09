# NET-Flex

**NET-Flex** è una Web App / PWA installabile, app Desktop (Electron) e app Mobile (Android APK) **100% client-side e provider-agnostic** per organizzare, cercare e riprodurre contenuti multimediali tramite **plugin esterni dichiarativi** (`.netflex.json`).

---

> [!WARNING]
> ## ⚠️ Disclaimer ed Esclusione di Responsabilità
>
> **Leggere attentamente prima di utilizzare o distribuire questo software:**
>
> 1. **Applicazione completamente vuota:** NET-Flex è un lettore/client generico e **provider-agnostic**. Non contiene, non fornisce, non ospita, non indicizza e non distribuisce alcun film, serie TV, canale, lista o link di streaming.
> 2. **Zero operazioni lato backend:** il server incluso in questo repository (così come qualsiasi hosting statico su cui venga pubblicato `public/`) **espone esclusivamente i file statici del frontend**. Il backend **non effettua alcuna richiesta HTTP verso canali o piattaforme esterne**, non funge da proxy e non salva alcun dato o preferenza degli utenti.
> 3. **Esecuzione 100% locale:** il salvataggio dei plugin e della cronologia (`IndexedDB` / `localStorage`), l'esecuzione dei parser dichiarativi e tutte le connessioni verso le sorgenti configurate avvengono **esclusivamente in locale sulla macchina/dispositivo dell'utente**.
> 4. **Responsabilità esclusiva dell'utente finale:** l'utente è l'unico ed esclusivo responsabile dei plugin (`.netflex.json`), degli URL, dei canali e dei contenuti che sceglie di importare e consultare, nonché del rispetto delle leggi sul diritto d'autore e delle normative vigenti nel proprio Paese. Gli autori e i contributori di NET-Flex non si assumono alcuna responsabilità per un uso improprio o illecito del software.

---

## Architettura Zero-Backend (100% Client-Side)

NET-Flex separa completamente la distribuzione dell'interfaccia dall'esecuzione delle richieste:

```mermaid
flowchart LR
  Host["Server Statico / Hosting<br/>(GitHub Pages, Cloudflare Pages, Nginx, Node)"] -->|"Solo file statici (HTML/JS/CSS)"| Client["Browser / WebView Utente"]
  Client <-->|"Persistenza locale"| DB["IndexedDB / localStorage<br/>(Plugin, Liste, Cronologia)"]
  Client -->|"Browser Web / PWA"| Comp["Violentmonkey (.user.js)<br/>oppure Estensione Custom MV3 (.zip)"]
  Client -->|"Desktop / Mobile"| Native["Bridge Nativo Integrato<br/>(Electron IPC / Android Java)"]
  Comp -->|"Richieste dirette dal dispositivo utente"| Hosts["Canali & Host configurati dall'utente"]
  Native -->|"Richieste dirette dal dispositivo utente"| Hosts
```

---

## Funzionalità Principali

- **Disclaimer obbligatorio al primo accesso:** al primo avvio l'utente deve leggere e accettare esplicitamente l'assunzione di responsabilità e il funzionamento locale prima di poter utilizzare l'app.
- **Architettura a plugin esterni (`netflex-plugin/1`):** importa file `.netflex.json` da file locale o URL remoto (con normalizzazione automatica di link `pastebin.com/<id>` e `dpaste.com/<id>` e pulsante **↻ Aggiorna**).
- **Database locale nel browser (`IndexedDB` + fallback `localStorage`):** plugin, canali, cronologia (*Continua a guardare*), *La mia lista* e *Preferiti* restano esclusivamente sul dispositivo dell'utente, con funzione **Esporta / Importa backup (.json)** nelle Impostazioni.
- **Riproduzione in 1 clic + fallback automatico:** ordina le sorgenti per priorità e passa automaticamente all'host successivo in caso di errore, con supporto HLS (`hls.js`) e MP4 diretto.
- **Ricerca progressiva unificata (`Tutti / Film / Serie`):** aggrega i risultati dai plugin attivi con caricamento progressivo.
- **PWA installabile & Mobile-First:** icone PNG `192×192` e `512×512` (`any` + `maskable`), Service Worker con cache shell offline, supporto `beforeinstallprompt` (*Installa App*), layout responsivo con `safe-area-inset-*` e target touch ≥ 44px.

---

## Modalità di Utilizzo

### 1. Web / Browser (Hosting Statico + Estensione Companion)

Quando si apre NET-Flex da browser (su `localhost` o su un hosting statico), il server non esegue alcuna chiamata: un blocco iniziale guida l'utente a collegare uno dei **2 metodi companion** (rilevati automaticamente):

1. **Opzione 1 — Violentmonkey (Chrome Web Store / Firefox / Edge):**
   - Installa [Violentmonkey](https://chromewebstore.google.com/detail/violentmonkey/jinjaccalgkegednnccohejagnlnfdag).
   - Installa lo userscript [extension/net-flex-companion.user.js](extension/net-flex-companion.user.js) in 1 clic dalla schermata di blocco oppure incollando il codice JS copiabile.
   - Ricarica la pagina (`F5`).
2. **Opzione 2 — Estensione Custom Manifest V3 (Chromium + Firefox):**
   - Scarica `net-flex-extension.zip` direttamente dalla schermata di blocco (oppure genera i pacchetti con `npm run build:extension`).
   - Estrai lo `.zip` e caricalo in `chrome://extensions` (*Modalità sviluppatore → Carica estensione non pacchettizzata*) o su Firefox in `about:debugging#/runtime/this-firefox`.

> **Deploy su hosting statico puro (GitHub Pages, Cloudflare Pages, Netlify, Nginx):**
> Esegui `npm run build:extension` per generare `public/extension/net-flex-extension.zip` e `public/extension/net-flex-companion.user.js`, poi pubblica semplicemente il contenuto della cartella `public/`.

#### Deploy su Cloudflare Workers (Static Assets)
Il repository include già [wrangler.jsonc](wrangler.jsonc) e [src/worker.js](src/worker.js) (che risponde solo su `/api/health` con `mode: "hosting"`, blocca `/api/*` con `404` e delega tutto a `env.ASSETS`, senza effettuare alcuna richiesta esterna):
- **Da CLI:**
  ```bash
  npm run deploy:cf
  ```
- **Da Cloudflare Dashboard (Git integration):**
  - **Build command:** `npm run build:extension`
  - **Deploy command:** `npx wrangler deploy`

---

### 2. App Desktop (Electron)

L'app Desktop funziona come **WebView sulla versione hosting** con un bridge nativo integrato ([src/main.js](src/main.js) + [src/electron-preload.js](src/electron-preload.js)):
- Gestisce nativamente richieste HTTP, cookie, header (`Referer`, `Origin`, `User-Agent`), CORS e blocco ad/tracker: **non richiede estensioni esterne**.
- Di default carica il frontend locale incluso; è possibile puntarla a un hosting remoto impostando la variabile d'ambiente `NETFLEX_HOSTING_URL`:
  ```bash
  NETFLEX_HOSTING_URL=https://tuo-dominio.example npm start
  ```

---

### 3. App Mobile (Android APK)

L'app Android ([android/src/com/netflex/app/MainActivity.java](android/src/com/netflex/app/MainActivity.java)) è una **WebView sulla versione hosting** con bridge nativo integrato (`NETFlexNativeBridge` + `HttpBridge`):
- Gestisce nativamente richieste HTTP, streaming HLS/MP4 e persistenza `IndexedDB` sul telefono, senza bisogno di estensioni browser.
- Supporta anche il caricamento di un URL hosting remoto tramite extra `hosting_url` sull'`Intent`.

---

## Avvio, Build e Test

```bash
# 1. Avvia il server statico (solo frontend, zero backend proxy/DB)
npm run serve          # http://127.0.0.1:3107
npm run serve:lan      # Esposto sulla rete locale (0.0.0.0:3107)

# 2. Genera i pacchetti companion in public/extension/ (per hosting statici)
npm run build:extension

# 3. Avvia l'app Desktop (Electron)
npm start

# 4. Esegui la suite di test automatici
npm test

# 5. Compila i pacchetti distribuibili
npm run build:android  # Genera dist/NET-Flex-v1.3.3-android.apk
npm run build:linux    # AppImage / deb
npm run build:win      # nsis / portable
npm run build:mac      # dmg
```

---

## Struttura del Progetto

```text
NET-Flex/
├── src/
│   ├── server.js              # Server statico hosting-only (zero proxy/DB, zero richieste esterne)
│   ├── zip-builder.js         # Generatore ZIP zero-dipendenze per l'estensione e copia userscript
│   ├── main.js                # Entrypoint Desktop Electron (WebView + bridge nativo webRequest/IPC)
│   ├── electron-preload.js    # Preload Electron sandboxed per bridge postMessage <-> IPC
│   └── http-bridge.js         # Bridge HTTP Node usato dal processo principale Electron
├── extension/
│   ├── manifest.json          # Estensione companion Manifest V3 (Chromium + Firefox)
│   ├── background.js          # Service Worker DNR + fetch client-side
│   ├── content.js             # Bridge pagina <-> estensione (attivo solo su NET-Flex)
│   └── net-flex-companion.user.js  # Userscript Violentmonkey (GM_xmlhttpRequest)
├── public/                    # Frontend statico completo (pubblicabile su qualsiasi static host)
│   ├── index.html             # UI con Disclaimer Gate, Extension Gate e Player
│   ├── manifest.webmanifest   # Manifest PWA installabile
│   ├── sw.js                  # Service Worker offline-first
│   ├── css/app.css            # Tema dark + layout mobile-first
│   └── js/                    # api.js, client-store.js, ext-bridge.js, player.js, app.js, providers/
├── android/                   # Wrapper nativo Android WebView + bridge Java + script build APK
└── tests/
    └── netflex.test.js        # Test automatici (server hosting-only, zero-outbound audit, store, plugin)
```
