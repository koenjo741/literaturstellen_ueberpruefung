(function (global) {
  "use strict";

  const { CONFIG, TextUtils, Evaluator } = global.LitChecker;

  const CLINICAL_TRIALS_URL_RE = /^https?:\/\/(?:www\.)?clinicaltrials\.gov\/(?:study|ct2\/show)\/NCT\d{6,10}\b/i;

  async function tryChain(steps, trySource) {
    for (const [label, fn] of steps) {
      const hit = await trySource(label, fn);
      if (hit) return hit;
    }
    return null;
  }

  function buildTitleFallbackSteps(entry, client, signal) {
    const steps = [["Crossref-Titelsuche", () => client.lookupCrossrefByTitle(entry, signal)]];
    if (typeof client.lookupDataCiteByTitle === "function") {
      steps.push(["DataCite-Titelsuche", () => client.lookupDataCiteByTitle(entry, signal)]);
    }
    steps.push(
      ["OpenAlex-Titelsuche", () => client.lookupOpenAlexByTitle(entry, signal)],
      ["PubMed-Titelsuche", () => client.lookupPubMedByTitle(entry, signal)]
    );
    return steps;
  }

  function summarizeFailure(entry, attempts) {
    const substantive = attempts.find((a) => a.status !== "nicht_gefunden" && a.status !== "fehler");
    const status = substantive
      ? substantive.status
      : attempts.some((a) => a.status === "fehler")
        ? "fehler"
        : "nicht_gefunden";

    const isBookChapterWithoutId =
      !entry.doi &&
      !entry.arxivId &&
      !entry.pmid &&
      !entry.pmcId &&
      /\.\s+In:\s+/i.test(entry.raw || "");

    const ctAttempt = attempts.find((a) => a.source === "ClinicalTrials.gov");
    const webAttempt = attempts.find((a) => a.source === "Web-URL");
    let detail = attempts.map((a) => a.detail).join(" | ") || "Keine prüfbare ID oder Titel erkannt.";
    if (entry.nctId && !entry.doi && !entry.arxivId && ctAttempt && ctAttempt.status === "fehler") {
      detail = ctAttempt.detail;
    } else if (entry.url && !entry.doi && !entry.arxivId && webAttempt && webAttempt.status === "fehler") {
      detail = webAttempt.detail;
    } else if (entry.url && !entry.doi && !entry.arxivId && status === "nicht_gefunden") {
      detail =
        "Web-/Presse-/Behördenquelle ohne DOI (nicht in Fachdatenbanken indexiert) – bitte über den Link manuell prüfen.";
    } else if (isBookChapterWithoutId && status === "nicht_gefunden") {
      detail =
        "Buchkapitel/Sammelband ohne DOI (nicht in Fachdatenbanken indexiert) – bitte über Google Scholar manuell prüfen.";
    }

    return {
      ok: false,
      incomplete: false,
      incompleteReason: "",
      status,
      detail,
      source: (substantive && substantive.source) || (attempts[0] && attempts[0].source) || "",
      foundTitle: (substantive && substantive.foundTitle) || "",
    };
  }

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
          return verdict.ok || verdict.retracted ? verdict : null;
        } catch (err) {
          if (err && err.name === "AbortError") throw err;
          attempts.push({
            ok: false,
            incomplete: false,
            incompleteReason: "",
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

      // 2) Gegenprüfung / Fallback für DOIs: Crossref -> DataCite -> OpenAlex -> PubMed
      if (useCrossrefFallback && entry.doi) {
        const okCr = await trySource("Crossref", () => client.lookupCrossrefByDoi(entry.doi, signal));
        if (okCr) return okCr;

        const lastAttempt = attempts[attempts.length - 1];
        if (!lastAttempt || lastAttempt.status === "nicht_gefunden" || lastAttempt.status === "fehler") {
          const okDoi = await tryChain(
            [
              ["DataCite", () => client.lookupDataCiteByDoi(entry.doi, signal)],
              ["OpenAlex", () => client.lookupOpenAlexByDoi(entry.doi, signal)],
              ["PubMed", () => client.lookupPubMedByDoi(entry.doi, signal)],
            ],
            trySource
          );
          if (okDoi) return okDoi;

          // 2b) Falls DOI überall 404 liefert (z. B. Tippfehler/PDF-Umbruch), über Titelsuche absichern
          const hadSubstantiveMismatch = attempts.some(
            (a) => a.status !== "nicht_gefunden" && a.status !== "fehler"
          );
          if (!hadSubstantiveMismatch && entry.title) {
            const okByTitle = await tryChain(buildTitleFallbackSteps(entry, client, signal), trySource);
            if (okByTitle) {
              const reasons = okByTitle.incompleteReason
                ? [`DOI '${entry.doi}' nicht auflösbar`, okByTitle.incompleteReason]
                : [`DOI '${entry.doi}' nicht auflösbar`];
              const incompleteReason = reasons.join(", ");
              return {
                ...okByTitle,
                incomplete: true,
                incompleteReason,
                status: "unvollstaendig",
                detail: `${okByTitle.source}: OK, aber ${incompleteReason} -> ${okByTitle.detail}`,
              };
            }
          }
        }
      }

      // 2b) ClinicalTrials.gov-Studien (NCT-ID mit oder ohne URL) direkt über offizielle API v2 prüfen
      const isClinicalTrialsEntry =
        !entry.doi && !entry.arxivId && !entry.pmcId && !entry.pmid && Boolean(entry.nctId);
      const isClinicalTrialsUrl = Boolean(entry.url) && CLINICAL_TRIALS_URL_RE.test(entry.url);
      if (isClinicalTrialsEntry && useCrossrefFallback && typeof client.lookupClinicalTrialsByNct === "function") {
        const okCt = await trySource("ClinicalTrials.gov", () =>
          client.lookupClinicalTrialsByNct(entry.nctId, signal)
        );
        if (okCt) return okCt;
      }

      // 3) Ohne ID: Titelsuche (S2 -> Crossref -> OpenAlex -> PubMed)
      if (!entry.s2Id && entry.title) {
        const steps = [["S2-Titelsuche", () => client.lookupS2ByTitle(entry, signal)]];
        if (useCrossrefFallback) steps.push(...buildTitleFallbackSteps(entry, client, signal));
        const okTitle = await tryChain(steps, trySource);
        if (okTitle) return okTitle;
      }

      // 3b) Strukturierte Band/Seite-Suche (für Kurzzitate ohne Titel UND als Fallback nach erfolgloser Titelsuche)
      if (
        !entry.s2Id &&
        entry.volume &&
        entry.firstPage &&
        entry.year &&
        entry.firstAuthor &&
        useCrossrefFallback
      ) {
        const labelSuffix = entry.isShortCitation ? "Kurzzitat" : "Band/Seite";
        const shortSteps = [];
        if (typeof client.lookupPubMedByShortCitation === "function") {
          shortSteps.push([`PubMed (${labelSuffix})`, () => client.lookupPubMedByShortCitation(entry, signal)]);
        }
        if (typeof client.lookupOpenAlexByShortCitation === "function") {
          shortSteps.push([`OpenAlex (${labelSuffix})`, () => client.lookupOpenAlexByShortCitation(entry, signal)]);
        }
        const okShort = await tryChain(shortSteps, trySource);
        if (okShort) return okShort;
      }

      // 4) arXiv / PMC / PMID ohne S2-Treffer: Direktabfrage -> Titelsuche
      if (!entry.doi && useCrossrefFallback) {
        const altIdSteps = [];
        if (entry.arxivId) {
          altIdSteps.push(["DataCite", () => client.lookupDataCiteByDoi(`10.48550/arXiv.${entry.arxivId}`, signal)]);
        }
        if (entry.pmid) {
          altIdSteps.push(
            ["OpenAlex (PMID)", () => client.lookupOpenAlexByPmid(entry.pmid, signal)],
            ["PubMed (PMID)", () => client.lookupPubMedByPmid(entry.pmid, signal)]
          );
        }
        if ((entry.arxivId || entry.pmcId || entry.pmid) && entry.title) {
          altIdSteps.push(...buildTitleFallbackSteps(entry, client, signal));
        }
        const okAlt = await tryChain(altIdSteps, trySource);
        if (okAlt) return okAlt;
      }

      // 5) Reine Web-/Behördenquelle ohne DOI/arXiv: serverseitiger Web-URL-Check (HTTP 200 + Titelabgleich)
      if (
        !(isClinicalTrialsEntry && isClinicalTrialsUrl) &&
        !entry.doi &&
        !entry.arxivId &&
        entry.url &&
        useCrossrefFallback &&
        typeof client.lookupWebUrl === "function"
      ) {
        const okWeb = await trySource("Web-URL", () => client.lookupWebUrl(entry.url, signal));
        if (okWeb) return okWeb;
      }

      return summarizeFailure(entry, attempts);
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

      const worker = async () => {
        while (nextIndex < entries.length) {
          if (signal && signal.aborted) {
            throw TextUtils.createAbortError();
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
