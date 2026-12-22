import { getClaudeUsage } from "./usage/claude.js";
import { getCodexUsage } from "./usage/codex.js";
export { getCodexUsage };
export { consumeCodexRateLimitResetCredit, getCodexRateLimitResetCredits } from "./usage/codex.js";

export async function getUsageForProvider(connection, proxyOptions = null, options = {}) {
  if (connection.provider === "claude") return getClaudeUsage(connection.accessToken, proxyOptions, options);
  if (connection.provider === "codex") return getCodexUsage(connection.accessToken, proxyOptions);
  return { message: `Usage API not implemented for ${connection.provider}` };
}
