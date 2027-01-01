import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import { replaceText } from "./text-edit.ts";

/**
 * Create a folder only if it's missing. Windows refuses mkdir on a drive root
 * (EPERM, even with recursive: true), which broke saving files when the
 * workspace was D:\ itself.
 */
function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import type { AgentConfig, ActionLog } from "./types";
import { ActionTracker } from "./action.tracker";

const TEXT_EXT = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".mdx",
  ".css",
  ".html",
  ".yml",
  ".yaml",
  ".toml",
  ".txt",
]);

function isProbablyTextFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return TEXT_EXT.has(ext) || ext === "";
}

export class ToolExecutor {
  private overlay = new Map<string, string>();
  /** Snapshot of files touched by the most recent apply, for /undo. */
  private lastBackup: { abs: string; rel: string; existed: boolean; content?: Buffer }[] = [];
  private deleted = new Set<string>();
  private readonly norm = (rel: string) =>
    path.posix.normalize(rel.split(path.sep).join("/")).replace(/^\.\//, "");

  constructor(
    private readonly tracker: ActionTracker,
    private readonly config: AgentConfig,
  ) {}

  /**
   * Tool results become part of the next model request. Keep them bounded so a
   * broad file listing or large source file cannot exceed the provider limit.
   */
  private limitToolOutput(output: string, toolName: string): string {
    const limit = Math.max(512, this.config.maxToolOutputChars);
    if (output.length <= limit) return output;

    const suffix = `\n\n[${toolName} output truncated; use a narrower path or pattern.]`;
    return output.slice(0, Math.max(0, limit - suffix.length)) + suffix;
  }

  private resolveSafe(rel: string): string {
    const abs = path.resolve(this.config.codebasePath, rel);
    const root = path.resolve(this.config.codebasePath);
    const rootReal = fs.existsSync(root) ? fs.realpathSync(root) : root;

    let current = abs;
    while (true) {
      if (fs.existsSync(current)) {
        const real = fs.realpathSync(current);
        const relCheck = path.relative(rootReal, real);
        if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
          throw new Error(`Path escapes workspace: ${rel}`);
        }
        break;
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }


    const relCheck = path.relative(root, abs);
    if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
      throw new Error(`Path escapes workspace: ${rel}`);
    }
    return abs;
  }

  private excluded(relPath: string): boolean {
    const norm = this.norm(relPath);
    const segments = norm.split("/");
    const base = segments[segments.length - 1] ?? "";

    for (const pat of this.config.excludePatterns) {
      if (pat === "*.log" && base.endsWith(".log")) return true;
      if (pat === ".env*" && base.startsWith(".env")) return true;
      if (pat.includes("*")) continue;
      if (segments.includes(pat) || norm === pat || norm.startsWith(`${pat}/`))
        return true;
    }
    return false;
  }

  private assertNotExcluded(rel: string, op: string): void {
    if (this.excluded(rel)) {
      throw new Error(`${op}: path is excluded by policy: ${rel}`);
    }
  }

  getEffectiveText(rel: string): string | undefined {
    const key = this.norm(rel);
    if (this.deleted.has(key)) return undefined;
    if (this.overlay.has(key)) return this.overlay.get(key);
    const abs = this.resolveSafe(rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return undefined;
    return fs.readFileSync(abs, "utf8");
  }

  /**
   * Read a file, including changes staged earlier in this turn. Large files
   * come back in whole-line pages, with a note saying how to read the next
   * one, so the model never mistakes a cut-off file for the complete file.
   */
  async readFile(rel: string, offset?: number | null, limit?: number | null): Promise<string> {
    this.assertNotExcluded(rel, "read_file");
    const key = this.norm(rel);
    let text: string;
    if (this.deleted.has(key)) {
      throw new Error(`File not found (staged for deletion): ${rel}`);
    } else if (this.overlay.has(key)) {
      text = this.overlay.get(key)!;
    } else {
      const abs = this.resolveSafe(rel);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        throw new Error(`File not found: ${rel}`);
      }
      const st = await fsPromises.stat(abs);
      if (st.size > this.config.maxFileSizeToRead) {
        throw new Error(`File too large: ${rel}`);
      }

      const fd = await fsPromises.open(abs, "r");
      try {
        const buffer = Buffer.alloc(4096);
        const { bytesRead } = await fd.read(buffer, 0, 4096, 0);
        if (buffer.subarray(0, bytesRead).includes(0)) {
          throw new Error(`Cannot read binary file: ${rel}`);
        }
      } finally {
        await fd.close();
      }
      text = await fsPromises.readFile(abs, "utf8");
    }

    this.tracker.log({
      type: "code_analysis",
      path: key,
      details: { after: text, toolName: "read_file" },
      status: "executed",
    });
    return this.pageLines(text, offset, limit);
  }

  private pageLines(text: string, offset?: number | null, limit?: number | null): string {
    const lines = text.split("\n");
    const total = lines.length;
    const start = Math.min(Math.max(1, Math.floor(offset ?? 1)), Math.max(1, total));
    const budget = Math.max(512, this.config.maxToolOutputChars) - 200;
    const maxLines = limit && limit > 0 ? Math.floor(limit) : Infinity;

    let end = start - 1; // last included line, 1-based
    let size = 0;
    while (end < total && end - start + 1 < maxLines) {
      const next = lines[end]!.length + 1;
      if (size + next > budget && end >= start) break;
      size += next;
      end++;
    }

    const body = lines.slice(start - 1, end).join("\n");
    if (start === 1 && end >= total) return body;
    const more = end < total ? ` Call read_file with offset=${end + 1} to continue.` : "";
    return `[Lines ${start}-${end} of ${total}.${more}]\n${body}`;
  }

  /**
   * Replace one exact occurrence of `oldText` (or every one, with replaceAll)
   * in the file as it stands after earlier staged changes.
   */
  editFile(rel: string, oldText: string, newText: string, replaceAll = false): string {
    if (!this.config.tools.allowFileModification)
      throw new Error("File modification disabled");
    this.assertNotExcluded(rel, "edit_file");
    const before = this.getEffectiveText(rel);
    if (before === undefined)
      throw new Error(`edit_file: file not found: ${rel}`);
    if (!oldText) throw new Error("edit_file: old_text is empty. To write a whole new file use create_file.");
    if (oldText === newText) throw new Error("edit_file: old_text and new_text are identical; nothing to change.");

    const after = replaceText(before, oldText, newText, replaceAll, rel);
    const key = this.norm(rel);
    this.overlay.set(key, after);
    this.tracker.log({
      type: "file_modify",
      path: key,
      details: { before, after },
      status: "pending",
    });
    return `Staged edit: ${key}`;
  }

  createFile(rel: string, content: string): string {
    if (!this.config.tools.allowFileCreation)
      throw new Error("File creation disabled");
    this.assertNotExcluded(rel, "create_file");
    const key = this.norm(rel);
    const abs = this.resolveSafe(rel);
    if (fs.existsSync(abs) && !this.deleted.has(key)) {
      throw new Error(`create_file: already exists: ${rel}`);
    }
    this.deleted.delete(key);
    this.overlay.set(key, content);
    this.tracker.log({
      type: "file_create",
      path: key,
      details: { after: content },
      status: "pending",
    });
    return `Staged new file: ${key}`;
  }

  modifyFile(rel: string, content: string): string {
    if (!this.config.tools.allowFileModification)
      throw new Error("File modification disabled");
    this.assertNotExcluded(rel, "modify_file");
    const before = this.getEffectiveText(rel);
    if (before === undefined)
      throw new Error(`modify_file: file not found: ${rel}`);
    // A file longer than one read_file page was never seen whole, so a full
    // rewrite would silently drop whatever the model didn't read.
    if (before.length > Math.max(512, this.config.maxToolOutputChars)) {
      throw new Error(
        `modify_file: ${rel} is too large to rewrite safely (${before.length} chars). Use edit_file to change specific parts.`,
      );
    }
    const key = this.norm(rel);
    this.overlay.set(key, content);
    this.tracker.log({
      type: "file_modify",
      path: key,
      details: { before, after: content },
      status: "pending",
    });
    return `Staged update: ${key}`;
  }

  deleteFile(rel: string): string {
    if (!this.config.tools.allowFileModification)
      throw new Error("File deletion disabled");
    this.assertNotExcluded(rel, "delete_file");
    const before = this.getEffectiveText(rel);
    if (before === undefined)
      throw new Error(`delete_file: file not found: ${rel}`);
    const key = this.norm(rel);
    this.overlay.delete(key);
    this.deleted.add(key);
    this.tracker.log({
      type: "file_delete",
      path: key,
      details: { before },
      status: "pending",
    });
    return `Staged delete: ${key}`;
  }

  createFolder(rel: string): string {
    if (!this.config.tools.allowFolderCreation)
      throw new Error("Folder creation disabled");
    this.assertNotExcluded(rel, "create_folder");
    const key = this.norm(rel);
    this.tracker.log({
      type: "folder_create",
      path: key,
      details: { after: key },
      status: "pending",
    });
    return `Staged folder: ${key}`;
  }

  async listFiles(rel: string, recursive: boolean): Promise<string> {
    this.assertNotExcluded(rel, "list_files");
    const abs = this.resolveSafe(rel);
    if (!fs.existsSync(abs)) throw new Error(`list_files: not found: ${rel}`);

    const lines: string[] = [];
    let fileCount = 0;

    const walk = async (dir: string, prefix: string, depth: number) => {
      if (depth > this.config.maxDirectoryDepth) return;
      if (fileCount > this.config.maxFilesToProcess) return;

      const entries = await fsPromises.readdir(dir, { withFileTypes: true });
      for (const ent of entries) {
        if (fileCount > this.config.maxFilesToProcess) break;
        const full = path.join(dir, ent.name);
        const relP = path.relative(this.config.codebasePath, full);
        if (this.excluded(relP)) continue;
        
        fileCount++;
        if (ent.isDirectory()) {
          lines.push(`${prefix}${ent.name}/`);
          if (recursive) await walk(full, `${prefix}${ent.name}/`, depth + 1);
        } else {
          lines.push(`${prefix}${ent.name}`);
        }
      }
    };

    const st = await fsPromises.stat(abs);
    if (st.isDirectory()) await walk(abs, "", 1);
    else lines.push(path.relative(this.config.codebasePath, abs));

    const out = lines.sort().join("\n");
    this.tracker.log({
      type: "code_analysis",
      path: this.norm(rel),
      details: { after: out, toolName: "list_files" },
      status: "executed",
    });
    return this.limitToolOutput(out || "(empty)", "list_files");
  }

  async searchFiles(
    rootRel: string,
    globPattern: string,
    contentQuery?: string,
  ): Promise<string> {
    this.assertNotExcluded(rootRel, "search_files");
    const rootAbs = this.resolveSafe(rootRel);
    if (!fs.existsSync(rootAbs))
      throw new Error(`search_files: root not found: ${rootRel}`);

    const results: string[] = [];
    const regexFromGlob = (g: string): RegExp => {
      const escaped = g
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*/g, "§§")
        .replace(/\*/g, "[^/\\\\]*")
        .replace(/§§/g, ".*")
        .replace(/\?/g, ".");
      return new RegExp(`^${escaped}$`, "i");
    };
    const nameRe = regexFromGlob(globPattern.replace(/\\/g, "/"));

    let fileCount = 0;
    const walk = async (dir: string, depth: number) => {
      if (depth > this.config.maxDirectoryDepth) return;
      if (fileCount > this.config.maxFilesToProcess) return;

      const entries = await fsPromises.readdir(dir, { withFileTypes: true });
      for (const ent of entries) {
        if (fileCount > this.config.maxFilesToProcess) break;
        const full = path.join(dir, ent.name);
        const relP = path
          .relative(this.config.codebasePath, full)
          .split(path.sep)
          .join("/");
        if (this.excluded(relP)) continue;
        
        fileCount++;
        if (ent.isDirectory()) {
          await walk(full, depth + 1);
        } else if (nameRe.test(relP) || nameRe.test(ent.name)) {
          if (contentQuery) {
            if (!isProbablyTextFile(full)) continue;
            try {
              const st = await fsPromises.stat(full);
              if (!st.isFile()) continue;
              
              const fd = await fsPromises.open(full, "r");
              let isBinary = false;
              try {
                const buffer = Buffer.alloc(4096);
                const { bytesRead } = await fd.read(buffer, 0, 4096, 0);
                if (buffer.subarray(0, bytesRead).includes(0)) isBinary = true;
              } finally {
                await fd.close();
              }
              if (isBinary) continue;
              
              if (st.size <= this.config.maxFileSizeToRead) {
                const text = await fsPromises.readFile(full, "utf8");
                if (!text.includes(contentQuery)) continue;
              } else continue;
            } catch (e) { continue; }
          }
          results.push(relP);
        }
      }
    };

    const st = await fsPromises.stat(rootAbs);
    if (st.isDirectory()) await walk(rootAbs, 1);
    else {
      const relP = path
        .relative(this.config.codebasePath, rootAbs)
        .split(path.sep)
        .join("/");
      results.push(relP);
    }

    const out = [...new Set(results)].sort().join("\n");
    this.tracker.log({
      type: "code_analysis",
      path: this.norm(rootRel),
      details: { after: out || "(no matches)", toolName: "search_files" },
      status: "executed",
    });
    return this.limitToolOutput(out || "(no matches)", "search_files");
  }

  async analyzeCodebase(rootRel: string): Promise<string> {
    const rootAbs = this.resolveSafe(rootRel);
    if (!fs.existsSync(rootAbs))
      throw new Error(`analyze_codebase: not found: ${rootRel}`);

    let files = 0;
    let dirs = 0;
    let fileCount = 0;

    const walk = async (dir: string, depth: number) => {
      if (depth > this.config.maxDirectoryDepth) return;
      if (fileCount > this.config.maxFilesToProcess) return;

      const entries = await fsPromises.readdir(dir, { withFileTypes: true });
      for (const ent of entries) {
        if (fileCount > this.config.maxFilesToProcess) break;
        const full = path.join(dir, ent.name);
        const relP = path.relative(this.config.codebasePath, full);
        if (this.excluded(relP)) continue;
        
        fileCount++;
        if (ent.isDirectory()) {
          dirs++;
          await walk(full, depth + 1);
        } else {
          files++;
        }
      }
    };
    
    const st = await fsPromises.stat(rootAbs);
    if (st.isDirectory()) await walk(rootAbs, 1);
    else files = 1;

    const summary = `Files: ${files} | Directories: ${dirs}`;
    this.tracker.log({
      type: "code_analysis",
      path: this.norm(rootRel),
      details: { after: summary, toolName: "analyze_codebase" },
      status: "executed",
    });
    return summary;
  }

  queueShell(command: string): string {
    if (!this.config.tools.allowShellExecution || process.env.FUC_ALLOW_SHELL !== "1")
      throw new Error("Shell execution disabled. Set FUC_ALLOW_SHELL=1 to enable.");
    this.tracker.log({
      type: "tool_execute",
      path: "shell",
      details: { command, toolName: "execute_shell" },
      status: "pending",
    });
    return `Shell queued: ${command}`;
  }

  runShellAutonomous(command: string): string {
    if (!this.config.tools.allowShellExecution || process.env.FUC_ALLOW_SHELL !== "1")
      throw new Error("Shell execution disabled. Set FUC_ALLOW_SHELL=1 to enable.");
    
    // SAFETY NET: Block commands that might mutate or harm the system
    const DANGEROUS_PATTERNS = [
      /\b(rm|del|erase|rmdir|rd)\b/i,
      /\b(mv|move|cp|copy)\b/i,
      />|>>/,
      /\b(curl|wget|invoke-webrequest|iwr)\b/i,
      /\b(npm|yarn|bun|pnpm|pip)\s+(install|i|add|remove|rm|uninstall)\b/i,
      /\bgit\s+(commit|push|reset|clean|checkout|revert)\b/i,
      /\b(format|diskpart|chmod|chown|attrib)\b/i,
    ];

    for (const pat of DANGEROUS_PATTERNS) {
      if (pat.test(command)) {
        return `ERROR: Command blocked by security policy! The 'execute_shell_autonomous' tool is restricted to READ-ONLY commands. To run '${command}', you MUST use the regular 'execute_shell' tool so the user can approve it.`;
      }
    }

    const r = spawnSync(command, {
      shell: true,
      cwd: this.config.codebasePath,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      timeout: 30000,
    });
    
    const out = `Exit code: ${r.status ?? "timeout"}\nStdout:\n${r.stdout || ""}\nStderr:\n${r.stderr || ""}`;
    
    this.tracker.log({
      type: "code_analysis",
      path: "shell_autonomous",
      details: { after: out, toolName: "execute_shell_autonomous" },
      status: "executed",
    });
    
    return this.limitToolOutput(out, "execute_shell_autonomous");
  }
  skillRoots(): string[] {
    const extra =
      process.env.SKILLS_DIRS?.split(/[;]/)
        .map((s) => s.trim())
        .filter(Boolean) ?? [];
    return [
      ...extra,
      path.join(homedir(), ".cursor/skills-cursor"),
      path.join(homedir(), ".claude/skills"),
    ];
  }

  listSkills(): string {
    const lines: string[] = [];
    for (const root of this.skillRoots()) {
      if (!fs.existsSync(root)) continue;
      const walk = (dir: string) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, ent.name);
          if (ent.isDirectory()) walk(full);
          else if (ent.name === "SKILL.md") lines.push(full);
        }
      };
      walk(root);
    }
    const out = lines.sort().join("\n");
    this.tracker.log({
      type: "code_analysis",
      path: "skills",
      details: { after: out || "(none)", toolName: "list_skills" },
      status: "executed",
    });
    return this.limitToolOutput(out || "(none)", "list_skills");
  }

  async readSkill(skillPath: string): Promise<string> {
    const rawAbs = path.isAbsolute(skillPath)
      ? path.normalize(skillPath)
      : path.normalize(path.resolve(this.config.codebasePath, skillPath));

    if (!fs.existsSync(rawAbs)) throw new Error(`read_skill: not found: ${skillPath}`);
    const abs = fs.realpathSync(rawAbs);

    const allowed = this.skillRoots().some((root) => {
      if (!fs.existsSync(root)) return false;
      const r = fs.realpathSync(root);
      return abs === r || abs.startsWith(r + path.sep);
    });
    
    if (!allowed) throw new Error("read_skill: outside skill roots");
    const text = await fsPromises.readFile(abs, "utf8");
    this.tracker.log({
      type: "code_analysis",
      path: abs,
      details: { after: text, toolName: "read_skill" },
      status: "executed",
    });
    return this.limitToolOutput(text, "read_skill");
  }

  applyApprovedFromTracker(): { errors: string[], appliedCount: number } {
    const errors: string[] = [];
    let appliedCount = 0;
    const all = [...this.tracker.getActions()];

    for (const a of all.filter(
      (x) => x.type === "folder_create" && x.status === "approved",
    )) {
      try {
        ensureDir(this.resolveSafe(a.path));
        appliedCount++;
      } catch (e) {
        errors.push(String(e));
      }
    }

    const fileOps = all
      .filter(
        (a) =>
          (a.type === "file_create" ||
            a.type === "file_modify" ||
            a.type === "file_delete") &&
          a.status === "approved",
      )
      .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

    const lastByPath = new Map<string, ActionLog>();
    for (const a of fileOps) lastByPath.set(this.norm(a.path), a);

    this.lastBackup = [];
    for (const p of lastByPath.keys()) {
      try {
        const abs = this.resolveSafe(p);
        const existed = fs.existsSync(abs) && fs.statSync(abs).isFile();
        this.lastBackup.push({ abs, rel: p, existed, content: existed ? fs.readFileSync(abs) : undefined });
      } catch {
        // resolveSafe failures are reported below when the write is attempted.
      }
    }

    for (const [p, a] of lastByPath) {
      try {
        if (a.type === "file_delete")
          fs.rmSync(this.resolveSafe(p), { force: true });
        else {
          const target = this.resolveSafe(p);
          ensureDir(path.dirname(target));
          fs.writeFileSync(target, a.details.after ?? "", "utf8");
        }
        appliedCount++;
      } catch (e) {
        errors.push(String(e));
      }
    }

    for (const a of all.filter(
      (x) => x.type === "tool_execute" && x.status === "approved",
    )) {
      const cmd = a.details.command;
      if (!cmd) continue;
      const r = spawnSync(cmd, {
        shell: true,
        cwd: this.config.codebasePath,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        timeout: 30000,
      });
      appliedCount++;
      if (r.status !== 0) {
        errors.push(`shell exit ${r.status ?? "timeout/error"}: ${cmd}\nOutput: ${r.stdout || ""}\nError: ${r.stderr || ""}`);
      } else {
        console.log(`\n> ${cmd}\n${r.stdout || ""}`);
      }
    }

    return { errors, appliedCount };
  }

  /** Paths that the last apply changed and that /undo would restore. */
  undoablePaths(): string[] {
    return this.lastBackup.map((b) => b.rel);
  }

  /** Restore files touched by the last apply. Shell side effects are not reverted. */
  undoLastApply(): { restored: string[]; errors: string[] } {
    const restored: string[] = [];
    const errors: string[] = [];
    for (const b of this.lastBackup) {
      try {
        if (b.existed) fs.writeFileSync(b.abs, b.content!);
        else fs.rmSync(b.abs, { force: true });
        restored.push(b.rel);
      } catch (e) {
        errors.push(`${b.rel}: ${String(e)}`);
      }
    }
    this.lastBackup = [];
    return { restored, errors };
  }

  clearStaging():void{
    this.overlay.clear()
    this.deleted.clear()
  }
}
