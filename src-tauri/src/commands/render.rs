//! Frame rendering commands (the final renderer; full export comes later).

use std::path::PathBuf;

use tauri::ipc::Response;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::db::{media_repo, Db};
use crate::error::{AppError, AppResult};
use crate::models::render::RenderFrameRequest;
use crate::services::render::{self, MediaResolver, Original};
use crate::state::AppState;

struct DbMedia(Db);

impl MediaResolver for DbMedia {
    fn original(&self, asset_id: i64) -> AppResult<Original> {
        let asset = media_repo::get(&*self.0.conn()?, asset_id)?
            .ok_or_else(|| AppError::NotFound(format!("media {asset_id} is not in the project")))?;
        let path = PathBuf::from(&asset.file_path);
        if !path.is_file() {
            return Err(AppError::NotFound(format!("{} is offline", asset.file_name)));
        }
        Ok(Original { path, frame_rate: asset.frame_rate })
    }
}

async fn render(state: &AppState, request: RenderFrameRequest) -> AppResult<Vec<u8>> {
    let db = state.db.clone();
    let dir = state.render_dir.clone();
    tauri::async_runtime::spawn_blocking(move || render::render_frame(&request, &DbMedia(db), &dir))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

/// Renders one frame from the original media and returns the PNG bytes.
#[tauri::command]
pub async fn render_frame(state: State<'_, AppState>, request: RenderFrameRequest) -> AppResult<Response> {
    Ok(Response::new(render(&state, request).await?))
}

/// Asks the user where to save, renders the frame and writes the PNG there.
/// Returns the saved path, or None if the user cancelled.
#[tauri::command]
pub async fn export_frame(
    app: AppHandle,
    state: State<'_, AppState>,
    request: RenderFrameRequest,
    suggested_name: String,
) -> AppResult<Option<String>> {
    request.validate()?;
    let name: String = suggested_name
        .chars()
        .map(|c| if c.is_alphanumeric() || " -_.()".contains(c) { c } else { '_' })
        .take(120)
        .collect();
    let name = if name.to_ascii_lowercase().ends_with(".png") { name } else { format!("{name}.png") };
    let dialog = app.dialog().file().add_filter("PNG image", &["png"]).set_file_name(&name);
    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_save_file())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let Some(picked) = picked else { return Ok(None) };
    let mut path = picked.into_path().map_err(|e| AppError::InvalidInput(e.to_string()))?;
    if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("png")) != Some(true) {
        path.set_extension("png");
    }
    let png = render(&state, request).await?;
    std::fs::write(&path, png)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}
