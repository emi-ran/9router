// Quota auto-ping scheduler: warms 5h windows by sending tiny opt-in requests after reset.
// With several opted-in accounts per provider, window starts are spaced windowMs / N apart so
// resets arrive one after another instead of all at once. Spacing is derived from live reset
// times on every tick, so provider-side global resets and account changes re-space themselves.
import "open-sse/index.js";

import { getSettings, getProviderConnections, updateProviderConnection } from "@/lib/localDb";
import { buildClearModelLocksUpdate } from "open-sse/services/accountFallback.js";
import { getClaudeUsage } from "open-sse/services/usage/claude.js";
import { getCodexUsage } from "open-sse/services/usage/codex.js";
import { getExecutor } from "open-sse/executors/index.js";
import { CLAUDE_CLI_SPOOF_HEADERS } from "open-sse/providers/shared.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { CLAUDE_SYSTEM_PROMPT } from "open-sse/config/appConstants.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { refreshAndUpdateCredentials } from "@/app/api/usage/[connectionId]/route.js";
import { QUOTA_AUTOPING_CONFIG } from "@/shared/constants/config";

const C = QUOTA_AUTOPING_CONFIG;
const CLAUDE_PING_URL = "https://api.anthropic.com/v1/messages?beta=true";

const providerHandlers = {
  claude: {
    getUsage: getClaudeUsage,
    sendPing: sendClaudePing,
  },
  codex: {
    getUsage: getCodexUsage,
    sendPing: sendCodexPing,
  },
};

// Survive Next.js hot reload and keep one scheduler per server process.
const g = (global.__quotaAutoPing ??= {
  interval: null,
  running: false,
  resetCache: {},
  failureCache: {},
});

function cacheKey(provider, connectionId) {
  return `${provider}:${connectionId}`;
}

function normalizeResetKey(resetAt) {
  const ms = new Date(resetAt).getTime();
  if (!Number.isFinite(ms)) return resetAt;
  return new Date(Math.floor(ms / 60000) * 60000).toISOString();
}

function getResetDriftMs(previousResetAt, nextResetAt) {
  const previousMs = new Date(previousResetAt).getTime();
  const nextMs = new Date(nextResetAt).getTime();
  if (!Number.isFinite(previousMs) || !Number.isFinite(nextMs)) return 0;
  return nextMs - previousMs;
}

function toFiniteNumber(value, fallback = null) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function isQuotaExhausted(quota) {
  if (!quota || quota.unlimited === true) return false;
  const remaining = toFiniteNumber(quota.remaining);
  if (remaining !== null) return remaining <= 0;

  const used = toFiniteNumber(quota.used);
  const total = toFiniteNumber(quota.total);
  return total !== null && total > 0 && used !== null && used >= total;
}

function wasPingedRecently(connection, intervalMs, nowMs = Date.now()) {
  if (!intervalMs) return false;
  const lastPingAtMs = new Date(connection.lastPingAt).getTime();
  return Number.isFinite(lastPingAtMs) && nowMs - lastPingAtMs < intervalMs;
}

function isBlockingQuotaName(name, sessionKey) {
  if (name === sessionKey) return false;
  return !String(name).toLowerCase().includes("session");
}

function hasExhaustedBlockingQuota(quotas, sessionKey) {
  return Object.entries(quotas || {}).some(([name, quota]) => isBlockingQuotaName(name, sessionKey) && isQuotaExhausted(quota));
}

function shouldPingForReset(providerConfig, cachedReset, resetAt, now) {
  if (providerConfig.pingWhenResetAtSlides) {
    return Boolean(cachedReset) && getResetDriftMs(cachedReset, resetAt) >= (providerConfig.resetAtDriftMs || 0);
  }

  const resetMs = new Date(resetAt).getTime();
  return Number.isFinite(resetMs) && now >= resetMs - C.pingLeadMs;
}

function buildProxyOptions(cfg) {
  return {
    connectionProxyEnabled: cfg.connectionProxyEnabled === true,
    connectionProxyUrl: cfg.connectionProxyUrl || "",
    connectionNoProxy: cfg.connectionNoProxy || "",
    vercelRelayUrl: cfg.vercelRelayUrl || "",
    strictProxy: false,
  };
}

async function sendClaudePing(connection, providerConfig, proxyOptions, deps) {
  const res = await deps.proxyAwareFetch(CLAUDE_PING_URL, {
    method: "POST",
    headers: {
      ...CLAUDE_CLI_SPOOF_HEADERS,
      "Authorization": `Bearer ${connection.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: providerConfig.pingModel,
      max_tokens: providerConfig.pingMaxTokens,
      // OAuth requests without the Claude Code identity line are rejected (429).
      system: [{ type: "text", text: CLAUDE_SYSTEM_PROMPT }],
      messages: [{ role: "user", content: providerConfig.pingText }],
    }),
  }, proxyOptions);
  let body = "";
  try {
    if (res.ok) await drainResponseBody(res);
    else body = (await res.text()).slice(0, 300);
  } catch { /* the status already decides the outcome */ }
  if (!res.ok) console.warn(`[AutoPing] claude:${connection.id}: upstream returned ${res.status} ${body}`);
  return res.ok;
}

function buildCodexPingInput(text) {
  return [{
    type: "message",
    role: "user",
    content: [{ type: "input_text", text }],
  }];
}

async function drainResponseBody(response) {
  if (typeof response?.text === "function") {
    await response.text();
    return;
  }

  const reader = response?.body?.getReader?.();
  if (!reader) return;

  try {
    while (true) {
      const { done } = await reader.read();
      if (done) return;
    }
  } finally {
    reader.releaseLock?.();
  }
}

async function sendCodexPing(connection, providerConfig, proxyOptions, deps) {
  const executor = deps.getExecutor("codex");
  const { response } = await executor.execute({
    model: providerConfig.pingModel,
    stream: true,
    credentials: {
      accessToken: connection.accessToken,
      connectionId: connection.id,
      providerSpecificData: connection.providerSpecificData,
    },
    proxyOptions,
    log: console,
    body: {
      model: providerConfig.pingModel,
      input: buildCodexPingInput(providerConfig.pingText),
      instructions: providerConfig.pingInstructions,
      reasoning: providerConfig.pingReasoningEffort
        ? { effort: providerConfig.pingReasoningEffort } // executor adds summary only for non-lite models
        : undefined,
      store: false,
      stream: true,
    },
  });
  if (!response.ok) {
    try { await response.body?.cancel?.(); } catch { /* noop */ }
    return false;
  }

  // Codex only starts the 5h window after the streaming response completes.
  await drainResponseBody(response);
  return true;
}

function shouldSkipAfterFailure(state, key, nowMs = Date.now()) {
  const failedAt = state.failureCache[key];
  return failedAt && nowMs - failedAt < C.failureCooldownMs;
}

// Reports where one account stands: null (unusable now, not part of the rotation),
// { unknown } (first look, cannot tell running from idle), { startedAt } (window running)
// or { ping } (no running window, ready to be started).
async function inspectConnection(conn, provider, providerConfig, handler, deps, state, immediate) {
  const key = cacheKey(provider, conn.id);
  const report = (reason) => {
    if (immediate) console.log(`[AutoPing] ${key}: activation check: ${reason}`);
  };

  // resetAt is stable for time-based windows; Codex polls every tick because inactive windows slide forward.
  const cachedReset = state.resetCache[key];
  if (!immediate && !providerConfig.pingWhenResetAtSlides && cachedReset && Date.now() < new Date(cachedReset).getTime() - C.refreshAheadMs) {
    return { startedAt: new Date(cachedReset).getTime() - C.windowMs };
  }

  // Avoid hammering provider auth/quota endpoints if a ping failed recently.
  if (shouldSkipAfterFailure(state, key)) {
    report("failure cooldown");
    return null;
  }

  const proxyCfg = await deps.resolveConnectionProxyConfig(conn.providerSpecificData);
  const proxyOptions = buildProxyOptions(proxyCfg);

  let connection = conn;
  try {
    const r = await deps.refreshAndUpdateCredentials(connection, false, proxyOptions);
    connection = r.connection;
  } catch (e) {
    state.failureCache[key] = Date.now();
    console.warn(`[AutoPing] ${provider}:${conn.id}: refresh failed: ${e.message}`);
    return null;
  }

  // Give Claude one scheduler tick to publish the window, then bypass the 5-minute cache.
  const pending = state.pendingClaude?.[key];
  const usage = pending || immediate
    ? await handler.getUsage(connection.accessToken, proxyOptions, { force: true })
    : await handler.getUsage(connection.accessToken, proxyOptions);
  const quotas = usage?.quotas || {};
  const quota = quotas?.[providerConfig.quotaKey];
  const resetAt = quota?.resetAt || null;
  if (pending) {
    delete state.pendingClaude[key];
    const resetMs = Date.parse(resetAt);
    if (!(resetMs > Date.now())) {
      state.failureCache[key] = Date.now();
      const reason = !quota ? "quota unavailable" : resetAt ? "no future reset" : "no reset time";
      console.warn(`[AutoPing] claude:${connection.id}: session unconfirmed (${reason}), backing off`);
      return null;
    }
    state.resetCache[key] = resetAt;
    await deps.updateProviderConnection(connection.id, {
      ...pending,
      updatedAt: new Date().toISOString(),
    });
    console.log(`[AutoPing] claude:${connection.id}: session confirmed (reset ${resetAt})`);
    return { startedAt: resetMs - C.windowMs };
  }
  // No running window: the provider reports an untouched quota without a reset time.
  const idle = providerConfig.pingWhenIdle === true && !resetAt && toFiniteNumber(quota?.used) === 0;
  if (!resetAt && !idle) {
    report("no usable session quota");
    return null;
  }
  if (immediate && resetAt && !Number.isFinite(Date.parse(resetAt))) {
    report("invalid session reset");
    return null;
  }

  if (resetAt) state.resetCache[key] = resetAt;
  else delete state.resetCache[key];

  if (providerConfig.skipWhenBlockingQuotaExhausted && hasExhaustedBlockingQuota(quotas, providerConfig.quotaKey)) return null;
  if (providerConfig.weeklyQuotaKey && isQuotaExhausted(quotas[providerConfig.weeklyQuotaKey])) {
    report("weekly quota exhausted");
    return null;
  }

  const now = Date.now();
  const resetKey = resetAt ? normalizeResetKey(resetAt) : null;
  const lastPingedResetKey = connection.lastPingedResetKey || normalizeResetKey(connection.lastPingedResetAt);

  const runningSince = resetAt ? new Date(resetAt).getTime() - C.windowMs : null;
  if (isQuotaExhausted(quota)) {
    report("session quota exhausted");
    return { startedAt: runningSince };
  }
  if (immediate && resetAt && Date.parse(resetAt) > now) {
    report(`session active (reset ${resetAt})`);
    return { startedAt: runningSince };
  }

  const lastPingAtMs = new Date(connection.lastPingAt).getTime();
  const pingedAt = Number.isFinite(lastPingAtMs) ? lastPingAtMs : null;
  if (!(immediate && idle) && wasPingedRecently(connection, providerConfig.minPingIntervalMs, now)) return { startedAt: pingedAt };

  // Claude waits for reset. Codex pings only when resetAt slides, which means the 5h window is inactive.
  if (!idle && !shouldPingForReset(providerConfig, cachedReset, resetAt, now)) {
    if (providerConfig.pingWhenResetAtSlides && !cachedReset) return { unknown: true };
    return { startedAt: runningSince };
  }
  if (!idle && lastPingedResetKey === resetKey) return { startedAt: pingedAt };

  // A sliding codex quota reset just gave this account a fresh window: clear any
  // stale model locks so routing can retry it immediately, even while its ping waits its turn.
  if (providerConfig.pingWhenResetAtSlides) {
    const cleared = buildClearModelLocksUpdate(connection);
    if (Object.keys(cleared).length > 0) await deps.updateProviderConnection(connection.id, cleared);
  }

  report(idle ? "idle, checking account spacing" : "reset due");
  return { ping: () => pingConnection(connection, provider, providerConfig, handler, proxyOptions, resetAt, resetKey, deps, state) };
}

async function pingConnection(connection, provider, providerConfig, handler, proxyOptions, resetAt, resetKey, deps, state) {
  const key = cacheKey(provider, connection.id);

  const ok = await handler.sendPing(connection, providerConfig, proxyOptions, deps);
  if (!ok) {
    // Do not mark reset as pinged unless upstream accepted the tiny request.
    state.failureCache[key] = Date.now();
    console.warn(`[AutoPing] ${provider}:${connection.id}: ping failed (reset ${resetAt || "idle"})`);
    return false;
  }

  delete state.failureCache[key];
  const pingRecord = {
    ...(resetAt ? { lastPingedResetAt: resetAt, lastPingedResetKey: resetKey } : {}),
    lastPingAt: new Date().toISOString(),
  };
  if (provider === "claude") {
    // Reserve this rotation slot immediately, but only persist a verified ping.
    state.pendingClaude ??= {};
    state.pendingClaude[key] = pingRecord;
    console.log(`[AutoPing] claude:${connection.id}: ${providerConfig.pingModel} accepted, awaiting session check`);
    return true;
  }
  await deps.updateProviderConnection(connection.id, { ...pingRecord, updatedAt: pingRecord.lastPingAt });
  console.log(`[AutoPing] ${provider}:${connection.id}: ping sent (reset ${resetAt || "idle"})`);
  return true;
}

// Starts waiting accounts in priority order, keeping starts windowMs / N apart.
async function runProvider(provider, providerConfig, handler, targets, deps, state, requested) {
  const fail = (conn, e) => {
    state.failureCache[cacheKey(provider, conn.id)] = Date.now();
    console.warn(`[AutoPing] ${provider}:${conn.id}: ${e.message}`);
  };

  const members = [];
  for (const conn of targets) {
    try {
      // An activation must not advance another ping's scheduled verification.
      const pending = state.pendingClaude?.[cacheKey(provider, conn.id)];
      if (requested && pending) {
        members.push({ conn, startedAt: Date.parse(pending.lastPingAt) });
        if (requested.has(conn.id)) console.log(`[AutoPing] claude:${conn.id}: awaiting session check`);
        continue;
      }
      const immediate = requested?.has(conn.id);
      const member = await inspectConnection(conn, provider, providerConfig, handler, deps, state, immediate);
      if (member) members.push({ conn, ...member });
    } catch (e) {
      fail(conn, e);
    }
  }
  if (members.some((member) => member.unknown)) return;

  // Two ticks of slack so scheduler jitter does not push every cycle later.
  const gapMs = C.windowMs / members.length - 2 * C.tickIntervalMs;
  let latestStart = Math.max(-Infinity, ...members.map((member) => member.startedAt ?? -Infinity));
  for (const { conn, ping } of members) {
    if (!ping || (requested && !requested.has(conn.id))) continue;
    if (Date.now() - latestStart < gapMs) {
      if (requested) console.log(`[AutoPing] claude:${conn.id}: waiting for account spacing`);
      continue;
    }
    try {
      if (await ping()) latestStart = Date.now();
    } catch (e) {
      fail(conn, e);
    }
  }
}

function createDefaultDeps() {
  return {
    getSettings,
    getProviderConnections,
    updateProviderConnection,
    resolveConnectionProxyConfig,
    refreshAndUpdateCredentials,
    proxyAwareFetch,
    getExecutor,
  };
}

export async function runQuotaAutoPingTick(deps = createDefaultDeps(), state = g) {
  if (state.running) return;
  state.running = true;
  // Snapshot requests so a toggle during an in-flight tick gets its own turn.
  const startup = state.starting;
  state.starting = false;
  const requested = state.requestedClaude;
  state.requestedClaude = null;
  try {
    const settings = await deps.getSettings();

    for (const [provider, providerConfig] of Object.entries(C.providers)) {
      if (requested && !startup && provider !== "claude") continue;
      const handler = providerHandlers[provider];
      if (!handler) continue;

      const enabledMap = settings?.[providerConfig.settingsKey]?.connections || {};
      if (Object.keys(enabledMap).length === 0) continue;

      const conns = await deps.getProviderConnections({ provider, isActive: true });
      const targets = conns.filter((conn) => conn.authType === "oauth" && enabledMap[conn.id] === true);
      const checks = provider === "claude" ? requested : null;
      if (checks && !targets.some((conn) => checks.has(conn.id))) {
        console.log("[AutoPing] activation check: no matching active Claude OAuth account");
      }
      await runProvider(provider, providerConfig, handler, targets, deps, state, checks);
    }
  } catch (e) {
    console.warn("[AutoPing] tick error:", e.message);
  } finally {
    state.running = false;
    if (state.requestedClaude?.size && state.interval) void runQuotaAutoPingTick(deps, state);
  }
}

export function startQuotaAutoPing() {
  if (g.interval) return;
  g.starting = true;
  console.log("[AutoPing] scheduler started");
  runQuotaAutoPingTick().catch(() => {});
  g.interval = setInterval(() => { runQuotaAutoPingTick().catch(() => {}); }, C.tickIntervalMs);
  if (g.interval.unref) g.interval.unref();
}

export function stopQuotaAutoPing() {
  if (!g.interval) return;
  clearInterval(g.interval);
  g.interval = null;
  console.log("[AutoPing] scheduler stopped");
}

export function configureQuotaAutoPing(settings) {
  const enabled = Object.values(C.providers).some((providerConfig) =>
    Object.values(settings?.[providerConfig.settingsKey]?.connections || {}).some(Boolean)
  );
  const active = new Set(Object.entries(settings.claudeAutoPing?.connections || {})
    .filter(([, value]) => value === true).map(([id]) => id));
  const added = [...active].filter((id) => !g.activeClaude?.has(id));
  g.activeClaude = active;
  if (!enabled) {
    g.requestedClaude = null;
    stopQuotaAutoPing();
    return;
  }
  if (added.length) {
    g.requestedClaude = new Set([...(g.requestedClaude || []), ...added]);
  }
  if (!g.interval) startQuotaAutoPing();
  else if (added.length) void runQuotaAutoPingTick();
}
