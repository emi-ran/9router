import { handleCodexSpeech } from "@/mine/tts/codex.js";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request) {
  return handleCodexSpeech(request);
}
