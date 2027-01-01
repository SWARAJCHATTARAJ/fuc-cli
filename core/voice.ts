/**
 * fuc-code's personality on failure and success. FUC_PLAIN=1 turns it off
 * (for work machines, demos and screen recordings). Print mode (-p) never
 * uses it, so scripts get plain output.
 */

function plain(): boolean {
  return process.env.FUC_PLAIN === "1";
}

/** Error line: the real reason always follows, so users still know what to fix. */
export function failLine(reason: string): string {
  return plain() ? reason : `Really fuced up. ${reason}`;
}

/** Celebration after work finished and changes applied cleanly; undefined when plain. */
export function winLine(): string | undefined {
  return plain() ? undefined : "You damn good fucer! 🎉";
}
