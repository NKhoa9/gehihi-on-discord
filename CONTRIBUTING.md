# Contributing

Thanks for helping improve this random Discord bot. Contributions that make setup clearer, behavior more reliable, or the codebase easier to maintain are all welcome.

## Before you start

- Read [readme.md](readme.md) for project setup and runtime behavior.
- [codebase_brief.md](codebase_brief.md) is a useful architecture and feature overview.
- Do not commit secrets or generated runtime state.
- Keep changes focused. This project uses JavaScript application code and Markdown documentation side by side, so make sure a fix or feature is in the appropriate place.

## Local setup

1. Fork and clone the repository.
2. From the repository root, install dependencies:

   ```bash
   npm install
   ```

   A clean install using the lockfile can use `npm ci`.

3. Copy `.env.example` to `.env` and fill in the credentials needed for the work you are testing.

   ```env
   DISCORD_TOKEN=your-discord-bot-token
   GEMINI_API_KEY=your-gemini-api-key
   ADMINS=your-discord-user-id
   ```

   `DISCORD_TOKEN` and `GEMINI_API_KEY` are required by the process. `ADMINS` is optional but needed to test admin commands.

4. Start the bot:

   ```bash
   npm start
   ```

There is currently no `npm test`, lint, build, or test script in `package.json`. The existing validation is primarily manual startup and Discord/Web dashboard behavior testing.

## Repository layout

- `bot.js` - Discord client setup, message handling, slash commands, and runtime startup.
- `voice.js` - Gemini Live voice and audio pipeline.
- `src/ai/` - Gemini provider and model routing.
- `src/core/` - Configuration, channel control, memory, scheduling, triggers, feedback, emojis, and Discord UI.
- `src/media/` - Attachment and image handling.
- `src/utils/` - Shared configuration and logging helpers.
- `src/web/` - Built-in HTTP dashboard, authentication, and static frontend.
- `config.json` - Default and saved runtime configuration.
- `models.json` - Model series configuration.
- `system_prompt.txt` - Core bot persona and instructions.
- `logging.json` - Logging settings.

Generated state such as `.env`, `node_modules/`, `bot.log`, `memories.json`, and `lib/` content is ignored and should not be included in changes unless a specific addition is intentional.

## Development conventions

### JavaScript

- The project uses ES modules; package metadata sets `"type": "module"`.
- Follow the style already used in the file you are changing: 2-space indentation, semicolons, and descriptive function names.
- Reuse existing helpers for configuration, logging, model routing, and Discord interactions before introducing a new utility.
- Keep API keys and tokens out of source, logs, embeds, and test fixtures.
- Preserve graceful behavior for missing or invalid configuration where the existing module already handles it.

### Configuration

- Put persistent user-facing settings in `config.json` or `models.json` and expose them through the established `/config`, `/series_*`, or `/model_*` flows when appropriate.
- Shared configuration fields and validation should be reflected in `src/core/config_schema.js`.
- Environment-only secrets belong in `.env`.
- Update `.env.example` when adding a supported environment variable.
- Do not remove or overwrite generated runtime settings merely to test a change.

### Features

- Discord slash-command registrations live in `bot.js`. Keep command definitions and interaction handlers consistent.
- Add new Discord intents or partials only if the feature requires them, and document privileged intent requirements in `readme.md`.
- Keep prompt changes in `system_prompt.txt` unless they are generated or contextual data assembled by the code.
- Attachment, memory, scheduling, voice, and web behavior has separate modules; avoid placing unrelated logic into `bot.js`.

## Making a change

1. Create a branch with a short, descriptive name.
2. Make the smallest change that addresses the issue.
3. Avoid unrelated formatting or broad refactoring.
4. Update related documentation and `.env.example` entries when behavior or setup changes.
5. Run a manual check appropriate to the change:

   ```bash
   npm start
   ```

   Also use Discord or the Web Config GUI to exercise the affected command or setting. For a JavaScript syntax-only check, Node.js can check an individual file:

   ```bash
   node --check bot.js
   node --check path/to/changed-file.js
   ```

No automated test suite is currently configured, so a pull request should describe exactly what it changed and how it was tested.

## Pull requests

- Keep the title concise and describe the user-visible or maintenance impact.
- In the description, include:
  - the problem or requested improvement,
  - what changed,
  - manual test steps,
  - any provider, Discord permission, or configuration requirements for testing,
  - known limitations or follow-up work.
- Do not include `.env`, tokens, API keys, `memories.json`, `bot.log`, or generated `lib/` files.
- Preserve the project's informal tone in user-facing documentation unless a change needs precise operational instructions.

For bugs or feature requests that are not ready for code, open an issue in the repository and include enough detail to reproduce or evaluate the request.
