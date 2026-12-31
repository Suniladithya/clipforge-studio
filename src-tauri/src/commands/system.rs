use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::services::tools::{self, probe_tool, ToolStatus};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    app_version: String,
    os: String,
    arch: String,
    ffmpeg: ToolStatus,
    ffprobe: ToolStatus,
}

/// Reports the app version and whether FFmpeg / FFprobe can be started (and
/// from where). `recheck` searches for them again first, e.g. after the user
/// installed FFmpeg. Runs on a blocking worker thread so the UI never stalls.
#[tauri::command]
pub async fn get_system_info(app: tauri::AppHandle, recheck: Option<bool>) -> AppResult<SystemInfo> {
    let app_version = app.package_info().version.to_string();

    tauri::async_runtime::spawn_blocking(move || {
        if recheck == Some(true) {
            tools::refresh();
        }
        SystemInfo {
        app_version,
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        ffmpeg: probe_tool("ffmpeg"),
        ffprobe: probe_tool("ffprobe"),
        }
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))
}
