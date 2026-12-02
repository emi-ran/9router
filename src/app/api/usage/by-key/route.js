import { getKeyUsage } from "@/lib/db/repos/keyUsageRepo.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json({ keys: await getKeyUsage() });
  } catch (error) {
    console.error("[API] Failed to get key usage:", error);
    return Response.json({ error: "Failed to fetch key usage" }, { status: 500 });
  }
}
