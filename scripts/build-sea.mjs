// Build a Node Single Executable Application (SEA) of the TokenLens CLI with
// the built web app embedded as assets.
//
// Steps:
//   1. Ensure dist/web/index.html exists (rebuild with `npm run build` if not).
//   2. Bundle server/src/cli.ts into dist/sea/cli.cjs (CommonJS, SEA entry).
//   3. Write dist/sea/sea-config.json (main, output, embedded web assets).
//   4. Build the executable with `node --build-sea` (Node >= 25.5) and write
//      a .sha256 checksum next to it.
//
// On older Node versions (22.13 - 25.4) the bundle + config are still
// generated; pass --prepare-only to exit 0 there instead of 1.
//
// Flags: --prepare-only  --rebuild  --out <path>
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = path.join(root, "dist", "web");
const seaDir = path.join(root, "dist", "sea");
const executablesDir = path.join(root, "dist", "executables");
const cliCjsPath = path.join(seaDir, "cli.cjs");
const seaConfigPath = path.join(seaDir, "sea-config.json");

const argv = process.argv.slice(2);
const hasFlag = (flag) => argv.includes(flag);
function flagValue(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

const prepareOnly = hasFlag("--prepare-only");
const rebuild = hasFlag("--rebuild");
const outOverride = flagValue("--out");

function log(message) {
  console.log(`[build-sea] ${message}`);
}

function runNpm(args) {
  execFileSync("npm", args, {
    cwd: root,
    stdio: "inherit",
    // npm is a .cmd shim on Windows, which requires a shell to launch.
    shell: process.platform === "win32",
  });
}

/** Step 1: make sure the web bundle exists. */
function ensureWebBuild() {
  const indexHtml = path.join(webDir, "index.html");
  if (!rebuild && existsSync(indexHtml)) {
    log(`using existing web build at ${path.relative(root, webDir)}`);
    return;
  }
  log(rebuild ? "--rebuild: running npm run build" : "dist/web/index.html missing: running npm run build");
  runNpm(["run", "build"]);
  if (!existsSync(indexHtml)) {
    throw new Error(`npm run build did not produce ${indexHtml}`);
  }
}

/** Recursively map dist/web files to `web/<relativePath>` SEA asset keys. */
export function collectWebAssets(dir = webDir, base = dir, into = {}) {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectWebAssets(absolute, base, into);
    } else if (entry.isFile()) {
      const relative = path.relative(base, absolute).split(path.sep).join("/");
      into[`web/${relative}`] = absolute;
    }
  }
  return into;
}

/** Release executable name for a platform/architecture pair. */
export function executableName(platform = process.platform, arch = process.arch) {
  const names = {
    "win32-x64": "tokenlens-win-x64.exe",
    "win32-arm64": "tokenlens-win-arm64.exe",
    "darwin-arm64": "tokenlens-macos-arm64",
    "darwin-x64": "tokenlens-macos-x64",
    "linux-x64": "tokenlens-linux-x64",
    "linux-arm64": "tokenlens-linux-arm64",
  };
  return names[`${platform}-${arch}`] ?? `tokenlens-${platform}-${arch}${platform === "win32" ? ".exe" : ""}`;
}

/** Does this Node version provide the built-in `--build-sea` flag? */
export function supportsBuildSea(version = process.versions.node) {
  const [major = 0, minor = 0] = version.split(".").map((part) => Number.parseInt(part, 10) || 0);
  return major > 25 || (major === 25 && minor >= 5);
}

function adhocSignIfNeeded(binary) {
  if (process.platform !== "darwin") return;
  try {
    execFileSync("codesign", ["--verify", binary], { stdio: "ignore" });
    return;
  } catch {
    // Not validly signed (expected for a freshly built SEA): ad-hoc sign it.
  }
  try {
    execFileSync("codesign", ["--sign", "-", "--force", binary], { stdio: "inherit" });
    log("ad-hoc codesigned the macOS executable");
  } catch (error) {
    console.warn(`[build-sea] ad-hoc codesign failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function main() {
  // Step 1: web build.
  ensureWebBuild();

  // Step 2: bundle the CLI as CJS for the SEA entrypoint.
  mkdirSync(seaDir, { recursive: true });
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  log(`bundling server/src/cli.ts -> ${path.relative(root, cliCjsPath)}`);
  await build({
    entryPoints: [path.join(root, "server", "src", "cli.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    outfile: cliCjsPath,
    external: ["node:*"],
    define: { __TOKENLENS_VERSION__: JSON.stringify(pkg.version) },
    logLevel: "warning",
    // The bundled sources contain `import.meta.url` guards that are
    // intentionally inert in CJS (the SEA path does not use them).
    logOverride: { "empty-import-meta": "silent" },
  });

  // Step 3: sea-config.json with every built web file embedded.
  const outputPath = outOverride ? path.resolve(outOverride) : path.join(executablesDir, executableName());
  mkdirSync(path.dirname(outputPath), { recursive: true });
  const assets = collectWebAssets();
  const seaConfig = {
    main: cliCjsPath,
    output: outputPath,
    disableExperimentalSEAWarning: true,
    useCodeCache: false,
    useSnapshot: false,
    assets,
  };
  writeFileSync(seaConfigPath, `${JSON.stringify(seaConfig, null, 2)}\n`);
  log(`wrote ${path.relative(root, seaConfigPath)} (${Object.keys(assets).length} embedded asset(s))`);

  // Step 4: build the executable when the local Node supports it.
  if (!supportsBuildSea()) {
    log(`Node ${process.versions.node} cannot build the executable: --build-sea needs Node >= 25.5.`);
    log(`Generated ${path.relative(root, cliCjsPath)} and ${path.relative(root, seaConfigPath)} cleanly.`);
    log("The release workflow (.github/workflows/release.yml) builds it automatically on Node 26.");
    log("Re-run with --prepare-only to exit 0 on this Node version.");
    process.exit(prepareOnly ? 0 : 1);
  }
  if (prepareOnly) {
    log("--prepare-only: bundle and config generated; skipping the native executable build.");
    return;
  }

  log(`building executable -> ${path.relative(root, outputPath)}`);
  execFileSync(process.execPath, ["--build-sea", seaConfigPath], { cwd: root, stdio: "inherit" });
  if (process.platform !== "win32") chmodSync(outputPath, 0o755);
  adhocSignIfNeeded(outputPath);

  const digest = createHash("sha256").update(readFileSync(outputPath)).digest("hex");
  writeFileSync(`${outputPath}.sha256`, `${digest}  ${path.basename(outputPath)}\n`);
  log(`done: ${path.relative(root, outputPath)}`);
  log(`sha256: ${digest}`);
}

await main();
