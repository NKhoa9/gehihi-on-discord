import fs from "fs";
import path from "path";
import crypto from "crypto";
import { logger } from "../utils/logger.js";

const KEYS_FILE = path.resolve("artifacts/donated_keys.json");
const HARDCODED_KEYS_FILE = path.resolve("artifacts/hardcoded_keys.json");
const ENV_FILE = path.resolve(".env");

function readJsonArray(filePath, label) {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf-8"));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch (err) {
    logger.warn(`Failed to load ${label}:`, err.message);
  }
  return [];
}

function writeJsonArray(filePath, items) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(items, null, 2), "utf-8");
}

function updateEnvGeminiKey(nextKey) {
  const value = String(nextKey || "").trim();
  process.env.GEMINI_API_KEY = value;

  try {
    let content = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, "utf-8") : "";
    const lineEnding = content.includes("\r\n") ? "\r\n" : "\n";
    const keyRegex = /^(\s*GEMINI_API_KEY\s*=).*$/m;

    if (keyRegex.test(content)) {
      content = content.replace(keyRegex, `$1${value}`);
    } else {
      const prefix = content.length > 0 && !content.endsWith("\n") ? lineEnding : "";
      content = `${content}${prefix}GEMINI_API_KEY=${value}${lineEnding}`;
    }

    fs.writeFileSync(ENV_FILE, content, "utf-8");
  } catch (err) {
    logger.warn("Failed to persist GEMINI_API_KEY to .env:", err.message);
  }
}

export function maskApiKey(key) {
  const s = String(key || "").trim();
  if (!s) return "";
  if (s.length <= 10) return `••••${s.slice(-2)}`;
  return `${s.slice(0, 6)}••••${s.slice(-4)}`;
}

// ── Hardcoded / Primary Keys (.env + artifacts/hardcoded_keys.json) ───────

export function getHardcodedKeys() {
  const entries = [];
  const envKey = (process.env.GEMINI_API_KEY || "").trim();
  if (envKey) {
    entries.push({
      id: "env",
      label: ".env GEMINI_API_KEY",
      key: envKey,
      isEnv: true,
      addedAt: null,
    });
  }

  const extra = readJsonArray(HARDCODED_KEYS_FILE, "hardcoded keys");
  for (const item of extra) {
    if (!item?.key) continue;
    if (envKey && item.key === envKey) continue;
    entries.push({
      id: item.id || crypto.randomBytes(4).toString("hex"),
      label: item.label || "Hardcoded Key",
      key: item.key,
      isEnv: false,
      addedAt: item.addedAt || null,
    });
  }

  return entries;
}

export function getHardcodedApiKeys() {
  return getHardcodedKeys().map(k => k.key);
}

export function addHardcodedKey(key, label = "") {
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return { success: false, error: "API key cannot be empty." };

  const existing = getHardcodedKeys();
  if (existing.some(k => k.key === cleanKey)) {
    return { success: false, error: "This API key is already in hardcoded keys." };
  }

  const envKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!envKey) {
    updateEnvGeminiKey(cleanKey);
    logger.log("[Keys] Set primary GEMINI_API_KEY in .env");
    return { success: true, storedIn: "env" };
  }

  const extra = readJsonArray(HARDCODED_KEYS_FILE, "hardcoded keys");
  const entry = {
    id: crypto.randomBytes(4).toString("hex"),
    label: String(label || "").trim() || `Hardcoded Key #${extra.length + 2}`,
    key: cleanKey,
    addedAt: new Date().toISOString(),
  };
  extra.push(entry);
  writeJsonArray(HARDCODED_KEYS_FILE, extra);
  logger.log(`[Keys] Added hardcoded key "${entry.label}" (${entry.id})`);
  return { success: true, storedIn: "file", entry: { id: entry.id, label: entry.label, maskedKey: maskApiKey(cleanKey) } };
}

export function removeHardcodedKey(id) {
  const targetId = String(id || "").trim();
  if (!targetId) return { success: false, error: "Key ID is required." };

  const extra = readJsonArray(HARDCODED_KEYS_FILE, "hardcoded keys");

  if (targetId === "env") {
    const hadEnv = Boolean((process.env.GEMINI_API_KEY || "").trim());
    if (!hadEnv) return { success: false, error: "No .env GEMINI_API_KEY is currently set." };

    if (extra.length > 0) {
      const nextPrimary = extra.shift();
      writeJsonArray(HARDCODED_KEYS_FILE, extra);
      updateEnvGeminiKey(nextPrimary.key);
      logger.log(`[Keys] Removed .env GEMINI_API_KEY and promoted "${nextPrimary.label}"`);
    } else {
      updateEnvGeminiKey("");
      logger.log("[Keys] Removed .env GEMINI_API_KEY");
    }
    return { success: true };
  }

  const idx = extra.findIndex(k => k.id === targetId);
  if (idx === -1) return { success: false, error: "Hardcoded key not found." };
  const [removed] = extra.splice(idx, 1);
  writeJsonArray(HARDCODED_KEYS_FILE, extra);
  logger.log(`[Keys] Removed hardcoded key "${removed.label || targetId}"`);
  return { success: true };
}

// ── Donated Keys (artifacts/donated_keys.json) ────────────────────────────

function loadKeys() {
  return readJsonArray(KEYS_FILE, "donated keys");
}

function saveKeys(keys) {
  writeJsonArray(KEYS_FILE, keys);
}

/**
 * Add or update a donated API key for a user.
 * Returns { updated: true } if the key was updated, { updated: false } if new.
 */
export function addKey(userId, username, key) {
  const keys = loadKeys();
  const cleanId = String(userId || "").trim() || `web_${crypto.randomBytes(4).toString("hex")}`;
  const cleanUsername = String(username || "").trim() || cleanId;
  const cleanKey = String(key || "").trim();

  const existing = keys.find(k => k.userId === cleanId);
  if (existing) {
    existing.key = cleanKey;
    existing.username = cleanUsername;
    existing.updatedAt = new Date().toISOString();
    saveKeys(keys);
    return { updated: true, userId: cleanId };
  }
  keys.push({
    userId: cleanId,
    username: cleanUsername,
    key: cleanKey,
    addedAt: new Date().toISOString(),
  });
  saveKeys(keys);
  return { updated: false, userId: cleanId };
}

/**
 * Remove a user's donated API key.
 * Returns true if removed, false if not found.
 */
export function removeKey(userId) {
  const keys = loadKeys();
  const idx = keys.findIndex(k => k.userId === userId);
  if (idx === -1) return false;
  keys.splice(idx, 1);
  saveKeys(keys);
  return true;
}

/**
 * Get a specific user's donated key entry, or null.
 */
export function getUserKey(userId) {
  return loadKeys().find(k => k.userId === userId) || null;
}

/**
 * Get all donated key entries (with userId, username, addedAt — for admin display).
 */
export function getAllKeys() {
  return loadKeys();
}

/**
 * Get just the raw API key strings for fallback usage.
 */
export function getDonatedApiKeys() {
  return loadKeys().map(k => k.key);
}

/**
 * Returns masked key metadata safe for Web UI / API responses.
 */
export function getMaskedKeysSummary() {
  return {
    hardcoded: getHardcodedKeys().map(k => ({
      id: k.id,
      label: k.label,
      maskedKey: maskApiKey(k.key),
      isEnv: Boolean(k.isEnv),
      addedAt: k.addedAt || null,
    })),
    donated: getAllKeys().map(k => ({
      userId: k.userId,
      username: k.username || k.userId,
      maskedKey: maskApiKey(k.key),
      addedAt: k.addedAt || null,
      updatedAt: k.updatedAt || null,
    })),
  };
}
