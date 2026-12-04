# Mockup restyling – versione web (GitHub + Vercel)

L'agente apre la pagina, inserisce la **propria chiave API Anthropic**, compila i dati del cliente e scarica il mockup HTML.
Il server legge il sito del cliente, chiama Claude con la chiave dell'agente (a carico suo) e restituisce il risultato in streaming.

## Come è fatto
- `public/index.html` – modulo, anteprima, controlli sul file generato, download.
- `api/mockup.js` – legge il sito (`lib/fetchsite.js`), chiama l'API Anthropic in streaming, inoltra il testo al browser.
- `lib/prompt.js` + `lib/assets/` – istruzioni, regole grafiche e scaffold HTML (sono il "metodo": si modificano qui).
- `api/config.js` – dice al modulo se serve il codice di accesso.
- `dev.js` – server locale per prove: `npm install` poi `node dev.js` → http://localhost:3000
- `test/` – finto servizio Claude e finto sito per provare tutto senza chiave né costi.

## Pubblicazione
1. Crea un repository su GitHub e carica questa cartella (senza `node_modules`).
2. Su vercel.com: **Add New → Project**, scegli il repository, nessuna impostazione di build, **Deploy**.
3. (Consigliato) In **Settings → Environment Variables** aggiungi `ACCESS_CODE` con un codice da dare agli agenti: senza, chiunque abbia il link può usare lo strumento con la propria chiave.
4. Variabili facoltative: `MODEL` (default `claude-sonnet-5-5`), `MAX_TOKENS` (default 32000).

## Da verificare prima di diffonderlo
- **Durata massima della funzione**: `vercel.json` chiede 300 secondi. Controlla che il tuo piano Vercel li consenta; un mockup può richiedere diversi minuti.
- **Modello**: se il nome del modello cambia, aggiorna `MODEL`.
- **Costo per mockup**: dopo ogni generazione la pagina mostra i token usati. Prova su 3-4 clienti e misura il costo reale prima di comunicarlo agli agenti.
- **Chi può usarlo**: con `ACCESS_CODE` serve il codice; non c'è un accesso per dominio email.
- **Policy aziendali**: il server legge siti pubblici e non salva né registra chiavi o dati dei clienti, ma uno strumento esterno usato con il nome dell'azienda va concordato con IT/brand.

## Sicurezza
- La chiave API passa dal browser al server solo per la richiesta in corso e viene inoltrata ad Anthropic. Non viene salvata né scritta nei log: non aggiungere `console.log` della richiesta.
- La lettura dei siti blocca indirizzi interni (SSRF): IP privati, loopback, metadata cloud, porte diverse da 80/443. `ALLOW_PRIVATE=1` serve solo per i test locali: non impostarla su Vercel.
- Il contenuto dei siti letti è trattato come dati, non come istruzioni.

## Limiti noti
- Instagram, Facebook e scheda Google non si leggono: l'agente incolla i dati nel campo apposito.
- Il server non vede le foto: le sceglie da testo alternativo e nome file; la nota finale lo segnala.
- "Banca dati": non cerca foto; inserisce segnaposto "foto di repertorio da inserire".
- Siti che costruiscono i contenuti solo via JavaScript possono risultare quasi vuoti: la nota lo segnala.

## Foto da banca dati
Le variabili d'ambiente su Vercel `PEXELS_API_KEY` (usata per prima, 200 richieste/ora) e `UNSPLASH_ACCESS_KEY` (riserva se Pexels è esaurito o non trova nulla) attivano l'opzione "foto da banca dati". Basta una delle due; senza nessuna il tool si ferma con un messaggio chiaro. Il server controlla che ogni foto si carichi prima di passarla al modello.

## Scheda Google
Con la variabile `GOOGLE_PLACES_API_KEY` (Google Cloud, Places API (New) attiva) il server legge la scheda Google del cliente: telefono, indirizzo, orari, valutazione, numero e testo delle prime recensioni. La scheda viene usata solo se il suo sito coincide con il dominio indicato nel form; altrimenti il mockup la segna "da verificare". Senza chiave il passaggio viene saltato e restano solo i dati incollati dall'agente.
