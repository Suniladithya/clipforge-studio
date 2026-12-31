//! Video export commands. The destination is picked in a native dialog opened
//! here; the UI only gets a token for it, so it can never make the app write
//! anywhere the user didn't choose.

use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::commands::render::sanitize_name;
use crate::error::{AppError, AppResult};
use crate::models::export::{ExportPlan, ExportSettings};
use crate::services::export::{self, DbMedia};
use crate::state::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Destination {
    pub token: u64,
    pub path: String,
    pub file_name: String,
}

#[derive(Serialize)]
pub struct Capabilities {
    /// Intel Quick Sync H.264 encoding works on this machine.
    pub qsv: bool,
}

/// Opens the save dialog for an MP4. Returns a token for the chosen path, or None if cancelled.
#[tauri::command]
pub async fn choose_export_destination(app: AppHandle, state: State<'_, AppState>, suggested_name: String) -> AppResult<Option<Destination>> {
    let dialog = app.dialog().file().add_filter("MP4 video", &["mp4"]).set_title("Export video").set_file_name(sanitize_name(&suggested_name, "mp4"));
    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_save_file())
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let Some(picked) = picked else { return Ok(None) };
    let mut path = picked.into_path().map_err(|e| AppError::InvalidInput(e.to_string()))?;
    if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("mp4")) != Some(true) {
        path.set_extension("mp4");
    }
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let token = NEXT.fetch_add(1, Ordering::Relaxed);
    let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let shown = path.to_string_lossy().into_owned();
    state.destinations.lock().map_err(|_| AppError::Internal("state poisoned".into()))?.insert(token, path);
    Ok(Some(Destination { token, path: shown, file_name }))
}

/// Starts rendering `plan` to the destination behind `token`. Progress and the
/// result arrive as `export-progress` / `export-finished` events.
#[tauri::command]
pub fn start_export(state: State<'_, AppState>, token: u64, plan: ExportPlan, settings: ExportSettings) -> AppResult<u64> {
    if settings.encoder == crate::models::export::VideoEncoder::Qsv && !export::qsv_available() {
        return Err(AppError::InvalidInput("Intel Quick Sync is not available on this computer".into()));
    }
    let dest = state
        .destinations
        .lock()
        .map_err(|_| AppError::Internal("state poisoned".into()))?
        .get(&token)
        .cloned()
        .ok_or_else(|| AppError::InvalidInput("choose where to save the video first".into()))?;
    state.exports.start(plan, settings, dest, Box::new(DbMedia(state.db.clone())))
}

#[tauri::command]
pub fn cancel_export(state: State<'_, AppState>, job_id: u64) -> bool {
    state.exports.cancel(job_id)
}

/// Writes subtitles (SRT text) next to a finished export, as `<video>.srt`.
#[tauri::command]
pub fn write_export_subtitles(state: State<'_, AppState>, job_id: u64, text: String) -> AppResult<String> {
    if text.len() > 5 * 1024 * 1024 {
        return Err(AppError::InvalidInput("too many subtitles".into()));
    }
    let video = state.exports.finished_path(job_id).ok_or_else(|| AppError::NotFound("that export has no file".into()))?;
    let path = video.with_extension("srt");
    std::fs::write(&path, text.as_bytes()).map_err(|e| AppError::Io(format!("could not write {}: {e}", path.display())))?;
    Ok(path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
}

/// Opens Explorer with a finished export selected.
#[tauri::command]
pub fn reveal_export(state: State<'_, AppState>, job_id: u64) -> AppResult<()> {
    let path = state.exports.finished_path(job_id).ok_or_else(|| AppError::NotFound("that export has no file".into()))?;
    if !path.is_file() {
        return Err(AppError::NotFound(format!("{} no longer exists", path.display())));
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{}\"", path.display()))
            .spawn()
            .map_err(|e| AppError::Io(e.to_string()))?;
    }
    #[cfg(not(windows))]
    let _ = path;
    Ok(())
}

#[tauri::command]
pub async fn export_capabilities() -> AppResult<Capabilities> {
    let qsv = tauri::async_runtime::spawn_blocking(export::qsv_available).await.map_err(|e| AppError::Internal(e.to_string()))?;
    Ok(Capabilities { qsv })
}
