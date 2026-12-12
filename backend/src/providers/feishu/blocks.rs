use std::collections::{BTreeMap, HashMap, HashSet};

use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::{invalid_response, valid_token};
use crate::{
    content::{Article, ConversionWarning, Markdown, ResourceKind, ResourceReference},
    shared::errors::AppResult,
};

#[derive(Deserialize)]
pub(super) struct Block {
    block_id: String,
    block_type: u64,
    #[serde(default)]
    children: Vec<String>,
    #[serde(flatten)]
    data: HashMap<String, Value>,
}

struct Converter<'a> {
    blocks: HashMap<&'a str, &'a Block>,
    seen: HashSet<&'a str>,
    resources: BTreeMap<String, ResourceReference>,
    skipped: HashSet<u64>,
    inline_omitted: bool,
    simplified_table: bool,
}

pub(super) fn convert(
    identity: &str,
    token: &str,
    title: String,
    items: Vec<Block>,
) -> AppResult<Article> {
    let mut converter = Converter {
        blocks: items
            .iter()
            .map(|block| (block.block_id.as_str(), block))
            .collect(),
        seen: HashSet::new(),
        resources: BTreeMap::new(),
        skipped: HashSet::new(),
        inline_omitted: false,
        simplified_table: false,
    };
    if converter.blocks.len() != items.len()
        || converter
            .blocks
            .get(token)
            .is_none_or(|root| root.block_type != 1)
    {
        return Err(invalid_response());
    }
    let body = converter.render(token, 0)?;
    let mut warnings = Vec::new();
    let mut add_warning = |code: &str, message: String| {
        warnings.push(ConversionWarning {
            code: code.into(),
            message,
            blocks_publication: false,
        })
    };
    if !converter.skipped.is_empty() {
        let mut types: Vec<_> = converter.skipped.into_iter().collect();
        types.sort_unstable();
        add_warning(
            "feishu_unsupported_blocks",
            format!(
                "部分飞书块未发布（类型：{}）。",
                types
                    .iter()
                    .map(u64::to_string)
                    .collect::<Vec<_>>()
                    .join("、")
            ),
        );
    }
    if converter.inline_omitted {
        add_warning(
            "feishu_inline_omitted",
            "部分行内元素（如 @成员或内联附件）未发布。".into(),
        );
    }
    if converter.simplified_table {
        add_warning(
            "feishu_table_simplified",
            "飞书表格已转换为 Markdown，合并单元格和复杂布局可能简化。".into(),
        );
    }
    Ok(Article {
        source_identity: identity.into(),
        title: Some(if title.trim().is_empty() {
            "未命名飞书文档".into()
        } else {
            title.split_whitespace().collect::<Vec<_>>().join(" ")
        }),
        metadata: BTreeMap::new(),
        markdown: Markdown::normalize(&body),
        resources: converter.resources.into_values().collect(),
        warnings,
    })
}

impl<'a> Converter<'a> {
    fn render(&mut self, id: &'a str, depth: usize) -> AppResult<String> {
        if depth > 96 || !self.seen.insert(id) {
            return Err(invalid_response());
        }
        let block = *self.blocks.get(id).ok_or_else(invalid_response)?;
        let next = depth + 1;
        let mut body = match block.block_type {
            1 | 24 | 25 | 32 | 33 => String::new(),
            2 => self.text(block.data.get("text").ok_or_else(invalid_response)?, false),
            3..=11 => format!(
                "{} {}",
                "#".repeat((block.block_type - 2).min(6) as usize),
                self.text(
                    block
                        .data
                        .get(&format!("heading{}", block.block_type - 2))
                        .ok_or_else(invalid_response)?,
                    false
                )
            ),
            12 | 13 | 17 => {
                let (field, marker) = match block.block_type {
                    12 => ("bullet", "- "),
                    13 => ("ordered", "1. "),
                    _ if block
                        .data
                        .get("todo")
                        .is_some_and(|value| value["style"]["done"].as_bool() == Some(true)) =>
                    {
                        ("todo", "- [x] ")
                    }
                    _ => ("todo", "- [ ] "),
                };
                let indent = " ".repeat(marker.len().max(4));
                let text = self.text(block.data.get(field).unwrap_or(&Value::Null), false);
                let mut output = format!("{marker}{}", text.replace('\n', &format!("\n{indent}")));
                let children = self.children(&block.children, next)?;
                if !children.is_empty() {
                    output.push('\n');
                    output.push_str(&indent_lines(&children, &indent));
                }
                return Ok(output);
            }
            14 => {
                let code = block.data.get("code").ok_or_else(invalid_response)?;
                let content = self.text(code, true);
                let fence = delimiter(&content, '`', 3);
                let language = match code["style"]["language"].as_u64() {
                    Some(7) => "bash",
                    Some(12) => "css",
                    Some(22) => "go",
                    Some(24) => "html",
                    Some(28) => "json",
                    Some(29) => "java",
                    Some(30) => "javascript",
                    Some(39) => "markdown",
                    Some(49) => "python",
                    Some(53) => "rust",
                    Some(56) => "sql",
                    Some(61) => "swift",
                    Some(63) => "typescript",
                    Some(67) => "yaml",
                    Some(75) => "toml",
                    _ => "",
                };
                format!(
                    "{fence}{language}\n{}\n{fence}",
                    content.trim_end_matches('\n')
                )
            }
            15 => indent_lines(
                &self.text(block.data.get("quote").unwrap_or(&Value::Null), false),
                "> ",
            ),
            19 | 34 => return Ok(indent_lines(&self.children(&block.children, next)?, "> ")),
            22 => "---".into(),
            23 | 27 => self.media(block)?,
            31 => return self.table(block, next),
            _ => {
                self.skipped.insert(block.block_type);
                return Ok(String::new());
            }
        };
        let children = self.children(&block.children, next)?;
        if !children.is_empty() {
            if !body.is_empty() {
                body.push_str("\n\n");
            }
            body.push_str(&children);
        }
        Ok(body)
    }

    fn children(&mut self, children: &'a [String], depth: usize) -> AppResult<String> {
        let mut parts = Vec::new();
        for id in children {
            let content = self.render(id, depth)?;
            if !content.is_empty() {
                parts.push(content);
            }
        }
        Ok(parts.join("\n\n"))
    }

    fn text(&mut self, block: &Value, raw: bool) -> String {
        let Some(elements) = block["elements"].as_array() else {
            return String::new();
        };
        elements
            .iter()
            .map(|element| {
                if let Some(content) = element["text_run"]["content"].as_str() {
                    if raw || content.trim().is_empty() {
                        return content.to_owned();
                    }
                    let style = &element["text_run"]["text_element_style"];
                    let leading = &content[..content.len() - content.trim_start().len()];
                    let trailing = &content[content.trim_end().len()..];
                    let content = content.trim();
                    let mut text = escape(content);
                    if style["inline_code"].as_bool() == Some(true) {
                        let marker = delimiter(content, '`', 1);
                        text = format!("{marker} {content} {marker}");
                    } else {
                        for (field, marker) in
                            [("bold", "**"), ("italic", "*"), ("strikethrough", "~~")]
                        {
                            if style[field].as_bool() == Some(true) {
                                text = format!("{marker}{text}{marker}");
                            }
                        }
                    }
                    if let Some(url) = style["link"]["url"].as_str().and_then(link) {
                        text = format!("[{text}](<{url}>)");
                    }
                    format!("{leading}{text}{trailing}")
                } else if let Some(url) = element["mention_doc"]["url"].as_str().and_then(link) {
                    let title = element["mention_doc"]["title"]
                        .as_str()
                        .unwrap_or("飞书文档");
                    format!("[{}](<{url}>)", escape(title))
                } else if let Some(equation) = element["equation"]["content"].as_str() {
                    escape(equation)
                } else {
                    self.inline_omitted = true;
                    String::new()
                }
            })
            .collect()
    }

    fn media(&mut self, block: &Block) -> AppResult<String> {
        let is_image = block.block_type == 27;
        let data = block
            .data
            .get(if is_image { "image" } else { "file" })
            .ok_or_else(invalid_response)?;
        let token = data["token"]
            .as_str()
            .filter(|token| valid_token(token))
            .ok_or_else(invalid_response)?;
        let label = (if is_image {
            data["caption"]["content"].as_str()
        } else {
            data["name"].as_str()
        })
        .filter(|name| !name.trim().is_empty())
        .unwrap_or(if is_image { "图片" } else { "附件" });
        let suffix = label
            .rsplit_once('.')
            .map(|(_, extension)| extension)
            .filter(|s| {
                s.len() <= 10 && !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric())
            });
        let name_id = format!("{:x}", Sha256::digest(token.as_bytes()));
        let filename = if is_image {
            format!("image-{name_id}")
        } else {
            format!("file-{name_id}.{}", suffix.unwrap_or("bin"))
        };
        let source_path = format!("{token}/{filename}");
        self.resources
            .entry(source_path.clone())
            .or_insert_with(|| ResourceReference {
                kind: if is_image {
                    ResourceKind::Image
                } else {
                    ResourceKind::Attachment
                },
                source_path: source_path.clone(),
            });
        Ok(format!(
            "{}[{}](easyblog-media:{source_path})",
            if is_image { "!" } else { "" },
            escape(&label.replace(['\r', '\n'], " "))
        ))
    }

    fn table(&mut self, block: &'a Block, depth: usize) -> AppResult<String> {
        let table = block.data.get("table").ok_or_else(invalid_response)?;
        let cols = table["property"]["column_size"]
            .as_u64()
            .filter(|n| (1..=100).contains(n))
            .ok_or_else(invalid_response)? as usize;
        let cells: Vec<&str> = match table["cells"].as_array() {
            Some(cells) if !cells.is_empty() => cells
                .iter()
                .map(|id| id.as_str().ok_or_else(invalid_response))
                .collect::<AppResult<_>>()?,
            _ => block.children.iter().map(String::as_str).collect(),
        };
        if cells.is_empty() || cells.len() % cols != 0 {
            return Err(invalid_response());
        }
        self.simplified_table = true;
        let mut lines = Vec::new();
        for (i, row) in cells.chunks(cols).enumerate() {
            let row = row
                .iter()
                .map(|id| self.render(id, depth).map(|s| s.replace('\n', " ")))
                .collect::<AppResult<Vec<_>>>()?;
            lines.push(format!("| {} |", row.join(" | ")));
            if i == 0 {
                lines.push(format!("|{}", " --- |".repeat(cols)));
            }
        }
        Ok(lines.join("\n"))
    }
}

fn delimiter(content: &str, marker: char, minimum: usize) -> String {
    let mut longest = 0;
    let mut current = 0;
    for c in content.chars() {
        if c == marker {
            current += 1;
            longest = longest.max(current);
        } else {
            current = 0;
        }
    }
    marker.to_string().repeat(minimum.max(longest + 1))
}

fn indent_lines(content: &str, indent: &str) -> String {
    content
        .lines()
        .map(|line| format!("{indent}{line}"))
        .collect::<Vec<_>>()
        .join("\n")
}

fn escape(text: &str) -> String {
    text.chars()
        .flat_map(|c| {
            if matches!(
                c,
                '\\' | '`'
                    | '*'
                    | '_'
                    | '['
                    | ']'
                    | '('
                    | ')'
                    | '<'
                    | '>'
                    | '#'
                    | '!'
                    | '|'
                    | '&'
                    | '-'
                    | '.'
                    | '+'
                    | '~'
                    | '$'
            ) {
                [Some('\\'), Some(c)]
            } else {
                [None, Some(c)]
            }
        })
        .flatten()
        .collect()
}

fn link(value: &str) -> Option<String> {
    let url = reqwest::Url::parse(value).ok().or_else(|| {
        let pairs: Vec<_> = reqwest::Url::parse(&format!(
            "https://example.invalid/?url={}",
            value.replace('+', "%2B").replace('&', "%26")
        ))
        .ok()?
        .query_pairs()
        .into_owned()
        .collect();
        reqwest::Url::parse(&pairs.first()?.1).ok()
    })?;
    matches!(url.scheme(), "https" | "http" | "mailto")
        .then(|| url.to_string().replace('<', "%3C").replace('>', "%3E"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn restores_tree_order_and_retains_assets_and_warnings() {
        let fixture = json!([
            {"block_id":"image", "block_type":27,"image":{"token":"photo"}},
            {"block_id":"doc", "block_type":1,"children":["heading","image","widget"]},
            {"block_id":"heading", "block_type":3,"heading1":{"elements":[{"text_run":{"content":"标题"}}]}},
            {"block_id":"widget", "block_type":28}
        ]);
        let article = convert(
            "feishu.doc",
            "doc",
            "标题".into(),
            serde_json::from_value(fixture).unwrap(),
        )
        .unwrap();
        assert!(article
            .markdown
            .as_str()
            .starts_with("# 标题\n\n![图片](easyblog-media:photo/image-"));
        assert!(article.resources[0].source_path.starts_with("photo/image-"));
        assert_eq!(article.warnings[0].code, "feishu_unsupported_blocks");
    }
}
