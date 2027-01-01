# fuc-code

[![npm](https://img.shields.io/npm/v/fuc-code?color=ac9cc1&label=npm)](https://www.npmjs.com/package/fuc-code)
[![license](https://img.shields.io/badge/license-MIT-ac9cc1)](LICENSE)
![status](https://img.shields.io/badge/status-beta-fcd34d)

**An AI coding agent that lives in your terminal and does the boring parts.** Tell it what you want in plain English: build it, fix it, explain it. It reads your project, proposes changes, and **touches nothing until you say yes**. It's cheeky, not reckless.

It's free to run. Bring a free key (OpenRouter, Groq), a paid one (OpenCode Zen, NVIDIA, Zhipu), or run a model on your own machine and pay nobody.

<p align="center">
  <img src="https://raw.githubusercontent.com/swarajchattaraj/fuc-cli/main/docs/demo.svg" alt="fuc-code session: the request is typed with Tab completing the file name, the agent edits one line of src/cart.ts, the diff is shown, the change is approved, and fuc-code says You damn good fucer" width="800">
</p>

```bash
npm install -g fuc-code
cd your-project
fuc-code
```

> **Beta.** It handles everyday coding well. Free models are free for a reason, though, so expect the odd hiccup. Found a bug? [Open an issue](https://github.com/swarajchattaraj/fuc-cli/issues) and we'll fuc it right up. Properly, this time.

---

## Contents

- [Install](#install)
- [First run](#first-run)
- [Everyday use](#everyday-use)
- [Commands](#commands)
- [Choosing a model](#choosing-a-model)
- [Safety](#safety)
- [Configuration](#configuration)
- [Telegram (boss it around from your phone)](#telegram-boss-it-around-from-your-phone)
- [MCP servers (more toys)](#mcp-servers-more-toys)
- [When things get fuced up](#when-things-get-fuced-up)
- [Update and uninstall](#update-and-uninstall)

---

## Install

Pick your poison:

**Windows** (PowerShell)
```powershell
irm https://raw.githubusercontent.com/swarajchattaraj/fuc-cli/main/install.ps1 | iex
```

**macOS / Linux**
```bash
curl -fsSL https://raw.githubusercontent.com/swarajchattaraj/fuc-cli/main/install.sh | sh
```

**Anything with Node.js 20+**
```bash
npm install -g fuc-code
```

Did it work?
```bash
fuc-code --version
```

## First run

Open a terminal **inside your project folder** and run:

```bash
fuc-code
```

The first time, setup holds your hand. No docs, no guesswork:

1. **Pick a provider.** No idea? Pick **OpenRouter**. It's free and it works.
2. **Get a key.** Setup shows a box with exact steps for your provider and offers to open the right page in your browser. Paste the key; it's hidden as you type.
3. **Key check.** It's checked on the spot. Pasted half of it? You'll know now, not ten minutes later.
4. **Pick a model** from the live list. Models marked `free` cost nothing.
5. **Shell commands?** Say yes if you want the agent to *suggest* things like `npm install`. Every single one still asks first.
6. **Optional extras:** a **Telegram bot** so you can code from the toilet, and **web search** (Firecrawl). Same deal: step-by-step boxes, browser links, paste, done.

Everything is saved to `~/.fuc/.env` on your machine: your keys, your quota, nobody else's. Do it once and `fuc-code` works in every folder.

Changed your mind? `fuc-code setup`, or `/setup` inside a session.

## Everyday use

Talk to it like a teammate who never gets tired of your nonsense:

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
| **plan** | Writes a step-by-step plan, you tick the steps, then it does them | Yes, after you approve |
| **ask** | Answers questions about your code | Never. Look, don't touch. |

**Shortcuts:**

| Type | What happens |
|---|---|
| `@path/to/file` | Attaches that file (or a folder listing), e.g. `fix the bug in @src/cart.ts` |
| `!command` | Runs a command yourself and shows the output to the AI, e.g. `!npm test`, then "fix the failures" |
| `/` | Opens a menu of every command |
| `↑` / `↓` | Scroll through what you typed before, even from yesterday's session |
| `Tab` | Completes `/commands` and `@file` paths |
| `\` then `Enter` | Carries on typing on a new line. Pasting a multi-line block works too. |
| `Ctrl+C` | Stops the current task without quitting. Press it twice to leave. |

While it works, the spinner keeps you posted: `step 3 · 4.2k tokens · 12s`. When a change goes in cleanly, it tells you you're a *damn good fucer*. You're welcome.

**Teach it your project.** Run `/init` once. It writes an `AGENTS.md` describing how to run, test and style your code, and reads it every time after that. It also picks up `FUC.md`, `CLAUDE.md` and `.cursorrules` if you have them.

**Long chats.** When a conversation gets long, fuc-code summarises the older part, so it remembers what you were doing without blowing the model's limits. Type `/compact` to do it yourself.

**Use it in scripts.** `-p` prints one answer and exits. Anything piped in comes along:

```bash
fuc-code -p "summarize what this project does"
git diff | fuc-code -p "write a commit message for this"
cat error.log | fuc-code -p "what caused this crash?"
```

**More ways to start:**

```bash
fuc-code "add tests for the cart module"       # start with a request
fuc-code -m ask "where is auth handled?"       # start in ask mode
fuc-code --model z-ai/glm-5.3:free             # a different model, just this once
fuc-code -y                                    # auto-approve file edits (commands still ask)
```

## Commands

Inside a session:

| Command | What it does |
|---|---|
| `/help` | All commands and shortcuts |
| `/agent`, `/plan`, `/ask` | Switch mode. `/ask <question>` asks once without switching. |
| `/model [id]` | Change the model for this session |
| `/provider` | Change the provider for this session |
| `/setup` | Change provider, keys and extras (saved for next time) |
| `/init` | Write an `AGENTS.md` for this project |
| `/undo` | Put back the files from the last approved change |
| `/compact` | Summarise the conversation to free up room (also happens automatically) |
| `/clear` | Start fresh. Clean slate, no judgement. |
| `/cost` | Tokens, time, and how full the conversation is |
| `/yes` | Toggle auto-approve for file edits |
| `/shell` | Toggle whether the agent may suggest shell commands |
| `/memory` | Show which project instruction files are loaded |
| `/mcp` | Show connected MCP servers and their tools |
| `/telegram` | Run the Telegram bot until Ctrl+C, then come back here |
| `/doctor` | Check your setup |
| `/exit` | Leave |

Typed `fuc-code telegram` inside a session by mistake? It catches that and points you at `/telegram`. Everyone does it.

From your normal terminal:

| Command | What it does |
|---|---|
| `fuc-code` | Start a session (`fuc` works too) |
| `fuc-code setup` | Change provider, keys and extras |
| `fuc-code doctor` | Check your setup (never prints your keys) |
| `fuc-code init` | Write `AGENTS.md` for the current project |
| `fuc-code telegram` | Start the Telegram bot |
| `fuc-code --help` | Every option |

## Choosing a model

| Provider | Cost | Get a key | Good for |
|---|---|---|---|
| **OpenRouter** | Free models available (names end in `:free`) | [openrouter.ai/keys](https://openrouter.ai/keys) | **Start here** |
| **Groq** | Free tier | [console.groq.com/keys](https://console.groq.com/keys) | Stupidly fast, stingy limits |
| **OpenCode Zen** | Paid credits | [opencode.ai/auth](https://opencode.ai/auth) | Top coding models |
| **NVIDIA NIM** | Free credits | [build.nvidia.com](https://build.nvidia.com) | Hosted open models |
| **Zhipu (GLM)** | Varies | [open.bigmodel.cn](https://open.bigmodel.cn) | GLM models |
| **Local** | Free, offline | No key needed | Privacy nerds. Runs on your PC with Ollama, llama.cpp or llamafile |

**Tips from people who learned the hard way**

- Free models are slower and flakier than paid ones. If one keeps fumbling, swap it with `/model`.
- Free models sometimes *show* you code and swear they saved it. fuc-code notices and tells them, once, to actually do it.
- **Groq's free tier** gives roughly 100 requests a day per model, plus a low per-minute cap. Each agent step is a request, so big tasks hit the wall fast.
- **OpenCode Zen's free models only work inside the OpenCode app.** Use its paid models here.
- **Local models:** start Ollama (`ollama serve`), then pick *Local* in setup with `http://127.0.0.1:11434/v1`.

**Automatic backup:** if your cloud provider is rate-limited or down and you have a local model set up, fuc-code switches to it and tells you. Turn that off with `FUC_LOCAL_FALLBACK=0`.

## Safety

The name is rude. The behaviour isn't. fuc-code can **read** your project freely, but it **can't change anything without your approval**:

- **File changes are staged first.** You get a summary (`+18 -2`) and coloured diffs, then approve all, go one by one, or bin the lot.
- **Edits are surgical.** It changes the exact lines it needs, instead of rewriting whole files and "forgetting" half of them. Big files are read in pages, so it never edits what it hasn't seen.
- **Shell commands are off until you allow them.** Even then, each one is shown in full and needs its own *Run it*, even after you've approved the file changes.
- **`/undo`** puts files back the way they were before the last approved change. It can't un-run shell commands; nothing can.
- **It stays in your project folder.** Paths outside it, including sneaky symlinks, are refused. `.env` files, `node_modules` and `.git` are skipped in searches.
- **The web can't boss it around.** Web pages are marked as untrusted, and the agent is told never to follow instructions inside them. It can only reach public websites: never your computer, your home network or cloud-server internals, even through redirects.
- **MCP tools ask first.** Every call, unless you've marked that server as trusted.
- **Your keys stay on your computer** in `~/.fuc/.env`, sent only to the provider you picked. `fuc-code doctor` never prints them.

## Configuration

`fuc-code setup` does all of this for you. For the control freaks, set these as environment variables or in a `.env` file.

fuc-code looks for settings in this order, and the first one found wins:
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
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID` | Your Telegram bot and chat ID (setup fills these in) |
| `FUC_MAX_TOOL_OUTPUT_CHARS` | Max characters per tool result sent to the model (default 6000) |
| `FUC_MAX_DEPTH`, `FUC_MAX_FILES` | Folder search limits (defaults 10 and 5000) |
| `SKILLS_DIRS` | Extra folders containing `SKILL.md` files, separated by `;` |
| `FUC_NO_UPDATE_CHECK` | `1` turns off the "update available" notice |
| `FUC_NO_BANNER` | `1` shows a compact header instead of the big logo |
| `FUC_PLAIN` | `1` turns off the "Really fuced up" and "You damn good fucer" lines. For work, demos, or when your boss is behind you. |

## Telegram (boss it around from your phone)

Start a job at your desk, approve it from the bus. Everyone uses their own bot and their own keys.

1. Run `fuc-code setup` and pick **Telegram bot** under **Optional extras**.
2. Setup opens [@BotFather](https://t.me/BotFather). Send it `/newbot`, pick a name, and paste the token it gives you. Setup checks it with Telegram right away.
3. Setup opens your new bot. Tap **Start**. That's it: fuc-code picks up your chat ID from that message, so no hunting for numbers. (If it doesn't arrive, you can type the ID from [@userinfobot](https://t.me/userinfobot) instead.)
4. In your project folder, run `fuc-code telegram` (or `/telegram` inside a session), then confirm the workspace in the chat.

In the chat: `/ask <question>`, `/agent <task>`, `/plan <goal>` and `/cancel`. The agent shows you the changes, and nothing is written until you tap **Accept**.

Only your chat ID can use the bot. Strangers get silence. Sessions end after 15 minutes of nothing, or when you send `/cancel`.

## MCP servers (more toys)

[MCP](https://modelcontextprotocol.io) servers give the agent extra tools: GitHub, databases, browsers, whatever you fancy. Put them in `~/.fuc/mcp.json`. It's the same format as Claude Desktop and Cursor, so you can steal your own config:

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

- MCP tools work in **agent** mode. Type `/mcp` to see what connected and what it can do.
- MCP tools run straight away and can do *anything*, so fuc-code **asks before each call**: yes once, yes for the rest of the session, or no. Add `"trust": true` to a server you trust with your life.
- Only your own `~/.fuc/mcp.json` counts. A project folder can't add servers, so a dodgy cloned repo can't start programs on your machine.

## When things get fuced up

Errors start with **"Really fuced up."**, followed by what actually went wrong and how to fix it. Run **`fuc-code doctor`** first; it checks your setup and tells you what's missing.

| It says | Do this |
|---|---|
| `not configured` / `API key is not set` | Run `fuc-code setup` |
| `rejected the API key` | The key is wrong or expired. Make a new one and run `fuc-code setup` |
| `can't use this model` / `decommissioned` | The provider retired that model. Pick another with `/model` or `fuc-code setup` |
| `daily rate limit reached` | You've used today's free quota. Wait, or switch with `/model` or `/provider` |
| `per-minute rate limit reached` | Wait a few seconds, try again. Smaller requests help |
| `malformed tool call` | Free model hiccup. Try again, or use a steadier model with `/model` |
| `conversation is too long` | Run `/compact` to summarise it, or `/clear` to start over |
| `free models only work inside the OpenCode app` | Use a paid OpenCode Zen model, or switch to OpenRouter |
| `certificate is not yet valid` | Your computer's clock is lying. On Windows: *Settings → Time & language → Date & time → Sync now* |
| `No local model server is running` | Start Ollama or llama-server, or check `LOCAL_MODEL_BASE_URL` |
| `fuc-code: command not found` | Close and reopen your terminal. Still nothing? Make sure npm's global folder is on your PATH (`npm prefix -g`) |
| Answers are rubbish or it goes in circles | Try a stronger model with `/model`, `/clear` to start fresh, or give more detail and `@file` the relevant files |

## Update and uninstall

```bash
npm install -g fuc-code@latest   # update (fuc-code tells you when there's a new one)
npm uninstall -g fuc-code        # break up with it
```

To wipe your saved settings too, delete the `~/.fuc` folder. No hard feelings.

---

**Contributing:** see [CONTRIBUTING.md](CONTRIBUTING.md). **License:** [MIT](LICENSE).
