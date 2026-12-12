use super::keychain::{entry, unavailable};
use crate::shared::errors::AppResult;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub(crate) struct FeishuCredentials {
    pub client_id: String,
    pub client_secret: String,
    pub refresh_token: String,
}

// Windows Credential Manager uses chunks. macOS also used this format before
// consolidation, so retain the reader until those credentials are refreshed.
const RECORD: &str = "connection";
#[cfg(not(target_os = "macos"))]
const CHUNK_SIZE: usize = 1024;
#[cfg(target_os = "macos")]
const MAC_RECORD: &str = "credentials-v2";
const MAX_CHUNKS: usize = 32;

fn location() -> AppResult<Option<(String, usize)>> {
    let value = match entry(RECORD)?.get_password() {
        Ok(value) => value,
        Err(keyring::Error::NoEntry) => return Ok(None),
        Err(_) => return Err(unavailable()),
    };
    let (slot, count) = value.split_once(':').ok_or_else(unavailable)?;
    let count = count.parse::<usize>().map_err(|_| unavailable())?;
    if !matches!(slot, "a" | "b") || !(1..=MAX_CHUNKS).contains(&count) {
        return Err(unavailable());
    }
    Ok(Some((slot.to_owned(), count)))
}

pub(crate) fn load() -> AppResult<Option<FeishuCredentials>> {
    #[cfg(target_os = "macos")]
    match entry(MAC_RECORD)?.get_secret() {
        Ok(bytes) => {
            return serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|_| unavailable())
        }
        Err(keyring::Error::NoEntry) => {}
        Err(_) => return Err(unavailable()),
    }

    let Some((slot, count)) = location()? else {
        return Ok(None);
    };
    let mut bytes = Vec::new();
    for i in 0..count {
        bytes.extend(
            entry(&format!("{slot}-{i}"))?
                .get_secret()
                .map_err(|_| unavailable())?,
        );
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| unavailable())
}

#[cfg(target_os = "macos")]
pub(crate) fn connected() -> AppResult<bool> {
    use super::keychain::exists;

    Ok(exists(MAC_RECORD)? || exists(RECORD)?)
}

#[cfg(target_os = "macos")]
pub(crate) fn save(credentials: &FeishuCredentials) -> AppResult<()> {
    use super::keychain::FEISHU_SERVICE;

    let bytes = serde_json::to_vec(credentials).map_err(|_| unavailable())?;
    // The native update writes the record without first reading its old payload.
    // Leave legacy items in place; querying or deleting them during save can
    // cause more prompts, and a migrated refresh token is already rotated.
    security_framework::passwords::set_generic_password(FEISHU_SERVICE, MAC_RECORD, &bytes)
        .map_err(|_| unavailable())
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn connected() -> AppResult<bool> {
    Ok(location()?.is_some())
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn save(credentials: &FeishuCredentials) -> AppResult<()> {
    let previous = location()?;
    let slot = if previous.as_ref().is_some_and(|(slot, _)| slot == "a") {
        "b"
    } else {
        "a"
    };
    let bytes = serde_json::to_vec(credentials).map_err(|_| unavailable())?;
    let chunks = bytes.chunks(CHUNK_SIZE);
    let count = chunks.len();
    if count > MAX_CHUNKS {
        return Err(unavailable());
    }
    for (i, chunk) in chunks.enumerate() {
        entry(&format!("{slot}-{i}"))?
            .set_secret(chunk)
            .map_err(|_| unavailable())?;
    }
    entry(RECORD)?
        .set_password(&format!("{slot}:{count}"))
        .map_err(|_| unavailable())?;
    if let Some((old, count)) = previous {
        for i in 0..count {
            if let Ok(old_entry) = entry(&format!("{old}-{i}")) {
                let _ = old_entry.delete_credential();
            }
        }
    }
    Ok(())
}
