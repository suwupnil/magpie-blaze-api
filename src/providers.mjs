import { DEFAULT_BASE_URL } from "./constants.mjs";

function finiteNum(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) {
    return Number(v);
  }
  return null;
}

function str(v) {
  return typeof v === "string" && v.trim() ? v.trim() : "";
}

function normalizeStatus(raw) {
  const s = str(raw?.status ?? raw?.health ?? raw?.state).toLowerCase();
  if (["healthy", "ok", "up", "online", "active", "available", "ready"].includes(s)) {
    return "healthy";
  }
  if (["degraded", "slow", "partial", "warning", "rate_limited", "ratelimited"].includes(s)) {
    return "degraded";
  }
  if (["down", "offline", "unhealthy", "error", "dead", "disabled", "unavailable"].includes(s)) {
    return "down";
  }
  if (raw?.healthy === true || raw?.up === true || raw?.available === true) return "healthy";
  if (raw?.healthy === false || raw?.up === false || raw?.available === false) return "down";
  return "unknown";
}

function normalizeProviderRow(raw, fallbackId = "") {
  if (typeof raw === "string") {
    const id = raw.trim();
    return id
      ? {
          id,
          name: id,
          status: "unknown",
          available: true,
          latencyMs: null,
          uptime: null,
          modelCount: null,
          models: [],
          tier: "",
          region: "",
          error: "",
        }
      : null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

  const id = str(raw.id ?? raw.provider ?? raw.slug ?? raw.name ?? fallbackId);
  if (!id || id === "__proto__" || id === "constructor" || id === "prototype") return null;

  const name = str(raw.display_name ?? raw.displayName ?? raw.name ?? raw.label) || id;
  const status = normalizeStatus(raw);
  const latency = finiteNum(
    raw.latency_ms ??
      raw.latencyMs ??
      raw.avg_latency_ms ??
      raw.response_time_ms ??
      raw.ttft_ms ??
      raw.latency,
  );
  const uptime = finiteNum(raw.uptime ?? raw.uptime_pct ?? raw.success_rate);
  const modelsList = Array.isArray(raw.models)
    ? raw.models.map((m) => (typeof m === "string" ? m : str(m?.id ?? m?.name))).filter(Boolean)
    : [];
  const countNum = finiteNum(raw.model_count ?? raw.models_count ?? raw.modelCount);
  const modelCount = countNum !== null ? Math.max(0, Math.trunc(countNum)) : modelsList.length || null;

  return {
    id,
    name,
    status,
    available: raw.available !== false && status !== "down",
    latencyMs: latency !== null && latency >= 0 ? Math.round(latency) : null,
    uptime: uptime !== null && uptime >= 0 ? Math.round(uptime * 100) / 100 : null,
    modelCount,
    models: modelsList,
    tier: str(raw.tier ?? raw.type),
    region: str(raw.region),
    error: str(raw.error ?? raw.reason ?? raw.message),
  };
}

export function parseProvidersPayload(raw) {
  let entries = [];
  let fromMap = false;
  const root = raw && typeof raw === "object" ? raw : null;

  if (Array.isArray(raw)) {
    entries = raw.map((item) => [undefined, item]);
  } else if (root) {
    const container =
      root.data !== undefined
        ? root.data
        : root.providers !== undefined
          ? root.providers
          : root.items !== undefined
            ? root.items
            : root;
    if (Array.isArray(container)) {
      entries = container.map((item) => [undefined, item]);
    } else if (container && typeof container === "object") {
      fromMap = true;
      entries = Object.entries(container);
    }
  }

  const providers = [];
  const seen = new Set();
  for (const [key, item] of entries) {
    if (fromMap && (!item || typeof item !== "object" || Array.isArray(item))) continue;
    const row = normalizeProviderRow(item, typeof key === "string" ? key : "");
    if (!row || seen.has(row.id)) continue;
    seen.add(row.id);
    providers.push(row);
  }

  const summary = {
    total: providers.length,
    healthy: providers.filter((p) => p.status === "healthy").length,
    degraded: providers.filter((p) => p.status === "degraded").length,
    down: providers.filter((p) => p.status === "down").length,
    unknown: providers.filter((p) => p.status === "unknown").length,
  };

  return { providers, summary };
}

export async function fetchBlazeProviders({
  baseURL = DEFAULT_BASE_URL,
  apiKey,
  fetchImpl = fetch,
  signal,
} = {}) {
  const headers = { Accept: "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const timeout = AbortSignal.timeout(10_000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const started = performance.now();

  let res;
  try {
    res = await fetchImpl(`${baseURL}/providers`, {
      method: "GET",
      headers,
      signal: combinedSignal,
      redirect: "error",
    });
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Math.round(performance.now() - started),
      providers: [],
      summary: { total: 0, healthy: 0, degraded: 0, down: 0, unknown: 0 },
      error: `Could not reach BlazeAPI /providers: ${err?.message || String(err)}`,
    };
  }

  const latencyMs = Math.round(performance.now() - started);

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return {
      ok: false,
      status: res.status,
      latencyMs,
      providers: [],
      summary: { total: 0, healthy: 0, degraded: 0, down: 0, unknown: 0 },
      error: `BlazeAPI /providers returned HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`,
    };
  }

  try {
    const payload = await res.json();
    const parsed = parseProvidersPayload(payload);
    return {
      ok: true,
      status: res.status,
      latencyMs,
      ...parsed,
      error: "",
    };
  } catch (err) {
    return {
      ok: false,
      status: res.status,
      latencyMs,
      providers: [],
      summary: { total: 0, healthy: 0, degraded: 0, down: 0, unknown: 0 },
      error: `Invalid BlazeAPI /providers JSON: ${err?.message || String(err)}`,
    };
  }
}
