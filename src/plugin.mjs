import { createHash } from "node:crypto";
import {
  BLAZE_ICON_DATA_URI,
  DEFAULT_BASE_URL,
  DEFAULT_DIAGNOSTICS_PORT,
  PROVIDER_ID,
  PROVIDER_NAME,
  SDK,
} from "./constants.mjs";
import {
  readMagpieStoredAccount,
  startDiagnosticsServer,
} from "./diagnostics.mjs";
import { createBlazeFetch, sanitizeProviderRouting } from "./fetch.mjs";
import {
  buildConfigModels,
  fetchBlazeModels,
  normalizeBaseURL,
  normalizePatternList,
  normalizePrefixList,
  parseThinkingBudgets,
  qualifyModelId,
} from "./models.mjs";
import { fetchBlazeUsage } from "./usage.mjs";

function extractApiKey(auth) {
  if (!auth || typeof auth !== "object") return "";
  const raw = auth.type === "oauth" ? (auth.access ?? auth.key) : (auth.key ?? auth.access);
  return typeof raw === "string" ? raw.trim() : "";
}

function maskKey(key) {
  const s = String(key || "").trim();
  if (s.length <= 10) return `${s.slice(0, 4)}…`;
  return `${s.slice(0, 8)}…${s.slice(-4)}`;
}

function fingerprint(key) {
  return createHash("sha256").update(String(key || "")).digest("hex").slice(0, 16);
}

function magpieSwitch(magpie, key) {
  if (!magpie || typeof magpie.option !== "function") return false;
  try {
    return magpie.option(PROVIDER_ID, key) === true;
  } catch {
    return false;
  }
}

function effectiveOptions(auth, provider, pluginOpts, defaultBaseURL, magpie) {
  const meta = auth?.metadata && typeof auth.metadata === "object" ? auth.metadata : {};
  const provOpts = provider?.options && typeof provider.options === "object" ? provider.options : {};

  let baseURL = defaultBaseURL;
  const rawBase = meta.baseURL || pluginOpts.baseURL || provOpts.baseURL;
  if (rawBase) {
    try {
      baseURL = normalizeBaseURL(rawBase);
    } catch {
      baseURL = defaultBaseURL;
    }
  }

  const scope = ["all", "available", "free"].includes(meta.scope)
    ? meta.scope
    : ["all", "available", "free"].includes(pluginOpts.scope)
      ? pluginOpts.scope
      : "available";

  const protocol =
    pluginOpts.protocol === "chat" || meta.protocol === "chat" ? "chat" : "auto";

  const providerRouting = sanitizeProviderRouting(
    String(meta.providerRouting ?? pluginOpts.providerRouting ?? ""),
  );

  const liveFavoritesOnly = magpieSwitch(magpie, "favorites_only");
  const liveHideFree = magpieSwitch(magpie, "hide_free");
  const liveHideTokV2 = magpieSwitch(magpie, "hide_tokv2");
  const liveHidePayg = magpieSwitch(magpie, "hide_payg");
  const livePromptCache = magpieSwitch(magpie, "anthropic_prompt_cache");

  const defaultModel = String(
    meta.defaultModel ?? pluginOpts.defaultModel ?? provOpts.defaultModel ?? "",
  ).trim();
  const favorites = normalizePatternList(
    pluginOpts.favorites ?? pluginOpts.pinnedModels ?? provOpts.favorites ?? provOpts.pinnedModels,
  );
  const favoritesOnly =
    Boolean(pluginOpts.favoritesOnly ?? provOpts.favoritesOnly) || liveFavoritesOnly;

  const includePrefixes = normalizePrefixList(
    pluginOpts.includePrefixes ?? provOpts.includePrefixes,
  );
  const excludePrefixes = normalizePrefixList(
    pluginOpts.excludePrefixes ?? provOpts.excludePrefixes,
  );

  const rawBudget = Number(
    meta.anthropicThinkingBudget ??
      pluginOpts.anthropicThinkingBudget ??
      provOpts.anthropicThinkingBudget ??
      0,
  );
  const anthropicThinkingBudget =
    Number.isFinite(rawBudget) && rawBudget >= 1024 ? Math.trunc(rawBudget) : 0;
  const anthropicThinkingBudgets = parseThinkingBudgets({
    anthropicThinkingBudgets:
      pluginOpts.anthropicThinkingBudgets ?? provOpts.anthropicThinkingBudgets,
  });

  const anthropicCacheControl = livePromptCache
    ? "ephemeral"
    : (meta.anthropicCacheControl ??
        pluginOpts.anthropicCacheControl ??
        provOpts.anthropicCacheControl ??
        "auto");
  const rawTTL = String(
    meta.anthropicCacheTTL ?? pluginOpts.anthropicCacheTTL ?? provOpts.anthropicCacheTTL ?? "",
  )
    .trim()
    .toLowerCase();
  const anthropicCacheTTL = rawTTL === "1h" || rawTTL === "5m" ? rawTTL : "";

  return {
    baseURL,
    scope,
    protocol,
    providerRouting,
    defaultModel,
    favorites,
    favoritesOnly,
    includePrefixes,
    excludePrefixes,
    includeSearchModels: pluginOpts.includeSearchModels !== false,
    includeTokV2: pluginOpts.includeTokV2 !== false && !liveHideTokV2,
    includePayg: pluginOpts.includePayg !== false && !liveHidePayg,
    includeFree: pluginOpts.includeFree !== false && !liveHideFree,
    includeUnavailable: Boolean(pluginOpts.includeUnavailable),
    toolcallOverrides: pluginOpts.toolcallOverrides ?? provOpts.toolcallOverrides ?? {},
    disableToolcallModels:
      pluginOpts.disableToolcallModels ?? provOpts.disableToolcallModels ?? [],
    enableToolcallModels:
      pluginOpts.enableToolcallModels ?? provOpts.enableToolcallModels ?? [],
    anthropicThinkingBudget,
    anthropicThinkingBudgets,
    anthropicCacheControl,
    anthropicCacheTTL,
  };
}

const AUTH_OPTIONS = [
  {
    key: "favorites_only",
    label: "Show pinned favorites only",
    labels: { zh: "仅显示置顶常用模型" },
    description: "Hide non-favorite models when favorites or defaultModel are configured.",
    descriptions: { zh: "仅保留 defaultModel 与 favorites 中配置的常用模型。" },
    default: false,
    filtersModels: true,
  },
  {
    key: "hide_free",
    label: "Hide free/* models",
    labels: { zh: "隐藏 free/* 免费模型" },
    description: "Exclude free/* models from the BlazeAPI catalog.",
    descriptions: { zh: "从 BlazeAPI 模型列表中排除 free/* 模型。" },
    default: false,
    filtersModels: true,
  },
  {
    key: "hide_tokv2",
    label: "Hide tokv2/* models",
    labels: { zh: "隐藏 tokv2/* 模型" },
    description: "Exclude Tokens V2 (tokv2/*) models from the BlazeAPI catalog.",
    descriptions: { zh: "从 BlazeAPI 模型列表中排除 tokv2/* 模型。" },
    default: false,
    filtersModels: true,
  },
  {
    key: "hide_payg",
    label: "Hide payg/* models",
    labels: { zh: "隐藏 payg/* 模型" },
    description: "Exclude payg/* prefix models from the BlazeAPI catalog.",
    descriptions: { zh: "从 BlazeAPI 模型列表中排除 payg/* 前缀模型。" },
    default: false,
    filtersModels: true,
  },
  {
    key: "anthropic_prompt_cache",
    label: "Enable Claude prompt caching",
    labels: { zh: "启用 Claude 提示词缓存" },
    description: "Automatically add ephemeral cache_control breakpoints on /paid/v1/messages.",
    descriptions: { zh: "自动在 /paid/v1/messages 请求上添加 ephemeral cache_control 断点。" },
    default: false,
    placement: "top",
  },
];

export async function BlazeApiPlugin(input = {}, options = {}) {
  const mergedOpts = {
    ...(input?.magpie?.options && typeof input.magpie.options === "object"
      ? input.magpie.options
      : {}),
    ...(options && typeof options === "object" ? options : {}),
  };

  const defaultBaseURL = normalizeBaseURL(mergedOpts.baseURL || DEFAULT_BASE_URL);
  const fetchImpl = mergedOpts.fetchImpl ?? fetch;
  const now = mergedOpts.now ?? Date.now;
  const accountCaches = new Map();
  let lastActiveAccount = null;

  const rememberAccount = (auth) => {
    const apiKey = extractApiKey(auth);
    if (!apiKey) return;
    lastActiveAccount = {
      auth,
      apiKey,
      accountLabel: String(
        auth?.accountId ?? auth?.account ?? auth?.email ?? auth?.metadata?.email ?? "",
      ).trim(),
    };
  };

  const rememberModels = (cacheKey, models) => {
    accountCaches.delete(cacheKey);
    accountCaches.set(cacheKey, models);
    if (accountCaches.size > 32) {
      accountCaches.delete(accountCaches.keys().next().value);
    }
  };

  const rawDiagPort = mergedOpts.diagnosticsPort;
  const hasCustomDiagPort =
    rawDiagPort !== undefined &&
    rawDiagPort !== null &&
    String(rawDiagPort).trim() !== "" &&
    Number.isInteger(Number(rawDiagPort)) &&
    Number(rawDiagPort) >= 0;
  const diagnosticsPort = hasCustomDiagPort ? Number(rawDiagPort) : DEFAULT_DIAGNOSTICS_PORT;
  const shouldStartDiagnostics =
    mergedOpts.enableDiagnosticsServer === true ||
    (Boolean(input?.magpie) &&
      mergedOpts.enableDiagnosticsServer !== false &&
      diagnosticsPort > 0);

  if (shouldStartDiagnostics) {
    const diagServer = startDiagnosticsServer({
      port: diagnosticsPort,
      fetchImpl,
      now,
      getContext: () => {
        const stored =
          readMagpieStoredAccount(mergedOpts.authFilePath) || lastActiveAccount;
        const auth = stored?.auth || null;
        const opts = effectiveOptions(
          auth,
          null,
          mergedOpts,
          defaultBaseURL,
          input?.magpie,
        );
        return {
          baseURL: opts.baseURL,
          apiKey: stored?.apiKey || "",
          accountLabel: stored?.accountLabel || "",
          opts,
          fetchImpl,
        };
      },
    });
    if (typeof mergedOpts.onDiagnosticsServer === "function") {
      mergedOpts.onDiagnosticsServer(diagServer);
    }
  }

  return {
    async config(cfg) {
      const opts = effectiveOptions(null, null, mergedOpts, defaultBaseURL, input?.magpie);
      cfg.provider ??= {};
      cfg.provider[PROVIDER_ID] ??= {
        name: PROVIDER_NAME,
        npm: SDK.chat,
        api: defaultBaseURL,
        models: buildConfigModels(defaultBaseURL, opts),
      };
      if (opts.defaultModel && !cfg.model) {
        cfg.model = qualifyModelId(opts.defaultModel);
      }
    },

    auth: {
      provider: PROVIDER_ID,
      icon: BLAZE_ICON_DATA_URI,
      options: AUTH_OPTIONS,
      methods: [
        {
          type: "api",
          label: "BlazeAPI Key",
          placeholder: "blaze-…",
        },
        {
          type: "api",
          label: "BlazeAPI Key (verify & configure)",
          prompts: [
            {
              type: "password",
              key: "apiKey",
              message: "BlazeAPI API key",
              placeholder: "blaze-…",
              validate: (v) => (v && v.trim() ? undefined : "API key is required"),
            },
            {
              type: "select",
              key: "scope",
              message: "Model catalog scope",
              options: [
                {
                  label: "Available for account (recommended)",
                  value: "available",
                  hint: "Only models your current balance/plan can call; paid models appear when you top up",
                },
                {
                  label: "All chat models",
                  value: "all",
                  hint: "Full catalog including PAYG models even with $0 balance",
                },
                {
                  label: "Free models only",
                  value: "free",
                  hint: "Only free/* models",
                },
              ],
            },
            {
              type: "text",
              key: "baseURL",
              message: "Custom Base URL (optional — leave empty for default)",
              placeholder: DEFAULT_BASE_URL,
              required: false,
              validate: (v) => {
                if (!v || !v.trim()) return undefined;
                try {
                  normalizeBaseURL(v);
                  return undefined;
                } catch (err) {
                  return err.message;
                }
              },
            },
          ],
          async authorize(inputs, extra) {
            const obj =
              inputs && typeof inputs === "object" && !Array.isArray(inputs)
                ? inputs
                : {};
            const apiKey = String(
              (typeof inputs === "string" ? inputs : obj.apiKey ?? obj.key ?? obj.token) || "",
            ).trim();
            if (!apiKey) {
              return { type: "failed", error: "BlazeAPI API key is required." };
            }

            let customBaseURL;
            const rawBase = String(obj.baseURL || "").trim();
            if (rawBase) {
              try {
                customBaseURL = normalizeBaseURL(rawBase);
              } catch (err) {
                return { type: "failed", error: err.message };
              }
            }

            const targetBase = customBaseURL || defaultBaseURL;
            const defaultScope = ["all", "available", "free"].includes(mergedOpts.scope)
              ? mergedOpts.scope
              : "available";
            const scope = ["all", "available", "free"].includes(obj.scope)
              ? obj.scope
              : defaultScope;

            const usage = await fetchBlazeUsage({
              baseURL: targetBase,
              apiKey,
              fetchImpl,
              signal: extra?.signal,
              now,
            });

            if (usage.signIn === "expired") {
              return {
                type: "failed",
                error: usage.error || "Invalid BlazeAPI API key.",
              };
            }

            let plan = usage.plan;
            let user = usage.user;

            if (usage.error) {
              // Fallback check via /models in case a custom proxy omits /usage.
              try {
                await fetchBlazeModels({
                  baseURL: targetBase,
                  apiKey,
                  fetchImpl,
                  signal: extra?.signal,
                  opts: { ...mergedOpts, scope },
                });
              } catch (err) {
                return {
                  type: "failed",
                  error: err?.message || usage.error,
                };
              }
            }

            const accountId =
              user || (plan ? `${plan} (${maskKey(apiKey)})` : maskKey(apiKey));
            const metadata = {};
            if (scope !== "available" || (obj.scope && obj.scope !== defaultScope)) {
              metadata.scope = scope;
            }
            if (customBaseURL && customBaseURL !== DEFAULT_BASE_URL) {
              metadata.baseURL = customBaseURL;
            }
            if (plan) metadata.plan = plan;
            if (user && user.includes("@")) metadata.email = user;

            return {
              type: "success",
              key: apiKey,
              accountId,
              uid: fingerprint(apiKey),
              account: accountId,
              ...(user && user.includes("@") ? { email: user } : {}),
              metadata,
            };
          },
        },
      ],

      async loader(getAuth, provider) {
        const auth = await getAuth();
        const apiKey = extractApiKey(auth);
        if (!apiKey) return {};
        rememberAccount(auth);
        const acc = effectiveOptions(auth, provider, mergedOpts, defaultBaseURL, input?.magpie);
        return {
          baseURL: acc.baseURL,
          apiKey,
          fetch: createBlazeFetch({
            apiKey,
            providerRouting: acc.providerRouting,
            anthropicThinkingBudget: acc.anthropicThinkingBudget,
            anthropicThinkingBudgets: acc.anthropicThinkingBudgets,
            anthropicCacheControl: acc.anthropicCacheControl,
            anthropicCacheTTL: acc.anthropicCacheTTL,
            getRuntimeOptions: () =>
              effectiveOptions(auth, provider, mergedOpts, defaultBaseURL, input?.magpie),
            fetchImpl,
          }),
        };
      },

      async usage(getAuth, provider) {
        const auth = await getAuth();
        const apiKey = extractApiKey(auth);
        if (!apiKey) {
          return {
            error: "Not signed in to BlazeAPI",
            signIn: "expired",
            windows: [],
          };
        }
        rememberAccount(auth);
        const acc = effectiveOptions(auth, provider, mergedOpts, defaultBaseURL, input?.magpie);
        return fetchBlazeUsage({
          baseURL: acc.baseURL,
          apiKey,
          fetchImpl,
          now,
        });
      },
    },

    provider: {
      id: PROVIDER_ID,
      async models(provider, { auth } = {}) {
        if (!auth) return provider.models;
        const apiKey = extractApiKey(auth);
        if (!apiKey) return provider.models;
        rememberAccount(auth);

        const acc = effectiveOptions(auth, provider, mergedOpts, defaultBaseURL, input?.magpie);
        const cacheKey = JSON.stringify([
          acc.baseURL,
          acc.scope,
          acc.protocol,
          acc.providerRouting,
          acc.defaultModel,
          acc.favorites,
          acc.favoritesOnly,
          acc.includePrefixes,
          acc.excludePrefixes,
          acc.includeSearchModels,
          acc.includeTokV2,
          acc.includePayg,
          acc.includeFree,
          acc.includeUnavailable,
          acc.toolcallOverrides,
          acc.disableToolcallModels,
          acc.enableToolcallModels,
          acc.anthropicThinkingBudgets,
          fingerprint(apiKey),
        ]);

        try {
          const { models, rawCount } = await fetchBlazeModels({
            baseURL: acc.baseURL,
            apiKey,
            fetchImpl,
            opts: acc,
          });
          if (Object.keys(models).length > 0 || rawCount > 0) {
            rememberModels(cacheKey, models);
            return models;
          }
          const cached = accountCaches.get(cacheKey);
          if (cached) {
            const fallback = { ...cached };
            fallback[Symbol.for("magpie.fellBack")] = true;
            return fallback;
          }
          return provider.models;
        } catch (err) {
          if (err?.signIn === "expired") throw err;
          const cached = accountCaches.get(cacheKey);
          if (cached) {
            const fallback = { ...cached };
            fallback[Symbol.for("magpie.fellBack")] = true;
            return fallback;
          }
          return provider.models;
        }
      },
    },
  };
}
