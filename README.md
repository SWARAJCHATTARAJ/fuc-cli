# fuc-cli

A local coding agent with a Telegram interface. It reads your workspace, works with an OpenRouter or Groq model, and stages file and shell changes for you to review before anything gets applied.

Built on Bun and TypeScript, using the Vercel AI SDK for the agent loop and Telegraf for Telegram.

## Install

**Windows (PowerShell)**
```powershell
irm https://raw.githubusercontent.com/swarajchattaraj/fuc-cli/main/install.ps1 | iex
```

**macOS / Linux**
```bash
curl -fsSL https://raw.githubusercontent.com/swarajchattaraj/fuc-cli/main/install.sh | sh
```

**Or with npm** (Node.js 20+)
```bash
npm install -g fuc-code
```

Then open any project folder and run:

```bash
fuc-code
```

The first launch opens a 30-second setup: pick a provider, paste your API key (masked), and choose a model from the provider's live list. Settings are saved to `~/.fuc/.env`, so `fuc-code` (or just `fuc`) works in every folder. A free [OpenRouter key](https://openrouter.ai/keys) is the easiest way to start.

### Developing

```bash
bun install
bun run start        # run from source
bun test             # tests
bun run build        # bundle to dist/cli.js (what npm ships)
```

Releasing: bump `version` in `package.json`, then push a matching tag (`git tag v0.3.0 && git push --tags`). The GitHub Actions workflow tests, publishes to npm (needs the `NPM_TOKEN` repository secret), and attaches standalone binaries to the GitHub Release.

## What it does

- **Chat-style session.** Run `fuc-code` in any project and type what you want. The conversation keeps context between turns.
- **Three modes:** `agent` (edits code), `plan` (step-by-step plan you pick from, then executes), `ask` (read-only Q&A). Switch with `/agent`, `/plan`, `/ask`.
- **Nothing changes without you.** Every file edit is staged, summarized (`+12 -3`), and shown as a colored diff before it's written. Shell commands get their own confirmation.
- **`/undo`** reverts the last applied change set.
- **`@file` mentions** attach files or folders straight into your message.
- **`!command`** runs a shell command yourself and shares the output with the AI (e.g. `!npm test`, then "fix the failures").
- **Project memory:** `AGENTS.md` (also `FUC.md`, `CLAUDE.md`, `.cursorrules`) is loaded automatically. `/init` writes one for your project.
- **Scriptable:** `fuc-code -p "..."` prints an answer and exits; stdin is attached, so `git diff | fuc-code -p "write a commit message"` works.
- **Providers:** OpenCode Zen, OpenRouter, Groq, NVIDIA NIM, Zhipu, or a local model (llama.cpp, llamafile, Ollama). Switch live with `/provider` and `/model`.
- **Smart failover:** if the cloud provider is rate-limited or down, it switches to your local model and tells you. Config errors (bad key, retired model) are reported clearly instead of being hidden.
- **Ctrl+C stops the current task** without quitting. Press it twice to exit.
- **Token usage** after every turn, with session totals in `/cost`.
- **Telegram bot** (`fuc-code telegram`) to drive the agent from your phone.

## Usage

```bash
fuc-code                                   # interactive session
fuc-code "add input validation to signup"  # start with a request
fuc-code -m ask "where is auth handled?"   # start in ask mode
fuc-code -p "explain @src/index.ts"        # print answer and exit
git diff | fuc-code -p "write a commit message"
fuc-code --provider opencode --model big-pickle
fuc-code -y                                # auto-approve file edits (shell still asks)
fuc-code setup | doctor | init | telegram
```

### In-session commands

| Command | What it does |
|---|---|
| `/help` | all commands and shortcuts (`/` alone opens a picker) |
| `/agent` `/plan` `/ask` | switch mode, or `/ask <question>` once |
| `/model [id]` `/provider` | change model or provider for this session |
| `/setup` | change provider, key, and model (saved) |
| `/init` | generate `AGENTS.md` for this project |
| `/undo` | revert the last applied changes |
| `/clear` | start a fresh conversation |
| `/cost` | tokens and time used this session |
| `/yes` | toggle auto-approve for file edits |
| `/shell` | toggle whether the agent may propose shell commands |
| `/memory` `/doctor` `/exit` | project memory, config check, quit |

## How a request flows

```text
CLI or Telegram request
        |
        v
AI SDK agent + selected tools
        |
        +-- reads / analysis / web search / read-only shell --> immediate result
        |
        +-- file, folder, mutating shell command --> staged, pending approval
                                                |
                                                v
                                      you approve or reject
                                                |
                                                v
                                     approved actions get applied
```

Reads and diagnostic commands happen immediately. Anything that mutates your workspace gets staged first and waits for a yes.

## Modes

**Ask** — read-only questions about the codebase. Can save the answer as Markdown.

**Plan** — the agent breaks a task into steps, you pick which ones to run, it executes them, then everything goes through approval together.

**Agent** — a more open-ended loop that can read, analyze, and stage changes as it works through a task.

**Telegram** — same three modes, driven through chat instead of a terminal.

## Configuration

### Environment variables

The project supports three interchangeable AI providers:
- **openrouter**: Routes to many different hosted models. Great for variety and free-tier access (defaults to `openrouter/free`).
- **groq**: Groq's own hardware-hosted models. Great for speed and has a separate free tier.
- **local**: A self-hosted GGUF model via llama.cpp's `llama-server`. Runs entirely offline once loaded. Great for privacy, offline use, and no rate limits, though model quality depends on your hardware.

`fuc-code setup` handles this for you. To configure by hand, copy `.env.example` to `.env`. Config is read in this order (first wins): real environment variables, `./.env` in the current project, the install folder's `.env`, then `~/.fuc/.env`.

| Variable | Required for | Notes |
|---|---|---|
| `AI_PROVIDER` | everything model-backed | `opencode`, `openrouter`, `groq`, `nvidia`, `zhipu`, or `local` (default: `openrouter`) |
| `OPENCODE_API_KEY` | OpenCode Zen | required when `AI_PROVIDER=opencode` |
| `OPENCODE_DEFAULT_MODEL` | OpenCode Zen | optional; defaults to `big-pickle` |
| `OPENROUTER_API_KEY` | OpenRouter | required when `AI_PROVIDER=openrouter` |
| `OPENROUTER_DEFAULT_MODEL` | OpenRouter | optional; code permits `openrouter/free` or any model ID ending in `:free` |
| `GROQ_API_KEY` | Groq | required when `AI_PROVIDER=groq` |
| `GROQ_DEFAULT_MODEL` | Groq | optional; defaults to `openai/gpt-oss-20b` |
| `LOCAL_MODEL_BASE_URL` | Local | optional; defaults to `http://127.0.0.1:8080/v1` |
| `LOCAL_MODEL_NAME` | Local | optional |
| `LOCAL_MODEL_API_KEY` | Local | optional |
| `LOCAL_SERVER_EXE` / `LOCAL_MODEL_FILE` | Local | optional; lets fuc-code start a llamafile server automatically |
| `FUC_LOCAL_FALLBACK` | — | `0` disables cloud → local failover |
| `FIRECRAWL_API_KEY` | web research | only needed if you want the agent to search or crawl the web |
| `TELEGRAM_BOT_TOKEN` | Telegram mode | from BotFather |
| `TELEGRAM_OWNER_ID` | Telegram mode | the only chat ID allowed to use the bot |
| `SKILLS_DIRS` | — | optional, semicolon-delimited paths to skill directories |
| `FUC_ALLOW_SHELL` | shell execution | off by default; set to `1` to let the agent stage shell commands at all |
| `FUC_MAX_TOOL_OUTPUT_CHARS` | — | optional; maximum characters returned by a read-only tool, default 6000 |
| `FUC_MAX_DEPTH` | — | optional; max directory traversal depth during search/list/analyze, default 10 |
| `FUC_MAX_FILES` | — | optional; max files processed during traversal, default 5000 |

Never commit your real `.env`. Only `.env.example` with placeholder values belongs in the repo.

## Permission model

The agent can read your workspace freely. It cannot write, delete, or run shell commands without your explicit approval:

- File and folder changes are staged first. You see a diff before anything is written.
- Shell commands are disabled by default, on top of the approval gate. You have to opt in with `FUC_ALLOW_SHELL=1`, and even then, each command needs its own separate confirmation, shown in full, not folded into a general "approve all" for file changes.
- All file operations, including reads from configured skill directories, are restricted to the configured workspace directory using real path resolution, not string matching, so symlinks pointing outside the workspace are rejected. Read-only tool results are capped at 6,000 characters by default; directory traversal depth and file-count limits are configurable via `FUC_MAX_DEPTH` (default 10) and `FUC_MAX_FILES` (default 5000).

## Known limitations

This is an early-stage project under active work. Current state, honestly:

- **The test suite is small.** `bun test` covers path containment, the shell gate, planning, undo, `@file` mentions, and failover, but not the interactive UI.
- **`/undo` restores files only.** Shell commands the agent ran are not reverted.
- **Terminal and Telegram run separate agent implementations.** Telegram doesn't share `modes/agent/orchestrator.ts` with the terminal, it spins up its own `ToolLoopAgent` instance in `modes/telegram/agent-run.ts`. Both are currently correct, but a fix applied to one path isn't guaranteed to apply to the other. Keep this in mind if you're patching agent behavior, check both paths.
- **Web fetch and Firecrawl results are not yet treated as untrusted content.** There's no SSRF protection (blocking private/internal addresses), response size limiting, or an explicit instruction telling the model not to treat scraped page content as commands. Be cautious with web research enabled against content you don't control.

## Project layout

```
index.ts                 CLI entry point (session, -p, setup, doctor, init, telegram)
core/                    config loading, AGENTS.md memory, @file mentions
modes/session/           interactive session, slash commands, print mode
tui/                     banner, setup wizard, rendering, spinner
ai/                      providers, model config, failover, error messages
modes/cli.ts             terminal sub-mode menu
modes/agent/             agent tools, staging, approval, diff view
modes/ask/                read-only Q&A
modes/plan/                plan generation, selection, execution, web tools
modes/telegram/           Telegram commands, sessions, approval UI
```

## Contributing

If you're fixing a bug, add a small test that reproduces it first if the project has a test runner set up. Keep pull requests focused, one fix or one feature at a time, and don't fold in unrelated formatting changes.

## Security

Do not open an issue with real API keys, tokens, or `.env` contents. If you find a security problem (path traversal, shell injection, SSRF through the web tools), report it privately rather than filing a public issue.
