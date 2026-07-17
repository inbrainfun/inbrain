/**
 * Inbrain Prediction Terminal — server.
 *
 * A small Bun HTTP server that serves the terminal UI and proxies real-time
 * prediction-market data from Polymarket (live markets, public search, and
 * on-chain price history) with short-lived in-memory caching. All numbers are
 * real — nothing is mocked.
 */

const PORT = Number(process.env.PORT ?? 3000);
const PUBLIC_DIR = new URL("./public/", import.meta.url).pathname;

interface CacheEntry {
  data: unknown;
  fetchedAt: number;
}

const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 30_000;

async function cached<T>(key: string, fn: () => Promise<T>, ttl = CACHE_TTL_MS): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.fetchedAt < ttl) {
    return hit.data as T;
  }
  const data = await fn();
  cache.set(key, { data, fetchedAt: Date.now() });
  return data;
}

// ─── Polymarket types ───

interface PolyNestedMarket {
  id: string;
  question: string;
  slug?: string;
  volume24hr?: number;
  volumeNum?: number;
  liquidityNum?: number;
  outcomePrices?: string;
  clobTokenIds?: string;
  endDate?: string;
}

interface PolyEvent {
  id: string;
  title: string;
  slug: string;
  volume24hr?: number;
  volume?: number;
  markets?: PolyNestedMarket[];
}

interface Signal {
  id: string;
  platform: "polymarket";
  question: string;
  eventTitle: string;
  url: string;
  yesProbability: number;
  volume24h: number;
  volume: number;
  liquidity: number;
  clobTokenId: string | null;
  endDate?: string;
}

const jsonArr = (s?: string): string[] => {
  try {
    const v = JSON.parse(s ?? "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

const yesPrice = (m: PolyNestedMarket): number => {
  const p = parseFloat(jsonArr(m.outcomePrices)[0] ?? "");
  return Number.isFinite(p) ? p : NaN;
};

// Pick one representative market per event: prefer a contested one (10-90%)
// with the most volume, so a feed/search result set stays diverse.
function pickMarket(e: PolyEvent): Signal | null {
  const markets = (e.markets ?? [])
    .map((m) => ({ m, p: yesPrice(m), v: m.volume24hr ?? m.volumeNum ?? 0 }))
    .filter((x) => Number.isFinite(x.p));
  if (markets.length === 0) return null;

  const contested = markets
    .filter((x) => x.p >= 0.1 && x.p <= 0.9)
    .sort((a, b) => b.v - a.v);
  const pick = contested[0] ?? markets.sort((a, b) => b.v - a.v)[0];

  return {
    id: e.id,
    platform: "polymarket",
    question: pick.m.question,
    eventTitle: e.title,
    url: `https://polymarket.com/event/${e.slug}`,
    yesProbability: pick.p,
    volume24h: Math.round(e.volume24hr ?? pick.m.volume24hr ?? 0),
    volume: Math.round(Number(e.volume ?? pick.m.volumeNum ?? 0)),
    liquidity: Math.round(Number(pick.m.liquidityNum ?? 0)),
    clobTokenId: jsonArr(pick.m.clobTokenIds)[0] ?? null,
    endDate: pick.m.endDate,
  };
}

// ─── live feed (top markets by 24h volume) ───

async function fetchPolymarkets(): Promise<Signal[]> {
  return cached("polymarket", async () => {
    const res = await fetch(
      "https://gamma-api.polymarket.com/events?" +
        new URLSearchParams({
          active: "true",
          closed: "false",
          limit: "30",
          order: "volume24hr",
          ascending: "false",
        }),
      { signal: AbortSignal.timeout(10_000) },
    );
    if (!res.ok) throw new Error(`polymarket ${res.status}`);
    const events = (await res.json()) as PolyEvent[];
    return events
      .filter((e) => e.title && (e.markets?.length ?? 0) > 0)
      .slice(0, 24)
      .map(pickMarket)
      .filter((x): x is Signal => x !== null);
  });
}

// ─── public search (real query → real markets) ───

async function searchPolymarket(q: string): Promise<Signal[]> {
  const query = q.trim().slice(0, 80);
  if (!query) return fetchPolymarkets();
  return cached(
    `search:${query.toLowerCase()}`,
    async () => {
      const res = await fetch(
        "https://gamma-api.polymarket.com/public-search?" +
          new URLSearchParams({ q: query, limit_per_type: "12" }),
        { signal: AbortSignal.timeout(10_000) },
      );
      if (!res.ok) throw new Error(`search ${res.status}`);
      const data = (await res.json()) as { events?: PolyEvent[] };
      return (data.events ?? [])
        .filter((e) => e.title && (e.markets?.length ?? 0) > 0)
        .map(pickMarket)
        .filter((x): x is Signal => x !== null)
        .sort((a, b) => b.volume24h - a.volume24h)
        .slice(0, 8);
    },
    60_000,
  );
}

// ─── real on-chain price history (chart) ───

async function priceHistory(token: string, interval: string): Promise<unknown> {
  if (!/^\d+$/.test(token)) throw new Error("bad token");
  const iv = ["1h", "6h", "1d", "1w", "1m", "max"].includes(interval) ? interval : "1w";
  return cached(
    `hist:${token}:${iv}`,
    async () => {
      const res = await fetch(
        "https://clob.polymarket.com/prices-history?" +
          new URLSearchParams({ market: token, interval: iv, fidelity: "180" }),
        { signal: AbortSignal.timeout(10_000) },
      );
      if (!res.ok) throw new Error(`history ${res.status}`);
      const data = (await res.json()) as { history?: Array<{ t: number; p: number }> };
      return { history: data.history ?? [] };
    },
    60_000,
  );
}

// ─── HTTP server ───

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=15",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;

    try {
      if (path === "/api/markets") {
        return json({ polymarket: await fetchPolymarkets() });
      }
      if (path === "/api/search") {
        return json({ results: await searchPolymarket(url.searchParams.get("q") ?? "") });
      }
      if (path === "/api/history") {
        const token = url.searchParams.get("token") ?? "";
        const interval = url.searchParams.get("interval") ?? "1w";
        return json(await priceHistory(token, interval));
      }
      if (path === "/api/health") {
        return json({ ok: true, service: "inbrain-terminal", ts: Date.now() });
      }
    } catch (err) {
      return json({ error: String(err) }, 502);
    }

    let filePath = path === "/" ? "/index.html" : path;
    filePath = filePath.replace(/\.\./g, "");
    const file = Bun.file(PUBLIC_DIR + filePath.slice(1));
    if (await file.exists()) {
      const ext = filePath.slice(filePath.lastIndexOf("."));
      const cacheControl =
        ext === ".html" ? "no-store"
        : ext === ".js" || ext === ".css" ? "no-cache"
        : "public, max-age=3600";
      return new Response(file, {
        headers: {
          "Content-Type": MIME[ext] ?? "application/octet-stream",
          "Cache-Control": cacheControl,
        },
      });
    }

    return new Response(Bun.file(PUBLIC_DIR + "index.html"), {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  },
});

console.log(`[inbrain-terminal] live on http://localhost:${PORT}`);
