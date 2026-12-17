// Bundle the production CLI to dist/cli.mjs with esbuild.
// The web app is built separately to dist/web (see root build:web script,
// which runs Vite with --outDir ../dist/web).
import { build } from "esbuild";
import { chmodSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(root, "dist", "cli.mjs");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

await build({
  entryPoints: [path.join(root, "server", "src", "cli.ts")],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  outfile,
  banner: { js: "#!/usr/bin/env node" },
  define: { __TOKENLENS_VERSION__: JSON.stringify(pkg.version) },
  logLevel: "info",
});

try {
  chmodSync(outfile, 0o755);
} catch {
  // Windows filesystems do not need the executable bit.
}
