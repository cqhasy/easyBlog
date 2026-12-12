import { invoke } from "@tauri-apps/api/core";
import type { ScopeLifecycle, ScopeSummary, SaveScopeInput, Source, SourceNodeRef, SourceTreeNode } from "../contracts";

export type AddSourceInput = { path: string; name?: string };

export function listSources(): Promise<Source[]> {
  return invoke<Source[]>("list_sources");
}

export function addSource(input: AddSourceInput): Promise<Source> {
  return invoke<Source>("add_source", input);
}

export function listScopes(sourceId?: string): Promise<ScopeSummary[]> {
  return invoke<ScopeSummary[]>("list_scopes", sourceId ? { sourceId } : undefined);
}

export function saveScope(input: SaveScopeInput, expectedRevision?: number): Promise<ScopeSummary> {
  return invoke<ScopeSummary>("save_scope", { input, expectedRevision });
}

export function setScopeLifecycle(scopeId: string, lifecycle: ScopeLifecycle, expectedRevision: number): Promise<ScopeSummary> {
  return invoke<ScopeSummary>("set_scope_lifecycle", { scopeId, lifecycle, expectedRevision });
}

export function getSourceChildren(sourceId: string, parent?: SourceNodeRef): Promise<SourceTreeNode[]> {
  return invoke<SourceTreeNode[]>("get_source_children", { sourceId, parent });
}

export type FeishuAuthorization = { connected: boolean; pending: boolean; error: string | null; redirect_uri?: string; scopes?: string };

export function feishuAuthorizationStatus(): Promise<FeishuAuthorization> {
  return invoke<FeishuAuthorization>("feishu_authorization_status");
}

export function openFeishuDeveloperConsole(): Promise<void> {
  return invoke<void>("open_feishu_developer_console");
}

export function startFeishuAuthorization(clientId: string, clientSecret: string, browseDrive?: boolean): Promise<void> {
  return invoke<void>("start_feishu_authorization", { clientId, clientSecret, browseDrive });
}

export function addFeishuSource(url: string, name?: string): Promise<Source> {
  return invoke<Source>("add_feishu_source", { url, name });
}

export type FeishuLocation =
  | { kind: "library"; parent?: string | null }
  | { kind: "spaces" }
  | { kind: "wiki"; space: string; parent?: string | null }
  | { kind: "drive"; folder?: string | null };

export type FeishuBrowseItem = {
  id: string;
  title: string;
  kind: "space" | "wiki" | "folder" | "document";
  url: string | null;
  children: FeishuLocation | null;
};

export type FeishuBrowsePage = { items: FeishuBrowseItem[]; next: string | null };

export function browseFeishuSources(location: FeishuLocation, cursor?: string): Promise<FeishuBrowsePage> {
  return invoke<FeishuBrowsePage>("browse_feishu_sources", { location, cursor });
}
