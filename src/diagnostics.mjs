import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_BASE_URL,
  DEFAULT_DIAGNOSTICS_PORT,
  PROVIDER_ID,
  SEED_MODELS,
} from "./constants.mjs";
import {
  buildConfigModels,
  fetchBlazeModels,
  isFavoriteModel,
  modelPrefix,
  protocolForModel,
  stripProviderQualifier,
  supportsToolCall,
  transformCatalogModels,
} from "./models.mjs";
import { fetchBlazeProviders } from "./providers.mjs";
import { fetchBlazeUsage } from "./usage.mjs";

function maskKey(key) {
  const s = String(key || "").trim();
  if (!s) return "";
  if (s.length <= 10) return `${s.slice(0, 4)}…`;
  return `${s.slice(0, 8)}…${s.slice(-4)}`;
}

export function defaultMagpieAuthPath() {
  const cfgRoot = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(cfgRoot, "magpie", "plugin-auth.json");
}

export function readMagpieStoredAccount(authFilePath = defaultMagpieAuthPath()) {
  try {
    const raw = JSON.parse(readFileSync(authFilePath, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const keys = Object.keys(raw)
      .filter((k) => k === PROVIDER_ID || k.startsWith(`${PROVIDER_ID}#`))
      .sort((a, b) => (a === PROVIDER_ID ? -1 : b === PROVIDER_ID ? 1 : a < b ? -1 : a > b ? 1 : 0));
    for (const k of keys) {
      const entry = raw[k];
      if (!entry || typeof entry !== "object") continue;
      const apiKey =
        typeof (entry.key ?? entry.access) === "string"
          ? String(entry.key ?? entry.access).trim()
          : "";
      if (!apiKey) continue;
      const meta =
        entry.metadata && typeof entry.metadata === "object" && !Array.isArray(entry.metadata)
          ? entry.metadata
          : {};
      const accountLabel =
        typeof (entry.accountId ?? entry.account ?? entry.email ?? meta.email) === "string"
          ? String(entry.accountId ?? entry.account ?? entry.email ?? meta.email).trim()
          : "";
      return { apiKey, metadata: meta, accountLabel, auth: entry };
    }
  } catch {
    // Missing or unreadable auth file is normal before sign-in or in OpenCode.
  }
  return null;
}

function buildDiagnosticModelRows(modelsMap, rawById, opts = {}) {
  const defaultId = stripProviderQualifier(opts.defaultModel).toLowerCase();
  const rows = [];

  for (const [id, m] of Object.entries(modelsMap || {})) {
    const raw = rawById?.get(id);
    const isSeed = !raw && !m.api;
    const protocol = m.api?.npm
      ? m.api.npm.includes("anthropic")
        ? "anthropic"
        : m.api.npm === "@ai-sdk/openai"
          ? "responses"
          : "chat"
      : protocolForModel(id, opts);
    const inputCost = Number(m.cost?.input ?? 0);
    const outputCost = Number(m.cost?.output ?? 0);
    const cacheReadCost = Number(m.cost?.cache?.read ?? m.cost?.cache_read ?? inputCost);

    const cheapestIn =
      raw?.cheapest_price_in_per_m != null && Number.isFinite(Number(raw.cheapest_price_in_per_m))
        ? Number(raw.cheapest_price_in_per_m)
        : null;
    const cheapestOut =
      raw?.cheapest_price_out_per_m != null && Number.isFinite(Number(raw.cheapest_price_out_per_m))
        ? Number(raw.cheapest_price_out_per_m)
        : null;

    rows.push({
      id,
      name: m.name || id,
      prefix: modelPrefix(id) || "(none)",
      protocol,
      toolcall: isSeed
        ? m.tool_call !== false
        : m.capabilities?.toolcall ?? supportsToolCall(id, raw, opts),
      reasoning: Boolean(isSeed ? m.reasoning : m.capabilities?.reasoning),
      variants: Object.keys(m.variants || {}),
      vision: Boolean(isSeed ? m.attachment : m.capabilities?.attachment ?? m.capabilities?.input?.image),
      context: Number(m.limit?.context ?? 0),
      output: Number(m.limit?.output ?? 0),
      cost: {
        input: Number.isFinite(inputCost) ? inputCost : 0,
        output: Number.isFinite(outputCost) ? outputCost : 0,
        cacheRead: Number.isFinite(cacheReadCost) ? cacheReadCost : 0,
      },
      cheapestCost:
        cheapestIn !== null && cheapestOut !== null
          ? { input: cheapestIn, output: cheapestOut }
          : null,
      free: m.free === true,
      rate: typeof m.rate === "number" && m.rate > 0 ? m.rate : null,
      isDefault: Boolean(defaultId && id.toLowerCase() === defaultId),
      isFavorite: isFavoriteModel(id, opts),
      status: m.status || "active",
    });
  }

  return rows;
}

export async function collectDiagnostics({
  baseURL = DEFAULT_BASE_URL,
  apiKey = "",
  accountLabel = "",
  fetchImpl = fetch,
  opts = {},
  now = Date.now,
  signal,
} = {}) {
  const effectiveNow = typeof now === "function" ? now() : now;
  const effectiveOpts = { ...opts };

  const providersPromise = fetchBlazeProviders({
    baseURL,
    apiKey,
    fetchImpl,
    signal,
  });

  const modelsStarted = performance.now();
  const modelsPromise = fetchBlazeModels({
    baseURL,
    apiKey,
    fetchImpl,
    signal,
    opts: effectiveOpts,
  })
    .then((res) => ({
      ok: true,
      status: 200,
      latencyMs: Math.round(performance.now() - modelsStarted),
      models: res.models,
      rawList: res.rawList || [],
      rawCount: res.rawCount || 0,
      error: "",
    }))
    .catch((err) => ({
      ok: false,
      status: err?.status || 0,
      latencyMs: Math.round(performance.now() - modelsStarted),
      models: null,
      rawList: [],
      rawCount: 0,
      error: err?.message || String(err),
    }));

  const usageStarted = performance.now();
  const usagePromise = apiKey
    ? fetchBlazeUsage({
        baseURL,
        apiKey,
        fetchImpl,
        signal,
        now,
      }).then((u) => ({
        ok: !u.error,
        status: u.signIn === "expired" ? 401 : u.error ? 502 : 200,
        latencyMs: Math.round(performance.now() - usageStarted),
        data: u,
        error: u.error || "",
      }))
    : Promise.resolve({
        ok: false,
        status: 0,
        latencyMs: null,
        data: null,
        error: "Not signed in",
      });

  const [providersRes, modelsRes, usageRes] = await Promise.all([
    providersPromise,
    modelsPromise,
    usagePromise,
  ]);

  const rawById = new Map();
  for (const raw of modelsRes.rawList) {
    if (raw && typeof raw.id === "string") {
      rawById.set(raw.id.trim(), raw);
    }
  }

  let catalogSource = "live";
  let modelMap = modelsRes.models;
  if (!modelMap) {
    catalogSource = "seed";
    modelMap = buildConfigModels(baseURL, effectiveOpts);
  } else if (Object.keys(modelMap).length === 0 && modelsRes.rawCount === 0) {
    catalogSource = "seed";
    modelMap = transformCatalogModels(
      SEED_MODELS.map((m) => ({
        id: m.id,
        type: "chat",
        status: "healthy",
        globally_available: true,
        available_for_account: true,
        context_window: m.context,
        max_output: m.output,
        vision: m.vision,
        is_free: m.free === true,
        price_in_per_m: m.cost?.input ?? 0,
        price_out_per_m: m.cost?.output ?? 0,
        price_cache_per_m: m.cost?.cache_read,
      })),
      baseURL,
      effectiveOpts,
    );
  }

  const models = buildDiagnosticModelRows(modelMap, rawById, effectiveOpts);

  return {
    ok: providersRes.ok || modelsRes.ok || usageRes.ok,
    fetchedAt: new Date(effectiveNow).toISOString(),
    baseURL,
    catalogSource,
    account: {
      signedIn: Boolean(apiKey),
      label: accountLabel || usageRes.data?.user || "",
      keyHint: maskKey(apiKey),
      plan: usageRes.data?.plan || "",
      balance: usageRes.data?.balance || "",
    },
    endpoints: {
      providers: {
        ok: providersRes.ok,
        status: providersRes.status,
        latencyMs: providersRes.latencyMs,
        error: providersRes.error,
      },
      models: {
        ok: modelsRes.ok,
        status: modelsRes.status,
        latencyMs: modelsRes.latencyMs,
        count: models.length,
        rawCount: modelsRes.rawCount,
        error: modelsRes.error,
      },
      usage: {
        ok: usageRes.ok,
        status: usageRes.status,
        latencyMs: usageRes.latencyMs,
        error: usageRes.error,
      },
    },
    providers: providersRes.providers,
    providerSummary: providersRes.summary,
    usage: usageRes.data,
    models,
    options: {
      scope: effectiveOpts.scope || "available",
      protocol: effectiveOpts.protocol || "auto",
      providerRouting: effectiveOpts.providerRouting || "",
      defaultModel: effectiveOpts.defaultModel || "",
      favorites: effectiveOpts.favorites || [],
      favoritesOnly: Boolean(effectiveOpts.favoritesOnly),
      includePrefixes: effectiveOpts.includePrefixes || [],
      excludePrefixes: effectiveOpts.excludePrefixes || [],
      includeSearchModels: effectiveOpts.includeSearchModels !== false,
      includeTokV2: effectiveOpts.includeTokV2 !== false,
      includePayg: effectiveOpts.includePayg !== false,
      includeFree: effectiveOpts.includeFree !== false,
      anthropicThinkingBudget: effectiveOpts.anthropicThinkingBudget || 0,
      anthropicCacheControl: effectiveOpts.anthropicCacheControl || "auto",
      anthropicCacheTTL: effectiveOpts.anthropicCacheTTL || "",
    },
  };
}

const DIAGNOSTICS_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>BlazeAPI Diagnostics</title>
  <link rel="stylesheet" href="app.css">
  <script src="app.js" defer></script>
</head>
<body>
  <main class="shell">
    <header class="topbar">
      <div class="brand">
        <span class="flame" aria-hidden="true">🔥</span>
        <div>
          <h1>BlazeAPI Diagnostics</h1>
          <p class="subtitle" id="subtitle">Loading live provider health, latency, and pricing…</p>
        </div>
      </div>
      <div class="actions">
        <label class="control">
          <span>Scope</span>
          <select id="scopeSelect">
            <option value="">Configured</option>
            <option value="available">Available</option>
            <option value="all">All</option>
            <option value="free">Free only</option>
          </select>
        </label>
        <label class="toggle">
          <input type="checkbox" id="autoRefresh">
          <span>Auto 30s</span>
        </label>
        <button id="refreshBtn" type="button">Refresh</button>
      </div>
    </header>

    <section class="cards" id="summaryCards"></section>

    <section class="panel">
      <div class="panel-head">
        <h2>Provider Health (GET /paid/v1/providers)</h2>
        <span class="meta" id="providerSummary"></span>
      </div>
      <div id="providersBody"></div>
    </section>

    <section class="panel" id="usagePanel" hidden>
      <div class="panel-head">
        <h2>Account &amp; Quota (GET /paid/v1/usage)</h2>
        <span class="meta" id="usageMeta"></span>
      </div>
      <div class="usage-grid" id="usageBody"></div>
    </section>

    <section class="panel">
      <div class="panel-head wrap">
        <div>
          <h2>Models &amp; Per-Model Pricing (GET /paid/v1/models)</h2>
          <span class="meta" id="modelsMeta"></span>
        </div>
        <div class="filters">
          <input id="searchInput" type="search" placeholder="Filter model ID or name…">
          <select id="prefixFilter">
            <option value="">All prefixes</option>
            <option value="(none)">Unprefixed</option>
            <option value="free/">free/</option>
            <option value="tokv2/">tokv2/</option>
            <option value="payg/">payg/</option>
          </select>
          <select id="sortSelect">
            <option value="catalog">Catalog order</option>
            <option value="input_asc">Input $/1M ↑</option>
            <option value="output_asc">Output $/1M ↑</option>
            <option value="cache_asc">Cache Read $/1M ↑</option>
            <option value="context_desc">Context ↓</option>
            <option value="name_asc">Name A→Z</option>
          </select>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Model</th>
              <th>Protocol</th>
              <th>Capabilities</th>
              <th>Input $/1M</th>
              <th>Output $/1M</th>
              <th>Cache $/1M</th>
              <th>Context / Out</th>
            </tr>
          </thead>
          <tbody id="modelsTbody"></tbody>
        </table>
      </div>
    </section>

    <section class="panel">
      <div class="panel-head">
        <h2>Effective Plugin Options</h2>
      </div>
      <div class="opts-grid" id="optionsBody"></div>
    </section>
  </main>
</body>
</html>
`;

const DIAGNOSTICS_CSS = `:root {
  color-scheme: light dark;
  --bg: var(--magpie-bg, #0d0f12);
  --fg: var(--magpie-fg, #e7eaee);
  --muted: var(--magpie-muted, #949ba8);
  --card: var(--magpie-card, #15181e);
  --line: var(--magpie-line, #262b35);
  --accent: var(--magpie-accent, #fb923c);
  --accent-soft: var(--magpie-accent-soft, rgba(251, 146, 60, 0.14));
  --ok: #22c55e;
  --ok-soft: rgba(34, 197, 94, 0.14);
  --warn: #f59e0b;
  --warn-soft: rgba(245, 158, 11, 0.14);
  --err: #ef4444;
  --err-soft: rgba(239, 68, 68, 0.14);
  --font: var(--magpie-font, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif);
  --mono: var(--magpie-code, ui-monospace, SFMono-Regular, Menlo, monospace);
}
@media (prefers-color-scheme: light) {
  :root:not([data-theme="dark"]) {
    --bg: var(--magpie-bg, #f7f8fa);
    --fg: var(--magpie-fg, #14171c);
    --muted: var(--magpie-muted, #626b7a);
    --card: var(--magpie-card, #ffffff);
    --line: var(--magpie-line, #e2e6ed);
    --accent: var(--magpie-accent, #ea580c);
    --accent-soft: var(--magpie-accent-soft, rgba(234, 88, 12, 0.12));
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 20px 24px 40px;
  background: var(--bg);
  color: var(--fg);
  font: 13px/1.45 var(--font);
  -webkit-font-smoothing: antialiased;
}
.shell { max-width: 1180px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
.topbar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; }
.brand { display: flex; align-items: center; gap: 12px; }
.flame { font-size: 24px; }
h1 { margin: 0; font-size: 20px; font-weight: 600; }
h2 { margin: 0; font-size: 14px; font-weight: 600; }
.subtitle { margin: 2px 0 0; color: var(--muted); font-size: 12px; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.control { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12px; }
.toggle { display: inline-flex; align-items: center; gap: 5px; color: var(--muted); font-size: 12px; cursor: pointer; }
button, input, select {
  font: inherit;
  color: var(--fg);
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 7px;
  padding: 5px 10px;
}
button { cursor: pointer; font-weight: 500; }
button:hover:not(:disabled) { border-color: var(--accent); }
button:disabled { opacity: 0.55; cursor: default; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; }
.card {
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 12px 14px;
}
.card-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
.card-value { font-size: 18px; font-weight: 600; margin-top: 4px; font-family: var(--mono); }
.card-sub { margin-top: 4px; font-size: 12px; color: var(--muted); }
.panel {
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 14px 16px;
}
.panel-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 12px; }
.panel-head.wrap { flex-wrap: wrap; }
.meta { font-size: 12px; color: var(--muted); }
.filters { display: flex; flex-wrap: wrap; gap: 8px; }
.filters input { min-width: 210px; }
.provider-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
.provider-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.provider-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.provider-name { font-weight: 600; }
.provider-meta { font-size: 12px; color: var(--muted); font-family: var(--mono); }
.badge {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 500;
  border: 1px solid transparent;
}
.badge.ok { background: var(--ok-soft); color: var(--ok); }
.badge.warn { background: var(--warn-soft); color: var(--warn); }
.badge.err { background: var(--err-soft); color: var(--err); }
.badge.accent { background: var(--accent-soft); color: var(--accent); }
.badge.muted { background: transparent; border-color: var(--line); color: var(--muted); }
.usage-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; }
.usage-item { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; }
.table-wrap { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: middle; }
th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); font-weight: 600; }
.mono { font-family: var(--mono); font-size: 12px; }
.model-name { font-weight: 500; }
.model-id { font-family: var(--mono); font-size: 11px; color: var(--muted); }
.caps { display: flex; flex-wrap: wrap; gap: 4px; }
.opts-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px; }
.opt-kv { border: 1px solid var(--line); border-radius: 7px; padding: 8px 10px; }
.opt-k { font-size: 11px; color: var(--muted); }
.opt-v { font-family: var(--mono); font-size: 12px; margin-top: 2px; word-break: break-word; }
.empty { color: var(--muted); padding: 12px 0; }
`;

const DIAGNOSTICS_JS = `(() => {
  const $ = (id) => document.getElementById(id);
  let state = null;
  let timer = null;

  function applyThemePayload(theme) {
    if (!theme || typeof theme !== "object") return;
    if (theme.dark === true) document.documentElement.dataset.theme = "dark";
    else if (theme.dark === false) document.documentElement.dataset.theme = "light";
    if (theme.tokens && typeof theme.tokens === "object") {
      for (const [k, v] of Object.entries(theme.tokens)) {
        if (typeof v === "string" && /^[a-z0-9-]+$/i.test(k)) {
          document.documentElement.style.setProperty("--magpie-" + k, v);
        }
      }
    }
  }

  function applyThemeFromHash() {
    try {
      const hash = location.hash.startsWith("#") ? location.hash.slice(1) : "";
      if (!hash) return;
      const params = new URLSearchParams(hash);
      const dark = params.get("dark");
      const tokensRaw = params.get("tokens");
      applyThemePayload({
        dark: dark === "1" ? true : dark === "0" ? false : undefined,
        tokens: tokensRaw ? JSON.parse(tokensRaw) : undefined,
      });
    } catch {}
  }

  window.addEventListener("message", (e) => {
    if (e.source === parent && e.data?.magpie === 1 && e.data?.event === "theme") {
      applyThemePayload(e.data.data);
    }
  });

  function esc(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtMoney(n) {
    const x = Number(n);
    if (!Number.isFinite(x)) return "-";
    if (x === 0) return "$0";
    if (x < 0.01) return "$" + x.toFixed(4);
    return "$" + x.toFixed(3).replace(/0+$/, "").replace(/\\.$/, "");
  }

  function fmtCompact(n) {
    const x = Number(n);
    if (!Number.isFinite(x) || x <= 0) return "-";
    if (x >= 1_000_000) return (x / 1_000_000).toFixed(2).replace(/\\.?0+$/, "") + "M";
    if (x >= 1_000) return Math.round(x / 1_000) + "k";
    return String(x);
  }

  function statusBadge(status, text) {
    const cls = status === "healthy" || status === true ? "ok" : status === "degraded" ? "warn" : status === "down" || status === false ? "err" : "muted";
    return '<span class="badge ' + cls + '">' + esc(text || status) + "</span>";
  }

  function renderSummary(d) {
    const ep = d.endpoints || {};
    const cards = [
      {
        label: "Providers Endpoint",
        value: ep.providers?.latencyMs != null ? ep.providers.latencyMs + " ms" : "—",
        sub: ep.providers?.ok ? (d.providerSummary?.healthy || 0) + "/" + (d.providerSummary?.total || 0) + " healthy" : (ep.providers?.error || "Unavailable"),
      },
      {
        label: "Models Endpoint",
        value: ep.models?.latencyMs != null ? ep.models.latencyMs + " ms" : "—",
        sub: ep.models?.ok ? d.models.length + " active (" + (ep.models.rawCount || 0) + " total)" : (ep.models?.error || "Using seed fallback"),
      },
      {
        label: "Usage Endpoint",
        value: ep.usage?.latencyMs != null ? ep.usage.latencyMs + " ms" : "—",
        sub: d.account?.signedIn ? (d.account.plan || "Signed in") + (d.account.balance ? " · " + d.account.balance : "") : "Not signed in",
      },
      {
        label: "Routing & Scope",
        value: d.options?.scope || "available",
        sub: "Routing: " + (d.options?.providerRouting || "default") + " · Protocol: " + (d.options?.protocol || "auto"),
      },
    ];
    $("summaryCards").innerHTML = cards
      .map(
        (c) =>
          '<div class="card"><div class="card-label">' +
          esc(c.label) +
          '</div><div class="card-value">' +
          esc(c.value) +
          '</div><div class="card-sub">' +
          esc(c.sub) +
          "</div></div>",
      )
      .join("");
  }

  function renderProviders(d) {
    const list = d.providers || [];
    const sum = d.providerSummary || {};
    $("providerSummary").textContent = list.length
      ? sum.healthy + " healthy · " + sum.degraded + " degraded · " + sum.down + " down"
      : d.endpoints?.providers?.error || "No provider entries";

    if (!list.length) {
      $("providersBody").innerHTML =
        '<div class="empty">' +
        esc(d.endpoints?.providers?.error || "BlazeAPI /paid/v1/providers returned no provider entries.") +
        "</div>";
      return;
    }

    $("providersBody").innerHTML =
      '<div class="provider-grid">' +
      list
        .map((p) => {
          const parts = [];
          if (p.latencyMs != null) parts.push(p.latencyMs + " ms");
          if (p.uptime != null) parts.push(p.uptime + "% uptime");
          if (p.modelCount != null) parts.push(p.modelCount + " models");
          if (p.tier) parts.push(p.tier);
          if (p.region) parts.push(p.region);
          return (
            '<div class="provider-card"><div class="provider-top"><span class="provider-name">' +
            esc(p.name) +
            "</span>" +
            statusBadge(p.status, p.status) +
            '</div><div class="provider-meta">' +
            esc(parts.join(" · ") || p.id) +
            "</div>" +
            (p.error ? '<div class="card-sub">' + esc(p.error) + "</div>" : "") +
            "</div>"
          );
        })
        .join("") +
      "</div>";
  }

  function renderUsage(d) {
    const u = d.usage;
    if (!u || (!u.windows?.length && !u.plan && !u.balance)) {
      $("usagePanel").hidden = true;
      return;
    }
    $("usagePanel").hidden = false;
    $("usageMeta").textContent = [d.account?.label, d.account?.keyHint, u.plan, u.balance].filter(Boolean).join(" · ");
    const wins = u.windows || [];
    $("usageBody").innerHTML = wins.length
      ? wins
          .map((w) => {
            const val = w.display
              ? w.display
              : w.balance != null
                ? fmtCompact(w.balance) + " " + (w.unit || "")
                : w.amount != null && w.limit != null
                  ? fmtCompact(w.amount) + " / " + fmtCompact(w.limit) + " " + (w.unit || "")
                  : "—";
            return (
              '<div class="usage-item"><div class="card-label">' +
              esc(w.name) +
              '</div><div class="card-value">' +
              esc(val.trim()) +
              "</div></div>"
            );
          })
          .join("")
      : '<div class="empty">No active quota windows reported.</div>';
  }

  function renderModels(d) {
    const query = $("searchInput").value.trim().toLowerCase();
    const prefix = $("prefixFilter").value;
    const sort = $("sortSelect").value;

    let rows = (d.models || []).filter((m) => {
      if (prefix && m.prefix !== prefix) return false;
      if (query && !m.id.toLowerCase().includes(query) && !m.name.toLowerCase().includes(query)) return false;
      return true;
    });

    if (sort === "input_asc") rows = [...rows].sort((a, b) => a.cost.input - b.cost.input);
    else if (sort === "output_asc") rows = [...rows].sort((a, b) => a.cost.output - b.cost.output);
    else if (sort === "cache_asc") rows = [...rows].sort((a, b) => a.cost.cacheRead - b.cost.cacheRead);
    else if (sort === "context_desc") rows = [...rows].sort((a, b) => b.context - a.context);
    else if (sort === "name_asc") rows = [...rows].sort((a, b) => a.name.localeCompare(b.name));

    $("modelsMeta").textContent =
      rows.length + " shown · source: " + d.catalogSource + (d.endpoints?.models?.error ? " (" + d.endpoints.models.error + ")" : "");

    if (!rows.length) {
      $("modelsTbody").innerHTML = '<tr><td colspan="7" class="empty">No matching models.</td></tr>';
      return;
    }

    $("modelsTbody").innerHTML = rows
      .map((m) => {
        const badges = [];
        if (m.isDefault) badges.push('<span class="badge accent">Default</span>');
        if (m.isFavorite) badges.push('<span class="badge accent">Pinned</span>');
        if (m.free) badges.push('<span class="badge ok">Free</span>');
        if (m.rate) badges.push('<span class="badge warn">×' + esc(m.rate) + "</span>");
        badges.push(m.toolcall ? '<span class="badge ok">Tools</span>' : '<span class="badge err">No Tools</span>');
        if (m.reasoning) badges.push('<span class="badge muted">Reasoning (' + esc(m.variants.join("/") || "on") + ")</span>");
        if (m.vision) badges.push('<span class="badge muted">Vision</span>');

        const priceIn = m.free ? "$0" : fmtMoney(m.cost.input);
        const priceOut = m.free ? "$0" : fmtMoney(m.cost.output);
        const priceCache = m.free ? "$0" : fmtMoney(m.cost.cacheRead);

        return (
          "<tr>" +
          '<td><div class="model-name">' + esc(m.name) + '</div><div class="model-id">' + esc(m.id) + "</div></td>" +
          '<td class="mono">' + esc(m.protocol) + "</td>" +
          '<td><div class="caps">' + badges.join("") + "</div></td>" +
          '<td class="mono">' + esc(priceIn) + "</td>" +
          '<td class="mono">' + esc(priceOut) + "</td>" +
          '<td class="mono">' + esc(priceCache) + "</td>" +
          '<td class="mono">' + esc(fmtCompact(m.context) + " / " + fmtCompact(m.output)) + "</td>" +
          "</tr>"
        );
      })
      .join("");
  }

  function renderOptions(d) {
    const entries = Object.entries(d.options || {});
    $("optionsBody").innerHTML = entries
      .map(([k, v]) => {
        const val = Array.isArray(v)
          ? v.length
            ? v.join(", ")
            : "—"
          : v && typeof v === "object"
            ? JSON.stringify(v)
            : v === ""
              ? "—"
              : String(v);
        return '<div class="opt-kv"><div class="opt-k">' + esc(k) + '</div><div class="opt-v">' + esc(val) + "</div></div>";
      })
      .join("");
  }

  async function load() {
    $("refreshBtn").disabled = true;
    const scope = $("scopeSelect").value;
    const token = document.body?.dataset?.token || "";
    const qs = new URLSearchParams();
    if (scope) qs.set("scope", scope);
    if (token) qs.set("t", token);
    const qStr = qs.toString();
    const url = qStr ? "api/diagnostics?" + qStr : "api/diagnostics";
    try {
      const res = await fetch(url, { cache: "no-store" });
      const data = await res.json();
      state = data;
      $("subtitle").textContent =
        data.baseURL + " · Updated " + new Date(data.fetchedAt).toLocaleTimeString();
      renderSummary(data);
      renderProviders(data);
      renderUsage(data);
      renderModels(data);
      renderOptions(data);
    } catch (err) {
      $("subtitle").textContent = "Diagnostics fetch failed: " + (err?.message || err);
    } finally {
      $("refreshBtn").disabled = false;
    }
  }

  applyThemeFromHash();
  $("refreshBtn").addEventListener("click", load);
  $("scopeSelect").addEventListener("change", load);
  $("searchInput").addEventListener("input", () => state && renderModels(state));
  $("prefixFilter").addEventListener("change", () => state && renderModels(state));
  $("sortSelect").addEventListener("change", () => state && renderModels(state));
  $("autoRefresh").addEventListener("change", (e) => {
    clearInterval(timer);
    timer = null;
    if (e.target.checked) timer = setInterval(load, 30_000);
  });

  load();
})();
`;

function isLoopbackHostHeader(hostHeader) {
  if (!hostHeader || typeof hostHeader !== "string") return false;
  const host = hostHeader.trim().toLowerCase();
  return (
    host === "127.0.0.1" ||
    host.startsWith("127.0.0.1:") ||
    host === "localhost" ||
    host.startsWith("localhost:") ||
    host === "[::1]" ||
    host.startsWith("[::1]:")
  );
}

function isSameLoopbackOrigin(origin, boundPort) {
  if (!origin || typeof origin !== "string") return false;
  try {
    const u = new URL(origin);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    return (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]") && port === boundPort;
  } catch {
    return false;
  }
}

export function startDiagnosticsServer({
  port = DEFAULT_DIAGNOSTICS_PORT,
  getContext,
  fetchImpl = fetch,
  now = Date.now,
} = {}) {
  const validPort =
    port !== undefined &&
    port !== null &&
    String(port).trim() !== "" &&
    Number.isInteger(Number(port)) &&
    Number(port) >= 0;
  const listenPort = validPort ? Number(port) : DEFAULT_DIAGNOSTICS_PORT;
  const pageToken = randomBytes(16).toString("hex");
  const htmlWithToken = DIAGNOSTICS_HTML.replace("<body>", `<body data-token="${pageToken}">`);

  let boundPort = listenPort;
  let listenError = null;

  const server = http.createServer(async (req, res) => {
    if (!isLoopbackHostHeader(req.headers.host || "")) {
      res.statusCode = 403;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("Forbidden");
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.statusCode = 405;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("Method Not Allowed");
      return;
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = url.pathname;
    const origin = req.headers.origin;
    const isApi = pathname.startsWith("/api/");

    if (origin === "null") {
      if (isApi && url.searchParams.get("t") !== pageToken) {
        res.statusCode = 403;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end("Forbidden");
        return;
      }
      res.setHeader("access-control-allow-origin", "null");
      res.setHeader("vary", "Origin");
    } else if (typeof origin === "string") {
      if (isSameLoopbackOrigin(origin, boundPort)) {
        res.setHeader("access-control-allow-origin", origin);
        res.setHeader("vary", "Origin");
      } else if (isApi) {
        res.statusCode = 403;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.end("Forbidden");
        return;
      }
    }

    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");

    if (pathname === "/" || pathname === "/index.html") {
      res.statusCode = 200;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(req.method === "HEAD" ? "" : htmlWithToken);
      return;
    }

    if (pathname === "/app.css") {
      res.statusCode = 200;
      res.setHeader("content-type", "text/css; charset=utf-8");
      res.end(req.method === "HEAD" ? "" : DIAGNOSTICS_CSS);
      return;
    }

    if (pathname === "/app.js") {
      res.statusCode = 200;
      res.setHeader("content-type", "application/javascript; charset=utf-8");
      res.end(req.method === "HEAD" ? "" : DIAGNOSTICS_JS);
      return;
    }

    if (pathname === "/api/health") {
      res.statusCode = 200;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(req.method === "HEAD" ? "" : JSON.stringify({ ok: true, plugin: "magpie-blaze-api" }));
      return;
    }

    if (pathname === "/api/diagnostics") {
      try {
        const ctx = (typeof getContext === "function" ? await getContext() : null) || {};
        const reqScope = url.searchParams.get("scope");
        const opts = { ...(ctx.opts || {}) };
        if (reqScope && ["all", "available", "free"].includes(reqScope)) {
          opts.scope = reqScope;
        }
        const data = await collectDiagnostics({
          baseURL: ctx.baseURL || DEFAULT_BASE_URL,
          apiKey: ctx.apiKey || "",
          accountLabel: ctx.accountLabel || "",
          fetchImpl: ctx.fetchImpl || fetchImpl,
          opts,
          now,
        });
        res.statusCode = 200;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(req.method === "HEAD" ? "" : JSON.stringify(data));
      } catch (err) {
        res.statusCode = 500;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(req.method === "HEAD" ? "" : JSON.stringify({ ok: false, error: err?.message || String(err) }));
      }
      return;
    }

    res.statusCode = 404;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.end("Not Found");
  });

  const ready = new Promise((resolve) => {
    server.once("error", (err) => {
      listenError = err;
      resolve({ ok: false, port: 0, error: err });
    });
    server.listen(listenPort, "127.0.0.1", () => {
      const addr = server.address();
      boundPort = addr && typeof addr === "object" ? addr.port : listenPort;
      server.unref();
      resolve({ ok: true, port: boundPort, error: null });
    });
  });

  // Prevent unhandled error crashes if another error fires after listen.
  server.on("error", () => {});

  return {
    server,
    ready,
    get port() {
      return boundPort;
    },
    get error() {
      return listenError;
    },
    close: () =>
      new Promise((resolve) => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
      }),
  };
}
