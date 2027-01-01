/**
 * Regenerates docs/demo.svg, the animation at the top of the README.
 *
 *   bun run demo
 *
 * The frames come from fuc-code's real rendering code (welcome box, tool
 * lines, markdown, diff, approval menu driven by simulated key presses), so
 * the demo matches what users see. Only the model's replies are scripted.
 * The result is an asciinema cast, turned into an SVG by svg-term-cli.
 */
process.env.FORCE_COLOR = "3";
process.env.FUC_PLAIN = "";

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";

const { note, select } = await import("@clack/prompts");
const chalk = (await import("chalk")).default;
const { theme, formatToolCall, usageLine, colorDiff, diffStats, createMarkdownStream } = await import("../tui/render.ts");
const { formatPatch } = await import("../modes/agent/diff-view.ts");
const { winLine } = await import("../core/voice.ts");
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

const WIDTH = 104;
const HEIGHT = 34;

// ── Recording ───────────────────────────────────────────────────────────────

const events: [number, "o", string][] = [];
let clock = 0;
const wait = (s: number) => {
  clock += s;
};
const out = (s: string) => {
  if (s) events.push([Number(clock.toFixed(3)), "o", s.replace(/\r?\n/g, "\r\n")]);
};
const line = (s = "") => out(s + "\n");

class Screen extends Writable {
  columns = WIDTH;
  rows = HEIGHT;
  isTTY = true;
  override _write(chunk: Buffer | string, _enc: BufferEncoding, done: () => void) {
    out(chunk.toString());
    done();
  }
}
const screen = new Screen();

function typeText(text: string, perChar = 0.055) {
  for (const ch of text) {
    out(ch);
    wait(perChar);
  }
}

const frames = ["⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"];
function spin(label: string, seconds: number, hint: string) {
  const steps = Math.round(seconds / 0.12);
  for (let i = 0; i < steps; i++) {
    const elapsed = Math.floor((i * 0.12) / 1);
    const meta = [elapsed > 0 ? `${elapsed}s` : "", hint].filter(Boolean).join(" · ");
    out(`\r\x1b[K  ${chalk.hex("#ac9cc1")(frames[i % frames.length])} ${label}${chalk.dim(` (${meta})`)}`);
    wait(0.12);
  }
  out("\r\x1b[K");
}

/** Drive a real clack select with key presses; returns the chosen value. */
async function choose<T>(opts: { message: string; options: { value: T; label: string; hint?: string }[] }, keys: string[]) {
  const input = new PassThrough() as PassThrough & { isTTY?: boolean; setRawMode?: () => void };
  input.isTTY = true;
  input.setRawMode = () => {};
  const pending = select<T>({ ...opts, input, output: screen } as never);
  await new Promise((r) => setTimeout(r, 30));
  wait(1.6); // let viewers read the menu
  for (const key of keys) {
    wait(key === "\r" ? 0.9 : 0.7);
    input.write(key);
    await new Promise((r) => setTimeout(r, 30));
  }
  return pending;
}

// ── Scene ───────────────────────────────────────────────────────────────────

const before = `import type { Item } from "./types";

export function cartTotal(items: Item[]): number {
  return items.reduce((sum, i) => sum + i.price * i.qty, 0);
}
`;
const after = `import type { Item } from "./types";

export function cartTotal(items: Item[]): number {
  const total = items.reduce((sum, i) => sum + i.price * i.qty, 0);
  return total > 100 ? total * 0.9 : total;
}
`;

// Start
out(chalk.dim("~/my-app $ "));
wait(0.6);
typeText("fuc-code", 0.08);
wait(0.4);
line();
wait(0.3);

note(
  [
    `${theme.dim("folder ")}  ~/my-app`,
    `${theme.dim("model  ")}  OpenRouter · openrouter/free`,
    `${theme.dim("context")}  AGENTS.md`,
    `${theme.dim("shell  ")}  ${theme.dim("off · /shell to enable")}`,
  ].join("\n"),
  theme.brandBold(`fuc-code v${pkg.version}`),
  { output: screen } as never,
);
line(theme.dim("  Describe a task, or try ") + theme.accent("/help") + theme.dim(", ") + theme.accent("@file") + theme.dim(", ") + theme.accent("!git status"));
wait(0.8);

// Prompt, with Tab completing the file name
// Same colours as theme.mode.agent, but with explicit dark text: svg-term draws plain "black" as light grey.
const badge = chalk.bgHex("#7dd3fc").hex("#1e222a").bold(" agent ");
const header = (tips: boolean) =>
  `\n${badge} ${theme.dim("my-app")}  ${theme.dim("What should we build or fix?")}${tips ? theme.dim("  ·  ↑ history · tab completes · end a line with \\ for more") : ""}\n`;
out(header(true));
out(chalk.hex("#ac9cc1")("❯ "));
wait(0.5);
typeText("give 10% off orders over 100 in @src/ca");
wait(0.5);
out("rt.ts"); // Tab
wait(0.9);
out("\r\n");
line(theme.dim("  ⧉ attached src/cart.ts"));

// Agent works
spin("Thinking…", 1.4, "ctrl+c to stop");
line(formatToolCall("edit_file", {
  path: "src/cart.ts",
  old_text: "  return items.reduce((sum, i) => sum + i.price * i.qty, 0);",
  new_text: "  const total = items.reduce((sum, i) => sum + i.price * i.qty, 0);\n  return total > 100 ? total * 0.9 : total;",
}));
spin("Thinking…", 1.1, "step 1 · 2.1k tokens · ctrl+c to stop");

line();
const md = createMarkdownStream((s) => out(s));
const reply = "Orders over **100** now get **10% off** in `cartTotal`. Everything else is unchanged.\n";
for (const word of reply.split(/(?<= )/)) {
  md.push(word);
  wait(0.06);
}
md.end();
line(usageLine({ inputTokens: 2480, outputTokens: 96 }, 3900));
wait(0.6);

// Review
const patch = formatPatch("src/cart.ts", before, after);
const { added, removed } = diffStats(patch);
line();
line(chalk.bold("  Proposed changes"));
line(`   ${theme.warn("●")} src/cart.ts ${theme.dim("(edit)")}  ${chalk.green(`+${added}`)} ${chalk.red(`-${removed}`)}`);
line();

const applyMenu = {
  message: "Apply 1 change?",
  options: [
    { value: "all", label: "Yes, apply all" },
    { value: "diff", label: "Show all diffs first" },
    { value: "select", label: "Review one by one" },
    { value: "cancel", label: "No, discard" },
  ],
};
await choose(applyMenu, ["\x1b[B", "\r"]); // down to "Show all diffs first", enter
line("\n" + colorDiff(patch) + "\n");
wait(2.2);
await choose(applyMenu, ["\r"]); // apply all

line(theme.ok("  ✓ Applied 1 change") + theme.dim(" · /undo to revert"));
wait(0.4);
line(chalk.bold.hex("#ac9cc1")(`  ${winLine()}`));
wait(0.8);
out(header(false));
out(chalk.hex("#ac9cc1")("❯ "));
wait(3);
out(" ");

// ── Write ───────────────────────────────────────────────────────────────────

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fuc-demo-"));
const castFile = path.join(dir, "demo.cast");
fs.writeFileSync(
  castFile,
  [JSON.stringify({ version: 2, width: WIDTH, height: HEIGHT, env: { TERM: "xterm-256color" } }), ...events.map((e) => JSON.stringify(e))].join("\n") + "\n",
);
const target = path.join(import.meta.dir, "..", "docs", "demo.svg");
const r = spawnSync("npx", ["-y", "svg-term-cli@2", "--in", castFile, "--out", target, "--window", "--width", String(WIDTH), "--height", String(HEIGHT)], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (r.status !== 0) {
  console.error(`svg-term failed; the recording is at ${castFile}`);
  process.exit(1);
}
console.log(`Wrote ${target} (${events.length} frames, ${clock.toFixed(1)}s)`);
process.exit(0);
