// What /model, /resume, /permissions and /config show inside Conversation: read from what Claude wrote,
// never from its menus (docs/adr/MI-124-dialog-commands.md). Read only; a missing or broken file adds nothing.
import { open, readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { commandIdentity, type ListDeps } from "./claudeCommands";
import { claudeVersionOf, defaultHistoryDeps } from "./conversationHistory";
import { defaultIdentityDeps, heldElsewhere, isProcessAlive, type LiveIdentity } from "./conversationIdentity";
import { redact } from "./dream";
import { runGit } from "./git";
import type { SiblingSnapshot } from "./liveStatus";
import { currentMode } from "./restartCommand";
import { MODEL_CHOICES, type CommandPanel } from "./slashCommands";
import { capturePane } from "./tmux";
import type { InstanceRecord } from "./types";

const MAX_CONVERSATIONS = 20;
const TAIL_BYTES = 256 * 1024;
const MAX_TITLE = 200;
const TRANSCRIPT = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/;

// Settings that hold no secret. Nothing else of a settings file leaves the server.
const SETTINGS: readonly [string, string][] = [
  ["model", "Model"],
  ["theme", "Theme"],
  ["editorMode", "Editor mode"],
  ["language", "Language"],
  ["outputStyle", "Output style"],
  ["verbose", "Verbose output"],
  ["autoCompactEnabled", "Auto-compact"],
  ["permissions.defaultMode", "Default permission mode"],
];

// On top of `redact`: names ending in KEY, and credentials given as a flag, a header or user:password.
const EXTRA_SECRETS: readonly [RegExp, string][] = [
  [/(\b[A-Za-z0-9_]*KEY["']?\s*[=:]\s*["']?)[^\s"')]+/gi, "$1[redacted]"],
  [/(--?[\w-]*(?:token|secret|password|passwd|api-?key|auth)[\w-]*(?:[=\s]+)["']?|\b[\w-]*(?:auth|authorization|token|api-key|secret)[\w-]*:\s*(?:(?:Basic|Token|ApiKey|Digest)\s+)?)(?!Bearer\b|Basic\b)[^\s"')]+/gi, "$1[redacted]"],
  [/((?:^|\s)(?:-u|--user)[=\s]+["']?)[^\s"':]+:(?!\*+(?:[\s"')]|$))[^\s"')]+/g, "$1[redacted]"],
];

const hideSecrets = (rule: string): string =>
  EXTRA_SECRETS.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), redact(rule));

type Fields = Record<string, unknown>;

export interface PanelDeps extends ListDeps {
  snapshot: (instanceId: string) => Promise<{ model?: unknown; sessionId?: unknown; paneJobPid?: unknown } | null>;
  siblings: () => Promise<SiblingSnapshot[]>;
  alive: (pid: unknown) => boolean;
  capture: (pane: string) => Promise<string>;
  // The repository root and the main checkout of a folder, none when it is no repository.
  gitRoots: (cwd: string) => Promise<string[]>;
}

const defaultPanelDeps: PanelDeps = {
  flags: () => defaultHistoryDeps.flags(),
  resolve: (instance) => defaultHistoryDeps.resolve(instance),
  version: (identity) => claudeVersionOf(identity),
  snapshot: (instanceId) => defaultIdentityDeps.readSnapshot(instanceId),
  siblings: () => defaultIdentityDeps.readSiblings(),
  alive: (pid) => isProcessAlive(pid),
  capture: (pane) => capturePane(pane, 0),
  gitRoots: async (cwd) => {
    const found: string = await runGit(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]).catch(() => "");
    const [top, common] = found.split("\n");
    return top && common ? [top, dirname(common)] : [];
  },
};

const readJson = async (file: string): Promise<Fields> => {
  try {
    const value: unknown = JSON.parse(await readFile(file, "utf8"));
    return typeof value === "object" && value !== null ? (value as Fields) : {};
  } catch {
    return {};
  }
};

// The name the person gave it, the one Claude gave it, or what was last asked.
async function title(file: string): Promise<string | undefined> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const buffer: Buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, size - buffer.length);
    const found: Record<string, string> = {};
    for (const line of buffer.toString("utf8", 0, bytesRead).split("\n")) {
      if (!/"(customTitle|aiTitle|lastPrompt)"/.test(line)) continue;
      try {
        const record = JSON.parse(line) as Fields;
        for (const key of ["customTitle", "aiTitle", "lastPrompt"]) {
          if (typeof record[key] === "string" && record[key] !== "") found[key] = record[key];
        }
      } catch {
        // The first line of the tail is cut.
      }
    }
    return (found.customTitle ?? found.aiTitle ?? found.lastPrompt)?.slice(0, MAX_TITLE);
  } finally {
    await handle.close();
  }
}

// Sessions a live process of this profile says it runs, in MI or outside it.
async function running(profile: string, deps: PanelDeps): Promise<Set<string>> {
  const folder: string = join(profile, "sessions");
  const names: string[] = await readdir(folder).catch(() => []);
  const records: Fields[] = await Promise.all(names.filter((name) => name.endsWith(".json")).map((name) => readJson(join(folder, name))));
  return new Set(records.filter((record) => deps.alive(record.pid)).map((record) => String(record.sessionId)));
}

// This one and the newest others of its folder that no other process holds.
async function conversations(identity: LiveIdentity, deps: PanelDeps): Promise<{ sessionId: string; title: string }[]> {
  if (identity.transcript === null) return [];
  const folder: string = dirname(identity.transcript);
  const files = await Promise.all(
    (await readdir(folder).catch(() => [])).flatMap((name) => {
      const sessionId: string | undefined = TRANSCRIPT.exec(name)?.[1];
      if (sessionId === undefined) return [];
      return [stat(join(folder, name)).then(({ mtimeMs }) => ({ sessionId, file: join(folder, name), mtimeMs }))];
    })
  );
  const busy: Set<string> = await running(identity.profile, deps);
  const list: { sessionId: string; title: string }[] = [];
  for (const { sessionId, file } of files.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
    if (list.length >= MAX_CONVERSATIONS) break;
    if (sessionId !== identity.sessionId) {
      if (busy.has(sessionId)) continue;
      if (await heldElsewhere(sessionId, identity.instanceId, { readSiblings: deps.siblings })) continue;
    }
    const name: string | undefined = await title(file).catch(() => undefined);
    if (name !== undefined) list.push({ sessionId, title: name });
  }
  return list;
}

// Asked again when the line is sent.
export async function resumable(identity: LiveIdentity, sessionId: string, deps: PanelDeps = defaultPanelDeps): Promise<boolean> {
  return sessionId !== identity.sessionId && (await conversations(identity, deps)).some((each) => each.sessionId === sessionId);
}

// Least to most important.
async function settingsFiles(identity: LiveIdentity, deps: PanelDeps): Promise<{ file: string; settings: Fields }[]> {
  const folders: string[] = identity.cwd ? [identity.cwd, ...(await deps.gitRoots(identity.cwd))] : [];
  const files: string[] = [
    join(identity.profile, "settings.json"),
    ...["settings.json", "settings.local.json"].flatMap((name) => folders.map((folder) => join(folder, ".claude", name))),
  ];
  return Promise.all([...new Set(files)].map(async (file) => ({ file, settings: await readJson(file) })));
}

const shortened = (identity: LiveIdentity, file: string): string =>
  file.startsWith(`${identity.profile}/`)
    ? file.slice(identity.profile.length + 1)
    : redact(file.replace(identity.cwd ? `${identity.cwd}/` : "", ""));

async function permissionFacts(identity: LiveIdentity, deps: PanelDeps): Promise<NonNullable<CommandPanel["facts"]>> {
  const files = await settingsFiles(identity, deps);
  return ["allow", "ask", "deny"].flatMap((kind) => {
    const seen = new Set<string>();
    return files.flatMap(({ file, settings }) => {
      const rules: unknown = (settings.permissions as Fields | undefined)?.[kind];
      if (!Array.isArray(rules)) return [];
      return rules.flatMap((rule: unknown) => {
        if (typeof rule !== "string" || seen.has(rule)) return [];
        seen.add(rule);
        const group: string = kind[0].toUpperCase() + kind.slice(1);
        return [{ group, label: hideSecrets(rule), value: "", file: shortened(identity, file) }];
      });
    });
  });
}

async function settingFacts(identity: LiveIdentity, deps: PanelDeps): Promise<NonNullable<CommandPanel["facts"]>> {
  const files = (await settingsFiles(identity, deps)).reverse();
  return SETTINGS.flatMap(([key, label]) => {
    for (const { file, settings } of files) {
      const value: unknown = key.split(".").reduce<unknown>((found, part) => (found as Fields | undefined)?.[part], settings);
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        return [{ group: "Settings", label, value: hideSecrets(String(value)), file: shortened(identity, file) }];
      }
    }
    return [];
  });
}

// The model the status line reported, only when it is this session's and this process's.
async function presentModel(identity: LiveIdentity, deps: PanelDeps): Promise<string | undefined> {
  const snapshot = await deps.snapshot(identity.instanceId).catch(() => null);
  const ours: boolean = snapshot?.sessionId === identity.sessionId && snapshot?.paneJobPid === identity.paneJobPid;
  return ours && typeof snapshot?.model === "string" && snapshot.model !== "" ? snapshot.model : undefined;
}

// Undefined for another name, or for anyone who cannot send a command.
export async function commandPanel(instance: InstanceRecord, name: string, deps: PanelDeps = defaultPanelDeps): Promise<CommandPanel | undefined> {
  if (!["/model", "/resume", "/permissions", "/config"].includes(name)) return undefined;
  const identity: LiveIdentity | undefined = await commandIdentity(instance, deps);
  if (identity === undefined) return undefined;
  const { conversationKey } = identity;
  if (name === "/model") {
    const present: string | undefined = await presentModel(identity, deps);
    const running: string | undefined = present?.split(" ")[0].toLowerCase();
    const options = MODEL_CHOICES.map((alias) => ({
      label: alias[0].toUpperCase() + alias.slice(1),
      line: `/config model=${alias}`,
      ...(alias === running && { current: true }),
    }));
    return { conversationKey, present, options };
  }
  if (name === "/resume") {
    const options = (await conversations(identity, deps)).map(({ sessionId, title: label }) => ({
      label,
      line: `/resume ${sessionId}`,
      ...(sessionId === identity.sessionId && { current: true }),
    }));
    return { conversationKey, options };
  }
  if (name === "/config") return { conversationKey, facts: await settingFacts(identity, deps) };
  const mode: string = currentMode(await deps.capture(identity.paneId).catch(() => ""));
  return { conversationKey, present: mode === "unknown" ? undefined : mode, facts: await permissionFacts(identity, deps) };
}
