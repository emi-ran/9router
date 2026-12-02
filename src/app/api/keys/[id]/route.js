import { NextResponse } from "next/server";
import { deleteApiKey, getApiKeyById, updateApiKey } from "@/lib/localDb";
import { normalizePolicy } from "@/lib/db/repos/apiKeysRepo.js";

// GET /api/keys/[id] - Get single key
export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const key = await getApiKeyById(id);
    if (!key) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }
    return NextResponse.json({ key });
  } catch (error) {
    console.log("Error fetching key:", error);
    return NextResponse.json({ error: "Failed to fetch key" }, { status: 500 });
  }
}

async function update(request, { params }) {
  try {
    const { id } = await params;
    const body = await request.json();
    const { isActive, name, policy } = body;

    const existing = await getApiKeyById(id);
    if (!existing) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }

    const updateData = {};
    if (isActive !== undefined) {
      if (typeof isActive !== "boolean") return NextResponse.json({ error: "Invalid active status" }, { status: 400 });
      updateData.isActive = isActive;
    }
    if (name !== undefined) {
      if (typeof name !== "string" || !name.trim() || name.length > 256) return NextResponse.json({ error: "Invalid name" }, { status: 400 });
      updateData.name = name.trim();
    }
    if (policy !== undefined) {
      if (policy === null) return NextResponse.json({ error: "Policy cannot be removed" }, { status: 400 });
      if (!existing.policy) return NextResponse.json({ error: "Ordinary keys cannot be converted to event keys" }, { status: 400 });
      try {
        updateData.policy = normalizePolicy(policy, { allowExpired: true });
      } catch (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
    }

    const updated = await updateApiKey(id, updateData);

    if (!updated) return NextResponse.json({ error: "Key not found" }, { status: 404 });
    return NextResponse.json({ key: updated });
  } catch (error) {
    console.log("Error updating key:", error);
    return NextResponse.json({ error: "Failed to update key" }, { status: 500 });
  }
}

export const PUT = update;
export const PATCH = update;

// DELETE /api/keys/[id] - Delete API key
export async function DELETE(request, { params }) {
  try {
    const { id } = await params;

    const deleted = await deleteApiKey(id);
    if (!deleted) {
      return NextResponse.json({ error: "Key not found" }, { status: 404 });
    }

    return NextResponse.json({ message: "Key deleted successfully" });
  } catch (error) {
    console.log("Error deleting key:", error);
    return NextResponse.json({ error: "Failed to delete key" }, { status: 500 });
  }
}
