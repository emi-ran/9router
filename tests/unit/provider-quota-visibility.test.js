import { describe, expect, it } from "vitest";
import {
  filterQuotasByVisibility,
  getCodexPlan,
  getHiddenQuotaRows,
  parseQuotaData,
  trimHiddenQuotaKeys,
} from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

describe("provider quota visibility", () => {
  const data = {
    quotas: {
      "session (5h)": { used: 20, total: 100, resetAt: "2026-07-04T00:00:00Z" },
      "weekly (7d)": { used: 10, total: 100, resetAt: "2026-07-10T00:00:00Z" },
    },
  };

  it("shows all quotas by default and hides configured provider rows", () => {
    const quotas = parseQuotaData("claude", data);
    expect(filterQuotasByVisibility("claude", quotas, {})).toHaveLength(2);

    const visibility = {
      claude: { hidden: ["weekly (7d)"] },
    };
    const visible = filterQuotasByVisibility("claude", quotas, visibility);
    const hidden = getHiddenQuotaRows("claude", quotas, visibility);

    expect(visible.map((q) => q.name)).toEqual(["session (5h)"]);
    expect(hidden.map((q) => q.name)).toEqual(["weekly (7d)"]);
  });

  it("trims stale or obsolete quota keys", () => {
    const quotas = parseQuotaData("claude", data);
    const trimmed = trimHiddenQuotaKeys(["weekly (7d)", "stale-model-xyz"], quotas);
    expect(trimmed).toEqual(["weekly (7d)"]);

    const visibility = {
      claude: { hidden: ["weekly (7d)", "stale-model-xyz"] },
    };
    const visible = filterQuotasByVisibility("claude", quotas, visibility);
    const hidden = getHiddenQuotaRows("claude", quotas, visibility);

    expect(visible.map((q) => q.name)).toEqual(["session (5h)"]);
    expect(hidden.map((q) => q.name)).toEqual(["weekly (7d)"]);
  });

  it("does not apply one provider hidden list to another provider", () => {
    const quotas = parseQuotaData("claude", data);
    const visibility = {
      codex: { hidden: ["session (5h)"] },
    };
    expect(filterQuotasByVisibility("claude", quotas, visibility)).toHaveLength(2);
  });

  it("prefers live Codex plan over stored connection plan", () => {
    expect(getCodexPlan(
      { plan: "ChatGPT Pro" },
      { providerSpecificData: { chatgptPlanType: "Plus" } },
    )).toBe("ChatGPT Pro");
  });

  it("uses stored Codex plan when live plan is unavailable", () => {
    const connection = { providerSpecificData: { chatgptPlanType: "Plus" } };
    expect(getCodexPlan({ plan: "unknown" }, connection)).toBe("Plus");
    expect(getCodexPlan({}, connection)).toBe("Plus");
    expect(getCodexPlan({}, {})).toBeNull();
  });
});
