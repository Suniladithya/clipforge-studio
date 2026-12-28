mod commands;
mod db;
mod error;
mod models;
mod services;
mod state;

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager};

use crate::db::Db;
use crate::models::media::MediaAsset;
use crate::services::media_import::{AssetNotifier, ImportService};
use crate::services::proxy::ProxyService;
use crate::state::AppState;

/// Event the UI listens to for import progress.
pub const ASSET_UPDATED_EVENT: &str = "media://asset-updated";
/// Event with `{ id, progress }` while a playback proxy is being encoded.
pub const PROXY_PROGRESS_EVENT: &str = "media://proxy-progress";

#[derive(serde::Serialize, Clone)]
struct ProxyProgress {
    id: i64,
    progress: f32,
}

/// Forwards finished assets from the worker threads to the UI.
struct EventNotifier(AppHandle);

impl AssetNotifier for EventNotifier {
    fn asset_updated(&self, asset: &MediaAsset) {
        if let Err(e) = self.0.emit(ASSET_UPDATED_EVENT, asset) {
            eprintln!("[media] could not notify UI: {e}");
        }
    }

    fn proxy_progress(&self, id: i64, progress: f32) {
        let _ = self.0.emit(PROXY_PROGRESS_EVENT, ProxyProgress { id, progress });
    }
}

/// 1 worker on 2-4 thread CPUs, 2 on larger ones. FFmpeg itself is multi-threaded.
fn media_worker_count() -> usize {
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2);
    if threads > 4 { 2 } else { 1 }
}

fn init_state(app: &tauri::App) -> Result<AppState, Box<dyn std::error::Error>> {
    // %LOCALAPPDATA%\com.clipforge.studio on Windows (not roaming: data can be large).
    let data_dir = app.path().app_local_data_dir()?;
    std::fs::create_dir_all(&data_dir)?;
    // Thumbnails are regenerable, so they live in the cache dir. Only this folder
    // is exposed to the UI through the asset protocol (see tauri.conf.json).
    let thumbs_dir = app.path().app_cache_dir()?.join("thumbnails");
    // Playback proxies: the only other folder the asset protocol may serve.
    let proxies_dir = app.path().app_cache_dir()?.join("proxies");

    let db = Db::open(&data_dir.join("clipforge.db"))?;
    let notifier = Arc::new(EventNotifier(app.handle().clone()));
    let proxies = ProxyService::start(db.clone(), proxies_dir, notifier.clone())?;
    let importer = ImportService::start(db.clone(), thumbs_dir, notifier, media_worker_count(), Some(proxies.clone()))?;
    let resumed = importer.resume_interrupted()?;
    if resumed > 0 {
        eprintln!("[media] resuming {resumed} interrupted import(s)");
    }
    let pending = proxies.resume()?;
    if pending > 0 {
        eprintln!("[proxy] {pending} preview proxy(ies) queued");
    }
    let render_dir = app.path().app_cache_dir()?.join("render");
    Ok(AppState { db, importer, proxies, render_dir })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let state = init_state(app)?;
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::system::get_system_info,
            commands::media::import_media,
            commands::media::list_media,
            commands::media::remove_media,
            commands::media::retry_media,
            commands::media::retry_proxy,
            commands::project::load_project,
            commands::project::save_project,
            commands::render::render_frame,
            commands::render::export_frame,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ClipForge Studio");
}
