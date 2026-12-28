use std::path::PathBuf;
use std::sync::Arc;

use crate::db::Db;
use crate::services::media_import::ImportService;
use crate::services::proxy::ProxyService;

/// Long-lived backend state, registered with `app.manage()` at startup.
pub struct AppState {
    pub db: Db,
    pub importer: Arc<ImportService>,
    pub proxies: Arc<ProxyService>,
    /// Scratch folder for frame renders (rasters in, PNG out; deleted after each render).
    pub render_dir: PathBuf,
}
