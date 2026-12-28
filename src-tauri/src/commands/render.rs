//! Single-frame rendering: the export renderer, for one frame.

use tauri::ipc::Response;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::error::{AppError, AppResult};
use crate::models::export::ExportPlan;
use crate::services::export::{self, DbMedia};
use crate::state::AppState;

async fn render(state: &AppState, plan: ExportPlan, frame: i64) -> AppResult<Vec<u8>> {
    let db = state.db.clone();
    let dir = state.render_dir.clone();
    tauri::async_runtime::spawn_blocking(move || export::render_png(&plan, frame, &DbMedia(db), &dir))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

/// Keeps a user-suggested file name to safe characters and the given extension.
pub fn sanitize_name(name: &str, ext: &str) -> String {
    let name: String = name.chars().map(|c| if c.is_alphanumeric() || " -_.()".contains(c) { c } else { '_' }).take(120).collect();
    let name = name.trim();
    let name = if name.is_empty() { "Untitled" } else { name };
    if name.to_ascii_lowercase().ends_with(&format!(".{ext}")) { name.into() } else { format!("{name}.{ext}") }
}

/// Renders frame `frame` of the plan from the original media; returns PNG bytes.
#[tauri::command]
pub async fn render_frame(state: State<'_, AppState>, plan: ExportPlan, frame: i64) -> AppResult<Response> {
    Ok(Response::new(render(&state, plan, frame).await?))
}

/// Asks where to save (native dialog, opened here so the window needs no file
/// access), renders the frame and writes the PNG. Returns the saved path, or
/// None if the user cancelled.
#[tauri::command]
pub async fn export_frame(
    app: AppHandle,
    state: State<'_, AppState>,
    plan: ExportPlan,
    frame: i64,
    suggested_name: String,
) -> AppResult<Option<String>> {
    plan.validate()?;
    let dialog = app.dialog().file().add_filter("PNG image", &["png"]).set_file_name(sanitize_name(&suggested_name, "png"));
    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_save_file())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let Some(picked) = picked else { return Ok(None) };
    let mut path = picked.into_path().map_err(|e| AppError::InvalidInput(e.to_string()))?;
    if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("png")) != Some(true) {
        path.set_extension("png");
    }
    let png = render(&state, plan, frame).await?;
    std::fs::write(&path, png)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}
