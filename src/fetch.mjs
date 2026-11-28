import {
  DEFAULT_ANTHROPIC_THINKING_BUDGETS,
  DEFAULT_ANTHROPIC_VERSION,
} from "./constants.mjs";

const MAX_ANTHROPIC_CACHE_BREAKPOINTS = 4;

function urlStringOf(input) {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input === "object" && typeof input.url === "string") {
    return input.url;
  }
  return String(input);
}

function isAnthropicPath(urlStr) {
  try {
    const pathname = new URL(urlStr).pathname;
    return /\/messages(\/count_tokens)?\/?$/.test(pathname);
  } catch {
    return /\/messages(\/count_tokens)?(\?|$)/.test(urlStr);
  }
}

function isAnthropicMessagesPost(urlStr, method) {
  if (String(method || "GET").toUpperCase() !== "POST") return false;
  try {
    return /\/messages\/?$/.test(new URL(urlStr).pathname);
  } catch {
    return /\/messages(\?|$)/.test(urlStr);
  }
}

function withSignInHeader(res, bodyText, signIn) {
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.set("X-Magpie-Sign-In", signIn);
  return new Response(bodyText, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

export function sanitizeProviderRouting(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(/[\r\n]+/g, "").trim();
  if (!cleaned) return "";
  // Allow BlazeAPI routing markers ("cheapest", "fastest", "best") or comma-separated provider IDs.
  if (!/^[a-z0-9._-]+(?:\s*,\s*[a-z0-9._-]+)*$/i.test(cleaned)) return "";
  return cleaned.replace(/\s*,\s*/g, ",");
}

export function classifyAuthError(status, bodyText) {
  const lower = String(bodyText || "").toLowerCase();
  if (status === 401) {
    const mentionsModelOnly =
      (lower.includes("model_not_found") ||
        lower.includes("not available on your plan") ||
        lower.includes("model is not available") ||
        lower.includes("unknown model") ||
        lower.includes("模型不支持")) &&
      !/(api[\s_-]?key|token|auth|credential|unauthorized|revoked|expired)/.test(lower);
    return mentionsModelOnly ? "kept" : "expired";
  }
  if (status === 403) {
    const explicitlyInvalidKey =
      /(invalid|revoked|expired|missing)\s+(api[\s_-]?key|token)/.test(lower) ||
      lower.includes("authentication_error");
    return explicitlyInvalidKey ? "expired" : "kept";
  }
  return "kept";
}

export function normalizeAnthropicCacheMode(value) {
  if (value === true) return "ephemeral";
  if (value === false || value === undefined || value === null) return "auto";
  const s = String(value).trim().toLowerCase();
  if (s === "ephemeral" || s === "on" || s === "enabled" || s === "true") {
    return "ephemeral";
  }
  if (s === "off" || s === "none" || s === "strip" || s === "disabled") {
    return "off";
  }
  return "auto";
}

function positiveIntOrZero(value) {
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function countCacheMarks(body) {
  let count = 0;
  if (Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if (tool && typeof tool === "object" && tool.cache_control) count++;
    }
  }
  if (Array.isArray(body.system)) {
    for (const block of body.system) {
      if (block && typeof block === "object" && block.cache_control) count++;
    }
  }
  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) {
      if (msg && Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block && typeof block === "object" && block.cache_control) count++;
        }
      }
    }
  }
  return count;
}

function stripCacheMarks(body) {
  let changed = false;
  if (Array.isArray(body.tools)) {
    for (const tool of body.tools) {
      if (tool && typeof tool === "object" && "cache_control" in tool) {
        delete tool.cache_control;
        changed = true;
      }
    }
  }
  if (Array.isArray(body.system)) {
    for (const block of body.system) {
      if (block && typeof block === "object" && "cache_control" in block) {
        delete block.cache_control;
        changed = true;
      }
    }
  }
  if (Array.isArray(body.messages)) {
    for (const msg of body.messages) {
      if (msg && Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block && typeof block === "object" && "cache_control" in block) {
            delete block.cache_control;
            changed = true;
          }
        }
      }
    }
  }
  return changed;
}

function isCacheableBlock(block) {
  if (!block || typeof block !== "object") return false;
  if (block.type === "thinking" || block.type === "redacted_thinking") return false;
  if (block.type === "text" && (!block.text || !String(block.text).trim())) return false;
  return true;
}

export function tuneAnthropicMessagesBody(rawBody, opts = {}) {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { body: rawBody, changed: false, added1hCache: false };
  }

  const body = structuredClone(rawBody);
  let changed = false;
  let added1hCache = false;

  // 1. Thinking budget tuning
  const effort = String(opts.effort || "").trim().toLowerCase();
  const budgets =
    opts.thinkingBudgets && typeof opts.thinkingBudgets === "object"
      ? opts.thinkingBudgets
      : DEFAULT_ANTHROPIC_THINKING_BUDGETS;
  const defaultBudget = positiveIntOrZero(opts.thinkingBudget);

  if (effort === "none" || effort === "off" || effort === "disabled") {
    if (body.thinking?.type !== "disabled") {
      body.thinking = { type: "disabled" };
      changed = true;
    }
  } else {
    const effortBudget = effort ? positiveIntOrZero(budgets[effort]) : 0;
    let targetBudget = 0;

    if (effortBudget >= 1024 && body.thinking?.type !== "disabled") {
      targetBudget = effortBudget;
    } else if (defaultBudget >= 1024 && body.thinking === undefined) {
      targetBudget = defaultBudget;
    }

    const maxTokens = Number(body.max_tokens);
    const hasMaxTokens = Number.isFinite(maxTokens) && maxTokens > 0;

    if (targetBudget >= 1024 && body.thinking?.type !== "disabled") {
      if (!hasMaxTokens || maxTokens > 1024) {
        const clamped = hasMaxTokens
          ? Math.max(1024, Math.min(targetBudget, Math.trunc(maxTokens) - 1))
          : Math.trunc(targetBudget);
        if (
          body.thinking?.type !== "enabled" ||
          body.thinking?.budget_tokens !== clamped
        ) {
          body.thinking = { type: "enabled", budget_tokens: clamped };
          changed = true;
        }
      }
    } else if (
      body.thinking?.type === "enabled" &&
      hasMaxTokens &&
      maxTokens > 1024 &&
      Number(body.thinking.budget_tokens) >= maxTokens
    ) {
      body.thinking = {
        ...body.thinking,
        budget_tokens: Math.max(1024, Math.trunc(maxTokens) - 1),
      };
      changed = true;
    }

    if (changed && body.thinking?.type === "enabled") {
      if (body.temperature !== undefined && body.temperature !== 1) {
        delete body.temperature;
      }
      if (body.top_k !== undefined) {
        delete body.top_k;
      }
      if (body.top_p !== undefined && Number(body.top_p) < 0.95) {
        delete body.top_p;
      }
    }
  }

  // 2. Prompt caching (cache_control) tuning
  const cacheMode = normalizeAnthropicCacheMode(opts.cacheControl);
  const ttl = opts.cacheTTL === "1h" || opts.cacheTTL === "5m" ? opts.cacheTTL : "";

  if (cacheMode === "off") {
    if (stripCacheMarks(body)) {
      changed = true;
    }
  } else if (cacheMode === "ephemeral") {
    const mark = ttl ? { type: "ephemeral", ttl } : { type: "ephemeral" };
    let marks = countCacheMarks(body);

    // 2a. Cache tools prefix
    if (marks < MAX_ANTHROPIC_CACHE_BREAKPOINTS && Array.isArray(body.tools) && body.tools.length > 0) {
      const anyToolMarked = body.tools.some((t) => t && typeof t === "object" && t.cache_control);
      const lastTool = body.tools[body.tools.length - 1];
      if (!anyToolMarked && lastTool && typeof lastTool === "object") {
        lastTool.cache_control = { ...mark };
        marks++;
        changed = true;
        if (ttl === "1h") added1hCache = true;
      }
    }

    // 2b. Cache system prompt
    if (marks < MAX_ANTHROPIC_CACHE_BREAKPOINTS) {
      if (typeof body.system === "string" && body.system.trim()) {
        body.system = [{ type: "text", text: body.system, cache_control: { ...mark } }];
        marks++;
        changed = true;
        if (ttl === "1h") added1hCache = true;
      } else if (Array.isArray(body.system) && body.system.length > 0) {
        const anySysMarked = body.system.some((b) => b && typeof b === "object" && b.cache_control);
        if (!anySysMarked) {
          for (let i = body.system.length - 1; i >= 0; i--) {
            if (isCacheableBlock(body.system[i])) {
              body.system[i].cache_control = { ...mark };
              marks++;
              changed = true;
              if (ttl === "1h") added1hCache = true;
              break;
            }
          }
        }
      }
    }

    // 2c. Cache latest conversation message prefix
    if (marks < MAX_ANTHROPIC_CACHE_BREAKPOINTS && Array.isArray(body.messages) && body.messages.length > 0) {
      for (let i = body.messages.length - 1; i >= 0; i--) {
        const msg = body.messages[i];
        if (!msg || typeof msg !== "object") continue;
        if (typeof msg.content === "string" && msg.content.trim()) {
          msg.content = [{ type: "text", text: msg.content, cache_control: { ...mark } }];
          marks++;
          changed = true;
          if (ttl === "1h") added1hCache = true;
          break;
        }
        if (Array.isArray(msg.content) && msg.content.length > 0) {
          const alreadyMarked = msg.content.some((b) => b && typeof b === "object" && b.cache_control);
          if (alreadyMarked) break;
          let placed = false;
          for (let j = msg.content.length - 1; j >= 0; j--) {
            if (isCacheableBlock(msg.content[j])) {
              msg.content[j].cache_control = { ...mark };
              marks++;
              changed = true;
              if (ttl === "1h") added1hCache = true;
              placed = true;
              break;
            }
          }
          if (placed) break;
        }
      }
    }
  }

  return { body, changed, added1hCache };
}

function decodeBodyText(body) {
  if (typeof body === "string") return body;
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(body)) return body.toString("utf8");
  if (ArrayBuffer.isView(body)) return new TextDecoder().decode(body);
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(body);
  return null;
}

function appendAnthropicBeta(headers, betaFlag) {
  const cur = headers.get("anthropic-beta");
  if (!cur) {
    headers.set("anthropic-beta", betaFlag);
    return;
  }
  const list = cur
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!list.includes(betaFlag)) {
    list.push(betaFlag);
    headers.set("anthropic-beta", list.join(","));
  }
}

export function createBlazeFetch({
  apiKey,
  providerRouting = "",
  anthropicThinkingBudget = 0,
  anthropicThinkingBudgets,
  anthropicCacheControl = "auto",
  anthropicCacheTTL = "",
  getRuntimeOptions,
  fetchImpl = fetch,
} = {}) {
  const baseRoutingHeader = sanitizeProviderRouting(providerRouting);

  return async function blazeFetch(input, init = {}) {
    const req = typeof Request !== "undefined" && input instanceof Request ? input : null;
    const urlStr = urlStringOf(input);
    const headers = new Headers(init?.headers ?? req?.headers ?? undefined);

    const effort = headers.get("x-magpie-effort") || "";
    headers.delete("x-magpie-effort");

    const live = typeof getRuntimeOptions === "function" ? getRuntimeOptions() || {} : {};
    const routingHeader =
      live.providerRouting !== undefined
        ? sanitizeProviderRouting(String(live.providerRouting || ""))
        : baseRoutingHeader;

    if (isAnthropicPath(urlStr)) {
      headers.delete("authorization");
      headers.set("x-api-key", apiKey);
      if (!headers.has("anthropic-version")) {
        headers.set("anthropic-version", DEFAULT_ANTHROPIC_VERSION);
      }
    } else {
      headers.delete("x-api-key");
      headers.set("authorization", `Bearer ${apiKey}`);
    }

    if (routingHeader && !headers.has("x-blaze-provider")) {
      headers.set("x-blaze-provider", routingHeader);
    }

    const method = init?.method ?? req?.method ?? "GET";
    const nextInit = {
      ...init,
      headers,
      ...(req && init?.method === undefined ? { method: req.method } : {}),
      ...(req && init?.signal === undefined ? { signal: req.signal } : {}),
    };

    if (
      req &&
      init?.body === undefined &&
      req.body !== null &&
      req.method !== "GET" &&
      req.method !== "HEAD"
    ) {
      nextInit.body = await req.arrayBuffer();
    }

    if (isAnthropicMessagesPost(urlStr, method) && nextInit.body !== undefined) {
      const bodyText = decodeBodyText(nextInit.body);
      if (bodyText !== null && bodyText.trim().startsWith("{")) {
        try {
          const parsed = JSON.parse(bodyText);
          const { body: tuned, changed, added1hCache } = tuneAnthropicMessagesBody(parsed, {
            effort,
            thinkingBudget: live.anthropicThinkingBudget ?? anthropicThinkingBudget,
            thinkingBudgets: live.anthropicThinkingBudgets ?? anthropicThinkingBudgets,
            cacheControl: live.anthropicCacheControl ?? anthropicCacheControl,
            cacheTTL: live.anthropicCacheTTL ?? anthropicCacheTTL,
          });
          if (changed) {
            nextInit.body = JSON.stringify(tuned);
            headers.delete("content-length");
            if (added1hCache) {
              appendAnthropicBeta(headers, "extended-cache-ttl-2025-04-11");
            }
          }
        } catch {
          // Leave malformed/non-JSON payloads unchanged.
        }
      }
    }

    const res = await fetchImpl(urlStr, nextInit);

    if (res.status === 401 || res.status === 403) {
      const bodyText = await res.text().catch(() => "");
      const signIn = classifyAuthError(res.status, bodyText);
      return withSignInHeader(res, bodyText, signIn);
    }

    if (res.status === 402 || res.status === 429) {
      const headersOut = new Headers(res.headers);
      headersOut.set("X-Magpie-Sign-In", "kept");
      return new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers: headersOut,
      });
    }

    return res;
  };
}
