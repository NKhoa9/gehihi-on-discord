import fs from "fs";
import path from "path";
import { logger } from "./logger.js";

export const CONFIG_FILE = path.resolve("settings/config.json");
export const USER_CONFIG_FILE = path.resolve("settings/user_config.json");

export const USER_CONFIG_KEYS = new Set([
  "voice_name",
  "thinking_window",
  "show_thinking",
  "thinking_effort",
  "models",
  "model_compare",
  "greet_new_members",
  "greet_channel_id",
  "feedback_system",
  "disabled_channels",
  "scheduled_tasks",
  "channel_settings",
  "routing_groups",
  "global_routing",
  "classifier_prompt",
]);

function readJsonFile(filePath, label) {
  try {
    if (!fs.existsSync(filePath)) return {};
    return JSON.parse(fs.readFileSync(filePath, "utf-8"));
  } catch (err) {
    logger.warn(`Failed to load ${label}, using defaults:`, err.message);
    return {};
  }
}

function writeJsonFile(filePath, data, label) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
  } catch (err) {
    logger.error(`Failed to save ${label}:`, err.message);
    throw err;
  }
}

export function loadTechnicalConfig() {
  return readJsonFile(CONFIG_FILE, "settings/config.json");
}

export function loadUserConfig() {
  return readJsonFile(USER_CONFIG_FILE, "settings/user_config.json");
}

export function loadConfig() {
  const techCfg = loadTechnicalConfig();
  const userCfg = loadUserConfig();
  return { ...techCfg, ...userCfg };
}

export function saveConfig(config) {
  const techCfg = {};
  const userCfg = {};

  for (const [key, value] of Object.entries(config || {})) {
    if (USER_CONFIG_KEYS.has(key)) {
      userCfg[key] = value;
    } else {
      techCfg[key] = value;
    }
  }

  writeJsonFile(CONFIG_FILE, techCfg, "settings/config.json");
  writeJsonFile(USER_CONFIG_FILE, userCfg, "settings/user_config.json");
  return true;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
