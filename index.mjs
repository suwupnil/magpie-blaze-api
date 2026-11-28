import {
  BLAZE_ICON_DATA_URI,
  BLAZE_ICON_SVG,
  DEFAULT_ANTHROPIC_THINKING_BUDGETS,
  DEFAULT_BASE_URL,
  DEFAULT_DIAGNOSTICS_PORT,
  DEFAULT_NON_TOOL_PATTERNS,
  PROVIDER_ID,
  PROVIDER_NAME,
  SDK,
  SEED_MODELS,
} from "./src/constants.mjs";
import {
  collectDiagnostics,
  readMagpieStoredAccount,
  startDiagnosticsServer,
} from "./src/diagnostics.mjs";
import {
  createBlazeFetch,
  normalizeAnthropicCacheMode,
  tuneAnthropicMessagesBody,
} from "./src/fetch.mjs";
import {
  buildConfigModels,
  fetchBlazeModels,
  formatModelName,
  isEligibleModel,
  isFavoriteModel,
  isReasoningModel,
  matchesModelPattern,
  modelPrefix,
  normalizeBaseURL,
  normalizePatternList,
  normalizePrefixList,
  orderModels,
  parseThinkingBudgets,
  protocolForModel,
  qualifyModelId,
  supportsToolCall,
  transformCatalogModels,
  variantsFor,
} from "./src/models.mjs";
import { BlazeApiPlugin } from "./src/plugin.mjs";
import { fetchBlazeProviders, parseProvidersPayload } from "./src/providers.mjs";
import {
  fetchBlazeUsage,
  nextUtcMidnight,
  parseUsagePayload,
} from "./src/usage.mjs";

export { BlazeApiPlugin };
export default BlazeApiPlugin;

export const _internal = {
  PROVIDER_ID,
  PROVIDER_NAME,
  DEFAULT_BASE_URL,
  DEFAULT_DIAGNOSTICS_PORT,
  DEFAULT_ANTHROPIC_THINKING_BUDGETS,
  DEFAULT_NON_TOOL_PATTERNS,
  SDK,
  SEED_MODELS,
  BLAZE_ICON_SVG,
  BLAZE_ICON_DATA_URI,
  normalizeBaseURL,
  protocolForModel,
  isReasoningModel,
  variantsFor,
  parseThinkingBudgets,
  formatModelName,
  modelPrefix,
  normalizePatternList,
  normalizePrefixList,
  matchesModelPattern,
  supportsToolCall,
  isFavoriteModel,
  orderModels,
  qualifyModelId,
  isEligibleModel,
  buildConfigModels,
  transformCatalogModels,
  fetchBlazeModels,
  parseUsagePayload,
  fetchBlazeUsage,
  nextUtcMidnight,
  createBlazeFetch,
  normalizeAnthropicCacheMode,
  tuneAnthropicMessagesBody,
  parseProvidersPayload,
  fetchBlazeProviders,
  collectDiagnostics,
  readMagpieStoredAccount,
  startDiagnosticsServer,
};
