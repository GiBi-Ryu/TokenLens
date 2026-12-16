// Bundle the production CLI to dist/cli.mjs with esbuild.
// The web app is built separately to dist/web (see root build:web script,
// which runs Vite with --outDir ../dist/web).
import { build } from "esbuild";
import { chmodSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(root, "dist", "cli.mjs");

await build({
  entryPoints: [path.join(root, "server", "src", "cli.ts")],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  outfile,
  banner: { js: "#!/usr/bin/env node" },
  logLevel: "info",
});

try {
  chmodSync(outfile, 0o755);
} catch {
  // Windows filesystems do not need the executable bit.
}
