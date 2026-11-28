import { DEFAULT_ANTHROPIC_VERSION } from "./constants.mjs";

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

function classifyAuthError(status, bodyText) {
  const lower = String(bodyText || "").toLowerCase();
  if (status === 401) {
    const mentionsModelOnly =
      (lower.includes("model_not_found") ||
        lower.includes("not available on your plan") ||
        lower.includes("model is not available")) &&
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

export function createBlazeFetch({
  apiKey,
  providerRouting = "",
  fetchImpl = fetch,
} = {}) {
  return async function blazeFetch(input, init = {}) {
    const req = typeof Request !== "undefined" && input instanceof Request ? input : null;
    const urlStr = urlStringOf(input);
    const headers = new Headers(init?.headers ?? req?.headers ?? undefined);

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

    if (
      (providerRouting === "cheapest" || providerRouting === "fastest") &&
      !headers.has("x-blaze-provider")
    ) {
      headers.set("x-blaze-provider", providerRouting);
    }

    const nextInit = {
      ...init,
      headers,
      ...(req && init?.method === undefined ? { method: req.method } : {}),
      ...(req && init?.signal === undefined ? { signal: req.signal } : {}),
    };

    if (req && init?.body === undefined && req.method !== "GET" && req.method !== "HEAD") {
      nextInit.body = await req.arrayBuffer();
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
