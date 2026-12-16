import { createRequire } from "node:module";
import path from "node:path";

/**
 * Node Single Executable Application (SEA) helpers.
 *
 * The production CLI ships both as `dist/cli.mjs` (plain Node) and as a
 * standalone executable built with `node --build-sea`. In the standalone
 * form the built web app is embedded as SEA assets instead of living in
 * `dist/web/`, so this module exposes:
 *
 * - `isSeaRuntime()`: are we running inside a SEA executable?
 * - `createSeaAssetResolver()`: an asset resolver with the exact
 *   `{ content, contentType } | null` shape `startServer()` expects.
 *
 * Both are defensive: `node:sea` is loaded through `createRequire` inside a
 * try/catch, so ESM, CJS, Vitest and ordinary Node all work even when the
 * module (or its newer methods) is unavailable.
 */

export interface SeaAsset {
  content: Buffer;
  contentType: string;
}

/** Minimal injectable surface of `node:sea` used by the resolver. */
export interface SeaAssetReader {
  getAssetKeys(): string[];
  getRawAsset(key: string): ArrayBuffer;
}

interface SeaApi {
  isSea?: (() => boolean) | undefined;
  getAssetKeys?: (() => string[]) | undefined;
  getRawAsset?: ((key: string) => ArrayBuffer) | undefined;
}

const ASSET_URL_PREFIX = "web/";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".wasm": "application/wasm",
};

/** MIME type for a (web asset) path; unknown extensions are octet-stream. */
export function contentTypeForPath(filePath: string): string {
  const ext = path.posix.extname(filePath).toLowerCase();
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

function loadSeaApi(): SeaApi | null {
  try {
    const metaUrl =
      typeof import.meta !== "undefined" && typeof import.meta.url === "string"
        ? import.meta.url
        : undefined;
    // In the CJS SEA bundle `import.meta` is empty, so fall back to the
    // executable path, which is always a valid absolute base for require().
    const nodeRequire = createRequire(metaUrl ?? process.execPath);
    return nodeRequire("node:sea") as SeaApi;
  } catch {
    return null;
  }
}

/** True only when running inside a Node single executable application. */
export function isSeaRuntime(): boolean {
  const sea = loadSeaApi();
  try {
    return Boolean(sea?.isSea?.());
  } catch {
    return false;
  }
}

function defaultAssetReader(): SeaAssetReader | undefined {
  const sea = loadSeaApi();
  if (!sea?.isSea?.() || typeof sea.getAssetKeys !== "function" || typeof sea.getRawAsset !== "function") {
    return undefined;
  }
  const getAssetKeys = sea.getAssetKeys;
  const getRawAsset = sea.getRawAsset;
  return {
    getAssetKeys: () => getAssetKeys(),
    getRawAsset: (key: string) => getRawAsset(key),
  };
}

/**
 * Normalize a URL path into a `web/`-relative asset key, or `null` when the
 * path is malformed or attempts traversal (`..` segments, NUL bytes).
 * Query strings and fragments are ignored; backslashes are treated as
 * separators so Windows-style traversal cannot slip through.
 */
export function normalizeAssetPath(urlPath: string): string | null {
  if (typeof urlPath !== "string" || urlPath.length === 0) return null;
  const withoutQuery = urlPath.split(/[?#]/, 1)[0] ?? urlPath;
  const unified = withoutQuery.replace(/\\/g, "/");
  if (unified.includes("\0")) return null;
  if (!unified.startsWith("/")) return null;
  const segments = unified.split("/");
  for (const segment of segments) {
    if (segment === "..") return null;
  }
  const trimmed = unified.replace(/^\/+/, "");
  return trimmed === "" ? "index.html" : trimmed;
}

/**
 * Build a `staticAssetResolver` backed by embedded SEA assets.
 *
 * `assetReader` is injectable so the mapping logic is fully unit-testable
 * without a compiled SEA binary. Asset keys are expected to be prefixed
 * with `web/` (e.g. `web/index.html`, `web/assets/index-abc.js`) and are
 * exposed as URL paths (`/index.html`, `/assets/index-abc.js`).
 *
 * `/` maps to `web/index.html`, extension-less misses fall back to the SPA
 * shell, and traversal attempts are rejected with `null`.
 */
export function createSeaAssetResolver(
  assetReader?: SeaAssetReader,
): (urlPath: string) => SeaAsset | null {
  const reader = assetReader ?? defaultAssetReader();
  let cachedKeys: Set<string> | null = null;

  const assetKeys = (): Set<string> | null => {
    if (!reader) return null;
    if (cachedKeys) return cachedKeys;
    try {
      cachedKeys = new Set(reader.getAssetKeys().filter((key) => key.startsWith(ASSET_URL_PREFIX)));
    } catch {
      cachedKeys = new Set();
    }
    return cachedKeys;
  };

  const read = (key: string): SeaAsset | null => {
    if (!reader) return null;
    try {
      const raw: unknown = reader.getRawAsset(key);
      if (raw === null || raw === undefined) return null;
      let view: Uint8Array;
      if (raw instanceof ArrayBuffer) {
        view = new Uint8Array(raw);
      } else if (ArrayBuffer.isView(raw)) {
        view = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      } else {
        return null;
      }
      // Buffer.from(Uint8Array) copies: the underlying SEA buffer is never
      // exposed or mutated by callers.
      return { content: Buffer.from(view), contentType: contentTypeForPath(key) };
    } catch {
      return null;
    }
  };

  return (urlPath: string): SeaAsset | null => {
    const keys = assetKeys();
    if (!keys || keys.size === 0) return null;
    const normalized = normalizeAssetPath(urlPath);
    if (normalized === null) return null;

    const directKey = `${ASSET_URL_PREFIX}${normalized}`;
    if (keys.has(directKey)) return read(directKey);

    // SPA fallback: extension-less dashboard routes serve the app shell.
    const hasExtension = path.posix.extname(normalized) !== "";
    const isDirectoryStyle = normalized.endsWith("/");
    if (!hasExtension || isDirectoryStyle) {
      const shellKey = `${ASSET_URL_PREFIX}index.html`;
      if (keys.has(shellKey)) return read(shellKey);
    }
    return null;
  };
}
