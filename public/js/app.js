(function () {
  "use strict";

  const { CONFIG, TextUtils, ReferenceParser, ApiClient, Verifier, PdfExtractor } = window.LitChecker;

  const SAMPLE_REFERENCES = [
    "1.\tEsteva A, Kuprel B, Novoa RA, Ko J, Swetter SM, Blau HM et al. Dermatologist-level classification of skin cancer with deep neural networks. Nature 2017; 542(7639):115–8. doi: 10.1038/nature21056.",
    "2.\tRajkomar A, Dean J, Kohane I. Machine Learning in Medicine. New England Journal of Medicine 2019; 380(14):1347–58. doi: 10.1056/NEJMra1814259.",
    "3.\tVaswani A, Shazeer N, Parmar N, Uszkoreit J, Jones L, Gomez AN et al. Attention Is All You Need. In: Luxburg U von, Guyon I, Bengio S, Hrsg. Advances in Neural Information Processing Systems 30. Long Beach, CA: Curran Associates, Inc.; 2017. S. 5998–6008.",
    "4.\tMüller K, Beispiel T. Erfundene Studie über Quanten-Homöopathie in der Allgemeinmedizin. J Fake Med 2024; 99(1):1–10. doi: 10.1038/nature21056.",
    "5.\tMustermann M, Fantasie F. Vollständig halluzinierte Publikation ohne reale Existenz. Imaginary Journal 2025; 12(4):100–112. doi: 10.9999/nicht.existent.2025.",
  ].join("\n");

  const dom = {
    themeToggle: document.getElementById("themeToggle"),
    pdfDropzone: document.getElementById("pdfDropzone"),
    pdfFileInput: document.getElementById("pdfFileInput"),
    inputRefs: document.getElementById("inputRefs"),
    btnVerify: document.getElementById("btnVerify"),
    btnCancel: document.getElementById("btnCancel"),
    btnSample: document.getElementById("btnSample"),
    btnClear: document.getElementById("btnClear"),
    btnCopy: document.getElementById("btnCopy"),
    btnDownload: document.getElementById("btnDownload"),
    parsedCount: document.getElementById("parsedCount"),
    apiKeyInput: document.getElementById("apiKeyInput"),
    thresholdInput: document.getElementById("thresholdInput"),
    crossrefFallbackInput: document.getElementById("crossrefFallbackInput"),
    progressWrap: document.getElementById("progressWrap"),
    progressLabel: document.getElementById("progressLabel"),
    progressPct: document.getElementById("progressPct"),
    progressBarFill: document.getElementById("progressBarFill"),
    apiNotice: document.getElementById("apiNotice"),
    kpiTotal: document.getElementById("kpiTotal"),
    kpiOk: document.getElementById("kpiOk"),
    kpiWarn: document.getElementById("kpiWarn"),
    kpiDuration: document.getElementById("kpiDuration"),
    plainOutput: document.getElementById("plainOutput"),
    detailsList: document.getElementById("detailsList"),
    filterTabs: Array.from(document.querySelectorAll(".filter-tab")),
  };

  const state = {
    results: [],
    filter: "all",
    abortController: null,
    running: false,
  };

  function createExternalLink(href, label) {
    const a = document.createElement("a");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = label;
    return a;
  }

  function applyTheme(theme) {
    const isLight = theme === "light";
    document.documentElement.setAttribute("data-theme", isLight ? "light" : "dark");
    dom.themeToggle.textContent = isLight ? "🌙 Dunkel" : "☀ Hell";
    dom.themeToggle.setAttribute("aria-pressed", String(!isLight));
    try {
      localStorage.setItem("litchecker_theme", isLight ? "light" : "dark");
    } catch (_) {}
  }

  function updateParsedCount() {
    const entries = ReferenceParser.parse(dom.inputRefs.value);
    dom.parsedCount.textContent = `${entries.length} Literaturstelle${entries.length === 1 ? "" : "n"} erkannt`;
  }

  function showNotice(msg) {
    if (!msg) {
      dom.apiNotice.classList.remove("active");
      dom.apiNotice.textContent = "";
      return;
    }
    dom.apiNotice.textContent = msg;
    dom.apiNotice.classList.add("active");
  }

  function setProgress(done, total, label) {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    dom.progressLabel.textContent = label;
    dom.progressPct.textContent = `${pct}% (${done}/${total})`;
    dom.progressBarFill.style.width = `${pct}%`;
  }

  function renderDetails(sortedResults) {
    dom.detailsList.textContent = "";
    const filtered = sortedResults.filter((r) => {
      if (state.filter === "ok") return r.verdict.ok;
      if (state.filter === "warn") return !r.verdict.ok;
      return true;
    });

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent =
        sortedResults.length === 0
          ? "Füge oben ein Literaturverzeichnis ein und klicke auf „Literaturstellen prüfen“."
          : "Keine Einträge für diesen Filter.";
      dom.detailsList.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const { entry, verdict } of filtered) {
      const item = document.createElement("div");
      item.className = `detail-item ${verdict.ok ? "status-ok" : "status-warn"}`;

      const top = document.createElement("div");
      top.className = "detail-top";

      const numSpan = document.createElement("span");
      numSpan.className = "ref-num";
      numSpan.textContent = TextUtils.formatRefNumber(entry.num);
      top.appendChild(numSpan);

      const statusPill = document.createElement("span");
      statusPill.className = `pill ${verdict.ok ? "pill-ok" : "pill-warn"}`;
      statusPill.textContent = verdict.ok ? "OK" : "Manuell nachprüfen!";
      top.appendChild(statusPill);

      if (verdict.source) {
        const srcPill = document.createElement("span");
        srcPill.className = "pill pill-source";
        srcPill.textContent = verdict.source;
        top.appendChild(srcPill);
      }

      item.appendChild(top);

      const reason = document.createElement("div");
      reason.className = "detail-reason";
      reason.textContent = verdict.detail;
      item.appendChild(reason);

      const rawDiv = document.createElement("div");
      rawDiv.className = "detail-raw";
      rawDiv.textContent = entry.raw;
      item.appendChild(rawDiv);

      const links = document.createElement("div");
      links.className = "detail-links";
      if (entry.doi) links.appendChild(createExternalLink(`https://doi.org/${encodeURI(entry.doi)}`, `DOI: ${entry.doi}`));
      if (entry.arxivId) links.appendChild(createExternalLink(`https://arxiv.org/abs/${encodeURIComponent(entry.arxivId)}`, `arXiv: ${entry.arxivId}`));
      if (entry.pmid) links.appendChild(createExternalLink(`https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(entry.pmid)}/`, `PubMed: ${entry.pmid}`));
      if (entry.url && !entry.doi && !entry.arxivId && /^https?:\/\//i.test(entry.url)) {
        links.appendChild(createExternalLink(entry.url, "Original-Link öffnen"));
      }
      const scholarQuery = entry.title || entry.raw.slice(0, 140);
      links.appendChild(createExternalLink(`https://scholar.google.com/scholar?q=${encodeURIComponent(scholarQuery)}`, "Google Scholar"));

      item.appendChild(links);
      frag.appendChild(item);
    }

    dom.detailsList.appendChild(frag);
  }

  function renderOutputs(elapsedSec = null) {
    const sorted = [...state.results].sort((a, b) => a.entry.num - b.entry.num);
    const okCount = sorted.filter((r) => r.verdict.ok).length;
    const warnCount = sorted.length - okCount;

    dom.kpiTotal.textContent = String(sorted.length);
    dom.kpiOk.textContent = String(okCount);
    dom.kpiWarn.textContent = String(warnCount);
    if (elapsedSec !== null) {
      dom.kpiDuration.textContent = `${elapsedSec.toFixed(1)} s`;
    }

    if (sorted.length === 0) {
      dom.plainOutput.textContent = "Noch keine Ergebnisse.";
      dom.btnCopy.disabled = true;
      dom.btnDownload.disabled = true;
    } else {
      dom.plainOutput.textContent = "";
      const frag = document.createDocumentFragment();
      sorted.forEach((r, idx) => {
        const span = document.createElement("span");
        span.className = r.verdict.ok ? "out-ok" : "out-warn";
        span.textContent = TextUtils.formatVerdictLine(r.entry.num, r.verdict.ok);
        frag.appendChild(span);
        if (idx < sorted.length - 1) {
          frag.appendChild(document.createTextNode("\n"));
        }
      });
      dom.plainOutput.appendChild(frag);
      dom.btnCopy.disabled = false;
      dom.btnDownload.disabled = false;
    }

    renderDetails(sorted);
  }

  async function runVerification() {
    const entries = ReferenceParser.parse(dom.inputRefs.value);
    if (entries.length === 0) {
      showNotice("Bitte zuerst ein Literaturverzeichnis in das Eingabefeld einfügen.");
      return;
    }

    state.running = true;
    state.results = [];
    state.abortController = new AbortController();
    const { signal } = state.abortController;

    dom.btnVerify.disabled = true;
    dom.btnCancel.disabled = false;
    dom.btnSample.disabled = true;
    dom.btnClear.disabled = true;
    dom.progressWrap.classList.add("active");
    showNotice("");
    dom.kpiDuration.textContent = "läuft…";
    renderOutputs();

    const thresholdRaw = parseFloat(dom.thresholdInput.value);
    const threshold = Number.isFinite(thresholdRaw)
      ? Math.min(1.0, Math.max(0.5, thresholdRaw))
      : CONFIG.DEFAULT_TITLE_THRESHOLD;
    const useCrossrefFallback = dom.crossrefFallbackInput.checked;

    const client = new ApiClient({
      apiKey: dom.apiKeyInput.value,
      onNotice: (msg) => showNotice(msg),
    });

    const startedAt = performance.now();
    let aborted = false;

    try {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        setProgress(i, entries.length, `Prüfe ${TextUtils.formatRefNumber(entry.num)}…`);
        const verdict = await Verifier.checkEntry(entry, client, {
          useCrossrefFallback,
          threshold,
          signal,
        });
        state.results.push({ entry, verdict });
        renderOutputs((performance.now() - startedAt) / 1000);
      }
      setProgress(entries.length, entries.length, "Prüfung abgeschlossen.");
    } catch (err) {
      if (err && err.name === "AbortError") {
        aborted = true;
        setProgress(state.results.length, entries.length, "Abgebrochen.");
        showNotice("Prüfung durch Benutzer abgebrochen.");
      } else {
        showNotice(`Unerwarteter Fehler: ${err && err.message ? err.message : String(err)}`);
      }
    } finally {
      state.running = false;
      state.abortController = null;
      dom.btnVerify.disabled = false;
      dom.btnCancel.disabled = true;
      dom.btnSample.disabled = false;
      dom.btnClear.disabled = false;
      if (!aborted) {
        renderOutputs((performance.now() - startedAt) / 1000);
      }
    }
  }

  // Initialisierung
  try {
    const savedKey = localStorage.getItem("litchecker_s2_api_key");
    dom.apiKeyInput.value = savedKey !== null ? savedKey : CONFIG.DEFAULT_S2_API_KEY;
  } catch (_) {
    dom.apiKeyInput.value = CONFIG.DEFAULT_S2_API_KEY;
  }

  dom.apiKeyInput.addEventListener("change", () => {
    try {
      localStorage.setItem("litchecker_s2_api_key", dom.apiKeyInput.value.trim());
    } catch (_) {}
  });

  applyTheme(document.documentElement.getAttribute("data-theme") || "dark");

  dom.themeToggle.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    applyTheme(current === "dark" ? "light" : "dark");
  });

  async function handlePdfFile(file) {
    if (!file || state.running) return;
    dom.progressWrap.classList.add("active");
    showNotice("");
    try {
      const { text, pageCount, usedSectionSlice, detectedCount } = await PdfExtractor.extractFromFile(file, {
        onProgress: (done, total, label) => setProgress(done, total, label),
      });
      dom.inputRefs.value = text;
      updateParsedCount();
      dom.progressWrap.classList.remove("active");
      const scopeHint = usedSectionSlice ? "Literaturverzeichnis automatisch erkannt" : "gesamter PDF-Text übernommen";
      showNotice(
        `PDF „${file.name}“ (${pageCount} Seite${pageCount === 1 ? "" : "n"}) lokal eingelesen (${scopeHint}) – ${detectedCount} Literaturstelle${detectedCount === 1 ? "" : "n"} erkannt. Klicke auf „Literaturstellen prüfen“.`
      );
    } catch (err) {
      dom.progressWrap.classList.remove("active");
      showNotice(`PDF-Import fehlgeschlagen: ${(err && err.message) || String(err)}`);
    } finally {
      dom.pdfFileInput.value = "";
    }
  }

  dom.pdfDropzone.addEventListener("click", () => {
    if (!state.running) dom.pdfFileInput.click();
  });

  dom.pdfDropzone.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && !state.running) {
      e.preventDefault();
      dom.pdfFileInput.click();
    }
  });

  dom.pdfFileInput.addEventListener("change", () => {
    const file = dom.pdfFileInput.files && dom.pdfFileInput.files[0];
    if (file) handlePdfFile(file);
  });

  const attachDropHandlers = (el) => {
    el.addEventListener("dragover", (e) => {
      e.preventDefault();
      dom.pdfDropzone.classList.add("drag-over");
    });
    el.addEventListener("dragleave", () => {
      dom.pdfDropzone.classList.remove("drag-over");
    });
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      dom.pdfDropzone.classList.remove("drag-over");
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handlePdfFile(file);
    });
  };

  attachDropHandlers(dom.pdfDropzone);
  attachDropHandlers(dom.inputRefs);

  dom.inputRefs.addEventListener("input", updateParsedCount);
  dom.btnVerify.addEventListener("click", runVerification);

  dom.btnCancel.addEventListener("click", () => {
    if (state.abortController) state.abortController.abort();
  });

  dom.btnSample.addEventListener("click", () => {
    dom.inputRefs.value = SAMPLE_REFERENCES;
    updateParsedCount();
    showNotice("");
  });

  dom.btnClear.addEventListener("click", () => {
    dom.inputRefs.value = "";
    state.results = [];
    updateParsedCount();
    dom.progressWrap.classList.remove("active");
    dom.kpiDuration.textContent = "–";
    showNotice("");
    renderOutputs();
  });

  dom.btnCopy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(dom.plainOutput.textContent);
      const orig = dom.btnCopy.textContent;
      dom.btnCopy.textContent = "Kopiert!";
      setTimeout(() => {
        dom.btnCopy.textContent = orig;
      }, 1500);
    } catch (_) {
      showNotice("Kopieren in die Zwischenablage nicht möglich – bitte Text manuell markieren.");
    }
  });

  dom.btnDownload.addEventListener("click", () => {
    const blob = new Blob([dom.plainOutput.textContent + "\n"], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "literaturpruefung_ergebnis.txt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  dom.filterTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      dom.filterTabs.forEach((t) => t.classList.remove("active"));
      tab.classList.add("active");
      state.filter = tab.dataset.filter;
      const sorted = [...state.results].sort((a, b) => a.entry.num - b.entry.num);
      renderDetails(sorted);
    });
  });

  updateParsedCount();
})();
