use serde::{Deserialize, Serialize};

use super::{invalid_response, valid_token, wiki::WikiNode, FeishuClient, FeishuSource, DOCUMENT};
use crate::shared::errors::AppResult;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Location {
    Library {
        parent: Option<String>,
    },
    Spaces,
    Wiki {
        space: String,
        parent: Option<String>,
    },
    Drive {
        folder: Option<String>,
    },
}

#[derive(Debug, Serialize)]
pub struct BrowsePage {
    items: Vec<BrowseItem>,
    next: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct BrowseItem {
    id: String,
    title: String,
    kind: &'static str,
    url: Option<String>,
    children: Option<Location>,
}

#[derive(Deserialize)]
struct Space {
    space_id: String,
    name: String,
}

#[derive(Deserialize)]
struct DrivePage {
    #[serde(default)]
    files: Vec<DriveFile>,
    has_more: bool,
    next_page_token: Option<String>,
}

#[derive(Deserialize)]
struct DriveFile {
    token: String,
    name: String,
    #[serde(rename = "type")]
    kind: String,
    url: Option<String>,
    shortcut_info: Option<Shortcut>,
}

#[derive(Deserialize)]
struct Shortcut {
    target_type: String,
    target_token: String,
}

pub fn browse(
    client: &FeishuClient<'_>,
    location: Location,
    cursor: Option<String>,
) -> AppResult<BrowsePage> {
    let mut query = vec![("page_size", "50")];
    if let Some(cursor) = cursor.as_deref() {
        if cursor.is_empty() || cursor.len() > 8192 {
            return Err(invalid_response());
        }
        query.push(("page_token", cursor));
    }
    let (items, has_more, token) = match &location {
        Location::Spaces => {
            let page: super::Page<Space> = client.json("/wiki/v2/spaces", &query)?;
            let items = page
                .items
                .into_iter()
                .filter(|space| valid_token(&space.space_id))
                .map(|space| BrowseItem {
                    title: space.name,
                    id: space.space_id.clone(),
                    kind: "space",
                    url: None,
                    children: Some(Location::Wiki {
                        space: space.space_id,
                        parent: None,
                    }),
                })
                .collect();
            (items, page.has_more, page.page_token)
        }
        Location::Library { parent } | Location::Wiki { parent, .. } => {
            let space = match &location {
                Location::Wiki { space, .. } => space.as_str(),
                _ => "my_library",
            };
            if !valid_token(space) {
                return Err(invalid_response());
            }
            if let Some(parent) = parent.as_deref() {
                if !valid_token(parent) {
                    return Err(invalid_response());
                }
                query.push(("parent_node_token", parent));
            }
            let page: super::Page<WikiNode> =
                client.json(&format!("/wiki/v2/spaces/{space}/nodes"), &query)?;
            let items = page
                .items
                .into_iter()
                .filter(|node| valid_token(&node.node_token) && (node.is_docx() || node.has_child))
                .map(|node| {
                    let children = node.has_child.then(|| match &location {
                        Location::Library { .. } => Location::Library {
                            parent: Some(node.node_token.clone()),
                        },
                        _ => Location::Wiki {
                            space: space.to_owned(),
                            parent: Some(node.node_token.clone()),
                        },
                    });
                    BrowseItem {
                        url: Some(format!("https://www.feishu.cn/wiki/{}", node.node_token)),
                        id: node.node_token,
                        title: node.title,
                        kind: "wiki",
                        children,
                    }
                })
                .collect();
            (items, page.has_more, page.page_token)
        }
        Location::Drive { folder } => {
            if let Some(folder) = folder.as_deref() {
                if !valid_token(folder) {
                    return Err(invalid_response());
                }
                query.push(("folder_token", folder));
            }
            let page: DrivePage = client.json("/drive/v1/files", &query)?;
            (
                page.files.into_iter().filter_map(drive_item).collect(),
                page.has_more,
                page.next_page_token,
            )
        }
    };
    let next = if has_more {
        Some(
            token
                .filter(|value| !value.is_empty() && Some(value) != cursor.as_ref())
                .ok_or_else(invalid_response)?,
        )
    } else {
        None
    };
    Ok(BrowsePage { items, next })
}

fn drive_item(file: DriveFile) -> Option<BrowseItem> {
    if !valid_token(&file.token) {
        return None;
    }
    if file.kind == "folder" {
        return Some(BrowseItem {
            title: file.name,
            id: file.token.clone(),
            kind: "folder",
            url: None,
            children: Some(Location::Drive {
                folder: Some(file.token),
            }),
        });
    }
    let token = match (file.kind.as_str(), file.shortcut_info) {
        ("docx", _) => file.token,
        ("shortcut", Some(shortcut))
            if shortcut.target_type == "docx" && valid_token(&shortcut.target_token) =>
        {
            shortcut.target_token
        }
        _ => return None,
    };
    let url = file
        .url
        .as_deref()
        .and_then(|url| FeishuSource::parse(url).ok())
        .filter(|source| source.kind == DOCUMENT && source.token == token)
        .map(|source| source.url)
        .unwrap_or_else(|| format!("https://www.feishu.cn/docx/{token}"));
    Some(BrowseItem {
        title: file.name,
        id: token,
        kind: "document",
        url: Some(url),
        children: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::feishu::test_api::serve;
    use serde_json::{json, Value};

    #[test]
    fn lists_personal_wiki_and_drive_with_their_respective_pagination() {
        fn wiki_node(id: &str, kind: &str, has_child: bool) -> Value {
            json!({"node_token": id, "obj_token": "content", "obj_type": kind,
                "title": id, "space_id": "100", "has_child": has_child})
        }
        let auth = serve(4, |path| {
            let data = match path {
                "/wiki/v2/spaces/my_library/nodes?page_size=50" => json!({
                    "items": [wiki_node("branch", "docx", true), wiki_node("sheet", "sheet", false)],
                    "page_token": "wiki-next", "has_more": true,
                }),
                "/wiki/v2/spaces/my_library/nodes?page_size=50&page_token=wiki-next" => json!({
                    "items": [wiki_node("leaf", "docx", false)], "has_more": false,
                }),
                "/wiki/v2/spaces?page_size=50" => json!({
                    "items": [{"space_id": "100", "name": "Team"}], "has_more": false,
                }),
                "/drive/v1/files?page_size=50&folder_token=folder" => json!({
                    "files": [
                        {"token":"alias", "name":"Shortcut", "type":"shortcut", "url":"https://example.feishu.cn/docx/alias", "shortcut_info":{"target_type":"docx", "target_token":"original"}},
                        {"token":"child", "name":"Child", "type":"folder"},
                        {"token":"old", "name":"Unsupported", "type":"doc"}
                    ], "has_more": true, "next_page_token": "drive-next",
                }),
                _ => panic!("unexpected discovery endpoint: {path}"),
            };
            (
                200,
                "application/json",
                json!({"code":0, "data":data}).to_string().into_bytes(),
            )
        });
        let client = FeishuClient::new(&auth).unwrap();
        let library = Location::Library { parent: None };
        let first = browse(&client, library.clone(), None).unwrap();
        assert_eq!(first.items.len(), 1);
        assert_eq!(
            first.items[0].url.as_deref(),
            Some("https://www.feishu.cn/wiki/branch")
        );
        assert!(matches!(
            first.items[0].children,
            Some(Location::Library { .. })
        ));
        let second = browse(&client, library, first.next).unwrap();
        assert_eq!(second.items[0].id, "leaf");
        assert!(second.next.is_none());

        let spaces = browse(&client, Location::Spaces, None).unwrap();
        assert!(spaces.items[0].url.is_none());
        assert!(
            matches!(&spaces.items[0].children, Some(Location::Wiki { space, parent: None }) if space == "100")
        );

        let drive = browse(
            &client,
            Location::Drive {
                folder: Some("folder".into()),
            },
            None,
        )
        .unwrap();
        assert_eq!(drive.next.as_deref(), Some("drive-next"));
        assert_eq!(drive.items.len(), 2);
        assert_eq!(
            drive.items[0].url.as_deref(),
            Some("https://www.feishu.cn/docx/original")
        );
        assert!(matches!(
            drive.items[1].children,
            Some(Location::Drive { .. })
        ));
    }
}
