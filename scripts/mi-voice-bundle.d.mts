// Hand-written types for the plain-JS helper, so server/src/voiceBundle.test.ts can import it under
// `tsc --noEmit` without an implicit-any error.
export const BUNDLE_IDENTIFIER: string;
export type BundleRunner = (command: string, commandArguments: string[]) => void;
export function infoPlist(): string;
export function launcherArguments(executable: string, scriptPath: string, subcommand: string): string[];
export function bundlePaths(home?: string): { bundle: string; executable: string; fingerprintFile: string };
export function buildBundle(options: {
  home?: string;
  launcherSource: string;
  run?: BundleRunner;
}): { ok: true; executable: string } | { ok: false; reason: string };
export function ensureBundleLine(): string;
