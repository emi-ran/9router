import { chargeApiKey, getApiKeyPolicy, validateApiKey } from "@/lib/db/repos/apiKeysRepo.js";
import { getProviderByAlias } from "@/shared/constants/providers";

export { getApiKeyPolicy };

export function eventModelId(model) {
  if (typeof model !== "string") return null;
  const slash = model.indexOf("/");
  if (slash < 1 || slash === model.length - 1) return null;
  const prefix = model.slice(0, slash);
  return `${getProviderByAlias(prefix)?.id || prefix}/${model.slice(slash + 1)}`;
}

export function eventModelAllowed(models, model) {
  const resolved = eventModelId(model);
  return resolved !== null && models.some((entry) => eventModelId(entry) === resolved);
}

export async function checkEventKey(key, policy, capability, model) {
  if (!(await validateApiKey(key))) return [401, "API key is inactive or expired"];
  if (capability === "live" && policy.liveEnabled) return null;
  if (capability === "chat" && eventModelAllowed(policy.chatModels, model)) return null;
  if (capability === "image" && policy.imageEnabled && eventModelAllowed(policy.imageModels, model)) return null;
  return [403, "This API key does not allow the requested feature or model"];
}

export async function chargeEventKey(key, priceUsd, policy) {
  const priceMicros = Math.round(priceUsd * 1_000_000);
  if (await chargeApiKey(key, priceMicros, policy)) return null;
  if (!(await validateApiKey(key))) return [401, "API key is inactive or expired"];
  if (JSON.stringify(await getApiKeyPolicy(key)) !== JSON.stringify(policy)) {
    return [409, "API key settings changed; retry the request"];
  }
  return [429, "API key credit limit reached"];
}
