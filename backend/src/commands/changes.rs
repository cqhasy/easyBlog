use crate::actions;
use crate::app::state::AppState;
use crate::changes::change_set::ChangeSet;
use crate::shared::errors::{AppError, AppResult};
use tauri::State;

#[tauri::command]
pub async fn scan_scope(state: State<'_, AppState>, scope_id: String) -> AppResult<ChangeSet> {
    let (sources, scopes, snapshots, changes, auth) = (
        state.sources.clone(),
        state.scopes.clone(),
        state.snapshots.clone(),
        state.changes.clone(),
        state.feishu.clone(),
    );
    tauri::async_runtime::spawn_blocking(move || {
        actions::scan_scope::execute(&sources, &scopes, &snapshots, &changes, scope_id, &auth)
    })
    .await
    .map_err(|_| AppError::new("scan_task_failed", "无法完成同步检查，请重试。"))?
}

#[tauri::command]
pub fn list_changes(
    state: State<'_, AppState>,
    scope_id: String,
) -> AppResult<Vec<crate::changes::change::Change>> {
    state
        .changes
        .list(&scope_id)
        .map_err(|_| AppError::new("storage_error", "Changes could not be loaded"))
}
