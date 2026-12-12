use crate::actions;
use crate::app::state::AppState;
use crate::shared::errors::AppResult;
use crate::sources::source::Source;
use tauri::State;

#[tauri::command]
pub fn add_source(
    state: State<'_, AppState>,
    path: String,
    name: Option<String>,
) -> AppResult<Source> {
    actions::add_source::execute(&state.sources, path, name)
}

#[tauri::command]
pub fn list_sources(state: State<'_, AppState>) -> AppResult<Vec<Source>> {
    actions::list_sources::execute(&state.sources)
}

#[tauri::command]
pub async fn feishu_authorization_status(
    state: State<'_, AppState>,
) -> AppResult<crate::providers::feishu::auth::AuthorizationStatus> {
    let auth = state.feishu.clone();
    tauri::async_runtime::spawn_blocking(move || auth.status())
        .await
        .map_err(feishu_task_error)?
}

#[tauri::command]
pub fn open_feishu_developer_console() -> AppResult<()> {
    open::that_detached("https://open.feishu.cn/app").map_err(|_| {
        crate::shared::errors::AppError::new(
            "feishu_browser",
            "无法打开系统浏览器，请手动访问 open.feishu.cn/app。",
        )
    })
}

#[tauri::command]
pub async fn start_feishu_authorization(
    state: State<'_, AppState>,
    client_id: String,
    client_secret: String,
    browse_drive: Option<bool>,
) -> AppResult<()> {
    let auth = state.feishu.clone();
    tauri::async_runtime::spawn_blocking(move || {
        auth.start(client_id, client_secret, browse_drive.unwrap_or(false))
    })
    .await
    .map_err(feishu_task_error)?
}

#[tauri::command]
pub async fn browse_feishu_sources(
    state: State<'_, AppState>,
    location: crate::providers::feishu::discovery::Location,
    cursor: Option<String>,
) -> AppResult<crate::providers::feishu::discovery::BrowsePage> {
    let auth = state.feishu.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let client = crate::providers::feishu::FeishuClient::new(&auth)?;
        crate::providers::feishu::discovery::browse(&client, location, cursor)
    })
    .await
    .map_err(feishu_task_error)?
}

#[tauri::command]
pub async fn add_feishu_source(
    state: State<'_, AppState>,
    url: String,
    name: Option<String>,
) -> AppResult<Source> {
    let auth = state.feishu.clone();
    let sources = state.sources.clone();
    tauri::async_runtime::spawn_blocking(move || {
        actions::add_source::add_feishu(&sources, &auth, url, name)
    })
    .await
    .map_err(feishu_task_error)?
}

fn feishu_task_error(_: tauri::Error) -> crate::shared::errors::AppError {
    crate::shared::errors::AppError::new("feishu_task_failed", "飞书操作未能完成，请重试。")
}
