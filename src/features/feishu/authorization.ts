import { openFeishuDeveloperConsole, type FeishuAuthorization } from "../../bridge/sources";

export type FeishuAuthorizationApi = {
  feishuAuthorizationStatus?: () => Promise<FeishuAuthorization>;
  startFeishuAuthorization?: (clientId: string, clientSecret: string, browseDrive?: boolean) => Promise<void>;
};

export type FeishuAuthorizationView = {
  status?: FeishuAuthorization;
  checking: boolean;
  starting: boolean;
  error?: string;
};

export function renderFeishuCredentials(id: string, status?: FeishuAuthorization, disabled = false, browseDrive = false): string {
  const scopes = status?.scopes?.split(" ") ?? ["offline_access", "docx:document:readonly", "docs:document.media:download", "wiki:wiki:readonly", "space:document:retrieve"];
  const permissions = JSON.stringify({ scopes: { tenant: [], user: scopes } }, null, 2);
  const redirect = status?.redirect_uri ?? "http://localhost:8765/callback";
  return `<section class="feishu-setup" data-feishu-setup aria-label="飞书应用配置">
    <button type="button" class="secondary-button" data-action="open-feishu-console">打开飞书开放平台</button>
    <ol>
      <li>在开发者后台点击「创建企业自建应用」。</li>
      <li>点击下方「复制权限清单」，粘贴到「权限管理 → 批量导入/导出权限 → 导入」，确认后发布应用版本。</li>
      <li>在「安全设置 → 重定向 URL」添加下面的回调地址。</li>
    </ol>
    <div class="feishu-setup-permissions">
      <button type="button" class="secondary-button" data-action="copy-feishu-permissions">复制权限清单</button>
      <details><summary>查看权限 JSON</summary><pre><code data-feishu-permissions>${escapeText(permissions)}</code></pre></details>
    </div>
    <div class="feishu-setup-address"><code data-feishu-redirect>${escapeText(redirect)}</code><button type="button" class="secondary-button" data-action="copy-feishu-redirect">复制回调地址</button></div>
    <p class="resource-message" role="status" data-feishu-setup-status></p>
    <p class="resource-message">配置完成后，从「凭证与基础信息」复制 App ID 和 App Secret，填到下方。</p>
  </section>
    <div class="resource-dialog-field"><label for="${id}-client-id">App ID</label><input id="${id}-client-id" name="client-id" required autocomplete="off" autocapitalize="none" spellcheck="false" ${disabled ? "disabled" : ""} /></div>
    <div class="resource-dialog-field"><label for="${id}-client-secret">App Secret</label><input id="${id}-client-secret" name="client-secret" type="password" required autocomplete="off" ${disabled ? "disabled" : ""} /></div>
    <label class="feishu-option"><input type="checkbox" name="browse-drive" ${browseDrive ? "checked" : ""} ${disabled ? "disabled" : ""} /> 同时授权浏览云空间文件夹</label>`;
}

export function handleFeishuSetupAction(target: HTMLElement): boolean {
  const action = target.dataset.action;
  if (action !== "open-feishu-console" && action !== "copy-feishu-redirect" && action !== "copy-feishu-permissions") return false;
  const setup = target.closest<HTMLElement>("[data-feishu-setup]");
  if (!setup) return false;
  const status = setup.querySelector<HTMLElement>("[data-feishu-setup-status]");
  const report = (message: string) => { if (status) status.textContent = message; };
  if (action === "open-feishu-console") {
    void openFeishuDeveloperConsole().catch((error) => report(authorizationError(error, "无法打开系统浏览器，请手动访问 open.feishu.cn/app。")));
  } else {
    const permissions = action === "copy-feishu-permissions";
    const text = setup.querySelector(permissions ? "[data-feishu-permissions]" : "[data-feishu-redirect]")?.textContent;
    if (!text) return true;
    void copySetupText(text, permissions ? "权限清单" : "回调地址", report);
  }
  return true;
}

async function copySetupText(text: string, label: string, report: (message: string) => void): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    report(`已复制${label}。`);
  } catch {
    report(`无法访问剪贴板，请手动复制${label}。`);
  }
}

export function feishuAuthorizationMessage(view: FeishuAuthorizationView): string {
  if (view.starting) return "正在打开系统浏览器…";
  if (view.status?.pending) return "请在系统浏览器中完成飞书授权，然后返回 easyBlog。";
  return view.error || view.status?.error || "";
}

export function createFeishuAuthorization(
  api: FeishuAuthorizationApi,
  onChange: (completed: boolean) => void,
  isActive: () => boolean,
) {
  let view: FeishuAuthorizationView = { checking: false, starting: false };
  let generation = 0;

  const current = (request: number) => isActive() && generation === request;
  const update = (next: FeishuAuthorizationView, completed = false) => {
    view = next;
    onChange(completed);
  };
  const read = async (request: number) => {
    if (!current(request) || !api.feishuAuthorizationStatus) return;
    try {
      const status = await api.feishuAuthorizationStatus();
      if (!current(request)) return;
      const completed = !!(view.status?.pending && !status.pending && status.connected && !status.error);
      if (view.checking || view.error || !view.status || view.status.pending !== status.pending
        || view.status.connected !== status.connected || view.status.error !== status.error) {
        update({ status, checking: false, starting: false }, completed);
      }
      if (status.pending) setTimeout(() => void read(request), 1000);
    } catch (error) {
      if (current(request)) update({ checking: false, starting: false, error: authorizationError(error, "无法检查飞书授权状态") });
    }
  };

  return {
    view: () => view,
    refresh: () => {
      if (!api.feishuAuthorizationStatus) return;
      const request = ++generation;
      update({ ...view, checking: true, starting: false, error: undefined });
      void read(request);
    },
    start: async (data: FormData) => {
      if (!api.startFeishuAuthorization || view.starting || view.checking || view.status?.pending) return;
      const request = ++generation;
      update({ ...view, starting: true, error: undefined });
      try {
        const credentials = [String(data.get("client-id") ?? ""), String(data.get("client-secret") ?? "")] as const;
        if (data.has("browse-drive")) await api.startFeishuAuthorization(...credentials, true);
        else await api.startFeishuAuthorization(...credentials);
        if (!current(request)) return;
        update({ checking: false, starting: false, status: { ...view.status, connected: view.status?.connected ?? false, pending: true, error: null } });
        await read(request);
      } catch (error) {
        if (current(request)) update({ ...view, starting: false, error: authorizationError(error, "无法发起飞书授权") });
      }
    },
    stop: () => { generation += 1; },
  };
}

function authorizationError(error: unknown, fallback: string): string {
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" && error.message.trim()) return error.message;
  return fallback;
}

export function escapeText(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);
}
