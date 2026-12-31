use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use crate::db::Db;
use crate::services::export::ExportService;
use crate::services::media_import::ImportService;
use crate::services::proxy::ProxyService;

/// Long-lived backend state, registered with `app.manage()` at startup.
pub struct AppState {
    pub db: Db,
    pub importer: Arc<ImportService>,
    pub proxies: Arc<ProxyService>,
    /// Scratch folder for frame renders (rasters in, PNG out; deleted after each render).
    pub render_dir: PathBuf,
    pub exports: Arc<ExportService>,
    /// Export destinations the user picked in the save dialog, by token.
    pub destinations: Mutex<HashMap<u64, PathBuf>>,
    /// The open project's row (persisted as app_state.current_project_id).
    pub current_project: AtomicI64,
    /// The previous run ended without a clean exit (crash, power loss, killed).
    pub unclean_start: bool,
    /// Cached waveform peaks.
    pub waveform_dir: PathBuf,
}

impl AppState {
    pub fn project_id(&self) -> i64 {
        self.current_project.load(Ordering::SeqCst)
    }
}
