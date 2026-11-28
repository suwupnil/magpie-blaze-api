import {
  DEFAULT_BASE_URL,
  PROVIDER_ID,
  SDK,
  SEED_MODELS,
} from "./constants.mjs";

export function normalizeBaseURL(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return DEFAULT_BASE_URL;
  }
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new Error("Base URL must be a valid http(s) URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Base URL must use http:// or https://");
  }
  if (url.username || url.password) {
    throw new Error("Base URL must not contain credentials");
  }
  if (url.search || url.hash) {
    throw new Error("Base URL must not include a query string or hash");
  }
  return url.href.replace(/\/+$/, "");
}

export function protocolForModel(id, opts = {}) {
  if (opts?.protocol === "chat") return "chat";
  const s = String(id || "").toLowerCase();
  if (!s) return "chat";
  // Free-tier models run through OpenAI-compatible chat completions.
  if (s.startsWith("free/")) return "chat";
  const bare = s.replace(/^(tokv2|payg|pro|anti|rel|cred)\//, "");
  if (bare.startsWith("claude")) return "anthropic";
  if (
    !bare.startsWith("gpt-oss") &&
    (/^(gpt-[56]|o[134]($|[-.])|codex)/.test(bare) || bare.includes("codex"))
  ) {
    return "responses";
  }
  return "chat";
}

export function isReasoningModel(id) {
  const s = String(id || "").toLowerCase();
  if (!s || s.includes("non-reasoning") || s.startsWith("tavily-")) return false;
  const bare = s.replace(/^(free|tokv2|payg|pro|anti|rel|cred)\//, "").replace(/^relay-/, "");
  if (
    /^(claude-(3\.7|4|5|opus|sonnet|haiku|fable))/.test(bare) ||
    /^(gpt-[56]|(openai-)?gpt-oss|o[134]($|[-.])|codex)/.test(bare) ||
    /^gemini-(2\.5|3|4|(flash|pro)-latest)/.test(bare) ||
    /^deepseek-(r1|v3\.1|v3\.2|v4|reasoner)/.test(bare) ||
    /^(qwen3|qwq)/.test(bare) ||
    /^glm-(4\.7|5)/.test(bare) ||
    /^(grok-4|grok-build)/.test(bare) ||
    /^(kimi-k[23]|minimax-m[23]|mimo-v2|magistral|(nvidia-)?nemotron-3)/.test(bare) ||
    /(reasoning|thinking)/.test(bare)
  ) {
    return true;
  }
  return false;
}

export function variantsFor(protocol, reasoning) {
  if (!reasoning) return {};
  if (protocol === "anthropic") {
    return { low: {}, medium: {}, high: {} };
  }
  return {
    low: { reasoningEffort: "low" },
    medium: { reasoningEffort: "medium" },
    high: { reasoningEffort: "high" },
  };
}

const BRAND_CASING = new Map([
  ["gpt", "GPT"],
  ["openai", "OpenAI"],
  ["nvidia", "NVIDIA"],
  ["claude", "Claude"],
  ["gemini", "Gemini"],
  ["deepseek", "DeepSeek"],
  ["qwen", "Qwen"],
  ["glm", "GLM"],
  ["grok", "Grok"],
  ["kimi", "Kimi"],
  ["minimax", "MiniMax"],
  ["llama", "Llama"],
  ["mistral", "Mistral"],
  ["tavily", "Tavily"],
  ["gemma", "Gemma"],
  ["oss", "OSS"],
  ["ocr", "OCR"],
  ["vl", "VL"],
  ["r1", "R1"],
  ["pro", "Pro"],
  ["flash", "Flash"],
  ["lite", "Lite"],
  ["mini", "Mini"],
  ["nano", "Nano"],
  ["opus", "Opus"],
  ["sonnet", "Sonnet"],
  ["haiku", "Haiku"],
  ["fable", "Fable"],
  ["codex", "Codex"],
]);

export function formatModelName(id) {
  const s = String(id || "");
  let prefix = "";
  let rest = s;
  const slash = s.indexOf("/");
  if (slash !== -1) {
    prefix = s.slice(0, slash);
    rest = s.slice(slash + 1);
  }
  const formatted = rest
    .split("-")
    .map((part) => {
      const lower = part.toLowerCase();
      if (BRAND_CASING.has(lower)) return BRAND_CASING.get(lower);
      if (/^[a-z]?\d+(\.\d+)*$/i.test(part)) return part.toUpperCase();
      return part ? part.charAt(0).toUpperCase() + part.slice(1) : part;
    })
    .join(" ")
    .replace(/(?<![.\d])(\d+)\s+(?!0\d)(\d{1,2})\b(?![.\d])/g, "$1.$2");

  if (prefix === "free") return `${formatted} (Free)`;
  if (prefix === "tokv2") return `${formatted} (TokV2)`;
  if (prefix && prefix !== "payg") return `${formatted} (${prefix})`;
  return formatted || s;
}

const KEY_RESTRICTED_REASONS = new Set([
  "model_not_allowed",
  "model_blocked",
  "key_model_restricted",
  "blocked_by_key",
]);

export function isEligibleModel(raw, opts = {}) {
  if (!raw || typeof raw !== "object") return false;
  const id = String(raw.id || "").trim();
  if (!id || id === "__proto__" || id === "constructor" || id === "prototype") {
    return false;
  }

  const type = raw.type ? String(raw.type).toLowerCase() : "chat";
  if (type === "search") {
    if (opts.includeSearchModels === false) return false;
  } else if (type !== "chat") {
    return false;
  }

  if (!opts.includeUnavailable) {
    if (raw.status === "down" || raw.globally_available === false) {
      return false;
    }
  }

  if (opts.includeTokV2 === false && id.startsWith("tokv2/")) {
    return false;
  }

  const isFree = raw.is_free === true || id.startsWith("free/");
  if (opts.includeFree === false && isFree) {
    return false;
  }

  if (KEY_RESTRICTED_REASONS.has(String(raw.unavailable_reason || "").toLowerCase())) {
    return false;
  }

  const scope = opts.scope || "available";
  if (scope === "free") {
    return isFree;
  }
  if (scope === "available") {
    return raw.available_for_account !== false && raw.available !== false;
  }

  return true;
}

function finiteNonNeg(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function positiveInt(value, fallback) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function buildConfigModels(baseURL = DEFAULT_BASE_URL, opts = {}) {
  const out = {};
  for (const m of SEED_MODELS) {
    if (opts.includeFree === false && m.free) continue;
    if (opts.scope === "free" && !m.free) continue;
    const protocol = opts.protocol === "chat" ? "chat" : m.protocol;
    const npm = SDK[protocol] ?? SDK.chat;
    const input = m.vision ? ["text", "image"] : ["text"];
    const entry = {
      name: m.name,
      limit: { context: m.context, output: m.output },
      reasoning: Boolean(m.reasoning),
      tool_call: true,
      attachment: Boolean(m.vision),
      modalities: { input, output: ["text"] },
      variants: variantsFor(protocol, Boolean(m.reasoning)),
    };
    if (m.cost) {
      entry.cost = {
        input: m.cost.input,
        output: m.cost.output,
        ...(m.cost.cache_read !== undefined ? { cache_read: m.cost.cache_read } : {}),
      };
    }
    if (m.free) entry.free = true;
    if (npm !== SDK.chat || baseURL !== DEFAULT_BASE_URL) {
      entry.provider = { npm, api: baseURL };
    }
    out[m.id] = entry;
  }
  return out;
}

function extractRate(raw) {
  const tm = raw?.tok_multiplier;
  let candidate;
  if (typeof tm === "number") {
    candidate = tm;
  } else if (tm && typeof tm === "object") {
    candidate = tm.out ?? tm.in ?? tm.cache;
  }
  const n = Number(candidate);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.round(n * 100) / 100;
}

export function transformCatalogModels(rawList, baseURL = DEFAULT_BASE_URL, opts = {}) {
  const models = {};
  if (!Array.isArray(rawList)) return models;

  const useCheapest = String(opts?.providerRouting || "").toLowerCase() === "cheapest";

  for (const raw of rawList) {
    if (!isEligibleModel(raw, opts)) continue;
    const id = String(raw.id).trim();
    const isSearch = raw.type === "search";
    const protocol = isSearch ? "chat" : protocolForModel(id, opts);
    const npm = SDK[protocol] ?? SDK.chat;
    const reasoning = isSearch ? false : isReasoningModel(id);
    const vision = Boolean(raw.vision);
    const context = positiveInt(raw.context_window, isSearch ? 32768 : 128000);
    const output = positiveInt(raw.max_output, isSearch ? 8192 : 16384);

    const rawIn = useCheapest && raw.cheapest_price_in_per_m != null ? raw.cheapest_price_in_per_m : raw.price_in_per_m;
    const rawOut = useCheapest && raw.cheapest_price_out_per_m != null ? raw.cheapest_price_out_per_m : raw.price_out_per_m;
    const priceIn = finiteNonNeg(rawIn, 0);
    const priceOut = finiteNonNeg(rawOut, 0);
    const priceCache = finiteNonNeg(raw.price_cache_per_m, priceIn);
    const isFree =
      raw.is_free === true ||
      (id.startsWith("free/") && priceIn === 0 && priceOut === 0);

    const model = {
      id,
      providerID: PROVIDER_ID,
      name: formatModelName(id),
      api: { id, url: baseURL, npm },
      limit: { context, output },
      capabilities: {
        temperature: !isSearch,
        reasoning,
        attachment: vision,
        toolcall: !isSearch,
        input: { text: true, image: vision },
        output: { text: true },
        interleaved: false,
      },
      cost: {
        input: priceIn,
        output: priceOut,
        cache: { read: priceCache, write: 0 },
      },
      variants: variantsFor(protocol, reasoning),
      status: raw.status === "down" ? "deprecated" : "active",
      release_date: "",
    };

    if (isFree) {
      model.free = true;
    } else {
      const rate = extractRate(raw);
      if (rate !== undefined) model.rate = rate;
    }

    models[id] = model;
  }

  return models;
}

export async function fetchBlazeModels({
  baseURL = DEFAULT_BASE_URL,
  apiKey,
  fetchImpl = fetch,
  signal,
  opts = {},
} = {}) {
  const headers = { Accept: "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const timeout = AbortSignal.timeout(15_000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

  const res = await fetchImpl(`${baseURL}/models`, {
    method: "GET",
    headers,
    signal: combinedSignal,
    redirect: "error",
  });

  if (res.status === 401) {
    await res.body?.cancel?.().catch(() => {});
    throw Object.assign(
      new Error("BlazeAPI refused the API key; please sign in again"),
      { signIn: "expired", status: 401 },
    );
  }

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `BlazeAPI /models returned HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ""}`,
    );
  }

  const payload = await res.json();
  const list = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload)
      ? payload
      : [];

  return {
    models: transformCatalogModels(list, baseURL, opts),
    rawCount: list.length,
  };
}
