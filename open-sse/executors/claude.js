import { BaseExecutor } from "./base.js";
import { refreshClaudeToken } from "../services/tokenRefresh/providers.js";
import { PROVIDERS } from "../config/providers.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { finalizeClaudeRequest, applyClaudeRequestHeaders, isOfficialAnthropicBase, needsClaudeIdentity, ensureClaudeAccountIdentity } from "../utils/claudeCloaking.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { storeClaudeThinking, rememberClaudeSignatures, buildThinkingRecoveryBody } from "../services/claudeThinkingStore.js";
import { claudeTlsFetch, isClaudeTlsReady, isClaudeTlsCertError, disableClaudeTls } from "../services/claudeTlsClient.js";

// Claude Code replays its own signed thinking; it only needs its signatures remembered, not stored.
const NATIVE_CLIENT_TOOL = "claude";

// wreq-js drives the proxy tunnel itself, so proxyAwareFetch hands it the resolved proxy URL.
// A cert failure (TLS-inspecting proxy/antivirus) replays once on the native path.
const CLAUDE_TLS_DIRECT_FETCH = Object.assign(
  async (url, options, proxyUrl) => {
    try {
      return await claudeTlsFetch(url, options, proxyUrl);
    } catch (error) {
      if (!isClaudeTlsCertError(error)) throw error;
      disableClaudeTls(error.message);
      const { directFetch, proxyUrl: _proxyUrl, ...nativeOptions } = options;
      return proxyAwareFetch(url, nativeOptions, proxyUrl ? { enabled: true, url: proxyUrl } : null);
    }
  },
  { proxyCapable: true }
);

export class ClaudeExecutor extends BaseExecutor {
  constructor() { super("claude", PROVIDERS.claude); }
  refreshCredentials(credentials, log, proxyOptions) { return refreshClaudeToken(credentials?.refreshToken, log, proxyOptions); }

  async execute(args) {
    if (needsClaudeIdentity(this.provider, this.config.format, args.credentials)) {
      await ensureClaudeAccountIdentity(args.credentials, args.proxyOptions, args.log);
    }
    if (!args.directFetch && this.usesClaudeCodeWire(args)) {
      args = { ...args, directFetch: CLAUDE_TLS_DIRECT_FETCH };
    }
    let result = await super.execute(args);
    const recoveryBody = result.response?.status === HTTP_STATUS.BAD_REQUEST
      ? await buildThinkingRecoveryBody(result.response, args.body)
      : null;
    if (recoveryBody) {
      args.log?.warn?.("THINKING", `claude/${args.model} rejected restored thinking, resending without it`);
      result = await super.execute({ ...args, body: recoveryBody });
    }
    if (!result.response?.ok) return result;
    const binding = { provider: this.provider, model: args.model, connectionId: args.credentials?.connectionId };
    return { ...result, response: captureSignedThinking(result.response, binding, args.clientTool !== NATIVE_CLIENT_TOOL) };
  }

  // Claude OAuth to first-party Anthropic rides the Claude Code TLS/header wire once wreq-js is loaded.
  usesClaudeCodeWire({ model, stream, credentials }) {
    if (this.provider !== "claude") return false;
    if (!isOfficialAnthropicBase(this.buildUrl(model, stream, 0, credentials))) return false;
    return isClaudeTlsReady();
  }

  transformRequest(model, body, stream, credentials) {
    return finalizeClaudeRequest({ ...body, stream }, this.provider, this.config.format, credentials);
  }
  buildHeaders(credentials, stream, url, model, body) {
    const headers = super.buildHeaders(credentials, stream);
    applyClaudeRequestHeaders(headers, this.provider, model, body, credentials);
    return headers;
  }
  buildUrl() { return `${this.config.baseUrl}${this.config.urlSuffix || ""}`; }
}

// Read the response on a tee'd branch so the client stream is untouched.
function captureSignedThinking(response, binding, storeBlocks) {
  if (!response.body) return response;
  const [clientBranch, captureBranch] = response.body.tee();
  const isStream = (response.headers.get("content-type") || "").includes("text/event-stream");
  collect(captureBranch, isStream)
    .then((message) => {
      if (!message) return;
      const captured = { content: message.content, ...binding, model: message.model || binding.model };
      rememberClaudeSignatures(captured);
      if (storeBlocks) storeClaudeThinking(captured);
    })
    .catch(() => { /* capture is best-effort; the client response is unaffected */ });
  return new Response(clientBranch, { status: response.status, statusText: response.statusText, headers: response.headers });
}

async function collect(stream, isStream) {
  const text = await new Response(stream).text();
  return isStream ? assembleFromSse(text) : JSON.parse(text);
}

// Rebuild the assistant content (thinking + tool_use only) from Anthropic SSE events.
function assembleFromSse(text) {
  const blocks = [];
  let model = null;
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    let ev;
    try { ev = JSON.parse(line.slice(5)); } catch { continue; }
    if (ev.type === "message_start") model = ev.message?.model || null;
    else if (ev.type === "content_block_start") blocks[ev.index] = { ...ev.content_block };
    else if (ev.type === "content_block_delta" && blocks[ev.index]) {
      const block = blocks[ev.index];
      if (ev.delta?.type === "thinking_delta") block.thinking = (block.thinking || "") + ev.delta.thinking;
      else if (ev.delta?.type === "signature_delta") block.signature = (block.signature || "") + ev.delta.signature;
    }
  }
  return { model, content: blocks.filter(Boolean) };
}
