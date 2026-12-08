import { BaseExecutor } from "./base.js";
import { refreshClaudeToken } from "../services/tokenRefresh/providers.js";
import { PROVIDERS } from "../config/providers.js";
import { finalizeClaudeRequest, applyClaudeRequestHeaders, needsClaudeIdentity, ensureClaudeAccountIdentity } from "../utils/claudeCloaking.js";

export class ClaudeExecutor extends BaseExecutor {
  constructor() { super("claude", PROVIDERS.claude); }
  refreshCredentials(credentials, log, proxyOptions) { return refreshClaudeToken(credentials?.refreshToken, log, proxyOptions); }
  async execute(args) {
    if (needsClaudeIdentity(this.provider, this.config.format, args.credentials)) {
      await ensureClaudeAccountIdentity(args.credentials, args.proxyOptions, args.log);
    }
    return super.execute(args);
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
