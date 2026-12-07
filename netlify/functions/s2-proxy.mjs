/**
 * Netlify Function: Serverseitiger Proxy für die Semantic Scholar Graph API v1.
 *
 * Vorteile:
 *  - S2_API_KEY bleibt sicher in den Netlify-Umgebungsvariablen (nie im Browser oder GitHub).
 *  - Keine Browser-CORS-Fehler bei 404/429-Antworten von Semantic Scholar.
 *
 * Routen:
 *  - GET /api/s2/paper?id=DOI:...&fields=...
 *  - GET /api/s2/search?query=...&fields=...&limit=5
 */

const S2_BASE = "https://api.semanticscholar.org/graph/v1/paper";
const DEFAULT_FIELDS = "paperId,title,year,externalIds,authors";

function readApiKey(req) {
  const clientKey = (req.headers.get("x-api-key") || "").trim();
  if (clientKey) return clientKey;
  if (typeof globalThis.Netlify !== "undefined" && globalThis.Netlify?.env?.get) {
    return (globalThis.Netlify.env.get("S2_API_KEY") || "").trim();
  }
  if (typeof process !== "undefined" && process.env) {
    return (process.env.S2_API_KEY || "").trim();
  }
  return "";
}

export default async function handler(req) {
  if (req.method !== "GET") {
    return Response.json({ error: "Method Not Allowed" }, { status: 405 });
  }

  const url = new URL(req.url);
  const fields = url.searchParams.get("fields") || DEFAULT_FIELDS;
  let targetUrl = "";

  if (url.pathname.endsWith("/paper")) {
    const id = (url.searchParams.get("id") || "").trim();
    if (!id || id.length > 260) {
      return Response.json({ error: "Ungültiger oder fehlender Parameter 'id'." }, { status: 400 });
    }
    targetUrl = `${S2_BASE}/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}`;
  } else if (url.pathname.endsWith("/search")) {
    const query = (url.searchParams.get("query") || "").trim();
    if (!query || query.length > 350) {
      return Response.json({ error: "Ungültiger oder fehlender Parameter 'query'." }, { status: 400 });
    }
    const limit = Math.min(10, Math.max(1, parseInt(url.searchParams.get("limit") || "5", 10) || 5));
    targetUrl = `${S2_BASE}/search?query=${encodeURIComponent(query)}&fields=${encodeURIComponent(fields)}&limit=${limit}`;
  } else {
    return Response.json({ error: "Unbekannter Endpunkt." }, { status: 404 });
  }

  const upstreamHeaders = { Accept: "application/json" };
  const apiKey = readApiKey(req);
  if (apiKey) {
    upstreamHeaders["x-api-key"] = apiKey;
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: "GET",
      headers: upstreamHeaders,
    });

    const body = await upstream.text();
    const respHeaders = new Headers({
      "Content-Type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
      "Cache-Control": upstream.status === 200 ? "public, max-age=300" : "no-store",
    });
    const retryAfter = upstream.headers.get("retry-after");
    if (retryAfter) {
      respHeaders.set("Retry-After", retryAfter);
    }

    return new Response(body, {
      status: upstream.status,
      headers: respHeaders,
    });
  } catch (err) {
    return Response.json(
      { error: "Upstream-Fehler bei Semantic Scholar", detail: err?.message || "Unbekannter Fehler" },
      { status: 502 }
    );
  }
}

export const config = {
  path: ["/api/s2/paper", "/api/s2/search"],
};
