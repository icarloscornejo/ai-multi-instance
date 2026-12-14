// The switches of the Conversation view: one for all of it, and read, write and answer per provider.
// Pure, so the web reads them with the same rules the server enforces. scripts/dashboard-permission.sh
// repeats the rules for `answer` in jq.

export const CONVERSATION_DISABLED = "conversation-disabled";

const PROVIDERS = ["claude", "codex", "cursor"] as const;
type FlagProvider = (typeof PROVIDERS)[number];

export interface ProviderFlags {
  read: boolean;
  write: boolean;
  // Permission requests and questions, answered from the page.
  answer: boolean;
}

export interface ConversationFlags {
  enabled: boolean;
  providers: Record<FlagProvider, ProviderFlags>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFlagProvider = (provider: string): provider is FlagProvider => (PROVIDERS as readonly string[]).includes(provider);

// Missing is the default; anything else that is not `true` is off, so a bad hand edit fails closed.
const flag = (value: unknown, byDefault: boolean): boolean => (value === undefined ? byDefault : value === true);

// Reading is on by default, writing and answering off.
export function conversationFlags(stored: unknown): ConversationFlags {
  const root: Record<string, unknown> = isObject(stored) ? stored : { enabled: stored === undefined };
  const providers: Record<string, unknown> = isObject(root.providers) ? root.providers : {};
  return {
    enabled: flag(root.enabled, true) && (root.providers === undefined || isObject(root.providers)),
    providers: Object.fromEntries(
      PROVIDERS.map((provider) => {
        const own: unknown = providers[provider];
        const values: Record<string, unknown> = isObject(own) ? own : {};
        return [provider, { read: flag(values.read, own === undefined || isObject(own)), write: flag(values.write, false), answer: flag(values.answer, false) }];
      })
    ) as ConversationFlags["providers"],
  };
}

// A provider without flags of its own (a custom command) has nothing to read: only the master counts.
export const canRead = (flags: ConversationFlags, provider: string): boolean =>
  flags.enabled && (!isFlagProvider(provider) || flags.providers[provider].read);

// Whatever sends to an agent asks this first.
export const canWrite = (flags: ConversationFlags, provider: string): boolean =>
  flags.enabled && isFlagProvider(provider) && flags.providers[provider].write;

// Claude only: its PermissionRequest hook is the one channel that answers an exact request.
export const canAnswer = (flags: ConversationFlags, provider: string): boolean =>
  provider === "claude" && canRead(flags, provider) && flags.providers.claude.answer;

const onlyKeys = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  isObject(value) && Object.keys(value).every((key) => keys.includes(key));

// The flags with what the patch names changed, or null for a patch with anything else in it.
export function applyFlagsPatch(current: ConversationFlags, patch: unknown): ConversationFlags | null {
  if (!onlyKeys(patch, ["enabled", "providers"])) return null;
  const { enabled = current.enabled, providers = {} } = patch;
  if (typeof enabled !== "boolean" || !onlyKeys(providers, PROVIDERS)) return null;
  const next: ConversationFlags = { enabled, providers: { ...current.providers } };
  for (const [provider, values] of Object.entries(providers) as [FlagProvider, unknown][]) {
    if (!onlyKeys(values, ["read", "write", "answer"]) ||Object.values(values).some((value) => typeof value !== "boolean")) return null;
    next.providers[provider] = { ...current.providers[provider], ...(values as Partial<ProviderFlags>) };
  }
  return next;
}
