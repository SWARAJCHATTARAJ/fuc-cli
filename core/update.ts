import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GLOBAL_DIR } from "./env.ts";

const CACHE = join(GLOBAL_DIR, "update-check.json");
const DAY = 24 * 60 * 60 * 1000;

interface Cache {
  checkedAt: number;
  latest?: string;
}

function newer(a: string, b: string): boolean {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

function readCache(): Cache | undefined {
  try {
    return existsSync(CACHE) ? (JSON.parse(readFileSync(CACHE, "utf8")) as Cache) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Returns the newer version found by a previous check (never waits on the
 * network), and refreshes the cache in the background at most once a day.
 * Disable with FUC_NO_UPDATE_CHECK=1.
 */
export function checkForUpdate(current: string): string | undefined {
  if (process.env.FUC_NO_UPDATE_CHECK === "1" || process.env.CI) return undefined;
  const cache = readCache();

  if (!cache || Date.now() - cache.checkedAt > DAY) {
    fetch("https://registry.npmjs.org/fuc-code/latest", { signal: AbortSignal.timeout(3000) })
      .then((r) => (r.ok ? (r.json() as Promise<{ version?: string }>) : undefined))
      .then((body) => {
        mkdirSync(GLOBAL_DIR, { recursive: true });
        writeFileSync(CACHE, JSON.stringify({ checkedAt: Date.now(), latest: body?.version }));
      })
      .catch(() => {
        // Offline or registry unavailable: try again next launch.
      });
  }

  return cache?.latest && newer(cache.latest, current) ? cache.latest : undefined;
}
