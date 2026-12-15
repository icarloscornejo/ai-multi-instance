import { describe, expect, it } from "vitest";
import { needsDependencyInstall } from "./updateTransaction";

describe("needsDependencyInstall", () => {
  it("needs install when there is no receipt yet", () => {
    expect(needsDependencyInstall("hash-a", null)).toBe(true);
  });

  it("needs install when the lockfile hash changed since the receipt", () => {
    expect(needsDependencyInstall("hash-b", "hash-a")).toBe(true);
  });

  it("skips install when the receipt already matches the current lockfile", () => {
    expect(needsDependencyInstall("hash-a", "hash-a")).toBe(false);
  });
});
