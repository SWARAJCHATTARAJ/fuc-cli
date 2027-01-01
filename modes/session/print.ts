import { getAIErrorMessage } from "../../ai/errors.ts";
import { getAIProvider } from "../../ai/ai.config.ts";
import { isProviderReady } from "../../ai/providers.ts";
import { expandMentions } from "../../core/context.ts";
import { globalSpinner } from "../../tui/spinner.ts";
import type { ModelMessage } from "ai";
import { createSession, looksLikeUnappliedEdit, streamAgent, UNAPPLIED_EDIT_NUDGE, type Mode } from "./engine.ts";

/**
 * Read piped input. If nothing arrives quickly we assume stdin is an idle,
 * never-closed handle (CI runners, editors) and continue without it.
 */
async function readStdin(firstByteTimeoutMs = 400): Promise<string> {
  if (process.stdin.isTTY) return "";
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    const finish = () => {
      clearTimeout(timer);
      process.stdin.off("data", onData);
      process.stdin.off("end", finish);
      process.stdin.pause();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const onData = (chunk: Buffer | string) => {
      clearTimeout(timer);
      chunks.push(Buffer.from(chunk));
    };
    const timer = setTimeout(finish, firstByteTimeoutMs);
    process.stdin.on("data", onData);
    process.stdin.once("end", finish);
    process.stdin.once("error", finish);
  });
}

/**
 * Non-interactive mode for scripts and pipes:
 *   fuc-code -p "explain src/index.ts"
 *   git diff | fuc-code -p "write a commit message"
 * Only the answer goes to stdout; diagnostics go to stderr.
 */
export async function runPrint(prompt: string, opts: { mode?: Mode; yes?: boolean }): Promise<number> {
  const mode: Mode = opts.mode === "agent" ? "agent" : "ask";
  try {
    const provider = getAIProvider();
    if (!isProviderReady(provider)) {
      process.stderr.write("fuc-code is not configured. Run `fuc-code setup` first.\n");
      return 2;
    }
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    return 2;
  }

  const piped = await readStdin();
  const s = createSession(mode);
  const expanded = expandMentions(prompt, s.config.codebasePath).prompt;
  const content = piped.trim()
    ? `${expanded}\n\n<stdin>\n${piped.slice(0, 60_000)}\n</stdin>`
    : expanded;

  globalSpinner.setSilent(true);
  try {
    const first: ModelMessage = { role: "user", content };
    let result = await streamAgent({ mode, session: s, messages: [first], quiet: true });
    if (mode === "agent" && looksLikeUnappliedEdit(result.text, s.tracker.getPendingMutations().length)) {
      process.stderr.write("The model showed code but didn't save it; asking it to apply the change.\n");
      result = await streamAgent({
        mode,
        session: s,
        messages: [first, ...result.responseMessages, { role: "user", content: UNAPPLIED_EDIT_NUDGE }],
        quiet: true,
      });
    }

    const pending = s.tracker.getPendingMutations();
    if (pending.length) {
      if (opts.yes) {
        for (const a of pending) {
          // Never run shell commands unattended.
          const ok = a.type !== "tool_execute";
          s.tracker.updateStatus(a.id, ok ? "approved" : "rejected", ok);
        }
        const { errors, appliedCount } = s.executor.applyApprovedFromTracker();
        process.stderr.write(`Applied ${appliedCount} change(s).\n`);
        for (const e of errors) process.stderr.write(`error: ${e}\n`);
        if (errors.length) return 1;
      } else {
        process.stderr.write(
          `${pending.length} change(s) proposed but not applied. Re-run with --yes to apply file changes.\n`,
        );
      }
    }
    return result.text.trim() ? 0 : 1;
  } catch (error) {
    process.stderr.write(`error: ${getAIErrorMessage(error) ?? (error as Error)?.message ?? error}\n`);
    return 1;
  } finally {
    globalSpinner.setSilent(false);
  }
}
