// Guards the committed provider transcripts: every scenario is accounted for, and nothing in them
// can be anything but protocol vocabulary, synthetic trial text or a fake id.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import vocabulary from "./fixtures/conversationVocabulary.json";

const ROOT: string = path.resolve(import.meta.dirname, "fixtures/conversation");
const VERSIONS: Record<string, string> = { claude: "2.1.346", codex: "0.172.0", cursor: "2026.07.16-899851b" };
const SCENARIOS: readonly string[] = ["normal", "multiline", "tools", "error", "interrupt", "resume", "clear", "same-cwd"];
const NOT_PRODUCED_REASONS: readonly string[] = [
  "cli has no such command",
  "scenario could not be provoked",
  "cli could not authenticate under isolation",
  "preflight blocked the trial",
  "cli writes no transcript for it",
  "cli is not logged in",
];

// What each trialed fixture must still contain to be that scenario. Cursor has none until it is trialed.
const MARKERS: Record<string, Record<string, string>> = {
  claude: {
    normal: "mi74 normal",
    multiline: "second line\\nthird line",
    tools: '"type":"tool_use"',
    error: '"is_error":true',
    interrupt: "[Request interrupted by user for tool use]",
    resume: "mi74 resume",
    clear: '"type":"derived-from"',
    "same-cwd-a": "mi74 same-cwd a",
    "same-cwd-b": "mi74 same-cwd b",
  },
  codex: {
    normal: "mi74 normal",
    multiline: "second line\\nthird line",
    tools: '"type":"custom_tool_call"',
    error: '"status":"failed"',
    interrupt: '"type":"turn_aborted"',
    resume: "mi74 draft unsent",
    clear: "mi74 after-new",
    "same-cwd-a": "mi74 samecwd a",
    "same-cwd-b": "mi74 samecwd b",
  },
};

const EPOCH_MS: number = Date.UTC(2000, 0, 1);
const DAY_MS: number = 24 * 60 * 60 * 1000;
const FAKE_UUID = /^00000000-0000-4000-8000-\d{12}$/;
const FAKE_PREFIXED_ID = /^(call|toolu|msg|req|rs|ctc|turn)_0{12}\d{4}$/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const TIMESTAMP_KEYS = /(timestamp|_at|At|_ms|Ms)$/;
const VERSION_KEYS = /^(version|cli_version|cliVersion)$/;
const PRIVATE_KEYS = /(account|organi[sz]ation|email|user_?id|owner)/i;
// Patterns no value may hold, whatever list it might also be on.
const LEAKS: readonly RegExp[] = [
  /\/(Users|home|private)\//,
  /\/var\/folders\//,
  /\/tmp\/mi74/,
  /(Users|private-tmp|var-folders)-/,
  /[\w.+-]+@[\w-]+\.\w+/,
  /\b(sk|ghp|gho|xox[bp])[-_][\w-]{8,}/,
  /[A-Za-z0-9+/=_-]{64,}/,
];

const keys = new Set<string>(vocabulary.keys);
const values = new Set<string>([...vocabulary.enums, ...vocabulary.syntheticTexts, ...vocabulary.placeholders]);

function epochViolation(milliseconds: number, at: string): string[] {
  return milliseconds >= EPOCH_MS && milliseconds < EPOCH_MS + DAY_MS ? [] : [`${at}: date outside the synthetic day`];
}

// The path of the running user, whoever that is, so no real name is written into this file.
function namesThisMachine(text: string): boolean {
  const { username } = userInfo();
  if (text.includes(homedir())) return true;
  return username.length >= 4 && new RegExp(`(^|[^A-Za-z0-9])${username}($|[^A-Za-z0-9])`).test(text);
}

function violations(value: unknown, key: string = "", at: string = "$"): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => violations(item, key, `${at}[${index}]`));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([childKey, child]) => [
      ...(keys.has(childKey) ? [] : [`${at}: unknown key`]),
      ...violations(child, childKey, `${at}.${childKey}`),
    ]);
  }
  if (PRIVATE_KEYS.test(key) && value !== null) return [`${at}: value under an identity key`];
  if (typeof value === "number") {
    // Ten digits and up is an epoch; durations and token counts stay far below.
    if (value < 1e9) return [];
    return epochViolation(value < 1e12 ? value * 1000 : value, at);
  }
  if (typeof value !== "string" || value === "") return [];
  if (LEAKS.some((pattern) => pattern.test(value)) || namesThisMachine(value)) return [`${at}: leak pattern`];
  if (ISO_TIMESTAMP.test(value)) return epochViolation(Date.parse(value), at);
  if (TIMESTAMP_KEYS.test(key) && /\d{4}-\d{2}-\d{2}/.test(value)) return [`${at}: unrecognised date`];
  if (VERSION_KEYS.test(key)) return Object.values(VERSIONS).includes(value) ? [] : [`${at}: unknown version`];
  if (FAKE_UUID.test(value) || FAKE_PREFIXED_ID.test(value) || values.has(value)) return [];
  return [`${at}: value outside the contract`];
}

interface ManifestEntry {
  cliVersion: string;
  files?: string[];
  notProduced?: string;
}

function readManifest(): Record<string, Record<string, ManifestEntry>> {
  return JSON.parse(readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
}

function expectedFiles(provider: string, scenario: string): string[] {
  const stems: string[] = scenario === "same-cwd" ? ["same-cwd-a", "same-cwd-b"] : [scenario];
  return stems.map((stem) => `${provider}/${stem}.jsonl`);
}

function records(file: string): unknown[] {
  return readFileSync(path.join(ROOT, file), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as unknown);
}

function sessionIds(file: string): Set<string> {
  return new Set([...readFileSync(path.join(ROOT, file), "utf8").matchAll(/"(?:sessionId|session_id|id)":"(00000000-[\d-]+)"/g)].map((match) => match[1]));
}

describe("conversation fixtures", () => {
  it("given every provider and scenario when the manifest is read then each has its files or a fixed reason", () => {
    const manifest = readManifest();
    expect(Object.keys(manifest).sort()).toEqual(Object.keys(VERSIONS).sort());
    const listed: string[] = [];
    for (const [provider, scenarios] of Object.entries(manifest)) {
      expect(Object.keys(scenarios).sort()).toEqual([...SCENARIOS].sort());
      for (const [scenario, entry] of Object.entries(scenarios)) {
        expect(entry.cliVersion).toBe(VERSIONS[provider]);
        expect((entry.files === undefined) !== (entry.notProduced === undefined)).toBe(true);
        if (entry.files === undefined) {
          expect(NOT_PRODUCED_REASONS).toContain(entry.notProduced);
          continue;
        }
        expect(entry.files).toEqual(expectedFiles(provider, scenario));
        listed.push(...entry.files);
      }
    }
    // Every file under the folder, so a stray one cannot sit there unchecked.
    const onDisk: string[] = readdirSync(ROOT, { recursive: true, encoding: "utf8" }).filter((name) =>
      statSync(path.join(ROOT, name)).isFile()
    );
    expect(onDisk.sort()).toEqual(["manifest.json", ...listed].sort());
    for (const file of listed) {
      expect(statSync(path.join(ROOT, file)).size).toBeGreaterThan(0);
      expect(records(file).length).toBeGreaterThan(0);
    }
  });

  it("given a trialed provider when the fixtures are read then each scenario still shows what it is for", () => {
    const manifest = readManifest();
    for (const [provider, scenarios] of Object.entries(MARKERS)) {
      for (const [stem, marker] of Object.entries(scenarios)) {
        const file: string = `${provider}/${stem}.jsonl`;
        expect(manifest[provider][stem.replace(/-[ab]$/, "")].files).toContain(file);
        expect(readFileSync(path.join(ROOT, file), "utf8"), file).toContain(marker);
      }
    }
  });

  it("given two processes in one cwd when both were captured then their session ids differ", () => {
    for (const scenarios of Object.values(readManifest())) {
      const [first, second] = scenarios["same-cwd"].files ?? [];
      if (first === undefined) continue;
      const firstIds = sessionIds(first);
      expect(firstIds.size).toBeGreaterThan(0);
      expect([...sessionIds(second)].filter((id) => firstIds.has(id))).toEqual([]);
    }
  });

  it("given every committed record when checked against the contract then nothing falls outside it", () => {
    const manifest = readManifest();
    const found: string[] = Object.values(manifest)
      .flatMap((scenarios) => Object.values(scenarios).flatMap((entry) => entry.files ?? []))
      .flatMap((file) => records(file).flatMap((record, index) => violations(record, "", `${file}:${index + 1}`)));
    expect(found).toEqual([]);
  });

  it.each([
    ["a dynamic key", { "src/secret-plan.ts": 1 }],
    ["a numeric account id", { accountId: 12345 }],
    ["a string organization id", { organizationUuid: "00000000-0000-4000-8000-000000000001" }],
    ["private text under an allowed key", { text: "quarterly numbers for the client" }],
    ["private text behind the trial prefix", { text: "mi74 quarterly numbers" }],
    ["a home path", { text: "/Users/someone/project" }],
    ["a slug path", { text: "-Users-someone-project" }],
    ["an unmapped uuid", { id: "3b12c244-a04f-4fd8-8324-cb350e4dbfc1" }],
    ["an unmapped call id", { call_id: "call_fdc66b24ef2640cbbd0d4dc92de09dcd" }],
    ["a real date", { timestamp: "2026-12-12T19:20:26.000Z" }],
    ["a real epoch", { startedAtMs: 1797125122000 }],
    ["an unknown version", { version: "1.2.3-client.Internal2026" }],
  ])("given %s when checked then it is rejected", (_label, record) => {
    expect(violations(record)).not.toEqual([]);
  });

  it("given a sanitized record when checked then it passes", () => {
    const record = {
      type: "assistant",
      timestamp: "2000-01-01T00:00:01.500Z",
      sessionId: "00000000-0000-4000-8000-000000000001",
      id: "toolu_0000000000000001",
      version: VERSIONS.claude,
    };
    expect(violations(record)).toEqual([]);
  });
});
