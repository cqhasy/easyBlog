use std::{collections::BTreeMap, path::Path};

use crate::{
    changes::change::{Change, ChangeKind},
    content::{self, ResourceKind},
    providers::{
        feishu::{assets, auth::FeishuAuth, valid_token, FeishuClient, FeishuSource},
        local::reader::LocalReader,
    },
    releases::{FileSet, PlannedFile, PlannedFileContents},
    shared::errors::{AppError, AppResult},
    targets::{PublishingAdapter, Target, Template},
    tracking::fingerprint,
};

use super::source::Source;

pub struct SourceFiles {
    by_change: BTreeMap<String, FileSet>,
    pub warnings: BTreeMap<String, Vec<String>>,
}

impl SourceFiles {
    pub fn load(
        source: &Source,
        target: &Target,
        changes: &[Change],
        auth: &FeishuAuth,
    ) -> AppResult<Self> {
        let mut output = Self {
            by_change: BTreeMap::new(),
            warnings: BTreeMap::new(),
        };
        let has_deletions = changes
            .iter()
            .any(|change| change.kind == ChangeKind::Deleted);
        let selected = changes;
        let mut changes = changes
            .iter()
            .filter(|change| change.kind != ChangeKind::Deleted)
            .peekable();
        if changes.peek().is_none() && (source.r#type == "local_directory" || !has_deletions) {
            return Ok(output);
        }
        let adapter = target.adapter.clone().ok_or_else(|| {
            AppError::new(
                "target_needs_configuration",
                "Configure this publishing target before previewing a release",
            )
        })?;
        let github_pages = adapter == PublishingAdapter::GithubPages;
        let template = Template::new(adapter, target.layout.clone());
        let local = (source.r#type == "local_directory")
            .then(|| LocalReader::new(&source.path))
            .transpose()
            .map_err(|_| AppError::new("not_readable", "Source directory cannot be read"))?;
        let remote = if local.is_none() {
            Some((FeishuSource::parse(&source.path)?, FeishuClient::new(auth)?))
        } else {
            None
        };
        if let Some((_, client)) = &remote {
            for change in selected
                .iter()
                .filter(|change| change.kind == ChangeKind::Deleted)
            {
                let token = change
                    .source_identity
                    .strip_prefix("feishu.docx:")
                    .filter(|token| valid_token(token))
                    .ok_or_else(|| {
                        AppError::new(
                            "release_preview_invalidated",
                            "飞书文档标识已变化，请重新检查。",
                        )
                    })?;
                match client.document_title(token) {
                    Err(error) if error.code == "feishu_document_deleted" => {}
                    Err(error) => return Err(error),
                    Ok(_) => {
                        return Err(AppError::new(
                            "release_preview_invalidated",
                            "飞书文档仍可访问，请重新检查后再发布。",
                        ))
                    }
                }
            }
        }
        let mut remote_bytes = 0_usize;
        for change in changes {
            let mut article = if let Some(reader) = &local {
                let file = reader
                    .read_file(Path::new(&change.source_path))
                    .map_err(|_| {
                        AppError::new("not_readable", "Selected source content cannot be read")
                    })?;
                content::normalize_local_markdown(change.source_identity.clone(), &file.content)
                    .map_err(|_| {
                        AppError::new(
                            "invalid_content",
                            "Selected source content cannot be normalized",
                        )
                    })?
            } else if let Some((source, client)) = &remote {
                let article = super::feishu::read_article(
                    client,
                    source,
                    &change.source_path,
                    &change.source_identity,
                )?;
                if change.snapshot.as_ref().is_none_or(|snapshot| {
                    snapshot.fingerprint != fingerprint::for_article(&article)
                }) {
                    return Err(AppError::new(
                        "release_preview_invalidated",
                        "飞书文档自上次检查后已变化，请重新检查。",
                    ));
                }
                article
            } else {
                unreachable!()
            };
            if !article.warnings.is_empty() {
                output.warnings.insert(
                    change.id.clone(),
                    article
                        .warnings
                        .iter()
                        .map(|warning| warning.message.clone())
                        .collect(),
                );
            }
            let rendered = template.render_article(&article).map_err(|_| {
                AppError::new(
                    "invalid_article",
                    "Selected article cannot be rendered for this target",
                )
            })?;
            let mut files = FileSet::default();
            let mut body = article.markdown.as_str().to_owned();
            for resource in &article.resources {
                let mut target_path = target
                    .layout
                    .resource_path(&rendered.slug, &resource.source_path)
                    .map_err(|_| {
                        AppError::new(
                            "invalid_resource",
                            "A referenced resource cannot be rendered",
                        )
                    })?;
                let contents = if let Some(reader) = &local {
                    reader
                        .read_bytes(Path::new(&resource.source_path))
                        .map_err(|_| {
                            AppError::new("not_readable", "A referenced resource cannot be read")
                        })?
                } else {
                    let (_, client) = remote.as_ref().expect("source has a reader");
                    let (bytes, content_type) = client.asset(&resource.source_path)?;
                    remote_bytes += bytes.len();
                    if remote_bytes > 128 * 1024 * 1024 {
                        return Err(AppError::new(
                            "feishu_size_limit",
                            "本次发布的飞书素材超过 128 MB，请分批发布。",
                        ));
                    }
                    if resource.kind == ResourceKind::Image {
                        target_path.set_extension(assets::extension(content_type.as_deref()));
                    }
                    let link = if github_pages {
                        format!(
                            "{{{{ '/{}' | relative_url }}}}",
                            relative_link(Path::new("index.md"), &target_path)
                        )
                    } else {
                        relative_link(&rendered.path, &target_path)
                    };
                    body = body.replace(
                        &format!("](easyblog-media:{})", resource.source_path),
                        &format!("](<{link}>)"),
                    );
                    bytes
                };
                insert(
                    &mut files,
                    PlannedFile {
                        path: target_path,
                        contents: PlannedFileContents::Binary(contents),
                    },
                )?;
            }
            let markdown = if remote.is_some() {
                article.markdown = content::Markdown::normalize(&body);
                template
                    .render_article(&article)
                    .map_err(|_| {
                        AppError::new(
                            "invalid_article",
                            "Selected article cannot be rendered for this target",
                        )
                    })?
                    .markdown
            } else {
                rendered.markdown
            };
            insert(
                &mut files,
                PlannedFile {
                    path: rendered.path,
                    contents: PlannedFileContents::Text(markdown),
                },
            )?;
            output.by_change.insert(change.id.clone(), files);
        }
        Ok(output)
    }

    #[cfg(test)]
    pub fn empty() -> Self {
        Self {
            by_change: BTreeMap::new(),
            warnings: BTreeMap::new(),
        }
    }

    pub fn for_change(&self, change: &Change) -> &[PlannedFile] {
        self.by_change.get(&change.id).map_or(&[], FileSet::files)
    }

    pub fn combined(&self) -> AppResult<FileSet> {
        let mut output = FileSet::default();
        for file in self.by_change.values().flat_map(FileSet::files) {
            insert(&mut output, file.clone())?;
        }
        Ok(output)
    }
}

pub fn insert(files: &mut FileSet, file: PlannedFile) -> AppResult<()> {
    files.insert(file).map_err(|_| {
        AppError::new(
            "target_path_conflict",
            "Multiple changes write the same target path",
        )
    })
}

fn relative_link(from: &Path, to: &Path) -> String {
    let from: Vec<_> = from
        .parent()
        .unwrap_or_else(|| Path::new(""))
        .components()
        .collect();
    let to: Vec<_> = to.components().collect();
    let common = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
    let mut result = "../".repeat(from.len() - common);
    for (i, part) in to[common..].iter().enumerate() {
        if i != 0 {
            result.push('/');
        }
        for byte in part.as_os_str().to_string_lossy().bytes() {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
                result.push(char::from(byte));
            } else {
                result.push_str(&format!("%{byte:02X}"));
            }
        }
    }
    result
}
