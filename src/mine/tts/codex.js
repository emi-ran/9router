import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { getApiKeyPolicy } from "@/lib/auth/eventApiKey.js";
import { getDisabledModels } from "@/lib/disabledModelsDb.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";
import { extractApiKey, getProviderCredentials, isValidApiKey } from "@/sse/services/auth.js";
import { checkAndRefreshToken } from "@/sse/services/tokenRefresh.js";
import { isCodexSpeechDisabled, isCodexSpeechModel } from "./catalog.js";
import { SPEECH_MAX_CHARS, SPEECH_MODEL, normalizeSpeechText } from "./contract.js";

const UPSTREAM = "https://chatgpt.com/backend-api/read-aloud/synthesize";
const MAX_JSON_BYTES = 32 * 1024;
const MAX_AUDIO_BYTES = 16 * 1024 * 1024;
const NO_CACHE = { "Cache-Control": "no-store" };

class SpeechError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readLimited(body, limit, signal, status) {
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    while (true) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) throw new SpeechError(status, "Body exceeds size limit");
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

async function readSpeechText(request, signal) {
  if (!request.body || request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    throw new SpeechError(400, "Expected a JSON request body");
  }
  const bytes = await readLimited(request.body, MAX_JSON_BYTES, signal, 413);
  let body;
  try { body = JSON.parse(bytes.toString("utf8")); }
  catch { throw new SpeechError(400, "Invalid JSON request body"); }
  if (!isCodexSpeechModel(body?.model)) throw new SpeechError(400, "Use model cx/speak");
  const text = typeof body.input === "string" ? normalizeSpeechText(body.input) : "";
  if (!text || Array.from(text).length > SPEECH_MAX_CHARS) {
    throw new SpeechError(400, `input must be 1-${SPEECH_MAX_CHARS} characters`);
  }
  if (Object.keys(body).some((field) => !["model", "input"].includes(field))) {
    throw new SpeechError(400, "Codex Read Aloud accepts only model and input");
  }
  return text;
}

export async function handleCodexSpeech(request) {
  try {
    const key = extractApiKey(request);
    if (!key || !await isValidApiKey(key)) throw new SpeechError(401, "Valid 9Router API key required");
    if (await getApiKeyPolicy(key)) throw new SpeechError(403, "Event API keys do not allow Codex Read Aloud");

    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(55_000)]);
    const text = await readSpeechText(request, signal);
    if (isCodexSpeechDisabled(await getDisabledModels())) throw new SpeechError(404, "Codex Read Aloud is disabled");
    let credentials = await getProviderCredentials("codex", null, SPEECH_MODEL);
    if (credentials?.allRateLimited) throw new SpeechError(429, "Codex Read Aloud is rate limited");
    if (credentials?.authType !== "oauth") throw new SpeechError(503, "An eligible Codex OAuth account is required");
    credentials = await checkAndRefreshToken("codex", credentials);
    if (!credentials.accessToken) throw new SpeechError(503, "Codex OAuth has no access token");

    const proxy = await resolveConnectionProxyConfig(credentials._connection?.providerSpecificData || credentials.providerSpecificData);
    if (proxy.source === "error") throw new SpeechError(503, "Account proxy is unavailable");
    const data = credentials.providerSpecificData || {};
    const accountId = data.workspaceId || data.chatgptAccountId || data.accountId;
    const upstream = await proxyAwareFetch(UPSTREAM, {
      method: "POST", redirect: "error", signal,
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        "Content-Type": "application/json",
        ...(accountId ? { "ChatGPT-Account-Id": accountId } : {}),
      },
      body: JSON.stringify({ text }),
    }, proxy);
    if (!upstream.ok) {
      await upstream.body?.cancel();
      throw new SpeechError(upstream.status === 429 ? 429 : 502, `Codex Read Aloud upstream returned HTTP ${upstream.status}`);
    }
    const contentType = upstream.headers.get("content-type") || "audio/aac";
    if (!upstream.body || !/^audio\//i.test(contentType)) {
      await upstream.body?.cancel();
      throw new SpeechError(502, "Codex Read Aloud upstream did not return audio");
    }
    const audio = await readLimited(upstream.body, MAX_AUDIO_BYTES, signal, 502);
    if (!audio.length) throw new SpeechError(502, "Codex Read Aloud upstream returned empty audio");
    return new Response(audio, { headers: { ...NO_CACHE, "Content-Type": contentType } });
  } catch (error) {
    const timedOut = error.name === "AbortError" || error.name === "TimeoutError";
    const status = error instanceof SpeechError ? error.status : timedOut ? 504 : 502;
    const message = error instanceof SpeechError ? error.message : timedOut ? "Codex Read Aloud timed out" : "Codex Read Aloud request failed";
    return Response.json({ error: { message, type: status < 500 ? "invalid_request_error" : "server_error" } }, { status, headers: NO_CACHE });
  }
}
