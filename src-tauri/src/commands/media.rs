//! Media library commands. Each runs its work on a blocking thread so the
//! UI thread never waits on disk or database I/O.

use tauri::State;

use crate::db::{media_repo, DEFAULT_PROJECT_ID};
use crate::error::{AppError, AppResult};
use crate::models::media::{ImportResult, MediaAsset};
use crate::state::AppState;

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

/// Validates the given paths and queues them for background processing.
/// Returns at once; progress arrives as `media://asset-updated` events.
#[tauri::command]
pub async fn import_media(state: State<'_, AppState>, paths: Vec<String>) -> AppResult<ImportResult> {
    let importer = state.importer.clone();
    blocking(move || importer.import(DEFAULT_PROJECT_ID, paths)).await
}

#[tauri::command]
pub async fn list_media(state: State<'_, AppState>) -> AppResult<Vec<MediaAsset>> {
    let db = state.db.clone();
    blocking(move || media_repo::list(&*db.conn()?, DEFAULT_PROJECT_ID)).await
}

/// Removes assets from the project. Original files on disk are kept.
#[tauri::command]
pub async fn remove_media(state: State<'_, AppState>, ids: Vec<i64>) -> AppResult<()> {
    let importer = state.importer.clone();
    blocking(move || importer.remove(&ids)).await
}

/// Re-runs metadata extraction and thumbnailing for one asset (e.g. after an error).
#[tauri::command]
pub async fn retry_media(state: State<'_, AppState>, id: i64) -> AppResult<MediaAsset> {
    let importer = state.importer.clone();
    blocking(move || importer.retry(id)).await
}

/// Re-queues the playback proxy for one asset (after a proxy error).
#[tauri::command]
pub async fn retry_proxy(state: State<'_, AppState>, id: i64) -> AppResult<MediaAsset> {
    let proxies = state.proxies.clone();
    blocking(move || proxies.retry(id)).await
}
