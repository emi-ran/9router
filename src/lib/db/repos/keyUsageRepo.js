import { getAdapter } from "../driver.js";
import { parseJson } from "../helpers/jsonCol.js";

// Daily rollups and history use the actual key as their internal identity. Never
// return that identity: the dashboard only needs the stable database ID.
export async function getKeyUsage() {
  const db = await getAdapter();
  const rows = db.all(`SELECT id, key, name, policy, spentMicros FROM apiKeys ORDER BY createdAt ASC`);
  const keys = rows.map((row) => ({
    id: row.id, name: row.name, spentMicros: row.policy ? row.spentMicros : null,
    requests: 0, promptTokens: 0, completionTokens: 0, cost: 0,
    lastUsed: null, daily: [],
  }));
  const bySecret = new Map(rows.map((row, index) => [row.key, keys[index]]));

  for (const row of db.all(`SELECT dateKey, data FROM usageDaily ORDER BY dateKey DESC`)) {
    const day = parseJson(row.data, {});
    const totals = new Map();
    for (const value of Object.values(day.byApiKey || {})) {
      const key = bySecret.get(value.apiKey);
      if (!key) continue;
      let total = totals.get(key);
      if (!total) {
        total = { date: row.dateKey, requests: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
        totals.set(key, total);
      }
      for (const field of ["requests", "promptTokens", "completionTokens", "cost"]) {
        total[field] += Number(value[field]) || 0;
      }
    }
    for (const [key, total] of totals) {
      key.daily.push(total);
      for (const field of ["requests", "promptTokens", "completionTokens", "cost"]) key[field] += total[field];
    }
  }

  for (const row of db.all(`SELECT apiKey, MAX(timestamp) AS lastUsed FROM usageHistory WHERE apiKey IS NOT NULL GROUP BY apiKey`)) {
    const key = bySecret.get(row.apiKey);
    if (key) key.lastUsed = row.lastUsed;
  }
  return keys;
}
