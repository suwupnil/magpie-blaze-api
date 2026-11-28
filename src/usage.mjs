import { DEFAULT_BASE_URL } from "./constants.mjs";
import { classifyAuthError } from "./fetch.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_S = 86_400;

export function nextUtcMidnight(now = Date.now()) {
  return new Date((Math.floor(now / DAY_MS) + 1) * DAY_MS).toISOString();
}

function num(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) {
    return Number(v);
  }
  return undefined;
}

function str(v) {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function formatUsd(amount) {
  if (amount > 0 && amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

function formatCompact(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}

function formatPlan(rawPlan, balanceUsd) {
  const s = str(rawPlan);
  if (!s) {
    return balanceUsd !== undefined && balanceUsd > 0 ? "PAYG" : undefined;
  }
  const lower = s.toLowerCase();
  if (lower === "free" && balanceUsd !== undefined && balanceUsd > 0) {
    return "PAYG";
  }
  return s.charAt(0).toUpperCase() + s.slice(1);
}

async function readErrorMessage(res) {
  const text = await res.text().catch(() => "");
  if (!text) return "";
  try {
    const parsed = JSON.parse(text);
    const msg = parsed?.error?.message ?? parsed?.message ?? parsed?.error;
    if (typeof msg === "string" && msg.trim()) return msg.trim().slice(0, 300);
  } catch {
    // Plain-text error
  }
  return text.trim().slice(0, 300);
}

export function parseUsagePayload(raw, now = Date.now()) {
  const root = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const u = root.data && typeof root.data === "object" && !Array.isArray(root.data) ? root.data : root;

  const quotas = u.quotas && typeof u.quotas === "object" && !Array.isArray(u.quotas) ? u.quotas : {};

  const balanceUsd = num(
    u.balance_usd ??
      u.balanceUsd ??
      u.payg_balance_usd ??
      u.paygBalanceUsd ??
      u.balance ??
      quotas.payg?.remaining_usd,
  );
  const rawPlan =
    typeof u.plan === "object" && u.plan !== null
      ? (u.plan.name ?? u.plan.id ?? u.plan.tier)
      : (u.plan ?? u.plan_name ?? u.planName ?? u.tier);
  const plan = formatPlan(rawPlan, balanceUsd);
  const user = str(u.email ?? u.user ?? u.username ?? u.account_id ?? u.accountId ?? u.key_name ?? u.keyName);
  const until = str(u.plan_expires_at ?? u.planExpiresAt ?? u.until ?? u.expires_at ?? u.expiresAt);

  const windows = [];

  const tokensUsed = num(
    u.tokens_used_today ??
      u.tokensUsedToday ??
      u.daily_tokens_used ??
      u.dailyTokensUsed ??
      u.tokens_used ??
      u.tokensUsed ??
      u.used_tokens ??
      u.used ??
      quotas.token_plan?.used,
  );
  const tokenLimit = num(
    u.effective_token_limit ??
      u.effectiveTokenLimit ??
      u.token_limit ??
      u.tokenLimit ??
      u.daily_limit ??
      u.dailyLimit ??
      u.daily_token_limit ??
      u.dailyTokenLimit ??
      u.limit ??
      quotas.token_plan?.limit,
  );
  const unlimited = Boolean(u.unlimited);
  const resetsAt = str(u.resets_at ?? u.resetsAt) ?? nextUtcMidnight(now);
  const hasPaygBalance = balanceUsd !== undefined && balanceUsd > 0;

  if (!unlimited && tokenLimit !== undefined && tokenLimit > 0) {
    const win = {
      name: "Daily tokens",
      limit: tokenLimit,
      unit: "tokens",
      span: DAY_S,
      resetsAt,
    };
    if (tokensUsed !== undefined && tokensUsed >= 0) {
      win.amount = tokensUsed;
    } else {
      win.display = `${formatCompact(tokenLimit)} tokens / day`;
    }
    if (hasPaygBalance) win.aside = true;
    windows.push(win);
  } else if (unlimited && tokensUsed !== undefined && tokensUsed >= 0) {
    windows.push({
      name: "Daily tokens",
      display: `${formatCompact(tokensUsed)} used today · unlimited`,
      span: DAY_S,
      resetsAt,
      aside: true,
    });
  } else if (tokensUsed !== undefined && tokensUsed > 0) {
    windows.push({
      name: "Daily tokens",
      display: `${formatCompact(tokensUsed)} used today`,
      span: DAY_S,
      resetsAt,
      aside: true,
    });
  }

  const rpmLimit = num(u.rpm ?? u.rpm_limit ?? u.rpmLimit);
  const rpmUsed = num(u.rpm_used ?? u.rpmUsed);
  if (rpmLimit !== undefined && rpmLimit > 0 && rpmUsed !== undefined && rpmUsed >= 0) {
    windows.push({
      name: "Rate limit",
      amount: rpmUsed,
      limit: rpmLimit,
      unit: "req/min",
      span: 60,
      aside: true,
    });
  }

  const vaultTokens = num(
    u.vault_tokens ??
      u.vaultTokens ??
      u.vault_balance ??
      u.vaultBalance ??
      u.bank_tokens ??
      u.bankTokens ??
      u.token_vault?.balance ??
      quotas.vault?.balance,
  );
  if (vaultTokens !== undefined && vaultTokens > 0) {
    windows.push({
      name: "Token vault",
      balance: vaultTokens,
      unit: "tokens",
      aside: true,
    });
  }

  const bonusTokens = num(
    u.tok_bonus_tokens ??
      u.tokBonusTokens ??
      u.bonus_tokens ??
      u.bonusTokens ??
      quotas.bonus?.balance,
  );
  if (bonusTokens !== undefined && bonusTokens > 0) {
    windows.push({
      name: "Bonus tokens",
      balance: bonusTokens,
      unit: "tokens",
      aside: true,
    });
  }

  const tokensV2 = num(
    u.tok_v2_tokens ??
      u.tokV2Tokens ??
      u.tokens_v2_balance ??
      u.tokensV2Balance ??
      u.tokv2_balance ??
      u.tokv2Balance ??
      u.tokens_v2?.balance ??
      u.tokv2?.balance ??
      quotas.tokv2?.remaining,
  );
  const tokv2Used = num(quotas.tokv2?.used);
  const tokv2Limit = num(quotas.tokv2?.limit);
  if (tokv2Limit !== undefined && tokv2Limit > 0 && tokv2Used !== undefined && tokv2Used >= 0) {
    windows.push({
      name: "Tokens V2",
      amount: tokv2Used,
      limit: tokv2Limit,
      unit: "tokens",
      aside: true,
    });
  } else if (tokensV2 !== undefined && tokensV2 > 0) {
    windows.push({
      name: "Tokens V2",
      balance: tokensV2,
      unit: "tokens",
      aside: true,
    });
  }

  const directCredits = num(u.credits_balance ?? u.creditsBalance ?? quotas.credits?.remaining);
  const requestCredits = num(u.request_credits ?? u.requestCredits);
  const planCredits = num(u.plan_credits ?? u.planCredits);
  const credits =
    directCredits !== undefined && directCredits > 0
      ? directCredits
      : (requestCredits !== undefined && requestCredits > 0 ? requestCredits : 0) +
        (planCredits !== undefined && planCredits > 0 ? planCredits : 0);
  const creditsUsed = num(quotas.credits?.used);
  const creditsLimit = num(quotas.credits?.limit);
  if (creditsLimit !== undefined && creditsLimit > 0 && creditsUsed !== undefined && creditsUsed >= 0) {
    windows.push({
      name: "Credits",
      amount: creditsUsed,
      limit: creditsLimit,
      unit: "credits",
      aside: true,
    });
  } else if (credits > 0) {
    windows.push({
      name: "Credits",
      balance: credits,
      unit: "credits",
      aside: true,
    });
  }

  const result = {
    windows,
    signIn: "kept",
  };
  if (plan) result.plan = plan;
  if (user) result.user = user;
  if (until) result.until = until;
  if (balanceUsd !== undefined && balanceUsd >= 0) {
    result.balance = formatUsd(balanceUsd);
  }
  return result;
}

export async function fetchBlazeUsage({
  baseURL = DEFAULT_BASE_URL,
  apiKey,
  fetchImpl = fetch,
  signal,
  now = Date.now,
} = {}) {
  if (!apiKey) {
    return {
      error: "Missing BlazeAPI key",
      signIn: "expired",
      windows: [],
    };
  }

  const timeout = AbortSignal.timeout(15_000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res;
  try {
    res = await fetchImpl(`${baseURL}/usage`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      signal: combinedSignal,
      redirect: "error",
    });
  } catch (err) {
    return {
      error: `Could not reach BlazeAPI: ${err?.message || String(err)}`,
      windows: [],
    };
  }

  if (res.status === 401 || res.status === 403) {
    const rawText = await res.text().catch(() => "");
    const signIn = classifyAuthError(res.status, rawText);
    let msg = rawText.trim().slice(0, 300);
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText);
        const extracted = parsed?.error?.message ?? parsed?.message ?? parsed?.error;
        if (typeof extracted === "string" && extracted.trim()) msg = extracted.trim().slice(0, 300);
      } catch {}
    }
    return {
      error:
        msg ||
        (signIn === "expired"
          ? "Invalid or expired BlazeAPI key"
          : `BlazeAPI answered HTTP ${res.status}`),
      signIn,
      windows: [],
    };
  }

  if (!res.ok) {
    const msg = await readErrorMessage(res);
    return {
      error: `BlazeAPI answered HTTP ${res.status}${msg ? `: ${msg}` : ""}`,
      signIn: "kept",
      windows: [],
    };
  }

  try {
    const payload = await res.json();
    return parseUsagePayload(payload, typeof now === "function" ? now() : now);
  } catch (err) {
    return {
      error: `Invalid BlazeAPI usage response: ${err?.message || String(err)}`,
      windows: [],
    };
  }
}
