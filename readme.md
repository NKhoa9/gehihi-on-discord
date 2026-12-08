# Gehihi Discord Bot

A random Discord bot created by a random person with help from AIs. This is a personal, non-serious project, so not everything is polished, but it does run.

You can try the bot in [the server](https://discord.gg/cqjdsNnApw) without setting up your own API key.

## What it does

- Chats naturally in Discord and supports direct mentions and replies.
- Can respond without a mention in text channels using configurable random or smart response triggers.
- Uses Gemini models, with model routing, fallback, and optional side-by-side model comparison.
- Supports voice conversations through a Gemini Live audio pipeline.
- Can send reactions and rich embeds, understand attached files, and remember server or universal context.
- Includes moderation, utility, configuration, scheduling, model management, and memory commands.
- Runs an optional browser-based configuration dashboard.

## Requirements

- Node.js and npm
- A Discord application and bot token
- A Gemini API key
- FFmpeg support is handled by the project dependencies

The repository does not declare a specific Node.js version, so use a Node.js release that can run the dependencies in `package.json`.

## Setup

1. Clone the repository and enter it:

   ```bash
   git clone https://github.com/NKhoa9/gehihi-on-discord.git
   cd gehihi-on-discord
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

   The repository also includes `package-lock.json`, so `npm ci` is a suitable alternative for a clean, lockfile-based install.

3. Copy `.env.example` to `.env`:

   ```bash
   cp .env.example .env
   ```

   On Windows PowerShell, the equivalent copy command is:

   ```powershell
   Copy-Item .env.example .env
   ```

4. Add the required credentials and any optional settings to `.env`:

   ```env
   DISCORD_TOKEN=your-discord-bot-token
   GEMINI_API_KEY=your-gemini-api-key

   ADMINS=123456789012345678,987654321098765432
   ```

   | Variable | Required | Purpose |
   | --- | --- | --- |
   | `DISCORD_TOKEN` | Yes | Discord bot token |
   | `GEMINI_API_KEY` | Yes | Gemini API key used for text, image, voice, and model requests |
   | `ADMINS` | No | Comma-separated Discord user IDs allowed to use admin commands and OAuth login |

   Keep `.env` private. It is ignored by Git.

5. Configure the Discord application:

   - Enable the bot in your Discord application.
   - Enable the `Message Content` privileged gateway intent.
   - Enable `Server Members Intent` if you use member greetings or member-dependent features.
   - Invite the bot to a server with the permissions needed for the features you want to use, such as reading and sending messages, managing messages for purge commands, reacting, embedding links, connecting to voice, and speaking.

6. Start the bot:

   ```bash
   npm start
   ```

   This runs `node bot.js`. The bot creates its runtime directories and starts the Web Config GUI alongside the Discord client.

## Web Config GUI

The Web Config GUI is enabled by default on port `3000`.

Open:

```text
http://127.0.0.1:3000
```

Authentication details:

- Set `WEB_PASSWORD` or `WEB_ADMIN_TOKEN` for password/token login.
- If neither is set and Discord OAuth2 is not configured, the server prints an ephemeral login token to the console.
- Set `WEB_SESSION_SECRET` to keep signing behavior consistent across restarts; when omitted, it is generated for each process.
- Discord OAuth2 can be enabled with `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, and `WEB_OAUTH_REDIRECT_URI`.

Useful web settings:

```env
WEB_ENABLED=true
WEB_HOST=127.0.0.1
PORT=3000
WEB_PASSWORD=change-me-to-a-strong-password
WEB_SESSION_SECRET=generate-a-long-random-secret
```

The code accepts `WEB_PORT` and `PORT` for the dashboard port, with `PORT` taking precedence only when `WEB_PORT` is unset. `SERVER_PORT` is also recognized as a fallback. Set `WEB_ENABLED=false` to disable the dashboard.

## Configuration and runtime files

| Path | Purpose |
| --- | --- |
| `config.json` | Central bot settings, model pools, response behavior, disabled channels, and scheduled tasks |
| `models.json` | Custom model series |
| `system_prompt.txt` | Bot persona and system prompt |
| `logging.json` | Logging configuration |
| `memories.json` | Generated persistent AI memory; ignored by Git |
| `bot.log` | Runtime log file; ignored by Git |
| `lib/` | Generated and downloaded runtime media; ignored by Git |

Many settings can be changed at runtime through the Discord `/config` commands or the Web Config GUI. Changes made through those interfaces are saved to `config.json` and model configuration files.

## Common features

- `@mention` the bot or reply to one of its messages to prompt it directly.
- Use `/join` and `/leave` for voice channel conversations.
- Use `/clear` to clear channel history.
- Use `/pause_ai` and `/config_check` to manage AI state and inspect configuration.
- Use `/memories` to view remembered context.
- Use `/kick`, `/ban`, `/unban`, `/timeout`, and `/purge` for moderation.
- Use `/logs` and `/feedback` for diagnostics and feedback reactions.
- Use `/schedule_*`, `/series_*`, `/model_*`, `/category_*`, and `/compare_*` commands to manage advanced behavior.

Administrative commands require the invoking Discord user ID to be listed in `ADMINS`.

## Troubleshooting

### Missing-token errors

The process exits when `DISCORD_TOKEN` or `GEMINI_API_KEY` is not set. Verify both values in `.env` and restart with `npm start`.

### The bot is not seeing normal messages

Confirm that `Message Content Intent` is enabled in the Discord Developer Portal and granted in the application settings. Also confirm the bot can read and send messages in that channel.

### Gemini quota or rate-limit errors

Gemini Live and text-model calls can hit provider quota or rate limits. Check the quota and usage for the configured API project in Google AI Studio. The bot has model fallback and retry behavior, but provider limits can still prevent a response.

### The Web Config GUI does not open

- Check whether `WEB_ENABLED=false` is set.
- Confirm the configured `WEB_HOST` is reachable and the port is not blocked.
- Read the startup log for the bound address and authentication token.
- Set `WEB_PASSWORD` or configure Discord OAuth2 if the dashboard should be protected with persistent credentials.

### You found a bug or want to improve it

Open an issue or submit a pull request. For repository setup and contribution conventions, see [CONTRIBUTING.md](CONTRIBUTING.md).
