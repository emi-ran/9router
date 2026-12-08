import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/oauth/providers", () => ({
  generateAuthData: vi.fn(async () => ({ state: "state", codeVerifier: "verifier" })),
  exchangeTokens: vi.fn(async () => ({
    accessToken: "new-access",
    refreshToken: "new-refresh",
    expiresIn: 3600,
    scope: "user:inference",
    providerSpecificData: { projectId: "new-project" },
  })),
}));

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;
let GET;
let POST;
const redirectUri = "http://localhost/callback";
const params = (provider, action) => ({ params: Promise.resolve({ provider, action }) });

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "9router-reconnect-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  ({ GET, POST } = await import("../../src/app/api/oauth/[provider]/[action]/route.js"));
});

afterAll(() => {
  globalThis._dbAdapter?.instance?.close();
  if (globalThis._dbAdapter) {
    globalThis._dbAdapter.instance = null;
    globalThis._dbAdapter.initPromise = null;
  }
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

async function exchange(provider, reconnectConnectionId) {
  let cookie;
  if (provider === "claude") {
    const authorization = await GET(
      new NextRequest(`http://localhost/api/oauth/claude/authorize?redirect_uri=${encodeURIComponent(redirectUri)}`),
      params(provider, "authorize"),
    );
    expect(authorization.status).toBe(200);
    cookie = authorization.cookies.get("claude_oauth_attempt").value;
  }
  const response = await POST(new NextRequest(`http://localhost/api/oauth/${provider}/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { cookie: `claude_oauth_attempt=${cookie}` } : {}) },
    body: JSON.stringify({ code: "code", redirectUri, codeVerifier: "verifier", state: "state", reconnectConnectionId }),
  }), params(provider, "exchange"));
  return { status: response.status, body: await response.json() };
}

async function seedExpired(provider, name, priority) {
  const conn = await db.createProviderConnection({
    provider, authType: "oauth", name, priority,
    accessToken: "old-access", refreshToken: "old-refresh",
    expiresAt: "2026-11-30T00:00:00.000Z",
    testStatus: "unavailable", lastError: "expired", lastErrorAt: "2026-11-30T00:00:00.000Z",
    errorCode: "expired", rateLimitedUntil: "2027-01-01T00:00:00.000Z",
    providerSpecificData: { proxyPoolId: "pool-1", projectId: "old-project" },
  });
  await db.updateProviderConnection(conn.id, { isActive: false, backoffLevel: 3, modelLock_test: "2027-01-01T00:00:00.000Z" });
  return conn;
}

describe("OAuth reconnect keeps the existing connection", () => {
  it.each(["claude", "antigravity"])("refreshes the existing %s connection", async (provider) => {
    const old = await seedExpired(provider, `${provider} work`, 3);
    const before = (await db.getProviderConnections({ provider })).length;
    const res = await exchange(provider, old.id);
    expect(res.status).toBe(200);
    expect(res.body.connection.id).toBe(old.id);
    expect(await db.getProviderConnections({ provider })).toHaveLength(before);
    const after = await db.getProviderConnectionById(old.id);
    expect(after).toMatchObject({
      id: old.id, name: `${provider} work`, priority: 3, isActive: false,
      accessToken: "new-access", refreshToken: "new-refresh", testStatus: "active",
      lastError: null, lastErrorAt: null, errorCode: null, rateLimitedUntil: null,
      backoffLevel: 0, modelLock_test: null,
      providerSpecificData: { proxyPoolId: "pool-1", projectId: "new-project" },
    });
    expect(new Date(after.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it.each([["claude", "antigravity"], ["antigravity", "claude"]])(
    "rejects a %s reconnect id belonging to %s", async (provider, otherProvider) => {
      const other = await seedExpired(otherProvider, "other", 1);
      const res = await exchange(provider, other.id);
      expect(res.status).toBe(404);
      expect((await db.getProviderConnectionById(other.id)).accessToken).toBe("old-access");
    },
  );

  it.each(["claude", "antigravity"])("adds a new %s connection without an id", async (provider) => {
    const before = (await db.getProviderConnections({ provider })).length;
    const res = await exchange(provider);
    expect(res.status).toBe(200);
    expect(await db.getProviderConnections({ provider })).toHaveLength(before + 1);
    expect((await db.getProviderConnectionById(res.body.connection.id)).accessToken).toBe("new-access");
  });
});
