(function (global) {
  "use strict";

  const { CONFIG, TextUtils } = global.LitChecker;

  const RETRACTED_TITLE_RE = /^(?:\[?\s*retracted\b|retraction\s*(?:note|notice|of)\b)/i;
  const RETRACTED_PREFIX_RE = /^(?:\[?\s*retracted\s*\]?\s*:?\s*)/i;

  function hasRetractedTitle(titles) {
    return Array.isArray(titles) && titles.some((t) => RETRACTED_TITLE_RE.test(String(t || "").trim()));
  }

  function stripRetractedPrefix(str) {
    return String(str || "").replace(RETRACTED_PREFIX_RE, "").trim();
  }

  const Evaluator = {
    candidateFromS2(item) {
      if (!item || !item.title) return null;
      const years = new Set();
      if (item.year) years.add(Number(item.year));
      const authors = (item.authors || []).map((a) => a.name || "").filter(Boolean);
      const titles = [item.title];
      return { source: "Semantic Scholar", titles, years, authors, isRetracted: hasRetractedTitle(titles) };
    },

    candidateFromCrossref(msg) {
      if (!msg) return null;
      const titles = (msg.title || []).map((t) => TextUtils.cleanMarkup(t)).filter(Boolean);
      const subs = (msg.subtitle || []).map((t) => TextUtils.cleanMarkup(t)).filter(Boolean);
      if (titles.length === 0) return null;
      if (subs.length > 0) {
        titles.push(`${titles[0]}: ${subs[0]}`);
      }

      const years = new Set();
      for (const key of ["issued", "published-print", "published-online", "published"]) {
        const parts = msg[key] && msg[key]["date-parts"];
        if (parts && parts[0] && parts[0][0]) {
          years.add(Number(parts[0][0]));
        }
      }

      const authors = (msg.author || [])
        .map((a) => `${a.given || ""} ${a.family || ""}`.trim() || a.name || "")
        .filter(Boolean);

      const hasRetractionUpdate =
        (Array.isArray(msg["update-to"]) &&
          msg["update-to"].some((u) => u && /retract/i.test(String(u.type || u.label || "")))) ||
        Boolean(msg.relation && Array.isArray(msg.relation["is-retracted-by"]) && msg.relation["is-retracted-by"].length > 0);
      const isRetracted = hasRetractionUpdate || hasRetractedTitle(titles);

      return { source: "Crossref", titles, years, authors, isRetracted };
    },

    candidateFromDataCite(payload) {
      const attrs = payload && payload.data && payload.data.attributes;
      if (!attrs) return null;
      const titles = (attrs.titles || [])
        .map((t) => TextUtils.cleanMarkup(t && t.title ? t.title : ""))
        .filter(Boolean);
      if (titles.length === 0) return null;

      const years = new Set();
      if (attrs.publicationYear) years.add(Number(attrs.publicationYear));
      const authors = (attrs.creators || [])
        .map((c) => `${c.givenName || ""} ${c.familyName || ""}`.trim() || c.name || "")
        .filter(Boolean);

      return { source: "DataCite", titles, years, authors };
    },

    candidateFromOpenAlex(work) {
      if (!work || !work.title) return null;
      const title = TextUtils.cleanMarkup(work.title);
      if (!title) return null;
      const years = new Set();
      if (work.publication_year) years.add(Number(work.publication_year));
      const authors = (work.authorships || [])
        .map((a) => (a && a.author && a.author.display_name) || a.raw_author_name || "")
        .filter(Boolean);
      const titles = [title];
      const isRetracted = Boolean(work.is_retracted) || hasRetractedTitle(titles);
      return { source: "OpenAlex", titles, years, authors, isRetracted };
    },

    candidateFromPubMed(doc) {
      if (!doc || !doc.title || doc.error) return null;
      const title = TextUtils.cleanMarkup(doc.title).replace(/\.$/, "").trim();
      if (!title) return null;

      const years = new Set();
      for (const field of [doc.pubdate, doc.epubdate, doc.sortpubdate]) {
        const m = String(field || "").match(/\b((?:19|20)\d{2})\b/);
        if (m) years.add(Number(m[1]));
      }

      const authors = (doc.authors || [])
        .map((a) => (a && a.name) || "")
        .filter(Boolean);

      const titles = [title];
      const isRetracted =
        (Array.isArray(doc.pubtype) && doc.pubtype.some((p) => /retract/i.test(String(p || "")))) ||
        hasRetractedTitle(titles);

      return { source: "PubMed", titles, years, authors, isRetracted };
    },

    candidateFromWebUrl(payload, sourceName = "Web-URL") {
      if (!payload || !payload.ok || !Array.isArray(payload.titles) || payload.titles.length === 0) {
        return null;
      }
      const titles = payload.titles.map((t) => TextUtils.cleanMarkup(t)).filter(Boolean);
      if (titles.length === 0) return null;
      return {
        source: sourceName,
        titles,
        years: new Set(),
        authors: [],
        requireTitleMatch: true,
        allowMissingYear: true,
      };
    },

    candidateFromClinicalTrials(payload) {
      return this.candidateFromWebUrl(payload, "ClinicalTrials.gov");
    },

    bestByTitle(entry, candidates, threshold = CONFIG.DEFAULT_TITLE_THRESHOLD) {
      const usable = (candidates || []).filter((c) => c && c.titles && c.titles.length > 0);
      if (usable.length === 0 || !entry.title) return null;

      let best = null;
      let bestScore = -1;
      const normAuthor = entry.firstAuthor ? TextUtils.normalize(entry.firstAuthor) : "";

      for (const cand of usable) {
        const titleSim = Math.max(...cand.titles.map((t) => TextUtils.titleSimilarity(entry.title, t)));
        let score = titleSim;

        if (titleSim >= threshold) {
          if (entry.year && cand.years && cand.years.size > 0) {
            const yearMatches = Array.from(cand.years).some(
              (y) => Math.abs(y - entry.year) <= CONFIG.YEAR_TOLERANCE
            );
            if (yearMatches) score += 0.2;
          }
          if (normAuthor.length >= 2 && cand.authors && cand.authors.length > 0) {
            if (TextUtils.normalize(cand.authors.join(" ")).includes(normAuthor)) {
              score += 0.2;
            }
          }
        }

        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      return best;
    },

    evaluate(entry, candidate, sourceLabel, threshold = CONFIG.DEFAULT_TITLE_THRESHOLD) {
      if (!candidate) {
        return {
          ok: false,
          status: "nicht_gefunden",
          detail: `${sourceLabel}: kein Treffer`,
          source: sourceLabel,
          foundTitle: "",
        };
      }

      const titles = candidate.titles.filter((t) => t && t.trim());
      const foundTitle = titles[0] || "";
      const problems = [];
      let status = "ok";

      // Sonderfall: Literaturstelle ohne Autorenangabe (beginnt direkt mit dem Artikeltitel, z. B. BMJ #1)
      const rawStart = (entry.raw || "").split(/\.\s+/)[0] || "";
      const rawStartsWithTitle =
        rawStart.length >= 20 &&
        titles.some((t) => TextUtils.titleSimilarity(rawStart, t) >= threshold);

      if (!rawStartsWithTitle && entry.title && titles.length > 0) {
        const entryTitleClean = stripRetractedPrefix(entry.title) || entry.title;
        const sim = Math.max(
          ...titles.flatMap((t) => [
            TextUtils.titleSimilarity(entry.title, t),
            TextUtils.titleSimilarity(entryTitleClean, stripRetractedPrefix(t) || t),
          ])
        );
        if (sim < threshold) {
          problems.push(`Titel weicht ab (Ähnlichkeit ${Math.round(sim * 100)}%)`);
          status = "titel_abweichend";
        }
      } else if (candidate.requireTitleMatch && !rawStartsWithTitle && !entry.title) {
        problems.push("Kein prüfbarer Titel in der Literaturstelle erkannt");
        status = "titel_abweichend";
      }

      if (entry.year && candidate.years && candidate.years.size > 0) {
        const yearsArr = Array.from(candidate.years).sort((a, b) => a - b);
        const yearOk = yearsArr.some((y) => Math.abs(y - entry.year) <= CONFIG.YEAR_TOLERANCE);
        if (!yearOk) {
          problems.push(`Jahr weicht ab (Referenz ${entry.year}, Quelle ${yearsArr.join("/")})`);
          if (status === "ok") status = "jahr_abweichend";
        }
      }

      if (!rawStartsWithTitle && entry.firstAuthor && candidate.authors && candidate.authors.length > 0) {
        const normAuthor = TextUtils.normalize(entry.firstAuthor);
        const normCandAuthors = TextUtils.normalize(candidate.authors.join(" "));
        if (normAuthor.length >= 2 && !normCandAuthors.includes(normAuthor)) {
          problems.push(`Erstautor '${entry.firstAuthor}' nicht in Autorenliste der Quelle`);
          if (status === "ok") status = "autor_abweichend";
        }
      }

      const yearsSorted = Array.from(candidate.years || []).sort((a, b) => a - b);
      const foundDesc =
        `'${foundTitle.slice(0, 95)}'` +
        (yearsSorted.length > 0 ? ` (${yearsSorted.join(", ")})` : "");

      if (problems.length > 0) {
        return {
          ok: false,
          retracted: false,
          incomplete: false,
          incompleteReason: "",
          status,
          detail: `${sourceLabel}: ${problems.join("; ")} -> gefunden: ${foundDesc}`,
          source: sourceLabel,
          foundTitle,
        };
      }

      const isRetracted = Boolean(candidate.isRetracted) || hasRetractedTitle(titles);
      if (isRetracted) {
        return {
          ok: false,
          retracted: true,
          incomplete: false,
          incompleteReason: "",
          status: "retracted",
          detail: `${sourceLabel}: Article retracted! Artikel wurde offiziell zurückgezogen -> ${foundDesc}`,
          source: sourceLabel,
          foundTitle,
        };
      }

      const missingFields = [];
      if (!entry.year && yearsSorted.length > 0 && !candidate.allowMissingYear) {
        missingFields.push("Publikationsjahr fehlt");
      }

      if (missingFields.length > 0) {
        const incompleteReason = missingFields.join(", ");
        return {
          ok: true,
          retracted: false,
          incomplete: true,
          incompleteReason,
          status: "unvollstaendig",
          detail: `${sourceLabel}: OK, aber Zitat unvollständig (${incompleteReason}) -> gefunden: ${foundDesc}`,
          source: sourceLabel,
          foundTitle,
        };
      }

      const shortTag = entry.isShortCitation && !sourceLabel.includes("Kurzzitat") ? " (Kurzzitat)" : "";
      return {
        ok: true,
        retracted: false,
        incomplete: false,
        incompleteReason: "",
        status: "ok",
        detail: `${sourceLabel}${shortTag}: passt -> ${foundDesc}`,
        source: sourceLabel,
        foundTitle,
      };
    },
  };

  global.LitChecker = Object.assign(global.LitChecker || {}, { Evaluator });
})(typeof window !== "undefined" ? window : globalThis);
