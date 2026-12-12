import { githubAuthorizationStatus, githubLoginStatus, startGithubLogin } from "../bridge/targets";
import { listChanges, scanScope } from "../bridge/changes";
import { listScopes } from "../bridge/sources";
import type { GithubAuthorization, GithubLoginProgress } from "../contracts";
import { renderAccount } from "../features/account";
import { renderInkIllustration } from "./ink";
import { mountDashboard } from "../features/dashboard";
import { mountChanges } from "../features/changes";
import { mountChangeReview } from "../features/changes/review";
import { mountHistory } from "../features/history";
import { mountSettings } from "../features/settings";
import { mountSources } from "../features/sources";
import { mountSourceEditor, mountTargetEditor } from "../features/sources/editor";
import { hydrateIcons } from "./icons";
import { reduceStartupState, type StartupState } from "./startup-state";
import { renderAppShell } from "./shell";
import {
  createViewState,
  resolveSidebarMode,
  type ShellPage,
} from "./view-state";
import type { ScopeId } from "../contracts";
import "../styles.css";

export type AppDependencies = {
  githubAuthorizationStatus: typeof githubAuthorizationStatus;
  startGithubLogin: typeof startGithubLogin;
  githubLoginStatus?: typeof githubLoginStatus;
};

export type AppController = {
  start: () => Promise<void>;
  authorize: () => Promise<void>;
  confirmAuthorization: () => Promise<void>;
  revalidateAuthorization: () => Promise<void>;
  navigate: (page: ShellPage) => void;
  toggleSidebar: () => void;
  setViewportWidth: (viewportWidth: number) => void;
  dispose: () => void;
};

const browserAuthorizationPollIntervalMs = 2_000;
const startupBrand = `<div class="startup-brand"><img class="easyblog-mark" src="/easyblog-mark.png" alt="" /><span>EasyBlog</span></div>${renderInkIllustration("publish")}`;

function renderStartupSurface(state: StartupState): string {
  if (state.kind === "checking") {
    return `<main class="startup-screen" data-startup-state="checking"><section>${startupBrand}<h1>正在检查 GitHub 授权</h1><p>EasyBlog 需要连接 GitHub 后才能继续使用。</p></section></main>`;
  }
  if (state.kind === "authorizing") {
    return `<main class="startup-screen" data-startup-state="authorizing"><section>${startupBrand}<h1>正在打开 GitHub 授权</h1><p>请稍候，EasyBlog 正在唤起默认浏览器。</p></section></main>`;
  }
  if (state.kind === "awaiting-browser-authorization") {
    return `<main class="startup-screen" data-startup-state="awaiting-browser-authorization"><section>${startupBrand}<h1>在 GitHub 中确认授权</h1><p>默认浏览器已打开 GitHub 授权页面。输入下面的一次性验证码后，完成确认并回到这里。</p><div class="device-code"><code>${state.deviceCode}</code><button type="button" class="icon-button" data-action="copy-device-code" title="复制验证码" aria-label="复制验证码"><i data-lucide="copy"></i></button></div><div class="startup-actions"><button type="button" data-action="confirm-authorization">我已完成授权</button><button type="button" class="secondary-button" data-action="authorize-github">重新打开授权页</button></div></section></main>`;
  }
  if (state.kind === "error") {
    return `<main class="startup-screen" data-startup-state="error"><section>${startupBrand}<h1>需要 GitHub 授权</h1><p>${state.message}</p><button type="button" data-action="retry-authorization">重新检查授权</button></section></main>`;
  }
  if (state.kind !== "authorization-required") return "";

  const message = state.message
    ?? (state.reason === "missing-cli"
      ? "请先安装 GitHub CLI 后再继续。"
      : state.reason === "unavailable"
        ? "GitHub 授权暂时不可用，请稍后重试。"
        : "EasyBlog 需要连接 GitHub 后才能继续使用。");
  return `<main class="startup-screen" data-startup-state="authorization-required"><section>${startupBrand}<h1>需要 GitHub 授权</h1><p>${message}</p><button type="button" data-action="authorize-github">继续使用 GitHub</button></section></main>`;
}

export function createAppController(
  root: HTMLElement,
  dependencies: AppDependencies,
  initialViewportWidth: number,
): AppController {
  const viewState = createViewState({ page: "dashboard" });
  let authorization: GithubAuthorization = { state: "unavailable", login: null };
  let startupState: StartupState = { kind: "checking" };
  let viewportWidth = initialViewportWidth;
  let authorizationGeneration = 0;
  let activeLoginGeneration: number | undefined;
  let sourcesResourceId: string | undefined;
  let pageGeneration = 0;
  let mountedPage: string | undefined;
  let disposeReview: (() => void) | undefined;
  const dashboardCheckedAtByScope = new Map<ScopeId, string>();
  let browserAuthorizationPoll: ReturnType<typeof setInterval> | undefined;
  let browserAuthorizationCheckInFlight = false;
  const checkGithubLoginStatus = dependencies.githubLoginStatus ?? (async (): Promise<GithubLoginProgress> => {
    const currentAuthorization = await dependencies.githubAuthorizationStatus();
    return { state: currentAuthorization.state === "ready" ? "ready" : "pending" };
  });

  const renderCurrentPage = () => {
    const content = root.querySelector<HTMLElement>("[data-app-content]");
    if (!content) return;
    const view = viewState.current();
    const currentPageGeneration = ++pageGeneration;
    const isCurrentPage = () => currentPageGeneration === pageGeneration;
    if (view.page === "dashboard") {
      mountDashboard(content, {
        listScopes,
        listChanges,
        scanScope,
      }, {
        openChanges: (scopeId) => {
          if (!isCurrentPage()) return;
          viewState.navigate({ page: "changes", scopeId });
          render();
        },
        openSources: () => {
          if (!isCurrentPage()) return;
          viewState.navigate({ page: "sources" });
          render();
        },
      }, hydrateIcons, dashboardCheckedAtByScope);
      return;
    }
    if (view.page === "changes") {
      mountChanges(content, undefined, {
        openReview: (context) => {
          if (!isCurrentPage()) return;
          viewState.navigate({ page: "review", ...context });
          render();
        },
        openSources: () => {
          if (!isCurrentPage()) return;
          viewState.navigate({ page: "sources" });
          render();
        },
        backToDashboard: () => {
          if (!isCurrentPage()) return;
          viewState.navigate({ page: "dashboard" });
          render();
        },
      }, { scopeId: view.scopeId, selectedChangeIds: view.selectedChangeIds }, hydrateIcons);
      return;
    }
    if (view.page === "review") {
      const review = mountChangeReview(content, undefined, view, {
        backToChanges: (context) => {
          if (!isCurrentPage()) return;
          viewState.navigate({ page: "changes", ...context });
          render();
        },
        openSources: () => {
          if (!isCurrentPage()) return;
          viewState.navigate({ page: "sources" });
          render();
        },
      }, hydrateIcons);
      disposeReview = review.dispose;
      return;
    }
    if (view.page === "history") {
      mountHistory(content, undefined, hydrateIcons);
      return;
    }
    if (view.page === "sources") {
      mountSources(content, undefined, {
        openSourceEditor: (sourceId, scopeId) => {
          if (!isCurrentPage()) return;
          sourcesResourceId = sourceId;
          viewState.navigate({ page: "source-editor", sourceId, scopeId });
          render();
        },
        openTargetEditor: (targetId) => {
          if (!isCurrentPage()) return;
          sourcesResourceId = targetId;
          viewState.navigate({ page: "target-editor", targetId });
          render();
        },
      }, sourcesResourceId, isCurrentPage, hydrateIcons);
      return;
    }
    if (view.page === "source-editor") {
      mountSourceEditor(content, undefined, view.sourceId, view.scopeId, {
        backToSources: (resourceId) => {
          if (!isCurrentPage()) return;
          sourcesResourceId = resourceId;
          viewState.navigate({ page: "sources" });
          render();
        },
      }, isCurrentPage, hydrateIcons);
      return;
    }
    if (view.page === "target-editor") {
      mountTargetEditor(content, undefined, view.targetId, {
        backToSources: (resourceId) => {
          if (!isCurrentPage()) return;
          sourcesResourceId = resourceId;
          viewState.navigate({ page: "sources" });
          render();
        },
      }, isCurrentPage, hydrateIcons);
      return;
    }
    if (view.page === "settings") {
      mountSettings(content, isCurrentPage);
      return;
    }
    content.innerHTML = renderAccount(authorization, startupState.kind === "authorizing");
  };

  const render = () => {
    if (startupState.kind !== "ready") {
      pageGeneration += 1;
      disposeReview?.();
      disposeReview = undefined;
      mountedPage = undefined;
      root.innerHTML = renderStartupSurface(startupState);
      return;
    }
    const nextView = viewState.current();
    if (mountedPage === "review" && nextView.page !== "review") {
      disposeReview?.();
      disposeReview = undefined;
    }
    root.innerHTML = renderAppShell(
      nextView,
      resolveSidebarMode(viewState.sidebarPreference(), viewportWidth),
    );
    hydrateIcons();
    renderCurrentPage();
    mountedPage = nextView.page;
  };

  const updateSidebarMode = () => {
    const shell = root.querySelector<HTMLElement>(".app-shell");
    const toggle = root.querySelector<HTMLElement>('[data-action="toggle-sidebar"]');
    if (!shell || !toggle) {
      render();
      return;
    }
    const sidebarMode = resolveSidebarMode(viewState.sidebarPreference(), viewportWidth);
    const expanded = sidebarMode === "expanded";
    shell.setAttribute("data-sidebar-mode", sidebarMode);
    toggle.setAttribute("aria-label", expanded ? "Collapse sidebar" : "Expand sidebar");
    toggle.setAttribute("title", expanded ? "Collapse sidebar" : "Expand sidebar");
    toggle.innerHTML = `<i data-lucide="${expanded ? "panel-left-close" : "panel-left-open"}"></i>`;
    hydrateIcons();
  };

  const clearBrowserAuthorizationPolling = () => {
    if (browserAuthorizationPoll !== undefined) {
      clearInterval(browserAuthorizationPoll);
      browserAuthorizationPoll = undefined;
    }
  };

  const transition = (event: Parameters<typeof reduceStartupState>[1]) => {
    startupState = reduceStartupState(startupState, event);
    if (startupState.kind !== "awaiting-browser-authorization") {
      clearBrowserAuthorizationPolling();
    }
    render();
  };

  const checkAuthorization = async (
    generation: number,
    options: {
      preserveReadyShell?: boolean;
      preserveBrowserHandoff?: boolean;
    } = {},
  ): Promise<void> => {
    const keepReadyShell = options.preserveReadyShell && startupState.kind === "ready";
    const keepBrowserHandoff = options.preserveBrowserHandoff
      && startupState.kind === "awaiting-browser-authorization";
    if (!keepReadyShell && !keepBrowserHandoff) transition({ type: "begin-check" });
    try {
      const nextAuthorization = await dependencies.githubAuthorizationStatus();
      if (generation !== authorizationGeneration) return;
      authorization = nextAuthorization;
      if (keepReadyShell && authorization.state === "ready") {
        if (viewState.current().page === "account") renderCurrentPage();
        return;
      }
      if (keepBrowserHandoff && authorization.state !== "ready") {
        return;
      }
      transition({ type: "authorization-checked", authorization });
    } catch {
      if (generation !== authorizationGeneration) return;
      transition({
        type: "check-failed",
        message: "暂时无法确认 GitHub 授权状态，请重试。",
      });
    }
  };

  const checkBrowserAuthorization = async (generation: number): Promise<void> => {
    if (
      browserAuthorizationCheckInFlight
      || generation !== authorizationGeneration
      || startupState.kind !== "awaiting-browser-authorization"
    ) {
      return;
    }
    browserAuthorizationCheckInFlight = true;
    try {
      const login = await checkGithubLoginStatus();
      if (generation !== authorizationGeneration) return;
      if (login.state === "pending") return;
      if (login.state === "failed") {
        transition({
          type: "login-failed",
          message: "GitHub 授权未完成，请重新发起授权。",
        });
        return;
      }
      await checkAuthorization(generation);
    } catch {
      if (generation !== authorizationGeneration) return;
      transition({
        type: "login-failed",
        message: "暂时无法确认 GitHub 授权状态，请重试。",
      });
    } finally {
      browserAuthorizationCheckInFlight = false;
    }
  };

  const startBrowserAuthorizationPolling = (generation: number) => {
    clearBrowserAuthorizationPolling();
    browserAuthorizationPoll = setInterval(() => {
      if (
        generation !== authorizationGeneration
        || startupState.kind !== "awaiting-browser-authorization"
      ) {
        clearBrowserAuthorizationPolling();
        return;
      }
      void checkBrowserAuthorization(generation);
    }, browserAuthorizationPollIntervalMs);
  };

  const controller: AppController = {
    start: async () => {
      transition({ type: "begin-check" });
      await controller.revalidateAuthorization();
    },
    authorize: async () => {
      if (activeLoginGeneration !== undefined) return;
      const generation = ++authorizationGeneration;
      activeLoginGeneration = generation;
      clearBrowserAuthorizationPolling();
      transition({ type: "begin-login" });
      try {
        const launch = await dependencies.startGithubLogin();
        if (generation !== authorizationGeneration) return;
        transition({ type: "login-started", deviceCode: launch.device_code });
        startBrowserAuthorizationPolling(generation);
      } catch {
        if (generation !== authorizationGeneration) return;
        transition({
          type: "login-failed",
          message: "无法打开 GitHub 授权，请重试。",
        });
      } finally {
        if (activeLoginGeneration === generation) {
          activeLoginGeneration = undefined;
        }
      }
    },
    confirmAuthorization: async () => {
      if (activeLoginGeneration !== undefined) return;
      if (startupState.kind !== "awaiting-browser-authorization") {
        await controller.revalidateAuthorization();
        return;
      }
      await checkBrowserAuthorization(authorizationGeneration);
    },
    revalidateAuthorization: async () => {
      if (activeLoginGeneration !== undefined) return;
      if (startupState.kind === "awaiting-browser-authorization") {
        await controller.confirmAuthorization();
        return;
      }
      const generation = ++authorizationGeneration;
      await checkAuthorization(generation, { preserveReadyShell: startupState.kind === "ready" });
    },
    navigate: (page) => {
      viewState.navigate({ page });
      render();
    },
    toggleSidebar: () => {
      const currentMode = resolveSidebarMode(
        viewState.sidebarPreference(),
        viewportWidth,
      );
      viewState.setSidebarPreference(
        currentMode === "expanded" ? "collapsed" : "expanded",
      );
      if (startupState.kind === "ready") updateSidebarMode();
      else render();
    },
    setViewportWidth: (nextViewportWidth) => {
      viewportWidth = nextViewportWidth;
      if (startupState.kind === "ready") updateSidebarMode();
      else render();
    },
    dispose: () => {
      authorizationGeneration += 1;
      activeLoginGeneration = undefined;
      clearBrowserAuthorizationPolling();
      pageGeneration += 1;
      disposeReview?.();
      disposeReview = undefined;
    },
  };

  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const action = target.closest<HTMLElement>("[data-action]")?.dataset.action;
    if (action === "toggle-sidebar") {
      controller.toggleSidebar();
      return;
    }
    if (action === "authorize-github" || action === "reauthorize") {
      void controller.authorize();
      return;
    }
    if (action === "confirm-authorization") {
      void controller.confirmAuthorization();
      return;
    }
    if (action === "copy-device-code" && startupState.kind === "awaiting-browser-authorization") {
      void navigator.clipboard?.writeText(startupState.deviceCode);
      return;
    }
    if (action === "retry-authorization") {
      void controller.revalidateAuthorization();
      return;
    }
    const page = target.closest<HTMLElement>("[data-page]")?.dataset.page;
    if (page === "dashboard" || page === "history" || page === "sources" || page === "settings" || page === "account") {
      controller.navigate(page);
    }
  });

  return controller;
}

export function bootstrap(root: HTMLElement | null): void {
  if (!root) return;

  const controller = createAppController(root, {
    githubAuthorizationStatus,
    startGithubLogin,
    githubLoginStatus,
  }, window.innerWidth);
  window.addEventListener("focus", () => {
    void controller.revalidateAuthorization();
  });
  window.addEventListener("resize", () => {
    controller.setViewportWidth(window.innerWidth);
  });
  void controller.start();
}
