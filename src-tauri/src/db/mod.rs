//! SQLite project database: connection setup and schema migrations.

pub mod media_repo;
pub mod project_repo;
pub mod template_repo;

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::Connection;

use crate::error::{AppError, AppResult};

/// Shared connection. SQLite work here is tiny (single-row reads/writes), so one
/// connection behind a mutex is simpler and lighter than a pool.
#[derive(Clone)]
pub struct Db(Arc<Mutex<Connection>>);

impl Db {
    pub fn open(path: &Path) -> AppResult<Self> {
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> AppResult<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> AppResult<Self> {
        // WAL keeps reads from blocking on writes; NORMAL sync is safe with WAL.
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        migrate(&conn)?;
        Ok(Db(Arc::new(Mutex::new(conn))))
    }

    pub fn conn(&self) -> AppResult<MutexGuard<'_, Connection>> {
        self.0
            .lock()
            .map_err(|_| AppError::Internal("database lock poisoned".into()))
    }
}

/// Ordered schema migrations; `PRAGMA user_version` records how many have run.
const MIGRATIONS: &[&str] = &[
    // 1: projects + media assets
    "CREATE TABLE projects (
        id           INTEGER PRIMARY KEY,
        name         TEXT    NOT NULL,
        created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
     );
     -- Until project open/save exists, everything belongs to this default project.
     INSERT INTO projects (id, name) VALUES (1, 'Untitled Project');

     CREATE TABLE media_assets (
        id              INTEGER PRIMARY KEY,
        project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        file_path       TEXT    NOT NULL,
        file_name       TEXT    NOT NULL,
        kind            TEXT    NOT NULL CHECK (kind IN ('video','audio','image')),
        status          TEXT    NOT NULL CHECK (status IN ('processing','ready','error')),
        error           TEXT,
        file_size       INTEGER NOT NULL,
        duration_seconds REAL,
        width           INTEGER,
        height          INTEGER,
        frame_rate      REAL,
        video_codec     TEXT,
        audio_codec     TEXT,
        audio_channels  INTEGER,
        sample_rate     INTEGER,
        thumbnail_path  TEXT,
        imported_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
        UNIQUE (project_id, file_path)
     );
     CREATE INDEX idx_media_assets_project ON media_assets(project_id);",
    // 2: the timeline document (tracks, clips, settings) as validated JSON
    "ALTER TABLE projects ADD COLUMN document TEXT;
     ALTER TABLE projects ADD COLUMN updated_at TEXT;",
    // 3: playback proxies
    "ALTER TABLE media_assets ADD COLUMN proxy_status TEXT NOT NULL DEFAULT 'pending';
     ALTER TABLE media_assets ADD COLUMN proxy_path TEXT;
     ALTER TABLE media_assets ADD COLUMN proxy_error TEXT;",
    // 4: project files, recovery, templates, reversed proxies.
    //   projects.document is now the autosaved *working copy*; `dirty` says it
    //   holds edits that are not in the project file (or, for an untitled
    //   project, edits that were never saved).
    "ALTER TABLE projects ADD COLUMN file_path TEXT;
     CREATE UNIQUE INDEX idx_projects_file_path ON projects(file_path) WHERE file_path IS NOT NULL;
     ALTER TABLE projects ADD COLUMN dirty INTEGER NOT NULL DEFAULT 0;
     ALTER TABLE projects ADD COLUMN opened_at TEXT;
     ALTER TABLE projects ADD COLUMN file_saved_at TEXT;
     UPDATE projects SET dirty = 1 WHERE document IS NOT NULL;
     CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
     CREATE TABLE templates (
        id         INTEGER PRIMARY KEY,
        name       TEXT NOT NULL,
        document   TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
     );
     ALTER TABLE media_assets ADD COLUMN reverse_status TEXT NOT NULL DEFAULT 'none';
     ALTER TABLE media_assets ADD COLUMN reverse_path TEXT;
     ALTER TABLE media_assets ADD COLUMN reverse_span REAL;
     ALTER TABLE media_assets ADD COLUMN reverse_error TEXT;",
];

fn migrate(conn: &Connection) -> AppResult<()> {
    let current: usize = conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? as usize;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current) {
        conn.execute_batch(&format!("BEGIN; {sql}; PRAGMA user_version = {}; COMMIT;", i + 1))?;
    }
    Ok(())
}

pub const DEFAULT_PROJECT_ID: i64 = 1;

/// Small key/value store for app-wide state (current project, session flag).
pub fn get_state(conn: &Connection, key: &str) -> AppResult<Option<String>> {
    use rusqlite::OptionalExtension;
    Ok(conn.query_row("SELECT value FROM app_state WHERE key = ?1", [key], |r| r.get(0)).optional()?)
}

pub fn set_state(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [key, value],
    )?;
    Ok(())
}
