import { NextResponse } from "next/server";
import { rotateApiKey } from "@/lib/db/repos/apiKeysRepo.js";

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const key = await rotateApiKey(id);
    if (!key) return NextResponse.json({ error: "Key not found" }, { status: 404 });
    return NextResponse.json({ key });
  } catch (error) {
    console.log("Error rotating key:", error);
    return NextResponse.json({ error: "Failed to rotate key" }, { status: 500 });
  }
}
