import { beforeEach, describe, expect, it, vi } from "vitest";
import { expandProviderWildcards, accountAllowsModel } from "../../src/mine/routing/providerWildcards.js";

vi.mock("@/lib/localDb", () => ({
  getComboByName: vi.fn(), getCustomModels: vi.fn(), getProviderConnections: vi.fn(), getModelAliases: vi.fn(),
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: vi.fn() }));
import { getComboByName, getCustomModels, getProviderConnections } from "@/lib/localDb";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { getComboModels } from "../../src/sse/services/model.js";

const account = (provider, enabledModels, isActive = true) => ({ provider, isActive, providerSpecificData: { enabledModels } });
const catalog = { cc: [{ id: "sonnet" }, { id: "haiku" }, { id: "image", kind: "image" }], cx: [{ id: "gpt" }], oc: [{ id: "free" }] };

describe("retained provider wildcard expansion", () => {
  it("expands IDs and aliases in order, preserving explicit and nested seats", () => {
    expect(expandProviderWildcards(["nested", "cc/*", "claude/*", "codex/*", "oc/*", "cc/haiku"], {
      catalog, connections: [account("claude"), account("codex")],
    })).toEqual(["nested", "cc/sonnet", "cc/haiku", "cx/gpt", "oc/free", "cc/haiku"]);
  });
  it("fails closed for retired providers, malformed globs and non-chat custom models", () => {
    expect(expandProviderWildcards(["openai/*", "antigravity/*", "*/sonnet", "cc/son*", "oc/*"], {
      catalog, customModels: [{ providerAlias: "oc", id: "custom" }, { providerAlias: "oc", id: "embed", type: "embedding" }],
    })).toEqual(["oc/free", "oc/custom"]);
  });
  it("applies disabled model IDs under either provider key and active account unions", () => {
    expect(expandProviderWildcards(["cc/*"], { catalog, disabled: { claude: ["haiku"] }, connections: [account("claude", ["cc/sonnet"])] })).toEqual(["cc/sonnet"]);
    expect(expandProviderWildcards(["cc/*"], { catalog, disabled: { cc: ["sonnet"] }, connections: [account("claude", ["sonnet"]), account("claude", ["haiku"])] })).toEqual(["cc/haiku"]);
  });
  it("does not reactivate inactive or missing authenticated providers or disabled no-auth", () => {
    expect(expandProviderWildcards(["cc/*", "cx/*", "oc/*"], { catalog, connections: [account("claude", [], false), account("opencode", [], false)] })).toEqual([]);
  });
  it("ignores restrictions on inactive accounts and honors unrestricted active accounts", () => {
    expect(expandProviderWildcards(["cc/*"], { catalog, connections: [account("claude", ["sonnet"]), account("claude", ["haiku"], false)] })).toEqual(["cc/sonnet"]);
    expect(expandProviderWildcards(["cc/*"], { catalog, connections: [account("claude", ["sonnet"]), account("claude", [])] })).toEqual(["cc/sonnet", "cc/haiku"]);
  });
  it("enforces bare, alias-qualified and ID-qualified per-account model allowlists", () => {
    for (const value of ["sonnet", "cc/sonnet", "claude/sonnet"]) {
      expect(accountAllowsModel(account("claude", [value]), "sonnet", "claude")).toBe(true);
      expect(accountAllowsModel(account("claude", [value]), "haiku", "claude")).toBe(false);
    }
  });
});

describe("actual getComboModels integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getCustomModels.mockResolvedValue([{ providerAlias: "cc", id: "wildcard-test" }]);
    getDisabledModels.mockResolvedValue({});
    getProviderConnections.mockResolvedValue([account("claude", ["wildcard-test"])]);
  });
  it("reads persisted availability and expands before returning combo seats", async () => {
    getComboByName.mockResolvedValue({ models: ["cc/*", "nested"] });
    expect(await getComboModels("chat")).toEqual(["cc/wildcard-test", "nested"]);
    expect(getProviderConnections).toHaveBeenCalledWith();
  });
  it("never dispatches literal or retired wildcards", async () => {
    getComboByName.mockResolvedValue({ models: ["openai/*", "antigravity/*", "cc/no*", "cx/*"] });
    expect(await getComboModels("chat")).toEqual([]);
  });
  it.each(["image", "webSearch", "webFetch"])("never adds chat wildcards to %s combos", async (kind) => {
    getComboByName.mockResolvedValue({ kind, models: ["oc/*", "tf/fetch"] });
    expect(await getComboModels("media")).toEqual(["tf/fetch"]);
    expect(getProviderConnections).not.toHaveBeenCalled();
  });
  it("leaves non-wildcard combos unchanged and skips provider/model lookups", async () => {
    const models = ["ag/explicit", "nested"];
    getComboByName.mockResolvedValue({ models });
    expect(await getComboModels("plain")).toBe(models);
    expect(await getComboModels("ag/explicit")).toBeNull();
    expect(getProviderConnections).not.toHaveBeenCalled();
  });
  it("honors disabled custom models without mutating stored seats", async () => {
    const combo = { models: ["ag/*"] };
    getComboByName.mockResolvedValue(combo);
    getDisabledModels.mockResolvedValue({ ag: ["wildcard-test"] });
    expect(await getComboModels("chat")).toEqual([]);
    expect(combo.models).toEqual(["ag/*"]);
  });
});
