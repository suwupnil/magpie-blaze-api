export const PROVIDER_ID = "blazeapi";
export const PROVIDER_NAME = "BlazeAPI";
export const DEFAULT_BASE_URL = "https://api.blazeapi.org/paid/v1";
export const DEFAULT_DISCOVERY_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_ANTHROPIC_VERSION = "2023-06-01";
export const DEFAULT_DIAGNOSTICS_PORT = 3489;

export const DEFAULT_ANTHROPIC_THINKING_BUDGETS = {
  low: 4096,
  medium: 16384,
  high: 32768,
};

// Models known to reject external `tools` definitions (e.g. HTTP 400 upstream_error).
export const DEFAULT_NON_TOOL_PATTERNS = [
  "allam-*",
  "tavily-*",
  "llama-guard-*",
  "*-guard-*",
  "*-guard",
  "compound-beta*",
  "groq/compound*",
];

export const SDK = {
  chat: "@ai-sdk/openai-compatible",
  responses: "@ai-sdk/openai",
  anthropic: "@ai-sdk/anthropic",
};

// Compact inline SVG icon (< 1 KB, well within Magpie's 1 MB limit).
export const BLAZE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><rect width="64" height="64" rx="14" fill="#111113"/><path d="M35.5 11C36.6 19.2 44 23.6 44 33.4C44 42.3 37.6 49 29.8 49C22.4 49 17 43.3 17 35.8C17 29.5 21.1 24.8 24.8 21.2C24.5 25.1 26.2 27.6 28.4 28.4C26.9 22.7 29.7 15.6 35.5 11Z" fill="url(#g)"/><path d="M31.6 28.2C34.2 31.8 36.2 34.4 36.2 38.2C36.2 41.9 33.4 44.8 29.9 44.8C26.7 44.8 24.3 42.3 24.3 38.9C24.3 35.6 27.1 32.8 31.6 28.2Z" fill="#FFF7ED"/><defs><linearGradient id="g" x1="17" y1="11" x2="44" y2="49" gradientUnits="userSpaceOnUse"><stop stop-color="#FB923C"/><stop offset="1" stop-color="#EA580C"/></linearGradient></defs></svg>`;

export const BLAZE_ICON_DATA_URI = `data:image/svg+xml;utf8,${encodeURIComponent(BLAZE_ICON_SVG)}`;

// Curated seed catalog available before sign-in or when offline.
export const SEED_MODELS = [
  {
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    protocol: "anthropic",
    context: 1000000,
    output: 128000,
    vision: true,
    reasoning: true,
    cost: { input: 0.72, output: 3.6, cache_read: 0.612 },
  },
  {
    id: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    protocol: "anthropic",
    context: 1000000,
    output: 128000,
    vision: true,
    reasoning: true,
    cost: { input: 0.4056, output: 2.03, cache_read: 0.34476 },
  },
  {
    id: "claude-sonnet-5",
    name: "Claude Sonnet 5",
    protocol: "anthropic",
    context: 1000000,
    output: 128000,
    vision: true,
    reasoning: true,
    cost: { input: 0.1872, output: 0.936, cache_read: 0.15912 },
  },
  {
    id: "claude-opus-4-8",
    name: "Claude Opus 4.8",
    protocol: "anthropic",
    context: 200000,
    output: 8192,
    vision: true,
    reasoning: true,
    cost: { input: 0.43264, output: 2.08, cache_read: 0.367744 },
  },
  {
    id: "claude-haiku-4.5",
    name: "Claude Haiku 4.5",
    protocol: "anthropic",
    context: 200000,
    output: 64000,
    vision: true,
    reasoning: true,
    cost: { input: 0.0624, output: 0.313664, cache_read: 0.05304 },
  },
  {
    id: "gpt-5.5",
    name: "GPT-5.5",
    protocol: "responses",
    context: 1000000,
    output: 128000,
    vision: true,
    reasoning: true,
  },
  {
    id: "gpt-5.4",
    name: "GPT-5.4",
    protocol: "responses",
    context: 1000000,
    output: 128000,
    vision: true,
    reasoning: true,
  },
  {
    id: "gpt-5.3-codex",
    name: "GPT-5.3 Codex",
    protocol: "responses",
    context: 400000,
    output: 128000,
    vision: true,
    reasoning: true,
  },
  {
    id: "gpt-4o",
    name: "GPT-4o",
    protocol: "chat",
    context: 128000,
    output: 16384,
    vision: false,
    reasoning: false,
    cost: { input: 0.6, output: 2.4, cache_read: 0.51 },
  },
  {
    id: "gemini-2.5-pro",
    name: "Gemini 2.5 Pro",
    protocol: "chat",
    context: 1048576,
    output: 65536,
    vision: true,
    reasoning: true,
  },
  {
    id: "gemini-2.5-flash",
    name: "Gemini 2.5 Flash",
    protocol: "chat",
    context: 1048576,
    output: 65535,
    vision: true,
    reasoning: true,
    cost: { input: 0.072, output: 0.6, cache_read: 0.0612 },
  },
  {
    id: "deepseek-v3.2",
    name: "DeepSeek V3.2",
    protocol: "chat",
    context: 160000,
    output: 32768,
    vision: false,
    reasoning: true,
  },
  {
    id: "free/deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash (Free)",
    protocol: "chat",
    context: 128000,
    output: 16000,
    vision: false,
    reasoning: true,
    free: true,
    cost: { input: 0, output: 0, cache_read: 0 },
  },
  {
    id: "free/gemini-2.5-flash",
    name: "Gemini 2.5 Flash (Free)",
    protocol: "chat",
    context: 131072,
    output: 16000,
    vision: true,
    reasoning: true,
    free: true,
    cost: { input: 0, output: 0, cache_read: 0 },
  },
];
