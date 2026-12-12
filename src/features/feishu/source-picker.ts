import type { FeishuBrowseItem, addFeishuSource, browseFeishuSources } from "../../bridge/sources";
import type { Source } from "../../contracts";
import { createFeishuAuthorization, escapeText, feishuAuthorizationMessage, handleFeishuSetupAction, renderFeishuCredentials, type FeishuAuthorizationApi } from "./authorization";
import { locations, renderBreadcrumbs, renderBrowser, renderLocationList, sourceKey, type BrowserView } from "./browser";
import "./source-picker.css";

export type SourcePickerApi = FeishuAuthorizationApi & {
  addFeishuSource?: typeof addFeishuSource;
  browseFeishuSources?: typeof browseFeishuSources;
};

const selectionForm = "feishu-picker-selection";
const authorizationForm = "feishu-picker-authorization";

export function openFeishuSourcePicker(options: {
  host: HTMLElement;
  api: SourcePickerApi;
  alreadyAdded: () => Source[];
  onAdded: (source: Source) => void;
  onClosed: () => void;
  isActive: () => boolean;
  hydrate: () => void;
}): void {
  const { host, api, alreadyAdded, onAdded, onClosed, isActive, hydrate } = options;
  if (host.querySelector("[data-feishu-picker]")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "feishu-picker";
  dialog.dataset.feishuPicker = "";
  dialog.setAttribute("aria-labelledby", "feishu-picker-title");
  dialog.innerHTML = `<header class="feishu-picker-header">
    <span class="feishu-picker-mark"><i data-lucide="files"></i></span>
    <div><h2 id="feishu-picker-title">添加飞书来源</h2><p>选择要同步的文档或知识库页面</p></div>
    <button type="button" class="feishu-picker-quiet feishu-picker-close" data-picker="close" aria-label="关闭"><i data-lucide="x"></i></button>
  </header><div data-picker-body></div>`;
  host.append(dialog);
  const body = dialog.querySelector<HTMLElement>("[data-picker-body]")!;
  const active = () => dialog.isConnected && dialog.open && isActive();
  const view: BrowserView = {
    trail: [locations[0]], items: [], next: null, loading: false, permissionMissing: false,
    alreadyAdded: (url) => alreadyAdded().some((source) => source.type !== "local_directory" && sourceKey(source.path) === sourceKey(url)),
  };
  let mode: "browse" | "link" | "authorize" = api.browseFeishuSources ? "browse" : "link";
  let requested = 0;
  let loaded = false;
  let saving = false;
  let message = "";
  let link = "";
  let name = "";

  function updateSelection(item?: FeishuBrowseItem): void {
    view.selected = item?.url ?? undefined;
    dialog.querySelectorAll<HTMLElement>(".feishu-picker-row").forEach((row) => {
      if (row.querySelector<HTMLInputElement>("input")?.checked) row.dataset.selected = "true";
      else delete row.dataset.selected;
    });
    const summary = dialog.querySelector<HTMLElement>("[data-picker-summary]");
    if (summary) summary.textContent = item?.title ?? "尚未选择来源";
    const submit = dialog.querySelector<HTMLButtonElement>(`#${selectionForm} button[type="submit"]`);
    if (submit) submit.disabled = saving || !view.selected;
  }

  function render(focus?: string, keepScroll = false): void {
    if (!active()) return;
    const previous = dialog.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const scroll = keepScroll ? body.querySelector<HTMLElement>("[data-picker-scroll]")?.scrollTop ?? 0 : 0;
    const auth = authorization.view();
    const ready = auth.status?.connected && !auth.status.pending && !auth.checking && !auth.starting && mode !== "authorize";
    const waiting = auth.checking || auth.starting || !!auth.status?.pending;
    const selected = view.items.find((item) => item.url === view.selected);
    const status = message || feishuAuthorizationMessage(auth);
    const statusLine = status ? `<p class="feishu-picker-message" role="status" tabindex="-1">${escapeText(status)}</p>` : "";
    const footer = (text: string, submit: string, disabled: boolean) => `<footer class="feishu-picker-footer">
      <span data-picker-summary>${escapeText(text)}</span>${statusLine}
      <button type="button" class="secondary-button" data-picker="close">取消</button>
      <button type="submit" class="task-primary-button" ${disabled ? "disabled" : ""}>${submit}</button>
    </footer>`;
    if (ready) {
      body.innerHTML = `<form id="${selectionForm}" method="post" class="feishu-picker-form">
        <div class="feishu-picker-layout">
          ${renderLocationList(view, saving)}
          <section class="feishu-picker-main" aria-label="选择来源">
            <div class="feishu-picker-toolbar">
              ${mode === "link" ? '<strong>粘贴飞书链接</strong>' : renderBreadcrumbs(view.trail, saving)}
              ${api.browseFeishuSources ? `<button type="button" class="feishu-picker-quiet feishu-picker-link" data-picker="toggle-link" ${saving ? "disabled" : ""}><i data-lucide="${mode === "link" ? "files" : "link"}"></i>${mode === "link" ? "浏览内容" : "粘贴链接"}</button>` : ""}
            </div>
            <div class="feishu-picker-content" data-picker-scroll tabindex="0" aria-label="${mode === "link" ? "飞书链接表单" : "飞书内容列表"}">
              ${mode === "browse" ? renderBrowser(view, saving) : `<div class="feishu-picker-link-fields">
                <label>飞书链接<input name="url" type="url" required autocomplete="off" value="${escapeText(link)}" placeholder="https://你的组织.feishu.cn/docx/…" /></label>
                <label>显示名称（可选）<input name="name" value="${escapeText(name)}" placeholder="默认使用文档标题" /></label>
              </div>`}
            </div>
          </section>
        </div>
        ${footer(mode === "browse" ? selected?.title ?? "尚未选择来源" : "", saving ? "正在添加…" : "添加来源", saving || (mode === "browse" && !selected))}
      </form>`;
    } else if (waiting) {
      body.innerHTML = `<div class="feishu-picker-state feishu-picker-auth-state" role="status"><i data-lucide="loader-circle"></i><strong>${escapeText(status || "正在检查飞书授权…")}</strong><button type="button" class="secondary-button" data-picker="close">关闭</button></div>`;
    } else {
      body.innerHTML = `<form id="${authorizationForm}" method="post" class="feishu-picker-form">
        <div class="feishu-picker-auth-content" data-picker-scroll>${renderFeishuCredentials("picker-feishu", auth.status, false, view.trail[0].location.kind === "drive")}</div>
        ${footer("飞书授权", "打开浏览器授权", false)}
      </form>`;
    }
    hydrate();
    const content = body.querySelector<HTMLElement>("[data-picker-scroll]");
    if (content) content.scrollTop = scroll;
    const nextFocus = focus ? body.querySelector<HTMLElement>(focus) : null;
    (nextFocus ?? (previous && !previous.isConnected ? content : null))?.focus({ preventScroll: true });
  }

  async function browse(append = false, focus?: string): Promise<void> {
    if (!active() || !api.browseFeishuSources) return;
    const request = ++requested;
    const cursor = append ? view.next ?? undefined : undefined;
    const location = view.trail.at(-1)!.location;
    if (!append) {
      view.items = [];
      view.next = null;
      view.selected = undefined;
    }
    loaded = true;
    view.loading = true;
    view.error = undefined;
    view.permissionMissing = false;
    message = "";
    render(focus, append);
    try {
      const page = await api.browseFeishuSources(location, cursor);
      if (!active() || request !== requested) return;
      const seen = new Set(view.items.map((item) => item.id));
      for (const item of page.items) {
        if (!seen.has(item.id)) { view.items.push(item); seen.add(item.id); }
      }
      view.next = page.next;
    } catch (error) {
      if (!active() || request !== requested) return;
      view.permissionMissing = location.kind === "drive" && typeof error === "object" && error !== null && "code" in error && error.code === "feishu_permission_missing";
      view.error = view.permissionMissing ? "请在飞书开放平台导入更新的权限清单并发布应用，再授权浏览云空间。" : errorText(error, "无法读取飞书列表，请重试。");
    } finally {
      if (active() && request === requested) {
        view.loading = false;
        const place = body.querySelector<HTMLElement>('[data-picker="place"][aria-current="true"]');
        render(document.activeElement === place ? '[data-picker="place"][aria-current="true"]' : undefined, append);
      }
    }
  }

  const authorization = createFeishuAuthorization(api, (completed) => {
    const auth = authorization.view();
    if (completed) { mode = api.browseFeishuSources ? "browse" : "link"; loaded = false; }
    if (auth.status?.connected && !auth.status.pending && !auth.checking && !auth.starting && mode === "browse" && !loaded) {
      void browse(false, '[data-picker="place"][aria-current="true"]');
    } else render();
  }, active);

  dialog.addEventListener("close", () => {
    authorization.stop();
    requested += 1;
    dialog.remove();
    if (isActive()) onClosed();
  }, { once: true });
  dialog.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLElement>("[data-picker], [data-action]");
    if (!button || !active() || handleFeishuSetupAction(button)) return;
    const action = button.dataset.picker;
    const index = Number(button.dataset.index);
    if (action === "close") { dialog.close(); return; }
    if (saving) return;
    if (action === "place" && locations[index]) {
      if (view.trail[0].location.kind === locations[index].location.kind && view.trail.length === 1 && !view.error && mode === "browse") return;
      mode = "browse";
      view.trail = [locations[index]];
      void browse(false, '[data-picker="place"][aria-current="true"]');
    } else if (action === "crumb" && view.trail[index]) {
      view.trail = view.trail.slice(0, index + 1);
      void browse(false, "[data-picker-scroll]");
    } else if (action === "child" && view.items[index]?.children) {
      const item = view.items[index];
      view.trail.push({ title: item.title || "未命名", location: item.children! });
      void browse(false, "[data-picker-scroll]");
    } else if (action === "more" || action === "retry") {
      void browse(!!view.next, "[data-picker-scroll]");
    } else if (action === "toggle-link") {
      mode = mode === "link" ? "browse" : "link";
      message = "";
      if (mode === "browse" && !loaded) void browse();
      else render(mode === "link" ? '[name="url"]' : '[data-picker="toggle-link"]');
    } else if (action === "reauthorize") {
      mode = "authorize";
      requested += 1;
      render("#picker-feishu-client-id");
    }
  });
  dialog.addEventListener("input", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.form?.id !== selectionForm) return;
    if (input.name === "url") link = input.value;
    if (input.name === "name") name = input.value;
  });
  dialog.addEventListener("change", (event) => {
    const input = event.target;
    if (input instanceof HTMLInputElement && input.name === "feishu-selection") updateSelection(view.items[Number(input.value)]);
  });
  dialog.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!active() || saving || !(event.target instanceof HTMLFormElement)) return;
    const data = new FormData(event.target);
    if (event.target.id === authorizationForm) { void authorization.start(data); return; }
    const url = mode === "link" ? String(data.get("url") ?? "").trim() : view.selected;
    if (!url || !api.addFeishuSource) return;
    saving = true;
    message = "";
    render();
    void api.addFeishuSource(url, mode === "link" ? String(data.get("name") ?? "").trim() || undefined : undefined)
      .then((source) => {
        if (!isActive()) return;
        if (dialog.open) dialog.close();
        onAdded(source);
      })
      .catch((error) => {
        if (!active()) return;
        saving = false;
        message = errorText(error, "无法添加飞书来源。");
        render('[role="status"]');
      });
  });

  dialog.showModal();
  hydrate();
  if (api.feishuAuthorizationStatus) authorization.refresh();
  else render();
}

function errorText(error: unknown, fallback: string): string {
  return typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" && error.message.trim()
    ? error.message : fallback;
}
