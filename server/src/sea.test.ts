import { describe, expect, it } from "vitest";
import {
  createSeaAssetResolver,
  isSeaRuntime,
  normalizeAssetPath,
  type SeaAssetReader,
} from "./sea.ts";

const encoder = new TextEncoder();

function fakeSea(assets: Record<string, Uint8Array>): SeaAssetReader & { reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    getAssetKeys: () => Object.keys(assets),
    getRawAsset: (key: string) => {
      reads.push(key);
      const bytes = assets[key];
      if (!bytes) throw new Error(`missing asset ${key}`);
      // Return a standalone ArrayBuffer, like node:sea does.
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
  };
}

const indexHtml = encoder.encode("<!doctype html><html><body>TokenLens</body></html>");
const appJs = encoder.encode("console.log('app');");
const appCss = encoder.encode("body { color: red; }");

describe("isSeaRuntime", () => {
  it("is false in a normal Node/Vitest process", () => {
    expect(isSeaRuntime()).toBe(false);
  });
});

describe("normalizeAssetPath", () => {
  it("maps the root and relative paths", () => {
    expect(normalizeAssetPath("/")).toBe("index.html");
    expect(normalizeAssetPath("/assets/app.js")).toBe("assets/app.js");
    expect(normalizeAssetPath("/sessions/123?tab=tokens#top")).toBe("sessions/123");
  });

  it("rejects traversal and NUL bytes", () => {
    expect(normalizeAssetPath("/../etc/passwd")).toBeNull();
    expect(normalizeAssetPath("/assets/../../etc/passwd")).toBeNull();
    expect(normalizeAssetPath("/assets\\..\\..\\etc\\passwd")).toBeNull();
    expect(normalizeAssetPath("/index.html\0.js")).toBeNull();
    expect(normalizeAssetPath("relative/path")).toBeNull();
  });
});

describe("createSeaAssetResolver", () => {
  const reader = fakeSea({
    "web/index.html": indexHtml,
    "web/assets/app.js": appJs,
    "web/assets/app.css": appCss,
    "not-web/secret.txt": encoder.encode("ignored"),
  });
  const resolve = createSeaAssetResolver(reader);

  it("serves / as the HTML shell", () => {
    const hit = resolve("/");
    expect(hit).not.toBeNull();
    expect(hit?.content.toString()).toContain("TokenLens");
    expect(hit?.contentType).toBe("text/html; charset=utf-8");
  });

  it("serves hashed JS/CSS assets with the correct MIME types", () => {
    expect(resolve("/assets/app.js")).toEqual({
      content: Buffer.from(appJs),
      contentType: "text/javascript; charset=utf-8",
    });
    expect(resolve("/assets/app.css")?.contentType).toBe("text/css; charset=utf-8");
    expect(resolve("/assets/app.js")?.content).toEqual(Buffer.from(appJs));
  });

  it("falls back to the SPA shell for extension-less dashboard routes", () => {
    const hit = resolve("/sessions/123");
    expect(hit?.content.toString()).toContain("TokenLens");
    expect(hit?.contentType).toBe("text/html; charset=utf-8");
  });

  it("does not fall back for missing assets with an extension", () => {
    expect(resolve("/assets/missing.js")).toBeNull();
  });

  it("rejects path traversal without reading an asset", () => {
    reader.reads.length = 0;
    expect(resolve("/../etc/passwd")).toBeNull();
    expect(resolve("/assets/../../etc/passwd")).toBeNull();
    expect(reader.reads).toEqual([]);
  });

  it("only exposes assets under the web/ prefix", () => {
    expect(resolve("/../not-web/secret.txt")).toBeNull();
    expect(resolve("/secret.txt")).toBeNull();
  });

  it("never mutates the underlying SEA ArrayBuffer", () => {
    const rawBuffer = new ArrayBuffer(4);
    new Uint8Array(rawBuffer).set([1, 2, 3, 4]);
    const rawReader: SeaAssetReader = {
      getAssetKeys: () => ["web/index.html"],
      getRawAsset: () => rawBuffer,
    };
    const hit = createSeaAssetResolver(rawReader)("/");
    expect(hit).not.toBeNull();
    const returned = hit?.content as Buffer;
    expect([...returned]).toEqual([1, 2, 3, 4]);

    returned[0] = 99;
    expect([...new Uint8Array(rawBuffer)]).toEqual([1, 2, 3, 4]);
  });

  it("returns null when the asset reader throws", () => {
    const throwing: SeaAssetReader = {
      getAssetKeys: () => ["web/index.html"],
      getRawAsset: () => {
        throw new Error("boom");
      },
    };
    expect(createSeaAssetResolver(throwing)("/")).toBeNull();
  });
});
