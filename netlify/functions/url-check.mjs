const MAX_REDIRECTS = 3;
const MAX_BODY_BYTES = 131072; // 128 KB
const FETCH_TIMEOUT_MS = 6000;
const USER_AGENT =
  "Mozilla/5.0 (compatible; LiteraturstellenPruefer/1.17; +https://literaturstellenueberpruefung.netlify.app)";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "public, max-age=300",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

export function isPublicHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return null;

  // Block localhost & internal/private hostnames
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return null;
  }

  // Block IPv4 private, loopback, link-local, CGNAT, and unspecified ranges
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return null;
    }
  }

  // Block IPv6 loopback, link-local, unique-local, and IPv4-mapped addresses
  if (host.includes(":")) {
    if (
      host === "::1" ||
      host === "::" ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe80") ||
      host.startsWith("::ffff:")
    ) {
      return null;
    }
  }

  return parsed;
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\s+/g, " ")
    .trim();
}

export function extractHtmlTitles(html) {
  if (!html) return [];
  const raw = [];

  const metaPatterns = [
    /<meta[^>]+(?:property|name)=["'](?:og:title|twitter:title|citation_title|dc\.title)["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:title|twitter:title|citation_title|dc\.title)["']/gi,
  ];
  for (const re of metaPatterns) {
    let m;
    while ((m = re.exec(html)) !== null) {
      const cleaned = decodeHtmlEntities(m[1]);
      if (cleaned) raw.push(cleaned);
    }
  }

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch) {
    const t = decodeHtmlEntities(titleMatch[1]);
    if (t) {
      raw.push(t);
      // Auch Variante ohne Seiten-Suffix ("Titel | FDA", "Titel - WHO") aufnehmen
      const stripped = t.replace(/\s+[|\-–—]\s+[^|\-–—]{2,45}$/, "").trim();
      if (stripped && stripped !== t && stripped.length >= 10) {
        raw.push(stripped);
      }
    }
  }

  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1Match) {
    const h1 = decodeHtmlEntities(h1Match[1]);
    if (h1 && h1.length >= 6) raw.push(h1);
  }

  const h2Match = html.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
  if (h2Match) {
    const h2 = decodeHtmlEntities(h2Match[1]);
    if (h2 && h2.length >= 6) {
      raw.push(h2);
      // CRAN-Paketüberschriften ("tmle: Targeted Maximum Likelihood Estimation") auch ohne Präfix aufnehmen
      const colonIdx = h2.indexOf(": ");
      if (colonIdx > 0 && colonIdx <= 25 && h2.length - colonIdx - 2 >= 8) {
        raw.push(h2.slice(colonIdx + 2).trim());
      }
    }
  }

  return Array.from(new Set(raw));
}

export function extractPdfMetadataTitle(pdfText) {
  if (!pdfText) return [];
  const m = String(pdfText).match(/\/Title\s*\(([^()\\]{4,200})\)/);
  if (!m) return [];
  const cleaned = m[1].replace(/\s+/g, " ").trim();
  return cleaned.length >= 4 ? [cleaned] : [];
}

export function extractClinicalTrialsId(rawUrl) {
  const m = String(rawUrl || "").match(
    /^https?:\/\/(?:www\.)?clinicaltrials\.gov\/(?:study|ct2\/show)\/(NCT\d{6,10})\b/i
  );
  return m ? m[1].toUpperCase() : null;
}

export function extractClinicalTrialsTitles(payload) {
  const id = payload && payload.protocolSection && payload.protocolSection.identificationModule;
  if (!id) return [];
  const titles = [];
  const brief = typeof id.briefTitle === "string" ? id.briefTitle.trim() : "";
  const official = typeof id.officialTitle === "string" ? id.officialTitle.trim() : "";
  const acronym = typeof id.acronym === "string" ? id.acronym.trim() : "";
  if (brief) titles.push(brief);
  if (official && official !== brief) titles.push(official);
  if (acronym && brief) {
    titles.push(`${acronym}: ${brief}`);
    titles.push(`${brief} (${acronym})`);
  }
  return Array.from(new Set(titles));
}

async function readLimitedText(resp, maxBytes) {
  if (!resp.body || typeof resp.body.getReader !== "function") {
    return (await resp.text()).slice(0, maxBytes);
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let text = "";
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore cancel errors
    }
  }
  return text;
}

export default async function handler(req) {
  if (req.method !== "GET") {
    return jsonResponse({ error: "Method Not Allowed" }, 405);
  }

  const reqUrl = new URL(req.url);
  const targetRaw = (reqUrl.searchParams.get("url") || "").trim();
  const initialParsed = isPublicHttpUrl(targetRaw);
  if (!initialParsed) {
    return jsonResponse({ error: "Invalid or disallowed URL" }, 400);
  }

  let currentUrl = initialParsed.toString();
  let resp = null;

  // ClinicalTrials.gov ist eine SPA (HTML enthält keinen Studientitel) -> offizielle REST API v2 nutzen
  const nctId = extractClinicalTrialsId(currentUrl);
  if (nctId) {
    try {
      const ctResp = await fetch(
        `https://clinicaltrials.gov/api/v2/studies/${encodeURIComponent(nctId)}`,
        {
          method: "GET",
          headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        }
      );
      if (ctResp.ok) {
        const payload = await ctResp.json();
        const titles = extractClinicalTrialsTitles(payload);
        return jsonResponse(
          { ok: true, httpStatus: 200, contentType: "application/json", titles, finalUrl: currentUrl },
          200
        );
      }
      if (ctResp.status === 404) {
        return jsonResponse(
          { ok: false, httpStatus: 404, contentType: "application/json", titles: [], finalUrl: currentUrl },
          200
        );
      }
    } catch {
      // Fallback auf regulären HTTP-Abruf
    }
  }

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      resp = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml,application/pdf;q=0.8,*/*;q=0.5",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });

      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get("location");
        if (!loc || hop === MAX_REDIRECTS) break;
        let nextResolved;
        try {
          nextResolved = new URL(loc, currentUrl).toString();
        } catch {
          return jsonResponse({ error: "Invalid redirect target" }, 502);
        }
        const safeNext = isPublicHttpUrl(nextResolved);
        if (!safeNext) {
          return jsonResponse({ error: "Disallowed redirect target" }, 403);
        }
        currentUrl = safeNext.toString();
        continue;
      }
      break;
    }

    if (!resp) {
      return jsonResponse({ ok: false, httpStatus: 0, titles: [], finalUrl: currentUrl }, 200);
    }

    const httpStatus = resp.status;
    const contentType = (resp.headers.get("content-type") || "").toLowerCase();

    if (httpStatus < 200 || httpStatus >= 300) {
      return jsonResponse({ ok: false, httpStatus, contentType, titles: [], finalUrl: currentUrl }, 200);
    }

    let titles = [];
    if (contentType.includes("text/html") || contentType.includes("application/xhtml")) {
      const html = await readLimitedText(resp, MAX_BODY_BYTES);
      titles = extractHtmlTitles(html);
    } else if (contentType.includes("application/pdf")) {
      const pdfHead = await readLimitedText(resp, MAX_BODY_BYTES);
      titles = extractPdfMetadataTitle(pdfHead);

      // CRAN-Paket-PDFs (z. B. cran.r-project.org/web/packages/tmle/tmle.pdf): Paketseite index.html für offiziellen Titel abrufen
      const cranMatch = currentUrl.match(
        /^https?:\/\/cran\.r-project\.org\/web\/packages\/([A-Za-z0-9._-]+)\/\1\.pdf$/i
      );
      if (cranMatch) {
        try {
          const idxResp = await fetch(
            `https://cran.r-project.org/web/packages/${encodeURIComponent(cranMatch[1])}/index.html`,
            {
              method: "GET",
              headers: { "User-Agent": USER_AGENT, Accept: "text/html" },
              signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            }
          );
          if (idxResp.ok) {
            const idxHtml = await readLimitedText(idxResp, MAX_BODY_BYTES);
            titles = Array.from(new Set([...titles, ...extractHtmlTitles(idxHtml)]));
          }
        } catch {
          // ignore companion lookup errors
        }
      }
    }

    return jsonResponse({ ok: true, httpStatus, contentType, titles, finalUrl: currentUrl }, 200);
  } catch (err) {
    return jsonResponse(
      {
        ok: false,
        httpStatus: 0,
        titles: [],
        finalUrl: currentUrl,
        error: err && err.name === "TimeoutError" ? "Timeout" : "Fetch failed",
      },
      200
    );
  }
}

export const config = {
  path: "/api/url-check",
};
