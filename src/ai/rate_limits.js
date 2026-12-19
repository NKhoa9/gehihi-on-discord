import { GoogleGenAI } from "@google/genai";
import { getHardcodedApiKeys, getDonatedApiKeys } from "../core/keys.js";
import { logger } from "../utils/logger.js";

const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60 * 1000;
const RPM_WINDOW_MS = 60 * 1000;
const HIGH_DEMAND_MIN_MS = 1 * 60 * 1000;       // 1 minute
const HIGH_DEMAND_MAX_MS = 10 * 60 * 1000;      // 10 minutes
const QUOTA_EXHAUSTED_COOLDOWN_MS = 20 * 60 * 60 * 1000; // 20 hours

/**
 * Distinguishes a full quota exhaustion (per day) from transient high demand.
 * Quota messages typically mention per-day limits, "quota exceeded", or billing.
 */
export function isQuotaExhaustedError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  return (
    msg.includes("per day") ||
    msg.includes("perday") ||
    msg.includes("daily limit") ||
    msg.includes("quota exceeded") ||
    msg.includes("quota_exceeded") ||
    msg.includes("billing") ||
    msg.includes("free tier")
  );
}

/**
 * Map<modelName, {
 *   requests: number[],
 *   lastSuccessAt: number|null,
 *   lastErrorAt: number|null,
 *   lastError: string|null,
 *   rateLimitedUntil: number|null,
 *   consecutiveRateLimits: number
 * }>
 */
const modelStats = new Map();

function getEntry(model) {
  if (!modelStats.has(model)) {
    modelStats.set(model, {
      requests: [],
      lastSuccessAt: null,
      lastErrorAt: null,
      lastError: null,
      rateLimitedUntil: null,
      consecutiveRateLimits: 0,
    });
  }
  const entry = modelStats.get(model);
  const cutoff = Date.now() - RPM_WINDOW_MS;
  entry.requests = entry.requests.filter(ts => ts > cutoff);
  return entry;
}

export function isRateLimitError(err) {
  if (!err) return false;
  if (err.status === 429) return true;
  const msg = String(err.message || err).toLowerCase();
  return (
    msg.includes('"code":429') ||
    msg.includes("429") && msg.includes("quota") ||
    msg.includes("resource_exhausted") ||
    msg.includes("quota_exceeded") ||
    msg.includes("rate limit") ||
    msg.includes("too many requests")
  );
}

function parseRetryDelayMs(err) {
  const msg = String(err?.message || err || "");
  const jsonMatch = msg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (jsonMatch) {
    return Math.max(5000, Math.ceil(parseFloat(jsonMatch[1]) * 1000));
  }
  const textMatch = msg.match(/retry\s+in\s+(\d+(?:\.\d+)?)\s*s/i);
  if (textMatch) {
    return Math.max(5000, Math.ceil(parseFloat(textMatch[1]) * 1000));
  }
  return DEFAULT_RATE_LIMIT_COOLDOWN_MS;
}

export function recordModelRequest(model) {
  if (!model) return;
  const entry = getEntry(model);
  entry.requests.push(Date.now());
}

export function recordModelSuccess(model) {
  if (!model) return;
  const entry = getEntry(model);
  entry.lastSuccessAt = Date.now();
  entry.lastError = null;
  entry.rateLimitedUntil = null;
  entry.consecutiveRateLimits = 0;
}

export function recordModelError(model, err) {
  if (!model) return { isRateLimit: false, cooldownMs: 0, retryAt: null };
  const entry = getEntry(model);
  const now = Date.now();
  entry.lastErrorAt = now;
  entry.lastError = String(err?.message || err || "Unknown error").substring(0, 240);

  if (isRateLimitError(err)) {
    entry.consecutiveRateLimits += 1;
    const isQuotaOut = isQuotaExhaustedError(err);
    let backoffMs;
    let reason;
    if (isQuotaOut) {
      // Daily quota exhausted: rest for 20 hours
      backoffMs = QUOTA_EXHAUSTED_COOLDOWN_MS;
      reason = "quota exhausted";
    } else {
      // High demand / per-minute limit: rest 1-10 minutes
      const parsedMs = parseRetryDelayMs(err);
      const spread = Math.min(3, entry.consecutiveRateLimits);
      backoffMs = Math.max(HIGH_DEMAND_MIN_MS, Math.min(HIGH_DEMAND_MAX_MS, parsedMs * spread));
      reason = "high demand";
    }
    entry.rateLimitedUntil = now + backoffMs;
    entry.rateLimitReason = reason;
    logger.warn(`[RateLimit] ${model} rate-limited (${reason}); resting for ${Math.round(backoffMs / 60000)}min`);
    return { isRateLimit: true, reason, cooldownMs: backoffMs, retryAt: entry.rateLimitedUntil };
  }

  return { isRateLimit: false, cooldownMs: 0, retryAt: null };
}

export function isModelRateLimited(model) {
  const entry = getEntry(model);
  const now = Date.now();
  if (entry.rateLimitedUntil && entry.rateLimitedUntil > now) {
    return {
      limited: true,
      remainingMs: entry.rateLimitedUntil - now,
      retryAt: entry.rateLimitedUntil,
      lastError: entry.lastError,
    };
  }
  if (entry.rateLimitedUntil && entry.rateLimitedUntil <= now) {
    entry.rateLimitedUntil = null;
  }
  return {
    limited: false,
    remainingMs: 0,
    retryAt: null,
    lastError: entry.lastError,
  };
}

/**
 * Splits a candidate model list into healthy models first and currently rate-limited models second,
 * preserving configured priority order within each bucket.
 */
export function partitionModelsByRateLimit(models) {
  const healthy = [];
  const limited = [];
  for (const model of models || []) {
    const status = isModelRateLimited(model);
    if (status.limited) {
      limited.push({ model, ...status });
    } else {
      healthy.push(model);
    }
  }
  return { healthy, limited };
}

export function getRateLimitSnapshot(models) {
  const unique = [...new Set((models || []).filter(Boolean))];
  return unique.map((model) => {
    const entry = getEntry(model);
    const limit = isModelRateLimited(model);
    return {
      model,
      limited: limit.limited,
      remainingMs: limit.remainingMs,
      retryAt: limit.retryAt,
      rpm: entry.requests.length,
      lastSuccessAt: entry.lastSuccessAt,
      lastErrorAt: entry.lastErrorAt,
      lastError: entry.lastError,
    };
  });
}

/**
 * Optional lightweight availability probe using countTokens (minimal/zero output token cost).
 * Only called when explicitly requested by the user.
 */
export async function probeModelsAvailability(models, { maxModels = 8 } = {}) {
  const keys = [...new Set([...getHardcodedApiKeys(), ...getDonatedApiKeys()].filter(Boolean))];
  if (keys.length === 0) {
    return { probed: false, reason: "No Gemini API key configured.", results: [] };
  }

  const ai = new GoogleGenAI({ apiKey: keys[0] });
  const targets = [...new Set((models || []).filter(Boolean))].slice(0, maxModels);
  const results = [];

  for (const model of targets) {
    try {
      await ai.models.countTokens({
        model,
        contents: [{ role: "user", parts: [{ text: "ok" }] }],
      });
      recordModelSuccess(model);
      results.push({ model, ok: true, rateLimited: false, error: null });
    } catch (err) {
      const info = recordModelError(model, err);
      results.push({
        model,
        ok: false,
        rateLimited: info.isRateLimit,
        retryAt: info.retryAt,
        error: String(err?.message || err).substring(0, 140),
      });
    }
  }

  return { probed: true, results };
}

/**
 * Test a single model's availability.
 * Returns { model, ok, rateLimited, retryAt, error }
 */
export async function testModelAvailability(model) {
  const keys = [...new Set([...getHardcodedApiKeys(), ...getDonatedApiKeys()].filter(Boolean))];
  if (keys.length === 0) {
    return { model, ok: false, rateLimited: false, error: "No Gemini API key configured." };
  }

  const ai = new GoogleGenAI({ apiKey: keys[0] });
  try {
    await ai.models.countTokens({
      model,
      contents: [{ role: "user", parts: [{ text: "ok" }] }],
    });
    recordModelSuccess(model);
    return { model, ok: true, rateLimited: false, error: null };
  } catch (err) {
    const info = recordModelError(model, err);
    return {
      model,
      ok: false,
      rateLimited: info.isRateLimit,
      retryAt: info.retryAt,
      error: String(err?.message || err).substring(0, 140),
    };
  }
}

/**
 * Categorize rate limit errors by type.
 * Returns: "quota_exhausted" | "high_demand" | "unknown"
 */
export function categorizeRateLimit(err) {
  if (!isRateLimitError(err)) return "unknown";
  return isQuotaExhaustedError(err) ? "quota_exhausted" : "high_demand";
}
