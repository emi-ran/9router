"use client";

import { useEffect, useState } from "react";
import Card from "@/shared/components/Card";

const money = (value) => `$${Number(value || 0).toFixed(4)}`;
const formatter = new Intl.NumberFormat();
const number = (value) => formatter.format(value || 0);
const lastUse = (value) => value && !Number.isNaN(new Date(value).getTime()) ? `Last used ${new Date(value).toLocaleString()}` : "No retained record";
const DAYS_PER_PAGE = 7;
const pageButtonClass = "flex size-8 items-center justify-center rounded-md border border-border text-text-main hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40 disabled:hover:bg-transparent";

function KeyUsageRow({ apiKey }) {
  const [page, setPage] = useState(0);
  const { daily, lastUsed, spentMicros } = apiKey;
  const start = page * DAYS_PER_PAGE;
  const end = Math.min(start + DAYS_PER_PAGE, daily.length);

  return (
    <details name="key-usage-activity" className="group border-b border-border-subtle last:border-b-0">
      <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-x-6 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block break-words text-sm font-semibold">{apiKey.name || "Unnamed key"}</span>
          <span className="block text-xs text-text-muted">{lastUse(lastUsed)}</span>
        </span>
        <span className="col-span-2 row-start-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted sm:col-span-1 sm:col-start-2 sm:row-start-1 sm:justify-end">
          <span><span className="font-medium tabular-nums text-text-main">{number(apiKey.requests)}</span> {apiKey.requests === 1 ? "request" : "requests"}</span>
          <span><span className="font-medium tabular-nums text-text-main">{money(apiKey.cost)}</span> est. token cost</span>
        </span>
        <span aria-hidden="true" className="material-symbols-outlined col-start-2 row-start-1 text-lg text-text-muted group-open:rotate-180 sm:col-start-3">expand_more</span>
      </summary>
      <div className="border-t border-border-subtle bg-bg/50">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 pt-3">
          <h3 className="text-sm font-medium">Daily activity</h3>
          {spentMicros != null && (
            <p className="text-xs text-text-muted">Lifetime fixed event charges <span className="font-medium tabular-nums text-text-main">{money(spentMicros / 1000000)}</span></p>
          )}
        </div>
        {daily.length === 0 ? (
          <p className="px-4 py-3 text-sm text-text-muted">No recorded activity.</p>
        ) : (
          <div className="overflow-x-auto px-3 sm:px-4" role="region" aria-label="Daily usage table" tabIndex={0}>
            <table className="w-full min-w-[18rem] table-fixed text-left text-[11px] tabular-nums sm:min-w-[29rem] sm:table-auto sm:text-xs">
              <thead className="text-text-muted">
                <tr className="border-b border-border">
                  <th scope="col" className="w-[23%] py-2 pr-2 font-medium sm:w-auto sm:pr-4">Day</th>
                  <th scope="col" className="w-[15%] px-1 py-2 text-right font-medium sm:w-auto sm:px-2">Requests</th>
                  <th scope="col" className="w-[22%] px-1 py-2 text-right font-medium sm:w-auto sm:px-2">Input tokens</th>
                  <th scope="col" className="w-[21%] px-1 py-2 text-right font-medium sm:w-auto sm:px-2">Output tokens</th>
                  <th scope="col" className="py-2 pl-1 text-right font-medium sm:pl-2">Est. token cost</th>
                </tr>
              </thead>
              <tbody>
                {daily.slice(start, end).map((day) => (
                  <tr key={day.date} className="border-b border-border-subtle last:border-0">
                    <th scope="row" className="whitespace-nowrap py-2 pr-2 font-medium sm:pr-4">{day.date}</th>
                    <td className="px-1 py-2 text-right sm:px-2">{number(day.requests)}</td>
                    <td className="px-1 py-2 text-right sm:px-2">{number(day.promptTokens)}</td>
                    <td className="px-1 py-2 text-right sm:px-2">{number(day.completionTokens)}</td>
                    <td className="py-2 pl-1 text-right sm:pl-2">{money(day.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {daily.length > DAYS_PER_PAGE && (
          <div className="flex items-center justify-between gap-3 border-t border-border-subtle px-4 py-2">
            <span className="text-xs tabular-nums text-text-muted" aria-live="polite">{number(start + 1)}–{number(end)} of {number(daily.length)} days</span>
            <div className="flex gap-1">
              <button type="button" aria-label="Newer days" className={pageButtonClass} disabled={page === 0} onClick={() => setPage(page - 1)}>
                <span aria-hidden="true" className="material-symbols-outlined text-lg">chevron_left</span>
              </button>
              <button type="button" aria-label="Older days" className={pageButtonClass} disabled={end === daily.length} onClick={() => setPage(page + 1)}>
                <span aria-hidden="true" className="material-symbols-outlined text-lg">chevron_right</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </details>
  );
}

export default function KeyUsage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    setData(null);
    fetch("/api/usage/by-key", { cache: "no-store", signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Unable to load key usage");
        return response.json();
      })
      .then((result) => setData(result.keys))
      .catch((err) => { if (err.name !== "AbortError") setError(true); });
    return () => controller.abort();
  }, [revision]);

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-lg font-semibold">Usage by API key</h2>
        {data?.length > 0 && <span className="text-xs text-text-muted">{number(data.length)} {data.length === 1 ? "key" : "keys"}</span>}
      </div>
      {error ? (
        <Card className="p-4 text-sm" role="alert">
          Could not load key usage. <button className="text-primary underline" onClick={() => setRevision((value) => value + 1)}>Try again</button>
        </Card>
      ) : !data ? (
        <Card className="p-4 text-sm text-text-muted">Loading key usage…</Card>
      ) : data.length === 0 ? (
        <Card className="p-4 text-sm text-text-muted">No API keys yet.</Card>
      ) : (
        <Card padding="none" className="min-w-0 overflow-hidden">
          {data.map((key) => <KeyUsageRow key={key.id} apiKey={key} />)}
        </Card>
      )}
      {data?.length > 0 && (
        <details className="text-xs leading-relaxed text-text-muted">
          <summary className="w-fit cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-primary">How usage is counted</summary>
          <p className="mt-1 max-w-prose">
            Days use the server’s local calendar. Estimated token cost and lifetime fixed event charges are tracked separately.
            Rotating a key starts a new usage history and preserves its lifetime fixed charges. Last use depends on retained records.
          </p>
        </details>
      )}
    </section>
  );
}
