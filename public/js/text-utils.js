(function (global) {
  "use strict";

  const CONFIG = Object.freeze({
    DEFAULT_S2_API_KEY: "",
    S2_PROXY_PAPER_URL: "/api/s2/paper",
    S2_PROXY_SEARCH_URL: "/api/s2/search",
    S2_PAPER_URL: "https://api.semanticscholar.org/graph/v1/paper",
    S2_SEARCH_URL: "https://api.semanticscholar.org/graph/v1/paper/search",
    S2_FIELDS: "paperId,title,year,externalIds,authors",
    CROSSREF_URL: "https://api.crossref.org/works",
    DATACITE_URL: "https://api.datacite.org/dois",
    OPENALEX_URL: "https://api.openalex.org/works",
    PUBMED_ESEARCH_URL: "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi",
    PUBMED_ESUMMARY_URL: "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi",
    PUBMED_TOOL: "literaturstellen_pruefer",
    URL_CHECK_PROXY_URL: "/api/url-check",
    DEFAULT_TITLE_THRESHOLD: 0.85,
    DEFAULT_CONCURRENCY: 3,
    MAX_CONCURRENCY: 6,
    YEAR_TOLERANCE: 1,
    S2_GAP_WITH_KEY_MS: 1500,
    S2_GAP_NO_KEY_MS: 3000,
    S2_COOLDOWN_MS: 30000,
    CROSSREF_GAP_MS: 250,
    DATACITE_GAP_MS: 250,
    OPENALEX_GAP_MS: 200,
    PUBMED_GAP_MS: 500,
    WEB_URL_GAP_MS: 300,
    REF_HEADING_PATTERN:
      "^(?:\\d+(?:\\.\\d+)*\\.?\\s+)?(?:Selected\\s+)?(?:References|Reference\\s+List|List\\s+of\\s+References|Literature\\s+Cited|Cited\\s+Literature|Literature|Bibliography|Works\\s+Cited|Literaturverzeichnis|Literaturangaben|Literatur|Quellenverzeichnis|Quellenangaben|Quellen|Bibliographie|Bibliografie)$",
  });

  const CHAR_TRANSLIT = Object.freeze({
    "ß": "ss",
    "ø": "o",
    "Ø": "o",
    "æ": "ae",
    "Æ": "ae",
    "œ": "oe",
    "Œ": "oe",
    "ł": "l",
    "Ł": "l",
    "đ": "d",
    "Đ": "d",
  });

  const TextUtils = {
    normalize(str) {
      if (!str) return "";
      const replaced = String(str).replace(/[ßøØæÆœŒłŁđĐ]/g, (ch) => CHAR_TRANSLIT[ch] || ch);
      return replaced
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
    },

    cleanMarkup(str) {
      if (!str) return "";
      return String(str)
        .replace(/<[^>]+>/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    },

    /**
     * Iterative Ratcliff/Obershelp similarity (compatible with Python difflib.SequenceMatcher.ratio).
     * Time complexity: O(n * m) worst-case on short titles; zero recursion overflow risk.
     */
    sequenceMatcherRatio(a, b) {
      if (!a && !b) return 1.0;
      if (!a || !b) return 0.0;
      if (a === b) return 1.0;

      let matches = 0;
      const stack = [[0, a.length, 0, b.length]];

      while (stack.length > 0) {
        const [alo, ahi, blo, bhi] = stack.pop();
        let bestLen = 0;
        let bestI = alo;
        let bestJ = blo;

        const prev = new Int32Array(bhi - blo + 1);
        const curr = new Int32Array(bhi - blo + 1);

        for (let i = alo; i < ahi; i++) {
          const ca = a.charCodeAt(i);
          curr.fill(0);
          for (let j = blo; j < bhi; j++) {
            if (ca === b.charCodeAt(j)) {
              const len = prev[j - blo] + 1;
              curr[j - blo + 1] = len;
              if (len > bestLen) {
                bestLen = len;
                bestI = i - len + 1;
                bestJ = j - len + 1;
              }
            }
          }
          prev.set(curr);
        }

        if (bestLen > 0) {
          matches += bestLen;
          if (alo < bestI && blo < bestJ) {
            stack.push([alo, bestI, blo, bestJ]);
          }
          if (bestI + bestLen < ahi && bestJ + bestLen < bhi) {
            stack.push([bestI + bestLen, ahi, bestJ + bestLen, bhi]);
          }
        }
      }

      return (2.0 * matches) / (a.length + b.length);
    },

    titleSimilarity(a, b) {
      const na = this.normalize(a);
      const nb = this.normalize(b);
      if (!na || !nb) return 0.0;
      if (na === nb) return 1.0;
      const [shortStr, longStr] = na.length <= nb.length ? [na, nb] : [nb, na];
      if (shortStr.length >= 12 && longStr.includes(shortStr)) {
        return 0.95;
      }
      return this.sequenceMatcherRatio(na, nb);
    },

    formatRefNumber(num) {
      return String(num).padStart(3, "0");
    },

    formatVerdictLine(num, ok, incompleteReason = "", retracted = false) {
      const prefix = this.formatRefNumber(num);
      if (retracted) return `${prefix} --- Article retracted!`;
      if (!ok) return `${prefix} --- Manuell nachprüfen!`;
      if (incompleteReason) return `${prefix} --- OK, aber Zitat unvollständig: ${incompleteReason}`;
      return `${prefix} --- OK`;
    },

    createAbortError() {
      const err = new Error("Aborted");
      err.name = "AbortError";
      return err;
    },
  };

  global.LitChecker = Object.assign(global.LitChecker || {}, {
    CONFIG,
    TextUtils,
  });
})(typeof window !== "undefined" ? window : globalThis);
