"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Card } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { SPEECH_MAX_CHARS, SPEECH_MODEL_ID, SPEECH_PATH, normalizeSpeechText } from "@/mine/tts/contract.js";
import { Row } from "./exampleShared";

const subscribeOrigin = () => () => {};
const getOrigin = () => window.location.origin;
const getServerOrigin = () => "";
const inputClass = "w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm";
const shellQuote = (value) => `'${value.replace(/'/g, "'\\''")}'`;

export function TtsExampleCard() {
  const [input, setInput] = useState("Merhaba, bu bir seslendirme denemesi.");
  const [apiKey, setApiKey] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const requestRef = useRef(null);
  const origin = useSyncExternalStore(subscribeOrigin, getOrigin, getServerOrigin);
  const { copied, copy } = useCopyToClipboard();

  useEffect(() => () => requestRef.current?.abort(), []);
  const audioUrl = result?.url;
  useEffect(() => {
    if (audioUrl) return () => URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);

  const text = normalizeSpeechText(input);
  const length = Array.from(text).length;
  const body = JSON.stringify({ model: SPEECH_MODEL_ID, input: text });
  const curl = [
    `curl -X POST ${shellQuote(`${origin}${SPEECH_PATH}`)}`,
    '  -H "Authorization: Bearer YOUR_KEY"',
    '  -H "Content-Type: application/json"',
    `  --data-raw ${shellQuote(body)}`,
    "  --output speech.audio",
  ].join(" \\\n");

  async function handleRun() {
    if (requestRef.current || !apiKey.trim() || !length || length > SPEECH_MAX_CHARS) return;
    const request = new AbortController();
    requestRef.current = request;
    setRunning(true);
    setResult(null);
    setError("");
    const started = Date.now();
    try {
      const response = await fetch(`/api${SPEECH_PATH}`, {
        method: "POST", body, signal: request.signal,
        headers: { Authorization: `Bearer ${apiKey.trim()}`, "Content-Type": "application/json" },
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error?.message || (typeof data?.error === "string" ? data.error : `HTTP ${response.status}`));
      }
      const audio = await response.blob();
      if (request.signal.aborted) return;
      if (!audio.type.startsWith("audio/") || !audio.size) throw new Error("The response did not contain audio.");
      setResult({ url: URL.createObjectURL(audio), type: audio.type, elapsed: Date.now() - started });
    } catch (e) {
      if (!request.signal.aborted) setError(e.message || "Speech request failed.");
    } finally {
      requestRef.current = null;
      if (!request.signal.aborted) setRunning(false);
    }
  }

  return (
    <Card>
      <h2 className="mb-4 text-lg font-semibold">Example</h2>
      <div className="flex flex-col gap-2.5">
        <Row label="Model"><code>{SPEECH_MODEL_ID}</code></Row>
        <Row label="Endpoint"><code className="break-all text-xs">{origin}{SPEECH_PATH}</code></Row>
        <Row label="API Key">
          <input type="password" aria-label="9Router API key" autoComplete="off" className={inputClass}
            value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="Regular 9Router API key" />
        </Row>
        <Row label="Text">
          <textarea rows={4} aria-label="Text to read" aria-describedby="codex-tts-length"
            aria-invalid={length > SPEECH_MAX_CHARS} className={inputClass}
            value={input} onChange={(e) => setInput(e.target.value)} />
          <p id="codex-tts-length" className={`text-xs ${length > SPEECH_MAX_CHARS ? "text-red-500" : "text-text-muted"}`}>
            {length} / {SPEECH_MAX_CHARS} characters
          </p>
        </Row>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase text-text-muted">Request</h3>
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => copy(curl)} className="text-xs text-primary">{copied ? "Copied" : "Copy curl"}</button>
            <button type="button" onClick={handleRun} disabled={running || !apiKey.trim() || !length || length > SPEECH_MAX_CHARS}
              className="rounded-lg bg-primary px-3 py-1 text-xs text-white disabled:opacity-50">
              {running ? "Generating…" : "Generate speech"}
            </button>
          </div>
        </div>
        <pre className="whitespace-pre-wrap break-all rounded-lg bg-sidebar px-3 py-2.5 text-xs">{curl}</pre>
        {error && <p role="alert" className="break-words text-xs text-red-500">{error}</p>}
        {result && (
          <div className="mt-2 grid gap-2">
            <h3 className="text-xs font-semibold uppercase text-text-muted">Response</h3>
            <p className="text-xs text-text-muted">{result.type} · {result.elapsed} ms</p>
            <audio aria-label="Generated speech" src={audioUrl} controls preload="metadata" className="w-full"
              onError={() => setError("This browser could not play the returned audio.")} />
          </div>
        )}
      </div>
    </Card>
  );
}
