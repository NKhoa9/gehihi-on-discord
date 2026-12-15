import { loadConfig, saveConfig } from "../utils/config.js";
import { loadModelRegistry, resolveModelList } from "../ai/models.js";

export const DEFAULT_ROUTING_GROUPS = {
  fast: {
    criteria: "Casual chat, greetings, short simple questions, lightweight replies",
    models: ["default"],
    default_effort: "low",
    task_types: ["NORMAL"],
  },
  reasoning: {
    criteria: "Complex coding, debugging, math, logic puzzles, architecture, deep analysis",
    models: ["thinking"],
    default_effort: "high",
    task_types: ["THINKING"],
  },
  research: {
    criteria: "Up-to-date news, weather, live facts, web search queries",
    models: ["search"],
    default_effort: "medium",
    task_types: ["SEARCH"],
  },
};

function normalizeGroupName(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "");
}

function normalizeEffort(effort) {
  if (!effort) return null;
  const lower = String(effort).trim().toLowerCase();
  return ["low", "medium", "high"].includes(lower) ? lower : null;
}

/**
 * Returns configured routing groups, seeded with defaults if none are configured yet.
 */
export function getRoutingGroups(cfg = loadConfig()) {
  const configured = cfg.routing_groups;
  if (configured && typeof configured === "object" && Object.keys(configured).length > 0) {
    return configured;
  }
  return structuredClone(DEFAULT_ROUTING_GROUPS);
}

/**
 * Ensures routing_groups exists in user_config.json when mutating groups.
 */
function ensureRoutingGroupsObj(cfg) {
  if (!cfg.routing_groups || typeof cfg.routing_groups !== "object" || Object.keys(cfg.routing_groups).length === 0) {
    cfg.routing_groups = structuredClone(DEFAULT_ROUTING_GROUPS);
  }
  return cfg.routing_groups;
}

export function createOrUpdateRoutingGroup(name, { criteria, models, default_effort, task_types } = {}) {
  const cleanName = normalizeGroupName(name);
  if (!cleanName) return { success: false, error: "Invalid group name." };

  const cfg = loadConfig();
  const groups = ensureRoutingGroupsObj(cfg);
  const existing = groups[cleanName] || {};

  const parsedModels = Array.isArray(models)
    ? models.map(m => String(m).trim()).filter(Boolean)
    : existing.models || ["default"];

  groups[cleanName] = {
    criteria: String(criteria ?? existing.criteria ?? "General tasks").trim(),
    models: [...new Set(parsedModels)],
    default_effort: default_effort !== undefined ? normalizeEffort(default_effort) : (existing.default_effort || null),
    task_types: Array.isArray(task_types) && task_types.length > 0
      ? task_types.map(t => String(t).trim().toUpperCase()).filter(Boolean)
      : (existing.task_types || []),
  };

  saveConfig(cfg);
  return { success: true, name: cleanName, group: groups[cleanName] };
}

export function deleteRoutingGroup(name) {
  const cleanName = normalizeGroupName(name);
  const cfg = loadConfig();
  const groups = ensureRoutingGroupsObj(cfg);
  if (!groups[cleanName]) {
    return { success: false, error: `Routing group "${cleanName}" not found.` };
  }
  delete groups[cleanName];
  saveConfig(cfg);
  return { success: true, name: cleanName };
}

export function addModelToRoutingGroup(groupName, item) {
  const cleanName = normalizeGroupName(groupName);
  const cleanItem = String(item || "").trim();
  if (!cleanName || !cleanItem) return { success: false, error: "Group name and model/series are required." };

  const cfg = loadConfig();
  const groups = ensureRoutingGroupsObj(cfg);
  if (!groups[cleanName]) {
    return { success: false, error: `Routing group "${cleanName}" not found.` };
  }
  if (!Array.isArray(groups[cleanName].models)) groups[cleanName].models = [];
  if (groups[cleanName].models.includes(cleanItem)) {
    return { success: false, error: `"${cleanItem}" is already in group "${cleanName}".`, list: groups[cleanName].models };
  }
  groups[cleanName].models.push(cleanItem);
  saveConfig(cfg);
  return { success: true, name: cleanName, list: groups[cleanName].models };
}

export function removeModelFromRoutingGroup(groupName, item) {
  const cleanName = normalizeGroupName(groupName);
  const cleanItem = String(item || "").trim();
  const cfg = loadConfig();
  const groups = ensureRoutingGroupsObj(cfg);
  if (!groups[cleanName]) {
    return { success: false, error: `Routing group "${cleanName}" not found.` };
  }
  const list = groups[cleanName].models || [];
  const idx = list.indexOf(cleanItem);
  if (idx === -1) {
    return { success: false, error: `"${cleanItem}" is not in group "${cleanName}".`, list };
  }
  list.splice(idx, 1);
  groups[cleanName].models = list;
  saveConfig(cfg);
  return { success: true, name: cleanName, list };
}

/**
 * Resolves a routing group's items (which may reference task categories like "default"/"thinking",
 * series names from models.json, or concrete model IDs) into deduplicated concrete model IDs.
 */
export function resolveRoutingGroupModels(groupName, cfg = loadConfig(), registry = loadModelRegistry()) {
  const groups = getRoutingGroups(cfg);
  const cleanName = normalizeGroupName(groupName);
  const group = groups[cleanName];
  if (!group || !Array.isArray(group.models)) return [];

  const expanded = [];
  for (const entry of group.models) {
    const trimmed = String(entry || "").trim();
    if (!trimmed) continue;
    const taskList = cfg.models?.[trimmed.toLowerCase()];
    if (Array.isArray(taskList)) {
      expanded.push(...taskList);
    } else {
      expanded.push(trimmed);
    }
  }
  return resolveModelList(expanded, registry);
}

// ── Per-Channel Settings (Strictly limited to model/routing & thinking effort) ──

/**
 * Reads per-channel override for a single channelId.
 * @returns {{ mode: "default"|"auto"|"model"|"group", target: string|null, thinking_effort: "auto"|"low"|"medium"|"high"|null }}
 */
export function getChannelSetting(channelId, cfg = loadConfig()) {
  const raw = cfg.channel_settings?.[channelId];
  if (!raw || typeof raw !== "object") {
    return { mode: "default", target: null, thinking_effort: null };
  }
  const mode = ["auto", "model", "group", "default"].includes(raw.mode) ? raw.mode : "default";
  const target = raw.target ? String(raw.target).trim() : null;
  const eff = raw.thinking_effort ? String(raw.thinking_effort).trim().toLowerCase() : null;
  const thinking_effort = ["auto", "low", "medium", "high"].includes(eff) ? eff : null;
  return { mode, target, thinking_effort };
}

export function setChannelSetting(channelId, { mode, target, thinking_effort } = {}) {
  if (!channelId) return { success: false, error: "Channel ID is required." };
  const cfg = loadConfig();
  if (!cfg.channel_settings || typeof cfg.channel_settings !== "object") {
    cfg.channel_settings = {};
  }

  const prev = getChannelSetting(channelId, cfg);
  let nextMode = mode !== undefined ? String(mode).trim().toLowerCase() : prev.mode;
  if (!["default", "auto", "model", "group"].includes(nextMode)) {
    return { success: false, error: "mode must be default, auto, model, or group." };
  }

  let nextTarget = target !== undefined ? (target ? String(target).trim() : null) : prev.target;
  if (nextMode === "auto" || nextMode === "default") {
    nextTarget = null;
  } else if (!nextTarget) {
    return { success: false, error: `A target is required when mode is "${nextMode}".` };
  }

  if (nextMode === "group") {
    const groups = getRoutingGroups(cfg);
    const cleanGroup = normalizeGroupName(nextTarget);
    if (!groups[cleanGroup]) {
      return { success: false, error: `Unknown routing group "${nextTarget}".` };
    }
    nextTarget = cleanGroup;
  }

  let nextEffort = prev.thinking_effort;
  if (thinking_effort !== undefined) {
    if (thinking_effort === null || String(thinking_effort).trim().toLowerCase() === "default") {
      nextEffort = null;
    } else {
      const cleanEff = String(thinking_effort).trim().toLowerCase();
      if (!["auto", "low", "medium", "high"].includes(cleanEff)) {
        return { success: false, error: "thinking_effort must be auto, low, medium, high, or default." };
      }
      nextEffort = cleanEff;
    }
  }

  if (nextMode === "default" && !nextEffort) {
    delete cfg.channel_settings[channelId];
  } else {
    cfg.channel_settings[channelId] = {
      mode: nextMode,
      target: nextTarget,
      thinking_effort: nextEffort,
    };
  }

  saveConfig(cfg);
  return { success: true, setting: getChannelSetting(channelId, cfg) };
}

export function resetChannelSetting(channelId) {
  const cfg = loadConfig();
  if (cfg.channel_settings && cfg.channel_settings[channelId]) {
    delete cfg.channel_settings[channelId];
    saveConfig(cfg);
    return { success: true, existed: true };
  }
  return { success: true, existed: false };
}
