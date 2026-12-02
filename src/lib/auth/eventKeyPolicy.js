const MAX_USD = 1_000_000_000;

function isMoney(value, minimum = 0) {
  const micros = value * 1_000_000;
  return typeof value === "number" && Number.isFinite(value) && value >= minimum
    && value <= MAX_USD && Math.abs(micros - Math.round(micros)) < 0.00001;
}

function isModelList(models) {
  return Array.isArray(models) && models.length <= 500 && models.every((id) =>
    typeof id === "string" && id.length <= 256 && /^[^\s/,]+\/[^\s,]+$/.test(id) && !id.includes("*"));
}

export function normalizePolicy(value, { allowExpired = false } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid policy");
  const { expiresAt, budgetUsd, chatModels, imageModels, liveEnabled, imageEnabled, chatUsd, imageUsd, liveUsd } = value;
  const expiry = Date.parse(expiresAt);
  const isoDate = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/;
  if (typeof expiresAt !== "string" || !isoDate.test(expiresAt) || !Number.isFinite(expiry)) {
    throw new Error("Invalid expiration time");
  }
  if (!allowExpired && expiry <= Date.now()) throw new Error("Choose a future expiration time");
  if (!isMoney(budgetUsd)) throw new Error("Enter a valid USD budget");
  if (!isModelList(chatModels) || !isModelList(imageModels) || typeof liveEnabled !== "boolean" || typeof imageEnabled !== "boolean") {
    throw new Error("Use exact provider/model IDs and valid feature settings");
  }
  const chatEnabled = chatModels.length > 0;
  if (!chatEnabled && !imageEnabled && !liveEnabled) throw new Error("Allow at least one feature");
  if (imageEnabled && !imageModels.length) throw new Error("Choose at least one image model");
  if ((chatEnabled && !isMoney(chatUsd, 0.000001)) || (imageEnabled && !isMoney(imageUsd, 0.000001)) || (liveEnabled && !isMoney(liveUsd, 0.000001))) {
    throw new Error("Set a positive USD price for each enabled feature");
  }
  return {
    expiresAt: new Date(expiry).toISOString(),
    budgetUsd,
    chatModels: [...new Set(chatModels)],
    imageModels: imageEnabled ? [...new Set(imageModels)] : [],
    liveEnabled,
    imageEnabled,
    chatUsd: chatEnabled ? chatUsd : 0,
    imageUsd: imageEnabled ? imageUsd : 0,
    liveUsd: liveEnabled ? liveUsd : 0,
  };
}
