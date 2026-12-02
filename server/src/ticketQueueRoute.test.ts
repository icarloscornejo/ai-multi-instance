import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { JiraConfigError, ticketQueueHandler, type QueueResponse } from "./ticketQueue";

const loadMock = vi.fn<(project: string) => Promise<QueueResponse>>();
const LEAKY_MESSAGE = "failed for https://secret-site.atlassian.net with token SECRET_TOKEN_VALUE at /Users/someone/.doer/config.json";

let server: ReturnType<typeof express.application.listen>;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  // Mounted under /api exactly like index.ts mounts apiRouter, so the public prefix is what is exercised.
  const router = express.Router();
  router.get("/ticket-queue", (request, response) => void ticketQueueHandler(loadMock)(request, response));
  app.use("/api", router);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

beforeEach(() => {
  loadMock.mockReset();
});

describe("GET /api/ticket-queue", () => {
  it("answers the three lists as json", async () => {
    const body: QueueResponse = {
      project: "MI",
      generatedAt: "2026-12-01T00:00:00.000Z",
      baseUrl: "https://jira.example",
      ready: [{ key: "MI-2", summary: "s" }],
      blocked: [{ key: "MI-5", summary: "s", blockedBy: ["MI-2"] }],
      sequenced: [{ key: "MI-7", summary: "s", waitingFor: "MI-2", sharedFiles: ["a/b.ts"] }],
    };
    loadMock.mockResolvedValueOnce(body);
    const response: Response = await fetch(`${baseUrl}/api/ticket-queue?project=MI`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(body);
    expect(loadMock).toHaveBeenCalledWith("MI");
  });

  it.each(["", "?project=", "?project=mi", "?project=MI&project=OTHER", "?project[a]=MI", '?project=MI%22%20OR%20x'])(
    "answers 400 without calling Jira for %s",
    async (query) => {
      const response: Response = await fetch(`${baseUrl}/api/ticket-queue${query}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid project" });
      expect(loadMock).not.toHaveBeenCalled();
    }
  );

  it("answers 503 with a fixed body when the config is unusable", async () => {
    loadMock.mockRejectedValueOnce(new JiraConfigError(LEAKY_MESSAGE));
    const response: Response = await fetch(`${baseUrl}/api/ticket-queue?project=MI`);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "jira not configured" });
  });

  it("answers 502 with a fixed body that carries neither the token nor the url", async () => {
    loadMock.mockRejectedValueOnce(new Error(LEAKY_MESSAGE));
    const response: Response = await fetch(`${baseUrl}/api/ticket-queue?project=MI`);
    expect(response.status).toBe(502);
    const text: string = await response.text();
    expect(JSON.parse(text)).toEqual({ error: "jira request failed" });
    expect(text).not.toContain("SECRET_TOKEN_VALUE");
    expect(text).not.toContain("atlassian.net");
  });
});
