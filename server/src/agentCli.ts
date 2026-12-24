// What MI asks an agent's own CLI before it starts a child on it: is it installed, and does it know
// this model and effort.
import { execFile } from "node:child_process";
import { constants, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export type Executable = "found" | "missing" | "unknown";
export interface ModelCheck {
  error?: string;
  warning?: string;
}

const TIMEOUT_MS = 5_000;
const CACHE_MS = 10 * 60_000;
const SHIMS = path.resolve(import.meta.dirname, "../scripts/shims");
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

const cache = new Map<string, { at: number; value: unknown }>();

async function cached<T>(key: string, read: () => Promise<T>, keep: (value: T) => boolean): Promise<T> {
  const hit = cache.get(key);
  if (hit !== undefined && Date.now() - hit.at < CACHE_MS) return hit.value as T;
  const value: T = await read();
  if (keep(value)) cache.set(key, { at: Date.now(), value });
  return value;
}

export function _resetAgentCliCacheForTests(): void {
  cache.clear();
}

// No shell: the arguments are fixed lists. null when it failed, ran out of time or could not start.
function run(file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<{ stdout: string; code: number | string | null }> {
  return new Promise((resolve) => {
    execFile(file, args, { env, timeout: TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      resolve({ stdout: String(stdout), code: error === null ? 0 : error.killed ? null : (error.code ?? null) });
    });
  });
}

const isExecutable = (file: string): Promise<boolean> =>
  fs.access(file, constants.X_OK).then(
    () => true,
    () => false
  );

const pathWithoutShims = (): string[] => (process.env.PATH ?? "").split(":").filter((folder) => folder !== "" && path.resolve(folder) !== SHIMS);

const usualFolders = (): string[] => [path.join(os.homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"];

// `name` is one of a fixed list of agent names, never text from a request.
export function findExecutable(name: string, extraFolders: string[] = usualFolders()): Promise<Executable> {
  return cached(
    `find:${name}`,
    async () => {
      const folders: string[] = pathWithoutShims();
      for (const folder of [...folders, ...extraFolders]) {
        if (await isExecutable(path.join(folder, name))) return "found";
      }
      // nvm and custom npm folders are only on the PATH of an interactive shell. The shims are taken
      // out of what it inherits, or MI's own would hide the real one.
      const { stdout, code } = await run(process.env.SHELL || "/bin/zsh", ["-lic", `command -v ${name}`], {
        ...process.env,
        PATH: folders.join(":"),
      });
      const answer: string = stdout.trim().split("\n").at(-1) ?? "";
      if (code === 1 && answer === "") return "missing";
      return code === 0 && path.isAbsolute(answer) && path.dirname(answer) !== SHIMS ? "found" : "unknown";
    },
    // A CLI installed a moment ago must be seen at the next try.
    (value) => value === "found"
  );
}

const RECHECK_MS = 60_000;

// For what every page load asks: without the CLI each lookup opens a login shell, so "not found" lasts a minute too.
export async function findExecutableRecently(name: string): Promise<Executable> {
  const key = `recent:${name}`;
  const hit = cache.get(key);
  if (hit !== undefined && Date.now() - hit.at < RECHECK_MS) return hit.value as Executable;
  const value: Executable = await findExecutable(name);
  cache.set(key, { at: Date.now(), value });
  return value;
}

interface CodexModel {
  slug: string;
  efforts: string[];
}

function codexModels(): Promise<CodexModel[] | null> {
  return cached(
    "codex-models",
    async () => {
      // Told it is already shimmed, so MI's shim on the PATH starts no session watcher.
      const { stdout, code } = await run("codex", ["debug", "models"], { ...process.env, AI_MULTI_SHIM_ACTIVE: "1" });
      if (code !== 0) return null;
      try {
        const { models } = JSON.parse(stdout) as { models: Array<{ slug: string; supported_reasoning_levels?: Array<{ effort: string }> }> };
        const list = models.map((model) => ({ slug: model.slug, efforts: (model.supported_reasoning_levels ?? []).map((level) => level.effort) }));
        return list.length === 0 ? null : list;
      } catch {
        return null;
      }
    },
    (value) => value !== null
  );
}

// `agy models` prints "id<TAB>name"; an id ends in the effort it runs at.
function geminiModels(): Promise<string[] | null> {
  return cached(
    "gemini-models",
    async () => {
      const { stdout, code } = await run("agy", ["models"]);
      const ids: string[] = stdout.split("\n").flatMap((line) => (line.includes("\t") ? [line.split("\t")[0].trim()] : []));
      return code === 0 && ids.length > 0 ? ids : null;
    },
    (value) => value !== null
  );
}

async function checkGemini(model: string | null, effort: string | null): Promise<ModelCheck> {
  const models: string[] | null = await geminiModels();
  if (models === null) return { warning: "The model and effort could not be checked: agy did not list its models." };
  if (model !== null && !models.includes(model)) return { error: `Unknown Gemini model '${model}'. Use one of: ${models.join(", ")}.` };
  const efforts: string[] = [...new Set(models.flatMap((id) => id.match(/-(low|medium|high|xhigh|max)$/)?.[1] ?? []))];
  if (effort !== null && !efforts.includes(effort)) {
    return { error: `Unknown effort '${effort}' for Gemini. Use one of: ${efforts.join(", ")}.` };
  }
  return {};
}

export async function checkModelAndEffort(provider: "claude" | "codex" | "gemini", model: string | null, effort: string | null): Promise<ModelCheck> {
  if (model === null && effort === null) return {};
  if (provider === "gemini") return checkGemini(model, effort);
  if (provider === "claude") {
    // Claude takes aliases and full ids, so only a name that is clearly another engine's is refused.
    if (model !== null && /^(gpt-|gemini-)/i.test(model)) return { error: `'${model}' is not a Claude model.` };
    if (effort !== null && !CLAUDE_EFFORTS.includes(effort)) {
      return { error: `Unknown effort '${effort}' for Claude. Use one of: ${CLAUDE_EFFORTS.join(", ")}.` };
    }
    return {};
  }
  const models: CodexModel[] | null = await codexModels();
  if (models === null) return { warning: "The model and effort could not be checked: Codex did not list its models." };
  const chosen: CodexModel | undefined = models.find((candidate) => candidate.slug === model);
  if (model !== null && chosen === undefined) {
    return { error: `Unknown Codex model '${model}'. Use one of: ${models.map((candidate) => candidate.slug).join(", ")}.` };
  }
  const efforts: string[] = chosen?.efforts ?? [...new Set(models.flatMap((candidate) => candidate.efforts))];
  if (effort !== null && !efforts.includes(effort)) {
    return { error: `Unknown effort '${effort}' for ${model ?? "Codex"}. Use one of: ${efforts.join(", ")}.` };
  }
  return {};
}
