import {
  BLAZE_ICON_DATA_URI,
  BLAZE_ICON_SVG,
  DEFAULT_BASE_URL,
  PROVIDER_ID,
  PROVIDER_NAME,
  SDK,
  SEED_MODELS,
} from "./src/constants.mjs";
import { createBlazeFetch } from "./src/fetch.mjs";
import {
  buildConfigModels,
  fetchBlazeModels,
  formatModelName,
  isEligibleModel,
  isReasoningModel,
  normalizeBaseURL,
  protocolForModel,
  transformCatalogModels,
  variantsFor,
} from "./src/models.mjs";
import { BlazeApiPlugin } from "./src/plugin.mjs";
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
  SDK,
  SEED_MODELS,
  BLAZE_ICON_SVG,
  BLAZE_ICON_DATA_URI,
  normalizeBaseURL,
  protocolForModel,
  isReasoningModel,
  variantsFor,
  formatModelName,
  isEligibleModel,
  buildConfigModels,
  transformCatalogModels,
  fetchBlazeModels,
  parseUsagePayload,
  fetchBlazeUsage,
  nextUtcMidnight,
  createBlazeFetch,
};
