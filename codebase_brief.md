# Gemini Discord Bot Context

Welcome to the Gemini Discord Bot codebase! This document provides a comprehensive overview of the bot's features, architecture, and current capabilities. It is intended to help future developers or AI assistants quickly understand how the bot works.

## Tech Stack
- **Node.js** (ES Modules)
- **discord.js** (v14+): Used for interacting with the Discord API, handling messages, and slash commands.
- **@google/genai**: The official Google Gen AI SDK used to interact with Gemini models.
- **@discordjs/voice**: For voice channel integration with Gemini Live.
- **prism-media** + **ffmpeg-static**: Audio encoding/decoding for voice (Opus ↔ PCM resampling).
- **ws**: WebSocket client for Gemini Live API.
- **dotenv**: For managing environment variables.

## File Structure
- `src/bot.js` — Main bot logic: Discord client, message handling, Gemini API integration, memory system, slash commands.
- `src/voice.js` — Voice channel module: Gemini Live WebSocket, audio pipeline, join/leave logic.
- `settings/models.json` — Available models list (`models`) and available routing groups list (`routing_groups`).
- `settings/config.json` — Technical configuration parameters (logging toggle, history limits, temp memory, response rates, silence threshold).
- `settings/user_config.json` — User-facing configuration (voice persona, model mode, thinking settings, task models, compare mode, greetings, feedback, disabled channels, scheduled tasks, channel settings, global routing).
- `settings/auto_routing.json` — The Auto routing group definition (classifier prompt + ordered rules/models). Editable via the admin web.
- `settings/routing_groups.json` — Custom routing groups (classifier prompt + ordered rules/models).
- `settings/logging.json` — Logging level, category, and output configuration.
- `settings/system_prompt.txt` — The core system prompt containing instructions and persona for the AI.
- `data/memories.json` — Persistent AI memory storage (per-guild, auto-generated, gitignored).
- `data/bot.log` — Bot log file (gitignored).
- `src/ai/models.js` — Available models/routing groups registry management, model resolution, and Google model list fetching.
- `src/core/routing.js` — Routing groups (Auto + custom), rules/conditions resolution, classifier prompt, global default routing, and per-channel routing settings.
- `src/core/reset_settings.js` — Global settings reset helpers for the admin web reset panel.
- `src/ai/router.js` — Dynamic prompt classification, model fallback router, comparison mode, one-shot prompt generation, and RAW AI input/output logging.
- `src/core/channel_control.js` — Per-channel AI enable/disable management.
- `src/core/config_schema.js` — Shared config section definitions, field metadata, input parsers, diff calculation, and validation used by both Discord `/config` and the Web Config GUI.
- `src/core/config_ui.js` — Interactive `/config` hub, pre-filled Discord modals, draft retry, and Confirm/Cancel diff preview powered by `config_schema.js`.
- `src/web/server.js` — Built-in Node `http` server exposing the Web Config GUI REST API and static frontend.
- `src/web/auth.js` — Password/ephemeral-token and optional Discord OAuth2 authentication with HMAC-signed `HttpOnly` session cookies.
- `src/web/public/` — Static single-page dashboard (`index.html`, `styles.css`, `app.js`) for managing config, models, thinking, logging, channels, and scheduled tasks.
- `src/core/scheduler.js` — Autonomous scheduled tasks (random intervals or fixed daily UTC times).
- `src/core/trigger.js` — Smart contextual response trigger algorithm (beta) vs classic random appear rate.
- `src/core/emojis.js` — Server custom emoji awareness, prompt injection, and bidirectional name/ID resolution.
- `src/core/memory.js` — Persistent per-guild memory tagging (`[MEMORY:ADD]`, `[MEMORY:EDIT]`, `[MEMORY:DELETE]`).
- `src/media/attachments.js` — Dynamic file attachment handling: accepts any image/audio/video/PDF/code/text file without a hardcoded whitelist, with binary detection fallback.
- `artifacts/ran_img/` — Library of random images the bot can send via `[IMG]` tag. Persists across restarts.
- `artifacts/gen_img/` — AI-generated images stored here automatically. Gitignored.
- `.env` — Environment secrets (DISCORD_TOKEN, GEMINI_API_KEY).
- `context.md` — This file.

## Core Features & Architecture

### 1. Split Configuration (`settings/config.json` & `settings/user_config.json`)
Settings are split between technical parameters in `settings/config.json` and easy user-facing preferences in `settings/user_config.json` (merged transparently by `loadConfig()` and split back on `saveConfig()`):
- `logging` — Toggle file logging on/off (default: `true`). Console logging always remains active regardless of this setting.
- `debug_logging` — Toggle ultra-detailed step-by-step debug logging (default: `true`).
- `show_errors_in_chat` — If `false`, massive model fallback errors are hidden from the Discord chat and replaced with a compact warning, keeping chat clean (default: `false`).
- `max_history` — Messages to keep in memory per channel (default: 30).
- `response_mode` — Response trigger strategy: `"smart"` (contextual momentum, bot name boost, anti-burst fatigue) or `"random"` (classic flat random dice) (default: `"smart"`).
- `random_appear_rate` — Probability (0–1) of the bot spontaneously responding to unmentioned messages in random mode, or base rate in smart mode (default: 0.2).
- `silence_duration_ms` — Voice silence threshold before the bot considers the user done speaking (default: 200).
- `voice_name` — Gemini Live voice persona (e.g., "Aoede", "Charon", "Fenrir", "Kore", "Puck").
- `max_continuation` — Maximum number of `[CONTINUE]` multi-message follow-ups per reply (default: `3`).
- `thinking_window` — Enables `<think>...</think>` scratchpad for non-Gemini models (default: `true`).
- `show_thinking` — Controls displaying AI thoughts in chat: `"off"`, `"spoiler"`, `"visible"`, or `"embed"` (default: `"off"`).
- `thinking_effort` — Configures thinking budget/level (`mode`: `"global"` | `"local"`, `global`: `"low"` | `"medium"` | `"high"`, `local`: per-model overrides).
- `feedback_system` — Toggles automatic `⬆️`/`⬇️` feedback reactions on bot replies (default: `true`).
- `greet_new_members` — Toggle autonomous AI greeting for new members joining the server (default: `true`).
- `greet_channel_id` — (Optional) Specific channel ID for greetings; defaults to system channel or first sendable text channel.
- `disabled_channels` — Array of channel IDs where the AI is completely disabled from auto-responding.
- `scheduled_tasks` — Array of configured periodic or daily scheduled messages.
- `model_compare` — Configuration for side-by-side multi-model comparison debug mode.
- `models.*` — Model lists/series for built-in and custom task categories.

Both `bot.js` and `voice.js` read from this file dynamically on each execution, allowing settings to be hot-reloaded without restarting the bot.

### 2. Intelligent Model Routing & Provider Abstraction
To optimize API usage and provide the best answers, the bot uses a dynamic model router and an abstract `AIProvider`.
- **AI Abstraction**: The core generation logic is routed through an `AIProvider` class interface. Swappable providers.
- **Classification**: Before answering, if a prompt is >10 characters, it uses a fast, lightweight call (`classifyPrompt`) to categorize the prompt into `SEARCH`, `THINKING`, or `NORMAL`.
- **Model Series & Pools (`models.json`)**: Models are grouped into series (e.g., `flash-lite-series`, `flash-series`, `gemma-series`, or custom series). Task categories reference series or concrete model names.
- **Auto-Fallback & Retries**: The bot attempts models in priority order, retrying on 429 errors with exponential backoff before failing over to fallback models and donated keys.
- **Side-by-Side Model Comparison Mode**: Admins can enable comparison mode (`/compare`) with a list of models (`/compare_add`, `/compare_remove`, `/compare_models`). In this mode, the bot queries all selected models simultaneously and sends side-by-side color-coded embeds.
- **Raw Input & Output Logging**: Complete logging of the raw AI input (conversation turns, roles, attachments) and raw AI response (before tag stripping) to console and `data/bot.log`. System instruction is captured at DEBUG level.
- **Routing Groups**: Auto (stored in `settings/auto_routing.json`) classifies each message with Gemini Decision into a numbered rule, then tries that rule's ordered model list with later rules as fallbacks. Custom routing groups (`settings/routing_groups.json`) support their own classifier prompt, ordered rules/models, thinking effort, search toggle, and condition matching (keywords, attachments, live). Global default routing can be set to Auto, a routing group, or a specific model via `/global_setting` or the admin web; per-channel overrides via `/channel_setting` or the admin web; `/channel_reset` resets a channel to defaults.

### 3. Custom Model Series & Task Categories
Users and admins have complete flexibility over model categorization:
- **Custom Series in `models.json`**: Create named pools of models using `/series_create [name] [models]` and delete them with `/series_delete [name]`. Add/remove/move models with `/series_add`, `/series_remove`, `/series_move`.
- **Custom Task Categories in `config.json`**: Create new task categories using `/category_create [name] [items]` and delete them with `/category_delete [name]`. Assign models/series with `/model_add`, `/model_remove`, `/model_move`.
- **Chat Triggers**: Users can trigger custom categories or series directly in chat using either `[CATEGORY: <name>]` or `[<name>]` (e.g. `[coding] write a python script`).
- **Slash Command Autocomplete**: `/set_models`, `/model_add`, `/model_remove`, `/model_move`, `/series_add`, `/series_remove`, `/series_move`, and `/series_list` feature live dynamic autocomplete for all existing categories and series.

### 4. Per-Channel AI Control (`channel_control.js`)
Admins can disable AI auto-responses in specific channels to avoid disruptions:
- `/disable_ai [channel]` — Disables AI auto-responses, greetings, and scheduled messages in the specified channel (or current channel).
- `/enable_ai [channel]` — Re-enables AI responses in a previously disabled channel.
- `/config_check` — Lists all currently disabled channels.

### 5. Scheduled Tasks System (`scheduler.js`)
The bot can autonomously send periodic messages or announcements:
- **Random-Interval Tasks**: Fires at randomized intervals within a configured window (e.g., every 60–480 minutes).
- **Daily Fixed-Time Tasks**: Fires once every day at a specific hour and minute in UTC.
- **Commands**:
  - `/schedule_add` — Create a scheduled message (supports channel, prompt, random vs. daily, interval range, UTC hour/minute).
  - `/schedule_remove [id]` — Remove a scheduled task.
  - `/schedule_toggle [id]` — Pause or resume a scheduled task.
  - `/schedule_list` — View all configured scheduled tasks with status and schedule info.
- **Persistence**: Scheduled tasks are saved in `user_config.json` and automatically re-initialized when the bot boots up.

### 6. New Member AI Greetings
When someone joins the server (`guildMemberAdd`):
- The bot generates a warm, personalized welcome message using `generatePromptReply`.
- It posts the greeting to `greet_channel_id` (if configured), the guild's system channel, or the first available text channel where the bot has send permissions.
- Greetings respect channel disable status (`/disable_ai`) and can be toggled on/off globally via `/config setting: greet_new_members value: false`.

### 7. Autonomous Rich Embed Generation
The AI has full control over its formatting via the `[EMBED]` tag mechanism.
- The system prompt instructs the AI to use `[EMBED]` when it wants to send structured, complex, or long information.
- Supports both parsed JSON custom embeds and standard auto-wrapped Google Blue embeds.

### 8. Response Trigger Algorithms (`trigger.js`)
Supports two trigger modes, switchable via `/config setting: response_mode value: smart|random`:
- **Direct Triggers**: Always responds to `@mentions` and replies to the bot's own messages.
- **Smart Dynamic Mode (`"smart"`)**:
  - Suppresses bot command prefixes (`!`, `/`, `?`, `$`, `-`, etc.) and short noise messages.
  - High probability boost (0.85+) when the bot's name or nickname is mentioned anywhere in the message.
  - Conversation momentum boost (decays over a 90-second active window) so conversations flow naturally without needing constant `@mentions`.
  - Question detection boost (+0.20) for inquisitive messages.
  - Anti-burst fatigue protection prevents spamming when responding unprompted in quick succession.
- **Classic Random Mode (`"random"`)**: Uses flat `Math.random() < random_appear_rate`.

### 9. Server Custom Emojis & Message Reactions Support (`emojis.js`, `history.js`)
- **Server Emoji Awareness**: Injects a compact list of the server's custom emojis (`<:name:id> (:name:)`) into the system prompt. Handled with `GuildExpressions` intent and automatic guild cache pre-fetching on startup and incoming messages.
- **Bidirectional Resolution**: The AI can write custom emojis as `:emoji_name:` or `<:name:id>` in text responses. Standalone `:emoji_name:` tags are resolved to Discord's custom emoji tags before sending.
- **Reaction Resolution & Sanitization**: The AI can react using `[REACT: :emoji_name:]`, `[REACT: emoji_name]`, or `[REACT: <:name:id>]`. Resolves directly to the custom emoji ID for `message.react()`. Standard Unicode emojis (`🍎`) remain fully supported. Defensively strips accidental reaction counts (e.g. `x1`, `x2`) and safely ignores non-existent custom emojis to prevent Discord API `Unknown Emoji` errors.
- **Reaction Visibility on Messages**: Messages in the AI context include reaction summaries (e.g. `[reactions: 👍 x2, 🔥 x1]`). Tracked in real time via `GuildMessageReactions` intent, `messageReactionAdd`/`Remove` listeners, and pre-generation cache synchronization.

### 10. Universal File Attachment Handling (`attachments.js`)
- **No Hardcoded Extension Whitelist**: Automatically accepts any media, document, config, or code file (`.rs`, `.go`, `.py`, `.c`, `.cpp`, `.ts`, `.toml`, `.yaml`, `.env`, etc.).
- **Dynamic Type Detection**:
  - Image, audio, video, and PDF files are passed directly with their media MIME types.
  - Non-media files are inspected via UTF-8 null-byte analysis (`isTextBuffer`); valid text/code files are converted to `text/plain` and fed into Gemini inline data with their filename.
  - Unsupported compiled binaries (e.g. `.exe`, `.zip`, `.dll`) are detected and rejected gracefully with an in-chat indicator instead of causing Gemini API 400 errors.

### 11. Persistent AI Memory Classification System (`memory.js`)
Persistent AI memory stored in `memories.json` with a two-tier classification:
- **Universal Memories** (`_universal`): Global facts, skills, learned capabilities, and general knowledge that apply across all servers and DMs. Injected as `[UNIVERSAL FACTS & SKILLS]` in prompts.
- **Server-Specific Memories** (`<guildId>`): Local server context, member nicknames, channel lore, and running jokes to ensure natural conversation flow. Injected as `[SERVER-SPECIFIC CONTEXT]` in prompts.
- **Autonomous Tags**:
  - `[MEMORY:ADD:UNIVERSAL text]` or `[MEMORY:ADD UNIVERSAL: text]` — Adds to universal memory.
  - `[MEMORY:ADD:SERVER text]` or `[MEMORY:ADD SERVER: text]` — Adds to server-specific memory.
  - `[MEMORY:ADD text]` — Defaults to server memory if in a guild, or universal if in a DM.
  - `[MEMORY:EDIT #id text]` — Edits memory by ID across server and universal stores.
  - `[MEMORY:DELETE #id (reason)]` — Deletes memory by ID across server and universal stores.
- **Commands**:
  - `/memories [scope: all|universal|server]` — Ephemeral view of AI memories segregated by scope.
  - `/reset_memory [scope: server|universal|all]` — [Admin] Selectively reset server memories, universal memories, or all memories.

### 11. Voice Channel Integration (Gemini Live)
- Real-time voice conversations using Gemini Live WebSocket and Opus audio pipeline.
- Commands: `/join` and `/leave`.

### 12. Admin, Moderation & Utility Commands
**Admin Commands (Requires User ID to be in `ADMINS` inside `.env`)**:
- `/admin_web` — Sends an ephemeral link/button to open the Admin Web Dashboard.
- `/reset_memory` — Completely wipes the AI's saved memories for the server.
- `/pause_ai` — Toggles pausing/unpausing the AI from generating text responses globally.
- `/pause_temp [time]` / `/unpause_temp` — Temporarily pauses or resumes AI text responses.
- `/logs [lines]` — Views recent log entries.
- `/add_image [name] [url|file]` — Adds an image to the bot's library.
- `/global_setting [set|check|reset]` — [Admin] Sets the global default model/routing group and thinking effort override.
- `/channel_setting [set|check|reset]` / `/channel_reset` — Set or reset a channel's model/routing group and thinking effort (normal users).
- `/routing_check [group] [probe]` — View routing groups and rate-limit status.
- `/echo [text]` — Safely echo text without pings.

*(Configuration, model routing, thinking effort, logging config, disabled channels, comparison mode, feedback toggle, and scheduled tasks are managed through the Admin Web Dashboard via `/admin_web`.)*

**Utility & Moderation Commands**:
- `/ping` — Checks bot latency.
- `/clear` — Clears conversation history for the current channel.
- `/memories` — Views persistent saved memories for the server.
- `/donate_key [key]` / `/remove_key` — Donates or removes a Gemini API key.
- `/add_custom_img` — Adds an image (rate-limited for members).
- `/join` / `/leave` — Voice channel controls.
- `/kick`, `/ban`, `/unban`, `/timeout`, `/purge` — Standard moderation tools.

### 13. Web Configuration Dashboard (`src/web/`)
`bot.js` starts a lightweight built-in `http` server alongside the Discord client (`startWebServer`) to manage bot configuration from a browser:
- **Shared Validation**: Reuses `src/core/config_schema.js` and `src/utils/config.js` so section edits and raw `config.json` edits go through the same validation and diff-confirmation flow as `/config`.
- **Full Admin Parity**: Covers global AI pause/resume (`/pause_ai`), disabled channels (`/disable_ai`, `/enable_ai`), thinking effort & local model overrides, global default routing, per-channel routing overrides, full routing group editing (rules, ordered models, conditions, classifier prompt, including Auto), reset settings panel, available models/routing groups catalog, comparison mode, logging config & `data/bot.log` viewer, and scheduled tasks.
- **Authentication**: Protected by `WEB_PASSWORD` (or ephemeral startup token) and/or Discord OAuth2 checked against `ADMINS`.

## Environment Variables (.env)
- `DISCORD_TOKEN`: Your Discord bot token (required).
- `GEMINI_API_KEY`: Your Google Gemini API key (required).
- `ADMINS`: Comma-separated Discord User IDs authorized for admin commands and Discord OAuth2 web login.
- `PORT` / `WEB_PORT`: Port for the built-in Web Config GUI server (defaults to `3000`).
- `WEB_HOST`: Bind address for the Web Config GUI server (defaults to `0.0.0.0`).
- `WEB_PASSWORD` (or `WEB_ADMIN_TOKEN`): Admin password/token for Web Config GUI login (if unset and OAuth2 is disabled, an ephemeral startup token is logged to the console).
- `WEB_SESSION_SECRET`: Secret used to sign Web Config GUI session cookies (auto-generated per boot if omitted).
- `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` / `WEB_OAUTH_REDIRECT_URI`: Optional Discord OAuth2 credentials for "Login with Discord" in the Web Config GUI.
