//! Project document persistence. The UI owns the timeline model and saves it
//! (debounced) after every edit; Rust validates and stores it in SQLite.

use tauri::State;

use crate::db::project_repo::{self, ProjectRecord};
use crate::db::DEFAULT_PROJECT_ID;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

#[tauri::command]
pub async fn load_project(state: State<'_, AppState>) -> AppResult<ProjectRecord> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || project_repo::load(&*db.conn()?, DEFAULT_PROJECT_ID))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn save_project(state: State<'_, AppState>, document: String) -> AppResult<()> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || project_repo::save(&*db.conn()?, DEFAULT_PROJECT_ID, &document))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}
