// What a committed provider record may hold: protocol vocabulary, synthetic trial text and fake
// ids. Shared by the fixtures guard and the contract kit.
import { homedir, userInfo } from "node:os";
import vocabulary from "./conversationVocabulary.json";

export const VERSIONS: Record<string, string> = { claude: "2.1.346", codex: "0.172.0", cursor: "2026.07.16-899851b" };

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

export function violations(
  value: unknown,
  versions: readonly string[] = Object.values(VERSIONS),
  key: string = "",
  at: string = "$"
): string[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => violations(item, versions, key, `${at}[${index}]`));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([childKey, child]) => [
      ...(keys.has(childKey) ? [] : [`${at}: unknown key`]),
      ...violations(child, versions, childKey, `${at}.${childKey}`),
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
  if (VERSION_KEYS.test(key)) return versions.includes(value) ? [] : [`${at}: unknown version`];
  if (FAKE_UUID.test(value) || FAKE_PREFIXED_ID.test(value) || values.has(value)) return [];
  return [`${at}: value outside the contract`];
}
