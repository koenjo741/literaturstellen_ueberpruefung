(function () {
  "use strict";

  const { CONFIG, TextUtils, ReferenceParser, ApiClient, Verifier, PdfExtractor } = window.LitChecker;

  const SAMPLE_REFERENCES = [
    "1.\tEsteva A, Kuprel B, Novoa RA, Ko J, Swetter SM, Blau HM et al. Dermatologist-level classification of skin cancer with deep neural networks. Nature 2017; 542(7639):115–8. doi: 10.1038/nature21056.",
    "2.\tRajkomar A, Dean J, Kohane I. Machine Learning in Medicine. New England Journal of Medicine; 380(14):1347–58. doi: 10.1056/NEJMra1814259.",
    "3.\tVaswani A, Shazeer N, Parmar N, Uszkoreit J, Jones L, Gomez AN et al. Attention Is All You Need. In: Luxburg U von, Guyon I, Bengio S, Hrsg. Advances in Neural Information Processing Systems 30. Long Beach, CA: Curran Associates, Inc.; 2017. S. 5998–6008.",
    "4.\tMüller K, Beispiel T. Erfundene Studie über Quanten-Homöopathie in der Allgemeinmedizin. J Fake Med 2024; 99(1):1–10. doi: 10.1038/nature21056.",
    "5.\tMustermann M, Fantasie F. Vollständig halluzinierte Publikation ohne reale Existenz. Imaginary Journal 2025; 12(4):100–112. doi: 10.9999/nicht.existent.2025.",
    "6.\tZhao Y, Wei G. Using an improved PSO-SVM model to recognize and classify the image signals. Complexity 2021; 2021(1):8328532. doi: 10.1155/2021/8328532.",
  ].join("\n\n");

  const dom = {
    themeToggle: document.getElementById("themeToggle"),
    pdfDropzone: document.getElementById("pdfDropzone"),
    pdfFileInput: document.getElementById("pdfFileInput"),
    inputRefs: document.getElementById("inputRefs"),
    refsLiveView: document.getElementById("refsLiveView"),
    btnEditRefs: document.getElementById("btnEditRefs"),
    btnVerify: document.getElementById("btnVerify"),
    btnCancel: document.getElementById("btnCancel"),
    btnSample: document.getElementById("btnSample"),
    btnClear: document.getElementById("btnClear"),
    btnCopy: document.getElementById("btnCopy"),
    btnDownload: document.getElementById("btnDownload"),
    parsedCount: document.getElementById("parsedCount"),
    progressWrap: document.getElementById("progressWrap"),
    progressLabel: document.getElementById("progressLabel"),
    progressPct: document.getElementById("progressPct"),
    progressBarFill: document.getElementById("progressBarFill"),
    apiNotice: document.getElementById("apiNotice"),
    kpiTotal: document.getElementById("kpiTotal"),
    kpiOk: document.getElementById("kpiOk"),
    kpiIncomplete: document.getElementById("kpiIncomplete"),
    kpiRetracted: document.getElementById("kpiRetracted"),
    kpiWarn: document.getElementById("kpiWarn"),
    kpiDuration: document.getElementById("kpiDuration"),
    plainOutput: document.getElementById("plainOutput"),
    detailsList: document.getElementById("detailsList"),
    filterTabs: Array.from(document.querySelectorAll(".filter-tab")),
    kpiFilterCards: Array.from(document.querySelectorAll(".kpi-filter")),
  };

  const state = {
    results: [],
    filter: "all",
    abortController: null,
    running: false,
    liveEntryNodes: new Map(),
    focusedRefNum: null,
  };

  function showEditorMode() {
    dom.refsLiveView.hidden = true;
    dom.btnEditRefs.hidden = true;
    dom.inputRefs.hidden = false;
  }

  function renderLiveRefsView(entries) {
    dom.refsLiveView.textContent = "";
    state.liveEntryNodes.clear();
    const frag = document.createDocumentFragment();
    for (const entry of entries) {
      const box = document.createElement("div");
      box.className = "ref-live-entry state-pending";
      box.dataset.refNum = String(entry.num);
      box.textContent = `${entry.num}. ${entry.raw}`;
      state.liveEntryNodes.set(entry.num, box);
      frag.appendChild(box);
    }
    dom.refsLiveView.appendChild(frag);
    dom.inputRefs.hidden = true;
    dom.refsLiveView.hidden = false;
    dom.btnEditRefs.hidden = false;
  }

  const SYNC_FOCUS_TOOLTIP = "Klicken, um diese Literaturstelle in allen 3 Bereichen zu fokussieren";

  function getStatusPillLabel(kind, verdict) {
    if (kind === "retracted") return "Article retracted!";
    if (kind === "warn") return "Manuell nachprüfen!";
    if (kind === "incomplete") return `OK, aber unvollständig (${verdict.incompleteReason})`;
    return "OK";
  }

  function getLiveNoteText(kind, verdict) {
    if (kind === "retracted") return "Achtung: Article retracted! (Artikel wurde zurückgezogen)";
    if (kind === "incomplete" && verdict.incompleteReason) {
      return `Hinweis: Zitat unvollständig – ${verdict.incompleteReason}`;
    }
    return "";
  }

  function getVerdictKind(verdict) {
    if (verdict.retracted) return "retracted";
    if (!verdict.ok) return "warn";
    return verdict.incomplete ? "incomplete" : "ok";
  }

  function getSortedResults() {
    return [...state.results].sort((a, b) => a.entry.num - b.entry.num);
  }

  function scrollWithinContainer(container, target) {
    if (!container || !target) return;
    const cRect = container.getBoundingClientRect();
    const tRect = target.getBoundingClientRect();
    const targetTopInContainer = tRect.top - cRect.top + container.scrollTop;
    const desiredTop = targetTopInContainer - (container.clientHeight - target.offsetHeight) / 2;
    container.scrollTo({ top: Math.max(0, desiredTop), behavior: "smooth" });
  }

  function applyFocusedHighlight(refNum) {
    const key = refNum !== null && refNum !== undefined ? String(refNum) : null;
    for (const container of [dom.refsLiveView, dom.plainOutput, dom.detailsList]) {
      container.querySelectorAll(".is-sync-focused").forEach((el) => el.classList.remove("is-sync-focused"));
      if (key) {
        const match = container.querySelector(`[data-ref-num="${key}"]`);
        if (match) match.classList.add("is-sync-focused");
      }
    }
  }

  function focusReferenceEverywhere(refNum) {
    const num = Number(refNum);
    if (!Number.isFinite(num)) return;
    state.focusedRefNum = num;

    // Falls der Nutzer gerade die Editor-Textarea offen hat, Live-Ansicht wieder einblenden
    if (dom.refsLiveView.hidden && state.liveEntryNodes.has(num)) {
      dom.inputRefs.hidden = true;
      dom.refsLiveView.hidden = false;
      dom.btnEditRefs.hidden = false;
    }

    // Falls die Literaturstelle durch den aktuellen Detail-Filter ausgeblendet ist, auf "Alle" umschalten
    if (!dom.detailsList.querySelector(`[data-ref-num="${num}"]`) && state.filter !== "all") {
      setFilter("all");
    }

    applyFocusedHighlight(num);

    const liveNode = state.liveEntryNodes.get(num);
    const plainNode = dom.plainOutput.querySelector(`[data-ref-num="${num}"]`);
    const detailNode = dom.detailsList.querySelector(`[data-ref-num="${num}"]`);

    scrollWithinContainer(dom.refsLiveView, liveNode);
    scrollWithinContainer(dom.plainOutput, plainNode);
    scrollWithinContainer(dom.detailsList, detailNode);
  }

  function updateLiveRefEntry(entry, verdict) {
    const box = state.liveEntryNodes.get(entry.num);
    if (!box) return;
    const kind = getVerdictKind(verdict);
    const isClickable = kind !== "ok";
    box.className = `ref-live-entry state-${kind}${isClickable ? " ref-sync-target" : ""}${state.focusedRefNum === entry.num ? " is-sync-focused" : ""}`;
    if (isClickable) {
      box.setAttribute("role", "link");
      box.tabIndex = 0;
      box.title = SYNC_FOCUS_TOOLTIP;
    } else {
      box.removeAttribute("role");
      box.removeAttribute("tabindex");
      box.removeAttribute("title");
    }
    const noteText = getLiveNoteText(kind, verdict);
    if (noteText) {
      let note = box.querySelector(".ref-live-note");
      if (!note) {
        note = document.createElement("span");
        note.className = "ref-live-note";
        box.appendChild(note);
      }
      note.textContent = noteText;
    }
  }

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

  function buildDetailItem(entry, verdict) {
    const kind = getVerdictKind(verdict);
    const isClickable = kind !== "ok";
    const item = document.createElement("div");
    item.className = `detail-item status-${kind}${isClickable ? " ref-sync-target" : ""}${state.focusedRefNum === entry.num ? " is-sync-focused" : ""}`;
    item.dataset.refNum = String(entry.num);
    if (isClickable) {
      item.tabIndex = 0;
      item.title = SYNC_FOCUS_TOOLTIP;
    }

    const top = document.createElement("div");
    top.className = "detail-top";

    const numSpan = document.createElement("span");
    numSpan.className = "ref-num";
    numSpan.textContent = TextUtils.formatRefNumber(entry.num);
    top.appendChild(numSpan);

    const statusPill = document.createElement("span");
    statusPill.className = `pill pill-${kind}`;
    statusPill.textContent = getStatusPillLabel(kind, verdict);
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
    if (entry.nctId) {
      links.appendChild(
        createExternalLink(`https://clinicaltrials.gov/study/${encodeURIComponent(entry.nctId)}`, `ClinicalTrials.gov: ${entry.nctId}`)
      );
    }
    if (
      entry.url &&
      !entry.doi &&
      !entry.arxivId &&
      !(entry.nctId && /clinicaltrials\.gov/i.test(entry.url)) &&
      /^https?:\/\//i.test(entry.url)
    ) {
      links.appendChild(createExternalLink(entry.url, "Original-Link öffnen"));
    }
    const scholarQuery = entry.title || entry.raw.slice(0, 140);
    links.appendChild(createExternalLink(`https://scholar.google.com/scholar?q=${encodeURIComponent(scholarQuery)}`, "Google Scholar"));

    item.appendChild(links);
    return item;
  }

  function renderDetails(sortedResults) {
    dom.detailsList.textContent = "";
    const filtered =
      state.filter === "all"
        ? sortedResults
        : sortedResults.filter((r) => getVerdictKind(r.verdict) === state.filter);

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
      frag.appendChild(buildDetailItem(entry, verdict));
    }
    dom.detailsList.appendChild(frag);
  }

  function renderOutputs(elapsedSec = null) {
    const sorted = getSortedResults();
    const counts = { ok: 0, incomplete: 0, retracted: 0, warn: 0 };
    for (const r of sorted) {
      counts[getVerdictKind(r.verdict)]++;
    }

    dom.kpiTotal.textContent = String(sorted.length);
    dom.kpiOk.textContent = String(counts.ok);
    dom.kpiIncomplete.textContent = String(counts.incomplete);
    dom.kpiRetracted.textContent = String(counts.retracted);
    dom.kpiWarn.textContent = String(counts.warn);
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
        const kind = getVerdictKind(r.verdict);
        const isClickable = kind !== "ok";
        const lineText = TextUtils.formatVerdictLine(
          r.entry.num,
          r.verdict.ok,
          kind === "incomplete" ? r.verdict.incompleteReason : "",
          kind === "retracted"
        );
        const el = document.createElement(isClickable ? "a" : "span");
        el.className = `out-${kind}${isClickable ? " ref-sync-link" : ""}${state.focusedRefNum === r.entry.num ? " is-sync-focused" : ""}`;
        el.dataset.refNum = String(r.entry.num);
        if (isClickable) {
          el.href = `#ref-${r.entry.num}`;
          el.title = SYNC_FOCUS_TOOLTIP;
        }
        el.textContent = lineText;
        frag.appendChild(el);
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
    state.focusedRefNum = null;
    state.abortController = new AbortController();
    const { signal } = state.abortController;

    dom.btnVerify.disabled = true;
    dom.btnCancel.disabled = false;
    dom.btnSample.disabled = true;
    dom.btnClear.disabled = true;
    dom.btnEditRefs.disabled = true;
    dom.progressWrap.classList.add("active");
    showNotice("");
    dom.kpiDuration.textContent = "läuft…";
    renderLiveRefsView(entries);
    renderOutputs();

    const threshold = CONFIG.DEFAULT_TITLE_THRESHOLD;
    const concurrency = CONFIG.DEFAULT_CONCURRENCY;
    const useCrossrefFallback = true;

    const client = new ApiClient({
      apiKey: CONFIG.DEFAULT_S2_API_KEY,
      onNotice: (msg) => showNotice(msg),
    });

    const startedAt = performance.now();
    let aborted = false;

    try {
      const parallelSuffix = concurrency > 1 ? ` (${concurrency}× parallel)` : "";
      setProgress(0, entries.length, `Starte Prüfung${parallelSuffix}…`);
      await Verifier.checkEntries(entries, client, {
        concurrency,
        useCrossrefFallback,
        threshold,
        signal,
        onResult: ({ entry, verdict, completed, total }) => {
          state.results.push({ entry, verdict });
          updateLiveRefEntry(entry, verdict);
          setProgress(
            completed,
            total,
            `Geprüft: ${completed}/${total}${parallelSuffix} (zuletzt ${TextUtils.formatRefNumber(entry.num)})…`
          );
          renderOutputs((performance.now() - startedAt) / 1000);
        },
      });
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
      dom.btnEditRefs.disabled = false;
      if (!aborted) {
        renderOutputs((performance.now() - startedAt) / 1000);
      }
    }
  }

  // Initialisierung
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
      showEditorMode();
      function bindSyncFocusContainer(container) {
    const handleActivate = (e) => {
      if (e.target.closest(".detail-links a")) return;
      const target = e.target.closest(".ref-sync-link, .ref-sync-target");
      if (!target || !container.contains(target)) return;
      e.preventDefault();
      focusReferenceEverywhere(target.dataset.refNum);
    };
    container.addEventListener("click", handleActivate);
    container.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        handleActivate(e);
      }
    });
  }

  bindSyncFocusContainer(dom.refsLiveView);
  bindSyncFocusContainer(dom.plainOutput);
  bindSyncFocusContainer(dom.detailsList);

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
  attachDropHandlers(dom.refsLiveView);

  dom.inputRefs.addEventListener("input", updateParsedCount);
  dom.btnVerify.addEventListener("click", runVerification);

  dom.btnCancel.addEventListener("click", () => {
    if (state.abortController) state.abortController.abort();
  });

  dom.btnEditRefs.addEventListener("click", () => {
    if (!state.running) {
      showEditorMode();
      dom.inputRefs.focus();
    }
  });

  dom.btnSample.addEventListener("click", () => {
    dom.inputRefs.value = SAMPLE_REFERENCES;
    showEditorMode();
    function bindSyncFocusContainer(container) {
    const handleActivate = (e) => {
      if (e.target.closest(".detail-links a")) return;
      const target = e.target.closest(".ref-sync-link, .ref-sync-target");
      if (!target || !container.contains(target)) return;
      e.preventDefault();
      focusReferenceEverywhere(target.dataset.refNum);
    };
    container.addEventListener("click", handleActivate);
    container.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        handleActivate(e);
      }
    });
  }

  bindSyncFocusContainer(dom.refsLiveView);
  bindSyncFocusContainer(dom.plainOutput);
  bindSyncFocusContainer(dom.detailsList);

  updateParsedCount();
    showNotice("");
  });

  dom.btnClear.addEventListener("click", () => {
    dom.inputRefs.value = "";
    state.results = [];
    state.focusedRefNum = null;
    showEditorMode();
    function bindSyncFocusContainer(container) {
    const handleActivate = (e) => {
      if (e.target.closest(".detail-links a")) return;
      const target = e.target.closest(".ref-sync-link, .ref-sync-target");
      if (!target || !container.contains(target)) return;
      e.preventDefault();
      focusReferenceEverywhere(target.dataset.refNum);
    };
    container.addEventListener("click", handleActivate);
    container.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        handleActivate(e);
      }
    });
  }

  bindSyncFocusContainer(dom.refsLiveView);
  bindSyncFocusContainer(dom.plainOutput);
  bindSyncFocusContainer(dom.detailsList);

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

  function setFilter(nextFilter) {
    state.filter = nextFilter || "all";
    dom.filterTabs.forEach((t) => t.classList.toggle("active", t.dataset.filter === state.filter));
    dom.kpiFilterCards.forEach((c) => {
      const isActive = c.dataset.filter === state.filter;
      c.classList.toggle("active", isActive);
      c.setAttribute("aria-pressed", String(isActive));
    });
    renderDetails(getSortedResults());
  }

  dom.filterTabs.forEach((tab) => {
    tab.addEventListener("click", () => setFilter(tab.dataset.filter));
  });

  dom.kpiFilterCards.forEach((card) => {
    card.addEventListener("click", () => setFilter(card.dataset.filter));
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setFilter(card.dataset.filter);
      }
    });
  });

  function bindSyncFocusContainer(container) {
    const handleActivate = (e) => {
      if (e.target.closest(".detail-links a")) return;
      const target = e.target.closest(".ref-sync-link, .ref-sync-target");
      if (!target || !container.contains(target)) return;
      e.preventDefault();
      focusReferenceEverywhere(target.dataset.refNum);
    };
    container.addEventListener("click", handleActivate);
    container.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        handleActivate(e);
      }
    });
  }

  bindSyncFocusContainer(dom.refsLiveView);
  bindSyncFocusContainer(dom.plainOutput);
  bindSyncFocusContainer(dom.detailsList);

  updateParsedCount();
})();
