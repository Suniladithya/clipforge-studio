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
use crate::state::AppState;

/// Event the UI listens to for import progress.
pub const ASSET_UPDATED_EVENT: &str = "media://asset-updated";

/// Forwards finished assets from the worker threads to the UI.
struct EventNotifier(AppHandle);

impl AssetNotifier for EventNotifier {
    fn asset_updated(&self, asset: &MediaAsset) {
        if let Err(e) = self.0.emit(ASSET_UPDATED_EVENT, asset) {
            eprintln!("[media] could not notify UI: {e}");
        }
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

    let db = Db::open(&data_dir.join("clipforge.db"))?;
    let notifier = Arc::new(EventNotifier(app.handle().clone()));
    let importer = ImportService::start(db.clone(), thumbs_dir, notifier, media_worker_count())?;
    let resumed = importer.resume_interrupted()?;
    if resumed > 0 {
        eprintln!("[media] resuming {resumed} interrupted import(s)");
    }
    Ok(AppState { db, importer })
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
            commands::project::load_project,
            commands::project::save_project,
        ])
        .run(tauri::generate_context!())
        .expect("error while running ClipForge Studio");
}
