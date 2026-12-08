(function (global) {
  "use strict";

  const PDFJS_VERSION = "4.8.69";
  const PDFJS_CDN_BASE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build`;
  const PDFJS_MODULE_URL = `${PDFJS_CDN_BASE}/pdf.min.mjs`;
  const PDFJS_WORKER_URL = `${PDFJS_CDN_BASE}/pdf.worker.min.mjs`;

  const REF_HEADING_RE =
    /^(?:\d+(?:\.\d+)*\.?\s+)?(?:Selected\s+)?(?:References|Reference\s+List|List\s+of\s+References|Literature\s+Cited|Cited\s+Literature|Literature|Bibliography|Works\s+Cited|Literaturverzeichnis|Literaturangaben|Literatur|Quellenverzeichnis|Quellenangaben|Quellen|Bibliographie|Bibliografie)$/i;

  let pdfjsPromise = null;

  const PdfExtractor = {
    REF_HEADING_RE,

    /**
     * Reconstructs visual text lines from pdf.js textContent items.
     * Preserves 1-column and 2-column reading order by grouping consecutive
     * stream items that share the same baseline (within ±3pt).
     */
    reconstructPageLines(items) {
      if (!Array.isArray(items) || items.length === 0) return "";
      const lines = [];
      let currentLine = "";
      let lastY = null;
      let lastRightX = null;

      for (const item of items) {
        if (!item || typeof item.str !== "string") continue;
        const text = item.str;
        const tr = Array.isArray(item.transform) ? item.transform : null;
        const x = tr ? Number(tr[4]) : null;
        const y = tr ? Number(tr[5]) : null;
        const width = typeof item.width === "number" ? item.width : 0;

        if (text === "" && item.hasEOL) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = "";
          lastY = null;
          lastRightX = null;
          continue;
        }

        const sameVisualLine = lastY !== null && y !== null && Math.abs(y - lastY) <= 3.0;

        if (!sameVisualLine && currentLine.trim()) {
          lines.push(currentLine.trim());
          currentLine = "";
          lastRightX = null;
        }

        if (currentLine && sameVisualLine && x !== null && lastRightX !== null) {
          const gap = x - lastRightX;
          if (gap > 1.5 && !currentLine.endsWith(" ") && !text.startsWith(" ")) {
            currentLine += " ";
          }
        }

        currentLine += text;
        if (y !== null) lastY = y;
        if (x !== null) lastRightX = x + width;

        if (item.hasEOL) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = "";
          lastY = null;
          lastRightX = null;
        }
      }

      if (currentLine.trim()) {
        lines.push(currentLine.trim());
      }
      return lines.join("\n");
    },

    /**
     * Locates the bibliography section in extracted PDF pages.
     * Picks the last standalone References/Literaturverzeichnis heading to skip
     * Table-of-Contents lines, and falls back to full text if no heading exists
     * or if the sliced section yields fewer than 2 parsed references.
     */
    extractReferencesSection(pagesOrText, parser = null) {
      const fullText = Array.isArray(pagesOrText)
        ? pagesOrText.filter(Boolean).join("\n")
        : String(pagesOrText || "");

      const lines = fullText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
      let lastHeadingIdx = -1;
      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim();
        if (REF_HEADING_RE.test(trimmed)) {
          lastHeadingIdx = i;
        }
      }

      if (lastHeadingIdx === -1) {
        return { text: fullText.trim(), usedSectionSlice: false };
      }

      const sliced = lines.slice(lastHeadingIdx).join("\n").trim();
      const refParser = parser || (global.LitChecker && global.LitChecker.ReferenceParser);
      if (refParser && typeof refParser.parse === "function") {
        const slicedCount = refParser.parse(sliced).length;
        if (slicedCount < 2) {
          const fullCount = refParser.parse(fullText).length;
          if (fullCount > slicedCount) {
            return { text: fullText.trim(), usedSectionSlice: false };
          }
        }
      }

      return { text: sliced, usedSectionSlice: true };
    },

    async loadPdfJs() {
      if (pdfjsPromise) return pdfjsPromise;
      pdfjsPromise = (async () => {
        const pdfjsLib = await import(PDFJS_MODULE_URL);
        if (pdfjsLib && pdfjsLib.GlobalWorkerOptions) {
          try {
            const resp = await fetch(PDFJS_WORKER_URL);
            if (resp.ok) {
              const blob = new Blob([await resp.text()], { type: "application/javascript" });
              pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(blob);
            } else {
              pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
            }
          } catch (_) {
            pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
          }
        }
        return pdfjsLib;
      })().catch((err) => {
        pdfjsPromise = null;
        throw err;
      });
      return pdfjsPromise;
    },

    async extractFromFile(file, { onProgress = null } = {}) {
      if (!file) throw new Error("Keine PDF-Datei ausgewählt.");
      const isPdf =
        file.type === "application/pdf" ||
        (typeof file.name === "string" && /\.pdf$/i.test(file.name));
      if (!isPdf) {
        throw new Error("Bitte eine gültige PDF-Datei (.pdf) auswählen.");
      }

      if (onProgress) onProgress(0, 1, "Lade PDF-Engine (lokal im Browser)…");
      const pdfjsLib = await this.loadPdfJs();
      const arrayBuffer = await file.arrayBuffer();
      const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
      const pdf = await loadingTask.promise;
      const pageCount = pdf.numPages;
      const pages = [];

      for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
        if (onProgress) {
          onProgress(pageNum - 1, pageCount, `Lese PDF-Seite ${pageNum} von ${pageCount}…`);
        }
        const page = await pdf.getPage(pageNum);
        const content = await page.getTextContent();
        pages.push(this.reconstructPageLines(content.items));
      }

      if (onProgress) onProgress(pageCount, pageCount, "Extrahiere Literaturverzeichnis…");
      const { text, usedSectionSlice } = this.extractReferencesSection(pages);
      const refParser = global.LitChecker && global.LitChecker.ReferenceParser;
      const detectedCount = refParser ? refParser.parse(text).length : 0;

      return {
        text,
        pageCount,
        usedSectionSlice,
        detectedCount,
      };
    },
  };

  global.LitChecker = Object.assign(global.LitChecker || {}, { PdfExtractor });
})(typeof window !== "undefined" ? window : globalThis);
