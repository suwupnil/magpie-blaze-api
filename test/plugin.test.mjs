import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import BlazeDefault, { BlazeApiPlugin, _internal } from "../index.mjs";
import * as opencode1 from "../opencode.mjs";
import opencode2 from "../opencode2.mjs";

const {
  DEFAULT_BASE_URL,
  PROVIDER_ID,
  SDK,
  normalizeBaseURL,
  protocolForModel,
  isReasoningModel,
  variantsFor,
  formatModelName,
  supportsToolCall,
  buildConfigModels,
  transformCatalogModels,
  parseUsagePayload,
  tuneAnthropicMessagesBody,
  parseProvidersPayload,
  fetchBlazeProviders,
  collectDiagnostics,
  readMagpieStoredAccount,
  startDiagnosticsServer,
} = _internal;

function startMockServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString("utf8");
        await handler(req, res, body);
      } catch (err) {
        res.statusCode = 500;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: { message: err.message } }));
      }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        baseURL: `http://127.0.0.1:${addr.port}/paid/v1`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

test("entry exports conform to Magpie, OpenCode 1.x, and OpenCode 2.x", () => {
  assert.equal(typeof BlazeApiPlugin, "function");
  assert.equal(BlazeDefault, BlazeApiPlugin);
  // opencode.mjs must export ONLY the plugin function(s) and zero helper functions.
  const entries = Object.entries(opencode1);
  assert.equal(entries.length, 1);
  assert.equal(entries[0][0], "BlazeApiPlugin");
  assert.equal(typeof entries[0][1], "function");

  assert.equal(typeof opencode2?.id, "string");
  assert.equal(typeof opencode2?.setup, "function");

  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.main, "./opencode.mjs");
  assert.equal(pkg.exports["."], "./opencode2.mjs");
  assert.equal(pkg.exports["./server"], undefined);
  assert.ok(pkg.files.includes("page/"));
  assert.ok(pkg.magpie.icon.startsWith("data:image/svg+xml"));
  assert.ok(Buffer.byteLength(pkg.magpie.icon, "utf8") < 1024 * 1024);
  assert.equal(pkg.magpie.options.scope, "available");
  assert.equal(pkg.magpie.page.file, "page/index.html");
  assert.equal(pkg.magpie.page.service.option, "diagnosticsPort");
  assert.equal(pkg.magpie.page.service.port, 3489);

  // Page must follow Magpie's CSP rules (no inline script/style, uses _magpie/bridge.js).
  const pageHtml = readFileSync(new URL("../page/index.html", import.meta.url), "utf8");
  assert.match(pageHtml, /_magpie\/bridge\.js/);
  assert.match(pageHtml, /boot\.js/);
  assert.doesNotMatch(pageHtml, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(pageHtml, /<style[^>]*>/i);
});

test("normalizeBaseURL validates and normalizes URLs", () => {
  assert.equal(normalizeBaseURL(""), DEFAULT_BASE_URL);
  assert.equal(normalizeBaseURL("  "), DEFAULT_BASE_URL);
  assert.equal(normalizeBaseURL("https://api.blazeapi.org/paid/v1/"), "https://api.blazeapi.org/paid/v1");
  assert.equal(normalizeBaseURL("http://127.0.0.1:8080/v1///"), "http://127.0.0.1:8080/v1");
  assert.throws(() => normalizeBaseURL("ftp://example.com/v1"), /http/);
  assert.throws(() => normalizeBaseURL("https://user:pass@example.com/v1"), /credentials/);
  assert.throws(() => normalizeBaseURL("https://example.com/v1?foo=bar"), /query/);
  assert.throws(() => normalizeBaseURL("not-a-url"), /valid/);
});

test("protocolForModel and isReasoningModel classify BlazeAPI families", () => {
  assert.equal(protocolForModel("claude-opus-5-5"), "anthropic");
  assert.equal(protocolForModel("tokv2/claude-sonnet-5"), "anthropic");
  assert.equal(protocolForModel("free/claude-opus-5-5-temp"), "chat");
  assert.equal(protocolForModel("gpt-5.4"), "responses");
  assert.equal(protocolForModel("gpt-5.3-codex"), "responses");
  assert.equal(protocolForModel("o3-mini"), "responses");
  assert.equal(protocolForModel("gpt-4o"), "chat");
  assert.equal(protocolForModel("free/gpt-oss-120b"), "chat");
  assert.equal(protocolForModel("gemini-2.5-pro"), "chat");
  assert.equal(protocolForModel("deepseek-v3.2"), "chat");
  assert.equal(protocolForModel("claude-opus-5-5", { protocol: "chat" }), "chat");

  assert.equal(isReasoningModel("claude-sonnet-5"), true);
  assert.equal(isReasoningModel("gpt-5.4"), true);
  assert.equal(isReasoningModel("gemini-2.5-flash"), true);
  assert.equal(isReasoningModel("kimi-k3"), true);
  assert.equal(isReasoningModel("openai-gpt-oss-120b"), true);
  assert.equal(isReasoningModel("magistral-small-2509"), true);
  assert.equal(isReasoningModel("nvidia-nemotron-3-nano-30b-a3b"), true);
  assert.equal(isReasoningModel("grok-4.20-0309-reasoning"), true);
  assert.equal(isReasoningModel("relay-deepseek-v4.1-flash-1017-exc"), true);
  assert.equal(isReasoningModel("grok-4.20-0309-non-reasoning"), false);
  assert.equal(isReasoningModel("tavily-search"), false);
  assert.equal(isReasoningModel("gpt-4o"), false);
});

test("formatModelName formats BlazeAPI model IDs cleanly", () => {
  assert.equal(formatModelName("claude-opus-5-5"), "Claude Opus 5.5");
  assert.equal(formatModelName("free/deepseek-v4.1-flash"), "DeepSeek V4.1 Flash (Free)");
  assert.equal(formatModelName("tokv2/claude-sonnet-5"), "Claude Sonnet 5 (TokV2)");
  assert.equal(formatModelName("openai-gpt-oss-120b"), "OpenAI GPT OSS 120b");
  assert.equal(formatModelName("nvidia-nemotron-3-nano-30b-a3b"), "NVIDIA Nemotron 3 Nano 30b A3b");
  assert.equal(formatModelName("qwen3.8-2.4t-a95b"), "Qwen3.8 2.4t A95b");
  assert.equal(formatModelName("minimax-m3-1-flash"), "MiniMax M3.1 Flash");
  assert.equal(formatModelName("free/allam-2-7b"), "Allam 2 7b (Free)");
  assert.equal(formatModelName("free/deepseek-r1-0528-qwen3-8b"), "DeepSeek R1 0528 Qwen3 8b (Free)");
});

test("config hook populates seed catalog without overwriting existing user config", async () => {
  const hooks = await BlazeApiPlugin({});
  const cfg = {};
  await hooks.config(cfg);

  const p = cfg.provider[PROVIDER_ID];
  assert.equal(p.name, "BlazeAPI");
  assert.equal(p.npm, SDK.chat);
  assert.equal(p.api, DEFAULT_BASE_URL);
  assert.equal(p.models["claude-opus-5-5"].provider.npm, SDK.anthropic);
  assert.equal(p.models["gpt-5.4"].provider.npm, SDK.responses);
  assert.equal(p.models["free/deepseek-v4.1-flash"].free, true);

  // Preserves user-supplied provider config via ??=
  const existing = { name: "Custom Blaze", npm: SDK.chat, api: "https://custom.local/v1", models: {} };
  const cfg2 = { provider: { [PROVIDER_ID]: existing } };
  await hooks.config(cfg2);
  assert.equal(cfg2.provider[PROVIDER_ID], existing);
});

test("transformCatalogModels filters types, status, scopes, pricing, and prototype keys", () => {
  const raw = [
    { id: "__proto__", type: "chat", status: "healthy" },
    { id: "flux-2", type: "image", status: "healthy" },
    { id: "veo-3", type: "video", status: "healthy" },
    { id: "text-embedding-3-large", type: "embedding", status: "healthy" },
    { id: "tts-1", type: "audio", status: "healthy" },
    { id: "free/claude-opus-5-5-temp", type: "chat", status: "down", globally_available: false, is_free: true },
    {
      id: "claude-opus-5-5",
      type: "chat",
      status: "healthy",
      globally_available: true,
      available_for_account: false,
      unavailable_reason: "insufficient_payg_balance",
      context_window: 1000000,
      max_output: 128000,
      vision: true,
      is_free: false,
      price_in_per_m: 0.72,
      price_out_per_m: 3.6,
      price_cache_per_m: 0.612,
      cheapest_price_in_per_m: 0.5,
      cheapest_price_out_per_m: 2.5,
    },
    {
      id: "tokv2/claude-sonnet-5",
      type: "chat",
      status: "unused",
      globally_available: true,
      available_for_account: true,
      context_window: 200000,
      max_output: 8192,
      vision: true,
      is_free: false,
      price_in_per_m: 0,
      price_out_per_m: 0,
      tok_multiplier: { in: 2.8799999999999994, out: 4.8, cache: 2.8799999999999994 },
    },
    {
      id: "free/deepseek-v4.1-flash",
      type: "chat",
      status: "healthy",
      globally_available: true,
      available_for_account: true,
      context_window: 128000,
      max_output: 16000,
      vision: false,
      is_free: true,
      price_in_per_m: 0,
      price_out_per_m: 0,
    },
    {
      id: "tavily-search",
      type: "search",
      status: "unused",
      globally_available: true,
      available_for_account: true,
      is_free: false,
    },
    {
      id: "blocked-model",
      type: "chat",
      status: "healthy",
      globally_available: true,
      unavailable_reason: "key_model_restricted",
    },
  ];

  const all = transformCatalogModels(raw, DEFAULT_BASE_URL, { scope: "all" });
  assert.deepEqual(Object.keys(all).sort(), [
    "claude-opus-5-5",
    "free/deepseek-v4.1-flash",
    "tavily-search",
    "tokv2/claude-sonnet-5",
  ]);
  assert.equal(all["claude-opus-5-5"].api.npm, SDK.anthropic);
  assert.equal(all["claude-opus-5-5"].cost.input, 0.72);
  assert.equal(all["claude-opus-5-5"].cost.cache.read, 0.612);
  assert.equal(all["claude-opus-5-5"].free, undefined);
  assert.equal(all["tokv2/claude-sonnet-5"].free, undefined);
  assert.equal(all["tokv2/claude-sonnet-5"].rate, 4.8);
  assert.equal(all["free/deepseek-v4.1-flash"].free, true);
  assert.equal(all["tavily-search"].api.npm, SDK.chat);
  assert.equal(all["tavily-search"].capabilities.toolcall, false);

  const cheapest = transformCatalogModels(raw, DEFAULT_BASE_URL, {
    scope: "all",
    providerRouting: "cheapest",
  });
  assert.equal(cheapest["claude-opus-5-5"].cost.input, 0.5);
  assert.equal(cheapest["claude-opus-5-5"].cost.output, 2.5);

  const defaultScope = transformCatalogModels(raw, DEFAULT_BASE_URL);
  assert.equal("claude-opus-5-5" in defaultScope, false);
  assert.equal("free/deepseek-v4.1-flash" in defaultScope, true);

  const avail = transformCatalogModels(raw, DEFAULT_BASE_URL, { scope: "available" });
  assert.equal("claude-opus-5-5" in avail, false);
  assert.equal("free/deepseek-v4.1-flash" in avail, true);

  const freeOnly = transformCatalogModels(raw, DEFAULT_BASE_URL, { scope: "free" });
  assert.deepEqual(Object.keys(freeOnly), ["free/deepseek-v4.1-flash"]);
});

test("parseUsagePayload maps PAYG, free tier, unlimited, RPM, vault, and tokens_v2", () => {
  const now = Date.UTC(2026, 10, 28, 12, 0, 0);
  const payg = parseUsagePayload(
    {
      plan: "free",
      email: "dev@example.com",
      balance_usd: 12.4,
      tokens_used_today: 110000,
      token_limit: 550000,
      rpm_used: 2,
      rpm: 60,
      vault_tokens: 50000,
      tokens_v2_balance: 200000,
      credits_balance: 15,
    },
    now,
  );
  assert.equal(payg.plan, "PAYG");
  assert.equal(payg.user, "dev@example.com");
  assert.equal(payg.balance, "$12.40");
  assert.equal(payg.signIn, "kept");
  assert.equal(payg.windows[0].name, "Daily tokens");
  assert.equal(payg.windows[0].amount, 110000);
  assert.equal(payg.windows[0].limit, 550000);
  assert.equal(payg.windows[0].aside, true);
  assert.equal(payg.windows[1].name, "Rate limit");
  assert.equal(payg.windows[2].balance, 50000);
  assert.equal(payg.windows[3].balance, 200000);
  assert.equal(payg.windows[4].balance, 15);

  const free = parseUsagePayload({ plan: "free", tokensUsedToday: 50000, tokenLimit: 550000 }, now);
  assert.equal(free.plan, "Free");
  assert.equal(free.windows[0].aside, undefined);

  const unlim = parseUsagePayload({ plan: "pro", unlimited: true, tokens_used_today: 420000 }, now);
  assert.equal(unlim.plan, "Pro");
  assert.match(unlim.windows[0].display, /unlimited/);

  const nested = parseUsagePayload(
    { plan: { name: "ultra" }, tokens_used_today: 9500, tokv2_balance: 120000, bank_tokens: 30000 },
    now,
  );
  assert.equal(nested.plan, "Ultra");
  assert.equal(nested.windows[0].display, "9.5k used today");
  assert.equal(nested.windows[1].name, "Token vault");
  assert.equal(nested.windows[1].balance, 30000);
  assert.equal(nested.windows[2].name, "Tokens V2");
  assert.equal(nested.windows[2].balance, 120000);

  const liveShape = parseUsagePayload(
    {
      plan: "free",
      username: "devuser",
      tokens_used_today: 554,
      token_limit: 550000,
      vault_tokens: 1000,
      balance_usd: 0,
      request_credits: 3,
      plan_credits: 7,
      tok_bonus_tokens: 25000,
      tok_v2_tokens: 40000,
      quotas: {
        token_plan: { used: 554, limit: 550000, remaining: 549446, reset: "daily" },
      },
    },
    now,
  );
  assert.equal(liveShape.plan, "Free");
  assert.equal(liveShape.user, "devuser");
  assert.equal(liveShape.balance, "$0.00");
  assert.equal(liveShape.windows[0].amount, 554);
  assert.equal(liveShape.windows[0].limit, 550000);
  assert.equal(liveShape.windows[1].name, "Token vault");
  assert.equal(liveShape.windows[1].balance, 1000);
  assert.equal(liveShape.windows[2].name, "Bonus tokens");
  assert.equal(liveShape.windows[2].balance, 25000);
  assert.equal(liveShape.windows[3].name, "Tokens V2");
  assert.equal(liveShape.windows[3].balance, 40000);
  assert.equal(liveShape.windows[4].name, "Credits");
  assert.equal(liveShape.windows[4].balance, 10);

  const quotasFallback = parseUsagePayload(
    {
      plan: "starter",
      quotas: {
        token_plan: { used: 100, limit: 100000 },
        payg: { remaining_usd: 2.5 },
        tokv2: { remaining: 5000 },
        credits: { remaining: 4 },
        bonus: { balance: 1500 },
        vault: { balance: 2000 },
      },
    },
    now,
  );
  assert.equal(quotasFallback.balance, "$2.50");
  assert.equal(quotasFallback.windows.length, 5);
  assert.equal(quotasFallback.windows[0].aside, true);

  const meteredQuotas = parseUsagePayload(
    {
      plan: "pro",
      quotas: {
        tokv2: { used: 25000, limit: 100000, remaining: 75000 },
        credits: { used: 3, limit: 20, remaining: 17 },
      },
    },
    now,
  );
  assert.equal(meteredQuotas.windows[0].name, "Tokens V2");
  assert.equal(meteredQuotas.windows[0].amount, 25000);
  assert.equal(meteredQuotas.windows[0].limit, 100000);
  assert.equal(meteredQuotas.windows[1].name, "Credits");
  assert.equal(meteredQuotas.windows[1].amount, 3);
  assert.equal(meteredQuotas.windows[1].limit, 20);
});

test("full integration with mock BlazeAPI HTTP server (auth, loader, fetch, usage, models, failover)", async () => {
  const requests = [];
  let modelsDown = false;

  const mock = await startMockServer(async (req, res, body) => {
    requests.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body,
    });

    const authHeader = req.headers.authorization || req.headers["x-api-key"] || "";
    const validKey = authHeader === "Bearer blaze-good-key" || authHeader === "blaze-good-key";

    if (req.url === "/paid/v1/usage") {
      if (!validKey) {
        res.statusCode = 401;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: { message: "Invalid API key." } }));
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          plan: "pro",
          email: "ada@blazeapi.org",
          balance_usd: 15.25,
          tokens_used_today: 120000,
          token_limit: 550000,
        }),
      );
      return;
    }

    if (req.url === "/paid/v1/models") {
      if (!validKey) {
        res.statusCode = 401;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: { message: "Invalid API key." } }));
        return;
      }
      if (modelsDown) {
        res.statusCode = 503;
        res.end("upstream down");
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          object: "list",
          data: [
            {
              id: "claude-opus-5-5",
              type: "chat",
              status: "healthy",
              globally_available: true,
              available_for_account: true,
              context_window: 1000000,
              max_output: 128000,
              vision: true,
              is_free: false,
              price_in_per_m: 0.72,
              price_out_per_m: 3.6,
            },
            {
              id: "free/deepseek-v4.1-flash",
              type: "chat",
              status: "healthy",
              globally_available: true,
              available_for_account: true,
              context_window: 128000,
              max_output: 16000,
              vision: false,
              is_free: true,
              price_in_per_m: 0,
              price_out_per_m: 0,
            },
          ],
        }),
      );
      return;
    }

    if (req.url === "/paid/v1/messages") {
      res.statusCode = 200;
      res.setHeader("content-type", "text/event-stream");
      res.write('event: message_start\ndata: {"type":"message_start"}\n\n');
      res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
      return;
    }

    if (req.url === "/paid/v1/chat/completions") {
      const parsed = JSON.parse(body || "{}");
      if (parsed.model === "capped-model") {
        res.statusCode = 402;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: { code: "price_above_cap", message: "Price cap exceeded" } }));
        return;
      }
      if (parsed.model === "plan-locked") {
        res.statusCode = 403;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: { message: "model not available on your plan" } }));
        return;
      }
      if (parsed.model === "bad-key") {
        res.statusCode = 401;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ error: { type: "authentication_error", message: "Invalid API key." } }));
        return;
      }
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: "chatcmpl-1", choices: [{ message: { role: "assistant", content: "ok" } }] }));
      return;
    }

    res.statusCode = 404;
    res.end("not found");
  });

  try {
    const hooks = await BlazeApiPlugin({}, { baseURL: mock.baseURL, providerRouting: "cheapest" });

    // 1. Authorize failure on bad key
    const verifyMethod = hooks.auth.methods[1];
    const badAuth = await verifyMethod.authorize({ apiKey: "blaze-wrong", scope: "all", baseURL: "" });
    assert.equal(badAuth.type, "failed");
    assert.match(badAuth.error, /Invalid API key/);

    // 2. Authorize success on good key
    const goodAuth = await verifyMethod.authorize({
      apiKey: "blaze-good-key",
      scope: "free",
      baseURL: mock.baseURL,
    });
    assert.equal(goodAuth.type, "success");
    assert.equal(goodAuth.key, "blaze-good-key");
    assert.equal(goodAuth.accountId, "ada@blazeapi.org");
    assert.equal(goodAuth.email, "ada@blazeapi.org");
    assert.equal(goodAuth.account, "ada@blazeapi.org");
    assert.ok(goodAuth.uid);
    assert.equal(goodAuth.metadata.scope, "free");
    assert.equal(goodAuth.metadata.email, "ada@blazeapi.org");

    const accountAuth = {
      type: "api",
      key: goodAuth.key,
      metadata: goodAuth.metadata,
    };

    // 3. Usage check
    const usage = await hooks.auth.usage(async () => accountAuth);
    assert.equal(usage.plan, "Pro");
    assert.equal(usage.balance, "$15.25");
    assert.equal(usage.windows[0].amount, 120000);

    // 4. Models discovery (account scope = free) + fallback cache on 503
    const cfg = {};
    await hooks.config(cfg);
    const providerObj = { id: PROVIDER_ID, models: cfg.provider[PROVIDER_ID].models };

    const freeModels = await hooks.provider.models(providerObj, { auth: accountAuth });
    assert.deepEqual(Object.keys(freeModels), ["free/deepseek-v4.1-flash"]);

    const allModels = await hooks.provider.models(providerObj, {
      auth: { type: "api", key: "blaze-good-key", metadata: { baseURL: mock.baseURL } },
    });
    assert.deepEqual(Object.keys(allModels).sort(), ["claude-opus-5-5", "free/deepseek-v4.1-flash"]);

    modelsDown = true;
    const fellBack = await hooks.provider.models(providerObj, { auth: accountAuth });
    assert.equal(fellBack[Symbol.for("magpie.fellBack")], true);
    assert.deepEqual(Object.keys(fellBack), ["free/deepseek-v4.1-flash"]);
    modelsDown = false;

    // 5. Loader & fetch routing + headers
    const loaded = await hooks.auth.loader(async () => accountAuth, providerObj);
    assert.equal(loaded.baseURL, mock.baseURL);

    // Chat completions: Bearer + X-Blaze-Provider
    const chatRes = await loaded.fetch(`${mock.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": "opencode2-v1-key" },
      body: JSON.stringify({ model: "free/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(chatRes.status, 200);
    const lastChat = requests.at(-1);
    assert.equal(lastChat.headers.authorization, "Bearer blaze-good-key");
    assert.equal(lastChat.headers["x-api-key"], undefined);
    assert.equal(lastChat.headers["x-blaze-provider"], "cheapest");

    // Anthropic Messages: x-api-key + anthropic-version + SSE streaming
    const msgRes = await loaded.fetch(`${mock.baseURL}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer opencode2-v1-key" },
      body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 64, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(msgRes.status, 200);
    const sseText = await msgRes.text();
    assert.match(sseText, /message_start/);
    const lastMsg = requests.at(-1);
    assert.equal(lastMsg.headers["x-api-key"], "blaze-good-key");
    assert.equal(lastMsg.headers.authorization, undefined);
    assert.equal(lastMsg.headers["anthropic-version"], "2023-06-01");

    // Error classification headers
    const capRes = await loaded.fetch(`${mock.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "capped-model" }),
    });
    assert.equal(capRes.status, 402);
    assert.equal(capRes.headers.get("x-magpie-sign-in"), "kept");

    const planRes = await loaded.fetch(`${mock.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "plan-locked" }),
    });
    assert.equal(planRes.status, 403);
    assert.equal(planRes.headers.get("x-magpie-sign-in"), "kept");

    const badRes = await loaded.fetch(`${mock.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "bad-key" }),
    });
    assert.equal(badRes.status, 401);
    assert.equal(badRes.headers.get("x-magpie-sign-in"), "expired");

    // Provider routing supports explicit provider lists ("sirius,cosmos") & "best"
    const customRoutingHooks = await BlazeApiPlugin({}, { baseURL: mock.baseURL, providerRouting: "sirius, cosmos" });
    const customLoaded = await customRoutingHooks.auth.loader(async () => accountAuth, providerObj);
    await customLoaded.fetch(`${mock.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "free/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(requests.at(-1).headers["x-blaze-provider"], "sirius,cosmos");
  } finally {
    await mock.close();
  }
});

test("OpenCode 2.x adapter (opencode2.mjs) registers integration, provider, and SDK hook", async () => {
  const registeredMethods = [];
  const addedProviders = [];
  const sdkHooks = [];

  const ctx = {
    location: { directory: process.cwd() },
    integration: {
      connection: {
        active: async () => ({ type: "credential", id: "cred-1" }),
        resolve: async () => ({ type: "key", key: "blaze-oc2-test" }),
      },
      transform: async (fn) => {
        const editor = {
          update: () => {},
          method: {
            update: (entry) => registeredMethods.push(entry),
          },
        };
        fn(editor);
      },
    },
    provider: {
      transform: async (fn) => {
        const editor = {
          add: (item) => addedProviders.push(item),
        };
        fn(editor);
      },
      reload: async () => {},
    },
    aisdk: {
      hook: async (_name, fn, filter) => {
        sdkHooks.push({ fn, filter });
      },
    },
  };

  const stop = await opencode2.setup(ctx);
  try {
    assert.equal(addedProviders.length, 1);
    assert.equal(addedProviders[0].info.id, PROVIDER_ID);
    assert.equal(addedProviders[0].info.name, "BlazeAPI");
    const opus = addedProviders[0].models.find((m) => m.id === "claude-opus-5-5");
    assert.ok(opus);
    assert.equal(opus.capabilities.tools, true);
    assert.ok(opus.variants.some((v) => v.id === "medium" && v.settings?.thinking?.budgetTokens > 0));
    assert.ok(registeredMethods.some((m) => m.method?.type === "key"));
    assert.ok(registeredMethods.some((m) => m.method?.type === "oauth"));
    assert.equal(sdkHooks.length, 1);
    assert.equal(sdkHooks[0].filter.providerID, PROVIDER_ID);
  } finally {
    stop?.();
  }
});

test("supportsToolCall disables non-tool models and applies configurable overrides", () => {
  assert.equal(supportsToolCall("free/allam-2-7b"), false);
  assert.equal(supportsToolCall("allam-2-7b"), false);
  assert.equal(supportsToolCall("free/groq/compound-beta"), false);
  assert.equal(supportsToolCall("free/llama-guard"), false);
  assert.equal(supportsToolCall("tavily-search", { type: "search" }), false);
  assert.equal(supportsToolCall("free/llama-guard-4-12b"), false);
  assert.equal(supportsToolCall("claude-opus-5-5"), true);
  assert.equal(supportsToolCall("custom-no-tools", { supports_tools: false }), false);
  assert.equal(supportsToolCall("custom-no-tools-tc", { supports_tool_calling: false }), false);
  assert.equal(supportsToolCall("custom-no-tools-2", { capabilities: { toolcall: false } }), false);

  // Configurable overrides: exact > specific wildcard > broad wildcard > blocklist
  const opts = {
    toolcallOverrides: {
      "free/*": false,
      "free/deepseek-*": true,
      "gpt-4o": false,
    },
    disableToolcallModels: ["legacy-*"],
    enableToolcallModels: ["free/allam-2-7b"],
  };
  assert.equal(supportsToolCall("free/gemini-2.5-flash", null, opts), false);
  assert.equal(supportsToolCall("free/deepseek-v4.1-flash", null, opts), true);
  assert.equal(supportsToolCall("gpt-4o", null, opts), false);
  assert.equal(supportsToolCall("legacy-v1", null, opts), false);
  assert.equal(supportsToolCall("free/allam-2-7b", null, opts), true);

  const catalog = transformCatalogModels(
    [
      { id: "free/allam-2-7b", type: "chat", status: "healthy", available_for_account: true, is_free: true },
      { id: "free/deepseek-v4.1-flash", type: "chat", status: "healthy", available_for_account: true, is_free: true },
    ],
    DEFAULT_BASE_URL,
    { scope: "all" },
  );
  assert.equal(catalog["free/allam-2-7b"].capabilities.toolcall, false);
  assert.equal(catalog["free/deepseek-v4.1-flash"].capabilities.toolcall, true);
});

test("defaultModel, favorites, and prefix filters configure ordering and eligibility", async () => {
  const raw = [
    { id: "gpt-5.4", type: "chat", status: "healthy", available_for_account: true },
    { id: "claude-sonnet-5-5", type: "chat", status: "healthy", available_for_account: true },
    { id: "tokv2/claude-opus-5-5", type: "chat", status: "healthy", available_for_account: true },
    { id: "payg/grok-4", type: "chat", status: "healthy", available_for_account: true },
    { id: "free/deepseek-v4.1-flash", type: "chat", status: "healthy", available_for_account: true, is_free: true },
    { id: "free/allam-2-7b", type: "chat", status: "healthy", available_for_account: true, is_free: true },
  ];

  // Ordering places defaultModel first, then favorites in order, then rest
  const ordered = transformCatalogModels(raw, DEFAULT_BASE_URL, {
    scope: "all",
    defaultModel: "blazeapi/claude-sonnet-5-5",
    favorites: ["free/deepseek-v4.1-flash", "tokv2/*"],
  });
  assert.deepEqual(Object.keys(ordered), [
    "claude-sonnet-5-5",
    "free/deepseek-v4.1-flash",
    "tokv2/claude-opus-5-5",
    "gpt-5.4",
    "payg/grok-4",
    "free/allam-2-7b",
  ]);

  // includePrefixes & excludePrefixes
  const onlyFreeAndTokv2 = transformCatalogModels(raw, DEFAULT_BASE_URL, {
    scope: "all",
    includePrefixes: ["free", "tokv2/"],
    excludePrefixes: [],
  });
  assert.deepEqual(Object.keys(onlyFreeAndTokv2), [
    "tokv2/claude-opus-5-5",
    "free/deepseek-v4.1-flash",
    "free/allam-2-7b",
  ]);

  const unprefixedOnly = transformCatalogModels(raw, DEFAULT_BASE_URL, {
    scope: "all",
    includePrefixes: ["unprefixed"],
  });
  assert.deepEqual(Object.keys(unprefixedOnly), ["gpt-5.4", "claude-sonnet-5-5"]);

  const noPayg = transformCatalogModels(raw, DEFAULT_BASE_URL, {
    scope: "all",
    includePayg: false,
    excludePrefixes: ["free/"],
  });
  assert.deepEqual(Object.keys(noPayg), ["gpt-5.4", "claude-sonnet-5-5", "tokv2/claude-opus-5-5"]);

  const favsOnly = transformCatalogModels(raw, DEFAULT_BASE_URL, {
    scope: "all",
    defaultModel: "claude-sonnet-5-5",
    favorites: ["free/deepseek-v4.1-flash"],
    favoritesOnly: true,
  });
  assert.deepEqual(Object.keys(favsOnly), ["claude-sonnet-5-5", "free/deepseek-v4.1-flash"]);

  // favoritesOnly with no favorites/defaultModel configured does not wipe the catalog to 0
  const favsUnconfigured = transformCatalogModels(raw, DEFAULT_BASE_URL, {
    scope: "all",
    favoritesOnly: true,
  });
  assert.equal(Object.keys(favsUnconfigured).length, 6);

  // provider.models returns {} rather than unfiltered seed fallback when live models are filtered out
  const hideFreeMock = await startMockServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        data: [
          { id: "free/deepseek-v4.1-flash", type: "chat", status: "healthy", available_for_account: true, is_free: true },
        ],
      }),
    );
  });
  try {
    const filteredHooks = await BlazeApiPlugin(
      { magpie: { option: (_p, k) => k === "hide_free" } },
      { baseURL: hideFreeMock.baseURL, enableDiagnosticsServer: false },
    );
    const cfgFiltered = {};
    await filteredHooks.config(cfgFiltered);
    const liveFiltered = await filteredHooks.provider.models(
      { id: PROVIDER_ID, models: cfgFiltered.provider[PROVIDER_ID].models },
      { auth: { type: "api", key: "blaze-k" } },
    );
    assert.deepEqual(liveFiltered, {});
  } finally {
    await hideFreeMock.close();
  }

  // config() sets cfg.model when defaultModel is provided, without overwriting user cfg.model
  const hooks = await BlazeApiPlugin({}, {
    defaultModel: "free/deepseek-v4.1-flash",
    favorites: ["claude-sonnet-5-5"],
  });
  const cfg1 = {};
  await hooks.config(cfg1);
  assert.equal(cfg1.model, "blazeapi/free/deepseek-v4.1-flash");
  assert.equal(Object.keys(cfg1.provider[PROVIDER_ID].models)[0], "free/deepseek-v4.1-flash");

  const cfg2 = { model: "anthropic/claude-opus-4-6" };
  await hooks.config(cfg2);
  assert.equal(cfg2.model, "anthropic/claude-opus-4-6");

  // buildConfigModels respects prefix filters too
  const seedFreeOnly = buildConfigModels(DEFAULT_BASE_URL, { includePrefixes: ["free/"] });
  assert.ok(Object.keys(seedFreeOnly).every((id) => id.startsWith("free/")));

  // BlazeApiPlugin effectiveOptions preserves "unprefixed" + "free/" through double normalization
  const prefixHooks = await BlazeApiPlugin({}, { includePrefixes: ["free/", "unprefixed"] });
  const cfgPrefix = {};
  await prefixHooks.config(cfgPrefix);
  assert.equal(Object.keys(cfgPrefix.provider[PROVIDER_ID].models).length, 14);

  const unprefixedHooks = await BlazeApiPlugin({}, { includePrefixes: ["unprefixed"] });
  const cfgUnprefixed = {};
  await unprefixedHooks.config(cfgUnprefixed);
  assert.equal(Object.keys(cfgUnprefixed.provider[PROVIDER_ID].models).length, 12);
  assert.ok(Object.keys(cfgUnprefixed.provider[PROVIDER_ID].models).every((id) => !id.includes("/")));
});

test("Anthropic thinking budget & prompt caching tuning on /paid/v1/messages", async () => {
  // variantsFor exposes thinking budgets for Claude models
  const anthropicVariants = variantsFor("anthropic", true, {
    anthropicThinkingBudgets: { low: 2048, medium: 12000, high: 28000, xhigh: 40000 },
  });
  assert.deepEqual(anthropicVariants.low, { thinking: { type: "enabled", budgetTokens: 2048 } });
  assert.deepEqual(anthropicVariants.high, { thinking: { type: "enabled", budgetTokens: 28000 } });
  assert.deepEqual(anthropicVariants.xhigh, { thinking: { type: "enabled", budgetTokens: 40000 } });

  // Direct unit tests of tuneAnthropicMessagesBody
    const tunedEffort = tuneAnthropicMessagesBody(
    {
      model: "claude-sonnet-5-5",
      max_tokens: 8192,
      temperature: 0.7,
      top_k: 40,
      top_p: 0.85,
      system: "You are helpful.",
      tools: [{ name: "read", input_schema: { type: "object" } }],
      messages: [
        {
          role: "user",
          content: [
            { type: "thinking", thinking: "old" },
            { type: "text", text: "Hi" },
            { type: "text", text: "   " },
          ],
        },
      ],
    },
    {
      effort: "high",
      thinkingBudgets: { high: 32768 },
      cacheControl: "ephemeral",
      cacheTTL: "1h",
    },
  );
  assert.equal(tunedEffort.changed, true);
  assert.equal(tunedEffort.added1hCache, true);
  // Clamped to max_tokens - 1
  assert.deepEqual(tunedEffort.body.thinking, { type: "enabled", budget_tokens: 8191 });
  // Incompatible sampling params removed when thinking enabled
  assert.equal(tunedEffort.body.temperature, undefined);
  assert.equal(tunedEffort.body.top_k, undefined);
  assert.equal(tunedEffort.body.top_p, undefined);
  // Prompt cache breakpoints added to tools, system, and non-thinking/non-empty message block
  assert.deepEqual(tunedEffort.body.tools[0].cache_control, { type: "ephemeral", ttl: "1h" });
  assert.deepEqual(tunedEffort.body.system[0].cache_control, { type: "ephemeral", ttl: "1h" });
  assert.equal(tunedEffort.body.messages[0].content[0].cache_control, undefined);
  assert.deepEqual(tunedEffort.body.messages[0].content[1].cache_control, { type: "ephemeral", ttl: "1h" });
  assert.equal(tunedEffort.body.messages[0].content[2].cache_control, undefined);

  // Small max_tokens <= 1024 skips thinking injection safely
  const smallMax = tuneAnthropicMessagesBody(
    { model: "claude-haiku-4.5", max_tokens: 512, messages: [{ role: "user", content: "hi" }] },
    { thinkingBudget: 8192 },
  );
  assert.equal(smallMax.body.thinking, undefined);

  // Off mode strips cache_control; effort=none disables thinking
  const stripped = tuneAnthropicMessagesBody(
    {
      model: "claude-opus-5-5",
      max_tokens: 4096,
      system: [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }],
      tools: [{ name: "t", cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }] }],
    },
    { effort: "none", cacheControl: "off" },
  );
  assert.deepEqual(stripped.body.thinking, { type: "disabled" });
  assert.equal(stripped.body.system[0].cache_control, undefined);
  assert.equal(stripped.body.tools[0].cache_control, undefined);
  assert.equal(stripped.body.messages[0].content[0].cache_control, undefined);

  // End-to-end via BlazeApiPlugin + Magpie UI switch + x-magpie-effort header
  const seen = [];
  const mock = await startMockServer(async (req, res, body) => {
    seen.push({ url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "msg_1", type: "message", content: [{ type: "text", text: "ok" }] }));
  });

  try {
    let uiPromptCache = true;
    const hooks = await BlazeApiPlugin(
      {
        magpie: {
          option: (_prov, key) => (key === "anthropic_prompt_cache" ? uiPromptCache : false),
        },
      },
      {
        baseURL: mock.baseURL,
        enableDiagnosticsServer: false,
        anthropicThinkingBudgets: { medium: 12000 },
        anthropicCacheTTL: "1h",
      },
    );
    const loaded = await hooks.auth.loader(async () => ({ type: "api", key: "blaze-claude-test" }));

    await loaded.fetch(`${mock.baseURL}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-magpie-effort": "medium",
      },
      body: JSON.stringify({
        model: "claude-opus-5-5",
        max_tokens: 32000,
        system: "Be concise.",
        messages: [{ role: "user", content: "Hello" }],
      }),
    });

    const sent = seen.at(-1);
    assert.equal(sent.headers["x-magpie-effort"], undefined);
    assert.equal(sent.headers["x-api-key"], "blaze-claude-test");
    assert.match(sent.headers["anthropic-beta"] || "", /extended-cache-ttl-2025-04-11/);
    assert.deepEqual(sent.body.thinking, { type: "enabled", budget_tokens: 12000 });
    assert.deepEqual(sent.body.system[0].cache_control, { type: "ephemeral", ttl: "1h" });

    // Non-/messages endpoints are untouched
    await loaded.fetch(`${mock.baseURL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-magpie-effort": "medium" },
      body: JSON.stringify({
        model: "gpt-4o",
        messages: [{ role: "user", content: "Hello" }],
      }),
    });
    const chatSent = seen.at(-1);
    assert.equal(chatSent.headers["x-magpie-effort"], undefined);
    assert.equal(chatSent.body.thinking, undefined);
  } finally {
    await mock.close();
  }
});

test("diagnostics server & /paid/v1/providers health, latency, and pricing integration", async () => {
  // parseProvidersPayload handles multiple BlazeAPI shapes
  const mapParsed = parseProvidersPayload({
    status: "ok",
    data: {
      sirius: { status: "healthy", latency_ms: 84, uptime: 99.9, model_count: 42 },
      cosmos: { status: "degraded", latencyMs: 410, error: "elevated latency" },
      draco: { healthy: false, message: "maintenance" },
    },
  });
  assert.equal(mapParsed.providers.length, 3);
  assert.deepEqual(mapParsed.summary, { total: 3, healthy: 1, degraded: 1, down: 1, unknown: 0 });
  assert.equal(mapParsed.providers[0].latencyMs, 84);

  const flatWithMeta = parseProvidersPayload({
    status: "ok",
    sirius: { status: "healthy", latency_ms: 55 },
  });
  assert.equal(flatWithMeta.providers.length, 1);
  assert.equal(flatWithMeta.providers[0].id, "sirius");

  const mock = await startMockServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/paid/v1/providers") {
      res.end(
        JSON.stringify({
          data: [
            { id: "sirius", name: "Sirius", status: "healthy", latency_ms: 65, uptime: 99.95, model_count: 18 },
            { id: "orion", name: "Orion", status: "down", latency_ms: 0, error: "upstream timeout" },
          ],
        }),
      );
      return;
    }
    if (req.url === "/paid/v1/models") {
      res.end(
        JSON.stringify({
          data: [
            {
              id: "claude-sonnet-5-5",
              type: "chat",
              status: "healthy",
              available_for_account: true,
              context_window: 1000000,
              max_output: 128000,
              vision: true,
              price_in_per_m: 0.4056,
              price_out_per_m: 2.03,
              price_cache_per_m: 0.34476,
            },
            {
              id: "free/allam-2-7b",
              type: "chat",
              status: "healthy",
              available_for_account: true,
              is_free: true,
              price_in_per_m: 0,
              price_out_per_m: 0,
            },
          ],
        }),
      );
      return;
    }
    if (req.url === "/paid/v1/usage") {
      res.end(
        JSON.stringify({
          plan: "pro",
          email: "diag@blazeapi.org",
          balance_usd: 9.5,
          tokens_used_today: 12000,
          token_limit: 500000,
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  // Temp Magpie plugin-auth.json for stored account fallback
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "blaze-diag-test-"));
  const authFile = path.join(tmpDir, "plugin-auth.json");
  writeFileSync(
    authFile,
    JSON.stringify({
      "blazeapi#secondary": {
        type: "api",
        key: "blaze-secondary-key",
        accountId: "secondary@blazeapi.org",
      },
      blazeapi: {
        type: "api",
        key: "blaze-secret-diagnostic-key",
        accountId: "diag@blazeapi.org",
        metadata: { scope: "all" },
      },
    }),
  );

  let diagHandle = null;
  try {
    const stored = readMagpieStoredAccount(authFile);
    assert.equal(stored.apiKey, "blaze-secret-diagnostic-key");
    assert.equal(stored.accountLabel, "diag@blazeapi.org");

    const directProviders = await fetchBlazeProviders({
      baseURL: mock.baseURL,
      apiKey: "blaze-secret-diagnostic-key",
    });
    assert.equal(directProviders.ok, true);
    assert.equal(directProviders.summary.healthy, 1);
    assert.equal(directProviders.summary.down, 1);

    const directDiag = await collectDiagnostics({
      baseURL: mock.baseURL,
      apiKey: "blaze-secret-diagnostic-key",
      accountLabel: "diag@blazeapi.org",
      opts: { defaultModel: "claude-sonnet-5-5", scope: "all" },
    });
    assert.equal(directDiag.ok, true);
    assert.equal(directDiag.catalogSource, "live");
    assert.equal(directDiag.models.length, 2);
    assert.equal(directDiag.models[0].isDefault, true);
    assert.equal(directDiag.models[0].cost.input, 0.4056);
    assert.equal(directDiag.models[1].toolcall, false);
    // Secret key must never leak
    assert.equal(JSON.stringify(directDiag).includes("blaze-secret-diagnostic-key"), false);

    // Full plugin-hosted diagnostics server on ephemeral port 0
    await BlazeApiPlugin(
      { magpie: { option: () => false } },
      {
        baseURL: mock.baseURL,
        authFilePath: authFile,
        diagnosticsPort: 0,
        enableDiagnosticsServer: true,
        defaultModel: "claude-sonnet-5-5",
        onDiagnosticsServer: (h) => {
          diagHandle = h;
        },
      },
    );
    assert.ok(diagHandle);
    const bound = await diagHandle.ready;
    assert.equal(bound.ok, true);
    assert.ok(bound.port > 0);

    const htmlRes = await fetch(`http://127.0.0.1:${bound.port}/`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.match(htmlText, /BlazeAPI Diagnostics/);
    const tokenMatch = htmlText.match(/data-token="([a-f0-9]+)"/);
    assert.ok(tokenMatch);
    const pageToken = tokenMatch[1];

    const cssRes = await fetch(`http://127.0.0.1:${bound.port}/app.css`);
    assert.equal(cssRes.status, 200);

    const jsRes = await fetch(`http://127.0.0.1:${bound.port}/app.js`);
    assert.equal(jsRes.status, 200);

    // Sandboxed iframe (Origin: null) succeeds with page token and returns ACAO: null
    const sandboxDiagRes = await fetch(
      `http://127.0.0.1:${bound.port}/api/diagnostics?t=${encodeURIComponent(pageToken)}`,
      { headers: { Origin: "null" } },
    );
    assert.equal(sandboxDiagRes.status, 200);
    assert.equal(sandboxDiagRes.headers.get("access-control-allow-origin"), "null");

    // Sandboxed iframe without valid token or foreign Origin is rejected
    const missingTokenRes = await fetch(`http://127.0.0.1:${bound.port}/api/diagnostics`, {
      headers: { Origin: "null" },
    });
    assert.equal(missingTokenRes.status, 403);

    const foreignOriginRes = await fetch(
      `http://127.0.0.1:${bound.port}/api/diagnostics?t=${encodeURIComponent(pageToken)}`,
      { headers: { Origin: "https://evil.example.com" } },
    );
    assert.equal(foreignOriginRes.status, 403);
    assert.equal(foreignOriginRes.headers.get("access-control-allow-origin"), null);

    const apiRes = await fetch(`http://127.0.0.1:${bound.port}/api/diagnostics`);
    assert.equal(apiRes.status, 200);
    const apiJson = await apiRes.json();
    assert.equal(apiJson.account.signedIn, true);
    assert.equal(apiJson.account.balance, "$9.50");
    assert.equal(apiJson.providers.length, 2);
    assert.equal(apiJson.models[0].cost.output, 2.03);
    assert.equal(JSON.stringify(apiJson).includes("blaze-secret-diagnostic-key"), false);

    // DNS-rebinding guard rejects foreign Host header
    const rebindRes = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: bound.port,
          path: "/api/health",
          headers: { Host: "evil.example.com" },
        },
        resolve,
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(rebindRes.statusCode, 403);
    rebindRes.resume();

    // EADDRINUSE on secondary server does not throw
    const dupServer = startDiagnosticsServer({ port: bound.port });
    const dupBound = await dupServer.ready;
    assert.equal(dupBound.ok, false);
    await dupServer.close();
  } finally {
    await diagHandle?.close();
    await mock.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
