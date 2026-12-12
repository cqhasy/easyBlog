use std::{
    io::{Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::blocking::Client;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::{
    credentials::feishu::{self, FeishuCredentials},
    shared::errors::{AppError, AppResult},
};

const AUTHORIZE: &str = "https://accounts.feishu.cn/open-apis/authen/v1/authorize";
// Feishu's authorization endpoint documents v2 for PKCE code exchange.
// A refresh does not carry a PKCE verifier and uses the v3 endpoint.
const EXCHANGE_TOKEN: &str = "https://open.feishu.cn/open-apis/authen/v2/oauth/token";
const REFRESH_TOKEN: &str = "https://accounts.feishu.cn/oauth/v3/token";
pub const REDIRECT_URI: &str = "http://localhost:8765/callback";
pub const SCOPES: &str =
    "offline_access docx:document:readonly docs:document.media:download wiki:wiki:readonly";
pub const DRIVE_SCOPE: &str = "space:document:retrieve";
const AUTH_WINDOW: Duration = Duration::from_secs(300);

#[derive(Clone, Serialize)]
pub struct AuthorizationStatus {
    pub connected: bool,
    pub pending: bool,
    pub error: Option<String>,
    pub redirect_uri: &'static str,
    pub scopes: String,
}

#[derive(Default)]
struct Session {
    pending: bool,
    error: Option<String>,
    access: Option<AccessToken>,
    credentials: Option<FeishuCredentials>,
}

struct AccessToken {
    value: String,
    expires: Instant,
}

#[derive(Default)]
pub struct FeishuAuth {
    session: Mutex<Session>,
    pub(super) requests: Mutex<Option<Instant>>,
    #[cfg(test)]
    pub(super) test_origin: Option<String>,
}

impl FeishuAuth {
    #[cfg(test)]
    pub(crate) fn for_test(origin: String) -> Self {
        Self {
            test_origin: Some(origin),
            session: Mutex::new(Session {
                access: Some(AccessToken {
                    value: "test-user-token".into(),
                    expires: Instant::now() + Duration::from_secs(600),
                }),
                ..Session::default()
            }),
            ..Self::default()
        }
    }

    pub fn status(&self) -> AppResult<AuthorizationStatus> {
        let session = self.session.lock().expect("Feishu session lock poisoned");
        Ok(AuthorizationStatus {
            connected: session.access.is_some() || feishu::connected()?,
            pending: session.pending,
            error: session.error.clone(),
            redirect_uri: REDIRECT_URI,
            scopes: format!("{SCOPES} {DRIVE_SCOPE}"),
        })
    }

    pub fn start(
        self: &Arc<Self>,
        client_id: String,
        client_secret: String,
        browse_drive: bool,
    ) -> AppResult<()> {
        let client_id = client_id.trim().to_owned();
        let client_secret = client_secret.trim().to_owned();
        if !client_id.starts_with("cli_")
            || !super::valid_token(&client_id)
            || client_secret.is_empty()
            || client_secret.len() > 512
        {
            return Err(AppError::new(
                "feishu_config",
                "请输入飞书自建应用的 App ID 和 App Secret。",
            ));
        }
        let mut session = self.session.lock().expect("Feishu session lock poisoned");
        if session.pending {
            return Err(AppError::new(
                "feishu_auth_pending",
                "浏览器中的飞书授权仍在进行。",
            ));
        }
        // Fail before opening the browser when secure storage is unavailable.
        feishu::connected()?;
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 8765)).map_err(|_| {
            AppError::new(
                "feishu_callback_port",
                "本机 8765 端口无法使用。请释放端口后重试。",
            )
        })?;
        listener
            .set_nonblocking(true)
            .map_err(|_| callback_failed())?;
        let state = Uuid::new_v4().to_string();
        let verifier = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        open::that_detached(
            authorization_url(&state, &verifier, &client_id, browse_drive).as_str(),
        )
        .map_err(|_| AppError::new("feishu_browser", "无法打开系统浏览器。"))?;
        session.pending = true;
        session.error = None;
        let auth = Arc::clone(self);
        std::thread::spawn(move || {
            let result = wait_for_callback(listener, &state).and_then(|code| {
                let mut credentials = FeishuCredentials {
                    client_id,
                    client_secret,
                    refresh_token: String::new(),
                };
                let response = token_request(
                    code_exchange(&http_client()?, &credentials, &code, &verifier),
                    false,
                )?;
                let mut session = auth.session.lock().expect("Feishu session lock poisoned");
                let access = save_tokens(&mut credentials, response)?;
                session.credentials = Some(credentials);
                session.access = Some(access);
                Ok(())
            });
            let mut session = auth.session.lock().expect("Feishu session lock poisoned");
            session.pending = false;
            session.error = result.err().map(|error| error.message);
        });
        Ok(())
    }

    pub(super) fn access(&self, http: &Client, rejected: Option<&str>) -> AppResult<String> {
        let mut session = self.session.lock().expect("Feishu session lock poisoned");
        if let Some(access) = &session.access {
            if access.expires > Instant::now() && rejected != Some(&access.value) {
                return Ok(access.value.clone());
            }
        }
        // Once loaded, the refresh credentials stay in this process. Rotating
        // the access token must not prompt for the same keychain item again.
        if session.credentials.is_none() {
            session.credentials = feishu::load()?;
        }
        let credentials = session
            .credentials
            .as_mut()
            .ok_or_else(|| AppError::new("feishu_not_connected", "请在设置中授权飞书。"))?;
        let response = token_request(
            http.post(REFRESH_TOKEN).json(&json!({
                "grant_type": "refresh_token", "client_id": credentials.client_id,
                "client_secret": credentials.client_secret, "refresh_token": credentials.refresh_token,
            })),
            true,
        )?;
        let access = save_tokens(credentials, response)?;
        let value = access.value.clone();
        session.access = Some(access);
        Ok(value)
    }
}

pub(super) fn http_client() -> AppResult<Client> {
    Client::builder()
        .timeout(Duration::from_secs(30))
        .connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| super::network_error())
}

#[derive(Deserialize)]
struct TokenResponse {
    code: i64,
    #[serde(default)]
    access_token: String,
    #[serde(default)]
    refresh_token: String,
    #[serde(default)]
    expires_in: u64,
    #[serde(default)]
    scope: String,
}

fn code_exchange(
    http: &Client,
    credentials: &FeishuCredentials,
    code: &str,
    verifier: &str,
) -> reqwest::blocking::RequestBuilder {
    http.post(EXCHANGE_TOKEN).json(&json!({
        "grant_type": "authorization_code", "client_id": credentials.client_id,
        "client_secret": credentials.client_secret, "code": code,
        "redirect_uri": REDIRECT_URI, "code_verifier": verifier,
    }))
}

fn token_request(
    request: reqwest::blocking::RequestBuilder,
    refreshing: bool,
) -> AppResult<TokenResponse> {
    let response = request.send().map_err(|_| super::network_error())?;
    let status = response.status();
    if status.is_server_error() || status.as_u16() == 429 {
        return Err(super::network_error());
    }
    let token: TokenResponse = super::read_json(response, 64 * 1024)?;
    if !status.is_success() || token.code != 0 {
        if token.code == 20049 && !refreshing {
            return Err(AppError::new(
                "feishu_pkce_failed",
                "飞书未通过本次授权请求的安全校验（20049）。请关闭旧的授权页面，在 easyBlog 重新发起授权。",
            ));
        }
        return Err(AppError::new(
            "feishu_authorization_failed",
            if refreshing {
                format!("飞书授权无法刷新（{}）。请重新授权后重试。", token.code)
            } else {
                format!(
                    "飞书授权失败（{}）。请检查应用凭证、权限和重定向 URL。",
                    token.code
                )
            },
        ));
    }
    Ok(token)
}

fn save_tokens(
    credentials: &mut FeishuCredentials,
    token: TokenResponse,
) -> AppResult<AccessToken> {
    if token.access_token.is_empty()
        || token.refresh_token.is_empty()
        || token.expires_in == 0
        || (!token.scope.is_empty()
            && !SCOPES
                .split_whitespace()
                .all(|scope| token.scope.split_whitespace().any(|item| item == scope)))
    {
        return Err(AppError::new(
            "feishu_scope_missing",
            "请开通并同意 easyBlog 所需的飞书权限，然后重新授权。",
        ));
    }
    credentials.refresh_token = token.refresh_token;
    feishu::save(credentials)?;
    Ok(AccessToken {
        value: token.access_token,
        expires: Instant::now()
            + Duration::from_secs(token.expires_in.min(86_400).saturating_sub(60)),
    })
}

fn authorization_url(state: &str, verifier: &str, client_id: &str, browse_drive: bool) -> Url {
    let scopes = if browse_drive {
        format!("{SCOPES} {DRIVE_SCOPE}")
    } else {
        SCOPES.into()
    };
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = Url::parse(AUTHORIZE).expect("valid Feishu authorization endpoint");
    url.query_pairs_mut().extend_pairs([
        ("client_id", client_id),
        ("response_type", "code"),
        ("redirect_uri", REDIRECT_URI),
        ("scope", &scopes),
        ("state", state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("prompt", "consent"),
    ]);
    url
}

fn callback_failed() -> AppError {
    AppError::new("feishu_callback_failed", "无法接收飞书授权结果，请重试。")
}

// Ignore unrelated or forged requests without consuming the pending login.
fn callback(target: &str, expected_state: &str) -> Option<AppResult<String>> {
    if !target.starts_with("/callback?") {
        return None;
    }
    let url = Url::parse(&format!("http://localhost{target}")).ok()?;
    let mut pairs = std::collections::HashMap::new();
    for (key, value) in url.query_pairs() {
        if pairs.insert(key, value).is_some() {
            return None;
        }
    }
    if pairs.get("state")?.as_ref() != expected_state {
        return None;
    }
    if pairs.contains_key("error") {
        return Some(Err(AppError::new(
            "feishu_auth_denied",
            "飞书授权未完成，可以重新发起授权。",
        )));
    }
    pairs
        .get("code")
        .filter(|code| super::valid_token(code))
        .map(|code| Ok(code.to_string()))
}

fn wait_for_callback(listener: TcpListener, state: &str) -> AppResult<String> {
    let deadline = Instant::now() + AUTH_WINDOW;
    while Instant::now() < deadline {
        match listener.accept() {
            Ok((mut stream, _)) => {
                let result = read_callback(&mut stream, state);
                let (status, text) = match &result {
                    Some(Ok(_)) => ("200 OK", "授权结果已送达，请返回 easyBlog 查看。"),
                    Some(Err(_)) => ("400 Bad Request", "授权未完成，请返回 easyBlog。"),
                    None => ("400 Bad Request", "无效的授权回调。"),
                };
                let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
                let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len());
                if let Some(result) = result {
                    return result;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(80))
            }
            Err(_) => return Err(callback_failed()),
        }
    }
    Err(AppError::new(
        "feishu_auth_timeout",
        "等待飞书授权超时，请重新发起授权。",
    ))
}

fn read_callback(stream: &mut TcpStream, state: &str) -> Option<AppResult<String>> {
    stream
        .set_read_timeout(Some(Duration::from_millis(400)))
        .ok()?;
    let mut request = Vec::new();
    let mut buf = [0; 1024];
    let deadline = Instant::now() + Duration::from_secs(1);
    while request.len() < 8192 && Instant::now() < deadline {
        let count = stream.read(&mut buf).ok()?;
        if count == 0 {
            return None;
        }
        request.extend_from_slice(&buf[..count]);
        if let Some(end) = request.windows(2).position(|pair| pair == b"\r\n") {
            let mut line = std::str::from_utf8(&request[..end])
                .ok()?
                .split_whitespace();
            if line.next() != Some("GET") {
                return None;
            }
            return callback(line.next()?, state);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_exchange_uses_feishus_pkce_endpoint_and_original_verifier() {
        // RFC 7636 Appendix B provides a known verifier/challenge pair.
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let url = authorization_url("test-state", verifier, "cli_test", false);
        let query: std::collections::HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(
            query["code_challenge"],
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        assert_eq!(query["code_challenge_method"], "S256");
        let credentials = FeishuCredentials {
            client_id: "cli_test".into(),
            client_secret: "test-secret".into(),
            refresh_token: String::new(),
        };
        let request = code_exchange(&http_client().unwrap(), &credentials, "test-code", verifier)
            .build()
            .unwrap();
        assert_eq!(
            request.url().as_str(),
            "https://open.feishu.cn/open-apis/authen/v2/oauth/token"
        );
        let body: serde_json::Value =
            serde_json::from_slice(request.body().and_then(|body| body.as_bytes()).unwrap())
                .unwrap();
        assert_eq!(body["code_verifier"], verifier);
        assert_eq!(body["redirect_uri"], query["redirect_uri"].as_ref());
    }

    #[test]
    fn callback_requires_the_current_state_and_exact_path() {
        assert!(callback("/other?state=s&code=c", "s").is_none());
        assert!(callback("/callback?state=wrong&code=c", "s").is_none());
        assert!(callback("/callback?state=s&state=wrong&code=c", "s").is_none());
        assert_eq!(
            callback("/callback?code=c&state=s", "s").unwrap().unwrap(),
            "c"
        );
        assert_eq!(
            callback("/callback?error=access_denied&state=s", "s")
                .unwrap()
                .unwrap_err()
                .code,
            "feishu_auth_denied"
        );
    }
}
