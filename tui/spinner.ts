import chalk from "chalk";

export interface Spinner {
  start(label: string): void;
  update(label: string): void;
  stop(finalMessage?: string): void;
  addListener(fn: (label: string) => void): () => void;
  /** Suppress all output (used by `--print` so stdout stays clean for pipes). */
  setSilent(silent: boolean): void;
  setHint(hint: string): void;
  readonly active: boolean;
}

const frames = ["⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"];

export function createSpinner(): Spinner {
  const isTTY = Boolean(process.stdout.isTTY);
  let interval: ReturnType<typeof setInterval> | null = null;
  let startTime = 0;
  let currentLabel = "";
  let frameIndex = 0;
  let silent = false;
  let hint = "";
  const listeners = new Set<(label: string) => void>();

  function render() {
    if (!isTTY || silent) return;
    const elapsed = Math.floor((Date.now() - startTime) / 1000);
    const frame = frames[frameIndex];
    const meta = [elapsed > 0 ? `${elapsed}s` : "", hint].filter(Boolean).join(" · ");
    const timeStr = meta ? chalk.dim(` (${meta})`) : "";
    process.stdout.write(`\r\x1b[K  ${chalk.hex("#ac9cc1")(frame)} ${currentLabel}${timeStr}`);
    frameIndex = (frameIndex + 1) % frames.length;
  }

  function logLine(label: string) {
    if (!silent) process.stderr.write(`${chalk.cyan("▶")} ${label}\n`);
  }

  return {
    get active() {
      return interval !== null;
    },
    setSilent(value: boolean) {
      silent = value;
    },
    setHint(value: string) {
      hint = value;
    },
    addListener(fn: (label: string) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    start(label: string) {
      currentLabel = label;
      startTime = Date.now();
      listeners.forEach((l) => l(label));
      if (!isTTY) {
        logLine(label);
        return;
      }
      if (interval) clearInterval(interval);
      frameIndex = 0;
      render();
      interval = setInterval(render, 80);
    },
    update(label: string) {
      if (!isTTY && label !== currentLabel) logLine(label);
      currentLabel = label;
      listeners.forEach((l) => l(label));
      if (isTTY && interval) render();
    },
    stop(finalMessage?: string) {
      const wasActive = interval !== null;
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
      if (isTTY && wasActive && !silent) process.stdout.write("\r\x1b[K");
      if (finalMessage && !silent) console.log(finalMessage);
    },
  };
}

export const globalSpinner = createSpinner();
