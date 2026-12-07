# Literaturstellen-Prüfer

Web-Tool zur schnellen Überprüfung wissenschaftlicher Literaturverzeichnisse gegen **Semantic Scholar**, **Crossref** und **DataCite**. Erkennt sowohl nicht existente Literaturstellen als auch halluzinierte Referenzen mit fremder, realer DOI (Abgleich von **Titel**, **Erscheinungsjahr ±1** und **Erstautor**).

[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/koenjo741/literaturstellen_ueberpruefung)

## Funktionsumfang

- **Flexible Eingabe per Copy & Paste:** Unterstützt nummerierte (`1. ...`, `[1] ...`, `(1) ...`, allein stehende Nummern wie bei JAMA) und unnummerierte (APA/Harvard) Verzeichnisse, Nature/Science-Kurzzitate ohne Artikeltitel, deutsche Zitierstile (`u. a.`), PDF-Kopf-/Fußzeilen, Blocksatz-Silbentrennung sowie DOI-, arXiv- und PMCID-Links.
- **Klares Ausgabeformat:**
  ```text
  001 --- OK
  014 --- Manuell nachprüfen!
  ```
- **Serverseitiger Netlify-Proxy (`/api/s2/*`):** Schützt den `S2_API_KEY` serverseitig und vermeidet Browser-CORS-Probleme. Funktioniert lokal auch direkt per Doppelklick auf `public/index.html`.

## Deployment auf Netlify

1. In Netlify **Add new project → Import an existing project → GitHub** wählen und das Repository `koenjo741/literaturstellen_ueberpruefung` verbinden.
2. Netlify erkennt `netlify.toml` automatisch (`publish = "public"`, Functions in `netlify/functions`).
3. Optional unter **Project configuration → Environment variables** die Variable `S2_API_KEY` (Scope: **Functions**) hinterlegen, um das höhere Semantic-Scholar-Rate-Limit zu nutzen.

## Lokale Tests

```bash
npm test
```
