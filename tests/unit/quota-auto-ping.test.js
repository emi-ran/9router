import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("open-sse/index.js", () => ({}), { virtual: true });

vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(),
  getProviderConnections: vi.fn(),
  updateProviderConnection: vi.fn(),
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: vi.fn(),
}));

vi.mock("@/app/api/usage/[connectionId]/route.js", () => ({
  refreshAndUpdateCredentials: vi.fn(),
}));

vi.mock("@/shared/constants/config", () => ({
  QUOTA_AUTOPING_CONFIG: {
    tickIntervalMs: 60000,
    windowMs: 18000000,
    pingLeadMs: 0,
    refreshAheadMs: 300000,
    failureCooldownMs: 900000,
    providers: {
      claude: {
        settingsKey: "claudeAutoPing",
        quotaKey: "session (5h)",
        pingModel: "claude-sonnet-5-6",
        pingText: "Explain in one short sentence why a leap year has 366 days.",
        pingMaxTokens: 64,
        pingWhenIdle: true,
        weeklyQuotaKey: "weekly (7d)",
        minPingIntervalMs: 600000,
      },
      codex: {
        settingsKey: "codexAutoPing",
        quotaKey: "session",
        pingWhenResetAtSlides: true,
        resetAtDriftMs: 30000,
        minPingIntervalMs: 600000,
        skipWhenBlockingQuotaExhausted: true,
        pingModel: "gpt-6.1-terra",
        pingText: "hi",
        pingInstructions: "Reply with OK.",
        pingReasoningEffort: "none",
      },
    },
  },
}));

vi.mock("open-sse/providers/shared.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    CLAUDE_CLI_SPOOF_HEADERS: { "anthropic-version": "2023-06-01" },
  };
});

vi.mock("open-sse/services/usage/shared.js", () => ({
  U: () => ({ baseUrl: "https://chatgpt.com/backend-api/codex/responses" }),
}));

vi.mock("open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

vi.mock("open-sse/services/usage/claude.js", () => ({
  getClaudeUsage: vi.fn(),
}));

vi.mock("open-sse/services/usage/codex.js", () => ({
  getCodexUsage: vi.fn(),
}));

vi.mock("open-sse/executors/index.js", () => ({
  getExecutor: vi.fn(),
}));

describe("quota auto-ping", () => {
  let runQuotaAutoPingTick;
  let configureQuotaAutoPing;
  let deps;
  let state;
  let getCodexUsage;
  let getClaudeUsage;
  let getExecutor;
  let codexResponseText;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useRealTimers();
    delete global.__quotaAutoPing;

    ({ getCodexUsage } = await import("open-sse/services/usage/codex.js"));
    ({ getClaudeUsage } = await import("open-sse/services/usage/claude.js"));
    ({ getExecutor } = await import("open-sse/executors/index.js"));
    ({ runQuotaAutoPingTick, configureQuotaAutoPing } = await import("../../src/shared/services/quotaAutoPing.js"));

    deps = {
      getSettings: vi.fn(),
      getProviderConnections: vi.fn(),
      updateProviderConnection: vi.fn(),
      resolveConnectionProxyConfig: vi.fn().mockResolvedValue({}),
      refreshAndUpdateCredentials: vi.fn(async (connection) => ({ connection, refreshed: false })),
      proxyAwareFetch: vi.fn().mockResolvedValue({ ok: true }),
      getExecutor: vi.fn(() => ({
        execute: vi.fn().mockResolvedValue({ response: { ok: true, text: codexResponseText } }),
      })),
    };
    codexResponseText = vi.fn().mockResolvedValue("");
    getExecutor.mockReturnValue({
      execute: vi.fn().mockResolvedValue({ response: { ok: true, text: codexResponseText } }),
    });
    state = { running: false, resetCache: {}, failureCache: {} };
    vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
  });

  it("does not ping Codex when setting is absent", async () => {
    deps.getSettings.mockResolvedValue({});

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getProviderConnections).not.toHaveBeenCalled();
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("starts the scheduler only when an account opts in", () => {
    vi.useFakeTimers();

    configureQuotaAutoPing({ codexAutoPing: { connections: {} } });
    expect(vi.getTimerCount()).toBe(0);

    configureQuotaAutoPing({ codexAutoPing: { connections: { "codex-1": true } } });
    expect(vi.getTimerCount()).toBe(1);
  });

  it("stops the scheduler when the last account opts out", () => {
    vi.useFakeTimers();
    configureQuotaAutoPing({ claudeAutoPing: { connections: { "claude-1": true } } });

    configureQuotaAutoPing({ claudeAutoPing: { connections: { "claude-1": false } } });

    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not ping Codex on the first resetAt observation", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "codex" ? [{ id: "codex-1", provider: "codex", authType: "oauth", accessToken: "token" }] : []
    ));
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 1, resetAt: "2026-01-01T13:00:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
    expect(state.resetCache["codex:codex-1"]).toBe("2026-01-01T13:00:00.000Z");
  });

  it("sends Codex ping when session resetAt slides", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "codex" ? [{ id: "codex-1", provider: "codex", authType: "oauth", accessToken: "token" }] : []
    ));
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 1, total: 100, remaining: 99, resetAt: "2026-01-01T17:01:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    const executor = deps.getExecutor.mock.results[0].value;
    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(deps.updateProviderConnection).toHaveBeenCalledWith("codex-1", expect.objectContaining({
      lastPingedResetAt: "2026-01-01T17:01:00.000Z",
      lastPingedResetKey: "2026-01-01T17:01:00.000Z",
    }));
  });

  it("does not ping Codex when resetAt is stable", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "codex" ? [{ id: "codex-1", provider: "codex", authType: "oauth", accessToken: "token" }] : []
    ));
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 1, total: 100, remaining: 99, resetAt: "2026-01-01T17:00:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("does not repeat Codex ping inside the minimum ping interval", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "codex"
        ? [{ id: "codex-1", provider: "codex", authType: "oauth", accessToken: "token", lastPingAt: "2026-01-01T11:55:00.000Z" }]
        : []
    ));
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 1, total: 100, remaining: 99, resetAt: "2026-01-01T17:01:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("does not ping Codex just because reported usage is zero", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "codex" ? [{ id: "codex-1", provider: "codex", authType: "oauth", accessToken: "token" }] : []
    ));
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 0, resetAt: "2026-01-01T17:00:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
    expect(state.resetCache["codex:codex-1"]).toBe("2026-01-01T17:00:00.000Z");
  });

  it("does not ping Codex when weekly quota is exhausted", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "codex" ? [{ id: "codex-1", provider: "codex", authType: "oauth", accessToken: "token" }] : []
    ));
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: {
        session: { used: 0, total: 100, remaining: 100, resetAt: "2026-01-01T17:01:00.000Z" },
        weekly: { used: 100, total: 100, remaining: 0, resetAt: "2026-01-03T12:00:00.000Z" },
      },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("does not ping Codex when monthly quota is exhausted", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "codex" ? [{ id: "codex-1", provider: "codex", authType: "oauth", accessToken: "token" }] : []
    ));
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: {
        session: { used: 0, total: 100, remaining: 100, resetAt: "2026-01-01T17:01:00.000Z" },
        monthly: { used: 100, total: 100, remaining: 0, resetAt: "2026-02-01T00:00:00.000Z" },
      },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("does not ping Codex when session quota is exhausted", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "codex" ? [{ id: "codex-1", provider: "codex", authType: "oauth", accessToken: "token" }] : []
    ));
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 100, total: 100, remaining: 0, resetAt: "2026-01-01T17:01:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("sends one tiny gpt-6.1-terra Codex request through the executor", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "codex"
        ? [{ id: "codex-1", provider: "codex", authType: "oauth", accessToken: "token", providerSpecificData: { workspaceId: "ws-1" } }]
        : []
    ));
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 1, total: 100, remaining: 99, resetAt: "2026-01-01T17:01:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    const executor = deps.getExecutor.mock.results[0].value;
    expect(deps.getExecutor).toHaveBeenCalledWith("codex");
    expect(executor.execute).toHaveBeenCalledWith(expect.objectContaining({
      model: "gpt-6.1-terra",
      stream: true,
      credentials: expect.objectContaining({
        accessToken: "token",
        connectionId: "codex-1",
        providerSpecificData: { workspaceId: "ws-1" },
      }),
      body: {
        model: "gpt-6.1-terra",
        input: [{
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "hi" }],
        }],
        instructions: "Reply with OK.",
        reasoning: { effort: "none" },
        store: false,
        stream: true,
      },
    }));
    expect(codexResponseText).toHaveBeenCalledTimes(1);
    expect(deps.updateProviderConnection).toHaveBeenCalledWith("codex-1", expect.objectContaining({
      lastPingedResetAt: "2026-01-01T17:01:00.000Z",
      lastPingedResetKey: "2026-01-01T17:01:00.000Z",
    }));
  });

  it("does not ping same Codex reset twice when seconds drift", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "codex"
        ? [{ id: "codex-1", provider: "codex", authType: "oauth", accessToken: "token", lastPingedResetAt: "2026-01-01T11:59:44.000Z" }]
        : []
    ));
    state.resetCache["codex:codex-1"] = "2026-01-01T11:59:44.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 0, total: 100, remaining: 100, resetAt: "2026-01-01T11:59:47.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
  });

  it("skips non-OAuth Codex connections", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "codex" ? [{ id: "codex-1", provider: "codex", authType: "apikey", accessToken: "token" }] : []
    ));

    await runQuotaAutoPingTick(deps, state);

    expect(getCodexUsage).not.toHaveBeenCalled();
    expect(deps.getExecutor).not.toHaveBeenCalled();
  });

  it("pings an opted-in Claude Code connection once its 5h window resets", async () => {
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { "claude-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "claude" ? [{ id: "claude-1", provider: "claude", authType: "oauth", accessToken: "token" }] : []
    ));
    getClaudeUsage.mockResolvedValue({
      quotas: { "session (5h)": { used: 0, total: 100, resetAt: "2026-01-01T12:00:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(1);
    const [url, init] = deps.proxyAwareFetch.mock.calls[0];
    expect(url).toContain("api.anthropic.com/v1/messages");
    expect(init.headers.Authorization).toBe("Bearer token");
    expect(JSON.parse(init.body)).toMatchObject({ model: "claude-sonnet-5-6", max_tokens: 64 });
    expect(deps.getExecutor).not.toHaveBeenCalled();
  });

  function optInClaude(quotas, connection = {}) {
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { "claude-1": true } } });
    deps.getProviderConnections.mockImplementation(async ({ provider }) => (
      provider === "claude" ? [{ id: "claude-1", provider: "claude", authType: "oauth", accessToken: "token", ...connection }] : []
    ));
    getClaudeUsage.mockResolvedValue({ quotas });
  }
  const idleSession = { used: 0, total: 100, resetAt: null };

  it("starts a Claude 5h window when none is running", async () => {
    optInClaude({ "session (5h)": idleSession, "weekly (7d)": { used: 8, total: 100 } });
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
    getClaudeUsage.mockResolvedValueOnce({
      quotas: { "session (5h)": { ...idleSession, resetAt: "2026-01-01T17:00:00.000Z" } },
    });
    vi.setSystemTime(new Date("2026-01-01T12:01:00.000Z"));
    await runQuotaAutoPingTick(deps, state);
    expect(getClaudeUsage).toHaveBeenLastCalledWith("token", expect.anything(), { force: true });
    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(1);
    const saved = deps.updateProviderConnection.mock.calls[0][1];
    expect(saved.lastPingAt).toBe("2026-01-01T12:00:00.000Z");
    expect(saved).not.toHaveProperty("lastPingedResetAt");
  });

  it("does not re-ping an idle Claude window while usage data is still stale", async () => {
    optInClaude({ "session (5h)": idleSession }, { lastPingAt: "2026-01-01T11:55:00.000Z" });
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("does not ping Claude when the weekly quota is exhausted", async () => {
    optInClaude({ "session (5h)": idleSession, "weekly (7d)": { used: 100, total: 100 } });
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("does not ping Claude before the running window resets", async () => {
    optInClaude({ "session (5h)": { used: 40, total: 100, resetAt: "2026-01-01T12:00:03.000Z" } });
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("does not ping Claude when the usage payload has no session quota", async () => {
    optInClaude({});
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("does not ping Claude Code connections that did not opt in", async () => {
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { "claude-1": false } } });
    deps.getProviderConnections.mockResolvedValue([]);
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
  });

  describe("staggered window starts", () => {
    const at = (iso) => vi.setSystemTime(new Date(iso));
    function optInClaudes(ids, sessions, connections = {}) {
      deps.getSettings.mockResolvedValue({
        claudeAutoPing: { connections: Object.fromEntries(ids.map((id) => [id, true])) },
      });
      deps.getProviderConnections.mockImplementation(async ({ provider }) => (
        provider === "claude"
          ? ids.map((id) => ({ id, provider: "claude", authType: "oauth", accessToken: id, ...connections[id] }))
          : []
      ));
      getClaudeUsage.mockImplementation(async (token) => ({ quotas: { "session (5h)": sessions[token] } }));
    }
    const idle = { used: 0, total: 100, resetAt: null };
    const running = (resetAt) => ({ used: 5, total: 100, resetAt });
    const pinged = () => deps.proxyAwareFetch.mock.calls.map(([, init]) => init.headers.Authorization.split(" ")[1]);

    it("starts only the highest-priority account when all are idle", async () => {
      optInClaudes(["a", "b", "c"], { a: idle, b: idle, c: idle });
      await runQuotaAutoPingTick(deps, state);
      expect(pinged()).toEqual(["a"]);
    });

    it("waits windowMs / N after the latest start", async () => {
      // "a" started at 12:00; with two accounts "b" is due around 14:30.
      optInClaudes(["a", "b"], { a: running("2026-01-01T17:00:00.000Z"), b: idle });
      at("2026-01-01T14:00:00.000Z");
      await runQuotaAutoPingTick(deps, state);
      expect(pinged()).toEqual([]);

      at("2026-01-01T14:30:00.000Z");
      await runQuotaAutoPingTick(deps, state);
      expect(pinged()).toEqual(["b"]);
    });

    it("shortens the gap as accounts are added", async () => {
      optInClaudes(["a", "b", "c", "d"], { a: running("2026-01-01T17:00:00.000Z"), b: idle, c: idle, d: idle });
      at("2026-01-01T13:15:00.000Z");
      await runQuotaAutoPingTick(deps, state);
      expect(pinged()).toEqual(["b"]);
    });

    it("leaves weekly-exhausted accounts out of the spacing", async () => {
      optInClaudes(["a", "b", "c"], { a: running("2026-01-01T17:00:00.000Z"), b: idle, c: idle });
      getClaudeUsage.mockImplementation(async (token) => ({
        quotas: {
          "session (5h)": token === "a" ? running("2026-01-01T17:00:00.000Z") : idle,
          "weekly (7d)": { used: token === "c" ? 100 : 1, total: 100 },
        },
      }));
      at("2026-01-01T13:45:00.000Z"); // due for three accounts, not for two
      await runQuotaAutoPingTick(deps, state);
      expect(pinged()).toEqual([]);
    });

    it("holds Codex pings until every account has been classified", async () => {
      deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { x: true, y: true } } });
      deps.getProviderConnections.mockImplementation(async ({ provider }) => (
        provider === "codex" ? ["x", "y"].map((id) => ({ id, provider: "codex", authType: "oauth", accessToken: id })) : []
      ));
      state.resetCache["codex:x"] = "2026-01-01T17:00:00.000Z";
      getCodexUsage.mockImplementation(async (token) => ({
        quotas: { session: { used: 1, total: 100, resetAt: token === "x" ? "2026-01-01T17:01:00.000Z" : "2026-01-01T13:00:00.000Z" } },
      }));
      await runQuotaAutoPingTick(deps, state);
      expect(deps.getExecutor).not.toHaveBeenCalled();
    });
  });
});
