import "dotenv/config";
import { Client, GatewayIntentBits, Partials, ActivityType, REST, Routes, SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, MessageFlags, AttachmentBuilder, Collection, ApplicationIntegrationType, InteractionContextType, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle } from "discord.js";
import fs from "fs";
import path from "path";
import { joinAndStartLive, leaveLive } from "./voice.js";

// -- New Modular Imports --
import {
  logger,
  LOG_CATEGORIES,
  loadLoggingConfig,
} from "./utils/logger.js";
import { loadConfig } from "./utils/config.js";
import {
  getGuildMemories,
  setGuildMemories,
  getUniversalMemories,
  setUniversalMemories,
  processMemoryTags,
  getTempMemory,
  getGuildTempMemories,
  clearTempMemory,
  clearGuildTempMemories,
  clearAllTempMemories,
  noteTempMemoryMessage
} from "./core/memory.js";
import { resolveGuildEmojis, resolveReactEmoji } from "./core/emojis.js";
import { shouldRespond, recordBotReply } from "./core/trigger.js";
import {
  pushHistory,
  clearHistory,
  updateHistoryReactions,
  getHistory,
  ensureChannelHistoryFetched,
  formatUserMessageText,
  extractMessageReactions,
  cleanMessageContent
} from "./core/history.js";
import { cacheAttachments } from "./media/attachments.js";
import { getSavedImagesList, getSavedImage, downloadImageToLib, saveChatImageToLib, searchGoogleImage } from "./media/images.js";
import { generateImage, generateVideo, generateReply, generateComparisonReply, generatePromptReply, resolveShowThinkingMode, maybeUpdateTempMemory } from "./ai/router.js";
import { setLatestFeedback, updateFeedbackScoreFromMessage, clearFeedback } from "./core/feedback.js";
import { addKey, removeKey, getHardcodedApiKeys } from "./core/keys.js";
import { isChannelDisabled } from "./core/channel_control.js";
import { loadModelRegistry, resolveModelList, getAvailableModels } from "./ai/models.js";
import { getRateLimitSnapshot, probeModelsAvailability } from "./ai/rate_limits.js";
import { getChannelSetting,
  setChannelSetting,
  resetChannelSetting,
  getRoutingGroups,
  getGlobalRouting,
  setGlobalRouting,
  resetGlobalRouting,
  resolveRoutingGroupModels,
} from "./core/routing.js";
import { isAdminUser } from "./core/config_schema.js";
import { startWebServer, getWebDashboardUrl } from "./web/server.js";
import { getAuthCapabilities } from "./web/auth.js";
import { startAllScheduledTasks, scheduleDailyTask, scheduleRandomTask } from "./core/scheduler.js";

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
if (!DISCORD_TOKEN) throw new Error("Missing DISCORD_TOKEN in .env");
if (getHardcodedApiKeys().length === 0) {
  logger.warn("[Startup] No primary GEMINI_API_KEY configured. Add a key in the Admin Web Dashboard.");
}

// ── Lib Directory Setup ─────────────────────────────────────────────────────
const ART_IMG = path.resolve("artifacts/img");
const ART_GEN_IMG = path.resolve("artifacts/gen_img");
const ART_GEN_VID = path.resolve("artifacts/gen_vid");
const ART_CACHE = path.resolve("artifacts/cache");
const ART_CUSTOM_IMG = path.resolve("artifacts/custom_img");
fs.mkdirSync(ART_IMG, { recursive: true });
fs.mkdirSync(ART_GEN_IMG, { recursive: true });
fs.mkdirSync(ART_GEN_VID, { recursive: true });
fs.mkdirSync(ART_CACHE, { recursive: true });
fs.mkdirSync(ART_CUSTOM_IMG, { recursive: true });

// ── Discord Bot ─────────────────────────────────────────────────────────────

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildExpressions,
  ],
  partials: [
    Partials.Message,
    Partials.Channel,
    Partials.Reaction,
  ],
});

// ── Slash Commands Registration ─────────────────────────────────────────────

const commands = [
  new SlashCommandBuilder()
    .setName("join")
    .setDescription("Join your current voice channel and start Gemini Live"),
  new SlashCommandBuilder()
    .setName("leave")
    .setDescription("Leave the voice channel"),
  new SlashCommandBuilder()
    .setName("clear")
    .setDescription("Clear the bot's history and temp memory for this channel"),
  new SlashCommandBuilder()
    .setName("ping")
    .setDescription("Check if the bot is alive"),
  new SlashCommandBuilder()
    .setName("echo")
    .setDescription("Echo text back safely without mentions")
    .addStringOption(option =>
      option.setName("text")
        .setDescription("Text to echo")
        .setRequired(true)
        .setMaxLength(2000)),
  new SlashCommandBuilder()
    .setName("channel_setting")
    .setDescription("Change model/routing settings for this channel")
    .addSubcommand(sub =>
      sub.setName("set")
        .setDescription("Set this channel's routing and thinking effort")
        .addStringOption(option => option.setName("mode").setDescription("Routing mode").setRequired(true).addChoices(
          { name: "default (use global config)", value: "default" },
          { name: "auto (AI chooses group/task/effort)", value: "auto" },
          { name: "model (pin a model or series)", value: "model" },
          { name: "group (use a routing group)", value: "group" }
        ))
        .addStringOption(option => option.setName("target").setDescription("Model ID/series or routing group").setRequired(false))
        .addStringOption(option => option.setName("thinking_effort").setDescription("Thinking effort override").setRequired(false).addChoices(
          { name: "auto", value: "auto" },
          { name: "low", value: "low" },
          { name: "medium", value: "medium" },
          { name: "high", value: "high" },
          { name: "default/global", value: "default" }
        )))
    .addSubcommand(sub => sub.setName("check").setDescription("Check this channel's routing settings"))
    .addSubcommand(sub => sub.setName("reset").setDescription("Reset this channel to global routing settings")),
  new SlashCommandBuilder()
    .setName("channel_reset")
    .setDescription("Reset this channel's model/routing and thinking effort to default (global) settings"),
  new SlashCommandBuilder()
    .setName("global_setting")
    .setDescription("[Admin] Set the global default model or routing group")
    .addSubcommand(sub =>
      sub.setName("set")
        .setDescription("Set global default model/routing group and thinking effort")
        .addStringOption(option => option.setName("mode").setDescription("Routing mode").setRequired(true).addChoices(
          { name: "auto (Auto routing group)", value: "auto" },
          { name: "group (a routing group)", value: "group" },
          { name: "model (a specific model)", value: "model" }
        ))
        .addStringOption(option => option.setName("target").setDescription("Routing group or model ID").setRequired(false).setAutocomplete(true))
        .addStringOption(option => option.setName("thinking_effort").setDescription("Global thinking effort override").setRequired(false).addChoices(
          { name: "auto", value: "auto" },
          { name: "low", value: "low" },
          { name: "medium", value: "medium" },
          { name: "high", value: "high" },
          { name: "default (use route/model effort)", value: "default" }
        )))
    .addSubcommand(sub => sub.setName("check").setDescription("Show the global routing setting"))
    .addSubcommand(sub => sub.setName("reset").setDescription("Reset global routing to the Auto group")),
  new SlashCommandBuilder()
    .setName("routing_check")
    .setDescription("Check routing groups and model rate-limit status")
    .addStringOption(option => option.setName("group").setDescription("Optional routing group name").setRequired(false))
    .addBooleanOption(option => option.setName("probe").setDescription("Run low-cost countTokens availability probe").setRequired(false)),
  new SlashCommandBuilder()
    .setName("chat")
    .setDescription("Chat with the bot (works even in servers where the bot isn't present)")
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall)
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel)
    .addStringOption(option =>
      option.setName("message")
        .setDescription("Your message to the bot")
        .setRequired(true)
    )
    .addAttachmentOption(option =>
      option.setName("attachment")
        .setDescription("Optional image, audio, video, or text/code file")
        .setRequired(false)
    )
    .addBooleanOption(option =>
      option.setName("ephemeral")
        .setDescription("Only show the response to you (default: false)")
        .setRequired(false)
    ),
  new SlashCommandBuilder()
    .setName("memories")
    .setDescription("View the bot's saved permanent and temporary memories")
    .addStringOption(option =>
      option.setName("scope")
        .setDescription("Which memories to view")
        .setRequired(false)
        .addChoices(
          { name: "all (permanent + temp)", value: "all" },
          { name: "permanent (universal + server)", value: "permanent" },
          { name: "universal (permanent facts & skills)", value: "universal" },
          { name: "server (permanent context & lore)", value: "server" },
          { name: "temp (current convo & cross-channel)", value: "temp" }
        )
    ),
  new SlashCommandBuilder()
    .setName("reset_memory")
    .setDescription("[Admin] Erase AI permanent or temporary memories")
    .addStringOption(option =>
      option.setName("scope")
        .setDescription("Which memories to erase")
        .setRequired(false)
        .addChoices(
          { name: "server (permanent server memories)", value: "server" },
          { name: "universal (permanent global facts & skills)", value: "universal" },
          { name: "temp (temp memory for this channel)", value: "temp" },
          { name: "temp_server (all temp memories in this server)", value: "temp_server" },
          { name: "all (all permanent & temp memories)", value: "all" }
        )
    ),
  new SlashCommandBuilder()
    .setName("pause_ai")
    .setDescription("[Admin] Pause or unpause the AI from responding in text channels"),
  new SlashCommandBuilder()
    .setName("pause_temp")
    .setDescription("[Admin] Temporarily pause the AI for a specific duration")
    .addStringOption(option =>
      option.setName("time")
        .setDescription("Duration (e.g. 30s, 10m, 2h, 1d, 1h30m; plain number = minutes)")
        .setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName("unpause_temp")
    .setDescription("[Admin] Cancel an active temporary AI pause"),
  new SlashCommandBuilder()
    .setName("admin_web")
    .setDescription("[Admin] Open the Admin Web Dashboard"),
  new SlashCommandBuilder()
    .setName("kick")
    .setDescription("Kick a user from the server")
    .addUserOption(option => option.setName('target').setDescription('The user to kick').setRequired(true))
    .addStringOption(option => option.setName('reason').setDescription('The reason for kicking'))
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers),
  new SlashCommandBuilder()
    .setName("ban")
    .setDescription("Ban a user from the server")
    .addUserOption(option => option.setName('target').setDescription('The user to ban').setRequired(true))
    .addStringOption(option => option.setName('reason').setDescription('The reason for banning'))
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),
  new SlashCommandBuilder()
    .setName("timeout")
    .setDescription("Timeout a user")
    .addUserOption(option => option.setName('target').setDescription('The user to timeout').setRequired(true))
    .addIntegerOption(option => option.setName('duration').setDescription('Duration in minutes').setRequired(true))
    .addStringOption(option => option.setName('reason').setDescription('The reason for timeout'))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),
  new SlashCommandBuilder()
    .setName("unban")
    .setDescription("Unban a user from the server")
    .addStringOption(option => option.setName('userid').setDescription('The ID of the user to unban').setRequired(true))
    .addStringOption(option => option.setName('reason').setDescription('The reason for unbanning'))
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers),
  new SlashCommandBuilder()
    .setName("purge")
    .setDescription("Bulk delete messages")
    .addIntegerOption(option => option.setName('amount').setDescription('Number of messages to delete (1-100)').setRequired(true).setMinValue(1).setMaxValue(100))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),
  new SlashCommandBuilder()
    .setName("add_image")
    .setDescription("[Admin] Add an image to the bot's library via URL or attachment")
    .addStringOption(option => option.setName('name').setDescription('Custom name for the image').setRequired(true))
    .addStringOption(option => option.setName('url').setDescription('Direct URL to the image').setRequired(false))
    .addAttachmentOption(option => option.setName('file').setDescription('Image file upload').setRequired(false)),

  new SlashCommandBuilder()
    .setName("add_custom_img")
    .setDescription("Add an image to the bot's library (rate-limited)")
    .addStringOption(option => option.setName('name').setDescription('Custom name for the image').setRequired(true))
    .addStringOption(option => option.setName('url').setDescription('Direct URL to the image').setRequired(false))
    .addAttachmentOption(option => option.setName('file').setDescription('Image file upload').setRequired(false)),
  new SlashCommandBuilder()
    .setName("logs")
    .setDescription("[Admin] Fetch the latest bot log entries")
    .addIntegerOption(option => option.setName('lines').setDescription('Number of lines to fetch (default 50, max 200)').setRequired(false).setMinValue(1).setMaxValue(200))
    .addStringOption(option =>
      option.setName('level')
        .setDescription('Filter by log level (optional)')
        .setRequired(false)
        .addChoices(
          { name: 'debug', value: 'DEBUG' },
          { name: 'info', value: 'INFO' },
          { name: 'warn', value: 'WARN' },
          { name: 'error', value: 'ERROR' }
        ))
    .addStringOption(option =>
      option.setName('category')
        .setDescription('Filter by log category (optional)')
        .setRequired(false)
        .addChoices(...LOG_CATEGORIES.map(c => ({ name: c, value: c }))))
    .addStringOption(option => option.setName('search').setDescription('Filter lines containing text (optional)').setRequired(false)),
  new SlashCommandBuilder()
    .setName("donate_key")
    .setDescription("Donate your Gemini API key to help the bot when rate limits hit")
    .addStringOption(option =>
      option.setName('key')
        .setDescription('Your Gemini API key')
        .setRequired(true)),
  new SlashCommandBuilder()
    .setName("remove_key")
    .setDescription("Remove your previously donated Gemini API key"),
].map((cmd) => cmd.toJSON());

async function registerCommands() {
  const rest = new REST().setToken(DISCORD_TOKEN);
  try {
    await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
    logger.log("✅ Slash commands synced");
  } catch (err) {
    logger.error("Failed to sync slash commands:", err);
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function cleanContent(message) {
  return cleanMessageContent(message.content, client.user.id) || "hey";
}

function getChannelMeta(channel, guild, guildId = null) {
  let isPrivate = false;
  if (guild && channel?.permissionsFor && guild.roles?.everyone) {
    isPrivate = !channel.permissionsFor(guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel);
  }
  const resolvedGuildId = guild?.id || guildId || null;
  return {
    guildId: resolvedGuildId,
    channelName: channel?.name || (resolvedGuildId ? `channel-${channel?.id || "unknown"}` : "dm"),
    isPrivate,
  };
}

const TEMP_MEMORY_SUMMARY_INTERVAL = 8;

// ── Rate Limiting for /add_custom_img ───────────────────────────────────────
const IMG_RATE_LIMIT = 3;          // max images per window
const IMG_RATE_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const IMG_MAX_SIZE = 8 * 1024 * 1024;      // 8MB
const userImgRateMap = new Map(); // userId -> [timestamps]

function checkImgRateLimit(userId) {
  const now = Date.now();
  const timestamps = userImgRateMap.get(userId) || [];
  const valid = timestamps.filter(t => now - t < IMG_RATE_WINDOW_MS);
  userImgRateMap.set(userId, valid);
  if (valid.length >= IMG_RATE_LIMIT) {
    const oldest = valid[0];
    const resetIn = Math.ceil((oldest + IMG_RATE_WINDOW_MS - now) / 60000);
    return { allowed: false, resetIn };
  }
  return { allowed: true };
}

function recordImgUpload(userId) {
  const timestamps = userImgRateMap.get(userId) || [];
  timestamps.push(Date.now());
  userImgRateMap.set(userId, timestamps);
}

// ── Smart Text Splitter ─────────────────────────────────────────────────────
function smartSplit(text, maxLength) {
  if (text.length <= maxLength) return [text];

  const chunks = [];
  let currentText = text;

  while (currentText.length > maxLength) {
    let splitPos = -1;

    // 1. Try to split by paragraph (\n\n)
    let pMatch = [...currentText.substring(0, maxLength).matchAll(/\n\n/g)];
    if (pMatch.length > 0) splitPos = pMatch[pMatch.length - 1].index;

    // 2. Try single newline
    if (splitPos === -1) {
      let nMatch = [...currentText.substring(0, maxLength).matchAll(/\n/g)];
      if (nMatch.length > 0) splitPos = nMatch[nMatch.length - 1].index;
    }

    // 3. Try sentence boundary (. ! ?)
    if (splitPos === -1) {
      let sMatch = [...currentText.substring(0, maxLength).matchAll(/([.!?])\s/g)];
      if (sMatch.length > 0) splitPos = sMatch[sMatch.length - 1].index + 1;
    }

    // 4. Try word boundary (space)
    if (splitPos === -1) {
      splitPos = currentText.substring(0, maxLength).lastIndexOf(" ");
    }

    // 5. Hard split if no good boundary found
    if (splitPos === -1 || splitPos === 0) {
      splitPos = maxLength;
    }

    chunks.push(currentText.substring(0, splitPos).trim());
    currentText = currentText.substring(splitPos).trim();
  }

  if (currentText.length > 0) {
    chunks.push(currentText);
  }

  return chunks;
}

// ── Events ──────────────────────────────────────────────────────────────────

// ── Scheduled Messages Sender ───────────────────────────────────────────────

async function sendScheduledMessage(channelId, guildId, prompt) {
  try {
    if (isChannelDisabled(channelId)) {
      logger.debug(`[Scheduler] Skipping scheduled message in disabled channel ${channelId}`);
      return;
    }
    const channel = await client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased()) return;
    const reply = await generatePromptReply(prompt, guildId, channel.guild || null, channelId);
    if (reply && !reply.includes("[IGNORE]")) {
      const chunks = smartSplit(reply, 2000);
      for (const chunk of chunks) {
        await channel.send({ content: chunk, allowedMentions: { parse: ['users', 'roles'] } });
      }
      logger.log(`[Scheduler] Sent scheduled message in ${channelId}`);
    }
  } catch (err) {
    logger.error(`[Scheduler] Failed to send to ${channelId}:`, err.message);
  }
}

client.once("ready", async () => {
  logger.log(`[Startup] 🤖 Logged in as ${client.user.tag} across ${client.guilds.cache.size} server(s)`);
  client.user.setActivity("Brainrot AI slop ✨", { type: ActivityType.Playing });
  await registerCommands();

  // Pre-fetch custom emojis for all connected guilds
  for (const guild of client.guilds.cache.values()) {
    try {
      await guild.emojis.fetch();
    } catch (err) {
      logger.warn(`[Emojis] Failed to fetch emojis for guild ${guild.name}:`, err.message);
    }
  }

  // Start all enabled scheduled tasks
  startAllScheduledTasks(sendScheduledMessage);
});

// ── Greet New Members ───────────────────────────────────────────────────────

client.on("guildMemberAdd", async (member) => {
  const cfg = loadConfig();
  if (cfg.greet_new_members === false) return;

  // 1. Check configured greet channel
  let channel = null;
  if (cfg.greet_channel_id) {
    channel = member.guild.channels.cache.get(cfg.greet_channel_id) || await client.channels.fetch(cfg.greet_channel_id).catch(() => null);
  }
  // 2. Fall back to system channel
  if (!channel && member.guild.systemChannel) {
    channel = member.guild.systemChannel;
  }
  // 3. Fall back to first available text channel where bot can send messages
  if (!channel) {
    const me = member.guild.members.me || client.user.id;
    channel = member.guild.channels.cache.find(ch =>
      ch.isTextBased() &&
      ch.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages)
    );
  }
  if (!channel) return;

  // Skip if channel is disabled
  if (isChannelDisabled(channel.id, cfg)) return;

  try {
    const prompt = `A new member just joined the Discord server! Their name is "${member.displayName}" (username: ${member.user.username}, ID: ${member.id}). The server name is "${member.guild.name}". Write a short, warm, and fun welcome greeting for them. Keep it casual and friendly, 1-3 sentences max. Don't use any control tags.`;
    const greeting = await generatePromptReply(prompt, member.guild.id, member.guild, channel.id);
    if (greeting) {
      await channel.send({ content: greeting, allowedMentions: { parse: ['users'] } });
      logger.log(`[Greet] Welcomed ${member.user.username} in ${member.guild.name}`);
    }
  } catch (err) {
    logger.error(`[Greet] Failed to greet ${member.user.username}:`, err.message);
  }
});

let isAIPaused = false;
let tempPauseUntil = null;
let tempPauseTimer = null;
let tempPauseMeta = null;

function clearTempPause(reason = null) {
  if (tempPauseTimer) {
    clearTimeout(tempPauseTimer);
    tempPauseTimer = null;
  }
  tempPauseUntil = null;

  const meta = tempPauseMeta;
  tempPauseMeta = null;

  if (reason && meta) {
    const text = reason === "cancelled"
      ? `▶️ Temporary AI pause (**${meta.timeInput}**) was cancelled. AI has **resumed**.`
      : `▶️ Temporary AI pause (**${meta.timeInput}**) has ended. AI has **resumed**.`;

    if (meta.replyMsg?.editable) {
      meta.replyMsg.edit({ content: text }).catch(() => {});
    } else {
      meta.interaction.editReply({ content: text }).catch(() => {});
    }
  }
}

function isCurrentlyPaused() {
  if (isAIPaused) return true;
  if (tempPauseUntil && Date.now() < tempPauseUntil) return true;
  if (tempPauseUntil && Date.now() >= tempPauseUntil) {
    clearTempPause("expired");
  }
  return false;
}

/**
 * Parses a duration string like "30s", "10m", "2h", "1d", "1h30m", or a plain number (minutes) into milliseconds.
 * Returns null if invalid or <= 0.
 */
function parsePauseDuration(input) {
  const raw = (input || "").trim().toLowerCase();
  if (!raw) return null;

  if (/^\d+(\.\d+)?$/.test(raw)) {
    const mins = parseFloat(raw);
    return mins > 0 ? Math.round(mins * 60 * 1000) : null;
  }

  const unitMs = {
    s: 1000,
    sec: 1000,
    secs: 1000,
    m: 60 * 1000,
    min: 60 * 1000,
    mins: 60 * 1000,
    h: 60 * 60 * 1000,
    hr: 60 * 60 * 1000,
    hrs: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };

  const tokenRegex = /(\d+(?:\.\d+)?)\s*(secs?|s|mins?|m|hrs?|h|d)\b/g;
  let totalMs = 0;
  let match;
  while ((match = tokenRegex.exec(raw)) !== null) {
    const value = parseFloat(match[1]);
    const unit = match[2];
    totalMs += value * unitMs[unit];
  }

  const leftover = raw.replace(/(\d+(?:\.\d+)?)\s*(secs?|s|mins?|m|hrs?|h|d)\b/g, "").trim();
  if (leftover.length > 0 || totalMs <= 0) return null;

  return Math.round(totalMs);
}

/**
 * Generates an AI response, processes control/media/memory tags, and sends it via the provided callbacks.
 * Shared between messageCreate and the /chat slash command.
 */
async function processAndSendAIResponse({
  channelId,
  guildId,
  guild,
  channelMeta,
  userText,
  userName,
  cfg,
  sendFirst,
  sendFollowUp,
  onTyping = null,
  onReact = null,
  onIgnore = null,
  allowFeedbackReactions = true,
  components = null,
  displayPrefix = "",
  onThinkingStart = null,
  onThinkingComplete = null,
  onThinkingFailed = null,
}) {
  let thinkingStatusActive = false;

  async function finishThinkingStatus(payload) {
    if (thinkingStatusActive && onThinkingComplete) {
      thinkingStatusActive = false;
      await onThinkingComplete(payload);
      return null;
    }
    return await sendFirst(payload);
  }

  // ── Model Comparison Mode ───────────────────────────────────────────
  if (cfg.model_compare?.enabled && cfg.model_compare?.models?.length > 0) {
    logger.log(`[Compare] Comparison mode active — querying ${cfg.model_compare.models.length} models`);

    const results = await generateComparisonReply(
      channelId,
      userText,
      guildId,
      guild
    );

    const colors = [0x5865F2, 0x57F287, 0xFEE75C, 0xED4245, 0xEB459E, 0x3498DB, 0xE67E22, 0x9B59B6, 0x1ABC9C, 0xE91E63];

    const embeds = results.map((r, i) => {
      const embed = new EmbedBuilder()
        .setColor(colors[i % colors.length])
        .setAuthor({ name: `Model ${i + 1}` })
        .setTitle(`\`${r.model}\``);

      if (r.error) {
        embed.setDescription(`❌ **Error:** ${r.error.substring(0, 4000)}`);
      } else {
        embed.setDescription(r.reply.substring(0, 4096));
      }

      embed.setFooter({ text: `⏱ ${r.durationMs}ms` });
      return embed;
    });

    const replyOpts = { allowedMentions: { repliedUser: false, parse: ['users', 'roles'] } };
    const totalBatches = Math.ceil(embeds.length / 10);
    for (let i = 0; i < embeds.length; i += 10) {
      const batch = embeds.slice(i, i + 10);
      const isLast = (i / 10) === totalBatches - 1;
      const compOpts = isLast && components ? { components } : {};
      if (i === 0) {
        await sendFirst({ ...replyOpts, ...compOpts, content: `${displayPrefix}🔬 **Model Comparison** (${results.length} models)`, embeds: batch });
      } else {
        await sendFollowUp({ ...replyOpts, ...compOpts, embeds: batch });
      }
    }
    recordBotReply(channelId);
    return;
  }

  const replyResult = await generateReply(
    channelId,
    userText,
    guildId,
    guild,
    {
      onThinkingStart: async (info) => {
        thinkingStatusActive = true;
        if (onThinkingStart) await onThinkingStart(info);
      },
    }
  );

  const replyText = typeof replyResult === "object" ? replyResult.text : replyResult;
  const modelThoughts = typeof replyResult === "object" ? (replyResult.thoughts || "").trim() : "";
  const modelUsed = typeof replyResult === "object" ? replyResult.model : null;
  const thinkingEffort = typeof replyResult === "object" ? replyResult.thinkingEffort : null;
  const imageRefs = typeof replyResult === "object" && Array.isArray(replyResult.imageRefs) ? replyResult.imageRefs : [];

  if (typeof replyResult === "object" && replyResult.failed) {
    thinkingStatusActive = false;
    if (onThinkingFailed) await onThinkingFailed(replyResult);
    return;
  }

  const modelFooter = modelUsed && modelUsed !== "none"
    ? (thinkingEffort ? `${modelUsed} (${thinkingEffort})` : modelUsed)
    : null;

  let finalReply = (replyText || "").trim();
  logger.rawAI("output", `Raw AI Response (to ${userName} in ${channelId})`, finalReply);
  if (modelThoughts) {
    logger.rawAI("output", `Raw AI Thinking (${modelUsed || "unknown"})`, modelThoughts);
  }

  finalReply = processMemoryTags(finalReply, guildId, channelId, channelMeta);
  finalReply = finalReply.replace(/\s*\[reactions:\s*[^\]]*\]/gi, "").trim();

  logger.debug(`[Response] Prepared reply for ${userName} in ${channelId} (${finalReply.length} chars)`);

  if (finalReply.includes("[IGNORE]")) {
    if (onIgnore) await onIgnore();
    return;
  }

  const reactMatch = finalReply.match(/\[REACT:\s*(.+?)\]/);
  if (reactMatch) {
    const rawEmoji = reactMatch[1].trim();
    if (onReact) {
      try {
        await onReact(rawEmoji);
      } catch (err) {
        logger.error(`Failed to react with "${rawEmoji}":`, err.message);
      }
    }
    finalReply = finalReply.replace(/\[REACT:\s*.+?\]/gi, "").trim();
    if (!finalReply) {
      if (onReact) {
        recordBotReply(channelId);
        return;
      }
      finalReply = rawEmoji;
    }
  }

  if (guild) {
    finalReply = resolveGuildEmojis(finalReply, guild);
  }

  const attachments = [];
  const attachedPaths = new Set();
  const savedAliases = new Map();

  // Safety net: strip any leftover [VIEW_IMG: ...] tags
  finalReply = finalReply.replace(/\[VIEW_IMG:\s*[^\]]+\]/gi, "").trim();

  function pushUniqueAttachment(filepath, filename = null) {
    if (!filepath) return false;
    const resolvedPath = path.resolve(filepath);
    if (attachedPaths.has(resolvedPath)) return false;
    attachedPaths.add(resolvedPath);
    attachments.push(new AttachmentBuilder(resolvedPath, { name: filename || path.basename(resolvedPath) }));
    return true;
  }

  function resolveChatImageRef(source) {
    const q = String(source || "").trim().toLowerCase();
    if (!q || imageRefs.length === 0) return null;
    if (q === "latest" || q === "last" || q === "recent") {
      return imageRefs[imageRefs.length - 1];
    }
    const byId = imageRefs.find(r => r.id.toLowerCase() === q);
    if (byId) return byId;
    // Search newest-first so duplicate names (e.g. Discord's "image.png") resolve to the latest one
    for (let i = imageRefs.length - 1; i >= 0; i--) {
      if (imageRefs[i].filename.toLowerCase() === q) return imageRefs[i];
    }
    for (let i = imageRefs.length - 1; i >= 0; i--) {
      const base = path.parse(imageRefs[i].filename).name.toLowerCase();
      if (base === q) return imageRefs[i];
    }
    for (let i = imageRefs.length - 1; i >= 0; i--) {
      if (imageRefs[i].filename.toLowerCase().startsWith(q)) return imageRefs[i];
    }
    return null;
  }

  // [IMGGEN] (cap at 4 per reply to guard quota)
  const genImgRegex = /\[IMGGEN:\s*(.+?)\]/gi;
  let genImgMatch;
  let genImgCount = 0;
  while ((genImgMatch = genImgRegex.exec(finalReply)) !== null && genImgCount < 4) {
    genImgCount++;
    const imgPrompt = genImgMatch[1].trim();
    try {
      if (onTyping) await onTyping().catch(() => {});
      const result = await generateImage(imgPrompt);
      if (result) pushUniqueAttachment(result.filepath, result.filename);
      else finalReply += "\n\n⚠️ *Image generation failed.*";
    } catch (err) {
      logger.error("[IMGGEN] Error:", err.message);
      finalReply += "\n\n⚠️ *Image generation error.*";
    }
  }
  finalReply = finalReply.replace(/\[IMGGEN:\s*.+?\]/gi, "").trim();

  // [VIDGEN] (cap at 2 per reply to guard quota)
  const genVidRegex = /\[VIDGEN:\s*(.+?)\]/gi;
  let genVidMatch;
  let genVidCount = 0;
  while ((genVidMatch = genVidRegex.exec(finalReply)) !== null && genVidCount < 2) {
    genVidCount++;
    const vidPrompt = genVidMatch[1].trim();
    try {
      if (onTyping) await onTyping().catch(() => {});
      const result = await generateVideo(vidPrompt);
      if (result) pushUniqueAttachment(result.filepath, result.filename);
      else finalReply += "\n\n⚠️ *Video generation failed.*";
    } catch (err) {
      logger.error("[VIDGEN] Error:", err.message);
      finalReply += "\n\n⚠️ *Video generation error.*";
    }
  }
  finalReply = finalReply.replace(/\[VIDGEN:\s*.+?\]/gi, "").trim();

  // [SEARCH_IMG]
  const searchImgRegex = /\[SEARCH_IMG:\s*([^\]]+)\]/gi;
  let searchMatch;
  const searchImgWarnings = [];
  while ((searchMatch = searchImgRegex.exec(finalReply)) !== null) {
    const query = searchMatch[1].trim();
    try {
      const url = await searchGoogleImage(query);
      if (url) {
        const customName = query.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^[\s.]+|[\s.]+$/g, "").substring(0, 50);
        const result = await downloadImageToLib(url, customName, false, "ai_search");
        pushUniqueAttachment(result.filepath, result.filename);
      } else {
        searchImgWarnings.push(`⚠️ *Found no images for "${query}"*`);
      }
    } catch (err) {
      searchImgWarnings.push(`⚠️ *Failed to search/save image for "${query}": ${err.message}*`);
    }
  }
  finalReply = finalReply.replace(/\[SEARCH_IMG:\s*[^\]]+\]/gi, "").trim();
  if (searchImgWarnings.length > 0) finalReply += "\n" + searchImgWarnings.join("\n");

  // [SAVE_IMG: ref_or_url | custom_name]
  const saveImgRegex = /\[SAVE_IMG:\s*([^|\]]+?)\s*\|\s*([^\]]+?)\s*\]/gi;
  let saveMatch;
  const saveImgWarnings = [];
  while ((saveMatch = saveImgRegex.exec(finalReply)) !== null) {
    const source = saveMatch[1].trim();
    const customName = saveMatch[2].trim();
    try {
      if (/^https?:\/\//i.test(source)) {
        const result = await downloadImageToLib(source, customName, false, "ai_url");
        savedAliases.set(customName.toLowerCase(), result.filepath);
        savedAliases.set(path.parse(result.filename).name.toLowerCase(), result.filepath);
      } else {
        const chatRef = resolveChatImageRef(source);
        if (!chatRef) {
          saveImgWarnings.push(`⚠️ *Couldn't find chat image "${source}" to save as "${customName}".*`);
          continue;
        }
        const result = saveChatImageToLib(chatRef.filepath, customName, {
          mimeType: chatRef.mimeType,
          originalFilename: chatRef.filename,
        });
        savedAliases.set(customName.toLowerCase(), result.filepath);
        savedAliases.set(path.parse(result.filename).name.toLowerCase(), result.filepath);
      }
    } catch (err) {
      saveImgWarnings.push(`⚠️ *Failed to save image "${customName}": ${err.message}*`);
    }
  }
  finalReply = finalReply.replace(/\[SAVE_IMG:\s*[^|\]]+?\s*\|\s*[^\]]+?\s*\]/gi, "").trim();
  if (saveImgWarnings.length > 0) finalReply += "\n" + saveImgWarnings.join("\n");

  // [SEND_IMG: name] (supports multiple tags & comma/pipe-separated fallback)
  const sendImgRegex = /\[SEND_IMG:\s*([^\]]+)\]/gi;
  let sendMatch;
  const sentImgNames = [];
  while ((sendMatch = sendImgRegex.exec(finalReply)) !== null) {
    const raw = sendMatch[1].trim();
    if (!raw) continue;
    const directAlias = savedAliases.get(raw.toLowerCase());
    const directPath = directAlias || getSavedImage(raw);
    const items = directPath
      ? [raw]
      : raw.split(/[,|]/).map(s => s.trim()).filter(Boolean);
    for (const imgName of items) {
      const savedImgPath = savedAliases.get(imgName.toLowerCase()) || getSavedImage(imgName);
      if (savedImgPath) {
        const baseName = path.basename(savedImgPath);
        if (pushUniqueAttachment(savedImgPath, baseName)) {
          sentImgNames.push(baseName);
        }
      } else {
        logger.debug(`[SEND_IMG] No saved image matched "${imgName}"`);
      }
    }
  }
  finalReply = finalReply.replace(/\[SEND_IMG:\s*[^\]]+\]/gi, "").trim();

  let shouldEmbed = false;
  if (finalReply.includes("[EMBED]")) {
    shouldEmbed = true;
    finalReply = finalReply.replace("[EMBED]", "").trim();
  }
  if (finalReply.includes("⚠️ *(Auto-Fallback")) shouldEmbed = true;

  finalReply = finalReply.replace(/\n\s*\n/g, "\n\n").trim();

  const historyText = sentImgNames.length > 0
    ? `${finalReply}${finalReply ? "\n" : ""}[Sent image(s): ${sentImgNames.join(", ")}]`
    : finalReply;
  pushHistory(channelId, "model", historyText, [], null, []);
  recordBotReply(channelId);

  const postReplyCount = noteTempMemoryMessage(channelId, channelMeta, 1);
  if (postReplyCount >= TEMP_MEMORY_SUMMARY_INTERVAL) {
    void maybeUpdateTempMemory(channelId, guildId, channelMeta);
  }

  const MAX_FILES_PER_MSG = 10;
  const firstFiles = attachments.slice(0, MAX_FILES_PER_MSG);
  const extraFileBatches = [];
  for (let i = MAX_FILES_PER_MSG; i < attachments.length; i += MAX_FILES_PER_MSG) {
    extraFileBatches.push(attachments.slice(i, i + MAX_FILES_PER_MSG));
  }

  const replyOpts = {
    allowedMentions: { repliedUser: false, parse: ['users', 'roles'] },
  };
  if (firstFiles.length > 0) replyOpts.files = firstFiles;

  const hasModelFootnote = !!modelFooter;

  const showThinkingMode = resolveShowThinkingMode(cfg);
  let thinkingEmbed = null;
  if (modelThoughts && showThinkingMode !== "off") {
    if (showThinkingMode === "spoiler") {
      const clipped = modelThoughts.length > 900 ? `${modelThoughts.substring(0, 897)}...` : modelThoughts;
      const safe = clipped.replace(/\|\|/g, "| |");
      finalReply = `> 💭 **Thinking:** ||${safe}||\n\n${finalReply}`;
    } else if (showThinkingMode === "visible") {
      const clipped = modelThoughts.length > 900 ? `${modelThoughts.substring(0, 897)}...` : modelThoughts;
      const quoted = clipped.split("\n").map(line => `> ${line}`).join("\n");
      finalReply = `> 💭 **Thinking:**\n${quoted}\n\n${finalReply}`;
    } else if (showThinkingMode === "embed") {
      thinkingEmbed = new EmbedBuilder()
        .setColor(0x4F545C)
        .setTitle("💭 AI Thinking")
        .setDescription(modelThoughts.substring(0, 4096));
      replyOpts.embeds = [thinkingEmbed];
    }
  }

  const compOpts = components ? { components } : {};
  let sentMsg = null;
  if (shouldEmbed) {
    let isParsedJson = false;
    try {
      const jsonMatch = finalReply.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const embedObj = JSON.parse(jsonMatch[0]);
        if (embedObj && typeof embedObj === 'object') {
          const embed = new EmbedBuilder();
          if (embedObj.title) embed.setTitle(String(embedObj.title).substring(0, 256));
          if (embedObj.description) embed.setDescription(String(embedObj.description).substring(0, 4096));
          if (embedObj.color) embed.setColor(embedObj.color);
          else embed.setColor(0x4285F4);
          if (Array.isArray(embedObj.fields)) {
            for (const f of embedObj.fields) {
              if (f.name && f.value) embed.addFields({ name: String(f.name).substring(0, 256), value: String(f.value).substring(0, 1024), inline: !!f.inline });
            }
          }
          const footerText = embedObj.footer?.text ? String(embedObj.footer.text).substring(0, 2000) : null;
          if (footerText && hasModelFootnote) {
            embed.setFooter({ text: `${footerText} •  ${modelFooter}` });
          } else if (footerText) {
            embed.setFooter({ text: footerText });
          } else if (hasModelFootnote) {
            embed.setFooter({ text: ` ${modelFooter}` });
          }
          const prefixOpt = displayPrefix ? { content: displayPrefix.trim() } : {};
          sentMsg = await finishThinkingStatus({ ...replyOpts, ...compOpts, ...prefixOpt, embeds: thinkingEmbed ? [thinkingEmbed, embed] : [embed] });
          isParsedJson = true;
        }
      }
    } catch (e) { }

    if (!isParsedJson) {
      if (finalReply.length > 4096) {
        const chunks = finalReply.match(/[\s\S]{1,4096}/g) || [finalReply];
        for (let i = 0; i < chunks.length; i++) {
          const embed = new EmbedBuilder().setColor(0x4285F4).setDescription(chunks[i]);
          if (hasModelFootnote && i === chunks.length - 1) {
            embed.setFooter({ text: ` ${modelFooter}` });
          }
          const isLast = i === chunks.length - 1;
          const prefixOpt = i === 0 && displayPrefix ? { content: displayPrefix.trim() } : {};
          const opts = i === 0
            ? { ...replyOpts, ...prefixOpt, ...(isLast ? compOpts : {}), embeds: [embed] }
            : { embeds: [embed], allowedMentions: replyOpts.allowedMentions, ...(isLast ? compOpts : {}) };
          const m = i === 0 ? await sendFirst(opts) : await sendFollowUp(opts);
          if (!sentMsg) sentMsg = m;
        }
      } else {
        const embed = new EmbedBuilder().setColor(0x4285F4).setDescription(finalReply);
        if (hasModelFootnote) embed.setFooter({ text: ` ${modelFooter}` });
        const prefixOpt = displayPrefix ? { content: displayPrefix.trim() } : {};
        sentMsg = await finishThinkingStatus({ ...replyOpts, ...compOpts, ...prefixOpt, embeds: [embed] });
      }
    }
  } else {
    if (displayPrefix && finalReply) {
      finalReply = `${displayPrefix}${finalReply}`;
    } else if (displayPrefix) {
      finalReply = displayPrefix.trim();
    }
    if (hasModelFootnote && finalReply) {
      finalReply += `\n-#  ${modelFooter}`;
    }
    if (!finalReply && attachments.length > 0) {
      if (hasModelFootnote) {
        sentMsg = await finishThinkingStatus({ ...replyOpts, ...compOpts, content: `-#  ${modelFooter}` });
      } else {
        sentMsg = await finishThinkingStatus({ ...replyOpts, ...compOpts });
      }
    } else if (finalReply.length > 2000) {
      const chunks = smartSplit(finalReply, 2000);
      for (let i = 0; i < chunks.length; i++) {
        const isLast = i === chunks.length - 1;
        const opts = i === 0
          ? { ...replyOpts, ...(isLast ? compOpts : {}), content: chunks[i] }
          : { content: chunks[i], allowedMentions: replyOpts.allowedMentions, ...(isLast ? compOpts : {}) };
        const m = i === 0 ? await sendFirst(opts) : await sendFollowUp(opts);
        if (!sentMsg) sentMsg = m;
      }
    } else {
      sentMsg = await finishThinkingStatus({ ...replyOpts, ...compOpts, content: finalReply });
    }
  }

  // Send any overflow attachment batches beyond Discord's 10-file limit
  for (const batch of extraFileBatches) {
    await sendFollowUp({ files: batch, allowedMentions: replyOpts.allowedMentions }).catch((err) => {
      logger.warn(`[SendImg] Failed to send overflow attachment batch: ${err.message}`);
    });
  }

  if (sentMsg?.id) {
    const hist = getHistory(channelId);
    const lastModel = [...hist].reverse().find(e => e.role === "model" && !e.messageId);
    if (lastModel) lastModel.messageId = sentMsg.id;

    const currentConfig = loadConfig();
    if (allowFeedbackReactions && currentConfig.feedback_system !== false) {
      setLatestFeedback(channelId, sentMsg.id);
      sentMsg.react("⬆️").then(() => sentMsg.react("⬇️")).catch(() => { });
    }
  }
}

client.on("messageCreate", async (message) => {
  if (message.author.bot) return;

  if (message.guild && message.guild.emojis.cache.size === 0) {
    await message.guild.emojis.fetch().catch(() => { });
  }

  const channelDisabled = isChannelDisabled(message.channel.id);
  const channelMeta = getChannelMeta(message.channel, message.guild);

  // Fetch prior messages in this channel before collecting new messages
  let fetchedCount = 0;
  if (!channelDisabled) {
    fetchedCount = await ensureChannelHistoryFetched(message.channel, client.user.id, message.id);
  }

  const userText = cleanContent(message);
  const userName = message.author.displayName || message.author.username;

  let repliedMsg = null;
  if (message.reference) {
    try {
      repliedMsg = await message.channel.messages.fetch(message.reference.messageId);
    } catch { }
  }

  const cachedAttachments = message.attachments.size > 0
    ? await cacheAttachments(message.attachments)
    : [];

  const initialReactions = extractMessageReactions(message);
  const formattedUserEntry = formatUserMessageText(message, client.user.id, repliedMsg, "hey");
  pushHistory(message.channel.id, "user", formattedUserEntry, cachedAttachments, message.id, initialReactions);

  const msgCountSinceSummary = !channelDisabled
    ? noteTempMemoryMessage(message.channel.id, channelMeta, 1 + fetchedCount)
    : 0;

  if (isCurrentlyPaused() || channelDisabled) return;

  let isMentioned = message.mentions.has(client.user);
  let isReplyToBot = Boolean(repliedMsg && repliedMsg.author?.id === client.user.id);

  const cfg = loadConfig();
  const decision = shouldRespond({
    message,
    client,
    cfg,
    userText,
    isMentioned,
    isReplyToBot
  });

  if (!decision.shouldProcess) {
    logger.debug(`[Ignore] Trigger check not passed (${decision.reason}, mode: ${decision.mode}). userName: ${userName}`);
    if (msgCountSinceSummary >= TEMP_MEMORY_SUMMARY_INTERVAL) {
      void maybeUpdateTempMemory(message.channel.id, message.guildId, channelMeta);
    }
    return;
  }

  logger.debug(`[Process] Starting generation for message from ${userName}`);
  try {
    await message.channel.sendTyping();

    // If replying to a message with attachments that aren't cached in history yet (e.g. from before restart),
    // cache them now so the model can view/save the replied-to image.
    if (repliedMsg && repliedMsg.attachments?.size > 0) {
      const hist = getHistory(message.channel.id);
      const repliedEntry = hist.find(e => e.messageId === repliedMsg.id);
      const hasLiveCache = (repliedEntry?.attachments || []).some(a => a.filepath && fs.existsSync(a.filepath));
      if (!hasLiveCache) {
        const repliedCached = await cacheAttachments(repliedMsg.attachments);
        if (repliedCached.length > 0) {
          if (repliedEntry) {
            repliedEntry.attachments = repliedCached;
          } else {
            const currentEntry = hist.find(e => e.messageId === message.id);
            if (currentEntry) {
              currentEntry.attachments = [...repliedCached, ...(currentEntry.attachments || [])];
            }
          }
        }
      }
    }

    // Sync latest reactions for messages in this channel's history from Discord cache
    for (const entry of getHistory(message.channel.id)) {
      if (entry.messageId) {
        const cached = message.channel.messages.cache.get(entry.messageId);
        if (cached && cached.reactions?.cache?.size > 0) {
          const rxList = [];
          for (const [, rx] of cached.reactions.cache) {
            const emojiStr = rx.emoji.id ? `<${rx.emoji.animated ? "a" : ""}:${rx.emoji.name}:${rx.emoji.id}>` : rx.emoji.name;
            rxList.push({ emoji: emojiStr, count: rx.count });
          }
          entry.reactions = rxList;
        }
      }
    }

    let thinkingStatusMessage = null;
    let thinkingTimer = null;
    await processAndSendAIResponse({
      channelId: message.channel.id,
      guildId: message.guildId,
      guild: message.guild,
      channelMeta,
      userText,
      userName,
      cfg,
      sendFirst: (payload) => message.reply(payload),
      sendFollowUp: (payload) => message.reply(payload),
      onTyping: () => message.channel.sendTyping(),
      onThinkingStart: async () => {
        if (thinkingTimer) clearTimeout(thinkingTimer);
        thinkingTimer = setTimeout(async () => {
          thinkingTimer = null;
          thinkingStatusMessage = await message.reply({ content: "*Thinking...*", allowedMentions: { parse: [], repliedUser: false } }).catch(() => null);
        }, 3000);
      },
      onThinkingComplete: async (payload) => {
        if (thinkingTimer) { clearTimeout(thinkingTimer); thinkingTimer = null; }
        if (thinkingStatusMessage?.editable) {
          await thinkingStatusMessage.edit(payload).catch(() => {});
        } else {
          await message.reply(payload).catch(() => {});
        }
      },
      onThinkingFailed: async () => {
        if (thinkingTimer) { clearTimeout(thinkingTimer); thinkingTimer = null; }
        if (thinkingStatusMessage?.editable) {
          await thinkingStatusMessage.edit({ content: "*Failed*", components: [] }).catch(() => {});
        } else {
          await message.reply({ content: "*Failed*", allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
        }
      },
      onReact: async (rawEmoji) => {
        const emojiToReact = resolveReactEmoji(rawEmoji, message.guild);
        if (emojiToReact) await message.react(emojiToReact);
      },
    });
  } catch (err) {
    logger.error("Error handling message:", err);
  }
});

// ── Reaction Tracking ──────────────────────────────────────────────────────

async function handleReactionUpdate(reaction) {
  try {
    // Partials: ensure the reaction and message are fully loaded
    if (reaction.partial) await reaction.fetch();
    if (reaction.message.partial) await reaction.message.fetch();

    const msg = reaction.message;
    const channelId = msg.channel.id;
    const messageId = msg.id;

    // Build the full reactions list from the message's current reaction cache
    const reactions = [];
    for (const [, rx] of msg.reactions.cache) {
      const emojiStr = rx.emoji.id
        ? `<${rx.emoji.animated ? "a" : ""}:${rx.emoji.name}:${rx.emoji.id}>`
        : rx.emoji.name;
      reactions.push({ emoji: emojiStr, count: rx.count });
    }

    updateHistoryReactions(channelId, messageId, reactions);

    // Update feedback score if this is the latest bot response in this channel
    updateFeedbackScoreFromMessage(msg);
  } catch (err) {
    logger.debug("[Reactions] Failed to update reaction in history:", err.message);
  }
}

client.on("messageReactionAdd", async (reaction, user) => {
  // Ensure arrow up (⬆️) and arrow down (⬇️) are mutually exclusive per user
  if (user && !user.bot) {
    try {
      if (reaction.partial) await reaction.fetch();
      if (reaction.message.partial) await reaction.message.fetch();

      const emojiName = reaction.emoji.name;
      const isUp = emojiName === "⬆️" || emojiName === "⬆";
      const isDown = emojiName === "⬇️" || emojiName === "⬇";

      if (isUp || isDown) {
        const oppositeNames = isUp ? ["⬇️", "⬇"] : ["⬆️", "⬆"];
        const oppositeReact = reaction.message.reactions.cache.find(r => oppositeNames.includes(r.emoji.name));
        if (oppositeReact) {
          await oppositeReact.users.remove(user.id).catch(() => {});
        }
      }
    } catch (err) {
      logger.debug("[Feedback] Error enforcing mutually exclusive feedback reactions:", err.message);
    }
  }

  await handleReactionUpdate(reaction);
});
client.on("messageReactionRemove", handleReactionUpdate);

async function handleChatInteraction(interaction, { userText, attachment = null, ephemeral = false, displayPrefix = "" }) {
  if (isAIPaused) {
    return await interaction.reply({ content: "⏸️ AI is currently paused.", flags: MessageFlags.Ephemeral });
  }
  if (isChannelDisabled(interaction.channelId)) {
    return await interaction.reply({ content: "🚫 AI responses are disabled in this channel.", flags: MessageFlags.Ephemeral });
  }

  await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});

  try {
    if (interaction.guild && interaction.guild.emojis.cache.size === 0) {
      await interaction.guild.emojis.fetch().catch(() => {});
    }

    const channelMeta = getChannelMeta(interaction.channel, interaction.guild, interaction.guildId);
    const userName = interaction.user.displayName || interaction.user.username;
    const cachedAttachments = attachment ? await cacheAttachments([attachment]) : [];

    const formattedUserEntry = formatUserMessageText(
      { author: interaction.user, createdAt: interaction.createdAt, content: userText },
      client.user.id,
      null,
      "hey"
    );
    pushHistory(interaction.channelId, "user", formattedUserEntry, cachedAttachments, interaction.id, []);
    noteTempMemoryMessage(interaction.channelId, channelMeta, 1);

    const replyRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`chat_reply:${ephemeral ? "1" : "0"}`)
        .setLabel("Reply")
        .setEmoji("💬")
        .setStyle(ButtonStyle.Secondary)
    );

    const cfg = loadConfig();
    let chatThinkingTimer = null;
    await processAndSendAIResponse({
      channelId: interaction.channelId,
      guildId: interaction.guildId,
      guild: interaction.guild,
      channelMeta,
      userText,
      userName,
      cfg,
      sendFirst: (payload) => interaction.editReply(payload),
      sendFollowUp: (payload) => interaction.followUp(ephemeral ? { ...payload, flags: MessageFlags.Ephemeral } : payload),
      onThinkingStart: async () => {
        if (chatThinkingTimer) clearTimeout(chatThinkingTimer);
        chatThinkingTimer = setTimeout(() => {
          chatThinkingTimer = null;
          interaction.editReply({ content: "*Thinking...*" }).catch(() => {});
        }, 3000);
      },
      onThinkingComplete: async (payload) => {
        if (chatThinkingTimer) { clearTimeout(chatThinkingTimer); chatThinkingTimer = null; }
        await interaction.editReply(payload).catch(() => {});
      },
      onThinkingFailed: async () => {
        if (chatThinkingTimer) { clearTimeout(chatThinkingTimer); chatThinkingTimer = null; }
        await interaction.editReply({ content: "*Failed*", components: [] }).catch(() => {});
      },
      onIgnore: async () => {
        if (ephemeral) {
          await interaction.editReply({ content: "*(No response)*" }).catch(() => {});
        } else {
          await interaction.deleteReply().catch(async () => {
            await interaction.editReply({ content: "*(No response)*" }).catch(() => {});
          });
        }
      },
      allowFeedbackReactions: !ephemeral,
      components: [replyRow],
      displayPrefix,
    });
  } catch (err) {
    logger.error("Error handling /chat:", err);
    await interaction.editReply({ content: `❌ Error generating response: ${err.message}` }).catch(() => {});
  }
}

client.on("interactionCreate", async (interaction) => {
  if (interaction.isAutocomplete()) {
    try {
      const focused = interaction.options.getFocused(true);
      if ((interaction.commandName === "channel_setting" || interaction.commandName === "global_setting") && focused.name === "target") {
        const cfg = loadConfig();
        const groups = Object.keys(getRoutingGroups(cfg));
        const models = getAvailableModels();
        const series = Object.keys(loadModelRegistry());
        const candidates = [...new Set([...groups, ...models, ...series])];
        const q = String(focused.value || "").toLowerCase();
        const filtered = candidates.filter((c) => c.toLowerCase().includes(q)).slice(0, 25);
        return await interaction.respond(
          filtered.map((c) => ({
            name: groups.includes(c) ? c + " (routing group)" : (models.includes(c) ? c + " (model)" : c + " (series)"),
            value: c,
          }))
        );
      }
    } catch {
      // ignore autocomplete errors
    }
    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith("chat_reply:")) {
    if (isAIPaused) {
      return await interaction.reply({ content: "⏸️ AI is currently paused.", flags: MessageFlags.Ephemeral });
    }
    if (isChannelDisabled(interaction.channelId)) {
      return await interaction.reply({ content: "🚫 AI responses are disabled in this channel.", flags: MessageFlags.Ephemeral });
    }
    const isEphemeral = interaction.customId.endsWith(":1");
    const modal = new ModalBuilder()
      .setCustomId(`chat_reply_modal:${isEphemeral ? "1" : "0"}`)
      .setTitle("Reply to Bot")
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("message")
            .setLabel("Your message")
            .setStyle(TextInputStyle.Paragraph)
            .setPlaceholder("Type your reply...")
            .setRequired(true)
            .setMaxLength(2000)
        )
      );
    return await interaction.showModal(modal);
  }

  if (interaction.isModalSubmit() && interaction.customId.startsWith("chat_reply_modal:")) {
    const ephemeral = interaction.customId.endsWith(":1");
    const userText = interaction.fields.getTextInputValue("message").trim() || "hey";
    const userName = interaction.user.displayName || interaction.user.username;
    const preview = userText.length > 200 ? `${userText.substring(0, 197)}...` : userText;
    const safePreview = preview.replace(/\r?\n/g, " ");
    const displayPrefix = `> **${userName}:** ${safePreview}\n\n`;
    return await handleChatInteraction(interaction, { userText, ephemeral, displayPrefix });
  }

  if (!interaction.isChatInputCommand()) return;
  logger.log(`[Command] ${interaction.user.tag} used /${interaction.commandName}`);

  if (interaction.commandName === "join") return await joinAndStartLive(interaction, logger);
  if (interaction.commandName === "leave") return await leaveLive(interaction);

  if (interaction.commandName === "clear") {
    clearHistory(interaction.channelId);
    clearTempMemory(interaction.channelId);
    clearFeedback(interaction.channelId);
    return await interaction.reply({ content: "🧹 Channel history & temp memory wiped! Fresh start.", flags: MessageFlags.Ephemeral });
  }

  if (interaction.commandName === "ping") {
    const latency = Math.round(client.ws.ping);
    let pauseStatus = "▶️ Active";
    if (isAIPaused) {
      pauseStatus = "⏸️ Paused (globally)";
    } else if (isCurrentlyPaused() && tempPauseUntil) {
      pauseStatus = `⏳ Paused temporarily (resumes <t:${Math.floor(tempPauseUntil / 1000)}:R>)`;
    }
    return await interaction.reply({ content: `🏓 Pong! \`${latency}ms\` • AI Status: **${pauseStatus}**`, flags: MessageFlags.Ephemeral });
  }

  if (interaction.commandName === "echo") {
    const text = interaction.options.getString("text", true);
    return await interaction.reply({ content: text, allowedMentions: { parse: [], repliedUser: false } });
  }

  if (interaction.commandName === "channel_setting") {
    const sub = interaction.options.getSubcommand();
    if (sub === "set") {
      let mode = interaction.options.getString("mode", true);
      const target = interaction.options.getString("target")?.trim() || null;
      const effortRaw = interaction.options.getString("thinking_effort") || null;
      const thinkingEffort = effortRaw === "default" ? null : effortRaw;
      const groups = getRoutingGroups();
      if (mode === "model" && target && groups[target.toLowerCase()]) mode = "group";
      if ((mode === "model" || mode === "group") && !target) return await interaction.reply({ content: "A target is required.", flags: MessageFlags.Ephemeral });
      if (mode === "model" && resolveModelList([target], loadModelRegistry()).length === 0) return await interaction.reply({ content: "Unknown model or series: " + target, flags: MessageFlags.Ephemeral });
      const result = setChannelSetting(interaction.channelId, { mode, target, thinking_effort: thinkingEffort });
      if (!result.success) return await interaction.reply({ content: result.error, flags: MessageFlags.Ephemeral });
      const s = result.setting;
      const detail = s.mode === "default"
        ? "Uses global routing" + (s.thinking_effort ? " • effort override: " + s.thinking_effort : "")
        : s.mode === "auto"
          ? "Routing group: auto • effort: " + (s.thinking_effort || "auto")
          : (s.mode === "model" ? "Pinned model: " : "Routing group: ") + (s.target || "none") + " • effort: " + (s.thinking_effort || "auto");
      return await interaction.reply({ content: "Channel routing updated for <#" + interaction.channelId + ">.\n" + detail, flags: MessageFlags.Ephemeral });
    }
    if (sub === "check") {
      const setting = getChannelSetting(interaction.channelId);
      const gro = getGlobalRouting();
      const globalLabel = gro.mode === "model" ? "model " + gro.target : gro.mode === "group" ? "group " + gro.target : "Auto group";
      const detail = setting.mode === "default"
        ? "Global routing (" + globalLabel + ")" + (setting.thinking_effort ? " • effort override: " + setting.thinking_effort : "")
        : setting.mode === "auto"
          ? "Auto routing; effort: " + (setting.thinking_effort || "auto")
          : (setting.mode === "model" ? "Pinned model/series: " : "Routing group: ") + (setting.target || "none") + "; effort: " + (setting.thinking_effort || "auto");
      return await interaction.reply({ content: "Channel settings for <#" + interaction.channelId + ">:\n" + detail, flags: MessageFlags.Ephemeral });
    }
    if (sub === "reset") {
      resetChannelSetting(interaction.channelId);
      return await interaction.reply({ content: "Channel routing reset to default (global) settings.", flags: MessageFlags.Ephemeral });
    }
  }

  if (interaction.commandName === "channel_reset") {
    const result = resetChannelSetting(interaction.channelId);
    return await interaction.reply({ content: result.existed ? "Channel routing reset to default (global) settings." : "This channel is already using default (global) settings.", flags: MessageFlags.Ephemeral });
  }

  if (interaction.commandName === "global_setting") {
    if (!isAdminUser(interaction.user.id)) {
      return await interaction.reply({ content: "❌ Only bot admins can view or change global routing settings.", flags: MessageFlags.Ephemeral });
    }
    const sub = interaction.options.getSubcommand();
    if (sub === "set") {
      let mode = interaction.options.getString("mode", true);
      const target = interaction.options.getString("target")?.trim() || null;
      const effortRaw = interaction.options.getString("thinking_effort") || null;
      const thinkingEffort = effortRaw === "default" ? null : effortRaw;
      const groups = getRoutingGroups();
      if (mode === "model" && target && groups[target.toLowerCase()]) mode = "group";
      if ((mode === "model" || mode === "group") && !target) {
        return await interaction.reply({ content: "A target is required when mode is " + mode + ".", flags: MessageFlags.Ephemeral });
      }
      const result = setGlobalRouting({ mode, target, thinking_effort: thinkingEffort });
      if (!result.success) return await interaction.reply({ content: result.error, flags: MessageFlags.Ephemeral });
      const g = result.globalRouting;
      const label = g.mode === "model" ? "model " + g.target : g.mode === "group" ? "routing group " + g.target : "Auto group";
      return await interaction.reply({ content: "Global routing set to " + label + " • effort: " + (g.thinking_effort || "route/model default") + ".", flags: MessageFlags.Ephemeral });
    }
    if (sub === "check") {
      const g = getGlobalRouting();
      const label = g.mode === "model" ? "model " + g.target : g.mode === "group" ? "routing group " + g.target : "Auto group";
      return await interaction.reply({ content: "Global routing: " + label + "\nThinking effort override: " + (g.thinking_effort || "none (use route/model effort)"), flags: MessageFlags.Ephemeral });
    }
    if (sub === "reset") {
      resetGlobalRouting();
      return await interaction.reply({ content: "Global routing reset to the Auto group.", flags: MessageFlags.Ephemeral });
    }
  }

  if (interaction.commandName === "routing_check") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const cfg = loadConfig();
    const registry = loadModelRegistry();
    const groups = getRoutingGroups(cfg);
    const targetName = interaction.options.getString("group");
    const probe = interaction.options.getBoolean("probe") ?? false;

    const groupNames = targetName ? [targetName] : Object.keys(groups);
    let modelIds = [];
    for (const name of groupNames) {
      const resolved = resolveRoutingGroupModels(name, {}, cfg, registry);
      modelIds.push(...resolved.models);
    }
    modelIds = [...new Set(modelIds)].filter(Boolean);

    let snapshot = getRateLimitSnapshot(modelIds);
    let probeText = "No availability probe requested.";
    if (probe) {
      const result = await probeModelsAvailability(modelIds, { maxModels: 8 });
      if (!result.probed) {
        probeText = result.reason;
      } else {
        const ok = result.results.filter(r => r.ok).length;
        const limited = result.results.filter(r => r.rateLimited).length;
        probeText = `Probed ${result.results.length} model(s): ${ok} OK, ${limited} rate-limited.`;
        snapshot = getRateLimitSnapshot(modelIds);
      }
    }

    const fields = [];
    for (const name of groupNames) {
      const group = groups[name];
      if (!group) continue;
      const resolved = resolveRoutingGroupModels(name, {}, cfg, registry);
      fields.push({
        name: `📦 ${name}`,
        value: `${group.description || "No description"}\nModels: ${resolved.models.length > 0 ? resolved.models.map(m => `\`${m}\``).join(", ") : "*(none)*"}${resolved.matchedRule ? `\nMatched rule: \`${resolved.matchedRule}\` • Effort: \`${resolved.thinkingEffort || "auto"}\`` : ""}`,
        inline: false,
      });
    }

    const limitedLines = snapshot.filter(s => s.limited).map(s => `• \`${s.model}\` — retry <t:${Math.floor(s.retryAt / 1000)}:R>`);
    fields.push({
      name: "⏱️ Rate Limits",
      value: limitedLines.length > 0 ? limitedLines.join("\n") : "No currently recorded rate-limit cooldowns.",
      inline: false,
    });
    fields.push({ name: "🔍 Availability", value: probeText, inline: false });

    const embed = new EmbedBuilder()
      .setColor(0x5865F2)
      .setTitle("🧭 Advanced Routing Status")
      .addFields(fields.slice(0, 25));
    return await interaction.editReply({ embeds: [embed] });
  }

  if (interaction.commandName === "chat") {
    const userText = interaction.options.getString("message", true).trim() || "hey";
    const attachment = interaction.options.getAttachment("attachment");
    const ephemeral = interaction.options.getBoolean("ephemeral") ?? false;
    return await handleChatInteraction(interaction, { userText, attachment, ephemeral });
  }

  if (interaction.commandName === "memories") {
    const scope = interaction.options.getString("scope") || "all";
    const includeUniversal = scope === "all" || scope === "permanent" || scope === "universal";
    const includeServer = scope === "all" || scope === "permanent" || scope === "server";
    const includeTemp = scope === "all" || scope === "temp";

    const universalMemories = includeUniversal ? getUniversalMemories() : [];
    const serverMemories = includeServer && interaction.guildId ? getGuildMemories(interaction.guildId) : [];
    const channelTemp = includeTemp ? getTempMemory(interaction.channelId) : null;
    const crossTemp = includeTemp && interaction.guildId ? getGuildTempMemories(interaction.guildId, interaction.channelId, false) : [];

    const hasPerm = universalMemories.length > 0 || serverMemories.length > 0;
    const hasTemp = Boolean(channelTemp) || crossTemp.length > 0;

    if (!hasPerm && !hasTemp) {
      const emptyMessages = {
        universal: "🧠 No permanent universal memories saved yet!",
        server: "🧠 No permanent server memories saved for this server yet!",
        permanent: "🧠 No permanent memories saved yet!",
        temp: "📝 No temporary conversation memory recorded right now.",
        all: "🧠 No permanent or temporary memories saved yet!",
      };
      return interaction.reply({ content: emptyMessages[scope] || emptyMessages.all, flags: MessageFlags.Ephemeral });
    }

    const embed = new EmbedBuilder()
      .setColor(0x9B59B6)
      .setTitle("🧠 AI Memories");

    if (universalMemories.length > 0) {
      const uLines = universalMemories.map((m, i) => `**#${i + 1}** \`[${m.id || 'N/A'}]\`: ${m.text}`).join("\n");
      embed.addFields({
        name: `🌐 Permanent — Universal Facts & Skills (${universalMemories.length})`,
        value: uLines.length > 1024 ? uLines.substring(0, 1020) + "..." : uLines,
        inline: false
      });
    }

    if (serverMemories.length > 0) {
      const sLines = serverMemories.map((m, i) => `**#${i + 1}** \`[${m.id || 'N/A'}]\`: ${m.text}`).join("\n");
      embed.addFields({
        name: `🏰 Permanent — Server Context & Lore (${serverMemories.length})`,
        value: sLines.length > 1024 ? sLines.substring(0, 1020) + "..." : sLines,
        inline: false
      });
    }

    if (channelTemp) {
      embed.addFields({
        name: `📝 Temp Memory — This Channel (#${channelTemp.channelName})`,
        value: channelTemp.summary.length > 1024 ? channelTemp.summary.substring(0, 1020) + "..." : channelTemp.summary,
        inline: false
      });
    }

    if (crossTemp.length > 0) {
      const cLines = crossTemp.map(t => `**#${t.channelName}** *(${t.ageLabel})*: ${t.summary}`).join("\n");
      embed.addFields({
        name: `🔀 Temp Memory — Other Channels (${crossTemp.length})`,
        value: cLines.length > 1024 ? cLines.substring(0, 1020) + "..." : cLines,
        inline: false
      });
    }

    const permCount = universalMemories.length + serverMemories.length;
    const tempCount = (channelTemp ? 1 : 0) + crossTemp.length;
    embed.setFooter({ text: `${permCount} permanent • ${tempCount} temp channel(s) • Scope: ${scope}` });
    return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  }

  const adminCommands = [
    "reset_memory", "pause_ai", "pause_temp", "unpause_temp", "admin_web", "add_image", "logs"
  ];
  if (adminCommands.includes(interaction.commandName)) {
    const admins = (process.env.ADMINS || "").split(",").map(id => id.trim()).filter(Boolean);

    if (admins.length === 0) return interaction.reply({ content: "❌ No admins are configured! Please add your User ID to the `ADMINS` variable in `.env` (comma separated).", flags: MessageFlags.Ephemeral });
    if (!admins.includes(interaction.user.id)) return interaction.reply({ content: "❌ You are not on the bot's admin whitelist.", flags: MessageFlags.Ephemeral });

    if (interaction.commandName === "reset_memory") {
      const scope = interaction.options.getString("scope") || "server";
      if (scope === "universal") {
        setUniversalMemories([]);
        return interaction.reply({ content: "🧠 All Permanent Universal AI memories (facts & skills) have been completely wiped by an admin." });
      } else if (scope === "temp") {
        clearTempMemory(interaction.channelId);
        return interaction.reply({ content: "📝 Temporary AI memory for this channel has been cleared by an admin." });
      } else if (scope === "temp_server") {
        if (interaction.guildId) clearGuildTempMemories(interaction.guildId);
        else clearTempMemory(interaction.channelId);
        return interaction.reply({ content: "📝 All Temporary AI memories for this server have been cleared by an admin." });
      } else if (scope === "all") {
        if (interaction.guildId) {
          setGuildMemories(interaction.guildId, []);
          clearGuildTempMemories(interaction.guildId);
        } else {
          clearTempMemory(interaction.channelId);
        }
        setUniversalMemories([]);
        clearAllTempMemories();
        return interaction.reply({ content: "🧠 All Permanent (Server & Universal) and Temporary AI memories have been completely wiped by an admin." });
      } else {
        if (interaction.guildId) setGuildMemories(interaction.guildId, []);
        return interaction.reply({ content: "🧠 All Permanent Server AI memories for this server have been completely wiped by an admin." });
      }
    }

    if (interaction.commandName === "pause_ai") {
      isAIPaused = !isAIPaused;
      return interaction.reply({ content: isAIPaused ? "⏸️ AI has been PAUSED globally." : "▶️ AI has been UNPAUSED." });
    }

    if (interaction.commandName === "pause_temp") {
      const timeInput = interaction.options.getString("time", true);
      const durationMs = parsePauseDuration(timeInput);

      if (!durationMs) {
        return interaction.reply({
          content: "❌ Invalid duration. Use formats like `30s`, `10m`, `2h`, `1d`, `1h30m`, or a plain number of minutes (e.g. `15`).",
          flags: MessageFlags.Ephemeral,
        });
      }

      const MAX_TIMEOUT_MS = 2147483647; // ~24.85 days (Node.js setTimeout 32-bit limit)
      if (durationMs > MAX_TIMEOUT_MS) {
        return interaction.reply({
          content: "❌ Duration is too long (maximum is ~24 days).",
          flags: MessageFlags.Ephemeral,
        });
      }

      clearTempPause("cancelled");
      tempPauseUntil = Date.now() + durationMs;
      const resumeUnix = Math.floor(tempPauseUntil / 1000);

      tempPauseTimer = setTimeout(() => {
        clearTempPause("expired");
        logger.log("[PauseTemp] Temporary AI pause expired; AI resumed.");
      }, durationMs);

      logger.log(`[PauseTemp] AI temporarily paused by ${interaction.user.tag} for ${timeInput} (${durationMs}ms)`);
      await interaction.reply({
        content: `⏳ AI has been temporarily PAUSED for **${timeInput}** (resumes <t:${resumeUnix}:R> at <t:${resumeUnix}:t>).`,
      });
      const replyMsg = await interaction.fetchReply().catch(() => null);
      tempPauseMeta = { timeInput, replyMsg, interaction };
      return;
    }

    if (interaction.commandName === "unpause_temp") {
      if (!tempPauseUntil || Date.now() >= tempPauseUntil) {
        clearTempPause();
        return interaction.reply({ content: "ℹ️ No temporary AI pause is currently active.", flags: MessageFlags.Ephemeral });
      }

      clearTempPause("cancelled");
      logger.log(`[PauseTemp] Temporary AI pause cancelled by ${interaction.user.tag}`);
      const extraNote = isAIPaused ? " (Note: global `/pause_ai` is still active.)" : "";
      return interaction.reply({ content: `▶️ Temporary AI pause cancelled. AI has **resumed**.${extraNote}` });
    }

    if (interaction.commandName === "admin_web") {
      const webUrl = getWebDashboardUrl();
      const authCaps = getAuthCapabilities();
      const authModes = [];
      if (authCaps.usingEphemeralToken) authModes.push("Startup console token");
      else authModes.push("Admin password (`WEB_PASSWORD`)");
      if (authCaps.discordOAuth) authModes.push("Discord OAuth");

      const embed = new EmbedBuilder()
        .setColor(0x5865F2)
        .setTitle("🌐 Admin Web Dashboard")
        .setDescription(`Manage configuration, models, thinking effort, logging, disabled channels, and scheduled tasks.\n\n**URL:** ${webUrl}`)
        .addFields({ name: "🔐 Authentication", value: authModes.join(" • "), inline: false });

      const components = [];
      if (/^https?:\/\//i.test(webUrl)) {
        components.push(
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setStyle(ButtonStyle.Link)
              .setLabel("Open Admin Web")
              .setEmoji("🌐")
              .setURL(webUrl)
          )
        );
      }

      return interaction.reply({
        embeds: [embed],
        components,
        flags: MessageFlags.Ephemeral,
      });
    }

    if (interaction.commandName === "add_image") {
      const url = interaction.options.getString('url');
      const attachment = interaction.options.getAttachment('file');
      const customName = interaction.options.getString('name');
      const targetUrl = attachment ? attachment.url : url;

      if (!targetUrl) return interaction.reply({ content: "❌ You must provide either a URL or an attachment.", flags: MessageFlags.Ephemeral });
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      try {
        const { filename } = await downloadImageToLib(targetUrl, customName, false, "add_image");
        const totalImages = getSavedImagesList().length;
        return interaction.editReply({ content: `✅ Image saved as \`${filename}\`. Library now has **${totalImages}** image(s).` });
      } catch (err) {
        return interaction.editReply({ content: `❌ Failed to download image: ${err.message}` });
      }
    }

    if (interaction.commandName === "logs") {
      const lineCount = interaction.options.getInteger('lines') || 50;
      const levelFilter = interaction.options.getString('level');
      const categoryFilter = interaction.options.getString('category');
      const searchFilter = interaction.options.getString('search');
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const logCfg = loadLoggingConfig();
        if (!fs.existsSync(logCfg.log_file)) {
          return interaction.editReply({ content: `📋 Log file \`${logCfg.log_file}\` does not exist yet.` });
        }
        const logContent = fs.readFileSync(logCfg.log_file, "utf-8");
        let lines = logContent.split("\n").filter(Boolean);
        const totalLines = lines.length;

        if (levelFilter) {
          lines = lines.filter(l => l.includes(`[${levelFilter}]`));
        }
        if (categoryFilter) {
          lines = lines.filter(l => l.includes(`[${categoryFilter}]`));
        }
        if (searchFilter) {
          const needle = searchFilter.toLowerCase();
          lines = lines.filter(l => l.toLowerCase().includes(needle));
        }

        if (lines.length === 0) {
          return interaction.editReply({ content: "📋 No matching log entries found." });
        }

        const tail = lines.slice(-lineCount).join("\n");
        const filterParts = [
          levelFilter ? `level=${levelFilter}` : null,
          categoryFilter ? `cat=${categoryFilter}` : null,
          searchFilter ? `search="${searchFilter}"` : null,
        ].filter(Boolean);
        const filterLabel = filterParts.length > 0 ? ` (${filterParts.join(", ")})` : "";

        if (tail.length <= 4000) {
          const embed = new EmbedBuilder()
            .setColor(0x2F3136)
            .setTitle(`📋 Last ${Math.min(lineCount, lines.length)} log lines${filterLabel}`)
            .setDescription(`\`\`\`\n${tail}\n\`\`\``)
            .setFooter({ text: `Matched ${lines.length} / ${totalLines} lines • File: ${logCfg.log_file}` });
          return interaction.editReply({ embeds: [embed] });
        } else {
          const buf = Buffer.from(tail, "utf-8");
          const attachment = new AttachmentBuilder(buf, { name: "bot_log_tail.txt" });
          return interaction.editReply({ content: `📋 Last ${Math.min(lineCount, lines.length)} log lines${filterLabel} (sent as file):`, files: [attachment] });
        }
      } catch (err) {
        return interaction.editReply({ content: `❌ Failed to read log file: ${err.message}` });
      }
    }
  }

  // ── Donated API Keys Commands (Public) ───────────────────────────────────
  if (interaction.commandName === "donate_key") {
    const key = interaction.options.getString('key').trim();
    if (!key) {
      return interaction.reply({ content: "❌ API key cannot be empty.", flags: MessageFlags.Ephemeral });
    }
    const result = addKey(interaction.user.id, interaction.user.username, key);
    return interaction.reply({
      content: result.updated
        ? "✅ Your donated Gemini API key has been updated! Thank you for supporting the bot! 🙏"
        : "✅ Your Gemini API key has been securely saved! Thank you for donating! 🙏",
      flags: MessageFlags.Ephemeral
    });
  }

  if (interaction.commandName === "remove_key") {
    const removed = removeKey(interaction.user.id);
    return interaction.reply({
      content: removed
        ? "🗑️ Your donated API key has been removed."
        : "⚠️ You do not have a donated API key registered.",
      flags: MessageFlags.Ephemeral
    });
  }

  // ── User Image Upload (rate-limited) ─────────────────────────────────────
  if (interaction.commandName === "add_custom_img") {
    const { allowed, resetIn } = checkImgRateLimit(interaction.user.id);
    if (!allowed) {
      return interaction.reply({ content: `❌ Rate limit reached! You can upload up to **${IMG_RATE_LIMIT}** images per hour. Try again in ~**${resetIn}** minute(s).`, flags: MessageFlags.Ephemeral });
    }

    const url = interaction.options.getString('url');
    const attachment = interaction.options.getAttachment('file');
    const customName = interaction.options.getString('name');
    const targetUrl = attachment ? attachment.url : url;

    if (!targetUrl) return interaction.reply({ content: "❌ You must provide either a URL or an attachment.", flags: MessageFlags.Ephemeral });

    // Check file size for attachments
    if (attachment && attachment.size > IMG_MAX_SIZE) {
      return interaction.reply({ content: `❌ File too large! Maximum size is **${IMG_MAX_SIZE / 1024 / 1024}MB**. Your file is **${(attachment.size / 1024 / 1024).toFixed(1)}MB**.`, flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      const { filename } = await downloadImageToLib(targetUrl, customName, true, "custom_img");
      recordImgUpload(interaction.user.id);
      const totalImages = getSavedImagesList().length;
      const remaining = IMG_RATE_LIMIT - (userImgRateMap.get(interaction.user.id)?.length || 0);
      return interaction.editReply({ content: `✅ Image saved as \`${filename}\`. Library now has **${totalImages}** image(s).\n📊 You have **${remaining}** upload(s) remaining this hour.` });
    } catch (err) {
      return interaction.editReply({ content: `❌ Failed to download image: ${err.message}` });
    }
  }

  // ── Moderation Commands ───────────────────────────────────────────────────
  if (interaction.commandName === "kick") {
    const targetUser = interaction.options.getUser('target');
    const reason = interaction.options.getString('reason') ?? 'No reason provided';
    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (!member) return interaction.reply({ content: "User not found in this server.", flags: MessageFlags.Ephemeral });
    if (!member.kickable) return interaction.reply({ content: "I cannot kick this user.", flags: MessageFlags.Ephemeral });
    await member.kick(reason);
    await interaction.reply({ content: `👢 Successfully kicked ${targetUser.tag}. Reason: ${reason}` });
  }

  if (interaction.commandName === "ban") {
    const targetUser = interaction.options.getUser('target');
    const reason = interaction.options.getString('reason') ?? 'No reason provided';
    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (member && !member.bannable) return interaction.reply({ content: "I cannot ban this user.", flags: MessageFlags.Ephemeral });
    await interaction.guild.members.ban(targetUser.id, { reason });
    await interaction.reply({ content: `🔨 Successfully banned ${targetUser.tag}. Reason: ${reason}` });
  }

  if (interaction.commandName === "timeout") {
    const targetUser = interaction.options.getUser('target');
    const duration = interaction.options.getInteger('duration');
    const reason = interaction.options.getString('reason') ?? 'No reason provided';
    const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (!member) return interaction.reply({ content: "User not found in this server.", flags: MessageFlags.Ephemeral });
    if (!member.moderatable) return interaction.reply({ content: "I cannot timeout this user.", flags: MessageFlags.Ephemeral });
    await member.timeout(duration * 60 * 1000, reason);
    await interaction.reply({ content: `⏱️ Successfully timed out ${targetUser.tag} for ${duration} minute(s). Reason: ${reason}` });
  }

  if (interaction.commandName === "unban") {
    const targetId = interaction.options.getString('userid');
    const reason = interaction.options.getString('reason') ?? 'No reason provided';
    try {
      await interaction.guild.members.unban(targetId, reason);
      await interaction.reply({ content: `🕊️ Successfully unbanned user ID ${targetId}. Reason: ${reason}` });
    } catch (err) {
      await interaction.reply({ content: "Failed to unban.", flags: MessageFlags.Ephemeral });
    }
  }

  if (interaction.commandName === "purge") {
    const amount = interaction.options.getInteger('amount');
    try {
      const deleted = await interaction.channel.bulkDelete(amount, true);
      await interaction.reply({ content: `🧹 Successfully deleted ${deleted.size} messages.`, flags: MessageFlags.Ephemeral });
    } catch (err) {
      await interaction.reply({ content: "Failed to delete messages.", flags: MessageFlags.Ephemeral });
    }
  }
});

startWebServer({
  client,
  getAIPaused: () => isAIPaused,
  setAIPaused: (paused) => { isAIPaused = Boolean(paused); },
  onScheduleTaskStart: (task) => {
    if (task.type === "daily") {
      scheduleDailyTask(task, sendScheduledMessage);
    } else {
      scheduleRandomTask(task, sendScheduledMessage);
    }
  },
});

client.login(DISCORD_TOKEN);
