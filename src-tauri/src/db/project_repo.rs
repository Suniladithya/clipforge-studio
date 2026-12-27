//! The project row: name plus the timeline document (JSON written by the UI).

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};

/// Upper bound for a saved timeline document. A project with thousands of
/// clips is well under 1 MB; anything near this is a bug or abuse.
pub const MAX_DOCUMENT_BYTES: usize = 16 * 1024 * 1024;
const MAX_NAME_CHARS: usize = 200;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRecord {
    pub id: i64,
    pub name: String,
    /// None until the first save.
    pub document: Option<String>,
    pub updated_at: Option<String>,
}

pub fn load(conn: &Connection, id: i64) -> AppResult<ProjectRecord> {
    conn.query_row(
        "SELECT id, name, document, updated_at FROM projects WHERE id = ?1",
        [id],
        |r| {
            Ok(ProjectRecord { id: r.get(0)?, name: r.get(1)?, document: r.get(2)?, updated_at: r.get(3)? })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("project {id}")))
}

/// Checks the document is a JSON object with a schema version and a sensible
/// name. The UI does the full timeline validation when loading; this guards
/// the database against garbage.
fn check_document(document: &str) -> AppResult<String> {
    if document.len() > MAX_DOCUMENT_BYTES {
        return Err(AppError::InvalidInput("project document is too large".into()));
    }
    let value: Value = serde_json::from_str(document)
        .map_err(|e| AppError::InvalidInput(format!("project document is not valid JSON: {e}")))?;
    let obj = value
        .as_object()
        .ok_or_else(|| AppError::InvalidInput("project document must be a JSON object".into()))?;
    if !obj.get("schemaVersion").is_some_and(Value::is_u64) {
        return Err(AppError::InvalidInput("project document has no schemaVersion".into()));
    }
    let name = obj.get("name").and_then(Value::as_str).map(str::trim).unwrap_or("");
    if name.is_empty() {
        return Err(AppError::InvalidInput("project name is empty".into()));
    }
    Ok(name.chars().take(MAX_NAME_CHARS).collect())
}

pub fn save(conn: &Connection, id: i64, document: &str) -> AppResult<()> {
    let name = check_document(document)?;
    let changed = conn.execute(
        "UPDATE projects SET name = ?2, document = ?3,
            updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?1",
        params![id, name, document],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound(format!("project {id}")));
    }
    Ok(())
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
        assert!(rec.updated_at.is_some());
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
}
