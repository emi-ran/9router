import { buildModelsList } from "@/app/api/v1/models/route.js";
import { PROVIDER_MODELS } from "@/shared/constants/models";
import { getCustomModels } from "@/lib/localDb";
import { ALIAS_TO_ID } from "@/shared/constants/providers";

// Dashboard-only model choices for restricted keys.
export async function GET() {
  try {
    const [chat, image, custom] = await Promise.all([
      buildModelsList(["llm"], { activeOnly: true }),
      buildModelsList(["image"], { activeOnly: true }),
      getCustomModels(),
    ]);
    const choice = ({ id }) => {
      const slash = id.indexOf("/");
      const alias = id.slice(0, slash);
      const modelId = id.slice(slash + 1);
      const model = (PROVIDER_MODELS[alias] || []).find((m) => m.id === modelId)
        || custom.find((m) => (ALIAS_TO_ID[m.providerAlias] || m.providerAlias) === (ALIAS_TO_ID[alias] || alias) && m.id === modelId);
      return { id, name: model?.name || modelId };
    };
    return Response.json({ chatModels: chat.map(choice), imageModels: image.map(choice) });
  } catch (error) {
    console.error("Error fetching event key models:", error);
    return Response.json({ error: "Failed to list models" }, { status: 500 });
  }
}
