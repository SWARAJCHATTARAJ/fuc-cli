/**
 * Exact-text replacement for the edit_file tool.
 *
 * Models copy old_text from read_file output, so small differences are
 * common: Windows line endings, or trailing spaces. We accept those, but
 * never guess beyond them: an edit that can't be placed exactly fails with
 * a message that tells the model how to fix its next attempt.
 */
export function replaceText(
  original: string,
  oldText: string,
  newText: string,
  replaceAll: boolean,
  label = "file",
): string {
  const crlf = original.includes("\r\n");
  const text = original.replace(/\r\n/g, "\n");
  const find = oldText.replace(/\r\n/g, "\n");
  const replacement = newText.replace(/\r\n/g, "\n");
  const restore = (s: string) => (crlf ? s.replace(/\n/g, "\r\n") : s);

  // 1. Exact match.
  const hits = indexesOf(text, find);
  if (hits.length === 1 || (replaceAll && hits.length > 1)) {
    return restore(spliceAll(text, hits, find.length, replacement));
  }
  if (hits.length > 1) {
    throw new Error(
      `edit_file: old_text appears ${hits.length} times in ${label}. Include more surrounding lines so it matches once, or set replace_all to change every occurrence.`,
    );
  }

  // 2. Same lines, ignoring trailing whitespace.
  const fileLines = text.split("\n");
  const findLines = trimFinalNewline(find).split("\n").map((l) => l.trimEnd());
  const windows: number[] = [];
  for (let i = 0; i + findLines.length <= fileLines.length; i++) {
    let ok = true;
    for (let j = 0; j < findLines.length; j++) {
      if (fileLines[i + j]!.trimEnd() !== findLines[j]) {
        ok = false;
        break;
      }
    }
    if (ok) windows.push(i);
  }
  if (windows.length === 1 || (replaceAll && windows.length > 1)) {
    const newLines = trimFinalNewline(replacement).split("\n");
    for (const start of [...windows].reverse()) {
      fileLines.splice(start, findLines.length, ...newLines);
    }
    return restore(fileLines.join("\n"));
  }
  if (windows.length > 1) {
    throw new Error(
      `edit_file: old_text appears ${windows.length} times in ${label}. Include more surrounding lines so it matches once, or set replace_all.`,
    );
  }

  throw new Error(`edit_file: old_text was not found in ${label}. ${nearMiss(fileLines, findLines)}`);
}

function indexesOf(text: string, find: string): number[] {
  const out: number[] = [];
  for (let i = text.indexOf(find); i !== -1; i = text.indexOf(find, i + find.length)) out.push(i);
  return out;
}

/** Splice by index: String.replace would treat "$&" and friends in code as patterns. */
function spliceAll(text: string, starts: number[], length: number, replacement: string): string {
  let out = "";
  let last = 0;
  for (const start of starts) {
    out += text.slice(last, start) + replacement;
    last = start + length;
  }
  return out + text.slice(last);
}

function trimFinalNewline(s: string): string {
  return s.endsWith("\n") ? s.slice(0, -1) : s;
}

/** Point the model at where its text probably is, so the retry succeeds. */
function nearMiss(fileLines: string[], findLines: string[]): string {
  const probe = findLines.map((l) => l.trim()).find((l) => l.length >= 4);
  if (probe) {
    const at = fileLines.findIndex((l) => l.trim() === probe || l.includes(probe));
    if (at !== -1) {
      return `Its line "${probe.slice(0, 80)}" is at line ${at + 1}, but the surrounding lines differ. Re-read the file around line ${at + 1} (read_file with offset) and copy old_text exactly.`;
    }
  }
  return "Re-read the file and copy old_text exactly, including indentation. The file may have changed since you read it.";
}
