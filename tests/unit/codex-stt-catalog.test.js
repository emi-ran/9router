import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { AI_PROVIDERS, MEDIA_PROVIDER_KINDS, getProvidersByKind } from "../../src/shared/constants/providers.js";

it("exposes only Codex in the restored STT catalog without restoring excluded kinds", () => {
  expect(MEDIA_PROVIDER_KINDS.find((kind) => kind.id === "stt")?.endpoint.path).toBe("/v1/audio/transcriptions");
  expect(getProvidersByKind("stt").map((provider) => provider.id)).toEqual(["codex"]);
  expect(AI_PROVIDERS.codex.serviceKinds).toContain("llm");
  for (const kind of ["embedding", "video"]) {
    expect(MEDIA_PROVIDER_KINDS.some((entry) => entry.id === kind)).toBe(false);
    expect(getProvidersByKind(kind)).toEqual([]);
  }
});

it("shows Codex as the only Text to speech provider", () => {
  expect(MEDIA_PROVIDER_KINDS.find((kind) => kind.id === "tts")?.endpoint.path).toBe("/v1/audio/speech");
  expect(MEDIA_PROVIDER_KINDS.find((kind) => kind.id === "tts")?.label).toBe("Text to speech");
  expect(getProvidersByKind("tts").map((provider) => provider.id)).toEqual(["codex"]);
  const listPage = readFileSync(new URL("../../src/app/(dashboard)/dashboard/media-providers/[kind]/page.js", import.meta.url), "utf8");
  expect(listPage).toContain("const providers = getProvidersByKind(kind)");
  expect(listPage).toContain("connections={connections}");
  const detailPage = readFileSync(new URL("../../src/app/(dashboard)/dashboard/media-providers/[kind]/[id]/page.js", import.meta.url), "utf8");
  expect(detailPage).toContain("<code>cx/speak</code>");
});

it("makes TTS reachable in Media Providers navigation", () => {
  const sidebar = readFileSync(new URL("../../src/shared/components/Sidebar.js", import.meta.url), "utf8");
  expect(sidebar.match(/^const VISIBLE_MEDIA_KINDS = \[([^\r\n]+)\];/m)[1]).toContain('"tts"');
});
