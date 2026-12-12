pub mod assets;
pub mod auth;
mod blocks;
pub mod discovery;
pub mod docs;
#[cfg(test)]
pub(crate) mod test_api;
pub mod wiki;

use std::{
    collections::HashSet,
    sync::Mutex,
    time::{Duration, Instant},
};

use crate::shared::errors::{AppError, AppResult};
use auth::{http_client, FeishuAuth};
use reqwest::{
    blocking::{Client, Response},
    StatusCode, Url,
};
use serde::{de::DeserializeOwned, Deserialize};

pub const DOCUMENT: &str = "feishu_document";
pub const WIKI: &str = "feishu_wiki_node";

pub struct FeishuSource {
    pub url: String,
    pub kind: &'static str,
    pub token: String,
}

impl FeishuSource {
    pub fn parse(value: &str) -> AppResult<Self> {
        let invalid = || {
            AppError::new(
                "invalid_feishu_link",
                "请输入飞书新版文档（/docx/）或知识库节点（/wiki/）的 HTTPS 链接。",
            )
        };
        let mut url = Url::parse(value.trim()).map_err(|_| invalid())?;
        let host = url.host_str().ok_or_else(invalid)?;
        if url.scheme() != "https"
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
            || !["feishu.cn", "larkoffice.com", "doubao.com"]
                .iter()
                .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")))
        {
            return Err(invalid());
        }
        let parts: Vec<_> = url.path().trim_end_matches('/').split('/').collect();
        let &["", kind, token] = parts.as_slice() else {
            return Err(invalid());
        };
        let kind = match kind {
            "docx" => DOCUMENT,
            "wiki" => WIKI,
            _ => return Err(invalid()),
        };
        if !valid_token(token) {
            return Err(invalid());
        }
        let token = token.to_owned();
        url.set_path(&format!("/{}/{token}", parts[1]));
        url.set_query(None);
        url.set_fragment(None);
        Ok(Self {
            url: url.into(),
            kind,
            token,
        })
    }
}

pub(crate) fn valid_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(super) fn network_error() -> AppError {
    AppError::new("feishu_network", "无法连接飞书服务，请检查网络后重试。")
}

pub(super) fn invalid_response() -> AppError {
    AppError::new("feishu_response", "飞书返回了不完整的内容，请稍后重试。")
}

pub struct FeishuClient<'a> {
    http: Client,
    auth: &'a FeishuAuth,
    token: Mutex<String>,
    #[cfg(test)]
    origin: Option<String>,
}

impl<'a> FeishuClient<'a> {
    pub fn new(auth: &'a FeishuAuth) -> AppResult<Self> {
        let http = http_client()?;
        let token = Mutex::new(auth.access(&http, None)?);
        Ok(Self {
            http,
            auth,
            token,
            #[cfg(test)]
            origin: auth.test_origin.clone(),
        })
    }

    fn get(&self, path: &str, query: &[(&str, &str)]) -> AppResult<(Response, String)> {
        let mut last = self
            .auth
            .requests
            .lock()
            .expect("Feishu request lock poisoned");
        if let Some(last) = *last {
            std::thread::sleep(Duration::from_millis(220).saturating_sub(last.elapsed()));
        }
        *last = Some(Instant::now());
        drop(last);
        let token = self
            .token
            .lock()
            .expect("Feishu token lock poisoned")
            .clone();
        let origin = "https://open.feishu.cn/open-apis";
        #[cfg(test)]
        let origin = self.origin.as_deref().unwrap_or(origin);
        let mut url = Url::parse(&format!("{origin}{path}")).map_err(|_| invalid_response())?;
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query.iter().copied());
        }
        let response = self
            .http
            .get(url)
            .bearer_auth(&token)
            .send()
            .map_err(|_| network_error())?;
        Ok((response, token))
    }

    fn refresh(&self, rejected: &str) -> AppResult<()> {
        let value = self.auth.access(&self.http, Some(rejected))?;
        *self.token.lock().expect("Feishu token lock poisoned") = value;
        Ok(())
    }

    fn json<T: DeserializeOwned>(&self, path: &str, query: &[(&str, &str)]) -> AppResult<T> {
        for attempt in 0..2 {
            let (response, token) = self.get(path, query)?;
            let status = response.status();
            if status.is_server_error() || status.as_u16() == 429 {
                return Err(api_error(status, None));
            }
            let envelope = read_json::<Envelope<T>>(response, 16 * 1024 * 1024);
            let code = envelope.as_ref().ok().map(|value| value.code);
            if attempt == 0 && access_expired(status, code) {
                self.refresh(&token)?;
                continue;
            }
            if !status.is_success() || code.is_some_and(|code| code != 0) {
                return Err(api_error(status, code));
            }
            return envelope?.data.ok_or_else(invalid_response);
        }
        unreachable!()
    }

    fn pages<T: DeserializeOwned>(&self, path: &str, query: &[(&str, &str)]) -> AppResult<Vec<T>> {
        let mut result = Vec::new();
        let mut seen = HashSet::new();
        let mut next = String::new();
        loop {
            let mut query = query.to_vec();
            if !next.is_empty() {
                query.push(("page_token", &next));
            }
            let page: Page<T> = self.json(path, &query)?;
            result.extend(page.items);
            if !page.has_more {
                return Ok(result);
            }
            next = page.page_token.ok_or_else(invalid_response)?;
            if next.is_empty() || !seen.insert(next.clone()) || seen.len() > 1000 {
                return Err(invalid_response());
            }
        }
    }
}

#[derive(Deserialize)]
struct Envelope<T> {
    code: i64,
    data: Option<T>,
}

#[derive(Deserialize)]
struct Page<T> {
    items: Vec<T>,
    has_more: bool,
    page_token: Option<String>,
}

fn read_json<T: DeserializeOwned>(response: Response, limit: u64) -> AppResult<T> {
    let bytes = read_bytes(response, limit)?;
    serde_json::from_slice(&bytes).map_err(|_| invalid_response())
}

fn read_bytes(response: Response, limit: u64) -> AppResult<Vec<u8>> {
    use std::io::Read;
    let mut bytes = Vec::new();
    response
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| network_error())?;
    if bytes.len() as u64 > limit {
        return Err(AppError::new(
            "feishu_size_limit",
            "飞书文档或附件超出同步大小限制。",
        ));
    }
    Ok(bytes)
}

fn access_expired(status: StatusCode, code: Option<i64>) -> bool {
    status == StatusCode::UNAUTHORIZED
        || matches!(code, Some(99991663 | 99991664 | 99991668 | 99991671))
}

fn api_error(status: StatusCode, code: Option<i64>) -> AppError {
    let code = code
        .filter(|code| *code != 0)
        .unwrap_or(i64::from(status.as_u16()));
    if code == 1770003 {
        return AppError::new("feishu_document_deleted", "飞书已确认此文档被删除。");
    }
    if matches!(code, 99991672 | 99991679) {
        return AppError::new(
            "feishu_permission_missing",
            format!("飞书未授予此操作所需的权限（{code}）。请发布应用权限后重新授权。"),
        );
    }
    if status == StatusCode::TOO_MANY_REQUESTS || code == 99991400 {
        AppError::new("feishu_rate_limit", "飞书请求过于频繁，请稍后重试。")
    } else {
        AppError::new("feishu_read_failed", format!("飞书内容读取失败（{code}）。请检查文档是否可访问、应用权限是否已发布，以及是否允许下载素材。"))
    }
}
