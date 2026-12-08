(function (global) {
  "use strict";

  const { CONFIG, Evaluator } = global.LitChecker;

  const Verifier = {
    async checkEntry(
      entry,
      client,
      { useCrossrefFallback = true, threshold = CONFIG.DEFAULT_TITLE_THRESHOLD, signal } = {}
    ) {
      const attempts = [];

      const trySource = async (label, fn) => {
        try {
          const cand = await fn();
          const verdict = Evaluator.evaluate(entry, cand, label, threshold);
          attempts.push(verdict);
          return verdict.ok ? verdict : null;
        } catch (err) {
          if (err && err.name === "AbortError") throw err;
          attempts.push({
            ok: false,
            status: "fehler",
            detail: `${label}: ${(err && err.message) || "Fehler"}`,
            source: label,
            foundTitle: "",
          });
          return null;
        }
      };

      // 1) Primär: Semantic Scholar API (DOI, arXiv, PMCID oder PMID)
      if (entry.s2Id) {
        const ok = await trySource("Semantic Scholar", () => client.lookupS2ById(entry.s2Id, signal));
        if (ok) return ok;
      }

      // 2) Gegenprüfung / Fallback: Crossref -> DataCite -> OpenAlex (DOI)
      if (useCrossrefFallback && entry.doi) {
        const okCr = await trySource("Crossref", () => client.lookupCrossrefByDoi(entry.doi, signal));
        if (okCr) return okCr;

        const lastAttempt = attempts[attempts.length - 1];
        if (!lastAttempt || lastAttempt.status === "nicht_gefunden" || lastAttempt.status === "fehler") {
          const okDc = await trySource("DataCite", () => client.lookupDataCiteByDoi(entry.doi, signal));
          if (okDc) return okDc;

          const okOa = await trySource("OpenAlex", () => client.lookupOpenAlexByDoi(entry.doi, signal));
          if (okOa) return okOa;

          const okPm = await trySource("PubMed", () => client.lookupPubMedByDoi(entry.doi, signal));
          if (okPm) return okPm;
        }
      }

      // 3) Ohne ID: Titelsuche (S2 -> Crossref -> OpenAlex -> PubMed)
      if (!entry.s2Id && entry.title) {
        const okS2 = await trySource("S2-Titelsuche", () => client.lookupS2ByTitle(entry, signal));
        if (okS2) return okS2;

        if (useCrossrefFallback) {
          const okCr = await trySource("Crossref-Titelsuche", () => client.lookupCrossrefByTitle(entry, signal));
          if (okCr) return okCr;

          const okOa = await trySource("OpenAlex-Titelsuche", () => client.lookupOpenAlexByTitle(entry, signal));
          if (okOa) return okOa;

          const okPm = await trySource("PubMed-Titelsuche", () => client.lookupPubMedByTitle(entry, signal));
          if (okPm) return okPm;
        }
      }

      // 3b) Kurzzitate ohne Titel & ohne DOI (z. B. Nature News & Views: "Autor et al. Journal Vol, Page (Year)")
      if (
        !entry.s2Id &&
        entry.isShortCitation &&
        entry.volume &&
        entry.firstPage &&
        entry.year &&
        entry.firstAuthor &&
        useCrossrefFallback
      ) {
        if (typeof client.lookupPubMedByShortCitation === "function") {
          const okShortPm = await trySource("PubMed (Kurzzitat)", () =>
            client.lookupPubMedByShortCitation(entry, signal)
          );
          if (okShortPm) return okShortPm;
        }
        if (typeof client.lookupOpenAlexByShortCitation === "function") {
          const okShortOa = await trySource("OpenAlex (Kurzzitat)", () =>
            client.lookupOpenAlexByShortCitation(entry, signal)
          );
          if (okShortOa) return okShortOa;
        }
      }

      // 4) arXiv / PMC / PMID ohne S2-Treffer: DataCite / OpenAlex-Direktabfrage -> Titelsuche
      if (!entry.doi && entry.arxivId && useCrossrefFallback) {
        const okDc = await trySource("DataCite", () =>
          client.lookupDataCiteByDoi(`10.48550/arXiv.${entry.arxivId}`, signal)
        );
        if (okDc) return okDc;
      }

      if (!entry.doi && entry.pmid && useCrossrefFallback) {
        const okOaPmid = await trySource("OpenAlex (PMID)", () =>
          client.lookupOpenAlexByPmid(entry.pmid, signal)
        );
        if (okOaPmid) return okOaPmid;

        const okPmPmid = await trySource("PubMed (PMID)", () =>
          client.lookupPubMedByPmid(entry.pmid, signal)
        );
        if (okPmPmid) return okPmPmid;
      }

      if (!entry.doi && (entry.arxivId || entry.pmcId || entry.pmid) && useCrossrefFallback && entry.title) {
        const okCr = await trySource("Crossref-Titelsuche", () => client.lookupCrossrefByTitle(entry, signal));
        if (okCr) return okCr;

        const okOa = await trySource("OpenAlex-Titelsuche", () => client.lookupOpenAlexByTitle(entry, signal));
        if (okOa) return okOa;

        const okPm = await trySource("PubMed-Titelsuche", () => client.lookupPubMedByTitle(entry, signal));
        if (okPm) return okPm;
      }

      // 5) Reine Web-/Behördenquelle ohne DOI/arXiv: serverseitiger Web-URL-Check (HTTP 200 + Titelabgleich)
      if (!entry.doi && !entry.arxivId && entry.url && useCrossrefFallback && typeof client.lookupWebUrl === "function") {
        const okWeb = await trySource("Web-URL", () => client.lookupWebUrl(entry.url, signal));
        if (okWeb) return okWeb;
      }

      const substantive = attempts.find((a) => a.status !== "nicht_gefunden" && a.status !== "fehler");
      const status = substantive
        ? substantive.status
        : attempts.some((a) => a.status === "fehler")
          ? "fehler"
          : "nicht_gefunden";

      const webAttempt = attempts.find((a) => a.source === "Web-URL");
      let detail = attempts.map((a) => a.detail).join(" | ") || "Keine prüfbare ID oder Titel erkannt.";
      if (entry.url && !entry.doi && !entry.arxivId && webAttempt && webAttempt.status === "fehler") {
        detail = webAttempt.detail;
      } else if (entry.url && !entry.doi && !entry.arxivId && status === "nicht_gefunden") {
        detail = "Web-/Presse-/Behördenquelle ohne DOI (nicht in Fachdatenbanken indexiert) – bitte über den Link manuell prüfen.";
      }

      return {
        ok: false,
        status,
        detail,
        source: (substantive && substantive.source) || (attempts[0] && attempts[0].source) || "",
        foundTitle: (substantive && substantive.foundTitle) || "",
      };
    },

    async checkEntries(
      entries,
      client,
      {
        concurrency = CONFIG.DEFAULT_CONCURRENCY,
        useCrossrefFallback = true,
        threshold = CONFIG.DEFAULT_TITLE_THRESHOLD,
        signal,
        onResult = null,
      } = {}
    ) {
      if (!Array.isArray(entries) || entries.length === 0) return [];

      const parsedConcurrency = Number.isFinite(Number(concurrency))
        ? Math.floor(Number(concurrency))
        : CONFIG.DEFAULT_CONCURRENCY;
      const workerCount = Math.min(
        entries.length,
        Math.max(1, Math.min(CONFIG.MAX_CONCURRENCY, parsedConcurrency))
      );

      let nextIndex = 0;
      let completed = 0;
      const results = new Array(entries.length);

      const createAbortError = () => {
        const err = new Error("Aborted");
        err.name = "AbortError";
        return err;
      };

      const worker = async () => {
        while (nextIndex < entries.length) {
          if (signal && signal.aborted) {
            throw createAbortError();
          }
          const idx = nextIndex++;
          const entry = entries[idx];
          const verdict = await this.checkEntry(entry, client, {
            useCrossrefFallback,
            threshold,
            signal,
          });
          results[idx] = { entry, verdict };
          completed++;
          if (typeof onResult === "function") {
            onResult({ entry, verdict, completed, total: entries.length });
          }
        }
      };

      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      return results.filter(Boolean).sort((a, b) => a.entry.num - b.entry.num);
    },
  };

  global.LitChecker = Object.assign(global.LitChecker || {}, { Verifier });
})(typeof window !== "undefined" ? window : globalThis);
