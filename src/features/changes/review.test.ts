import { describe, expect, it, vi } from "vitest";
import { mountChangeReview, renderChangeReview, renderPublishDialog, type ReviewState } from "./review";
import type { Change, ConnectedTarget, Publication, ReleasePlan, ScopeSummary } from "../../contracts";

const scope: ScopeSummary = {
  scope: { id: "scope-1", source_id: "source-1", target_id: "target-1", name: "文章", lifecycle: "active", revision: 1, selections: [], include_patterns: [], exclude_patterns: [], created_at: "now", updated_at: "now" },
  health: "ready",
  diagnostics: [],
};

const secondScope: ScopeSummary = {
  scope: { id: "scope-2", source_id: "source-2", target_id: "target-1", name: "产品反馈", lifecycle: "active", revision: 1, selections: [], include_patterns: [], exclude_patterns: [], created_at: "now", updated_at: "now" },
  health: "ready",
  diagnostics: [],
};

const target: ConnectedTarget = {
  id: "target-1", name: "博客", repository: "easyblog/site", default_branch: "main", visibility: "public", state: "ready", layout: { posts_directory: "posts", resources_directory: "public" }, created_at: "now",
};

function change(kind: Change["kind"], id: string = kind): Change {
  return { id, scope_id: "scope-1", kind, source_identity: `${id}.md`, source_path: `features/${id}.md`, previous_path: null, title: id, selected: true, blocked_reason: null, snapshot: null };
}

function reviewState(selectedChanges: Change[], activeChangeId: string): ReviewState {
  return { status: "ready", scope, selectedChanges, activeChangeId };
}

function plan(batchId: string): ReleasePlan {
  return {
    preview_id: "preview-1",
    batch: { id: batchId, scope_id: "scope-1", target_id: "target-1", change_ids: ["a", "b"] },
    status: "awaiting_confirmation",
    needs_configuration: false,
    diffs: [{ path: "docs/features/a.md", kind: "modified", patch: "@@ -1 +1 @@\n-old\n+new" }],
  };
}

const publication: Publication = { batch_id: "batch-1", commit_sha: "commit-1", published_at: "now" };

class ReviewDomRoot {
  innerHTML = "";
  private clickHandler: ((event: MouseEvent) => void) | undefined;
  private inputHandler: ((event: Event) => void) | undefined;

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    if (type === "click" && typeof listener === "function") this.clickHandler = listener as (event: MouseEvent) => void;
    if (type === "input" && typeof listener === "function") this.inputHandler = listener as (event: Event) => void;
  }

  clickAction(action: string, attributes: Record<string, string> = {}): void {
    expect(this.innerHTML).toContain(`data-action="${action}"`);
    const node = { dataset: { action, ...attributes }, closest: <T extends HTMLElement>(selector: string): T | null => selector === "[data-action]" ? node as unknown as T : null };
    this.clickHandler?.({ target: node } as unknown as MouseEvent);
  }

  search(value: string): void {
    const input = { dataset: { action: "filter-review-changes" }, value };
    this.inputHandler?.({ target: input } as unknown as Event);
  }
}

async function flushDomUpdates(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("focused change review", () => {
  it("renders a single review surface with a labeled queue search instead of view tabs", () => {
    const html = renderChangeReview(reviewState([change("added", "a")], "a"));
    expect(html).toContain('type="search"');
    expect(html).toContain('aria-label="搜索评审清单"');
    expect(html).toContain('placeholder="搜索内容…"');
    expect(html).toContain("0 / 1 已查看");
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain("概览");
    expect(html).not.toContain("Markdown");
  });

  it("filters the selected review queue with its search field", async () => {
    const root = new ReviewDomRoot();
    mountChangeReview(root as unknown as HTMLElement, { listScopes: async () => [scope], listChanges: async () => [change("added", "alpha"), change("updated", "bravo")], listTargets: async () => [target] }, { scopeId: scope.scope.id, selectedChangeIds: ["alpha", "bravo"], activeChangeId: "alpha" }, { backToChanges: () => undefined, openSources: () => undefined });
    await flushDomUpdates();
    root.search("bravo");
    expect(root.innerHTML).not.toContain('data-change-id="alpha"');
    expect(root.innerHTML).toContain('data-change-id="bravo"');
  });

  it("discards a stale preview on entry and opens the requested selection", async () => {
    const root = new ReviewDomRoot();
    const discarded: string[] = [];

    mountChangeReview(root as unknown as HTMLElement, {
      listScopes: async () => [scope],
      listChanges: async () => [change("added", "a"), change("updated", "b")],
      listTargets: async () => [target],
      activeReleasePreview: async () => plan("persisted-batch"),
      discardReleasePreview: async ({ batch_id }) => { discarded.push(batch_id); return true; },
    }, { scopeId: scope.scope.id, selectedChangeIds: ["a"], activeChangeId: "a" }, { backToChanges: () => undefined, openSources: () => undefined });

    await flushDomUpdates();
    await flushDomUpdates();

    expect(root.innerHTML).toContain("文章 · 本次选择 1 项");
    expect(root.innerHTML).toContain('<h1 id="review-ready-title">发布评审</h1>');
    expect(root.innerHTML).toContain('data-change-id="a"');
    expect(root.innerHTML).not.toContain('data-change-id="b"');
    expect(discarded).toEqual(["persisted-batch"]);
  });

  it("previews the single reviewed document and restores the earlier batch selection on return", async () => {
    const root = new ReviewDomRoot();
    const preview = plan("single-batch");
    const previewRelease = vi.fn().mockResolvedValue({ ...preview, batch: { ...preview.batch, change_ids: ["a"] } });
    const backToChanges = vi.fn();
    mountChangeReview(root as unknown as HTMLElement, {
      listScopes: async () => [scope],
      listChanges: async () => [change("updated", "a"), change("updated", "b")],
      listTargets: async () => [target],
      previewRelease,
    }, {
      scopeId: scope.scope.id,
      selectedChangeIds: ["a"],
      activeChangeId: "a",
      previousSelectedChangeIds: ["a", "b"],
    }, { backToChanges, openSources: () => undefined });

    await flushDomUpdates();
    root.clickAction("preview-release");
    await flushDomUpdates();
    expect(previewRelease).toHaveBeenCalledExactlyOnceWith({ scope_id: scope.scope.id, change_ids: ["a"] });
    root.clickAction("back-to-changes");
    expect(backToChanges).toHaveBeenCalledWith({ scopeId: scope.scope.id, selectedChangeIds: ["a", "b"] });
  });

  it("does not let another scope's preview replace the clicked change", async () => {
    const root = new ReviewDomRoot();
    const discarded: string[] = [];
    const sourceAChange = change("added", "a");
    const sourceBChange = { ...change("updated", "b"), scope_id: secondScope.scope.id, title: "来自第二来源的变更" };

    mountChangeReview(root as unknown as HTMLElement, {
      listScopes: async () => [scope, secondScope],
      listChanges: async (scopeId) => scopeId === scope.scope.id ? [sourceAChange, change("updated", "b")] : [sourceBChange],
      listTargets: async () => [target],
      activeReleasePreview: async () => plan("persisted-batch"),
      discardReleasePreview: async ({ batch_id }) => { discarded.push(batch_id); return true; },
    }, { scopeId: secondScope.scope.id, selectedChangeIds: [sourceBChange.id], activeChangeId: sourceBChange.id }, { backToChanges: () => undefined, openSources: () => undefined });

    await flushDomUpdates();
    await flushDomUpdates();

    expect(root.innerHTML).toContain("产品反馈 · 本次选择 1 项");
    expect(root.innerHTML).toContain('<h1 id="review-ready-title">发布评审</h1>');
    expect(root.innerHTML).toContain("来自第二来源的变更");
    expect(root.innerHTML).not.toContain('data-change-id="a"');
    expect(discarded).toEqual(["persisted-batch"]);
  });

  it("discards an unconfirmed preview when the review page is disposed", async () => {
    const root = new ReviewDomRoot();
    const discarded: string[] = [];
    const controller = mountChangeReview(root as unknown as HTMLElement, {
      listScopes: async () => [scope],
      listChanges: async () => [change("added", "a")],
      listTargets: async () => [target],
      previewRelease: async () => plan("batch-temporary"),
      discardReleasePreview: async ({ batch_id }) => { discarded.push(batch_id); return true; },
    }, { scopeId: scope.scope.id, selectedChangeIds: ["a"], activeChangeId: "a" }, { backToChanges: () => undefined, openSources: () => undefined });

    await flushDomUpdates();
    root.clickAction("preview-release");
    await flushDomUpdates();
    await flushDomUpdates();
    controller.dispose();

    expect(discarded).toEqual(["batch-temporary"]);
  });

  it("discards a preview created while the target list is still loading when the review page is disposed", async () => {
    const root = new ReviewDomRoot();
    const discarded: string[] = [];
    let resolveTargets: ((targets: ConnectedTarget[]) => void) | undefined;
    const targets = new Promise<ConnectedTarget[]>((resolve) => { resolveTargets = resolve; });
    const controller = mountChangeReview(root as unknown as HTMLElement, {
      listScopes: async () => [scope],
      listChanges: async () => [change("added", "a")],
      listTargets: async () => targets,
      previewRelease: async () => plan("batch-loading-target"),
      discardReleasePreview: async ({ batch_id }) => { discarded.push(batch_id); return true; },
    }, { scopeId: scope.scope.id, selectedChangeIds: ["a"], activeChangeId: "a" }, { backToChanges: () => undefined, openSources: () => undefined });

    await flushDomUpdates();
    root.clickAction("preview-release");
    await flushDomUpdates();
    controller.dispose();
    resolveTargets?.([target]);
    await flushDomUpdates();

    expect(discarded).toEqual(["batch-loading-target"]);
  });

  it("discards a preview when loading the target list fails", async () => {
    const root = new ReviewDomRoot();
    const discarded: string[] = [];
    mountChangeReview(root as unknown as HTMLElement, {
      listScopes: async () => [scope],
      listChanges: async () => [change("added", "a")],
      listTargets: async () => { throw new Error("目标列表不可用"); },
      previewRelease: async () => plan("batch-targets-failed"),
      discardReleasePreview: async ({ batch_id }) => { discarded.push(batch_id); return true; },
    }, { scopeId: scope.scope.id, selectedChangeIds: ["a"], activeChangeId: "a" }, { backToChanges: () => undefined, openSources: () => undefined });

    await flushDomUpdates();
    root.clickAction("preview-release");
    await flushDomUpdates();
    await flushDomUpdates();

    expect(discarded).toEqual(["batch-targets-failed"]);
  });

  it("discards a preview when publication fails before it starts", async () => {
    const root = new ReviewDomRoot();
    const discarded: string[] = [];
    mountChangeReview(root as unknown as HTMLElement, {
      listScopes: async () => [scope],
      listChanges: async () => [change("added", "a")],
      listTargets: async () => [target],
      previewRelease: async () => plan("batch-publish-failed"),
      publishRelease: async () => { throw new Error("发布未开始"); },
      discardReleasePreview: async ({ batch_id }) => { discarded.push(batch_id); return true; },
    }, { scopeId: scope.scope.id, selectedChangeIds: ["a"], activeChangeId: "a" }, { backToChanges: () => undefined, openSources: () => undefined });

    await flushDomUpdates();
    root.clickAction("preview-release");
    await flushDomUpdates();
    await flushDomUpdates();
    root.clickAction("confirm-publish", { batchId: "batch-publish-failed" });
    await flushDomUpdates();

    expect(discarded).toEqual(["batch-publish-failed"]);
  });

  it("keeps the batch preview available independently of previous and next navigation", () => {
    const first = renderChangeReview(reviewState([change("added", "a"), change("updated", "b")], "a"));
    const last = renderChangeReview(reviewState([change("added", "a"), change("updated", "b")], "b"));
    expect(first).toContain('data-action="previous-review-change" disabled aria-label="查看上一项" title="查看上一项"');
    expect(first).toContain('data-lucide="chevron-right"');
    expect(last).toContain('data-action="preview-release"');
    expect(first).toContain('data-action="preview-release"');
    expect(last).toContain('data-action="next-review-change" disabled');
  });

  it("previews both selected documents from the first item before offering publication", async () => {
    const root = new ReviewDomRoot();
    const requested: string[][] = [];
    mountChangeReview(root as unknown as HTMLElement, {
      listScopes: async () => [scope],
      listChanges: async () => [change("added", "a"), change("added", "b")],
      listTargets: async () => [target],
      previewRelease: async ({ change_ids }) => { requested.push(change_ids); return plan("batch-1"); },
    }, { scopeId: scope.scope.id, selectedChangeIds: ["a", "b"], activeChangeId: "a" }, { backToChanges: () => undefined, openSources: () => undefined });

    await flushDomUpdates();
    expect(root.innerHTML).not.toContain('data-action="open-publish-dialog"');
    root.clickAction("preview-release");
    await flushDomUpdates();

    expect(requested).toEqual([["a", "b"]]);
    expect(root.innerHTML).toContain('data-action="open-publish-dialog"');
    root.clickAction("next-review-change");
    expect(root.innerHTML).toContain('data-change-id="b" aria-current="true"');
  });

  it("renders an inline source-to-target mapping and hides unified patch metadata", () => {
    const html = renderChangeReview({ status: "preview", scope, selectedChanges: [change("updated", "a")], activeChangeId: "a", plan: plan("batch-1"), target });
    expect(html).toContain("features/a.md");
    expect(html).toContain('data-lucide="arrow-right"');
    expect(html).toContain("docs/features/a.md");
    expect(html).not.toContain("@@ -1 +1 @@");
    expect(html).not.toContain("--- a/");
    expect(html).toContain('<div class="review-diff" role="region" aria-label="文件差异"><div class="review-diff-canvas">');
    expect(html).not.toContain('<pre class="review-diff"');
    expect(html).toContain('class="review-diff-row review-diff-row-deletion"');
    expect(html).toContain('class="review-diff-row review-diff-row-addition"');
    expect(html).toContain('class="review-diff-code"');
    expect(html).toContain('class="review-article-header"');
    expect(html).toContain("文件差异");
  });

  it("keeps patch content that begins with a file-header prefix after a hunk starts", () => {
    const preview = {
      ...plan("batch-1"),
      diffs: [{ change_id: "a", path: "docs/features/a.md", kind: "modified", patch: "--- a/docs/features/a.md\n+++ b/docs/features/a.md\n@@ -1,2 +1,2 @@\n---- removed\n++++ added" }],
    } as unknown as ReleasePlan;

    const html = renderChangeReview({ status: "preview", scope, selectedChanges: [change("updated", "a")], activeChangeId: "a", plan: preview, target });

    expect(html).toContain("--- removed");
    expect(html).toContain("+++ added");
    expect(html).toContain(">1</span><span class=\"review-diff-number\" aria-hidden=\"true\"></span>");
    expect(html).toContain("><\/span><span class=\"review-diff-number\" aria-hidden=\"true\">1</span>");
  });

  it("renders only diffs owned by the active change when target paths share a basename", () => {
    const preview = {
      ...plan("batch-1"),
      diffs: [
        { change_id: "other", path: "posts/archive/a.md", kind: "modified", patch: "@@ -1 +1 @@\n-wrong\n+wrong target" },
        { change_id: "a", path: "posts/current/a.md", kind: "modified", patch: "@@ -1 +1 @@\n-right\n+owned target" },
      ],
    } as unknown as ReleasePlan;

    const html = renderChangeReview({ status: "preview", scope, selectedChanges: [change("updated", "a")], activeChangeId: "a", plan: preview, target });

    expect(html).toContain("owned target");
    expect(html).not.toContain("wrong target");
  });

  it("gives every review state a unique Chinese labeled page region", () => {
    const states: Array<[ReviewState, string]> = [
      [{ status: "loading" }, "review-loading-title"],
      [reviewState([change("added", "a")], "a"), "review-ready-title"],
      [{ status: "previewing", scope, selectedChanges: [change("added", "a")], activeChangeId: "a" }, "review-previewing-title"],
      [{ status: "preview", scope, selectedChanges: [change("added", "a")], activeChangeId: "a", plan: plan("batch-1"), target }, "review-preview-title"],
      [{ status: "publishing", plan: plan("batch-1"), target }, "review-publishing-title"],
      [{ status: "published", plan: plan("batch-1"), publication }, "review-published-title"],
      [{ status: "error", message: "预览失败", recovery: "retry-preview" }, "review-error-title"],
    ];
    for (const [state, titleId] of states) expect(renderChangeReview(state)).toContain(`<section class="review-page" aria-labelledby="${titleId}"`);
  });

  it("renders a final dialog that publishes the persisted batch only", () => {
    const html = renderPublishDialog(plan("batch-1"), target);
    expect(html).toContain('data-action="confirm-publish" data-batch-id="batch-1"');
    expect(html).toContain('role="dialog" aria-modal="true"');
  });
});
