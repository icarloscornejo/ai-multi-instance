import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveWebDist } from "./staticAssets.js";

describe("serveWebDist", () => {
  const distPath: string = mkdtempSync(path.join(os.tmpdir(), "mi73-dist-"));
  let baseUrl: string = "";
  let close: () => void = () => {};

  beforeAll(async () => {
    mkdirSync(path.join(distPath, "assets"));
    writeFileSync(path.join(distPath, "assets", "index-abc123.js"), "export {};");
    writeFileSync(path.join(distPath, "index.html"), "<!doctype html>");
    const app = express();
    serveWebDist(app, distPath);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => void server.close();
  });

  afterAll(() => {
    close();
    rmSync(distPath, { recursive: true, force: true });
  });

  it("serves hashed assets as immutable for a year", async () => {
    const response = await fetch(`${baseUrl}/assets/index-abc123.js`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  it("keeps index.html revalidated", async () => {
    const first = await fetch(`${baseUrl}/`);
    expect(first.headers.get("cache-control")).toBe("public, max-age=0");
    expect(first.headers.get("etag")).not.toBeNull();
    // Without its own Cache-Control, fetch adds "no-cache" to a conditional request and Express answers 200.
    const second = await fetch(`${baseUrl}/`, {
      headers: { "If-None-Match": first.headers.get("etag") ?? "", "Cache-Control": "max-age=0" },
    });
    expect(second.status).toBe(304);
  });
});
