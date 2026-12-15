import fs from "fs";
import path from "path";
import { loadConfig, saveConfig, CONFIG_FILE, USER_CONFIG_FILE } from "../utils/config.js";
import { saveLoggingConfig, DEFAULT_LOGGING_CONFIG } from "../utils/logger.js";
import {
  saveCustomRoutingGroups,
  saveAutoRoutingGroup,
  DEFAULT_AUTO_ROUTING,
} from "./routing.js";

const MODELS_FILE = path.resolve("settings/models.json");

export const DEFAULT_AVAILABLE_MODELS = [
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-3-flash-preview",
  "gemini-4-hydrogen",
  "gemma-4-31b-it",
  "gemma-4-24b-a4b-it",
  "gemini-4-live",
  "gemini-3.8-live",
  "gemini-3.8-live-extended-thinking",
  "gemini-3.1-flash-live-preview",
];

export const DEFAULT_TECH_CONFIG = {
  logging: true,
  show_errors_in_chat: false,
  max_history: 30,
  history_fetch_limit: 20,
  temp_memory_enabled: true,
  temp_memory_ttl_minutes: 240,
  response_mode: "smart",
  random_appear_rate: 0.2,
  silence_duration_ms: 200,
  max_continuation: 3,
};

export const DEFAULT_USER_CONFIG = {
  voice_name: "Aoede",
  thinking_window: true,
  show_thinking: "off",
  thinking_effort: {
    mode: "global",
    global: "high",
    local: {},
  },
  models: {
    classifier: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite"],
    default: ["gemini-3.5-flash-lite", "gemini-2.5-flash-lite", "gemini-3.5-flash", "gemma-4-31b-it"],
    thinking: ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash"],
    search: ["gemini-2.5-flash", "gemini-3.5-flash", "gemma-4-31b-it"],
    live: ["gemini-3.8-live", "gemini-3.1-flash-live-preview"],
    image_gen: [],
    video_gen: [],
  },
  model_compare: { enabled: false, models: [] },
  greet_new_members: true,
  feedback_system: true,
  disabled_channels: [],
  scheduled_tasks: [],
  channel_settings: {},
};

export const RESET_SCOPE_KEYS = [
  "channels",
  "global_routing",
  "routing_groups",
  "models",
  "logging",
  "config",
];

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf-8");
}

function resetChannels() {
  const cfg = loadConfig();
  cfg.channel_settings = {};
  saveConfig(cfg);
}

function resetGlobalRouting() {
  const cfg = loadConfig();
  delete cfg.global_routing;
  delete cfg.classifier_prompt;
  saveConfig(cfg);
}

function resetRoutingGroups() {
  saveCustomRoutingGroups({});
  saveAutoRoutingGroup(DEFAULT_AUTO_ROUTING);
  const cfg = loadConfig();
  delete cfg.classifier_prompt;
  delete cfg.routing_groups;
  saveConfig(cfg);
}

function resetModels() {
  writeJson(MODELS_FILE, { models: [...DEFAULT_AVAILABLE_MODELS], routing_groups: ["auto"] });
  const cfg = loadConfig();
  cfg.models = structuredClone(DEFAULT_USER_CONFIG.models);
  saveConfig(cfg);
}

function resetLogging() {
  saveLoggingConfig(structuredClone(DEFAULT_LOGGING_CONFIG));
  const cfg = loadConfig();
  cfg.logging = true;
  saveConfig(cfg);
}

function resetConfig() {
  writeJson(CONFIG_FILE, structuredClone(DEFAULT_TECH_CONFIG));
  writeJson(USER_CONFIG_FILE, structuredClone(DEFAULT_USER_CONFIG));
}

/**
 * Globally resets selected setting groups to defaults.
 * @param {string[]} scopes subset of RESET_SCOPE_KEYS
 */
export function resetSettings(scopes = []) {
  const selected = new Set(Array.isArray(scopes) ? scopes : []);
  const applied = [];
  for (const scope of RESET_SCOPE_KEYS) {
    if (!selected.has(scope)) continue;
    if (scope === "channels") resetChannels();
    else if (scope === "global_routing") resetGlobalRouting();
    else if (scope === "routing_groups") resetRoutingGroups();
    else if (scope === "models") resetModels();
    else if (scope === "logging") resetLogging();
    else if (scope === "config") resetConfig();
    applied.push(scope);
  }
  if (applied.length === 0) {
    return { success: false, error: "No valid reset scopes selected." };
  }
  return { success: true, applied };
}
