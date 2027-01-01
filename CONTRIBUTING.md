# Contributing to fuc-code

Thanks for helping. This guide covers running from source, how the code is organised, and how releases work.

## Run from source

You need [Bun](https://bun.sh) 1.1+.

```bash
git clone https://github.com/swarajchattaraj/fuc-cli.git
cd fuc-cli
bun install
bun run start          # run the CLI from source
bun test tests/        # run the tests
bun run typecheck      # TypeScript check
bun run build          # bundle to dist/cli.js (what npm ships)
```

When running from source, a `.env` in the repo folder is also read (after the project `.env`, before `~/.fuc/.env`). Copy `.env.example` to start. Never commit a real `.env`.

## How a request flows

```text
your message
    │
    ▼
streamText agent loop + tools for the current mode
    │
    ├── read / search / analyze / read-only shell ──► result goes straight back to the model
    │
    └── create / modify / delete file, mkdir, shell ──► staged (nothing written yet)
                                                         │
                                                         ▼
                                          approval screen: summary + diffs
                                                         │
                                                         ▼
                                       approved actions applied; snapshot kept for /undo
```

## Project layout

```
index.ts               CLI entry: session, -p, setup, doctor, init, telegram
core/
  env.ts               layered config loading, ~/.fuc/.env writing, key aliases
  context.ts           AGENTS.md project memory, @file mentions
  update.ts            cached, non-blocking npm update check
ai/
  providers.ts         provider table (keys, default models, base URLs), live model list
  ai.config.ts         model construction, cloud→local failover, retries, local server
  errors.ts            turns provider errors into actionable messages
modes/
  session/engine.ts    one agent turn: instructions, tools, streaming, usage
  session/repl.ts      interactive session, slash commands, approval and undo
  session/print.ts     non-interactive -p mode
  agent/               tools, staging (ToolExecutor), approval UI, diffs
  plan/                plan generation and selection
  ask/                 read-only toolset
  telegram/            Telegram bot
tui/                   banner, setup wizard, render helpers, spinner
tests/                 bun tests
```

## Guidelines

- **Bug fix?** Add a test in `tests/` that fails before your fix.
- Keep pull requests focused: one fix or feature each, with no unrelated reformatting.
- **Everything that changes the user's files must go through staging and approval.** Don't add tools that write directly.
- The terminal session and Telegram share one set of instructions and tools (`modes/session/engine.ts`: `buildInstructions`, `createModeTools`). Change agent behaviour there, not per surface.
- The npm build is a single bundled file. Avoid dependencies that read files from their own package folder at runtime (fonts, templates); they break when bundled.

## Known limitations

- The tests don't cover the interactive UI.
- `/undo` restores files only, not the effects of shell commands.
- Network tools go through `core/net-guard.ts`: only public http(s) addresses (every redirect is checked), capped response size, and web content is wrapped in `<untrusted_web_content>` with a prompt rule not to follow instructions in it. Keep new network tools on the same path.
- Free-tier providers (especially Groq) sometimes produce malformed tool calls. fuc-code retries these, but heavy use can still hit errors or rate limits.

## Releasing

1. Bump `version` in `package.json`. npm rejects a version that was already published.
2. Commit and push to `main`.
3. Publish, either way:
   - **Manually:** `npm publish`. This runs the tests and the build first, then asks for your 2FA approval.
   - **Automatically:** add an npm automation token as the repository secret `NPM_TOKEN`, then push a matching tag: `git tag v0.2.1 && git push --tags`. The GitHub Actions workflow tests, publishes, and attaches standalone binaries to a GitHub Release.

## Security

Never put real API keys, tokens, or `.env` contents in an issue or pull request. Report security problems (path traversal, shell injection, SSRF) privately to the maintainer instead of opening a public issue.
