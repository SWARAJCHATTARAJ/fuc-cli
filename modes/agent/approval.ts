import { select, isCancel } from "@clack/prompts";
import chalk from "chalk";
import type { ActionTracker } from "./action.tracker.ts";
import type { ActionLog } from "./types.ts";
import { composeBeforeAfter, formatPatch } from "./diff-view.ts";
import { colorDiff, diffStats, theme } from "../../tui/render.ts";

interface ReviewGroup {
  label: string;
  actionIds: string[];
  patch: string | null;
}

function groupPending(pending: ActionLog[]): ReviewGroup[] {
  const byPath = new Map<string, ActionLog[]>();
  const shells: ActionLog[] = [];

  for (const a of pending) {
    if (a.type === "tool_execute") {
      shells.push(a);
      continue;
    }
    const key = a.path;
    if (!byPath.has(key)) byPath.set(key, []);
    byPath.get(key)!.push(a);
  }

  const groups: ReviewGroup[] = [];

  const pathEntries = [...byPath.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  );
  for (const [p, acts] of pathEntries) {
    const sorted = acts.sort(
      (x, y) => x.timestamp.getTime() - y.timestamp.getTime(),
    );
    const ids = sorted.map((x) => x.id);

    if (sorted.every((x) => x.type === "folder_create")) {
      groups.push({
        label: `${p}/ ${theme.dim("(new folder)")}`,
        actionIds: ids,
        patch: null,
      });
      continue;
    }

    const { before, after } = composeBeforeAfter(sorted);
    const patch = formatPatch(p, before, after);
    const verb = sorted.at(-1)!.type === "file_delete" ? "delete" : sorted[0]!.type === "file_create" ? "new" : "edit";
    groups.push({ label: `${p} ${theme.dim(`(${verb})`)}`, actionIds: ids, patch });
  }

  for (const s of shells) {
    groups.push({
      label: `$ ${s.details.command ?? "(no command)"}`,
      actionIds: [s.id],
      patch: null,
    });
  }

  return groups;
}

export interface ApprovalOptions {
  /** Approve file/folder changes without asking. Shell commands still prompt. */
  autoApproveFiles?: boolean;
}

function printSummary(groups: ReviewGroup[]): void {
  console.log();
  console.log(chalk.bold("  Proposed changes"));
  for (const g of groups) {
    if (g.patch) {
      const { added, removed } = diffStats(g.patch);
      console.log(
        `   ${theme.warn("●")} ${g.label}  ${chalk.green(`+${added}`)} ${chalk.red(`-${removed}`)}`,
      );
    } else {
      console.log(`   ${theme.warn("●")} ${g.label}`);
    }
  }
  console.log();
}

function printPatch(g: ReviewGroup): void {
  if (!g.patch) return;
  console.log("\n" + colorDiff(g.patch) + "\n");
}

async function confirmShell(tracker: ActionTracker, s: ActionLog): Promise<void> {
  const ok = await select({
    message: `Run shell command?  ${theme.warn("$ " + (s.details.command ?? ""))}`,
    options: [
      { value: true, label: "Run it" },
      { value: false, label: "Skip" },
    ],
    initialValue: false,
  });
  const yes = !isCancel(ok) && ok === true;
  tracker.updateStatus(s.id, yes ? "approved" : "rejected", yes);
}

export async function runApprovalFlow(
  tracker: ActionTracker,
  options: ApprovalOptions = {},
): Promise<boolean> {
  const pending = tracker.getPendingMutations();

  if (pending.length === 0) return false;

  const groups = groupPending(pending);
  const fileActions = pending.filter((x) => x.type !== "tool_execute");
  const shells = pending.filter((x) => x.type === "tool_execute");
  printSummary(groups);

  if (options.autoApproveFiles && fileActions.length > 0) {
    for (const a of fileActions) tracker.updateStatus(a.id, "approved", true);
    console.log(theme.dim("  Auto-approved file changes (--yes)."));
    for (const s of shells) await confirmShell(tracker, s);
    return tracker.getActions().some((a) => a.status === "approved");
  }

  while (true) {
    const choice = await select({
      message: `Apply ${groups.length} change${groups.length === 1 ? "" : "s"}?`,
      options: [
        { value: "all", label: "Yes, apply all", hint: shells.length ? "shell commands still ask" : undefined },
        { value: "diff", label: "Show all diffs first" },
        { value: "select", label: "Review one by one" },
        { value: "cancel", label: "No, discard" },
      ],
    });

    if (isCancel(choice) || choice === "cancel") {
      for (const a of pending) tracker.updateStatus(a.id, "rejected", false);
      return false;
    }

    if (choice === "diff") {
      for (const g of groups) printPatch(g);
      continue;
    }

    if (choice === "all") {
      for (const a of fileActions) tracker.updateStatus(a.id, "approved", true);
      for (const s of shells) await confirmShell(tracker, s);
      return tracker.getActions().some((a) => a.status === "approved");
    }
    break;
  }

  for (const g of groups) {
    printPatch(g);
    const opt = await select({
      message: chalk.bold(g.label),
      options: [
        { value: "accept", label: "Accept" },
        { value: "reject", label: "Reject" },
      ],
    });

    if (isCancel(opt)) {
      for (const a of pending) tracker.updateStatus(a.id, "rejected", false);
      return false;
    }

    for (const id of g.actionIds) {
      tracker.updateStatus(id, opt === "accept" ? "approved" : "rejected", opt === "accept");
    }
  }

  return tracker.getActions().some((a) => a.status === "approved");
}
