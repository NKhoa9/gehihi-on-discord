import fs from "fs";
import path from "path";
import { logger } from "../utils/logger.js";
import { loadConfig, sleep } from "../utils/config.js";
import { getHistory, formatReactionsString } from "../core/history.js";
import { getSavedImagesList } from "../media/images.js";
import { buildMemoryBlock, getTempMemory, setTempMemory, resetTempMemoryCounter } from "../core/memory.js";
import { buildGuildEmojisBlock } from "../core/emojis.js";
import { AIProvider, GeminiProvider, createGeminiProvider } from "./provider.js";
import { getHardcodedApiKeys, getDonatedApiKeys } from "../core/keys.js";
import { getTaskModels, resolveModelList, loadModelRegistry } from "./models.js";
import { buildFeedbackBlock } from "../core/feedback.js";
import { getChannelSetting, getRoutingGroups, getRoutingGroup, resolveRoutingGroupModels, getClassifierPrompt, getGlobalRouting } from "../core/routing.js";
import {
  recordModelRequest,
  recordModelSuccess,
  recordModelError,
  partitionModelsByRateLimit,
} from "./rate_limits.js";

const LIB_GEN_IMG = path.resolve("lib/gen_img");
const LIB_GEN_VID = path.resolve("lib/gen_vid");

/**
 * Resolves the thinking effort level ("low" | "medium" | "high") for a model.
 * - Global mode: returns the global thinking effort.
 * - Local mode: returns the model-specific effort if set, otherwise falls back to global.
 * @param {string} model
 * @param {object} cfg
 * @returns {"low" | "medium" | "high"}
 */
export function getThinkingEffort(model, cfg, effortOverride = null) {
  if (effortOverride && ["low", "medium", "high"].includes(String(effortOverride).toLowerCase())) {
    return String(effortOverride).toLowerCase();
  }
  const te = cfg?.thinking_effort;
  if (!te) return "medium";
  const mode = te.mode || "global";
  if (mode === "local" && te.local && te.local[model]) {
    return te.local[model].toLowerCase();
  }
  return (te.global || "medium").toLowerCase();
}

/**
 * Returns thinkingConfig object for @google/genai based on the model and thinking effort setting.
 * Models that do not support thinking (e.g. Gemma or non-Gemini) return empty object.
 * Gemini 2.5 models use thinkingBudget (mapped from effort).
 * Gemini 3+ models use thinkingLevel ("LOW" | "MEDIUM" | "HIGH").
 * @param {string} model
 * @param {object} cfg
 * @returns {{ thinkingConfig: object } | {}}
 */
export function resolveShowThinkingMode(cfg) {
  const val = cfg?.show_thinking;
  if (val === true) return "spoiler";
  if (!val || val === false) return "off";
  const lower = String(val).toLowerCase();
  return ["off", "spoiler", "visible", "embed"].includes(lower) ? lower : "off";
}

export function getThinkingConfig(model, cfg, effortOverride = null) {
  const m = (model || "").toLowerCase();
  if (!m.startsWith("gemini")) return {};
  const effort = getThinkingEffort(model, cfg, effortOverride);
  const includeThoughts = resolveShowThinkingMode(cfg) !== "off";
  if (m.includes("2.5")) {
    const budgetMap = { low: 1024, medium: 4096, high: 16384 };
    return {
      thinkingConfig: {
        thinkingBudget: budgetMap[effort] || 4096,
        ...(includeThoughts ? { includeThoughts: true } : {}),
      }
    };
  }
  return {
    thinkingConfig: {
      thinkingLevel: effort.toUpperCase(),
      ...(includeThoughts ? { includeThoughts: true } : {}),
    }
  };
}

const PROMPT_THINKING_INSTRUCTION = `\n\n--- THINKING WINDOW ---\nBefore answering, briefly think through your response inside <think>...</think> tags. Keep your thinking concise and focused. Write your actual Discord reply after </think>.`;

function prepareModelCall(model, cfg, baseSystemPrompt, taskType, useSearch, effortOverride = null) {
  const isGemini = (model || "").toLowerCase().startsWith("gemini");
  const usePromptThinking = !isGemini && cfg?.thinking_window !== false;
  const systemInstruction = usePromptThinking
    ? baseSystemPrompt + PROMPT_THINKING_INSTRUCTION
    : baseSystemPrompt;

  const config = {
    systemInstruction,
    temperature: taskType === "NORMAL" ? 1.0 : 0.7,
    ...getThinkingConfig(model, cfg, effortOverride),
  };
  if (useSearch) config.tools = [{ googleSearch: {} }];
  return config;
}

function parseReplyWithThoughts(result, model) {
  let text = result?.text || "";
  let thoughts = (result?.thoughts || "").trim();

  const thinkMatches = [...text.matchAll(/<think>([\s\S]*?)<\/think>/gi)];
  if (thinkMatches.length > 0) {
    const extracted = thinkMatches.map(m => m[1].trim()).filter(Boolean).join("\n");
    if (extracted) {
      thoughts = thoughts ? `${thoughts}\n${extracted}` : extracted;
    }
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  }

  return { text, thoughts };
}

const providerCache = new Map();

function getProviderForKey(apiKey) {
  const clean = String(apiKey || "").trim();
  if (!clean) return null;
  if (!providerCache.has(clean)) {
    providerCache.set(clean, createGeminiProvider(clean));
  }
  return providerCache.get(clean);
}

export function getPrimaryProviders() {
  return getHardcodedApiKeys().map(getProviderForKey).filter(Boolean);
}

function getPrimaryProvider() {
  return getPrimaryProviders()[0] || getProviderForKey(getDonatedApiKeys()[0]);
}

const MAX_RETRIES = 2;

function loadSystemPrompt() {
  try {
    return fs.readFileSync(path.resolve("settings/system_prompt.txt"), "utf-8");
  } catch (err) {
    logger.warn("Failed to load settings/system_prompt.txt:", err.message);
    return "You are a friendly AI assistant.";
  }
}

const BASE_SYSTEM_PROMPT = loadSystemPrompt();

/**
 * Formats a contents payload array into a human-readable string for logging.
 * @param {Array<{ role: string, parts: Array<{ text?: string, inlineData?: { mimeType: string } }> }>} contents
 * @returns {string}
 */
export function formatContentsForLog(contents) {
  return contents.map(c => {
    const partsText = c.parts.map(p => {
      if (p.text) return p.text;
      if (p.inlineData) return `[Attachment: ${p.inlineData.mimeType || "unknown"}]`;
      return JSON.stringify(p);
    }).join(" ");
    return `[${c.role}]: ${partsText}`;
  }).join("\n");
}

export async function generateImage(prompt) {
  const provider = getPrimaryProvider();
  if (!provider) return null;
  const cfg = loadConfig();
  const imageModels = getTaskModels("IMAGE_GEN", cfg);

  for (const model of imageModels) {
    try {
      const response = await provider.generateImage(model, prompt);
      if (response.candidates && response.candidates[0]?.content?.parts) {
        for (const part of response.candidates[0].content.parts) {
          if (part.inlineData) {
            const mimeType = part.inlineData.mimeType || "image/png";
            const extMap = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif" };
            const ext = extMap[mimeType] || ".png";
            const filename = `gen_${Date.now()}${ext}`;
            const filepath = path.join(LIB_GEN_IMG, filename);
            const buffer = Buffer.from(part.inlineData.data, "base64");
            fs.writeFileSync(filepath, buffer);
            logger.log(`[ImageGen] Generated image saved: ${filename}`);
            return { filepath, filename };
          }
        }
      }
      logger.warn(`[ImageGen] Model ${model} returned no image data.`);
    } catch (err) {
      logger.warn(`[ImageGen] Model ${model} failed:`, err.message);
    }
  }
  return null;
}

export async function generateVideo(prompt) {
  const provider = getPrimaryProvider();
  if (!provider) return null;
  const cfg = loadConfig();
  const videoModels = getTaskModels("VIDEO_GEN", cfg);

  for (const model of videoModels) {
    try {
      const response = await provider.generateVideo(model, prompt);
      if (response.candidates && response.candidates[0]?.content?.parts) {
        for (const part of response.candidates[0].content.parts) {
          if (part.inlineData || part.fileData) {
            if (part.inlineData) {
              const mimeType = part.inlineData.mimeType || "video/mp4";
              const extMap = { "video/mp4": ".mp4", "video/webm": ".webm" };
              const ext = extMap[mimeType] || ".mp4";
              const filename = `gen_${Date.now()}${ext}`;
              const filepath = path.join(LIB_GEN_VID, filename);
              const buffer = Buffer.from(part.inlineData.data, "base64");
              fs.writeFileSync(filepath, buffer);
              logger.log(`[VideoGen] Generated video saved: ${filename}`);
              return { filepath, filename };
            }
          }
        }
      }
      logger.warn(`[VideoGen] Model ${model} returned no video data.`);
    } catch (err) {
      logger.warn(`[VideoGen] Model ${model} failed:`, err.message);
    }
  }
  return null;
}

export async function classifyPrompt(text) {
  const res = await classifyAndRoutePrompt(text, { cfg: loadConfig(), needGroup: false, needEffort: false });
  return res.taskType;
}

/**
 * Single lightweight Gemini decision call for task classification, routing group selection,
 * and thinking effort selection — keeps API quota usage minimal.
 * Now uses rule-based routing groups with evaluateRuleConditions.
 */
export async function classifyAndRoutePrompt(
  text,
  { cfg = loadConfig(), routingGroups = null, needGroup = false, needEffort = false } = {}
) {
  const provider = getPrimaryProvider();
  if (!provider) return { taskType: "NORMAL", groupName: null, effort: null };

  const classifierModels = getTaskModels("CLASSIFIER", cfg);
  if (!classifierModels || classifierModels.length === 0) {
    return { taskType: "NORMAL", groupName: null, effort: null };
  }

  const { healthy, limited } = partitionModelsByRateLimit(classifierModels);
  const candidates = healthy.length > 0 ? healthy : limited.map(l => l.model);

  const snippet = String(text || "").replace(/\s+/g, " ").trim().substring(0, 350);
  const groups = routingGroups || getRoutingGroups(cfg);
  const groupNames = Object.keys(groups);

  let prompt;
  let maxOutputTokens = 12;

  if ((needGroup && groupNames.length > 0) || needEffort) {
    maxOutputTokens = 70;
    const groupLines = groupNames
      .map(name => `- ${name}: ${groups[name]?.description || "General"}`)
      .join("\n");
    prompt = `Route this user message using task type, routing group, and thinking effort.
Tasks: SEARCH (up-to-date news/weather/real-time facts), THINKING (complex coding/math/logic/deep analysis), NORMAL (casual chat/basic Q&A).
${groupNames.length > 0 ? `Routing groups:\n${groupLines}\n` : ""}Effort: low, medium, high.
Reply ONLY valid compact JSON: {"task":"SEARCH|THINKING|NORMAL"${groupNames.length > 0 ? `,"group":"<group_name>"` : ""},"effort":"low|medium|high"}
Message: "${snippet}"`;
  } else {
    prompt = `Classify the following user message into one of these categories:
1: SEARCH (needs up-to-date info, news, weather, real-time facts)
2: THINKING (complex math, coding, logic puzzles, deep reasoning)
3: NORMAL (casual chat, general knowledge, basic questions)
Reply with ONLY the number (1, 2, or 3).
User message: "${snippet}"`;
  }

  for (const model of candidates) {
    try {
      recordModelRequest(model);
      const reply = await provider.generateText(
        model,
        [{ role: "user", parts: [{ text: prompt }] }],
        { maxOutputTokens, temperature: 0 }
      );
      recordModelSuccess(model);

      if (maxOutputTokens > 12) {
        const jsonMatch = reply.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          try {
            const parsed = JSON.parse(jsonMatch[0]);
            const rawTask = String(parsed.task || "").toUpperCase();
            const taskType = ["SEARCH", "THINKING", "NORMAL"].includes(rawTask) ? rawTask : "NORMAL";
            const rawGroup = String(parsed.group || "").toLowerCase();
            const groupName = groups[rawGroup] ? rawGroup : null;
            const rawEff = String(parsed.effort || "").toLowerCase();
            const effort = ["low", "medium", "high"].includes(rawEff) ? rawEff : null;
            return { taskType, groupName, effort };
          } catch {}
        }
      }

      if (reply.includes("1") || /\bSEARCH\b/i.test(reply)) return { taskType: "SEARCH", groupName: null, effort: "medium" };
      if (reply.includes("2") || /\bTHINKING\b/i.test(reply)) return { taskType: "THINKING", groupName: null, effort: "high" };
      return { taskType: "NORMAL", groupName: null, effort: "low" };
    } catch (err) {
      recordModelError(model, err);
      logger.warn(`[Classifier] Failed on ${model}, trying next...`);
    }
  }
  return { taskType: "NORMAL", groupName: null, effort: null };
}

/**
 * Asks the classifier (Gemini decision) to pick a rule number from a routing group.
 * Returns a 1-based rule index, or null when classification is unavailable.
 */
export async function classifyAutoRule(text, group, cfg = loadConfig()) {
  if (!group || !Array.isArray(group.rules) || group.rules.length === 0) return null;
  const provider = getPrimaryProvider();
  if (!provider) return null;

  const classifierModels = getTaskModels("CLASSIFIER", cfg);
  if (!classifierModels || classifierModels.length === 0) return null;

  const { healthy, limited } = partitionModelsByRateLimit(classifierModels);
  const candidates = healthy.length > 0 ? healthy : limited.map(l => l.model);

  const snippet = String(text || "").replace(/\s+/g, " ").trim().substring(0, 500);
  const promptBase = (group.prompt && String(group.prompt).trim()) || getClassifierPrompt(cfg) || "Classify the message and reply with only a rule number.";
  const prompt = `${promptBase}\n\nMessage: "${snippet}"`;

  for (const model of candidates) {
    try {
      recordModelRequest(model);
      const reply = await provider.generateText(
        model,
        [{ role: "user", parts: [{ text: prompt }] }],
        { maxOutputTokens: 8, temperature: 0 }
      );
      recordModelSuccess(model);
      const numMatch = String(reply || "").match(/\d+/);
      if (numMatch) {
        const n = parseInt(numMatch[0], 10);
        if (n >= 1 && n <= group.rules.length) return n;
      }
      return null;
    } catch (err) {
      recordModelError(model, err);
      logger.warn(`[AutoRule] Classifier failed on ${model}, trying next...`);
    }
  }
  return null;
}

/**
 * Converts channel history entries into Gemini `contents` turns, ensuring the conversation
 * starts with a "user" turn so Gemini API never rejects leading "model" turns.
 * @param {Array} history
 * @returns {Array<{ role: string, parts: Array }>}
 */
function buildHistoryContents(history) {
  const contents = history.map((entry) => {
    const rxStr = entry.role === "user" ? formatReactionsString(entry.reactions) : "";
    const parts = [{ text: `${entry.text}${rxStr}` }];

    if (entry.attachments && entry.attachments.length > 0) {
      for (const att of entry.attachments) {
        if (att.isUnsupported) {
          parts.push({
            text: `[Attached file: ${att.filename || "unknown"} (unsupported binary format, cannot be read)]`
          });
          continue;
        }
        try {
          if (att.filepath && fs.existsSync(att.filepath)) {
            const buffer = fs.readFileSync(att.filepath);
            parts.push({
              text: `[File attached: ${att.filename || path.basename(att.filepath)}]`
            });
            parts.push({
              inlineData: { data: buffer.toString("base64"), mimeType: att.mimeType }
            });
          }
        } catch (err) {
          logger.warn(`Failed to read cached attachment ${att.filepath}:`, err.message);
        }
      }
    }
    return { role: entry.role, parts };
  });

  while (contents.length > 1 && contents[0].role !== "user") {
    contents.shift();
  }
  return contents;
}

async function tryKeyPool(keys, poolLabel, modelsToTry, cfg, systemPrompt, contents, taskType, useSearch, reportedIssue, effortOverride = null) {
  for (let k = 0; k < keys.length; k++) {
    const tempProvider = getProviderForKey(keys[k]);
    if (!tempProvider) continue;
    for (const model of modelsToTry) {
      try {
        recordModelRequest(model);
        const keyConfig = prepareModelCall(model, cfg, systemPrompt, taskType, useSearch, effortOverride);
        const rawResult = await tempProvider.generateTextWithThoughts(model, contents, keyConfig);
        recordModelSuccess(model);
        const { text: parsedText, thoughts } = parseReplyWithThoughts(rawResult, model);
        let finalReplyText = parsedText || "hmm, I got nothing 🤔";
        logger.log(`[Router] ${poolLabel} key #${k + 1} succeeded on ${model} (${taskType})`);
        if (reportedIssue && cfg.show_errors_in_chat !== false) {
          finalReplyText = reportedIssue + finalReplyText;
        }
        const thinkingEffort = getThinkingEffort(model, cfg, effortOverride);
        return { text: finalReplyText, thoughts, model, thinkingEffort, failed: false };
      } catch (err) {
        const limitInfo = recordModelError(model, err);
        logger.warn(`[Router] ${poolLabel} key #${k + 1} failed on ${model}: ${err.message}`);
        if (limitInfo.isRateLimit) {
          break;
        }
      }
    }
  }
  return null;
}

export async function generateReply(channelId, userText, guildId = null, guild = null, { onThinkingStart = null } = {}) {
  const history = getHistory(channelId);
  const contents = buildHistoryContents(history);

  const memoryBlock = buildMemoryBlock(guildId, channelId);
  const savedImages = getSavedImagesList();
  const imagesBlock = savedImages.length > 0
    ? `\n\n--- YOUR SAVED IMAGES ---\nYou currently have these images saved in your library:\n${savedImages.map(f => `- ${f}`).join("\n")}\nYou can send them using [SEND_IMG: name].\n--- END SAVED IMAGES ---`
    : "\n\n--- YOUR SAVED IMAGES ---\nYour library is empty. You can save images using [SAVE_IMG: url | name].\n--- END SAVED IMAGES ---";
  const emojisBlock = guild ? buildGuildEmojisBlock(guild) : "";

  const cfg = loadConfig();
  const feedbackBlock = buildFeedbackBlock(channelId, cfg);
  const SYSTEM_PROMPT = BASE_SYSTEM_PROMPT + memoryBlock + imagesBlock + emojisBlock + feedbackBlock;

  let taskType = "NORMAL";
  let cleanedUserText = userText;
  let forcedGroupName = null;
  let explicitForced = false;

  const registry = loadModelRegistry();
  const routingGroups = getRoutingGroups(cfg);
  const channelSetting = getChannelSetting(channelId, cfg);
  const hasAttachments = history.some((e) => Array.isArray(e.attachments) && e.attachments.length > 0);
  const routeContext = { text: cleanedUserText, hasAttachments, isLive: false };
  const allCategories = { ...(cfg.models || {}), ...registry, ...routingGroups };

  // 1. Check for explicit [CATEGORY: <name>]
  const explicitCatMatch = userText.match(/\[CATEGORY:\s*([a-zA-Z0-9_\-]+)\]/i);
  if (explicitCatMatch) {
    const requestedCat = explicitCatMatch[1].toLowerCase();
    if (allCategories[requestedCat]) {
      explicitForced = true;
      if (routingGroups[requestedCat]) forcedGroupName = requestedCat;
      taskType = requestedCat.toUpperCase();
      cleanedUserText = userText.replace(/\[CATEGORY:\s*[a-zA-Z0-9_\-]+\]/gi, "").trim() || userText;
      logger.debug(`[Classifier] User forced custom category/group: ${requestedCat}`);
    }
  } else if (/\[SEARCH\]/i.test(userText)) {
    explicitForced = true;
    taskType = "SEARCH";
    cleanedUserText = userText.replace(/\[SEARCH\]/gi, "").trim() || userText;
    logger.debug(`[Classifier] User forced SEARCH mode`);
  } else if (/\[THINKING\]/i.test(userText)) {
    explicitForced = true;
    taskType = "THINKING";
    cleanedUserText = userText.replace(/\[THINKING\]/gi, "").trim() || userText;
    logger.debug(`[Classifier] User forced THINKING mode`);
  } else {
    // 2. Check if user specified [<CUSTOM_CATEGORY_OR_GROUP>]
    let customMatch = null;
    for (const catName of Object.keys(allCategories)) {
      if (["default", "search", "thinking", "classifier", "live", "image_gen", "video_gen"].includes(catName)) continue;
      const regex = new RegExp(`\\[${catName}\\]`, "i");
      if (regex.test(userText)) {
        customMatch = catName;
        cleanedUserText = userText.replace(regex, "").trim() || userText;
        break;
      }
    }
    if (customMatch) {
      explicitForced = true;
      if (routingGroups[customMatch]) forcedGroupName = customMatch;
      taskType = customMatch.toUpperCase();
      logger.debug(`[Classifier] User forced custom category/group: ${customMatch}`);
    }
  }

  const globalRouting = getGlobalRouting(cfg);
  let effectiveMode = "auto";
  let effectiveTarget = null;
  if (channelSetting.mode === "model" && channelSetting.target) {
    effectiveMode = "model";
    effectiveTarget = channelSetting.target;
  } else if (channelSetting.mode === "group" && channelSetting.target) {
    effectiveMode = "group";
    effectiveTarget = channelSetting.target;
  } else if (channelSetting.mode === "auto") {
    effectiveMode = "auto";
  } else {
    // Channel uses "default": follow the global routing setting (Auto when unset).
    if (globalRouting.mode === "model" && globalRouting.target) {
      effectiveMode = "model";
      effectiveTarget = globalRouting.target;
    } else if (globalRouting.mode === "group" && globalRouting.target && getRoutingGroup(globalRouting.target)) {
      effectiveMode = "group";
      effectiveTarget = globalRouting.target;
    } else {
      effectiveMode = "auto";
    }
  }
  const isPinnedModel = effectiveMode === "model" && Boolean(effectiveTarget);

  let effortOverride = null;
  if (channelSetting.thinking_effort && channelSetting.thinking_effort !== "auto") {
    effortOverride = channelSetting.thinking_effort;
  } else if (!channelSetting.thinking_effort && globalRouting.thinking_effort && globalRouting.thinking_effort !== "auto") {
    effortOverride = globalRouting.thinking_effort;
  }

  const modelsDefault = getTaskModels("NORMAL", cfg, registry);
  let modelList = [];
  let useSearch = false;
  const lowerTask = taskType.toLowerCase();

  if (explicitForced) {
    if (taskType === "SEARCH") {
      modelList = getTaskModels("SEARCH", cfg, registry);
      useSearch = true;
    } else if (taskType === "THINKING") {
      modelList = getTaskModels("THINKING", cfg, registry);
    } else if (forcedGroupName) {
      const res = resolveRoutingGroupModels(forcedGroupName, routeContext, cfg, registry);
      modelList = res.models;
      if (res.thinkingEffort && res.thinkingEffort !== "auto") effortOverride = effortOverride || res.thinkingEffort;
      useSearch = res.useSearch;
    } else if (cfg.models?.[lowerTask]) {
      modelList = resolveModelList(cfg.models[lowerTask], registry);
    }
  } else if (isPinnedModel) {
    modelList = resolveModelList([effectiveTarget], registry);
  } else {
    const groupName = effectiveMode === "group" && effectiveTarget ? effectiveTarget : "auto";
    const group = getRoutingGroup(groupName);
    let ruleIndex = null;
    const shouldClassify = Boolean(group) && (groupName === "auto" || String(group.prompt || "").trim().length > 0);
    if (shouldClassify) {
      ruleIndex = await classifyAutoRule(cleanedUserText, group, cfg);
      logger.debug(`[Router] Auto rule decision: group=${groupName}, rule=${ruleIndex ?? "(fallback by conditions)"}`);
    }
    const res = resolveRoutingGroupModels(groupName, { ...routeContext, ruleIndex }, cfg, registry);
    modelList = res.models;
    if (res.thinkingEffort && res.thinkingEffort !== "auto") effortOverride = effortOverride || res.thinkingEffort;
    useSearch = res.useSearch;
  }


  // Partition models by live rate-limit state to avoid wasting calls on cooling-down models
  const { healthy: healthyModels, limited: limitedModels } = partitionModelsByRateLimit(modelList);
  const orderedModels = healthyModels.length > 0
    ? [...healthyModels, ...limitedModels.map(l => l.model)]
    : limitedModels.map(l => l.model);

  const rateLimitNotes = [];
  if (limitedModels.length > 0 && healthyModels.length > 0) {
    const skipped = limitedModels.map(l => `\`${l.model}\` (retry <t:${Math.floor(l.retryAt / 1000)}:R>)`).join(", ");
    rateLimitNotes.push(`⚠️ Rate limit cooldown active on ${skipped}; routed to \`${healthyModels[0]}\`.`);
    logger.info(`[Router] Skipping rate-limited model(s): ${limitedModels.map(l => l.model).join(", ")} -> using ${healthyModels[0]}`);
  } else if (limitedModels.length > 0 && healthyModels.length === 0) {
    const firstRetry = Math.min(...limitedModels.map(l => l.retryAt));
    rateLimitNotes.push(`⚠️ All prioritized models are currently in rate-limit cooldown (next retry <t:${Math.floor(firstRetry / 1000)}:R>).`);
  }

  // Trigger "*Thinking..." indicator when task is [THINKING] and/or high thinking effort
  const firstModel = orderedModels[0] || "";
  const effectiveFirstEffort = getThinkingEffort(firstModel, cfg, effortOverride);
  if ((taskType === "THINKING" || effectiveFirstEffort === "high") && typeof onThinkingStart === "function") {
    await onThinkingStart({ taskType, effort: effectiveFirstEffort, models: orderedModels });
  }

  let reportedIssue = "";
  const retryDelays = [4000, 10000];

  // Log Raw AI Input before querying models
  logger.rawAI("input", "Raw AI Input", formatContentsForLog(contents));
  logger.rawAI("system", "Raw AI System Instruction", SYSTEM_PROMPT);

  const hardcodedKeys = getHardcodedApiKeys();
  const primaryProvider = hardcodedKeys.length > 0 ? getProviderForKey(hardcodedKeys[0]) : null;
  const extraHardcodedKeys = hardcodedKeys.slice(1);
  const hitRateLimitModels = [];

  if (primaryProvider) {
    for (let mIdx = 0; mIdx < orderedModels.length; mIdx++) {
      const model = orderedModels[mIdx];
      const hasMoreCandidates = mIdx < orderedModels.length - 1 || extraHardcodedKeys.length > 0 || getDonatedApiKeys().length > 0;
      const maxAttemptsForModel = hasMoreCandidates ? 1 : MAX_RETRIES + 1;

      for (let attempt = 0; attempt < maxAttemptsForModel; attempt++) {
        try {
          recordModelRequest(model);
          const config = prepareModelCall(model, cfg, SYSTEM_PROMPT, taskType, useSearch, effortOverride);
          const rawResult = await primaryProvider.generateTextWithThoughts(model, contents, config);
          recordModelSuccess(model);
          const { text: parsedText, thoughts } = parseReplyWithThoughts(rawResult, model);
          let finalReplyText = parsedText || "hmm, I got nothing 🤔";
          if (reportedIssue && cfg.show_errors_in_chat !== false) {
            finalReplyText = reportedIssue + finalReplyText;
          }

          const thinkingEffort = getThinkingEffort(model, cfg, effortOverride);
          const rateLimitNotice = rateLimitNotes.length > 0 || hitRateLimitModels.length > 0
            ? [...rateLimitNotes, ...(hitRateLimitModels.length > 0 ? [`⚠️ Hit rate limit on ${hitRateLimitModels.map(m => `\`${m}\``).join(", ")}; switched to \`${model}\`.`] : [])].join("\n")
            : null;
          return { text: finalReplyText, thoughts, model, thinkingEffort, failed: false, rateLimitNotice };
        } catch (err) {
          const limitInfo = recordModelError(model, err);
          if (limitInfo.isRateLimit) {
            if (!hitRateLimitModels.includes(model)) hitRateLimitModels.push(model);
            if (!hasMoreCandidates && attempt < maxAttemptsForModel - 1) {
              await sleep(retryDelays[attempt] || 4000);
              continue;
            }
          }
          logger.error(`[Router] ${taskType} task failed on ${model}. Error:`, err.message);
          reportedIssue += `⚠️ *(Auto-Fallback: \`${taskType}\` task failed on \`${model}\`. Switching to next model...)*\n\n`;
          break;
        }
      }
    }
  }

  if (extraHardcodedKeys.length > 0) {
    const extraResult = await tryKeyPool(extraHardcodedKeys, "Hardcoded", orderedModels, cfg, SYSTEM_PROMPT, contents, taskType, useSearch, reportedIssue, effortOverride);
    if (extraResult) return extraResult;
  }

  const donatedKeys = getDonatedApiKeys();
  if (donatedKeys.length > 0) {
    logger.log(`[Router] Primary API key failed on ${taskType}. Attempting ${taskType} fallback with ${donatedKeys.length} donated key(s)...`);
    const donatedResult = await tryKeyPool(donatedKeys, "Donated", orderedModels, cfg, SYSTEM_PROMPT, contents, taskType, useSearch, reportedIssue, effortOverride);
    if (donatedResult) return donatedResult;
  }

  if (taskType !== "NORMAL" && !isPinnedModel) {
    reportedIssue += `⚠️ *(Auto-Fallback: All \`${taskType}\` models failed. Falling back to \`NORMAL\` models...)*\n\n`;
    const { healthy: healthyDef, limited: limitedDef } = partitionModelsByRateLimit(modelsDefault);
    const orderedDefault = healthyDef.length > 0 ? healthyDef : limitedDef.map(l => l.model);

    if (primaryProvider) {
      for (const model of orderedDefault) {
        try {
          logger.debug(`[Router] Attempting ultimate fallback model: ${model}`);
          recordModelRequest(model);
          const fallbackConfig = prepareModelCall(model, cfg, SYSTEM_PROMPT, "NORMAL", false, effortOverride);
          const rawResult = await primaryProvider.generateTextWithThoughts(model, contents, fallbackConfig);
          recordModelSuccess(model);
          const { text: parsedText, thoughts } = parseReplyWithThoughts(rawResult, model);
          let finalReplyText = parsedText || "hmm, I got nothing 🤔";

          if (reportedIssue && cfg.show_errors_in_chat !== false) {
            finalReplyText = reportedIssue + finalReplyText;
          }

          const thinkingEffort = getThinkingEffort(model, cfg, effortOverride);
          return { text: finalReplyText, thoughts, model, thinkingEffort, failed: false, rateLimitNotice: rateLimitNotes.join("\n") || null };
        } catch (err) {
          const limitInfo = recordModelError(model, err);
          if (limitInfo.isRateLimit && !hitRateLimitModels.includes(model)) hitRateLimitModels.push(model);
          logger.error(`[Router] Fallback default model ${model} failed. Error:`, err.message);
          reportedIssue += `⚠️ *(Auto-Fallback: \`${model}\` failed...)*\n\n`;
        }
      }
    }

    if (extraHardcodedKeys.length > 0) {
      const extraDefaultResult = await tryKeyPool(extraHardcodedKeys, "Hardcoded", orderedDefault, cfg, SYSTEM_PROMPT, contents, "NORMAL", false, reportedIssue, effortOverride);
      if (extraDefaultResult) return extraDefaultResult;
    }

    if (donatedKeys.length > 0) {
      logger.log(`[Router] Primary API key failed on NORMAL fallback. Attempting NORMAL fallback with ${donatedKeys.length} donated key(s)...`);
      const donatedDefaultResult = await tryKeyPool(donatedKeys, "Donated", orderedDefault, cfg, SYSTEM_PROMPT, contents, "NORMAL", false, reportedIssue, effortOverride);
      if (donatedDefaultResult) return donatedDefaultResult;
    }
  }

  logger.error("[Router] FATAL: All models in all lists and donated keys exhausted.");
  const rateLimitNotice = hitRateLimitModels.length > 0 || limitedModels.length > 0
    ? `⚠️ Rate limit reached on: ${[...new Set([...hitRateLimitModels, ...limitedModels.map(l => l.model)])].map(m => `\`${m}\``).join(", ")}.`
    : (rateLimitNotes.join("\n") || null);
  const fatalMsg = (cfg.show_errors_in_chat === false)
    ? "⚠️ *[All models failed - check logs]* I had an error with all available models. Out of tokens or quota! 🤦‍♂️"
    : reportedIssue + "I had an error with all available models. Out of tokens or quota! 🤦‍♂️";
  return { text: fatalMsg, thoughts: "", model: "none", failed: true, rateLimitNotice };
}

/**
 * Sends the same prompt to multiple models in parallel for side-by-side comparison.
 * Returns an array of { model, reply, error, durationMs } objects.
 */
export async function generateComparisonReply(channelId, userText, guildId = null, guild = null) {
  const cfg = loadConfig();
  const compareModels = resolveModelList(cfg.model_compare?.models || []);

  if (compareModels.length === 0) {
    return [{ model: "none", reply: null, error: "No comparison models configured.", durationMs: 0 }];
  }

  const history = getHistory(channelId);
  const contents = buildHistoryContents(history);

  const memoryBlock = buildMemoryBlock(guildId, channelId);
  const savedImages = getSavedImagesList();
  const imagesBlock = savedImages.length > 0
    ? `\n\n--- YOUR SAVED IMAGES ---\nYou currently have these images saved in your library:\n${savedImages.map(f => `- ${f}`).join("\n")}\nYou can send them using [SEND_IMG: name].\n--- END SAVED IMAGES ---`
    : "\n\n--- YOUR SAVED IMAGES ---\nYour library is empty. You can save images using [SAVE_IMG: url | name].\n--- END SAVED IMAGES ---";
  const emojisBlock = guild ? buildGuildEmojisBlock(guild) : "";

  const SYSTEM_PROMPT = BASE_SYSTEM_PROMPT + memoryBlock + imagesBlock + emojisBlock;

  logger.log(`[Compare] Starting comparison across ${compareModels.length} models: ${compareModels.join(", ")}`);
  logger.rawAI("input", "Raw AI Input", formatContentsForLog(contents));
  logger.rawAI("system", "Raw AI System Instruction", SYSTEM_PROMPT);

  const provider = getPrimaryProvider();
  if (!provider) {
    return compareModels.map(model => ({ model, reply: null, error: "No Gemini API key configured.", durationMs: 0 }));
  }

  const promises = compareModels.map(async (model) => {
    const start = Date.now();
    try {
      const replyText = await provider.generateText(model, contents, {
        systemInstruction: SYSTEM_PROMPT,
        temperature: 0.7,
      });
      const durationMs = Date.now() - start;
      logger.debug(`[Compare] ${model} responded in ${durationMs}ms`);
      logger.rawAI("output", `Raw AI Response (${model})`, replyText);
      return { model, reply: replyText || "(empty response)", error: null, durationMs };
    } catch (err) {
      const durationMs = Date.now() - start;
      logger.error(`[Compare] ${model} failed (${durationMs}ms): ${err.message}`);
      return { model, reply: null, error: err.message, durationMs };
    }
  });

  return Promise.all(promises);
}

/**
 * Generates a one-shot AI reply from a standalone prompt (no conversation history).
 * Used for greetings, scheduled messages, etc.
 * @param {string} prompt - The prompt text
 * @param {string|null} guildId - Optional guild ID for memory context
 * @param {import("discord.js").Guild|null} guild - Optional Discord guild object
 * @param {string|null} channelId - Optional channel ID for temp memory context
 * @returns {Promise<string>} The AI reply text
 */
export async function generatePromptReply(prompt, guildId = null, guild = null, channelId = null) {
  const cfg = loadConfig();
  const modelList = getTaskModels("NORMAL", cfg);

  const memoryBlock = buildMemoryBlock(guildId, channelId);
  const emojisBlock = guild ? buildGuildEmojisBlock(guild) : "";
  const SYSTEM_PROMPT = BASE_SYSTEM_PROMPT + memoryBlock + emojisBlock;

  const contents = [{ role: "user", parts: [{ text: prompt }] }];

  logger.rawAI("input", "Raw AI Input", `[user]: ${prompt}`);
  logger.rawAI("system", "Raw AI System Instruction", SYSTEM_PROMPT);

  const hardcodedKeys = getHardcodedApiKeys();
  const primaryProvider = hardcodedKeys.length > 0 ? getProviderForKey(hardcodedKeys[0]) : null;
  const extraHardcodedKeys = hardcodedKeys.slice(1);

  // 1. Try primary key
  if (primaryProvider) {
    for (const model of modelList) {
      try {
        const replyText = await primaryProvider.generateText(model, contents, {
          systemInstruction: SYSTEM_PROMPT,
          temperature: 1.0,
        });
        if (replyText) {
          logger.rawAI("output", "Raw AI Response", replyText);
          return replyText;
        }
      } catch (err) {
        logger.warn(`[PromptReply] Model ${model} failed:`, err.message);
      }
    }
  }

  // 2. Fallback to extra hardcoded keys & donated keys
  const fallbackKeys = [...extraHardcodedKeys, ...getDonatedApiKeys()];
  if (fallbackKeys.length > 0) {
    for (let k = 0; k < fallbackKeys.length; k++) {
      const tempProvider = getProviderForKey(fallbackKeys[k]);
      if (!tempProvider) continue;
      for (const model of modelList) {
        try {
          const replyText = await tempProvider.generateText(model, contents, {
            systemInstruction: SYSTEM_PROMPT,
            temperature: 1.0,
          });
          if (replyText) {
            logger.rawAI("output", "Raw AI Response", replyText);
            return replyText;
          }
        } catch (err) {
          logger.warn(`[PromptReply] Fallback key #${k + 1} failed on ${model}:`, err.message);
        }
      }
    }
  }

  return "Welcome! 👋";
}

const summarizingChannels = new Set();
const lastTempSummaryAt = new Map();
const TEMP_SUMMARY_COOLDOWN_MS = 45 * 1000;

/**
 * Generates or refreshes a concise, strictly factual temporary memory summary for a channel
 * in the background. Safe to fire-and-forget; never throws.
 *
 * @param {string} channelId
 * @param {string|null} guildId
 * @param {{ channelName?: string, isPrivate?: boolean }} channelMeta
 * @param {{ force?: boolean }} options
 */
export async function maybeUpdateTempMemory(channelId, guildId = null, channelMeta = {}, options = {}) {
  if (!channelId) return;
  const cfg = loadConfig();
  if (cfg.temp_memory_enabled === false) return;
  if (summarizingChannels.has(channelId)) return;

  const lastRun = lastTempSummaryAt.get(channelId) || 0;
  if (!options.force && Date.now() - lastRun < TEMP_SUMMARY_COOLDOWN_MS) return;

  const history = getHistory(channelId);
  if (!history || history.length < 2) return;

  summarizingChannels.add(channelId);
  lastTempSummaryAt.set(channelId, Date.now());

  try {
    const recentEntries = history.slice(-15);
    const transcript = recentEntries
      .map(e => {
        const label = e.role === "model" ? "[Bot]" : "[Chat]";
        const clean = (e.text || "").replace(/\s+/g, " ").trim().substring(0, 300);
        return `${label} ${clean}`;
      })
      .join("\n");

    const existing = getTempMemory(channelId);
    const priorBlock = existing?.summary
      ? `Previous temp summary:\n${existing.summary}\n\n`
      : "";

    const prompt = `Summarize the ongoing Discord conversation in #${channelMeta.channelName || channelId} into a short temporary memory to ground the AI and prevent hallucinations.

${priorBlock}Recent messages:
${transcript}

Rules:
- Output ONLY 2-4 concise bullet points or sentences (max 450 characters total).
- Record ONLY concrete facts directly stated (active participants, current topic/task, decisions/claims made, open questions).
- NEVER guess, extrapolate, or invent details not explicitly in the messages.
- If the messages are just meaningless greetings/noise with no real context and there is no prior summary worth keeping, reply with exactly: NONE`;

    const registry = loadModelRegistry();
    const classifierModels = getTaskModels("CLASSIFIER", cfg, registry);
    const fallbackModels = getTaskModels("NORMAL", cfg, registry);
    const candidates = classifierModels.length > 0 ? classifierModels : fallbackModels.slice(0, 1);

    const provider = getPrimaryProvider();
    if (!provider) return;

    for (const model of candidates) {
      try {
        const reply = await provider.generateText(
          model,
          [{ role: "user", parts: [{ text: prompt }] }],
          { maxOutputTokens: 220, temperature: 0.2 }
        );
        const trimmed = (reply || "").trim();
        if (!trimmed) continue;

        if (trimmed.toUpperCase() === "NONE") {
          resetTempMemoryCounter(channelId);
        } else {
          setTempMemory(channelId, trimmed.substring(0, 500), { guildId, ...channelMeta });
        }
        break;
      } catch (err) {
        logger.debug(`[TempMemory] Auto-summary failed on ${model}:`, err.message);
      }
    }
  } catch (err) {
    logger.debug(`[TempMemory] Background summarization error for ${channelId}:`, err.message);
  } finally {
    summarizingChannels.delete(channelId);
  }
}
