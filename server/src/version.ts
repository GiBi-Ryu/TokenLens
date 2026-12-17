import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Single source of truth for the TokenLens version.
 *
 * Resolution order:
 *   1. `__TOKENLENS_VERSION__` injected at bundle time (esbuild define in
 *      `scripts/build.mjs` and `scripts/build-sea.mjs`).
 *   2. The repository root `package.json` (works for dev/tsx and dist/cli.mjs).
 *   3. A safe fallback for standalone installs without metadata.
 */

declare const __TOKENLENS_VERSION__: string | undefined;

export const TOKENLENS_FALLBACK_VERSION = "0.1.0";

const KNOWN_ROOT_NAMES = new Set(["TokenLens", "@tokenlens/server", "@tokenlens/shared", "@tokenlens/web"]);

export function resolveTokenLensVersion(moduleUrl: string = import.meta.url): string {
  try {
    if (typeof __TOKENLENS_VERSION__ === "string" && __TOKENLENS_VERSION__.trim()) {
      return __TOKENLENS_VERSION__.trim();
    }
  } catch {
    /* __TOKENLENS_VERSION__ is undefined outside bundles */
  }

  const candidates: string[] = [];
  try {
    const here = path.dirname(fileURLToPath(moduleUrl));
    candidates.push(
      path.resolve(here, "..", "..", "package.json"), // server/src -> repo root
      path.resolve(here, "..", "package.json"), // dist -> repo root
      path.resolve(here, "package.json"),
    );
  } catch {
    /* import.meta.url is unavailable in some CJS bundles */
  }
  candidates.push(path.resolve(process.cwd(), "package.json"));

  for (const candidate of candidates) {
    try {
      const pkg = JSON.parse(readFileSync(candidate, "utf8")) as { name?: unknown; version?: unknown };
      if (
        typeof pkg.name === "string" &&
        KNOWN_ROOT_NAMES.has(pkg.name) &&
        typeof pkg.version === "string" &&
        pkg.version.trim()
      ) {
        return pkg.version.trim();
      }
    } catch {
      /* keep looking */
    }
  }
  return TOKENLENS_FALLBACK_VERSION;
}

export const TOKENLENS_VERSION = resolveTokenLensVersion();
