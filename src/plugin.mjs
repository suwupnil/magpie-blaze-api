import { createHash } from "node:crypto";
import {
  BLAZE_ICON_DATA_URI,
  DEFAULT_BASE_URL,
  PROVIDER_ID,
  PROVIDER_NAME,
  SDK,
} from "./constants.mjs";
import { createBlazeFetch, sanitizeProviderRouting } from "./fetch.mjs";
import {
  buildConfigModels,
  fetchBlazeModels,
  normalizeBaseURL,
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

function effectiveOptions(auth, provider, pluginOpts, defaultBaseURL) {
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

  return {
    baseURL,
    scope,
    protocol,
    providerRouting,
    includeSearchModels: pluginOpts.includeSearchModels !== false,
    includeTokV2: pluginOpts.includeTokV2 !== false,
    includeFree: pluginOpts.includeFree !== false,
    includeUnavailable: Boolean(pluginOpts.includeUnavailable),
  };
}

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

  const rememberModels = (cacheKey, models) => {
    accountCaches.delete(cacheKey);
    accountCaches.set(cacheKey, models);
    if (accountCaches.size > 32) {
      accountCaches.delete(accountCaches.keys().next().value);
    }
  };

  return {
    async config(cfg) {
      cfg.provider ??= {};
      cfg.provider[PROVIDER_ID] ??= {
        name: PROVIDER_NAME,
        npm: SDK.chat,
        api: defaultBaseURL,
        models: buildConfigModels(defaultBaseURL, mergedOpts),
      };
    },

    auth: {
      provider: PROVIDER_ID,
      icon: BLAZE_ICON_DATA_URI,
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
        const acc = effectiveOptions(auth, provider, mergedOpts, defaultBaseURL);
        return {
          baseURL: acc.baseURL,
          apiKey,
          fetch: createBlazeFetch({
            apiKey,
            providerRouting: acc.providerRouting,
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
        const acc = effectiveOptions(auth, provider, mergedOpts, defaultBaseURL);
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

        const acc = effectiveOptions(auth, provider, mergedOpts, defaultBaseURL);
        const cacheKey = `${acc.baseURL}\0${acc.scope}\0${acc.protocol}\0${acc.providerRouting}\0${acc.includeSearchModels}\0${acc.includeTokV2}\0${acc.includeFree}\0${acc.includeUnavailable}\0${fingerprint(apiKey)}`;

        try {
          const { models } = await fetchBlazeModels({
            baseURL: acc.baseURL,
            apiKey,
            fetchImpl,
            opts: acc,
          });
          if (Object.keys(models).length > 0) {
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
