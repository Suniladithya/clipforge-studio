//! The project row: name plus the timeline document (JSON written by the UI).

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};

/// Upper bound for a saved timeline document. A project with thousands of
/// clips is well under 1 MB; anything near this is a bug or abuse.
pub const MAX_DOCUMENT_BYTES: usize = 16 * 1024 * 1024;
const MAX_NAME_CHARS: usize = 200;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRecord {
    pub id: i64,
    pub name: String,
    /// The autosaved working copy (UI payload JSON); None until the first edit,
    /// and after a save it equals what was written to the file.
    pub document: Option<String>,
    pub updated_at: Option<String>,
    /// Where the project is saved; None for an untitled project.
    pub file_path: Option<String>,
    /// The working copy has edits that are not in the project file.
    pub dirty: bool,
    pub file_saved_at: Option<String>,
}

const RECORD_COLUMNS: &str = "id, name, document, updated_at, file_path, dirty, file_saved_at";

fn record(r: &rusqlite::Row<'_>) -> rusqlite::Result<ProjectRecord> {
    Ok(ProjectRecord {
        id: r.get(0)?,
        name: r.get(1)?,
        document: r.get(2)?,
        updated_at: r.get(3)?,
        file_path: r.get(4)?,
        dirty: r.get::<_, i64>(5)? != 0,
        file_saved_at: r.get(6)?,
    })
}

pub fn load(conn: &Connection, id: i64) -> AppResult<ProjectRecord> {
    conn.query_row(&format!("SELECT {RECORD_COLUMNS} FROM projects WHERE id = ?1"), [id], record)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("project {id}")))
}

/// Checks a document is a JSON object with a schema version and a sensible
/// name, and returns the name. Accepts the UI payload
/// (`{"project": {...}, "exportSettings": {...}}`) and, for databases from
/// before project files, a bare project. The UI does the full timeline
/// validation when loading; this guards the database and files against garbage.
pub fn check_document(document: &str) -> AppResult<String> {
    if document.len() > MAX_DOCUMENT_BYTES {
        return Err(AppError::InvalidInput("project document is too large".into()));
    }
    let value: Value = serde_json::from_str(document)
        .map_err(|e| AppError::InvalidInput(format!("project document is not valid JSON: {e}")))?;
    let outer = value
        .as_object()
        .ok_or_else(|| AppError::InvalidInput("project document must be a JSON object".into()))?;
    let obj = match outer.get("project") {
        Some(p) => p.as_object().ok_or_else(|| AppError::InvalidInput("\"project\" must be an object".into()))?,
        None => outer,
    };
    if !obj.get("schemaVersion").is_some_and(Value::is_u64) {
        return Err(AppError::InvalidInput("project document has no schemaVersion".into()));
    }
    let name = obj.get("name").and_then(Value::as_str).map(str::trim).unwrap_or("");
    if name.is_empty() {
        return Err(AppError::InvalidInput("project name is empty".into()));
    }
    Ok(name.chars().take(MAX_NAME_CHARS).collect())
}

/// Autosave of the working copy after an edit: marks it as unsaved.
pub fn save(conn: &Connection, id: i64, document: &str) -> AppResult<()> {
    let name = check_document(document)?;
    let changed = conn.execute(
        "UPDATE projects SET name = ?2, document = ?3, dirty = 1,
            updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?1",
        params![id, name, document],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("project {id}")));
    }
    Ok(())
}

/// After writing the project file: the working copy now equals the file.
pub fn mark_saved(conn: &Connection, id: i64, file_path: &str, document: &str) -> AppResult<()> {
    let name = check_document(document)?;
    // A path belongs to one project: another row that pointed at the same file loses it.
    conn.execute("UPDATE projects SET file_path = NULL WHERE file_path = ?1 AND id <> ?2", params![file_path, id])?;
    let changed = conn.execute(
        "UPDATE projects SET name = ?2, document = ?3, file_path = ?4, dirty = 0,
            updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
            file_saved_at = strftime('%Y-%m-%dT%H:%M:%SZ','now'),
            opened_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?1",
        params![id, name, document, file_path],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("project {id}")));
    }
    Ok(())
}

/// Throws away unsaved edits: next time the project opens from its file (or empty, if untitled).
pub fn discard(conn: &Connection, id: i64) -> AppResult<()> {
    conn.execute("UPDATE projects SET document = NULL, dirty = 0 WHERE id = ?1", [id])?;
    Ok(())
}

/// The working copy matches what the user started from (a template): nothing to recover.
pub fn discard_dirty(conn: &Connection, id: i64) -> AppResult<()> {
    conn.execute("UPDATE projects SET dirty = 0 WHERE id = ?1", [id])?;
    Ok(())
}

pub fn create(conn: &Connection, name: &str) -> AppResult<i64> {
    let name: String = name.trim().chars().take(MAX_NAME_CHARS).collect();
    let name = if name.is_empty() { "Untitled Project".to_string() } else { name };
    conn.execute(
        "INSERT INTO projects (name, opened_at) VALUES (?1, strftime('%Y-%m-%dT%H:%M:%SZ','now'))",
        [name],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn find_by_path(conn: &Connection, file_path: &str) -> AppResult<Option<i64>> {
    Ok(conn
        .query_row("SELECT id FROM projects WHERE file_path = ?1", [file_path], |r| r.get(0))
        .optional()?)
}

/// Opening a project file: the row for it (created on first open), named after the file's project.
pub fn for_file(conn: &Connection, file_path: &str, name: &str) -> AppResult<i64> {
    let id = match find_by_path(conn, file_path)? {
        Some(id) => id,
        None => {
            let id = create(conn, name)?;
            conn.execute("UPDATE projects SET file_path = ?2 WHERE id = ?1", params![id, file_path])?;
            id
        }
    };
    conn.execute(
        "UPDATE projects SET opened_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?1",
        [id],
    )?;
    Ok(id)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    pub id: i64,
    pub name: String,
    pub file_path: String,
    pub opened_at: Option<String>,
    /// The file is still there.
    pub exists: bool,
}

/// Saved projects, most recently opened first.
pub fn recent(conn: &Connection, limit: usize) -> AppResult<Vec<RecentProject>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, file_path, opened_at FROM projects WHERE file_path IS NOT NULL
         ORDER BY opened_at DESC, id DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit as i64], |r| {
        let file_path: String = r.get(2)?;
        Ok(RecentProject {
            id: r.get(0)?,
            name: r.get(1)?,
            exists: std::path::Path::new(&file_path).is_file(),
            file_path,
            opened_at: r.get(3)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Deletes a project row (and, through the foreign key, its media rows).
/// The caller deletes generated files first; project files on disk are untouched.
pub fn delete(conn: &Connection, id: i64) -> AppResult<()> {
    conn.execute("DELETE FROM projects WHERE id = ?1", [id])?;
    Ok(())
}

pub fn exists(conn: &Connection, id: i64) -> AppResult<bool> {
    Ok(conn.query_row("SELECT 1 FROM projects WHERE id = ?1", [id], |_| Ok(())).optional()?.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{Db, DEFAULT_PROJECT_ID};

    #[test]
    fn new_database_has_default_project_without_document() {
        let db = Db::open_in_memory().unwrap();
        let rec = load(&db.conn().unwrap(), DEFAULT_PROJECT_ID).unwrap();
        assert_eq!(rec.name, "Untitled Project");
        assert!(rec.document.is_none());
    }

    #[test]
    fn saves_and_loads_document_and_syncs_name() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let doc = r#"{"schemaVersion":1,"name":"My Edit","tracks":[],"clips":{}}"#;
        save(&conn, DEFAULT_PROJECT_ID, doc).unwrap();
        let rec = load(&conn, DEFAULT_PROJECT_ID).unwrap();
        assert_eq!(rec.document.as_deref(), Some(doc));
        assert_eq!(rec.name, "My Edit");
        assert!(rec.updated_at.is_some() && rec.dirty);
        // The payload form (project + export settings) names the project from inside.
        let payload = r#"{"project":{"schemaVersion":3,"name":"Payload"},"exportSettings":{}}"#;
        save(&conn, DEFAULT_PROJECT_ID, payload).unwrap();
        assert_eq!(load(&conn, DEFAULT_PROJECT_ID).unwrap().name, "Payload");
    }

    #[test]
    fn rejects_invalid_documents_and_keeps_previous() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let good = r#"{"schemaVersion":1,"name":"A"}"#;
        save(&conn, DEFAULT_PROJECT_ID, good).unwrap();
        for bad in ["not json", "[1,2]", r#"{"name":"x"}"#, r#"{"schemaVersion":1,"name":"  "}"#] {
            assert!(save(&conn, DEFAULT_PROJECT_ID, bad).is_err(), "{bad} should be rejected");
        }
        let huge = format!(r#"{{"schemaVersion":1,"name":"x","pad":"{}"}}"#, "a".repeat(MAX_DOCUMENT_BYTES));
        assert!(save(&conn, DEFAULT_PROJECT_ID, &huge).is_err());
        assert_eq!(load(&conn, DEFAULT_PROJECT_ID).unwrap().document.as_deref(), Some(good));
    }

    #[test]
    fn unknown_project_is_not_found() {
        let db = Db::open_in_memory().unwrap();
        assert!(matches!(load(&db.conn().unwrap(), 42), Err(AppError::NotFound(_))));
    }

    #[test]
    fn saving_to_a_file_clears_dirty_and_takes_the_path_from_other_rows() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let doc = r#"{"schemaVersion":3,"name":"A"}"#;
        let other = for_file(&conn, "C:\\p\\a.cfproj", "Old").unwrap();
        let id = create(&conn, "New").unwrap();
        save(&conn, id, doc).unwrap();
        mark_saved(&conn, id, "C:\\p\\a.cfproj", doc).unwrap();
        let rec = load(&conn, id).unwrap();
        assert!(!rec.dirty && rec.file_saved_at.is_some());
        assert_eq!(rec.file_path.as_deref(), Some("C:\\p\\a.cfproj"));
        assert_eq!(load(&conn, other).unwrap().file_path, None);
        assert_eq!(find_by_path(&conn, "C:\\p\\a.cfproj").unwrap(), Some(id));
        // Recent lists saved projects only, newest first.
        let recent = recent(&conn, 10).unwrap();
        assert_eq!(recent.iter().map(|r| r.id).collect::<Vec<_>>(), vec![id]);
        assert!(!recent[0].exists);
        discard(&conn, id).unwrap();
        let rec = load(&conn, id).unwrap();
        assert!(rec.document.is_none() && !rec.dirty);
    }
}
