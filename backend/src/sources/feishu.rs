use std::collections::{BTreeMap, HashSet};

use crate::{
    content::Article,
    providers::feishu::{valid_token, wiki::WikiNode, FeishuClient, FeishuSource, DOCUMENT, WIKI},
    scopes::scope::{Scope, SourceNodeRef},
    shared::errors::{AppError, AppResult},
    sources::tree::SourceTreeNode,
};

pub fn valid_selection(kind: &str, value: &str) -> bool {
    value == "." || (kind == WIKI && valid_token(value))
}

fn invalid_selection() -> AppError {
    AppError::new(
        "invalid_scope_selection",
        "所选知识库节点已不在来源中，或当前用户无法访问。",
    )
}

fn selected_node(
    client: &FeishuClient<'_>,
    root: &WikiNode,
    token: &str,
) -> AppResult<(String, WikiNode)> {
    if token == "." || token == root.node_token {
        return Ok((".".into(), root.clone()));
    }
    let node = client.wiki_node(token)?;
    let mut trail = vec![node.node_token.clone()];
    let mut parent = node.parent_node_token.clone();
    while parent != root.node_token {
        if !valid_token(&parent) || trail.contains(&parent) || trail.len() >= 64 {
            return Err(invalid_selection());
        }
        trail.push(parent.clone());
        parent = client.wiki_node(&parent)?.parent_node_token;
    }
    trail.reverse();
    Ok((trail.join("/"), node))
}

pub fn children(
    client: &FeishuClient<'_>,
    source: &FeishuSource,
    parent: Option<&SourceNodeRef>,
) -> AppResult<Vec<SourceTreeNode>> {
    if source.kind != WIKI {
        return Ok(Vec::new());
    }
    let root = client.wiki_node(&source.token)?;
    let path = parent.map_or(".", |node| node.value.as_str());
    if parent.is_some_and(|node| node.kind != WIKI || !valid_selection(WIKI, &node.value)) {
        return Err(invalid_selection());
    }
    let (_, node) = selected_node(client, &root, path)?;
    if !node.has_child {
        return Ok(Vec::new());
    }
    Ok(client
        .wiki_children(&node)?
        .into_iter()
        .map(|child| {
            let selectable = child.is_docx() || child.has_child;
            let value = child.node_token;
            SourceTreeNode {
                reference: SourceNodeRef {
                    kind: WIKI.into(),
                    value,
                },
                display_name: child.title,
                kind: if child.has_child { "directory" } else { "file" }.into(),
                selectable,
                has_children: child.has_child,
            }
        })
        .collect())
}

fn child_path(parent: &str, child: &WikiNode) -> String {
    if parent == "." {
        child.node_token.clone()
    } else {
        format!("{parent}/{}", child.node_token)
    }
}

pub struct DocumentRef {
    pub identity: String,
    pub path: String,
    pub token: String,
}

fn document(path: &str, token: &str) -> DocumentRef {
    DocumentRef {
        identity: format!("feishu.docx:{token}"),
        path: path.into(),
        token: token.into(),
    }
}

pub fn documents(
    client: &FeishuClient<'_>,
    source: &FeishuSource,
    scope: &Scope,
) -> AppResult<Vec<DocumentRef>> {
    if source.kind == DOCUMENT {
        return Ok(vec![document(".", &source.token)]);
    }
    let root = client.wiki_node(&source.token)?;
    let mut pending = Vec::new();
    for selection in &scope.selections {
        let path = &selection.node.value;
        if !valid_selection(WIKI, path) {
            return Err(invalid_selection());
        }
        let (path, node) = selected_node(client, &root, path)?;
        pending.push((path, node, selection.recursive));
    }
    let mut documents = BTreeMap::new();
    let mut visited = HashSet::new();
    let mut expanded = HashSet::new();
    while let Some((path, node, recursive)) = pending.pop() {
        if path.split('/').count() > 64 || visited.len() >= 2000 {
            return Err(AppError::new(
                "feishu_scope_too_large",
                "此知识库范围过大，请选择较小的同步范围。",
            ));
        }
        if visited.insert(path.clone()) && node.is_docx() {
            let item = document(&path, &node.obj_token);
            // Aliases to the same document must not create duplicate posts.
            let item = documents.entry(item.identity.clone()).or_insert(item);
            if path < item.path {
                item.path = path.clone();
            }
        }
        if recursive && node.has_child && expanded.insert(path.clone()) {
            let children = client.wiki_children(&node)?;
            for child in children.into_iter().rev() {
                pending.push((child_path(&path, &child), child, true));
            }
        }
    }
    Ok(documents.into_values().collect())
}

pub fn read_article(
    client: &FeishuClient<'_>,
    source: &FeishuSource,
    path: &str,
    identity: &str,
) -> AppResult<Article> {
    let item = if source.kind == DOCUMENT {
        document(".", &source.token)
    } else {
        let token = path
            .rsplit('/')
            .next()
            .filter(|token| valid_selection(WIKI, token))
            .ok_or_else(invalid_selection)?;
        let root = client.wiki_node(&source.token)?;
        let (current_path, node) = selected_node(client, &root, token)?;
        if !node.is_docx() {
            return Err(invalid_selection());
        }
        document(&current_path, &node.obj_token)
    };
    if item.identity != identity || item.path != path {
        return Err(AppError::new(
            "release_preview_invalidated",
            "飞书文档已变化，请重新检查后再生成预览。",
        ));
    }
    client.article(&item.token, identity)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        actions::scan_scope,
        changes::change::ChangeKind,
        providers::feishu::test_api::serve,
        scopes::scope::{ScopeLifecycle, ScopeSelection},
        sources::{publishing::SourceFiles, source::Source},
        targets::{PublishingAdapter, Target},
    };
    use serde_json::{json, Value};
    use std::sync::{
        atomic::{AtomicU8, Ordering},
        Arc,
    };

    fn response(data: Value) -> (u16, &'static str, Vec<u8>) {
        (
            200,
            "application/json",
            serde_json::to_vec(&json!({"code":0,"data":data})).unwrap(),
        )
    }

    #[test]
    fn scans_wiki_pages_and_builds_publishable_article_without_guessing_deletions() {
        let mode = Arc::new(AtomicU8::new(0));
        let fixture_mode = mode.clone();
        let auth = serve(22, move |path| {
            let node = |token: &str, doc: &str, kind: &str, parent: &str, children| {
                json!({
                    "node_token": token, "obj_token":doc, "obj_type":kind, "title":"Sample",
                    "space_id":"42", "has_child": children, "parent_node_token": parent,
                })
            };
            match path {
                "/wiki/v2/spaces/get_node?token=root" => {
                    response(json!({"node":node("root", "legacy", "doc", "", true)}))
                }
                "/wiki/v2/spaces/get_node?token=article" => {
                    response(json!({"node":node("article", "doc", "docx", "root", false)}))
                }
                "/wiki/v2/spaces/42/nodes?parent_node_token=root&page_size=50" => response(json!({
                    "items":[node("sheet", "sheet1", "sheet", "root", false)], "has_more": true, "page_token": "next"
                })),
                "/wiki/v2/spaces/42/nodes?parent_node_token=root&page_size=50&page_token=next"
                    if fixture_mode.load(Ordering::SeqCst) == 1 =>
                {
                    response(json!({"items":[], "has_more":false}))
                }
                "/wiki/v2/spaces/42/nodes?parent_node_token=root&page_size=50&page_token=next" => {
                    response(
                        json!({"items":[node("article", "doc", "docx", "root", false)], "has_more":false}),
                    )
                }
                "/docx/v1/documents/doc" if fixture_mode.load(Ordering::SeqCst) == 2 => {
                    (400, "application/json", br#"{"code":1770003}"#.to_vec())
                }
                "/docx/v1/documents/doc" => {
                    response(json!({"document":{"title":"Example","revision_id":2}}))
                }
                "/docx/v1/documents/doc/blocks?page_size=500" => response(json!({"items":[
                    {"block_id":"doc", "block_type":1,"children":["text", "image", "widget"]},
                    {"block_id":"text", "block_type":2,"text":{"elements":[{"text_run":{"content":"Body"}}]}}
                ], "has_more":true,"page_token":"blocks"})),
                "/docx/v1/documents/doc/blocks?page_size=500&page_token=blocks" => {
                    response(json!({"items":[
                    {"block_id":"image", "block_type":27,"image":{"token":"asset"}},
                    {"block_id":"widget","block_type":28}
                ], "has_more":false}))
                }
                "/drive/v1/medias/asset/download" => (200, "image/png", vec![1, 2, 3]),
                other => panic!("Unexpected fixture path {other}"),
            }
        });
        let root =
            std::env::temp_dir().join(format!("easyblog-feishu-fixture-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let state = crate::app::state::AppState::open(root.join("test.sqlite"), &root).unwrap();
        let source = Source {
            id: "source".into(),
            path: "https://example.feishu.cn/wiki/root".into(),
            r#type: WIKI.into(),
            name: "Wiki".into(),
            created_at: "now".into(),
        };
        state.sources.insert(&source).unwrap();
        let scope = Scope {
            id: "scope".into(),
            source_id: source.id.clone(),
            target_id: None,
            name: "Wiki".into(),
            lifecycle: ScopeLifecycle::Active,
            revision: 1,
            created_at: "now".into(),
            updated_at: "now".into(),
            selections: vec![ScopeSelection {
                node: SourceNodeRef {
                    kind: WIKI.into(),
                    value: ".".into(),
                },
                recursive: true,
                display_name: "Root".into(),
            }],
            include_patterns: vec![],
            exclude_patterns: vec![],
        };
        assert!(state.scopes.save(&scope, None).unwrap());
        let scan = || {
            scan_scope::execute(
                &state.sources,
                &state.scopes,
                &state.snapshots,
                &state.changes,
                scope.id.clone(),
                &auth,
            )
            .unwrap()
        };
        let result = scan();
        let change = &result.changes[0];
        assert_eq!(result.changes.len(), 1);
        assert_eq!(change.source_identity, "feishu.docx:doc");
        assert_eq!(change.kind, ChangeKind::Added);
        assert_eq!(change.source_path, "article");
        let mut target = Target::new("target", "unused");
        target.adapter = Some(PublishingAdapter::GithubPages);
        let source_files = SourceFiles::load(&source, &target, &result.changes, &auth).unwrap();
        let files = source_files.for_change(change);
        let markdown = files
            .iter()
            .find_map(|f| match &f.contents {
                crate::releases::PlannedFileContents::Text(body) => Some(body),
                _ => None,
            })
            .unwrap();
        assert!(markdown.contains("![图片](<{{ '/assets/easyblog/example/image-"));
        assert!(markdown.contains(".png' | relative_url }}>)"));
        assert!(!markdown.contains("easyblog-media"));
        assert_eq!(files.len(), 2);
        assert_eq!(source_files.warnings[&change.id].len(), 1);

        state
            .snapshots
            .replace(&scope.id, &[change.snapshot.clone().unwrap()])
            .unwrap();
        mode.store(1, Ordering::SeqCst);
        assert_eq!(scan().changes[0].kind, ChangeKind::Blocked);
        mode.store(2, Ordering::SeqCst);
        assert_eq!(scan().changes[0].kind, ChangeKind::Deleted);
        drop(state);
        std::fs::remove_dir_all(root).unwrap();
    }
}
