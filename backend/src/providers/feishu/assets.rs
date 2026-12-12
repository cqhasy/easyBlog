use super::{
    access_expired, api_error, invalid_response, read_bytes, read_json, valid_token, Envelope,
    FeishuClient,
};
use crate::shared::errors::AppResult;
use serde_json::Value;

impl FeishuClient<'_> {
    pub fn asset(&self, path: &str) -> AppResult<(Vec<u8>, Option<String>)> {
        let token = path
            .split_once('/')
            .map(|(token, _)| token)
            .filter(|token| valid_token(token))
            .ok_or_else(invalid_response)?;
        let path = format!("/drive/v1/medias/{token}/download");
        for attempt in 0..2 {
            let (response, access) = self.get(&path, &[])?;
            let status = response.status();
            if status.is_success() {
                let content_type = response
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|header| header.to_str().ok())
                    .map(str::to_owned);
                return Ok((read_bytes(response, 32 * 1024 * 1024)?, content_type));
            }
            let code = read_json::<Envelope<Value>>(response, 64 * 1024)
                .ok()
                .map(|body| body.code);
            if attempt == 0 && access_expired(status, code) {
                self.refresh(&access)?;
                continue;
            }
            return Err(api_error(status, code));
        }
        unreachable!()
    }
}

pub fn extension(content_type: Option<&str>) -> &'static str {
    match content_type.and_then(|value| value.split(';').next()) {
        Some("image/png") => "png",
        Some("image/jpeg") => "jpg",
        Some("image/gif") => "gif",
        Some("image/webp") => "webp",
        Some("image/svg+xml") => "svg",
        Some("image/bmp") => "bmp",
        Some("image/avif") => "avif",
        Some("image/tiff") => "tiff",
        _ => "bin",
    }
}
