import fs from "fs";
import path from "path";
import { logger } from "../utils/logger.js";
import { loadConfig, sleep } from "../utils/config.js";
import { getHistory, formatReactionsString } from "../core/history.js";
import { getSavedImagesList, getSavedImage, getImageMimeType } from "../media/images.js";
import { buildMemoryBlock, getTempMemory, setTempMemory, resetTempMemoryCounter } from "../core/memory.js";
import { buildGuildEmojisBlock } from "../core/emojis.js";
import { createGeminiProvider } from "./provider.js";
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

const ART_GEN_IMG = path.resolve("artifacts/gen_img");
const ART_GEN_VID = path.resolve("artifacts/gen_vid");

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
            const filepath = path.join(ART_GEN_IMG, filename);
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
              const filepath = path.join(ART_GEN_VID, filename);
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

/**
 * Asks the classifier (Gemini decision) to pick a rule number from a routing group.
 * Returns a 1-based rule index, or null when classification is unavailable.
 */
export async function classifyAutoRule(text, group, cfg = loadConfig()) {
  if (!group || !Array.isArray(group.rules) || group.rules.length === 0) return null;
  const provider = getPrimaryProvider();
  if (!provider) return null;

  // Use each group's own classifier models; fall back to the global default pool.
  let classifierModels = Array.isArray(group.classifierModels)
    ? resolveModelList(group.classifierModels, loadModelRegistry())
    : [];
  if (classifierModels.length === 0) {
    classifierModels = getTaskModels("NORMAL", cfg);
  }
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
 * Also returns `imageRefs` mapping short refs (`img1`, `img2`, ...) to cached image attachments
 * so the model can save chat images unambiguously via `[SAVE_IMG: img1 | name]`.
 * @param {Array} history
 * @returns {{ contents: Array<{ role: string, parts: Array }>, imageRefs: Array<{ id: string, filepath: string, filename: string, mimeType: string }> }}
 */
function buildHistoryContents(history) {
  const imageRefs = [];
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
            const isImage = typeof att.mimeType === "string" && att.mimeType.startsWith("image/");
            const displayName = att.filename || path.basename(att.filepath);
            if (isImage) {
              const id = `img${imageRefs.length + 1}`;
              imageRefs.push({ id, filepath: att.filepath, filename: displayName, mimeType: att.mimeType });
              parts.push({ text: `[File attached: ${displayName} (ref: ${id})]` });
            } else {
              parts.push({ text: `[File attached: ${displayName}]` });
            }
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
  return { contents, imageRefs };
}

function buildSavedImagesBlock() {
  const savedImages = getSavedImagesList();
  const listSection = savedImages.length > 0
    ? `You currently have these images saved in your library:\n${savedImages.map(f => `- ${f}`).join("\n")}`
    : "Your library is currently empty.";
  return `\n\n--- YOUR SAVED IMAGES ---\n${listSection}\n- Save an image from chat or URL: [SAVE_IMG: ref_or_url | custom_name] (ref can be e.g. img1, filename, latest, or an https:// URL)\n- View saved image(s) with vision before replying: [VIEW_IMG: name] (repeat tag to inspect multiple)\n- Send saved image(s): [SEND_IMG: name] (repeat tag to send multiple at once)\n--- END SAVED IMAGES ---`;
}

function extractViewImgRequests(text) {
  const requests = [];
  const seen = new Set();
  const regex = /\[VIEW_IMG:\s*([^\]]+)\]/gi;
  let match;
  while ((match = regex.exec(text || "")) !== null) {
    const raw = match[1].trim();
    if (!raw) continue;
    const direct = getSavedImage(raw);
    const items = direct
      ? [raw]
      : raw.split(/[,|]/).map(s => s.trim()).filter(Boolean);
    for (const item of items) {
      const key = item.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        requests.push(item);
      }
    }
  }
  return requests;
}

const MAX_VIEW_ROUNDS = 2;
const MAX_VIEW_IMAGES_PER_ROUND = 6;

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
  const { contents, imageRefs } = buildHistoryContents(history);

  const memoryBlock = buildMemoryBlock(guildId, channelId);
  const imagesBlock = buildSavedImagesBlock();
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
      if (["default", "search", "thinking", "live", "voice", "image_gen", "video_gen"].includes(catName)) continue;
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
    } else if (registry[lowerTask]) {
      modelList = resolveModelList([lowerTask], registry);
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
  const donatedKeys = getDonatedApiKeys();
  const hitRateLimitModels = [];

  async function runModelTurn(turnContents, turnModels, turnEffortOverride) {
    if (primaryProvider) {
      for (let mIdx = 0; mIdx < turnModels.length; mIdx++) {
        const model = turnModels[mIdx];
        const hasMoreCandidates = mIdx < turnModels.length - 1 || extraHardcodedKeys.length > 0 || donatedKeys.length > 0;
        const maxAttemptsForModel = hasMoreCandidates ? 1 : MAX_RETRIES + 1;

        for (let attempt = 0; attempt < maxAttemptsForModel; attempt++) {
          try {
            recordModelRequest(model);
            const config = prepareModelCall(model, cfg, SYSTEM_PROMPT, taskType, useSearch, turnEffortOverride);
            const rawResult = await primaryProvider.generateTextWithThoughts(model, turnContents, config);
            recordModelSuccess(model);
            const { text: parsedText, thoughts } = parseReplyWithThoughts(rawResult, model);
            let finalReplyText = parsedText || "hmm, I got nothing 🤔";
            if (reportedIssue && cfg.show_errors_in_chat !== false) {
              finalReplyText = reportedIssue + finalReplyText;
            }

            const thinkingEffort = getThinkingEffort(model, cfg, turnEffortOverride);
            const rateLimitNotice = rateLimitNotes.length > 0 || hitRateLimitModels.length > 0
              ? [...rateLimitNotes, ...(hitRateLimitModels.length > 0 ? [`⚠️ Hit rate limit on ${hitRateLimitModels.map(m => `\`${m}\``).join(", ")}; switched to \`${model}\`.`] : [])].join("\n")
              : null;
            return { text: finalReplyText, thoughts, model, thinkingEffort, failed: false, rateLimitNotice, imageRefs };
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
      const extraResult = await tryKeyPool(extraHardcodedKeys, "Hardcoded", turnModels, cfg, SYSTEM_PROMPT, turnContents, taskType, useSearch, reportedIssue, turnEffortOverride);
      if (extraResult) return { ...extraResult, imageRefs };
    }

    if (donatedKeys.length > 0) {
      logger.log(`[Router] Primary API key failed on ${taskType}. Attempting ${taskType} fallback with ${donatedKeys.length} donated key(s)...`);
      const donatedResult = await tryKeyPool(donatedKeys, "Donated", turnModels, cfg, SYSTEM_PROMPT, turnContents, taskType, useSearch, reportedIssue, turnEffortOverride);
      if (donatedResult) return { ...donatedResult, imageRefs };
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
            const fallbackConfig = prepareModelCall(model, cfg, SYSTEM_PROMPT, "NORMAL", false, turnEffortOverride);
            const rawResult = await primaryProvider.generateTextWithThoughts(model, turnContents, fallbackConfig);
            recordModelSuccess(model);
            const { text: parsedText, thoughts } = parseReplyWithThoughts(rawResult, model);
            let finalReplyText = parsedText || "hmm, I got nothing 🤔";

            if (reportedIssue && cfg.show_errors_in_chat !== false) {
              finalReplyText = reportedIssue + finalReplyText;
            }

            const thinkingEffort = getThinkingEffort(model, cfg, turnEffortOverride);
            return { text: finalReplyText, thoughts, model, thinkingEffort, failed: false, rateLimitNotice: rateLimitNotes.join("\n") || null, imageRefs };
          } catch (err) {
            const limitInfo = recordModelError(model, err);
            if (limitInfo.isRateLimit && !hitRateLimitModels.includes(model)) hitRateLimitModels.push(model);
            logger.error(`[Router] Fallback default model ${model} failed. Error:`, err.message);
            reportedIssue += `⚠️ *(Auto-Fallback: \`${model}\` failed...)*\n\n`;
          }
        }
      }

      if (extraHardcodedKeys.length > 0) {
        const extraDefaultResult = await tryKeyPool(extraHardcodedKeys, "Hardcoded", orderedDefault, cfg, SYSTEM_PROMPT, turnContents, "NORMAL", false, reportedIssue, turnEffortOverride);
        if (extraDefaultResult) return { ...extraDefaultResult, imageRefs };
      }

      if (donatedKeys.length > 0) {
        logger.log(`[Router] Primary API key failed on NORMAL fallback. Attempting NORMAL fallback with ${donatedKeys.length} donated key(s)...`);
        const donatedDefaultResult = await tryKeyPool(donatedKeys, "Donated", orderedDefault, cfg, SYSTEM_PROMPT, turnContents, "NORMAL", false, reportedIssue, turnEffortOverride);
        if (donatedDefaultResult) return { ...donatedDefaultResult, imageRefs };
      }
    }

    return null;
  }

  let activeContents = [...contents];
  let activeModels = orderedModels;
  let activeEffort = effortOverride;
  let lastResult = null;
  const viewedFiles = new Set();

  for (let round = 0; round <= MAX_VIEW_ROUNDS; round++) {
    reportedIssue = "";
    const result = await runModelTurn(activeContents, activeModels, activeEffort);
    if (!result) {
      if (lastResult) {
        // Vision follow-up failed; strip any [VIEW_IMG] tags from prior text or fail cleanly
        return {
          ...lastResult,
          text: String(lastResult.text || "").replace(/\[VIEW_IMG:\s*[^\]]+\]/gi, "").trim() || "⚠️ *Couldn't load the saved image(s) for viewing.*",
          imageRefs,
        };
      }
      break;
    }

    lastResult = result;
    const requested = extractViewImgRequests(result.text);
    if (requested.length === 0 || round === MAX_VIEW_ROUNDS) {
      const cleaned = String(result.text || "").replace(/\[VIEW_IMG:\s*[^\]]+\]/gi, "").trim();
      return { ...result, text: cleaned || "hmm, I got nothing 🤔", imageRefs };
    }

    const followUpParts = [];
    const loadedNames = [];
    const missingNames = [];
    const limitedRequests = requested.slice(0, MAX_VIEW_IMAGES_PER_ROUND);

    for (const name of limitedRequests) {
      const imgPath = getSavedImage(name);
      if (!imgPath || !fs.existsSync(imgPath)) {
        missingNames.push(name);
        continue;
      }
      const base = path.basename(imgPath);
      if (viewedFiles.has(imgPath)) {
        followUpParts.push({ text: `[Saved image "${base}" was already shown above.]` });
        continue;
      }
      try {
        const buffer = fs.readFileSync(imgPath);
        const mimeType = getImageMimeType(imgPath);
        followUpParts.push({ text: `[Viewing saved image: ${base}]` });
        followUpParts.push({ inlineData: { data: buffer.toString("base64"), mimeType } });
        viewedFiles.add(imgPath);
        loadedNames.push(base);
      } catch (err) {
        logger.warn(`[ViewImg] Failed to read saved image ${base}:`, err.message);
        missingNames.push(name);
      }
    }

    if (missingNames.length > 0) {
      const available = getSavedImagesList();
      followUpParts.push({
        text: `[Could not find/read saved image(s): ${missingNames.join(", ")}. Available library files: ${available.length > 0 ? available.join(", ") : "(empty)"}.]`,
      });
    }

    if (requested.length > MAX_VIEW_IMAGES_PER_ROUND) {
      followUpParts.push({
        text: `[Note: Only the first ${MAX_VIEW_IMAGES_PER_ROUND} images were loaded in this round.]`,
      });
    }

    followUpParts.push({
      text: `[System: Now use what you see above to answer the user's latest message naturally. Do NOT repeat [VIEW_IMG] for images already shown. You can send images using [SEND_IMG: filename] (repeat tag for multiple).]`,
    });

    logger.log(`[ViewImg] Round ${round + 1}/${MAX_VIEW_ROUNDS}: loaded ${loadedNames.length} image(s) (${loadedNames.join(", ") || "none"})${missingNames.length ? `; missing: ${missingNames.join(", ")}` : ""}`);

    activeContents = [
      ...activeContents,
      { role: "model", parts: [{ text: result.text }] },
      { role: "user", parts: followUpParts },
    ];

    // If routing originally had no attachments and picked a rule requiring hasAttachments: false,
    // re-resolve with hasAttachments: true so vision-capable models are selected.
    if (!routeContext.hasAttachments && !isPinnedModel && !explicitForced && loadedNames.length > 0) {
      const groupName = effectiveMode === "group" && effectiveTarget ? effectiveTarget : "auto";
      const visionRes = resolveRoutingGroupModels(groupName, { ...routeContext, hasAttachments: true }, cfg, registry);
      if (visionRes.models.length > 0) {
        const { healthy: vh, limited: vl } = partitionModelsByRateLimit(visionRes.models);
        activeModels = vh.length > 0 ? [...vh, ...vl.map(l => l.model)] : vl.map(l => l.model);
        if (visionRes.thinkingEffort && visionRes.thinkingEffort !== "auto") {
          activeEffort = activeEffort || visionRes.thinkingEffort;
        }
      }
    }
  }

  logger.error("[Router] FATAL: All models in all lists and donated keys exhausted.");
  const rateLimitNotice = hitRateLimitModels.length > 0 || limitedModels.length > 0
    ? `⚠️ Rate limit reached on: ${[...new Set([...hitRateLimitModels, ...limitedModels.map(l => l.model)])].map(m => `\`${m}\``).join(", ")}.`
    : (rateLimitNotes.join("\n") || null);
  const fatalMsg = (cfg.show_errors_in_chat === false)
    ? "⚠️ *[All models failed - check logs]* I had an error with all available models. Out of tokens or quota! 🤦‍♂️"
    : reportedIssue + "I had an error with all available models. Out of tokens or quota! 🤦‍♂️";
  return { text: fatalMsg, thoughts: "", model: "none", failed: true, rateLimitNotice, imageRefs };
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
  const { contents } = buildHistoryContents(history);

  const memoryBlock = buildMemoryBlock(guildId, channelId);
  const imagesBlock = buildSavedImagesBlock();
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
    const candidates = getTaskModels("NORMAL", cfg, registry).slice(0, 2);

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
