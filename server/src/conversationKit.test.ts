// The provider contract kit. A CLI version is verified once a folder here holds the events its
// transcript must give: fixtures/conversationKit/<provider>/<version>/<stem>.expected.json, read
// from the sibling <stem>.jsonl, else from fixtures/conversation/<provider>/<stem>.jsonl. Adding a
// version is adding those files; a new provider adds its parser to PARSERS.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createClaudeParser } from "./claudeTranscript";
import { parseConversationEvent, type ConversationEvent } from "./conversationContract";
import { violations } from "./fixtures/conversationLeaks";
import type { TranscriptRecord } from "./transcriptReader";
import { eachRow } from "../../test-support/eachRow";

const KIT: string = path.resolve(import.meta.dirname, "fixtures/conversationKit");
const CAPTURES: string = path.resolve(import.meta.dirname, "fixtures/conversation");

const PARSERS: Record<string, (records: TranscriptRecord[], version: string) => ConversationEvent[]> = {
  claude: (records, version) => createClaudeParser("kit", "kit", new Set([version])).push(records).events,
};

interface Case {
  provider: string;
  version: string;
  stem: string;
  input: string;
  sibling: boolean;
  expected: string;
}

const folders = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

const versions: [string, string][] = folders(KIT).flatMap((provider) =>
  folders(path.join(KIT, provider)).map((version): [string, string] => [provider, version])
);

const casesOf = (provider: string, version: string): Case[] =>
  readdirSync(path.join(KIT, provider, version))
    .filter((name) => name.endsWith(".expected.json"))
    .map((name) => {
      const stem: string = name.slice(0, -".expected.json".length);
      const sibling: string = path.join(KIT, provider, version, `${stem}.jsonl`);
      const own: boolean = existsSync(sibling);
      return {
        provider,
        version,
        stem,
        input: own ? sibling : path.join(CAPTURES, provider, `${stem}.jsonl`),
        sibling: own,
        expected: path.join(KIT, provider, version, name),
      };
    });

const cases: Case[] = versions.flatMap(([provider, version]) => casesOf(provider, version));

const values = (file: string): Record<string, unknown>[] =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("contract kit", () => {
  it("has at least one expected file per version folder", () => {
    expect(versions.length).toBeGreaterThan(0);
    for (const [provider, version] of versions) expect(casesOf(provider, version), `${provider}/${version}`).not.toEqual([]);
  });

  it("$provider $version $stem gives its expected events (every row)", () => eachRow(cases, ({ provider, version, input, sibling, expected }) => {
    const source = values(input);
    for (const record of source) {
      if (record.version !== undefined) expect(record.version).toBe(version);
    }
    // Sibling inputs live outside the captures folder, so the leak check runs here.
    if (sibling) expect(source.flatMap((record) => violations(record, [version]))).toEqual([]);
    const events = PARSERS[provider](
      source.map((value, offset) => ({ type: "record", offset, value })),
      version
    );
    for (const event of events) expect(parseConversationEvent(event)).toEqual({ ok: true, value: event });
    expect(events).toEqual(JSON.parse(readFileSync(expected, "utf8")));
  }));
});
