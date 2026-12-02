"use client";

import { useEffect, useState } from "react";
import { Input, Toggle } from "@/shared/components";

export const initialEventPolicy = {
  expiresAt: "", budgetUsd: "", chatModels: [], imageModels: [],
  liveEnabled: false, imageEnabled: false, chatUsd: "", imageUsd: "", liveUsd: "",
};

export function parseEventPolicy(value, { allowExpired = false } = {}) {
  const date = new Date(value.expiresAt);
  if (!value.expiresAt || !Number.isFinite(date.getTime())) return { error: "Choose an expiration time." };
  if (!allowExpired && date.getTime() <= Date.now()) return { error: "Choose a future expiration time." };
  const number = (v) => v.trim() === "" ? NaN : Number(v);
  const budgetUsd = number(value.budgetUsd);
  if (!Number.isFinite(budgetUsd) || budgetUsd < 0) return { error: "Enter a budget of zero or more." };
  const chatModels = [...new Set(value.chatModels)];
  const imageModels = [...new Set(value.imageModels)];
  if (!chatModels.length && !value.imageEnabled && !value.liveEnabled) return { error: "Allow at least one chat model or enable image generation or Live." };
  if (value.imageEnabled && !imageModels.length) return { error: "Select at least one allowed image model." };
  const prices = { chatUsd: chatModels.length ? number(value.chatUsd) : 0, imageUsd: value.imageEnabled ? number(value.imageUsd) : 0, liveUsd: value.liveEnabled ? number(value.liveUsd) : 0 };
  const activePrices = [chatModels.length ? prices.chatUsd : null, value.imageEnabled ? prices.imageUsd : null, value.liveEnabled ? prices.liveUsd : null];
  if (activePrices.some((n) => n !== null && (!Number.isFinite(n) || n <= 0))) return { error: "Enter a positive USD price for each allowed feature." };
  return { policy: { expiresAt: date.toISOString(), budgetUsd, chatModels, imageModels, liveEnabled: value.liveEnabled, imageEnabled: value.imageEnabled, ...prices } };
}

function ModelPicker({ label, models, selected, onChange, status, error, onRetry }) {
  const [search, setSearch] = useState("");
  const available = new Set(models.map((model) => model.id));
  const missing = selected.filter((id) => !available.has(id));
  const filter = search.trim().toLocaleLowerCase();
  const options = [...missing.map((id) => ({ id, name: id, missing: true })), ...models]
    .filter((model) => !filter || `${model.name} ${model.id}`.toLocaleLowerCase().includes(filter));
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium">{label}</p>
      <details className="rounded-lg border border-border bg-surface-2" onKeyDown={(e) => { if (e.key === "Escape") e.currentTarget.open = false; }}>
        <summary className="cursor-pointer px-3 py-2.5 text-sm">{selected.length ? `${selected.length} selected` : "Select models"}</summary>
        <div className="border-t border-border p-3">
          <Input aria-label={`Search ${label}`} placeholder="Search models" value={search} onChange={(e) => setSearch(e.target.value)} />
          {status === "loading" && <p className="mt-2 text-xs text-text-muted">Loading models…</p>}
          {status === "error" && <p role="alert" className="mt-2 text-xs text-red-500">{error} <button type="button" className="underline" onClick={onRetry}>Retry</button></p>}
          {status === "ready" && models.length === 0 && <p className="mt-2 text-xs text-text-muted">No active models available.</p>}
          <div className="mt-2 max-h-40 overflow-y-auto">
            {options.map((model) => <label key={model.id} className="flex cursor-pointer items-start gap-2 rounded px-2 py-1.5 text-sm hover:bg-black/5 dark:hover:bg-white/5">
              <input type="checkbox" className="mt-1" checked={selected.includes(model.id)} onChange={(e) => onChange(e.target.checked ? [...selected, model.id] : selected.filter((id) => id !== model.id))} />
              <span className="min-w-0 break-all">{model.name}{model.missing && status === "ready" && <span className="ml-1 text-xs text-orange-500">Unavailable</span>}{model.name !== model.id && <span className="block text-xs text-text-muted">{model.id}</span>}</span>
            </label>)}
            {status === "ready" && options.length === 0 && models.length > 0 && <p className="text-xs text-text-muted">No matching models.</p>}
          </div>
        </div>
      </details>
    </div>
  );
}

export default function EventKeyFields({ value, onChange, serverLiveEnabled }) {
  const [catalog, setCatalog] = useState({ chatModels: [], imageModels: [] });
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setStatus("loading");
    fetch("/api/keys/models", { signal: controller.signal }).then(async (res) => {
      if (!res.ok) throw new Error("Could not load models.");
      const data = await res.json();
      setCatalog({ chatModels: data.chatModels || [], imageModels: data.imageModels || [] });
      setStatus("ready");
    }).catch((err) => { if (err.name !== "AbortError") { setError(err.message || "Could not load models."); setStatus("error"); } });
    return () => controller.abort();
  }, [retry]);
  const set = (field, next) => onChange({ ...value, [field]: next });
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-border p-4">
      <div>
        <p className="text-sm font-semibold">Event limits</p>
        <p className="mt-1 text-xs text-text-muted">Choose allowed models and fixed charges in USD.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input label="Expires" type="datetime-local" value={value.expiresAt} onChange={(e) => set("expiresAt", e.target.value)} />
        <Input label="Budget (USD)" type="number" min="0" step="any" value={value.budgetUsd} onChange={(e) => set("budgetUsd", e.target.value)} />
      </div>
      <ModelPicker label="Allowed chat models" models={catalog.chatModels} selected={value.chatModels} onChange={(v) => set("chatModels", v)} status={status} error={error} onRetry={() => setRetry((n) => n + 1)} />
      {value.chatModels.length > 0 && <Input label="Per chat attempt (USD)" type="number" min="0" step="any" value={value.chatUsd} onChange={(e) => set("chatUsd", e.target.value)} />}
      <Toggle label="Image generation" checked={value.imageEnabled} onChange={(v) => set("imageEnabled", v)} />
      {value.imageEnabled && <>
        <ModelPicker label="Allowed image models" models={catalog.imageModels} selected={value.imageModels} onChange={(v) => set("imageModels", v)} status={status} error={error} onRetry={() => setRetry((n) => n + 1)} />
        <Input label="Per image request (USD)" type="number" min="0" step="any" value={value.imageUsd} onChange={(e) => set("imageUsd", e.target.value)} />
      </>}
      <Toggle label="Live" checked={value.liveEnabled} onChange={(v) => set("liveEnabled", v)} />
      {value.liveEnabled && !serverLiveEnabled && <p className="text-xs text-text-muted">Live calls are off for this server. Enable them in Server Settings for this key to use Live.</p>}
      {value.liveEnabled && <Input label="Per Live session (USD)" type="number" min="0" step="any" value={value.liveUsd} onChange={(e) => set("liveUsd", e.target.value)} />}
    </div>
  );
}
