export const SPEECH_MODEL = "speak";
export const SPEECH_MODEL_ID = `cx/${SPEECH_MODEL}`;
export const SPEECH_PATH = "/v1/audio/speech";
export const SPEECH_MAX_CHARS = 4096;

export function normalizeSpeechText(text) {
  return text.replace(/\s+/gu, " ").trim();
}
