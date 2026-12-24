import { beforeEach, describe, expect, it, vi } from "vitest";

// Full in-memory replacement for node:fs's promises API, keyed by absolute path. This is
// deliberate and not just a convenience: store.ts's data paths (stateFilePath, backupFilePath,
// quarantineDirectory) are fixed, computed once from the module's own location - there is no
// injectable "use a scratch directory" override - so any test that touched the real
// filesystem would be reading and writing this repo's actual server/data/instances.json, the
// user's real instance registry. Mocking "node:fs" entirely makes that impossible regardless
// of what a test does. The in-memory Map lives INSIDE the factory (rather than a top-level
// variable referenced from it) and is exported as `__testFiles` from the mocked module itself
// - vi.mock factories are hoisted above the rest of the file and cannot reference top-level
// variables declared elsewhere in it, so reaching back into the module's own exports (via the
// `fs` import below, after the mock is registered) is the standard way to share this state
// with the tests that need to seed or inspect it.
function enoent(filePath: string): NodeJS.ErrnoException {
  const error = new Error(`ENOENT: no such file or directory, open '${filePath}'`) as NodeJS.ErrnoException;
  error.code = "ENOENT";
  return error;
}

vi.mock("node:fs", () => {
  const files = new Map<string, string>();
  return {
    __testFiles: files,
    promises: {
      readFile: vi.fn(async (filePath: string) => {
        const content = files.get(filePath);
        if (content === undefined) {
          throw enoent(filePath);
        }
        return content;
      }),
      writeFile: vi.fn(async (filePath: string, content: string) => {
        files.set(filePath, content);
      }),
      rename: vi.fn(async (from: string, to: string) => {
        const content = files.get(from);
        if (content === undefined) {
          throw enoent(from);
        }
        files.set(to, content);
        files.delete(from);
      }),
      mkdir: vi.fn(async () => undefined),
      readdir: vi.fn(async (dirPath: string) => {
        const prefix = dirPath.endsWith("/") ? dirPath : `${dirPath}/`;
        return [...files.keys()]
          .filter((filePath) => filePath.startsWith(prefix) && !filePath.slice(prefix.length).includes("/"))
          .map((filePath) => filePath.slice(prefix.length));
      }),
      rm: vi.fn(async (filePath: string) => {
        files.delete(filePath);
      }),
    },
  };
});

import * as fs from "node:fs";
import {
  _resetStoreStateForTests,
  backupFilePath,
  isValidDashboardState,
  loadState,
  migrateLegacyState,
  quarantineDirectory,
  saveState,
  stateFilePath,
} from "./store";
import type { DashboardState, InstanceRecord } from "./types";

const testFiles = (fs as unknown as { __testFiles: Map<string, string> }).__testFiles;

function makeValidState(overrides: Partial<DashboardState> = {}): DashboardState {
  return {
    schemaVersion: 3,
    config: { locations: ["/repo"], enabledProviders: ["claude", "codex", "cursor", "custom"] },
    instances: [
      {
        id: "abc123",
        label: "main",
        locationPath: "/repo",
        tmuxSession: "ccdash-abc123",
        provider: "claude",
        command: "claude",
        model: null,
        effort: null,
        fontSize: 13,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    sessionsByKey: {},
    ...overrides,
  };
}

beforeEach(() => {
  testFiles.clear();
  _resetStoreStateForTests();
});

describe("state migration", () => {
  it("migrates Claude-only state to the current schema without losing sessions", () => {
    const migrated = migrateLegacyState({
      config: { locations: ["/repo"] },
      instances: [
        {
          id: "old",
          label: "main",
          locationPath: "/repo",
          tmuxSession: "ccdash-old",
          command: "claude-custom",
          model: null,
          effort: null,
          fontSize: 13,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      sessionsByKey: { "/repo::main": "session-1" },
    });

    expect(migrated.schemaVersion).toBe(3);
    expect(migrated.instances[0]).toMatchObject({ provider: "claude", command: "claude-custom" });
    expect(migrated.sessionsByKey).toEqual({ "claude::/repo::main": "session-1" });
  });
});

describe("isValidDashboardState", () => {
  it("accepts a well-formed state", () => {
    expect(isValidDashboardState(makeValidState())).toBe(true);
  });

  it("rejects a JSON value that parsed fine but has the wrong shape entirely", () => {
    expect(isValidDashboardState({ hello: "world" })).toBe(false);
    expect(isValidDashboardState([1, 2, 3])).toBe(false);
    expect(isValidDashboardState("just a string")).toBe(false);
    expect(isValidDashboardState(null)).toBe(false);
  });

  it("rejects an instance missing a required field", () => {
    const state = makeValidState();
    // @ts-expect-error deliberately malformed for the test
    delete state.instances[0].tmuxSession;
    expect(isValidDashboardState(state)).toBe(false);
  });

  it("rejects an instance with an invalid provider", () => {
    const state = makeValidState();
    (state.instances[0] as unknown as { provider: string }).provider = "not-a-real-provider";
    expect(isValidDashboardState(state)).toBe(false);
  });

  it("rejects a non-array config.locations or non-array instances", () => {
    expect(isValidDashboardState({ ...makeValidState(), instances: "not an array" })).toBe(false);
    expect(isValidDashboardState({ ...makeValidState(), config: { locations: "nope", enabledProviders: [] } })).toBe(
      false
    );
  });

  it("rejects the wrong schemaVersion", () => {
    expect(isValidDashboardState({ ...makeValidState(), schemaVersion: 99 })).toBe(false);
  });
});

describe("loadState", () => {
  it("returns an empty state on a genuinely fresh install (no primary, no backup)", async () => {
    const state = await loadState();
    expect(state.instances).toEqual([]);
  });

  it("loads and caches the primary file when it is valid", async () => {
    const valid = makeValidState();
    testFiles.set(stateFilePath, JSON.stringify(valid));
    const state = await loadState();
    expect(state.instances[0]?.id).toBe("abc123");
    // Cached: a second call must not re-read the file (proven by clearing it and confirming
    // the same in-memory state is still returned).
    testFiles.delete(stateFilePath);
    expect((await loadState()).instances[0]?.id).toBe("abc123");
  });

  it("opportunistically writes a valid primary read to the backup, even if no backup existed before", async () => {
    testFiles.set(stateFilePath, JSON.stringify(makeValidState()));
    await loadState();
    expect(testFiles.has(backupFilePath)).toBe(true);
  });

  it("restores from a valid backup when the primary file is missing entirely", async () => {
    testFiles.set(backupFilePath, JSON.stringify(makeValidState({ instances: [] })));
    const state = await loadState();
    expect(state).toMatchObject({ instances: [] });
    // Restoration is durable, not just in-memory: a fresh process (simulated by resetting
    // the cache) must be able to load the SAME state straight from the primary file now.
    _resetStoreStateForTests();
    expect(testFiles.has(stateFilePath)).toBe(true);
  });

  // The central invariant of the whole recovery design: corruption must never silently
  // become an empty registry, because that turns every real instance's uuid into a
  // permanent-looking fatal 4004 (see attachErrors.ts) while looking, to the user, like a
  // clean fresh install with nothing wrong.
  it("restores from backup, and quarantines the corrupt primary, when the primary is unparseable JSON", async () => {
    testFiles.set(stateFilePath, "{ this is not valid json");
    const goodBackup = makeValidState();
    testFiles.set(backupFilePath, JSON.stringify(goodBackup));

    const state = await loadState();

    expect(state.instances[0]?.id).toBe("abc123");
    const quarantined = [...testFiles.keys()].filter((key) => key.startsWith(quarantineDirectory));
    expect(quarantined).toHaveLength(1);
    expect(testFiles.get(quarantined[0])).toBe("{ this is not valid json");
  });

  it("restores from backup when the primary parses as JSON but fails schema validation", async () => {
    testFiles.set(stateFilePath, JSON.stringify({ this: "does not match DashboardState at all" }));
    testFiles.set(backupFilePath, JSON.stringify(makeValidState()));

    const state = await loadState();
    expect(state.instances[0]?.id).toBe("abc123");
  });

  it("throws (never silently returns an empty state) when both primary and backup are unusable", async () => {
    testFiles.set(stateFilePath, "{ not json");
    testFiles.set(backupFilePath, "{ also not json");

    await expect(loadState()).rejects.toThrow();
  });

  it("never caches a state after a failed recovery: a later successful load can still recover", async () => {
    testFiles.set(stateFilePath, "{ not json");
    await expect(loadState()).rejects.toThrow();

    // The user (or an admin) fixes the primary file between attempts.
    testFiles.set(stateFilePath, JSON.stringify(makeValidState()));
    const state = await loadState();
    expect(state.instances[0]?.id).toBe("abc123");
  });

  // The exact race the audit flagged: two callers both hitting corruption at once must never
  // let one see the other's in-flight quarantine as an ENOENT and fall through to "fresh
  // install", silently discarding every real instance.
  it("serializes concurrent callers through one recovery attempt instead of racing", async () => {
    testFiles.set(stateFilePath, "{ not valid json");
    testFiles.set(backupFilePath, JSON.stringify(makeValidState()));

    const [first, second, third] = await Promise.all([loadState(), loadState(), loadState()]);

    expect(first).toBe(second);
    expect(second).toBe(third);
    expect(first.instances[0]?.id).toBe("abc123");
    // Only one quarantine file, not one per concurrent caller.
    const quarantined = [...testFiles.keys()].filter((key) => key.startsWith(quarantineDirectory));
    expect(quarantined).toHaveLength(1);
  });

  it("rotates quarantine files, keeping only the most recent MAX_QUARANTINED_FILES", async () => {
    testFiles.set(backupFilePath, JSON.stringify(makeValidState()));
    for (let i = 0; i < 8; i += 1) {
      testFiles.set(stateFilePath, `{ corrupt attempt ${i}`);
      await loadState();
      _resetStoreStateForTests();
    }
    const quarantined = [...testFiles.keys()].filter((key) => key.startsWith(quarantineDirectory));
    expect(quarantined.length).toBeLessThanOrEqual(5);
  });
});

describe("saveState", () => {
  it("writes the primary file and updates the backup on success", async () => {
    const state = makeValidState();
    await saveState(state);
    expect(JSON.parse(testFiles.get(stateFilePath) ?? "null")).toMatchObject({ instances: [{ id: "abc123" }] });
    expect(JSON.parse(testFiles.get(backupFilePath) ?? "null")).toMatchObject({ instances: [{ id: "abc123" }] });
  });

  it("publishes cachedState only after the primary write succeeds", async () => {
    const state = makeValidState();
    await saveState(state);
    // Proven by loadState now returning the saved state WITHOUT ever reading the file again:
    // clear the backing file and confirm the cache still serves it.
    testFiles.clear();
    expect((await loadState()).instances[0]?.id).toBe("abc123");
  });

  it("does not publish cachedState when the primary write fails", async () => {
    const fsPromises = (fs as unknown as { promises: { rename: ReturnType<typeof vi.fn> } }).promises;
    fsPromises.rename.mockRejectedValueOnce(new Error("disk full"));

    await expect(saveState(makeValidState())).rejects.toThrow("disk full");

    // Falls through to loadState's own fresh-install path (no primary file was ever
    // committed), proving nothing was cached from the failed save.
    const state = await loadState();
    expect(state.instances).toEqual([]);
  });

  it("a failed backup update does not fail the overall save (primary already committed)", async () => {
    const fsPromises = (fs as unknown as { promises: { writeFile: ReturnType<typeof vi.fn> } }).promises;
    // Once-only, so the failure does not leak into the tests that run after this one: the
    // primary's tmp-file write goes through, the backup's fails.
    fsPromises.writeFile.mockImplementationOnce(async (filePath: string, content: string) => {
      testFiles.set(filePath, content);
    });
    fsPromises.writeFile.mockImplementationOnce(async (filePath: string, content: string) => {
      if (!filePath.includes(".backup")) {
        testFiles.set(filePath, content);
        return;
      }
      throw new Error("backup disk full");
    });

    await expect(saveState(makeValidState())).resolves.toBeUndefined();
    expect(testFiles.has(stateFilePath)).toBe(true);
  });
});

describe("migrateLegacyState with a new agent", () => {
  const load = (config: Record<string, unknown>) =>
    migrateLegacyState({ schemaVersion: 3, config: { locations: [], ...config }, instances: [], sessionsByKey: { "gemini::/repo::a": "s" } } as never);

  it("turns Gemini on once: what was off stays off, and so does Gemini once turned off", () => {
    const first = load({ enabledProviders: ["claude"] });
    expect(first.config.enabledProviders).toEqual(["claude", "gemini"]);
    expect(load(first.config as never).config).toEqual(first.config);
    expect(load({ ...first.config, enabledProviders: ["claude"] }).config.enabledProviders).toEqual(["claude"]);
    expect(first.sessionsByKey).toEqual({ "gemini::/repo::a": "s" });
  });
});

describe("migrateLegacyState with the conversation flags", () => {
  const legacy = (config: Record<string, unknown>) =>
    migrateLegacyState({ config: { locations: ["/repo"], enabledProviders: ["claude"], ...config }, instances: [], sessionsByKey: {} } as never);

  it("keeps them across a load, fails closed on a bad one and adds none where there are none", () => {
    expect(legacy({ conversation: { enabled: false } }).config.conversation?.enabled).toBe(false);
    expect(legacy({ conversation: { enabled: "false" } }).config.conversation?.enabled).toBe(false);
    expect("conversation" in legacy({}).config).toBe(false);
  });
});

describe("migrateLegacyState with gitlabTokenEnv", () => {
  function legacyWith(config: Record<string, unknown>): Parameters<typeof migrateLegacyState>[0] {
    return { config: { locations: ["/repo"], enabledProviders: ["claude"], ...config }, instances: [], sessionsByKey: {} } as never;
  }

  it("keeps valid entries", () => {
    const migrated = migrateLegacyState(legacyWith({ gitlabTokenEnv: { "gitlab.example.com": "CORP_GITLAB", "git.other.example.org": "OTHER_GITLAB" } }));

    expect(migrated.config.gitlabTokenEnv).toEqual({ "gitlab.example.com": "CORP_GITLAB", "git.other.example.org": "OTHER_GITLAB" });
    expect(isValidDashboardState(migrated)).toBe(true);
  });

  it("drops invalid entries without invalidating the state", () => {
    const migrated = migrateLegacyState(
      legacyWith({
        gitlabTokenEnv: {
          "gitlab.example.com": "CORP_GITLAB",
          "Bad Host": "CORP_GITLAB",
          "user@evil.example.com": "CORP_GITLAB",
          "evil.example.com:8443": "CORP_GITLAB",
          "git.other.example.org": "bad name",
          "git.third.example.org": "DASHBOARD_PASSWORD",
          "git.fourth.example.org": "GITHUB_TOKEN",
          "git.fifth.example.org": 7,
          "git.sixth.example.org": "ANTHROPIC_API_KEY",
        },
      })
    );

    expect(migrated.config.gitlabTokenEnv).toEqual({ "gitlab.example.com": "CORP_GITLAB" });
    expect(isValidDashboardState(migrated)).toBe(true);
  });

  it("drops a __proto__ key without polluting the map or the prototype", () => {
    const migrated = migrateLegacyState(legacyWith({ gitlabTokenEnv: JSON.parse('{"__proto__":"CORP_GITLAB","gitlab.example.com":"CORP_GITLAB"}') }));

    expect(Object.keys(migrated.config.gitlabTokenEnv ?? {})).toEqual(["gitlab.example.com"]);
    expect(Object.getPrototypeOf(migrated.config.gitlabTokenEnv)).toBe(Object.prototype);
  });

  it.each([["a string", "x"], ["an array", ["gitlab.example.com"]], ["null", null], ["a number", 3]])("drops a map that is %s without invalidating the state", (_name, value) => {
    const migrated = migrateLegacyState(legacyWith({ gitlabTokenEnv: value }));

    expect(isValidDashboardState(migrated)).toBe(true);
    expect(migrated.config.gitlabTokenEnv === undefined || Object.keys(migrated.config.gitlabTokenEnv).length === 0).toBe(true);
  });

  it("adds no gitlabTokenEnv key when the config has none", () => {
    const migrated = migrateLegacyState(legacyWith({}));

    expect("gitlabTokenEnv" in migrated.config).toBe(false);
  });

  it("survives a save and load round trip with the map intact", async () => {
    const state = makeValidState();
    state.config = { ...state.config, gitlabTokenEnv: { "gitlab.example.com": "CORP_GITLAB" } };

    await saveState(state);
    _resetStoreStateForTests();
    const loaded = await loadState();

    expect(loaded.config.gitlabTokenEnv).toEqual({ "gitlab.example.com": "CORP_GITLAB" });
  });
});

// Shaped like what the v2 server wrote: every optional field a real registry can carry.
function makeV2File(): Record<string, unknown> {
  return {
    schemaVersion: 2,
    config: { locations: ["/repo", "/other"], enabledProviders: ["claude", "codex"], gitlabTokenEnv: { "gitlab.example.com": "CORP_GITLAB" } },
    instances: [
      {
        id: "plain",
        label: "main",
        locationPath: "/repo",
        tmuxSession: "ccdash-plain",
        provider: "claude",
        command: "claude",
        model: "opus",
        effort: "high",
        sessionId: "session-1",
        configDir: "/home/me/.claude-me",
        fontSize: 14,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "tree",
        label: "feature",
        locationPath: "/repo-feature",
        tmuxSession: "ccdash-tree",
        provider: "codex",
        command: "codex",
        model: null,
        effort: null,
        fontSize: 13,
        createdAt: "2026-02-01T00:00:00.000Z",
        shellOnly: false,
        worktree: { sourcePath: "/repo", branch: "feature", created: true },
        prEvents: { enabled: true, paused: false, botLogins: ["ci-bot"] },
      },
    ],
    sessionsByKey: { "claude::/repo::main": "session-1" },
  };
}

const ORCHESTRATION_KEYS = ["orchestrator", "tokenHash", "conductorTokenHash", "parentId", "tag"] as const;

describe("schema v3 migration", () => {
  it("serves a v2 registry as v3 with every instance unchanged and none of them orchestration-aware", async () => {
    const v2File = makeV2File();
    testFiles.set(stateFilePath, JSON.stringify(v2File));

    const state = await loadState();

    expect(state.schemaVersion).toBe(3);
    expect(state.instances).toEqual(v2File.instances);
    expect(state.sessionsByKey).toEqual(v2File.sessionsByKey);
    expect(state.config.gitlabTokenEnv).toEqual({ "gitlab.example.com": "CORP_GITLAB" });
    for (const instance of state.instances) {
      for (const key of ORCHESTRATION_KEYS) expect(key in instance).toBe(false);
    }
    // The primary stays v2 on disk until a save; the backup already holds the migrated v3.
    expect(JSON.parse(testFiles.get(stateFilePath) ?? "null").schemaVersion).toBe(2);
    expect(JSON.parse(testFiles.get(backupFilePath) ?? "null").schemaVersion).toBe(3);
  });

  it("drops orchestration keys found in a pre-v3 file, such as one a rolled-back server re-stamped as v2", () => {
    const v2File = makeV2File();
    const firstInstance = (v2File.instances as Array<Record<string, unknown>>)[0];
    Object.assign(firstInstance, {
      orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } },
      tokenHash: "abc",
      conductorTokenHash: "def",
      parentId: "tree",
      tag: { label: "MI-1" },
    });

    const migrated = migrateLegacyState(v2File as never);

    for (const key of ORCHESTRATION_KEYS) expect(key in migrated.instances[0]).toBe(false);
    expect(migrated.instances[0].id).toBe("plain");
    expect(isValidDashboardState(migrated)).toBe(true);
  });

  it("migrates a v2 backup when the primary file is missing", async () => {
    testFiles.set(backupFilePath, JSON.stringify(makeV2File()));

    const state = await loadState();

    expect(state.schemaVersion).toBe(3);
    expect(state.instances.map((instance) => instance.id)).toEqual(["plain", "tree"]);
  });

  it("keeps the orchestration fields of a v3 file", () => {
    const withOrchestrator = makeValidState({
      instances: [{ ...makeValidState().instances[0], orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } } }],
    });

    const migrated = migrateLegacyState(withOrchestrator as never);

    expect(migrated.instances[0].orchestrator).toEqual({ config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } });
  });

  // Anything outside the known versions must stay invalid instead of being silently rewritten.
  it.each([[4], [0], [1.5], ["3"], [null]])("quarantines a primary with schemaVersion %j and restores the backup", async (version) => {
    testFiles.set(stateFilePath, JSON.stringify({ ...makeValidState(), schemaVersion: version }));
    testFiles.set(backupFilePath, JSON.stringify(makeValidState()));

    const state = await loadState();

    expect(state.schemaVersion).toBe(3);
    expect([...testFiles.keys()].filter((key) => key.startsWith(quarantineDirectory))).toHaveLength(1);
  });

  it("throws when the primary has a newer schemaVersion and there is no backup", async () => {
    testFiles.set(stateFilePath, JSON.stringify({ ...makeValidState(), schemaVersion: 4 }));

    await expect(loadState()).rejects.toThrow();
  });
});

describe("conductor tokens in the registry", () => {
  const ORCH_TOKEN = "5f4dcc3b5aa765d61d8327deb882cf99";
  const CONDUCTOR_TOKEN = "098f6bcd4621d373cade4e832627b4f6";

  it("copies the orchestrator hash of every instance, with the same hash and a free name", () => {
    const state = makeOrchestrationState();
    const orch = instanceOf(state, "orch");
    state.instances.push({ ...orch, id: "orch2", label: "orchestrator", tmuxSession: "other", tokenHash: "bbbb" });

    const migrated = migrateLegacyState(state as never);

    expect(migrated.conductors).toEqual([
      { name: "orchestrator", hash: ORCH_TOKEN, createdAt: orch.createdAt, instanceId: "orch" },
      { name: "orchestrator-token", hash: "bbbb", createdAt: orch.createdAt, instanceId: "orch2" },
    ]);
    expect(isValidDashboardState(migrated)).toBe(true);
  });

  it("drops a stored conductorTokenHash, which nothing strips from responses any more", () => {
    const state = makeOrchestrationState();
    Object.assign(instanceOf(state, "orch"), { conductorTokenHash: CONDUCTOR_TOKEN });

    const migrated = migrateLegacyState(state as never);

    expect(JSON.stringify(migrated)).not.toContain(CONDUCTOR_TOKEN);
    expect(isValidDashboardState(migrated)).toBe(true);
  });

  it("makes a valid name out of any label, so the registry still loads", () => {
    const state = makeOrchestrationState();
    const orch = instanceOf(state, "orch");
    orch.label = "KESTRA orchestrator (main) " + "x".repeat(60);
    state.instances.push({ ...orch, id: "orch2", label: "***", tmuxSession: "other", tokenHash: "bbbb" });

    const migrated = migrateLegacyState(state as never);

    expect(migrated.conductors?.map((entry) => entry.name)).toEqual(["KESTRA-orchestrator-main-xxxxx", "orchestrator"]);
    expect(isValidDashboardState(migrated)).toBe(true);
  });

  it("does not copy again once conductors exists, so a revoked entry stays revoked", () => {
    const state = makeOrchestrationState();
    state.conductors = [];

    expect(migrateLegacyState(state as never).conductors).toEqual([]);
  });

  it("round-trips through save and load", async () => {
    const state = makeValidState();
    state.conductors = [{ name: "drvr", hash: "a".repeat(64), createdAt: "2026-12-15T10:00:00.000Z" }];
    await saveState(state);
    _resetStoreStateForTests();

    expect((await loadState()).conductors).toEqual(state.conductors);
  });

  it("accepts a conductor parentId with no instance behind it", () => {
    const state = makeOrchestrationState();
    instanceOf(state, "kid").parentId = "conductor:drvr";

    expect(isValidDashboardState(state)).toBe(true);
  });

  it.each([
    ["a duplicate name", [{ name: "a", hash: "x", createdAt: "t" }, { name: "a", hash: "y", createdAt: "t" }]],
    ["a name with a slash", [{ name: "a/b", hash: "x", createdAt: "t" }]],
    ["an empty hash", [{ name: "a", hash: "", createdAt: "t" }]],
    ["a duplicate hash", [{ name: "a", hash: "x", createdAt: "t" }, { name: "b", hash: "x", createdAt: "t" }]],
    ["not an array", {}],
  ])("rejects %s", (_label, conductors) => {
    const state = makeValidState();
    (state as unknown as Record<string, unknown>).conductors = conductors;

    expect(isValidDashboardState(state)).toBe(false);
  });
});

function makeOrchestrationState(): DashboardState {
  const base: InstanceRecord = makeValidState().instances[0];
  return makeValidState({
    instances: [
      {
        ...base,
        id: "orch",
        label: "orchestrator",
        orchestrator: { config: { maxChildren: 5, idleThresholdMinutes: 10, historyRetentionDays: 30 } },
        tokenHash: "5f4dcc3b5aa765d61d8327deb882cf99",
      },
      { ...base, id: "kid", label: "child", parentId: "orch", tag: { label: "MI-14", link: "https://example.atlassian.net/browse/MI-14" } },
      { ...base, id: "plain", label: "plain" },
    ],
  });
}

function instanceOf(state: DashboardState, id: string): InstanceRecord {
  return state.instances.find((instance) => instance.id === id) as InstanceRecord;
}

const INVALID_ORCHESTRATION_CASES: Array<[string, (state: DashboardState) => void]> = [
  ["an orchestrator with a parentId", (state) => { instanceOf(state, "orch").parentId = "plain"; }],
  ["a parentId pointing at a normal instance", (state) => { instanceOf(state, "kid").parentId = "plain"; }],
  ["a parentId pointing at a missing instance", (state) => { instanceOf(state, "kid").parentId = "ghost"; }],
  ["an orchestrator nested under an orchestrator", (state) => {
    Object.assign(instanceOf(state, "kid"), { orchestrator: { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } } });
  }],
  ["maxChildren 0", (state) => { instanceOf(state, "orch").orchestrator!.config.maxChildren = 0; }],
  ["maxChildren 1.5", (state) => { instanceOf(state, "orch").orchestrator!.config.maxChildren = 1.5; }],
  ["maxChildren 101", (state) => { instanceOf(state, "orch").orchestrator!.config.maxChildren = 101; }],
  ["idleThresholdMinutes 0", (state) => { instanceOf(state, "orch").orchestrator!.config.idleThresholdMinutes = 0; }],
  ["idleThresholdMinutes 1441", (state) => { instanceOf(state, "orch").orchestrator!.config.idleThresholdMinutes = 1441; }],
  ["historyRetentionDays 0", (state) => { instanceOf(state, "orch").orchestrator!.config.historyRetentionDays = 0; }],
  ["historyRetentionDays 366", (state) => { instanceOf(state, "orch").orchestrator!.config.historyRetentionDays = 366; }],
  ["a missing idleThresholdMinutes", (state) => { delete (instanceOf(state, "orch").orchestrator!.config as Partial<{ idleThresholdMinutes: number }>).idleThresholdMinutes; }],
  ["a javascript tag link", (state) => { instanceOf(state, "kid").tag = { label: "x", link: "javascript:alert(1)" }; }],
  ["an ftp tag link", (state) => { instanceOf(state, "kid").tag = { label: "x", link: "ftp://example.com/file" }; }],
  ["a malformed tag link", (state) => { instanceOf(state, "kid").tag = { label: "x", link: "not a url" }; }],
  ["an empty tag label", (state) => { instanceOf(state, "kid").tag = { label: "" }; }],
  ["an empty tokenHash", (state) => { instanceOf(state, "orch").tokenHash = ""; }],
  ["a null orchestrator", (state) => { (instanceOf(state, "orch") as unknown as Record<string, unknown>).orchestrator = null; }],
];

describe("orchestration fields", () => {
  it("accepts orchestrator, tokenHash, parentId and tag and round-trips them through save and load", async () => {
    const state = makeOrchestrationState();
    expect(isValidDashboardState(state)).toBe(true);

    await saveState(state);
    _resetStoreStateForTests();
    const loaded = await loadState();

    // The conductor entry is what the upgrade copies from the token hash.
    // The first load also writes down which agents the file has been offered.
    expect(loaded).toEqual({ ...state, config: loaded.config, conductors: loaded.conductors });
    expect(loaded.config.locations).toEqual(state.config.locations);
    expect(loaded.conductors).toHaveLength(1);
  });

  it("accepts an orchestrator with only the required config values", () => {
    const state = makeOrchestrationState();
    instanceOf(state, "orch").orchestrator = { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } };

    expect(isValidDashboardState(state)).toBe(true);
  });

  it.each(INVALID_ORCHESTRATION_CASES)("rejects %s", (_name, corrupt) => {
    const state = makeOrchestrationState();
    corrupt(state);

    expect(isValidDashboardState(state)).toBe(false);
  });

  it.each(INVALID_ORCHESTRATION_CASES)("refuses to save %s and leaves the committed registry untouched", async (_name, corrupt) => {
    const good = makeOrchestrationState();
    await saveState(good);
    const primaryBefore = testFiles.get(stateFilePath);
    const backupBefore = testFiles.get(backupFilePath);

    const bad = structuredClone(good);
    corrupt(bad);
    await expect(saveState(bad)).rejects.toThrow();

    expect(testFiles.get(stateFilePath)).toBe(primaryBefore);
    expect(testFiles.get(backupFilePath)).toBe(backupBefore);
    expect(await loadState()).toEqual(good);
  });

  it("quarantines a v3 primary with an orphan child and restores the backup", async () => {
    const orphaned = makeOrchestrationState();
    orphaned.instances = orphaned.instances.filter((instance) => instance.id !== "orch");
    testFiles.set(stateFilePath, JSON.stringify(orphaned));
    testFiles.set(backupFilePath, JSON.stringify(makeValidState()));

    const state = await loadState();

    expect(state.instances.map((instance) => instance.id)).toEqual(["abc123"]);
    expect([...testFiles.keys()].filter((key) => key.startsWith(quarantineDirectory))).toHaveLength(1);
  });

  describe("orchestrator mark", () => {
    async function saveAndSnapshot(): Promise<{ saved: DashboardState; primary: string | undefined; backup: string | undefined }> {
      const saved = makeOrchestrationState();
      await saveState(saved);
      return { saved, primary: testFiles.get(stateFilePath), backup: testFiles.get(backupFilePath) };
    }

    it("rejects adding the mark to an existing instance", async () => {
      const { saved, primary, backup } = await saveAndSnapshot();
      const next = structuredClone(saved);
      instanceOf(next, "plain").orchestrator = { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } };

      await expect(saveState(next)).rejects.toThrow(/orchestrator cannot be added to or removed/);

      expect(testFiles.get(stateFilePath)).toBe(primary);
      expect(testFiles.get(backupFilePath)).toBe(backup);
    });

    it("rejects removing the mark from an existing orchestrator", async () => {
      const { saved, primary } = await saveAndSnapshot();
      const next = structuredClone(saved);
      next.instances = next.instances.filter((instance) => instance.id !== "kid");
      delete instanceOf(next, "orch").orchestrator;

      await expect(saveState(next)).rejects.toThrow(/orchestrator cannot be added to or removed/);

      expect(testFiles.get(stateFilePath)).toBe(primary);
    });

    it("rejects a flip made by mutating the object that was already saved", async () => {
      const { saved } = await saveAndSnapshot();
      instanceOf(saved, "plain").orchestrator = { config: { idleThresholdMinutes: 10, historyRetentionDays: 30 } };

      await expect(saveState(saved)).rejects.toThrow(/orchestrator cannot be added to or removed/);
    });

    it("still allows creating a new orchestrator and editing an existing one's config", async () => {
      const { saved } = await saveAndSnapshot();
      const next = structuredClone(saved);
      instanceOf(next, "orch").orchestrator!.config.maxChildren = 8;
      next.instances.push({ ...instanceOf(next, "plain"), id: "second-orch", orchestrator: { config: { idleThresholdMinutes: 20, historyRetentionDays: 7 } } });

      await expect(saveState(next)).resolves.toBeUndefined();
      expect((await loadState()).instances.find((instance) => instance.id === "second-orch")?.orchestrator).toBeDefined();
    });
  });

  it("writes through tmp and rename, leaving no temporary file and an identical backup", async () => {
    await saveState(makeOrchestrationState());

    expect([...testFiles.keys()].filter((key) => key.endsWith(".tmp"))).toEqual([]);
    expect(testFiles.get(backupFilePath)).toBe(testFiles.get(stateFilePath));
  });
});
