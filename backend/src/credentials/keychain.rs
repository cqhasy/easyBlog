use crate::shared::errors::{AppError, AppResult};

pub(super) const FEISHU_SERVICE: &str = "com.easyblog.app.feishu";

pub(crate) fn entry(account: &str) -> AppResult<keyring::Entry> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    return keyring::Entry::new(FEISHU_SERVICE, account).map_err(|_| unavailable());

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = account;
        Err(unavailable())
    }
}

#[cfg(target_os = "macos")]
pub(super) fn exists(account: &str) -> AppResult<bool> {
    use security_framework::item::{ItemClass, ItemSearchOptions};
    use security_framework::os::macos::keychain::{SecKeychain, SecPreferencesDomain};

    let keychain =
        SecKeychain::default_for_domain(SecPreferencesDomain::User).map_err(|_| unavailable())?;
    // Query the item attributes only. Asking for password data would present
    // a keychain prompt even when the caller only needs connection status.
    match ItemSearchOptions::new()
        .keychains(&[keychain])
        .class(ItemClass::generic_password())
        .service(FEISHU_SERVICE)
        .account(account)
        .load_attributes(true)
        .search()
    {
        Ok(items) => Ok(!items.is_empty()),
        Err(error) if error.code() == -25300 => Ok(false), // errSecItemNotFound
        Err(_) => Err(unavailable()),
    }
}

pub(crate) fn unavailable() -> AppError {
    AppError::new(
        "feishu_keychain",
        "无法访问系统凭证存储。请解锁钥匙串或凭据管理器后重试。",
    )
}
