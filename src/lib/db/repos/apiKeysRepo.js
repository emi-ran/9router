import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { randomBytes } from "node:crypto";
import { normalizePolicy } from "../../auth/eventKeyPolicy.js";

export { normalizePolicy };

function rowToKey(row) {
  if (!row) return null;
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    machineId: row.machineId,
    isActive: row.isActive === 1 || row.isActive === true,
    createdAt: row.createdAt,
    policy: row.policy ? JSON.parse(row.policy) : null,
    spentUsd: (row.spentMicros || 0) / 1000000,
  };
}

export async function getApiKeys() {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM apiKeys ORDER BY createdAt ASC`);
  return rows.map(rowToKey);
}

export async function getApiKeyById(id) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
  return rowToKey(row);
}

export async function createApiKey(name, machineId, policy = null) {
  if (!machineId) throw new Error("machineId is required");
  const db = await getAdapter();
  const { generateApiKeyWithMachine } = await import("@/shared/utils/apiKey");
  const result = policy ? { key: `sk-event-${randomBytes(24).toString("hex")}` } : generateApiKeyWithMachine(machineId);
  const apiKey = {
    id: uuidv4(),
    name,
    key: result.key,
    machineId,
    isActive: true,
    createdAt: new Date().toISOString(),
    policy,
    spentUsd: 0,
  };
  db.run(
    `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, policy) VALUES(?, ?, ?, ?, ?, ?, ?)`,
    [apiKey.id, apiKey.key, apiKey.name, apiKey.machineId, 1, apiKey.createdAt, policy ? JSON.stringify(policy) : null]
  );
  return apiKey;
}

export async function updateApiKey(id, data) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
    if (!row) return;
    if (data.policy && !row.policy) throw new Error("Ordinary keys cannot be converted to event keys");
    const merged = { ...rowToKey(row), ...data };
    db.run(
      `UPDATE apiKeys SET name = ?, isActive = ?, policy = ? WHERE id = ?`,
      [merged.name, merged.isActive ? 1 : 0, merged.policy ? JSON.stringify(merged.policy) : null, id]
    );
    result = merged;
  });
  return result;
}

export async function rotateApiKey(id) {
  const db = await getAdapter();
  const existing = db.get(`SELECT machineId, policy FROM apiKeys WHERE id = ?`, [id]);
  if (!existing) return null;
  const { getConsistentMachineId } = await import("@/shared/utils/machineId");
  const machineId = existing.machineId || await getConsistentMachineId();
  let key;
  if (existing.policy) {
    key = `sk-event-${randomBytes(24).toString("hex")}`;
  } else {
    const { generateApiKeyWithMachine } = await import("@/shared/utils/apiKey");
    key = generateApiKeyWithMachine(machineId).key;
  }
  const updated = db.run(`UPDATE apiKeys SET key = ?, machineId = ? WHERE id = ? AND policy IS ?`, [key, machineId, id, existing.policy]);
  return updated?.changes ? rowToKey(db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id])) : null;
}

export async function deleteApiKey(id) {
  const db = await getAdapter();
  const res = db.run(`DELETE FROM apiKeys WHERE id = ?`, [id]);
  return (res?.changes ?? 0) > 0;
}

export async function validateApiKey(key) {
  const db = await getAdapter();
  const row = db.get(`SELECT isActive, policy FROM apiKeys WHERE key = ?`, [key]);
  if (!row) return false;
  if (!(row.isActive === 1 || row.isActive === true)) return false;
  if (!row.policy) return true;
  try {
    const policy = JSON.parse(row.policy);
    return typeof policy.expiresAt === "string" && Date.parse(policy.expiresAt) > Date.now();
  } catch {
    return false;
  }
}

export async function getApiKeyPolicy(key) {
  const db = await getAdapter();
  const row = db.get(`SELECT policy FROM apiKeys WHERE key = ?`, [key]);
  if (row?.policy == null) return null;
  const policy = JSON.parse(row.policy);
  if (!policy || !Array.isArray(policy.chatModels) || !Array.isArray(policy.imageModels)) throw new Error("Invalid stored API key policy");
  return policy;
}

export async function chargeApiKey(key, priceMicros, expectedPolicy) {
  if (!expectedPolicy || !Number.isSafeInteger(priceMicros) || priceMicros <= 0) return false;
  const db = await getAdapter();
  const result = db.run(
    `UPDATE apiKeys SET spentMicros = spentMicros + ?
     WHERE key = ? AND isActive = 1 AND policy IS NOT NULL
       AND json_valid(policy) AND json(policy) = json(?) AND json_extract(policy, '$.expiresAt') > ?
       AND spentMicros <= CAST(ROUND(json_extract(policy, '$.budgetUsd') * 1000000) AS INTEGER) - ?`,
    [priceMicros, key, JSON.stringify(expectedPolicy), new Date().toISOString(), priceMicros]
  );
  return (result?.changes ?? 0) > 0;
}
