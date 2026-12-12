import type { FeishuBrowseItem, FeishuLocation } from "../../bridge/sources";
import { escapeText } from "./authorization";

export const locations = [
  { location: { kind: "library" }, title: "我的文档库", icon: "book-open" },
  { location: { kind: "spaces" }, title: "知识库", icon: "library" },
  { location: { kind: "drive" }, title: "云空间", icon: "hard-drive" },
] as const;

export type FeishuCrumb = { location: FeishuLocation; title: string };
export type BrowserView = {
  trail: FeishuCrumb[];
  items: FeishuBrowseItem[];
  next: string | null;
  loading: boolean;
  error?: string;
  permissionMissing: boolean;
  selected?: string;
  alreadyAdded: (url: string) => boolean;
};

export function sourceKey(url: string): string {
  try { return new URL(url).pathname.replace(/\/$/, ""); }
  catch { return url; }
}

export function renderLocationList(view: BrowserView, disabled: boolean): string {
  return `<nav class="feishu-picker-places" aria-label="飞书内容位置">
    <span class="feishu-picker-caption">位置</span>
    ${locations.map((item, index) => `
      <button type="button" class="feishu-picker-quiet feishu-picker-place" data-picker="place" data-index="${index}"
        ${view.trail[0].location.kind === item.location.kind ? 'aria-current="true"' : ""} ${disabled ? "disabled" : ""}>
        <i data-lucide="${item.icon}"></i>${item.title}
      </button>`).join("")}
  </nav>`;
}

export function renderBreadcrumbs(trail: FeishuCrumb[], disabled: boolean): string {
  return `<nav class="feishu-picker-crumbs" aria-label="当前位置"><ol>${trail.map((item, index) => {
    const title = escapeText(item.title);
    const current = index === trail.length - 1;
    return `<li>${index ? '<i data-lucide="chevron-right"></i>' : ""}${current
      ? `<span aria-current="location" title="${title}">${title}</span>`
      : `<button type="button" class="feishu-picker-quiet" data-picker="crumb" data-index="${index}" title="${title}" ${disabled ? "disabled" : ""}>${title}</button>`}</li>`;
  }).join("")}</ol></nav>`;
}

export function renderBrowser(view: BrowserView, disabled: boolean): string {
  const locked = disabled ? "disabled" : "";
  const rows = view.items.map((item, index) => {
    const title = escapeText(item.title || "未命名");
    const added = !!item.url && view.alreadyAdded(item.url);
    const container = item.kind === "space" || item.kind === "folder";
    const selected = !!item.url && item.url === view.selected;
    const icon = item.kind === "space" ? "library" : item.kind === "folder" ? "folder" : "file-text";
    const label = `<span class="feishu-picker-item-icon"><i data-lucide="${icon}"></i></span><span class="feishu-picker-item-title" title="${title}">${title}</span>`;
    if (container && item.children) {
      return `<li class="feishu-picker-row"><button type="button" class="feishu-picker-quiet feishu-picker-enter" data-picker="child" data-index="${index}" ${locked}>${label}<i data-lucide="chevron-right" class="feishu-picker-chevron"></i></button></li>`;
    }
    const body = item.url && !added
      ? `<label class="feishu-picker-choice"><input class="visually-hidden" type="radio" name="feishu-selection" value="${index}" ${selected ? "checked" : ""} ${locked} />${label}<span class="feishu-picker-tick" aria-hidden="true"><i data-lucide="check"></i></span></label>`
      : `<span class="feishu-picker-choice is-added">${label}${added ? '<small>已添加</small>' : ""}</span>`;
    const expand = item.children ? `<button type="button" class="feishu-picker-quiet feishu-picker-expand" data-picker="child" data-index="${index}" aria-label="浏览 ${title} 的子页面" ${locked}><i data-lucide="chevron-right"></i></button>` : "";
    return `<li class="feishu-picker-row" ${selected ? 'data-selected="true"' : ""}>${body}${expand}</li>`;
  }).join("");
  const empty = !rows && !view.loading && !view.error;
  const result = view.error
    ? `<div class="feishu-picker-state"><i data-lucide="circle-alert"></i><strong>无法读取列表</strong><p>${escapeText(view.error)}</p><button type="button" class="secondary-button" data-picker="${view.permissionMissing ? "reauthorize" : "retry"}">${view.permissionMissing ? "重新授权" : "重试"}</button></div>`
    : view.loading ? '<div class="feishu-picker-state" role="status"><i data-lucide="loader-circle"></i><p>正在读取飞书内容…</p></div>'
    : empty ? `<div class="feishu-picker-state"><i data-lucide="folder-open"></i><strong>${view.next ? "这一页没有可添加的内容" : "这里还没有可添加的文档"}</strong><p>${view.next ? "继续加载，查看其余内容。" : "可以切换左侧位置，或粘贴文档链接。"}</p></div>` : "";
  return `${rows ? `<fieldset class="feishu-picker-fieldset"><legend class="visually-hidden">选择要添加的来源</legend><ul class="feishu-picker-items">${rows}</ul></fieldset>` : ""}
    ${result}${view.next && !view.loading && !view.error ? '<button type="button" class="feishu-picker-quiet feishu-picker-more" data-picker="more">加载更多</button>' : ""}`;
}
