# Contributing to fuc-code

Thanks for wanting to make fuc-code less fuced up. This guide covers running from source, how the code fits together, the rules that keep users safe, and how releases work.

## Run from source

You need [Bun](https://bun.sh) 1.1+.

```bash
git clone https://github.com/swarajchattaraj/fuc-cli.git
cd fuc-cli
bun install
bun run start          # run the CLI from source
bun test tests/        # run the tests
bun run typecheck      # TypeScript check
bun run build          # bundle to dist/ (index.js plus lazily loaded chunks; what npm ships)
```

When running from source, a `.env` in the repo folder is also read (after the project `.env`, before `~/.fuc/.env`). Copy `.env.example` to start. Never commit a real `.env`, unless you enjoy rotating keys.

## How a request flows

```text
your message
    │
    ▼
streamText agent loop + tools for the current mode
    │
    ├── read / search / analyze / read-only shell ──► result goes straight back to the model
    │
    ├── web_search / web_crawl / fetch_url ──► public URLs only (core/net-guard.ts),
    │                                           result wrapped as untrusted content
    │
    ├── MCP tool ──► asks the user first (unless the server is trusted), then runs
    │
    └── edit / create / modify / delete file, mkdir, shell ──► staged (nothing written yet)
                                                         │
                                                         ▼
                                          approval screen: summary + diffs
                                                         │
                                                         ▼
                                       approved actions applied; snapshot kept for /undo
```

Long conversations are summarised by `modes/session/compact.ts` before they outgrow the model, instead of being chopped off.

## Project layout

```text
index.ts               CLI entry: session, -p, setup, doctor, init, telegram
core/
  env.ts               layered config loading, ~/.fuc/.env writing, key aliases
  context.ts           AGENTS.md project memory, @file mentions
  net-guard.ts         public-URL-only fetching, redirect checks, untrusted-content wrapping
  mcp.ts               MCP servers from ~/.fuc/mcp.json, per-call approval
  voice.ts             "Really fuced up" / "You damn good fucer" (FUC_PLAIN=1 turns off)
  update.ts            cached, non-blocking npm update check
ai/
  providers.ts         provider table (keys, default models, key-check URLs, setup steps)
  ai.config.ts         model construction, cloud→local failover, retries, local server
  errors.ts            turns provider errors into messages that say what to do
modes/
  session/engine.ts    one agent turn: instructions, tools (shared with Telegram), streaming
  session/repl.ts      interactive session, slash commands, approval, undo, MCP prompt
  session/compact.ts   summarising long conversations
  session/print.ts     non-interactive -p mode
  agent/               tools, staging (ToolExecutor), edit_file matching (text-edit.ts), approval UI, diffs
  plan/                plan generation, selection, web tools
  ask/                 read-only toolset
  telegram/            Telegram bot (uses session/engine.ts for instructions and tools)
tui/
  input.ts             input line: history, Tab completion, multi-line
  setup.ts             guided setup: keys, Telegram, Firecrawl
  render.ts, spinner.ts, banner.ts
tests/                 bun tests (fixtures/ has a tiny MCP server)
```

## Rules of the house

- **Bug fix?** Add a test in `tests/` that fails before your fix. No test, no merge, no hard feelings.
- Keep pull requests focused: one fix or feature each, no drive-by reformatting.
- **Anything that changes the user's files goes through staging and approval.** Don't add tools that write directly. The only exception is MCP, which asks before every call instead.
- **Edit files with exact replacements.** `edit_file` changes only what it matches. `modify_file` refuses files too large for the model to have read whole; keep it that way, because full rewrites of half-read files are how code quietly disappears.
- **One agent brain.** The terminal session and Telegram share instructions and tools (`modes/session/engine.ts`: `buildInstructions`, `createModeTools`). Change agent behaviour there, not per surface.
- **Network tools go through `core/net-guard.ts`:** public http(s) addresses only (every redirect is checked), capped response size, and web content wrapped in `<untrusted_web_content>`. New network tools use the same path.
- **Keep startup fast.** Heavy libraries (Telegram, Firecrawl, the MCP client, the markdown renderer) are loaded with `await import()` when first needed. Don't import them at the top of anything the session loads at startup.
- **Keep the voice in `core/voice.ts`.** Cheeky lines go there so `FUC_PLAIN=1` can turn them all off. Print mode (`-p`) stays plain for scripts.
- The npm build is bundled. Avoid dependencies that read files from their own package folder at runtime (fonts, templates); they break when bundled.

## Known limitations

- The interactive UI is tested with simulated key presses, not a real terminal. Try your change by hand too.
- `/undo` restores files only, not the effects of shell commands or MCP tools.
- MCP tools are available in the terminal session only, not over Telegram yet.
- Free-tier providers (especially Groq) sometimes produce malformed tool calls or show code without saving it. fuc-code retries and nudges, but heavy use can still hit errors or rate limits.

## Releasing

1. Bump `version` in `package.json` (`npm version patch --no-git-tag-version`). npm rejects a version that was already published.
2. Commit and push to `main`.
3. Publish, either way:
   - **Manually:** `npm publish`. It runs the tests and the build first, then asks for your 2FA approval. If it says `404 Not Found`, your npm login expired: run `npm login` and try again.
   - **Automatically:** add an npm automation token as the repository secret `NPM_TOKEN`, then push a matching tag: `git tag v0.2.4 && git push --tags`. The GitHub Actions workflow tests, publishes, and attaches standalone binaries to a GitHub Release.

## Security

Never put real API keys, tokens, or `.env` contents in an issue or pull request. Report security problems (path traversal, shell injection, SSRF, prompt injection) privately to the maintainer instead of opening a public issue.
