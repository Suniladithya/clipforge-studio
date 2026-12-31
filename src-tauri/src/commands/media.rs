//! Media library commands. Each runs its work on a blocking thread so the
//! UI thread never waits on disk or database I/O.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::db::media_repo;
use crate::error::{AppError, AppResult};
use crate::models::media::{ImportResult, MediaAsset, MediaKind};
use crate::services::waveform;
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
    let project = state.project_id();
    blocking(move || importer.import(project, paths)).await
}

#[tauri::command]
pub async fn list_media(state: State<'_, AppState>) -> AppResult<Vec<MediaAsset>> {
    let db = state.db.clone();
    let project = state.project_id();
    blocking(move || media_repo::list(&*db.conn()?, project)).await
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

/// The asset must belong to the open project.
fn owned(state: &AppState, id: i64) -> AppResult<MediaAsset> {
    let asset = media_repo::get(&*state.db.conn()?, id)?.ok_or_else(|| AppError::NotFound(format!("media asset {id}")))?;
    if asset.project_id != state.project_id() {
        return Err(AppError::NotFound(format!("media asset {id}")));
    }
    Ok(asset)
}

fn extensions(kind: MediaKind) -> &'static [&'static str] {
    match kind {
        MediaKind::Video => &["mp4", "mov", "mkv", "avi", "webm"],
        MediaKind::Audio => &["mp3", "wav", "aac"],
        MediaKind::Image => &["png", "jpg", "jpeg", "webp"],
    }
}

/// Asks for the new location of one asset and relinks it. None if cancelled.
#[tauri::command]
pub async fn relink_media(app: AppHandle, state: State<'_, AppState>, id: i64) -> AppResult<Option<MediaAsset>> {
    let asset = owned(&state, id)?;
    let mut dialog = app
        .dialog()
        .file()
        .add_filter(format!("{} files", asset.kind.as_str()), extensions(asset.kind))
        .set_title(format!("Locate {}", asset.file_name));
    if let Some(dir) = Path::new(&asset.file_path).parent().filter(|d| d.is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    let picked = blocking(move || Ok(dialog.blocking_pick_file())).await?;
    let Some(picked) = picked else { return Ok(None) };
    let path = picked.into_path().map_err(|e| AppError::InvalidInput(e.to_string()))?;
    let importer = state.importer.clone();
    blocking(move || importer.relink(id, &path)).await.map(Some)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderRelink {
    pub relinked: Vec<MediaAsset>,
    /// Missing assets with no match in the folder.
    pub not_found: Vec<i64>,
}

const SEARCH_MAX_DEPTH: usize = 6;
const SEARCH_MAX_ENTRIES: usize = 100_000;

/// Files under `root` (bounded), by lower-case file name.
fn index_folder(root: &Path) -> std::collections::HashMap<String, Vec<PathBuf>> {
    let mut found: std::collections::HashMap<String, Vec<PathBuf>> = std::collections::HashMap::new();
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    let mut seen = 0;
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            seen += 1;
            if seen > SEARCH_MAX_ENTRIES {
                return found;
            }
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() && !ft.is_symlink() && depth < SEARCH_MAX_DEPTH {
                stack.push((e.path(), depth + 1));
            } else if ft.is_file() {
                found.entry(e.file_name().to_string_lossy().to_lowercase()).or_default().push(e.path());
            }
        }
    }
    found
}

/// Asks for a folder and relinks every missing asset found in it (or its
/// subfolders) by file name, preferring a file of the same size.
#[tauri::command]
pub async fn relink_folder(app: AppHandle, state: State<'_, AppState>) -> AppResult<Option<FolderRelink>> {
    let dialog = app.dialog().file().set_title("Find missing media in folder");
    let picked = blocking(move || Ok(dialog.blocking_pick_folder())).await?;
    let Some(picked) = picked else { return Ok(None) };
    let root = picked.into_path().map_err(|e| AppError::InvalidInput(e.to_string()))?;
    let (db, importer, project) = (state.db.clone(), state.importer.clone(), state.project_id());
    blocking(move || {
        let missing: Vec<MediaAsset> = media_repo::list(&*db.conn()?, project)?.into_iter().filter(|a| a.missing).collect();
        let index = index_folder(&root);
        let mut out = FolderRelink { relinked: Vec::new(), not_found: Vec::new() };
        for a in missing {
            let candidates = index.get(&a.file_name.to_lowercase());
            let pick = candidates.and_then(|c| {
                c.iter()
                    .find(|p| std::fs::metadata(p).map(|m| m.len() == a.file_size).unwrap_or(false))
                    .or_else(|| c.first())
            });
            match pick.map(|p| importer.relink(a.id, p)) {
                Some(Ok(asset)) => out.relinked.push(asset),
                _ => out.not_found.push(a.id),
            }
        }
        Ok(Some(out))
    })
    .await
}

/// Waveform peaks of an asset's audio: one byte (0..255) per 10 ms, as raw bytes.
#[tauri::command]
pub async fn media_waveform(state: State<'_, AppState>, id: i64) -> AppResult<tauri::ipc::Response> {
    let asset = owned(&state, id)?;
    if asset.kind == MediaKind::Image {
        return Err(AppError::InvalidInput("pictures have no audio".into()));
    }
    // The original has the best audio; while it is missing, fall back to the proxy.
    let src = if !asset.missing {
        PathBuf::from(&asset.file_path)
    } else if let Some(p) = asset.proxy_path.filter(|p| Path::new(p).is_file()) {
        PathBuf::from(p)
    } else {
        return Err(AppError::NotFound("the media file is missing".into()));
    };
    let dir = state.waveform_dir.clone();
    let peaks = blocking(move || waveform::peaks(id, &src, &dir)).await?;
    Ok(tauri::ipc::Response::new(peaks))
}

/// Starts making the reversed preview copy of an asset (for reversed clips).
#[tauri::command]
pub async fn request_reverse(state: State<'_, AppState>, id: i64) -> AppResult<MediaAsset> {
    owned(&state, id)?;
    let proxies = state.proxies.clone();
    blocking(move || proxies.request_reverse(id)).await
}
