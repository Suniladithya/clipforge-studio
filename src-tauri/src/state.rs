use std::sync::Arc;

use crate::db::Db;
use crate::services::media_import::ImportService;

/// Long-lived backend state, registered with `app.manage()` at startup.
pub struct AppState {
    pub db: Db,
    pub importer: Arc<ImportService>,
}
