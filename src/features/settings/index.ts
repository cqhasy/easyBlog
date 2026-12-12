import { feishuAuthorizationStatus, startFeishuAuthorization } from "../../bridge/sources";
import { createFeishuAuthorization, escapeText, feishuAuthorizationMessage, handleFeishuSetupAction, renderFeishuCredentials, type FeishuAuthorizationApi, type FeishuAuthorizationView } from "../feishu/authorization";

type FeishuSettings = FeishuAuthorizationView & { expanded: boolean };

export function renderSettings(feishu: FeishuSettings = { checking: true, starting: false, expanded: false }): string {
  const pending = feishu.starting || feishu.status?.pending;
  const expanded = feishu.expanded || !!pending;
  const status = pending ? "等待授权" : feishu.checking ? "正在检查…" : feishu.error && !feishu.status
    ? "授权状态不可用" : feishu.status?.connected ? "已授权" : "未授权";
  const action = expanded ? "收起" : feishu.status?.connected ? "重新授权飞书" : "配置飞书";
  const message = feishuAuthorizationMessage(feishu);
  return `<section class="settings-page" aria-labelledby="settings-title">
    <header>
      <p class="eyebrow">应用设置</p>
      <h1 id="settings-title">设置</h1>
    </header>
    <dl class="settings-rows">
      <div><dt>应用版本</dt><dd>EasyBlog 0.1.0</dd></div>
      <div><dt>检测方式</dt><dd>手动检查</dd></div>
      <div><dt>外观</dt><dd>跟随系统</dd></div>
      <div><dt>诊断</dt><dd>诊断暂不可用</dd></div>
      <div><dt>飞书</dt><dd class="settings-feishu-summary"><span role="status">${status}</span><button type="button" class="secondary-button" data-action="toggle-feishu-settings" aria-controls="settings-feishu" aria-expanded="${expanded}" ${pending ? "disabled" : ""}>${action}</button></dd></div>
    </dl>
    <section id="settings-feishu" aria-labelledby="settings-feishu-title" ${expanded ? "" : "hidden"}>
      <form id="settings-feishu-form" method="post" aria-labelledby="settings-feishu-title" class="settings-feishu-form">
        <h2 id="settings-feishu-title">飞书授权</h2>
        ${expanded && !pending ? renderFeishuCredentials("settings-feishu", feishu.status, feishu.checking) : ""}
        ${message && expanded ? `<p class="resource-message" role="status">${escapeText(message)}</p>` : ""}
        ${expanded && !pending ? `<button type="submit" class="task-primary-button" ${feishu.checking ? "disabled" : ""}>打开浏览器授权</button>` : ""}
      </form>
    </section>
    ${!expanded && message ? `<p class="resource-message" role="status">${escapeText(message)}</p>` : ""}
  </section>`;
}

export function mountSettings(
  root: HTMLElement,
  isActive: () => boolean = () => true,
  api: FeishuAuthorizationApi = { feishuAuthorizationStatus, startFeishuAuthorization },
): void {
  let expanded = false;
  const render = () => {
    if (isActive()) root.innerHTML = renderSettings({ ...authorization.view(), expanded });
  };
  const focus = (selector: string) => root.querySelector<HTMLElement>(selector)?.focus();
  const authorization = createFeishuAuthorization(api, (completed) => {
    if (completed) expanded = false;
    render();
    if (completed) focus('[data-action="toggle-feishu-settings"]');
  }, isActive);

  root.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-action]");
    if (!isActive() || !target || handleFeishuSetupAction(target)) return;
    if (target.dataset.action !== "toggle-feishu-settings") return;
    expanded = !expanded;
    render();
    focus(expanded && !authorization.view().checking ? "#settings-feishu-client-id" : '[data-action="toggle-feishu-settings"]');
  });
  root.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.id !== "settings-feishu-form") return;
    event.preventDefault();
    if (isActive()) void authorization.start(new FormData(form));
  });
  render();
  authorization.refresh();
}
