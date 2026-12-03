import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  validKey: vi.fn(), policy: vi.fn(), credentials: vi.fn(), upstream: vi.fn(),
}));

vi.mock("@/lib/auth/eventApiKey.js", () => ({ getApiKeyPolicy: mocks.policy }));
vi.mock("@/lib/disabledModelsDb.js", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/network/connectionProxy.js", () => ({ resolveConnectionProxyConfig: async () => ({}) }));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: (request) => request.headers.get("authorization")?.split(" ")[1],
  getProviderCredentials: mocks.credentials,
  isValidApiKey: mocks.validKey,
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({ checkAndRefreshToken: async (_, credentials) => credentials }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: mocks.upstream }));

const { POST } = await import("../../src/app/api/v1/audio/speech/route.js");

function request(input = "  Merhaba,\n dünya!  ") {
  return new Request("http://localhost/v1/audio/speech", {
    method: "POST",
    headers: { authorization: "Bearer router-test", "content-type": "application/json" },
    body: JSON.stringify({ model: "cx/speak", input }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.validKey.mockResolvedValue(true);
  mocks.policy.mockResolvedValue(null);
  mocks.credentials.mockResolvedValue({ authType: "oauth", accessToken: "fake-codex-token" });
});

it("sends text through Codex OAuth and returns audio bytes", async () => {
  const audio = Uint8Array.of(1, 2, 3);
  mocks.upstream.mockResolvedValue(new Response(audio, { headers: { "content-type": "audio/aac" } }));
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("audio/aac");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(audio);
  expect(mocks.credentials).toHaveBeenCalledWith("codex", null, "speak");
  expect(mocks.upstream).toHaveBeenCalledWith(
    "https://chatgpt.com/backend-api/read-aloud/synthesize",
    expect.objectContaining({
      method: "POST", body: JSON.stringify({ text: "Merhaba, dünya!" }),
      headers: expect.objectContaining({ Authorization: "Bearer fake-codex-token" }),
    }),
    {},
  );
});

it("rejects event keys and oversized text before contacting Codex", async () => {
  mocks.policy.mockResolvedValueOnce({ liveEnabled: true });
  expect((await POST(request())).status).toBe(403);
  expect((await POST(request("a".repeat(4097)))).status).toBe(400);
  expect(mocks.upstream).not.toHaveBeenCalled();
});

it("reports an upstream denial without returning the upstream body", async () => {
  mocks.upstream.mockResolvedValue(new Response("private upstream detail", { status: 403 }));
  const response = await POST(request());
  expect(response.status).toBe(502);
  expect((await response.json()).error.message).toBe("Codex Read Aloud upstream returned HTTP 403");
});
