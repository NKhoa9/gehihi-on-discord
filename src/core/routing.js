import fs from "fs";
import path from "path";
import { loadConfig, saveConfig } from "../utils/config.js";
import { loadModelRegistry, resolveModelList } from "../ai/models.js";

const AUTO_ROUTING_FILE = path.resolve("settings/auto_routing.json");
const ROUTING_GROUPS_FILE = path.resolve("settings/routing_groups.json");

/**
 * Auto's default classifier prompt asks Gemini to reply with a rule number (1-based, in rules order).
 */
export const AUTO_GROUP_PROMPT = `Classify the user message into exactly one rule and reply with ONLY its number:
1: when user asks for tasks that requires a high level of thinking, effort, reasoning >= high; codes, difficult math, difficult problems solving involved
2: when user ask for general assistance with small tasks: easy math, short code, problems that can be easily solved
3: when user is chatting and doesnt nessesary want the AI to solve any task for them: just general conversation
4: only when there's no image or attachments, use when others fail
5: use for web search, when user asks for up-to-date information
6: context compaction
reply with only one of those numbers above`;

/**
 * Seed / fallback for settings/auto_routing.json.
 * On normal runs the file in settings/ is the source of truth.
 */
export const DEFAULT_AUTO_ROUTING = {
  name: "auto",
  description: "Auto: Free - Gemini picks the best rule for each message (free tier)",
  classifierModels: ["gemini-decision-1", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
  prompt: AUTO_GROUP_PROMPT,
  rules: [
    {
      name: "complex_tasks",
      description: "High level thinking, reasoning >= high, code, difficult math, difficult problem solving",
      conditions: {},
      models: ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.6-flash"],
      thinkingEffort: "high",
      useSearch: false,
      priority: 6,
    },
    {
      name: "general_tasks",
      description: "General assistance with small tasks: easy math, short code, easily solved problems",
      conditions: {},
      models: ["gemini-3.6-flash", "gemini-3.5-flash", "gemini-3-flash-preview"],
      thinkingEffort: "medium",
      useSearch: false,
      priority: 5,
    },
    {
      name: "general_conversation",
      description: "Chatting, general conversation without a concrete task",
      conditions: {},
      models: ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
      thinkingEffort: "low",
      useSearch: false,
      priority: 4,
    },
    {
      name: "gemma_fallback",
      description: "No image or attachments; used when others fail",
      conditions: { hasAttachments: false },
      models: ["gemma-4-31b-it", "gemma-4-24b-a4b-it"],
      thinkingEffort: "medium",
      useSearch: false,
      priority: 3,
    },
    {
      name: "search",
      description: "Web search for up-to-date information",
      conditions: {},
      models: ["gemma-4-31b-it", "gemma-4-24b-a4b-it"],
      thinkingEffort: "medium",
      useSearch: true,
      priority: 2,
    },
    {
      name: "compaction",
      description: "Context compaction",
      conditions: {},
      models: ["gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
      thinkingEffort: "medium",
      useSearch: false,
      priority: 1,
    },
  ],
};

export const DEFAULT_ROUTING_GROUPS = { auto: DEFAULT_AUTO_ROUTING };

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

function parseTriStateBool(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  const lower = String(value).trim().toLowerCase();
  if (lower === "true") return true;
  if (lower === "false") return false;
  return undefined;
}

function sanitizeConditions(conditions) {
  const out = {};
  if (!conditions || typeof conditions !== "object") return out;

  if (Array.isArray(conditions.keywords)) {
    const keywords = conditions.keywords.map(k => String(k).trim()).filter(Boolean);
    if (keywords.length > 0) out.keywords = keywords;
  } else if (typeof conditions.keywords === "string" && conditions.keywords.trim()) {
    const keywords = conditions.keywords.split(",").map(k => k.trim()).filter(Boolean);
    if (keywords.length > 0) out.keywords = keywords;
  }

  const hasAttachments = parseTriStateBool(conditions.hasAttachments);
  if (hasAttachments !== undefined) out.hasAttachments = hasAttachments;

  const hasLive = parseTriStateBool(conditions.hasLive);
  if (hasLive !== undefined) out.hasLive = hasLive;

  return out;
}

/**
 * Evaluates a rule's conditions against the message context.
 * Rules without conditions always match.
 */
export function evaluateRuleConditions(rule, context) {
  const conditions = rule?.conditions || {};

  if (Array.isArray(conditions.keywords) && conditions.keywords.length > 0) {
    const text = (context.text || "").toLowerCase();
    const anyMatch = conditions.keywords.some(kw => text.includes(String(kw).toLowerCase()));
    if (!anyMatch) return false;
  }

  if (conditions.hasAttachments !== undefined) {
    if (Boolean(conditions.hasAttachments) !== Boolean(context.hasAttachments)) return false;
  }

  if (conditions.hasLive !== undefined) {
    if (Boolean(conditions.hasLive) !== Boolean(context.isLive)) return false;
  }

  return true;
}

function sanitizeRules(rules) {
  if (!Array.isArray(rules)) return [];
  const total = rules.length;
  return rules
    .map((rule, idx) => {
      const rawPriorityText = rule?.priority === undefined || rule?.priority === null ? "" : String(rule.priority).trim();
      const parsedPriority = rawPriorityText === "" ? NaN : Number(rawPriorityText);
      const priority = Number.isFinite(parsedPriority) ? Math.trunc(parsedPriority) : total - idx;
      return {
        name: String(rule?.name || `rule_${idx + 1}`).trim(),
        description: String(rule?.description || "").trim(),
        conditions: sanitizeConditions(rule?.conditions),
        models: Array.isArray(rule?.models) ? rule.models.map(m => String(m).trim()).filter(Boolean) : [],
        thinkingEffort: normalizeEffort(rule?.thinkingEffort) || "auto",
        useSearch: Boolean(rule?.useSearch),
        priority,
      };
    })
    .filter(r => r.name && r.models.length > 0);
}

function normalizeGroupRecord(name, raw, fallback = {}) {
  const source = raw && typeof raw === "object" ? raw : {};
  const classifierModels = Array.isArray(source.classifierModels)
    ? source.classifierModels.map(m => String(m).trim()).filter(Boolean)
    : (Array.isArray(fallback.classifierModels) ? [...fallback.classifierModels] : []);
  return {
    name,
    description: String(source.description ?? fallback.description ?? "").trim(),
    classifierModels,
    prompt: String(source.prompt ?? fallback.prompt ?? "").trim(),
    rules: sanitizeRules(source.rules !== undefined ? source.rules : (fallback.rules || [])),
  };
}

// ── Auto routing group (settings/auto_routing.json) ──────────────────────────

export function loadAutoRoutingGroup() {
  try {
    if (fs.existsSync(AUTO_ROUTING_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(AUTO_ROUTING_FILE, "utf-8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return normalizeGroupRecord("auto", parsed, DEFAULT_AUTO_ROUTING);
      }
    }
  } catch {
    // Fall through to defaults below.
  }
  const fallback = structuredClone(DEFAULT_AUTO_ROUTING);
  try {
    fs.mkdirSync(path.dirname(AUTO_ROUTING_FILE), { recursive: true });
    fs.writeFileSync(AUTO_ROUTING_FILE, JSON.stringify(fallback, null, 2), "utf-8");
  } catch {
    // Ignore write errors; in-memory default still works.
  }
  return fallback;
}

export function saveAutoRoutingGroup(data = {}) {
  const current = (() => {
    try {
      if (fs.existsSync(AUTO_ROUTING_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(AUTO_ROUTING_FILE, "utf-8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return normalizeGroupRecord("auto", parsed, DEFAULT_AUTO_ROUTING);
        }
      }
    } catch {}
    return structuredClone(DEFAULT_AUTO_ROUTING);
  })();
  const next = normalizeGroupRecord("auto", {
    description: data.description !== undefined ? data.description : current.description,
    classifierModels: data.classifierModels !== undefined ? data.classifierModels : current.classifierModels,
    prompt: data.prompt !== undefined ? data.prompt : current.prompt,
    rules: data.rules !== undefined ? data.rules : current.rules,
  }, DEFAULT_AUTO_ROUTING);
  fs.mkdirSync(path.dirname(AUTO_ROUTING_FILE), { recursive: true });
  fs.writeFileSync(AUTO_ROUTING_FILE, JSON.stringify(next, null, 2), "utf-8");
  return next;
}

// ── Custom routing groups (settings/routing_groups.json) ─────────────────────

/**
 * Loads custom routing groups from settings/routing_groups.json.
 * Auto is stored separately in settings/auto_routing.json.
 */
export function loadCustomRoutingGroups() {
  try {
    if (fs.existsSync(ROUTING_GROUPS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(ROUTING_GROUPS_FILE, "utf-8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const clean = {};
        for (const [key, value] of Object.entries(parsed)) {
          if (key === "auto") continue;
          if (!value || typeof value !== "object") continue;
          const cleanName = normalizeGroupName(key) || key;
          clean[cleanName] = normalizeGroupRecord(cleanName, value, { description: "Custom routing group" });
        }
        return clean;
      }
    }
  } catch {
    // Ignore malformed file; fall back to empty custom groups
  }
  return {};
}

export function saveCustomRoutingGroups(groups) {
  fs.mkdirSync(path.dirname(ROUTING_GROUPS_FILE), { recursive: true });
  const clean = { ...(groups || {}) };
  delete clean.auto;
  fs.writeFileSync(ROUTING_GROUPS_FILE, JSON.stringify(clean, null, 2), "utf-8");
}

export function getRoutingGroups() {
  return { auto: loadAutoRoutingGroup(), ...loadCustomRoutingGroups() };
}

export function getRoutingGroup(name) {
  const cleanName = normalizeGroupName(name);
  return getRoutingGroups()[cleanName] || null;
}

/**
 * Resolves a routing group into an ordered model list.
 * If context.ruleIndex (1-based) is given, that rule is used directly (classifier decision).
 * Otherwise rules are evaluated by conditions in priority order, first match wins.
 *
 * @returns {{ models: string[], thinkingEffort: string|null, matchedRule: string|null, ruleIndex: number|null, useSearch: boolean }}
 */
export function resolveRoutingGroupModels(groupName, context = {}, cfg = loadConfig(), registry = loadModelRegistry()) {
  const group = getRoutingGroup(groupName);
  if (!group || !Array.isArray(group.rules) || group.rules.length === 0) {
    return { models: [], thinkingEffort: null, matchedRule: null, ruleIndex: null, useSearch: false };
  }

  let matched = null;
  let matchedIdx = null;

  const wanted = Number(context.ruleIndex);
  if (Number.isInteger(wanted) && wanted >= 1 && wanted <= group.rules.length) {
    matched = group.rules[wanted - 1];
    matchedIdx = wanted - 1;
  } else {
    const indexed = group.rules.map((rule, idx) => ({ rule, idx }));
    indexed.sort((a, b) => (b.rule.priority || 1) - (a.rule.priority || 1));
    for (const { rule, idx } of indexed) {
      if (evaluateRuleConditions(rule, context)) {
        matched = rule;
        matchedIdx = idx;
        break;
      }
    }
  }

  if (!matched) {
    return { models: [], thinkingEffort: null, matchedRule: null, ruleIndex: null, useSearch: false };
  }

  // Expand the matched rule's models, then append later rules as ordered fallbacks.
  const orderedRules = [matched, ...group.rules.slice(matchedIdx + 1)];
  const models = [];
  for (const rule of orderedRules) {
    for (const entry of rule.models || []) {
      const trimmed = String(entry || "").trim();
      if (!trimmed) continue;
      const taskList = cfg.models?.[trimmed.toLowerCase()];
      if (Array.isArray(taskList)) {
        for (const m of taskList) if (!models.includes(m)) models.push(m);
      } else if (!models.includes(trimmed)) {
        models.push(trimmed);
      }
    }
  }

  return {
    models: resolveModelList(models, registry),
    thinkingEffort: normalizeEffort(matched.thinkingEffort),
    matchedRule: matched.name,
    ruleIndex: matchedIdx + 1,
    useSearch: Boolean(matched.useSearch),
  };
}

export function createOrUpdateRoutingGroup(name, { description, prompt, rules, classifierModels } = {}) {
  const cleanName = normalizeGroupName(name);
  if (!cleanName) return { success: false, error: "Invalid group name." };

  if (cleanName === "auto") {
    const existing = loadAutoRoutingGroup();
    const next = saveAutoRoutingGroup({
      description: description ?? existing.description,
      classifierModels: classifierModels ?? existing.classifierModels,
      prompt: prompt ?? existing.prompt,
      rules: rules !== undefined ? rules : existing.rules,
    });
    return { success: true, name: "auto", group: next };
  }

  const groups = loadCustomRoutingGroups();
  const existing = groups[cleanName] || {};

  const next = normalizeGroupRecord(cleanName, {
    description: description ?? existing.description ?? "Custom routing group",
    classifierModels: classifierModels ?? existing.classifierModels,
    prompt: prompt ?? existing.prompt,
    rules: rules !== undefined ? rules : (existing.rules || []),
  }, { description: "Custom routing group" });

  groups[cleanName] = next;
  saveCustomRoutingGroups(groups);
  return { success: true, name: cleanName, group: next };
}

export function renameRoutingGroup(oldName, newName) {
  const oldClean = normalizeGroupName(oldName);
  const newClean = normalizeGroupName(newName);
  if (oldClean === "auto") return { success: false, error: "The \"auto\" group cannot be renamed." };
  if (!newClean) return { success: false, error: "Invalid new group name." };
  if (newClean === "auto") return { success: false, error: "\"auto\" is reserved." };
  if (oldClean === newClean) return { success: true, name: newClean, unchanged: true };

  const groups = loadCustomRoutingGroups();
  if (!groups[oldClean]) return { success: false, error: `Routing group "${oldClean}" not found.` };
  if (groups[newClean]) return { success: false, error: `Routing group "${newClean}" already exists.` };

  const data = groups[oldClean];
  delete groups[oldClean];
  data.name = newClean;
  groups[newClean] = data;
  saveCustomRoutingGroups(groups);
  return { success: true, name: newClean, group: data };
}

export function deleteRoutingGroup(name) {
  const cleanName = normalizeGroupName(name);
  if (cleanName === "auto") return { success: false, error: "The \"auto\" group is built-in and cannot be deleted." };
  const groups = loadCustomRoutingGroups();
  if (!groups[cleanName]) {
    return { success: false, error: `Routing group "${cleanName}" not found.` };
  }
  delete groups[cleanName];
  saveCustomRoutingGroups(groups);
  return { success: true, name: cleanName };
}

export function addRuleToRoutingGroup(groupName, rule) {
  const cleanName = normalizeGroupName(groupName);
  const [parsed] = sanitizeRules([rule]);
  if (!parsed) return { success: false, error: "A rule needs a name and at least one model." };

  if (cleanName === "auto") {
    const auto = loadAutoRoutingGroup();
    auto.rules = Array.isArray(auto.rules) ? auto.rules : [];
    auto.rules.push(parsed);
    const saved = saveAutoRoutingGroup({ ...auto, rules: auto.rules });
    return { success: true, name: "auto", rule: parsed, rules: saved.rules };
  }

  const groups = loadCustomRoutingGroups();
  const group = groups[cleanName];
  if (!group) return { success: false, error: `Routing group "${cleanName}" not found.` };

  group.rules = Array.isArray(group.rules) ? group.rules : [];
  group.rules.push(parsed);
  saveCustomRoutingGroups(groups);
  return { success: true, name: cleanName, rule: parsed, rules: group.rules };
}

export function removeRuleFromRoutingGroup(groupName, ruleName) {
  const cleanName = normalizeGroupName(groupName);

  if (cleanName === "auto") {
    const auto = loadAutoRoutingGroup();
    const rules = Array.isArray(auto.rules) ? auto.rules : [];
    const idx = rules.findIndex(r => r.name === ruleName);
    if (idx === -1) return { success: false, error: `Rule "${ruleName}" not found in "auto".` };
    rules.splice(idx, 1);
    const saved = saveAutoRoutingGroup({ ...auto, rules });
    return { success: true, name: "auto", rules: saved.rules };
  }

  const groups = loadCustomRoutingGroups();
  const group = groups[cleanName];
  if (!group) return { success: false, error: `Routing group "${cleanName}" not found.` };

  const rules = Array.isArray(group.rules) ? group.rules : [];
  const idx = rules.findIndex(r => r.name === ruleName);
  if (idx === -1) return { success: false, error: `Rule "${ruleName}" not found in "${cleanName}".` };
  rules.splice(idx, 1);
  group.rules = rules;
  saveCustomRoutingGroups(groups);
  return { success: true, name: cleanName, rules };
}

// ── Classifier prompt editor (fallback/global override) ───────────────────────

const CLASSIFIER_PROMPT_KEY = "classifier_prompt";

/** Custom global classifier prompt, or null when using each group's own prompt. */
export function getClassifierPrompt(cfg = loadConfig()) {
  const p = cfg[CLASSIFIER_PROMPT_KEY];
  return typeof p === "string" && p.trim() ? p.trim() : null;
}

export function setClassifierPrompt(prompt) {
  const cfg = loadConfig();
  if (!prompt || !String(prompt).trim()) {
    delete cfg[CLASSIFIER_PROMPT_KEY];
  } else {
    cfg[CLASSIFIER_PROMPT_KEY] = String(prompt).trim();
  }
  saveConfig(cfg);
  return { success: true, prompt: cfg[CLASSIFIER_PROMPT_KEY] || null };
}

// ── Global default routing (model or routing group) ───────────────────────────

const GLOBAL_ROUTING_KEY = "global_routing";

export const DEFAULT_GLOBAL_ROUTING = { mode: "auto", target: null, thinking_effort: null };

export function getGlobalRouting(cfg = loadConfig()) {
  const raw = cfg?.[GLOBAL_ROUTING_KEY];
  if (!raw || typeof raw !== "object") return { ...DEFAULT_GLOBAL_ROUTING };
  const mode = ["auto", "group", "model"].includes(raw.mode) ? raw.mode : "auto";
  const target = mode === "auto" ? null : (raw.target ? String(raw.target).trim() : null);
  const eff = raw.thinking_effort ? String(raw.thinking_effort).trim().toLowerCase() : null;
  const thinking_effort = ["auto", "low", "medium", "high"].includes(eff) ? eff : null;
  return { mode, target, thinking_effort };
}

export function setGlobalRouting({ mode, target, thinking_effort } = {}) {
  const cfg = loadConfig();
  const prev = getGlobalRouting(cfg);

  const nextMode = mode !== undefined ? String(mode).trim().toLowerCase() : prev.mode;
  if (!["auto", "group", "model"].includes(nextMode)) {
    return { success: false, error: "mode must be auto, group, or model." };
  }

  let nextTarget = target !== undefined ? (target ? String(target).trim() : null) : prev.target;
  if (nextMode === "auto") {
    nextTarget = null;
  } else {
    if (!nextTarget) {
      return { success: false, error: `A target is required when mode is "${nextMode}".` };
    }
    if (nextMode === "group") {
      if (!getRoutingGroup(nextTarget)) {
        return { success: false, error: `Unknown routing group "${nextTarget}".` };
      }
      nextTarget = normalizeGroupName(nextTarget);
    }
  }

  let nextEffort = prev.thinking_effort;
  if (thinking_effort !== undefined) {
    if (thinking_effort === null || String(thinking_effort).trim() === "" || String(thinking_effort).trim().toLowerCase() === "default") {
      nextEffort = null;
    } else {
      const cleanEff = String(thinking_effort).trim().toLowerCase();
      if (!["auto", "low", "medium", "high"].includes(cleanEff)) {
        return { success: false, error: "thinking_effort must be auto, low, medium, high, or default." };
      }
      nextEffort = cleanEff;
    }
  }

  if (nextMode === "auto" && !nextTarget && !nextEffort) {
    delete cfg[GLOBAL_ROUTING_KEY];
  } else {
    cfg[GLOBAL_ROUTING_KEY] = { mode: nextMode, target: nextTarget, thinking_effort: nextEffort };
  }
  saveConfig(cfg);
  return { success: true, globalRouting: getGlobalRouting(cfg) };
}

export function resetGlobalRouting() {
  const cfg = loadConfig();
  if (cfg[GLOBAL_ROUTING_KEY] !== undefined) {
    delete cfg[GLOBAL_ROUTING_KEY];
    saveConfig(cfg);
  }
  return { success: true, globalRouting: getGlobalRouting(cfg) };
}

// ── Per-Channel Settings (model/routing & thinking effort only) ──────────────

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
  if (!cfg.channel_settings || typeof cfg.channel_settings !== "object") cfg.channel_settings = {};

  const prev = getChannelSetting(channelId, cfg);
  const nextMode = mode !== undefined ? String(mode).trim().toLowerCase() : prev.mode;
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
    if (!getRoutingGroup(nextTarget)) {
      return { success: false, error: `Unknown routing group "${nextTarget}".` };
    }
    nextTarget = normalizeGroupName(nextTarget);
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
    cfg.channel_settings[channelId] = { mode: nextMode, target: nextTarget, thinking_effort: nextEffort };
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
