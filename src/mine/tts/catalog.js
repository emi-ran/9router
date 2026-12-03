import { accountAllowsModel } from "@/mine/routing/providerWildcards.js";
import { SPEECH_MAX_CHARS, SPEECH_MODEL, SPEECH_MODEL_ID, SPEECH_PATH } from "./contract.js";

export function isCodexSpeechModel(id) {
  return id === SPEECH_MODEL_ID || id === `codex/${SPEECH_MODEL}`;
}

export function isCodexSpeechDisabled(disabled) {
  return disabled.cx?.includes(SPEECH_MODEL) || disabled.codex?.includes(SPEECH_MODEL);
}

export function codexSpeechModels(connections, disabled, kinds) {
  if (!kinds.includes("tts") || isCodexSpeechDisabled(disabled)) return [];
  const available = connections.some((c) => c.provider === "codex" && c.isActive !== false
    && c.authType === "oauth" && accountAllowsModel(c, SPEECH_MODEL, "codex"));
  return available ? [{ id: SPEECH_MODEL_ID, object: "model", owned_by: "cx", kind: "tts" }] : [];
}

export function codexSpeechInfo(id, kind) {
  if (!isCodexSpeechModel(id) || (kind && kind !== "tts")) return null;
  return {
    id, name: "Codex Read Aloud (OAuth)", kind: "tts", owned_by: "cx",
    endpoint: SPEECH_PATH, params: ["input"], options: { max_characters: SPEECH_MAX_CHARS },
  };
}
