// The commands one Claude session has: the built-ins, plus the files on disk and what its transcript
// says it loaded. A name runs only with a file MI can see and proof that this process has it
// (docs/adr/MI-123-conversation-commands.md). Read only; a missing or broken file adds nothing.
import { open, readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { canRead, canWrite, type ConversationFlags } from "./conversationFlags";
import { claudeHasExtras, claudeVersionOf, defaultHistoryDeps, tailRecords } from "./conversationHistory";
import type { IdentityResolution, LiveIdentity } from "./conversationIdentity";
import { SLASH_COMMANDS, type SlashCommand } from "./slashCommands";
import type { InstanceRecord } from "./types";

export type CommandIdentity = Pick<LiveIdentity, "profile" | "cwd" | "startedAtMs" | "transcript" | "generation">;

const MAX_COMMANDS = 500;
const MAX_FILE_BYTES = 8 * 1024;
const MAX_DESCRIPTION = 200;
const HEAD_BYTES = 1024 * 1024;
const NAME = /^[\w][\w.:-]*$/;

type Fields = Record<string, unknown>;

interface Found {
  name: string;
  description: string;
  // user-invocable: false
  hidden: boolean;
  // disable-model-invocation: true, which no listing names
  manual: boolean;
  // The whole frontmatter was read.
  whole: boolean;
  // Newest change of anything that makes it available.
  changedAt: number;
}

async function head(path: string, bytes: number): Promise<string> {
  const handle = await open(path, "r");
  try {
    const buffer: Buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function readEntry(path: string, fallback: string, prefix: string, named: boolean, changedAt: number): Promise<Found | undefined> {
  try {
    const text: string = await head(path, MAX_FILE_BYTES);
    const opened: boolean = /^---\r?\n/.test(text);
    const front: string | undefined = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
    const field = (key: string): string | undefined =>
      new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(front ?? "")?.[1].trim().replace(/^(["'])(.*)\1$/, "$2");
    const name: string = prefix + ((named && field("name")) || fallback);
    if (!NAME.test(name)) return undefined;
    return {
      name: `/${name}`,
      description: (field("description") ?? "").slice(0, MAX_DESCRIPTION),
      hidden: field("user-invocable") === "false",
      manual: field("disable-model-invocation") === "true",
      whole: !opened || front !== undefined,
      // The folder too: a moved or renamed one leaves the times of the files inside as they were.
      changedAt: Math.max(changedAt, (await stat(path)).ctimeMs, (await stat(dirname(path))).ctimeMs),
    };
  } catch {
    return undefined;
  }
}

const entries = async (directory: string, recursive: boolean = false) =>
  readdir(directory, { withFileTypes: true, recursive }).catch(() => []);

// commands/**/*.md and skills/*/SKILL.md under one folder. A nested command is "sub:name".
async function scan(root: string, prefix: string, changedAt: number): Promise<(Found | undefined)[]> {
  const commands: string = join(root, "commands");
  const skills: string = join(root, "skills");
  const files = (await entries(commands, true)).filter((entry) => !entry.isDirectory() && entry.name.endsWith(".md")).slice(0, MAX_COMMANDS);
  const folders = (await entries(skills)).filter((entry) => entry.name !== "synced").slice(0, MAX_COMMANDS);
  return Promise.all([
    ...files.map((entry) => {
      const path: string = join(entry.parentPath, entry.name);
      const name: string = relative(commands, path).slice(0, -".md".length).split("/").join(":");
      return readEntry(path, name, prefix, false, changedAt);
    }),
    ...folders.map((entry) => readEntry(join(skills, entry.name, "SKILL.md"), basename(entry.name), prefix, true, changedAt)),
  ]);
}

// An unreadable file is empty and changes nothing.
async function json(path: string): Promise<{ value: Fields; changedAt: number }> {
  try {
    const changedAt: number = (await stat(path)).ctimeMs;
    return { value: JSON.parse(await readFile(path, "utf8")) ?? {}, changedAt };
  } catch {
    return { value: {}, changedAt: 0 };
  }
}

async function plugins(profile: string, cwd: string | undefined): Promise<(Found | undefined)[]> {
  const settings = [join(profile, "settings.json")];
  if (cwd !== undefined) settings.push(join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json"));
  const read = await Promise.all(settings.map(json));
  const enabled: Fields = Object.assign({}, ...read.map(({ value }) => value.enabledPlugins));
  const installed = await json(join(profile, "plugins", "installed_plugins.json"));
  const changedAt: number = Math.max(installed.changedAt, ...read.map((file) => file.changedAt));
  const found = Object.entries((installed.value.plugins ?? {}) as Record<string, unknown>).flatMap(([key, installs]) => {
    if (enabled[key] !== true || !Array.isArray(installs)) return [];
    const mine = (installs as Fields[]).find((each) => each.projectPath === undefined || each.projectPath === cwd);
    return typeof mine?.installPath === "string" ? [scan(mine.installPath, `${key.split("@")[0]}:`, changedAt)] : [];
  });
  return (await Promise.all(found)).flat();
}

// The last listing seen of each process, so /clear does not shorten the list.
const remembered = new Map<string, Set<string>>();

// The newest initial skill_listing this process wrote, plus the deltas after it.
async function listing({ transcript, startedAtMs, generation }: CommandIdentity): Promise<Set<string> | undefined> {
  if (transcript === null || startedAtMs === undefined) return undefined;
  let records: Fields[] = [];
  try {
    const first: Fields[] = (await head(transcript, HEAD_BYTES)).split("\n").flatMap((line) => {
      try {
        return [JSON.parse(line) as Fields];
      } catch {
        return [];
      }
    });
    records = [...first, ...(await tailRecords(transcript))];
  } catch {
    return remembered.get(generation);
  }
  const unique = new Map<unknown, Fields>(records.map((record) => [record?.uuid, record]));
  const listed = [...unique.values()]
    .filter((record) => (record?.attachment as Fields | undefined)?.type === "skill_listing" && Date.parse(String(record.timestamp)) >= startedAtMs)
    .sort((a, b) => Date.parse(String(a.timestamp)) - Date.parse(String(b.timestamp)))
    .map((record) => record.attachment as Fields);
  const initial: number = listed.map((each) => each.isInitial === true).lastIndexOf(true);
  if (initial === -1) return remembered.get(generation);
  const names = new Set<string>(
    listed.slice(initial).flatMap((each) => (Array.isArray(each.names) ? each.names.map((name) => `/${String(name)}`) : []))
  );
  remembered.set(generation, names);
  return names;
}

export async function claudeCommands(identity: CommandIdentity): Promise<SlashCommand[]> {
  const { profile, cwd, startedAtMs } = identity;
  const roots: string[] = cwd === undefined ? [profile] : [profile, join(cwd, ".claude")];
  const disk: Found[] = (await Promise.all([...roots.map((root) => scan(root, "", 0)), plugins(profile, cwd)]))
    .flat()
    .filter((found): found is Found => found !== undefined);
  const loaded: Set<string> | undefined = await listing(identity);
  const builtIns: SlashCommand[] = SLASH_COMMANDS.claude ?? [];
  const taken = new Set<string>(builtIns.map((command) => command.name));
  const hidden = new Set<string>(disk.filter((found) => found.hidden).map((found) => found.name));
  const proven = (found: Found): boolean =>
    startedAtMs !== undefined &&
    found.whole &&
    (loaded?.has(found.name) === true || (found.changedAt < startedAtMs && (loaded === undefined || found.manual)));
  const others = new Map<string, SlashCommand>();
  for (const found of disk) {
    if (taken.has(found.name) || hidden.has(found.name)) continue;
    if (others.get(found.name)?.runs === "composer") continue;
    others.set(found.name, { name: found.name, description: found.description, runs: proven(found) ? "composer" : "terminal" });
  }
  for (const name of loaded ?? []) {
    if (!taken.has(name) && !hidden.has(name) && !others.has(name)) others.set(name, { name, description: "", runs: "terminal" });
  }
  return [...builtIns, ...[...others.values()].sort((a, b) => a.name.localeCompare(b.name))].slice(0, MAX_COMMANDS);
}

export interface ListDeps {
  flags: () => Promise<ConversationFlags>;
  resolve: (instance: InstanceRecord) => Promise<IdentityResolution>;
  version: (identity: LiveIdentity) => Promise<string | null>;
}

const defaultListDeps: ListDeps = {
  flags: () => defaultHistoryDeps.flags(),
  resolve: (instance) => defaultHistoryDeps.resolve(instance),
  version: (identity) => claudeVersionOf(identity),
};

// Undefined for anyone who cannot send a command: Codex, Cursor, sending off or an old CLI.
export async function commandIdentity(instance: InstanceRecord, deps: ListDeps = defaultListDeps): Promise<LiveIdentity | undefined> {
  const flags: ConversationFlags = await deps.flags();
  const resolution: IdentityResolution = await deps.resolve(instance);
  if (resolution.status !== "resolved") return undefined;
  const { identity } = resolution;
  if (identity.provider !== "claude" || !canRead(flags, identity.provider) || !canWrite(flags, identity.provider)) return undefined;
  return claudeHasExtras(await deps.version(identity)) ? identity : undefined;
}

export async function listCommands(instance: InstanceRecord, deps: ListDeps = defaultListDeps): Promise<SlashCommand[]> {
  const identity: LiveIdentity | undefined = await commandIdentity(instance, deps);
  return identity ? claudeCommands(identity) : [];
}

// Whether a local command wrote its output (an empty one too) or was not known, at or after `since`.
export async function commandEnded(transcript: string, since: number): Promise<boolean> {
  const records: Fields[] = await tailRecords(transcript).catch(() => []);
  return records.some((record) => {
    if (!(Date.parse(String(record.timestamp)) >= since)) return false;
    const content: unknown = record.content ?? (record.message as Fields | undefined)?.content;
    return typeof content === "string" && /^(<local-command-(stdout|stderr)>|Unknown command:)/.test(content);
  });
}
