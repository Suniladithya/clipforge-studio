//! Queries for the `media_assets` table.

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::error::AppResult;
use crate::models::media::{MediaAsset, MediaKind, MediaMetadata, MediaStatus};

const COLUMNS: &str = "id, project_id, file_path, file_name, kind, status, error, file_size,
    duration_seconds, width, height, frame_rate, video_codec, audio_codec, audio_channels,
    sample_rate, thumbnail_path, imported_at";

fn from_row(row: &Row<'_>) -> rusqlite::Result<MediaAsset> {
    let file_path: String = row.get(2)?;
    let kind: String = row.get(4)?;
    let status: String = row.get(5)?;
    Ok(MediaAsset {
        id: row.get(0)?,
        project_id: row.get(1)?,
        missing: !Path::new(&file_path).is_file(),
        file_path,
        file_name: row.get(3)?,
        kind: MediaKind::parse(&kind).unwrap_or(MediaKind::Video),
        status: MediaStatus::parse(&status),
        error: row.get(6)?,
        file_size: row.get::<_, i64>(7)?.max(0) as u64,
        duration_seconds: row.get(8)?,
        width: row.get(9)?,
        height: row.get(10)?,
        frame_rate: row.get(11)?,
        video_codec: row.get(12)?,
        audio_codec: row.get(13)?,
        audio_channels: row.get(14)?,
        sample_rate: row.get(15)?,
        thumbnail_path: row.get(16)?,
        imported_at: row.get(17)?,
    })
}

pub fn exists(conn: &Connection, project_id: i64, file_path: &str) -> AppResult<bool> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM media_assets WHERE project_id = ?1 AND file_path = ?2",
            params![project_id, file_path],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

pub fn insert_processing(
    conn: &Connection,
    project_id: i64,
    file_path: &str,
    file_name: &str,
    kind: MediaKind,
    file_size: u64,
) -> AppResult<MediaAsset> {
    conn.execute(
        "INSERT INTO media_assets (project_id, file_path, file_name, kind, status, file_size)
         VALUES (?1, ?2, ?3, ?4, 'processing', ?5)",
        params![project_id, file_path, file_name, kind.as_str(), file_size as i64],
    )?;
    let id = conn.last_insert_rowid();
    get(conn, id)?.ok_or_else(|| crate::error::AppError::Internal("inserted asset vanished".into()))
}

pub fn get(conn: &Connection, id: i64) -> AppResult<Option<MediaAsset>> {
    Ok(conn
        .query_row(&format!("SELECT {COLUMNS} FROM media_assets WHERE id = ?1"), [id], from_row)
        .optional()?)
}

pub fn list(conn: &Connection, project_id: i64) -> AppResult<Vec<MediaAsset>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM media_assets WHERE project_id = ?1 ORDER BY id DESC"
    ))?;
    let rows = stmt.query_map([project_id], from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn ids_with_status(conn: &Connection, status: MediaStatus) -> AppResult<Vec<i64>> {
    let mut stmt = conn.prepare("SELECT id FROM media_assets WHERE status = ?1 ORDER BY id")?;
    let rows = stmt.query_map([status.as_str()], |r| r.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Stores probe results. Returns false if the asset was removed meanwhile.
pub fn mark_ready(
    conn: &Connection,
    id: i64,
    meta: &MediaMetadata,
    thumbnail_path: Option<&str>,
) -> AppResult<bool> {
    let changed = conn.execute(
        "UPDATE media_assets SET status = 'ready', error = NULL,
            duration_seconds = ?2, width = ?3, height = ?4, frame_rate = ?5,
            video_codec = ?6, audio_codec = ?7, audio_channels = ?8, sample_rate = ?9,
            thumbnail_path = ?10
         WHERE id = ?1",
        params![
            id,
            meta.duration_seconds,
            meta.width,
            meta.height,
            meta.frame_rate,
            meta.video_codec,
            meta.audio_codec,
            meta.audio_channels,
            meta.sample_rate,
            thumbnail_path,
        ],
    )?;
    Ok(changed > 0)
}

pub fn mark_error(conn: &Connection, id: i64, message: &str) -> AppResult<bool> {
    let changed = conn.execute(
        "UPDATE media_assets SET status = 'error', error = ?2 WHERE id = ?1",
        params![id, message],
    )?;
    Ok(changed > 0)
}

pub fn mark_processing(conn: &Connection, id: i64) -> AppResult<bool> {
    let changed = conn.execute(
        "UPDATE media_assets SET status = 'processing', error = NULL WHERE id = ?1",
        [id],
    )?;
    Ok(changed > 0)
}

/// Deletes the rows and returns the thumbnails that belonged to them.
pub fn delete(conn: &Connection, ids: &[i64]) -> AppResult<Vec<String>> {
    let mut thumbs = Vec::new();
    for &id in ids {
        if let Some(t) = conn
            .query_row("SELECT thumbnail_path FROM media_assets WHERE id = ?1", [id], |r| {
                r.get::<_, Option<String>>(0)
            })
            .optional()?
            .flatten()
        {
            thumbs.push(t);
        }
        conn.execute("DELETE FROM media_assets WHERE id = ?1", [id])?;
    }
    Ok(thumbs)
}
