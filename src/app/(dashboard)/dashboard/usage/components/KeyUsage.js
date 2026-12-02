"use client";

import { useEffect, useState } from "react";
import Card from "@/shared/components/Card";

const money = (value) => `$${Number(value || 0).toFixed(4)}`;
const number = (value) => new Intl.NumberFormat().format(value || 0);
const time = (value) => value && !Number.isNaN(new Date(value).getTime()) ? new Date(value).toLocaleString() : "No retained record";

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
    <div className="flex min-w-0 flex-col gap-4">
      <div>
        <h2 className="text-lg font-semibold">Usage by API key</h2>
        <p className="mt-1 text-sm text-text-muted">Daily activity uses the server's local calendar. Estimated token cost is separate from fixed event charges.</p>
        <p className="mt-1 text-sm text-text-muted">After a key is rotated, earlier usage cannot be linked to its new secret. Fixed charges remain in its lifetime total. Last use depends on retained history.</p>
      </div>
      {error ? (
        <Card className="p-4 text-sm" role="alert">
          Could not load key usage. <button className="text-primary underline" onClick={() => setRevision((value) => value + 1)}>Try again</button>
        </Card>
      ) : !data ? (
        <Card className="p-4 text-sm text-text-muted">Loading key usage…</Card>
      ) : data.length === 0 ? (
        <Card className="p-4 text-sm text-text-muted">No API keys yet.</Card>
      ) : data.map((key) => (
        <Card key={key.id} className="min-w-0 p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0"><h3 className="break-words font-semibold">{key.name || "Unnamed key"}</h3><p className="mt-1 text-sm text-text-muted">Last used: {time(key.lastUsed)}</p></div>
            {key.spentMicros != null && <div className="text-sm"><span className="text-text-muted">Lifetime fixed event charges: </span><span className="font-medium">{money(key.spentMicros / 1000000)}</span></div>}
          </div>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[34rem] text-left text-sm">
              <thead className="text-text-muted"><tr className="border-b border-border"><th scope="col" className="py-2 pr-4 font-medium">Day</th><th scope="col" className="px-3 py-2 text-right font-medium">Requests</th><th scope="col" className="px-3 py-2 text-right font-medium">Input tokens</th><th scope="col" className="px-3 py-2 text-right font-medium">Output tokens</th><th scope="col" className="py-2 pl-3 text-right font-medium">Est. token cost</th></tr></thead>
              <tbody>{key.daily.length === 0 ? <tr><td colSpan={5} className="py-3 text-text-muted">No recorded activity.</td></tr> : key.daily.map((day) => <tr key={day.date} className="border-b border-border last:border-0"><th scope="row" className="py-2 pr-4 font-normal">{day.date}</th><td className="px-3 py-2 text-right">{number(day.requests)}</td><td className="px-3 py-2 text-right">{number(day.promptTokens)}</td><td className="px-3 py-2 text-right">{number(day.completionTokens)}</td><td className="py-2 pl-3 text-right">{money(day.cost)}</td></tr>)}</tbody>
            </table>
          </div>
        </Card>
      ))}
    </div>
  );
}
