# fuc-code

[![npm](https://img.shields.io/npm/v/fuc-code?color=ac9cc1&label=npm)](https://www.npmjs.com/package/fuc-code)
[![license](https://img.shields.io/badge/license-MIT-ac9cc1)](LICENSE)
![status](https://img.shields.io/badge/status-beta-fcd34d)

**An AI coding agent for your terminal.** Ask it to build, fix, or explain code in plain English. It reads your project, proposes changes, and **nothing is written until you approve it**.

Free to use: bring your own API key from a free provider (OpenRouter, Groq), a paid one (OpenCode Zen, NVIDIA, Zhipu), or run a model on your own computer.

<p align="center">
  <img src="https://raw.githubusercontent.com/swarajchattaraj/fuc-cli/main/docs/demo.svg" alt="fuc-code adding a discount option to a function, showing the diff, and applying it after approval" width="800">
</p>

```bash
npm install -g fuc-code
cd your-project
fuc-code
```

> **Beta.** fuc-code works well for everyday coding tasks, but expect some rough edges, especially with free models. Found a bug? [Open an issue](https://github.com/swarajchattaraj/fuc-cli/issues).

---

## Contents

- [Install](#install)
- [First run](#first-run)
- [Everyday use](#everyday-use)
- [Commands](#commands)
- [Choosing a model](#choosing-a-model)
- [Safety](#safety)
- [Configuration](#configuration)
- [Telegram (control it from your phone)](#telegram-control-it-from-your-phone)
- [Troubleshooting](#troubleshooting)
- [Update and uninstall](#update-and-uninstall)

---

## Install

Pick one:

**Windows** (PowerShell)
```powershell
irm https://raw.githubusercontent.com/swarajchattaraj/fuc-cli/main/install.ps1 | iex
```

**macOS / Linux**
```bash
curl -fsSL https://raw.githubusercontent.com/swarajchattaraj/fuc-cli/main/install.sh | sh
```

**Any system with Node.js 20+**
```bash
npm install -g fuc-code
```

Check it worked:
```bash
fuc-code --version
```

## First run

Open a terminal **inside your project folder** and run:

```bash
fuc-code
```

The first time, a short setup appears:

1. **Pick a provider.** New to this? Choose **OpenRouter**: it's free.
2. **Paste your API key.** Setup shows where to get one. For OpenRouter, sign up at [openrouter.ai/keys](https://openrouter.ai/keys) and click *Create key*. The key is hidden as you type.
3. **Pick a model** from the list. Models marked `free` cost nothing.
4. **Allow shell commands?** Say yes if you want the agent to *suggest* commands like `npm install`. Each one still asks for your OK.

Setup checks the key with a tiny test request, then saves everything to `~/.fuc/.env`. You only do this once. After that, `fuc-code` works in any folder.

Change your settings any time with `fuc-code setup`, or `/setup` inside a session.

## Everyday use

Type what you want, the way you'd ask a teammate:

```text
add a dark mode toggle to the settings page
why does the login test fail?
explain what src/server.ts does
rename getUser to fetchUser everywhere
```

**Three modes.** Switch with `/agent`, `/plan`, or `/ask`:

| Mode | What it does | Changes files? |
|---|---|---|
| **agent** (default) | Investigates, edits files, suggests commands | Yes, after you approve |
| **plan** | Writes a step-by-step plan, you tick the steps to run, then it does them | Yes, after you approve |
| **ask** | Answers questions about your code | Never |

**Shortcuts:**

| Type | What happens |
|---|---|
| `@path/to/file` | Attaches that file (or folder listing) to your message, e.g. `fix the bug in @src/cart.ts` |
| `!command` | Runs a command yourself and shows the output to the AI, e.g. `!npm test`, then "fix the failures" |
| `/` | Opens a menu of all commands |
| `Ctrl+C` | Stops the current task without quitting. Press it twice to exit. |

**Teach it about your project.** Run `/init` once. It writes an `AGENTS.md` file describing your project: how to run it, test it, and code conventions. fuc-code reads it automatically every time. It also reads `FUC.md`, `CLAUDE.md`, and `.cursorrules` if present.

**Use it in scripts.** `-p` prints one answer and exits. Anything piped in is included:

```bash
fuc-code -p "summarize what this project does"
git diff | fuc-code -p "write a commit message for this"
cat error.log | fuc-code -p "what caused this crash?"
```

**More ways to start:**

```bash
fuc-code "add tests for the cart module"       # start with a request
fuc-code -m ask "where is auth handled?"       # start in ask mode
fuc-code --model z-ai/glm-5.3:free             # use a different model this time
fuc-code -y                                    # auto-approve file edits (commands still ask)
```

## Commands

Type these inside a session:

| Command | What it does |
|---|---|
| `/help` | Show all commands and shortcuts |
| `/agent`, `/plan`, `/ask` | Switch mode. `/ask <question>` asks once without switching. |
| `/model [id]` | Change the model for this session |
| `/provider` | Change the provider for this session |
| `/setup` | Change provider, key, and model (saved for next time) |
| `/init` | Create an `AGENTS.md` for this project |
| `/undo` | Revert the files changed by the last approved change |
| `/clear` | Start a fresh conversation |
| `/cost` | Tokens and time used this session |
| `/yes` | Toggle auto-approve for file edits |
| `/shell` | Toggle whether the agent may suggest shell commands |
| `/memory` | Show which project instruction files are loaded |
| `/doctor` | Check your setup |
| `/telegram` | Run the Telegram bot until ctrl+c, then return to the session |
| `/compact` | Summarise the conversation so far to free up context (also happens automatically) |
| `/mcp` | Show connected MCP servers and their tools |
| `/exit` | Quit |

From your normal terminal:

| Command | What it does |
|---|---|
| `fuc-code` | Start a session (`fuc` works too) |
| `fuc-code setup` | Change provider, key, and model |
| `fuc-code doctor` | Check your setup (never prints your keys) |
| `fuc-code init` | Create `AGENTS.md` for the current project |
| `fuc-code telegram` | Start the Telegram bot |
| `fuc-code --help` | All options |

## Choosing a model

| Provider | Cost | Get a key | Good for |
|---|---|---|---|
| **OpenRouter** | Free models available (names end in `:free`) | [openrouter.ai/keys](https://openrouter.ai/keys) | **Best place to start** |
| **Groq** | Free tier | [console.groq.com/keys](https://console.groq.com/keys) | Very fast, but small free limits |
| **OpenCode Zen** | Paid credits | [opencode.ai/auth](https://opencode.ai/auth) | Top coding models |
| **NVIDIA NIM** | Free credits | [build.nvidia.com](https://build.nvidia.com) | Hosted open models |
| **Zhipu (GLM)** | Varies | [open.bigmodel.cn](https://open.bigmodel.cn) | GLM models |
| **Local** | Free, offline | No key needed | Privacy. Runs on your PC with Ollama, llama.cpp, or llamafile |

**Tips**
- Free models are slower and less reliable than paid ones. If a model gives poor answers or fails often, try another with `/model`.
- **Groq's free tier** allows only about 100 requests a day per model, and each agent step uses one.
- **OpenCode Zen's free models only work inside the OpenCode app.** Use its paid models with fuc-code.
- **Local models:** start Ollama (`ollama serve`), then pick *Local* in setup with the URL `http://127.0.0.1:11434/v1`.

**Automatic backup:** if your cloud provider is rate-limited or down and you have a local model configured, fuc-code switches to it and tells you. Turn this off with `FUC_LOCAL_FALLBACK=0`.

## Safety

fuc-code can **read** your project freely. It **cannot change anything without your approval**:

- **File changes are staged first.** You see a summary (`+18 -2`) and can view colored diffs, then approve all, review one by one, or discard.
- **Shell commands are off until you allow them**, and every command is shown in full and needs its own *Run it* confirmation, even when you've approved all file changes.
- **`/undo`** puts files back the way they were before the last approved change. It can't undo shell commands.
- **It stays inside your project folder.** Paths outside it, including symlinks pointing outside, are refused. `.env` files, `node_modules`, and `.git` are excluded from search.
- **Your keys stay on your computer** in `~/.fuc/.env`, and are only sent to the provider you chose. `fuc-code doctor` never prints them.

## Configuration

`fuc-code setup` handles everything for most people. To configure by hand, set these as environment variables or in a `.env` file.

fuc-code reads settings in this order, and the first one found wins:
1. Environment variables
2. `.env` in your current project folder
3. `~/.fuc/.env` (written by `fuc-code setup`)

| Variable | What it's for |
|---|---|
| `AI_PROVIDER` | `openrouter`, `groq`, `opencode`, `nvidia`, `zhipu`, or `local` |
| `OPENROUTER_API_KEY`, `OPENROUTER_DEFAULT_MODEL` | OpenRouter key and model (default `openrouter/free`) |
| `GROQ_API_KEY`, `GROQ_DEFAULT_MODEL` | Groq key and model (default `openai/gpt-oss-120b`) |
| `OPENCODE_API_KEY`, `OPENCODE_DEFAULT_MODEL` | OpenCode Zen key and model |
| `NVIDIA_API_KEY`, `NVIDIA_DEFAULT_MODEL` | NVIDIA NIM key and model |
| `ZHIPU_API_KEY`, `ZHIPU_DEFAULT_MODEL` | Zhipu key and model |
| `LOCAL_MODEL_BASE_URL`, `LOCAL_MODEL_NAME` | Local server URL (default `http://127.0.0.1:8080/v1`) and model name |
| `LOCAL_SERVER_EXE`, `LOCAL_MODEL_FILE` | Optional: lets fuc-code start a llamafile server for you |
| `FUC_LOCAL_FALLBACK` | `0` turns off switching to the local model when the cloud fails |
| `FUC_ALLOW_SHELL` | `1` lets the agent suggest shell commands (each still needs approval) |
| `FIRECRAWL_API_KEY` | Optional: lets the agent search the web ([firecrawl.dev](https://firecrawl.dev)) |
| `FUC_MAX_TOOL_OUTPUT_CHARS` | Max characters per tool result sent to the model (default 6000) |
| `FUC_MAX_DEPTH`, `FUC_MAX_FILES` | Folder search limits (defaults 10 and 5000) |
| `SKILLS_DIRS` | Extra folders containing `SKILL.md` files, separated by `;` |
| `FUC_NO_UPDATE_CHECK` | `1` turns off the "update available" notice |
| `FUC_NO_BANNER` | `1` shows a compact header instead of the big logo |
| `FUC_PLAIN` | `1` turns off the cheeky "Really fuced up" / "You damn good fucer" lines (for work or demos) |

## Telegram (control it from your phone)

Each person uses their own bot, and their own keys for the AI provider and Firecrawl.

1. In Telegram, message [@BotFather](https://t.me/BotFather), send `/newbot`, and copy the **token** it gives you.
2. Message [@userinfobot](https://t.me/userinfobot) to get your numeric **chat ID**.
3. Run `fuc-code setup`. Under **Optional extras**, pick **Telegram bot** and paste both. The token is checked with Telegram and saved to your `~/.fuc/.env`.
4. In your project folder, run `fuc-code telegram` (or type `/telegram` inside a session), then open your bot in Telegram and confirm the workspace.

In the chat, use `/ask <question>`, `/agent <task>`, `/plan <goal>` and `/cancel`. Agent changes wait for you to tap **Accept** before anything is written.

Only your chat ID can use the bot. Sessions end after 15 minutes of inactivity, or send `/cancel`.

## MCP servers (extra tools)

fuc-code can use [MCP](https://modelcontextprotocol.io) servers, which give the agent extra tools such as GitHub, databases or a browser. Put them in `~/.fuc/mcp.json`. It's the same format as Claude Desktop and Cursor, so you can copy your config across:

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "your-token" }
    },
    "docs": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer your-token" } }
  }
}
```

- MCP tools are used in **agent** mode. Type `/mcp` to see which servers connected and what tools they offer.
- MCP tools run straight away and can do anything, so fuc-code **asks before each call**: allow once, allow for the rest of the session, or deny. Add `"trust": true` to a server to skip the question.
- Only your own `~/.fuc/mcp.json` is read. A project folder can't add servers, so a cloned repository can't start programs on your computer.

## Troubleshooting

Run **`fuc-code doctor`** first. It checks your setup and tells you what's missing.

| Message | Fix |
|---|---|
| `not configured` / `API key is not set` | Run `fuc-code setup` |
| `rejected the API key` | The key is wrong or expired. Make a new one and run `fuc-code setup` |
| `can't use this model` / `decommissioned` | The provider retired that model. Pick another with `/model` or `fuc-code setup` |
| `daily rate limit reached` | You used today's free quota. Wait, or switch with `/model` or `/provider` |
| `per-minute rate limit reached` | Wait a few seconds and try again. Shorter requests help |
| `free models only work inside the OpenCode app` | Use a paid OpenCode Zen model, or switch to OpenRouter |
| `certificate is not yet valid` | Your computer's clock is wrong. On Windows: *Settings → Time & language → Date & time → Sync now* |
| `No local model server is running` | Start Ollama or llama-server, or check `LOCAL_MODEL_BASE_URL` |
| `fuc-code: command not found` | Close and reopen your terminal. If it persists, make sure npm's global folder is on your PATH (`npm prefix -g`) |
| Answers are poor or the agent loops | Try a stronger model with `/model`, use `/clear` to start fresh, or give more detail and `@file` the relevant files |

## Update and uninstall

```bash
npm install -g fuc-code@latest   # update (fuc-code tells you when one is available)
npm uninstall -g fuc-code        # uninstall
```

To also remove your saved settings, delete the `~/.fuc` folder.

---

**Contributing:** see [CONTRIBUTING.md](CONTRIBUTING.md). **License:** [MIT](LICENSE).
