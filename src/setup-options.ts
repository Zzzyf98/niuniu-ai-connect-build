import type { Client, SetupOptions } from "./native";
export const DEFAULT_OPTIONS: SetupOptions = { claudeModels: {}, artifactMode: "preserve", webSearch: "live" };

// Changing the checked model list must never leave a hidden role pointing at an unchecked model.
export function selectedOptions(client: Client, models: string[], options: SetupOptions): SetupOptions {
  if (client.startsWith("codex")) return { ...DEFAULT_OPTIONS, webSearch: options.webSearch, reasoningEffort: options.reasoningEffort };
  if (client === "claude-desktop") return { ...DEFAULT_OPTIONS, webSearch: "preserve" };
  return { artifactMode: options.artifactMode, webSearch: "preserve", claudeModels: Object.fromEntries(
    Object.entries(options.claudeModels).filter(([role, model]) =>
      ["haiku", "sonnet", "opus", "fable", "subagent"].includes(role) && models.includes(model)),
  ) };
}
