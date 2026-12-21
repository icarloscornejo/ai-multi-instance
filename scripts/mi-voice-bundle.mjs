// The small macOS app bundle that owns the dashboard's launchd job, so macOS asks for the
// microphone once (for "MI") and every session under the job inherits it. See
// docs/services-and-remote.md, "Voice".
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const BUNDLE_IDENTIFIER = "com.ai-multi-instance.mi";
const EXECUTABLE_NAME = "mi-launcher";
const CLANG_FLAGS = ["-O2"];
const CODESIGN_FLAGS = ["--force", "--sign", "-", "--identifier", BUNDLE_IDENTIFIER];
const BUILD_RECIPE = JSON.stringify([CLANG_FLAGS, CODESIGN_FLAGS]);

export function infoPlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${BUNDLE_IDENTIFIER}</string>
  <key>CFBundleName</key><string>MI</string>
  <key>CFBundleExecutable</key><string>${EXECUTABLE_NAME}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>MI sessions use the microphone for Claude Code's /voice dictation.</string>
</dict>
</plist>
`;
}

export function launcherArguments(executable, scriptPath, subcommand) {
  return [executable, "/bin/bash", scriptPath, subcommand];
}

export function bundlePaths(home = os.homedir()) {
  const bundle = path.join(home, "Library", "Application Support", "ai-multi-instance", "MI.app");
  return {
    bundle,
    executable: path.join(bundle, "Contents", "MacOS", EXECUTABLE_NAME),
    fingerprintFile: `${bundle}.fingerprint`,
  };
}

// Covers everything that ends up in the signed binary, so a changed source or plist rebuilds it
// and nothing else does (a rebuild changes the ad-hoc signature, which macOS may ask about again).
function fingerprintOf(launcherSource) {
  return createHash("sha256").update(launcherSource).update("\0").update(infoPlist()).update(BUILD_RECIPE).digest("hex");
}

function runCommand(command, commandArguments) {
  execFileSync(command, commandArguments, { stdio: "pipe" });
}

// Builds in a sibling staging directory and only then swaps it in, because the running launchd job
// executes from the live bundle. A failed build leaves the live bundle and its fingerprint alone.
export function buildBundle({ home = os.homedir(), launcherSource, run = runCommand }) {
  const paths = bundlePaths(home);
  const fingerprint = fingerprintOf(launcherSource);
  if (existsSync(paths.executable) && existsSync(paths.fingerprintFile) && readFileSync(paths.fingerprintFile, "utf8") === fingerprint) {
    return { ok: true, executable: paths.executable };
  }
  const staging = `${paths.bundle}.staging`;
  const previous = `${paths.bundle}.previous`;
  try {
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(path.join(staging, "Contents", "MacOS"), { recursive: true });
    writeFileSync(path.join(staging, "Contents", "Info.plist"), infoPlist());
    const sourceFile = path.join(staging, "launcher.c");
    writeFileSync(sourceFile, launcherSource);
    run("clang", [...CLANG_FLAGS, "-o", path.join(staging, "Contents", "MacOS", EXECUTABLE_NAME), sourceFile]);
    rmSync(sourceFile);
    run("codesign", [...CODESIGN_FLAGS, staging]);
    rmSync(previous, { recursive: true, force: true });
    if (existsSync(paths.bundle)) renameSync(paths.bundle, previous);
    renameSync(staging, paths.bundle);
    rmSync(previous, { recursive: true, force: true });
    // The new bundle is live; a lost fingerprint only costs one extra rebuild.
    try {
      writeFileSync(paths.fingerprintFile, fingerprint);
    } catch {}
    return { ok: true, executable: paths.executable };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    if (existsSync(previous) && !existsSync(paths.bundle)) renameSync(previous, paths.bundle);
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

// What dev-service.sh calls: "ok:<executable>" or "fail:<reason>", one line.
export function ensureBundleLine() {
  const launcherSource = readFileSync(path.join(import.meta.dirname, "mi-voice", "launcher.c"), "utf8");
  const result = buildBundle({ launcherSource });
  // A failed rebuild keeps the previous working bundle, so the job keeps its microphone permission.
  if (!result.ok && !existsSync(bundlePaths().executable)) return `fail:${result.reason.split("\n")[0]}`;
  return `ok:${bundlePaths().executable}`;
}
