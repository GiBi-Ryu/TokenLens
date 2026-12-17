// Package the standalone Windows TokenLens executable for release.
//
// Validates the PE image, copies it to release/tokenlens-win-<arch>.exe,
// sets executable permissions on POSIX hosts (for cross-packaging), and
// writes a SHA-256 checksum next to it.
//
// Usage: node scripts/package-windows.mjs [--arch x64|arm64] [--bin <path>]
//                                          [--out-dir <dir>] [--version <v>]
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
    return typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

/** Validate a minimal PE header (MZ + e_lfanew -> "PE\0\0"). */
export function validatePeBinary(filePath) {
  const stat = statSync(filePath);
  if (!stat.isFile() || stat.size < 0x40) {
    throw new Error(`Invalid Windows executable ${filePath}: file is too small to be a PE image`);
  }
  const bytes = readFileSync(filePath);
  if (bytes[0] !== 0x4d || bytes[1] !== 0x5a) {
    throw new Error(`Invalid Windows executable ${filePath}: missing MZ header`);
  }
  const peOffset = bytes.readUInt32LE(0x3c);
  if (peOffset + 4 > bytes.length || bytes.subarray(peOffset, peOffset + 4).toString("latin1") !== "PE\u0000\u0000") {
    throw new Error(`Invalid Windows executable ${filePath}: missing PE signature`);
  }
  return { bytes: stat.size, sha256: sha256File(filePath) };
}

export function packageWindows(options = {}) {
  const arch = String(options.arch || "x64").trim();
  if (arch !== "x64" && arch !== "arm64") {
    throw new Error(`Unsupported Windows architecture "${arch}" (expected x64 or arm64)`);
  }
  const outDir = path.resolve(options.outDir || path.join(root, "release"));
  const binPath = path.resolve(
    options.binPath || path.join(root, "dist", "executables", `tokenlens-win-${arch}.exe`),
  );
  if (!existsSync(binPath)) {
    throw new Error(`Windows executable not found: ${binPath}. Run "npm run build:exe" first.`);
  }
  const validation = validatePeBinary(binPath);
  mkdirSync(outDir, { recursive: true });
  const destName = `tokenlens-win-${arch}.exe`;
  const destPath = path.join(outDir, destName);
  if (path.resolve(destPath) !== path.resolve(binPath)) {
    rmSync(destPath, { force: true });
    copyFileSync(binPath, destPath);
  }
  try {
    chmodSync(destPath, 0o755);
  } catch {
    /* Windows filesystems do not use POSIX modes */
  }
  const digest = sha256File(destPath);
  const checksumPath = `${destPath}.sha256`;
  writeFileSync(checksumPath, `${digest}  ${destName}\n`);
  return {
    arch,
    version: options.version || readPackageVersion(),
    source: binPath,
    executable: destPath,
    checksum: checksumPath,
    sha256: digest,
    bytes: validation.bytes,
  };
}

function parseCliArgs(argv) {
  const values = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/package-windows.mjs [--arch x64|arm64] [--bin <path>] [--out-dir <dir>] [--version <v>]",
      );
      process.exit(0);
    }
    const next = argv[i + 1];
    if (arg === "--arch" && next) { values.arch = next; i += 1; continue; }
    if (arg === "--bin" && next) { values.binPath = next; i += 1; continue; }
    if (arg === "--out-dir" && next) { values.outDir = next; i += 1; continue; }
    if (arg === "--version" && next) { values.version = next; i += 1; continue; }
    throw new Error(`Unknown or incomplete argument: ${arg}`);
  }
  return values;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const result = packageWindows(parseCliArgs(process.argv.slice(2)));
    console.log(`[package-windows] packaged ${result.executable}`);
    console.log(`[package-windows] sha256 ${result.sha256}`);
  } catch (error) {
    console.error(`[package-windows] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
