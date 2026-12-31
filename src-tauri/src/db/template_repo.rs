//! User project templates: a project document without media, saved by name.

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::db::project_repo::check_document;
use crate::error::{AppError, AppResult};

const MAX_TEMPLATES: i64 = 200;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub id: i64,
    pub name: String,
    pub document: String,
    pub created_at: String,
}

pub fn list(conn: &Connection) -> AppResult<Vec<Template>> {
    let mut stmt = conn.prepare("SELECT id, name, document, created_at FROM templates ORDER BY name COLLATE NOCASE, id")?;
    let rows = stmt.query_map([], |r| Ok(Template { id: r.get(0)?, name: r.get(1)?, document: r.get(2)?, created_at: r.get(3)? }))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn save(conn: &Connection, name: &str, document: &str) -> AppResult<i64> {
    check_document(document)?;
    let name: String = name.trim().chars().take(100).collect();
    if name.is_empty() {
        return Err(AppError::InvalidInput("the template needs a name".into()));
    }
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM templates", [], |r| r.get(0))?;
    if count >= MAX_TEMPLATES {
        return Err(AppError::InvalidInput(format!("there are already {MAX_TEMPLATES} templates")));
    }
    conn.execute("INSERT INTO templates (name, document) VALUES (?1, ?2)", params![name, document])?;
    Ok(conn.last_insert_rowid())
}

pub fn delete(conn: &Connection, id: i64) -> AppResult<()> {
    conn.execute("DELETE FROM templates WHERE id = ?1", [id])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;

    #[test]
    fn saves_lists_and_deletes() {
        let db = Db::open_in_memory().unwrap();
        let conn = db.conn().unwrap();
        let doc = r#"{"project":{"schemaVersion":3,"name":"T"}}"#;
        let b = save(&conn, " vertical ", doc).unwrap();
        save(&conn, "Alpha", doc).unwrap();
        assert!(save(&conn, "  ", doc).is_err());
        assert!(save(&conn, "Bad", "{}").is_err());
        let names: Vec<_> = list(&conn).unwrap().into_iter().map(|t| t.name).collect();
        assert_eq!(names, vec!["Alpha", "vertical"]);
        delete(&conn, b).unwrap();
        assert_eq!(list(&conn).unwrap().len(), 1);
    }
}
