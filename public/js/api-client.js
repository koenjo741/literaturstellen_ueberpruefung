(function (global) {
  "use strict";

  const { CONFIG, TextUtils, Evaluator } = global.LitChecker;

  const BUCKET_GAPS = Object.freeze({
    crossref: CONFIG.CROSSREF_GAP_MS,
    datacite: CONFIG.DATACITE_GAP_MS,
    openalex: CONFIG.OPENALEX_GAP_MS,
    pubmed: CONFIG.PUBMED_GAP_MS,
    web: CONFIG.WEB_URL_GAP_MS,
  });

  function sanitizePubMedToken(value, maxLen) {
    return String(value || "")
      .replace(/["[\]():;–—\-]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxLen);
  }

  class ApiClient {
    constructor({ apiKey = "", fetchImpl = null, onNotice = null, useS2Proxy = null } = {}) {
      this.apiKey = (apiKey || "").trim();
      this.fetchImpl = fetchImpl || global.fetch.bind(global);
      this.onNotice = onNotice || (() => {});
      this.useS2Proxy =
        typeof useS2Proxy === "boolean"
          ? useS2Proxy
          : typeof global.location !== "undefined" && /^https?:$/i.test(global.location.protocol);
      this.keyRejected = false;
      this.nextSlotAt = { s2: 0, crossref: 0, datacite: 0, openalex: 0, pubmed: 0, web: 0 };
      this.s2Consecutive429 = 0;
      this.s2CooldownUntil = 0;
      this.cache = new Map();
      this.inFlight = new Map();
    }

    getBucketGap(bucket) {
      if (bucket === "s2") {
        return this.apiKey && !this.keyRejected
          ? CONFIG.S2_GAP_WITH_KEY_MS
          : CONFIG.S2_GAP_NO_KEY_MS;
      }
      return BUCKET_GAPS[bucket] ?? CONFIG.CROSSREF_GAP_MS;
    }

    async sleep(ms, signal) {
      if (ms <= 0) return;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (signal) signal.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          reject(TextUtils.createAbortError());
        };
        if (signal) {
          if (signal.aborted) {
            onAbort();
          } else {
            signal.addEventListener("abort", onAbort, { once: true });
          }
        }
      });
    }

    async throttle(bucket, gapMs, signal) {
      // Synchrone Slot-Reservierung verhindert Race-Conditions bei parallelen Workern
      const now = Date.now();
      const nextAllowed = Math.max(now, this.nextSlotAt[bucket] || 0);
      this.nextSlotAt[bucket] = nextAllowed + gapMs;
      const waitMs = nextAllowed - now;
      if (waitMs > 0) {
        await this.sleep(waitMs, signal);
      }
    }

    isS2InCooldown() {
      return Date.now() < this.s2CooldownUntil;
    }

    async fetchJson(url, { bucket, headers = {}, retries = 1, signal } = {}) {
      const cacheKey = `${bucket}:${url}`;
      if (this.cache.has(cacheKey)) {
        return this.cache.get(cacheKey);
      }
      if (this.inFlight.has(cacheKey)) {
        return this.inFlight.get(cacheKey);
      }

      const workPromise = (async () => {
        let delay = 2000;
        let lastError = "Unbekannter Fehler";

        for (let attempt = 0; attempt <= retries; attempt++) {
          await this.throttle(bucket, this.getBucketGap(bucket), signal);

          const reqHeaders = { ...headers };
          if (bucket === "s2" && this.apiKey && !this.keyRejected) {
            reqHeaders["x-api-key"] = this.apiKey;
          }

          let resp;
          try {
            resp = await this.fetchImpl(url, { method: "GET", headers: reqHeaders, signal });
          } catch (err) {
            if (err && err.name === "AbortError") throw err;
            lastError =
              bucket === "s2"
                ? "S2 nicht erreichbar / Rate-Limit"
                : (err && err.message) || "Netzwerkfehler";
            if (attempt < retries) {
              await this.sleep(delay, signal);
              delay *= 2;
              continue;
            }
            break;
          }

          if (resp.status === 200) {
            if (bucket === "s2") this.s2Consecutive429 = 0;
            const data = await resp.json();
            this.cache.set(cacheKey, data);
            return data;
          }

          if (resp.status === 404) {
            const ct = (resp.headers && resp.headers.get && resp.headers.get("content-type")) || "";
            if (bucket === "s2" && this.useS2Proxy && url.startsWith("/api/s2/") && !ct.includes("application/json")) {
              this.useS2Proxy = false;
              throw new Error("PROXY_UNAVAILABLE");
            }
            this.cache.set(cacheKey, null);
            return null;
          }

          if ((resp.status === 401 || resp.status === 403) && bucket === "s2" && this.apiKey && !this.keyRejected) {
            this.keyRejected = true;
            this.onNotice("Semantic-Scholar-Key wurde abgelehnt – es wird ohne Key weitergeprüft.");
            continue;
          }

          if (resp.status === 429) {
            lastError = "HTTP 429 (Rate-Limit)";
            if (bucket === "s2") {
              this.s2Consecutive429 += 1;
              if (this.s2Consecutive429 >= 2) {
                this.s2CooldownUntil = Date.now() + CONFIG.S2_COOLDOWN_MS;
                this.onNotice(
                  "Semantic Scholar meldet derzeit Rate-Limit (HTTP 429) – nutze Crossref-Fallback während der Abkühlphase."
                );
                throw new Error(lastError);
              }
            }
            const retryAfter = parseFloat((resp.headers && resp.headers.get && resp.headers.get("Retry-After")) || "");
            const waitMs = Number.isFinite(retryAfter) ? Math.min(retryAfter * 1000, 6000) : delay;
            await this.sleep(waitMs, signal);
            delay *= 2;
            continue;
          }

          if (resp.status >= 500 && resp.status < 600) {
            lastError = `HTTP ${resp.status}`;
            await this.sleep(delay, signal);
            delay *= 2;
            continue;
          }

          throw new Error(`HTTP ${resp.status}`);
        }

        throw new Error(lastError);
      })();

      this.inFlight.set(cacheKey, workPromise);
      try {
        return await workPromise;
      } finally {
        this.inFlight.delete(cacheKey);
      }
    }

    async fetchS2(proxyUrl, directUrl, signal) {
      if (this.isS2InCooldown()) {
        throw new Error("S2-Cooldown aktiv (Rate-Limit)");
      }
      if (this.useS2Proxy) {
        try {
          return await this.fetchJson(proxyUrl, { bucket: "s2", signal });
        } catch (err) {
          if (!err || err.message !== "PROXY_UNAVAILABLE") throw err;
        }
      }
      return this.fetchJson(directUrl, { bucket: "s2", signal });
    }

    async lookupS2ById(s2Id, signal) {
      const encodedId = encodeURIComponent(s2Id);
      const encodedFields = encodeURIComponent(CONFIG.S2_FIELDS);
      const data = await this.fetchS2(
        `${CONFIG.S2_PROXY_PAPER_URL}?id=${encodedId}&fields=${encodedFields}`,
        `${CONFIG.S2_PAPER_URL}/${encodedId}?fields=${encodedFields}`,
        signal
      );
      return Evaluator.candidateFromS2(data);
    }

    async lookupS2ByTitle(entry, signal) {
      if (!entry.title) return null;
      const encodedQuery = encodeURIComponent(entry.title.slice(0, 300));
      const encodedFields = encodeURIComponent(CONFIG.S2_FIELDS);
      const data = await this.fetchS2(
        `${CONFIG.S2_PROXY_SEARCH_URL}?query=${encodedQuery}&fields=${encodedFields}&limit=5`,
        `${CONFIG.S2_SEARCH_URL}?query=${encodedQuery}&fields=${encodedFields}&limit=5`,
        signal
      );
      if (!data || !Array.isArray(data.data)) return null;
      return Evaluator.bestByTitle(entry, data.data.map((item) => Evaluator.candidateFromS2(item)));
    }

    async lookupCrossrefByDoi(doi, signal) {
      const url = `${CONFIG.CROSSREF_URL}/${encodeURIComponent(doi)}`;
      const data = await this.fetchJson(url, { bucket: "crossref", signal });
      return data && data.message ? Evaluator.candidateFromCrossref(data.message) : null;
    }

    async lookupCrossrefByTitle(entry, signal) {
      if (!entry.title) return null;
      const params = new URLSearchParams();
      params.set("query.title", entry.title.slice(0, 300));
      if (entry.firstAuthor && entry.firstAuthor.length >= 2) {
        params.set("query.author", entry.firstAuthor.slice(0, 80));
      }
      params.set("rows", "10");
      const url = `${CONFIG.CROSSREF_URL}?${params.toString()}`;
      const data = await this.fetchJson(url, { bucket: "crossref", signal });
      const items = data && data.message && Array.isArray(data.message.items) ? data.message.items : [];
      return Evaluator.bestByTitle(entry, items.map((m) => Evaluator.candidateFromCrossref(m)));
    }

    async lookupDataCiteByDoi(doi, signal) {
      const url = `${CONFIG.DATACITE_URL}/${encodeURIComponent(doi)}`;
      const data = await this.fetchJson(url, { bucket: "datacite", signal });
      return data ? Evaluator.candidateFromDataCite(data) : null;
    }

    async lookupDataCiteByTitle(entry, signal) {
      if (!entry.title) return null;
      const cleanTitle = entry.title.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 220);
      if (!cleanTitle) return null;
      const parts = [`titles.title:"${cleanTitle}"`];
      if (entry.firstAuthor && entry.firstAuthor.length >= 2) {
        const cleanAuthor = entry.firstAuthor.replace(/["\\:()]/g, "").trim().slice(0, 60);
        if (cleanAuthor) parts.push(`creators.name:${cleanAuthor}`);
      }
      const params = new URLSearchParams({
        query: parts.join(" AND "),
        "page[size]": "5",
      });
      const url = `${CONFIG.DATACITE_URL}?${params.toString()}`;
      const data = await this.fetchJson(url, { bucket: "datacite", signal });
      const items = data && Array.isArray(data.data) ? data.data : [];
      return Evaluator.bestByTitle(entry, items.map((item) => Evaluator.candidateFromDataCite({ data: item })));
    }

    async lookupOpenAlexByDoi(doi, signal) {
      const url = `${CONFIG.OPENALEX_URL}/https://doi.org/${encodeURIComponent(doi)}?select=id,title,publication_year,authorships,is_retracted`;
      const data = await this.fetchJson(url, { bucket: "openalex", signal });
      return data ? Evaluator.candidateFromOpenAlex(data) : null;
    }

    async lookupOpenAlexByPmid(pmid, signal) {
      const url = `${CONFIG.OPENALEX_URL}/pmid:${encodeURIComponent(pmid)}?select=id,title,publication_year,authorships,is_retracted`;
      const data = await this.fetchJson(url, { bucket: "openalex", signal });
      return data ? Evaluator.candidateFromOpenAlex(data) : null;
    }

    async lookupOpenAlexByTitle(entry, signal) {
      if (!entry.title) return null;
      const params = new URLSearchParams();
      params.set("search", entry.title.slice(0, 300));
      params.set("per-page", "8");
      params.set("select", "id,title,publication_year,authorships,is_retracted");
      const url = `${CONFIG.OPENALEX_URL}?${params.toString()}`;
      const data = await this.fetchJson(url, { bucket: "openalex", signal });
      const results = data && Array.isArray(data.results) ? data.results : [];
      return Evaluator.bestByTitle(entry, results.map((w) => Evaluator.candidateFromOpenAlex(w)));
    }

    async lookupOpenAlexByShortCitation(entry, signal) {
      if (!entry.firstAuthor || !entry.volume || !entry.firstPage || !entry.year) return null;
      const vol = String(entry.volume).replace(/[^A-Za-z0-9\-]/g, "");
      const page = String(entry.firstPage).replace(/[^A-Za-z0-9\-]/g, "");
      if (!vol || !page) return null;
      const params = new URLSearchParams({
        filter: `biblio.volume:${vol},biblio.first_page:${page},publication_year:${entry.year}`,
        "per-page": "5",
        select: "id,title,publication_year,authorships,is_retracted",
      });
      const url = `${CONFIG.OPENALEX_URL}?${params.toString()}`;
      const data = await this.fetchJson(url, { bucket: "openalex", signal });
      const results = data && Array.isArray(data.results) ? data.results : [];
      const normAuthor = TextUtils.normalize(entry.firstAuthor);
      for (const item of results) {
        const cand = Evaluator.candidateFromOpenAlex(item);
        if (!cand) continue;
        if (
          normAuthor.length >= 2 &&
          cand.authors.length > 0 &&
          TextUtils.normalize(cand.authors.join(" ")).includes(normAuthor)
        ) {
          return cand;
        }
      }
      return null;
    }

    async fetchPubMedSummaries(pmids, signal) {
      if (!pmids || pmids.length === 0) return [];
      const params = new URLSearchParams({
        db: "pubmed",
        id: pmids.join(","),
        retmode: "json",
        tool: CONFIG.PUBMED_TOOL,
      });
      const url = `${CONFIG.PUBMED_ESUMMARY_URL}?${params.toString()}`;
      const data = await this.fetchJson(url, { bucket: "pubmed", signal });
      const res = data && data.result;
      if (!res) return [];
      return pmids.map((id) => Evaluator.candidateFromPubMed(res[String(id)])).filter(Boolean);
    }

    async searchPubMedIds(term, signal) {
      const params = new URLSearchParams({
        db: "pubmed",
        term,
        retmode: "json",
        retmax: "5",
        sort: "relevance",
        tool: CONFIG.PUBMED_TOOL,
      });
      const url = `${CONFIG.PUBMED_ESEARCH_URL}?${params.toString()}`;
      const data = await this.fetchJson(url, { bucket: "pubmed", signal });
      const ids = data && data.esearchresult && Array.isArray(data.esearchresult.idlist)
        ? data.esearchresult.idlist
        : [];
      return ids.slice(0, 5);
    }

    async lookupPubMedByPmid(pmid, signal) {
      const candidates = await this.fetchPubMedSummaries([pmid], signal);
      return candidates[0] || null;
    }

    async lookupPubMedByDoi(doi, signal) {
      const ids = await this.searchPubMedIds(`${doi}[AID]`, signal);
      if (ids.length === 0) return null;
      const candidates = await this.fetchPubMedSummaries([ids[0]], signal);
      return candidates[0] || null;
    }

    async lookupPubMedByTitle(entry, signal) {
      if (!entry.title) return null;
      const cleanTitle = sanitizePubMedToken(entry.title, 220);
      if (!cleanTitle) return null;

      const parts = [`${cleanTitle}[Title]`];
      if (entry.firstAuthor && entry.firstAuthor.length >= 2) {
        const cleanAuthor = sanitizePubMedToken(entry.firstAuthor, 60);
        if (cleanAuthor) parts.push(`${cleanAuthor}[Author]`);
      }
      if (entry.year) {
        parts.push(`${entry.year - 1}:${entry.year + 1}[PDAT]`);
      }

      let ids = await this.searchPubMedIds(parts.join(" AND "), signal);
      if (ids.length === 0 && parts.length > 1) {
        ids = await this.searchPubMedIds(`${cleanTitle}[Title]`, signal);
      }
      if (ids.length === 0) return null;

      const candidates = await this.fetchPubMedSummaries(ids, signal);
      return Evaluator.bestByTitle(entry, candidates);
    }

    async lookupPubMedByShortCitation(entry, signal) {
      if (!entry.firstAuthor || !entry.volume || !entry.firstPage || !entry.year) return null;
      const cleanAuthor = sanitizePubMedToken(entry.firstAuthor, 60);
      if (!cleanAuthor) return null;
      const term = `${cleanAuthor}[Author] AND ${entry.volume}[VI] AND ${entry.firstPage}[PG] AND ${entry.year}[DP]`;
      const ids = await this.searchPubMedIds(term, signal);
      if (ids.length === 0) return null;
      const candidates = await this.fetchPubMedSummaries(ids.slice(0, 3), signal);
      return candidates[0] || null;
    }

    async lookupWebUrl(url, signal) {
      if (!url || !/^https?:\/\//i.test(url) || !this.useS2Proxy) return null;
      const proxyUrl = `${CONFIG.URL_CHECK_PROXY_URL}?url=${encodeURIComponent(url)}`;
      const data = await this.fetchJson(proxyUrl, { bucket: "web", retries: 0, signal });
      if (!data) return null;
      if (!data.ok) {
        if (data.httpStatus >= 400) {
          throw new Error(`HTTP ${data.httpStatus} (Link nicht erreichbar / veraltet)`);
        }
        if (data.error) {
          throw new Error(data.error);
        }
        return null;
      }
      return Evaluator.candidateFromWebUrl(data);
    }

    async lookupClinicalTrialsByNct(nctId, signal) {
      if (!nctId || !/^NCT\d{6,10}$/i.test(nctId) || !this.useS2Proxy) return null;
      const cleanNct = nctId.toUpperCase();
      const ctUrl = `https://clinicaltrials.gov/study/${cleanNct}`;
      const proxyUrl = `${CONFIG.URL_CHECK_PROXY_URL}?url=${encodeURIComponent(ctUrl)}`;
      const data = await this.fetchJson(proxyUrl, { bucket: "web", retries: 0, signal });
      if (!data) return null;
      if (!data.ok) {
        if (data.httpStatus === 404) {
          throw new Error(`Studie ${cleanNct} auf ClinicalTrials.gov nicht gefunden (HTTP 404)`);
        }
        if (data.httpStatus >= 400) {
          throw new Error(`HTTP ${data.httpStatus} (ClinicalTrials.gov nicht erreichbar)`);
        }
        if (data.error) {
          throw new Error(data.error);
        }
        return null;
      }
      return Evaluator.candidateFromClinicalTrials(data);
    }
  }

  global.LitChecker = Object.assign(global.LitChecker || {}, { ApiClient });
})(typeof window !== "undefined" ? window : globalThis);
