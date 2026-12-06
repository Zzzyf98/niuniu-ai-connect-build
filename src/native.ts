import { invoke, isTauri } from "@tauri-apps/api/core";
export type Client =
  | "claude"
  | "codex"
  | "claude-desktop"
  | "claude-vscode"
  | "codex-desktop";
export interface ClientStatus {
  client: Client;
  hasBackup: boolean;
  pending: boolean;
  configExists: boolean;
  configPath: string;
  compatibility: {
    installed: boolean;
    version: string | null;
    warnings: string[];
    blocked: string | null;
  };
}
export interface Status {
  sandbox: boolean;
  bundledCodex: boolean;
  clients: ClientStatus[];
}
export interface ImportResult {
  client: Client;
  model: string;
  selectedModels: string[];
  baseUrl: string;
  changed: boolean;
  configPath: string;
  nextSteps: string[];
  warnings: string[];
}
export const nativeAvailable = isTauri();
export function readStatus(): Promise<Status> {
  return invoke("app_status");
}
export function openCodexTerminal(): Promise<void> {
  return invoke("open_codex_terminal");
}
export interface AccountUser {
  id: number;
  email: string;
}
export interface Channel {
  id: number;
  name: string;
  platform: string;
  clients: Client[];
}
export type LoginResult =
  | { state: "verify"; email: string }
  | { state: "signedIn"; user: AccountUser; warning?: string };
export interface LoginOptions { rememberPassword: boolean; autoLogin: boolean }
export interface LoginInfo { supported: boolean; email: string | null; autoLogin: boolean }
export const readLoginInfo = () => invoke<LoginInfo>("login_info");
export const autoLoginAccount = () => invoke<LoginResult | null>("auto_login");
export const forgetSavedLogin = () => invoke<void>("forget_login");
export const readAccount = () => invoke<AccountUser | null>("account_user");
export const loginAccount = (email: string, password: string | null, options: LoginOptions) =>
  invoke<LoginResult>("account_login", { email, password, options });
export const verifyAccount = (code: string) => invoke<LoginResult>("account_verify", { code });
export const logoutAccount = () => invoke<void>("account_logout");
export const readChannels = () => invoke<Channel[]>("account_channels");
export interface ModelChoice {
  id: string;
  name: string;
}
export interface DiscoveryResult {
  discoveryId: string;
  client: Client;
  baseUrl: string;
  models: ModelChoice[];
  capabilities?: { models: Record<string, { messages: { status: CapabilityState }; claude_tool_search: { status: CapabilityState } }> };
}
export function discoverModels(client: Client, channelId: number): Promise<DiscoveryResult> {
  return invoke("discover_models", { client, channelId });
}
export function importConfig(input: SelectionInput): Promise<ImportResult> {
  return invoke("import_config", { input });
}
export interface RestoreFile {
  label: string;
  path: string;
  existedBefore: boolean;
  modifiedSinceImport: boolean;
}
export interface RestorePoint {
  client: Client;
  available: boolean;
  pending: boolean;
  createdAt: number | null;
  files: RestoreFile[];
  reviewId: string | null;
  error: string | null;
}
export interface RestoreResult {
  client: Client;
  restoredFiles: number;
  safetyBackupPath: string;
  wasPending: boolean;
}
export function readRestorePoints(): Promise<RestorePoint[]> {
  return invoke("restore_points");
}
export function restoreConfig(
  client: Client,
  reviewId: string,
  overwriteModified: boolean,
): Promise<RestoreResult> {
  return invoke("restore_config", { client, reviewId, overwriteModified });
}

export type CapabilityState = "supported" | "unsupported" | "unknown";
export type ToolSearchMode = "auto" | "disabled" | "enabled";
export interface SetupPreview {
  toolSearchEnabled: boolean;
  toolSearchState: CapabilityState;
  summary: string;
  warnings: string[];
  blocked: string | null;
  details: string[];
  reasoningLevels: string[];
}
export interface SetupOptions {
  claudeModels: Partial<Record<"haiku" | "sonnet" | "opus" | "fable" | "subagent", string>>;
  artifactMode: "preserve" | "disabled" | "enabled";
  webSearch: "preserve" | "disabled" | "cached" | "live";
  reasoningEffort?: string;
}
export interface SelectionInput {
  discoveryId: string;
  selectedModels: string[];
  defaultModel: string;
  toolSearch: ToolSearchMode;
  options: SetupOptions;
}
export function previewConfig(input: SelectionInput): Promise<SetupPreview> {
  return invoke("preview_config", { input });
}
