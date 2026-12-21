import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUNDLE_IDENTIFIER,
  buildBundle,
  bundlePaths,
  infoPlist,
  launcherArguments,
  type BundleRunner,
} from "../../scripts/mi-voice-bundle.mjs";

const LAUNCHER_SOURCE_PATH: string = path.resolve(import.meta.dirname, "..", "..", "scripts", "mi-voice", "launcher.c");
const temporaryDirectories: string[] = [];

function temporaryHome(): string {
  const directory: string = mkdtempSync(path.join(os.tmpdir(), "voice-bundle-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

// Records every command and fakes the compiler by writing the output file it was asked for.
function recordingRunner(calls: string[], failOn?: string): BundleRunner {
  return (command: string, commandArguments: string[]): void => {
    calls.push(command);
    if (command === failOn) throw new Error(`${command} failed`);
    if (command === "clang") {
      const outputPath: string = commandArguments[commandArguments.indexOf("-o") + 1];
      mkdirSync(path.dirname(outputPath), { recursive: true });
      writeFileSync(outputPath, "binary");
    }
  };
}

describe("infoPlist", () => {
  it("asks for the microphone with a usage description and names the bundle executable", () => {
    const plist: string = infoPlist();
    expect(plist).toContain("<key>NSMicrophoneUsageDescription</key>");
    expect(plist).toContain(`<string>${BUNDLE_IDENTIFIER}</string>`);
    expect(plist).toContain("<key>CFBundleExecutable</key><string>mi-launcher</string>");
    expect(plist).toContain("<key>LSUIElement</key><true/>");
  });
});

describe("launcherArguments", () => {
  it("puts the bundle executable first, then the original bash command", () => {
    expect(launcherArguments("/x/MI.app/Contents/MacOS/mi-launcher", "/repo/scripts/dev-service.sh", "run")).toEqual([
      "/x/MI.app/Contents/MacOS/mi-launcher",
      "/bin/bash",
      "/repo/scripts/dev-service.sh",
      "run",
    ]);
  });
});

describe("buildBundle", () => {
  it("compiles and signs in a staging directory, then swaps it in with the fingerprint written last", () => {
    const home: string = temporaryHome();
    const calls: string[] = [];
    const result = buildBundle({ home, launcherSource: "int main(){}", run: recordingRunner(calls) });
    const paths = bundlePaths(home);

    expect(result).toEqual({ ok: true, executable: paths.executable });
    expect(calls).toEqual(["clang", "codesign"]);
    expect(existsSync(paths.executable)).toBe(true);
    expect(readFileSync(path.join(paths.bundle, "Contents", "Info.plist"), "utf8")).toBe(infoPlist());
    expect(existsSync(paths.fingerprintFile)).toBe(true);
    expect(existsSync(`${paths.bundle}.staging`)).toBe(false);
  });

  it("does nothing when the fingerprint still matches, and rebuilds over an existing bundle when the source changes", () => {
    const home: string = temporaryHome();
    const calls: string[] = [];
    buildBundle({ home, launcherSource: "one", run: recordingRunner(calls) });
    calls.length = 0;

    buildBundle({ home, launcherSource: "one", run: recordingRunner(calls) });
    expect(calls).toEqual([]);

    const rebuilt = buildBundle({ home, launcherSource: "two", run: recordingRunner(calls) });
    expect(rebuilt.ok).toBe(true);
    expect(calls).toEqual(["clang", "codesign"]);
    expect(existsSync(`${bundlePaths(home).bundle}.previous`)).toBe(false);
  });

  it("rebuilds when the fingerprint matches but the executable is gone", () => {
    const home: string = temporaryHome();
    buildBundle({ home, launcherSource: "one", run: recordingRunner([]) });
    rmSync(bundlePaths(home).bundle, { recursive: true });
    const calls: string[] = [];

    expect(buildBundle({ home, launcherSource: "one", run: recordingRunner(calls) }).ok).toBe(true);
    expect(calls).toEqual(["clang", "codesign"]);
  });

  it("leaves no bundle and reports the reason when the first build fails", () => {
    const home: string = temporaryHome();

    const result = buildBundle({ home, launcherSource: "one", run: recordingRunner([], "clang") });

    expect(result).toEqual({ ok: false, reason: "clang failed" });
    expect(existsSync(bundlePaths(home).bundle)).toBe(false);
    expect(existsSync(bundlePaths(home).fingerprintFile)).toBe(false);
  });

  it("keeps the existing bundle and its fingerprint when the build fails", () => {
    const home: string = temporaryHome();
    buildBundle({ home, launcherSource: "one", run: recordingRunner([]) });
    const paths = bundlePaths(home);
    const fingerprintBefore: string = readFileSync(paths.fingerprintFile, "utf8");

    const result = buildBundle({ home, launcherSource: "two", run: recordingRunner([], "codesign") });

    expect(result).toEqual({ ok: false, reason: "codesign failed" });
    expect(existsSync(paths.executable)).toBe(true);
    expect(readFileSync(paths.fingerprintFile, "utf8")).toBe(fingerprintBefore);
    expect(existsSync(`${paths.bundle}.staging`)).toBe(false);
  });
});

// The real compiler and the real launcher: this is what launchd runs as the job's main process.
describe.runIf(process.platform === "darwin" && existsSync("/usr/bin/clang"))("the compiled launcher", () => {
  function compiledLauncher(): string {
    const output: string = path.join(temporaryHome(), "mi-launcher");
    execFileSync("clang", ["-O2", "-o", output, LAUNCHER_SOURCE_PATH]);
    return output;
  }

  it("exits with the status of the command it started, so launchd KeepAlive sees the same exit code", () => {
    expect(spawnSync(compiledLauncher(), ["/bin/sh", "-c", "exit 7"]).status).toBe(7);
  });

  it("forwards SIGTERM to the command and exits with 128 plus the signal", async () => {
    const child = spawn(compiledLauncher(), ["/bin/sh", "-c", "echo ready; exec sleep 30"]);
    child.stdout.once("data", () => child.kill("SIGTERM"));
    const exitCode: number | null = await new Promise((resolve) => child.on("exit", (code) => resolve(code)));
    expect(exitCode).toBe(128 + 15);
  });
});
