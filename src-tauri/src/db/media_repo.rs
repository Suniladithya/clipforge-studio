//! Queries for the `media_assets` table.

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension, Row};

use crate::error::AppResult;
use crate::models::media::{MediaAsset, MediaKind, MediaMetadata, MediaStatus, ProxyStatus, ReverseStatus};

const COLUMNS: &str = "id, project_id, file_path, file_name, kind, status, error, file_size,
    duration_seconds, width, height, frame_rate, video_codec, audio_codec, audio_channels,
    sample_rate, thumbnail_path, imported_at, proxy_status, proxy_path, proxy_error,
    reverse_status, reverse_path, reverse_span, reverse_error";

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
        proxy_status: ProxyStatus::parse(&row.get::<_, String>(18)?),
        proxy_path: row.get(19)?,
        proxy_error: row.get(20)?,
        reverse_status: ReverseStatus::parse(&row.get::<_, String>(21)?),
        reverse_path: row.get(22)?,
        reverse_span: row.get(23)?,
        reverse_error: row.get(24)?,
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

/// The asset in `project_id` at exactly this path.
pub fn find_by_path(conn: &Connection, project_id: i64, file_path: &str) -> AppResult<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT id FROM media_assets WHERE project_id = ?1 AND file_path = ?2",
            params![project_id, file_path],
            |r| r.get(0),
        )
        .optional()?)
}

/// Registers an asset whose file can't be found (opening a project on another
/// machine, or after files were moved). The metadata comes from the project
/// file, so the timeline keeps working; the asset shows as missing until relinked.
pub fn insert_offline(
    conn: &Connection,
    project_id: i64,
    file_path: &str,
    file_name: &str,
    kind: MediaKind,
    file_size: u64,
    meta: &MediaMetadata,
) -> AppResult<i64> {
    conn.execute(
        "INSERT INTO media_assets (project_id, file_path, file_name, kind, status, file_size,
            duration_seconds, width, height, frame_rate, video_codec, audio_codec, audio_channels, sample_rate,
            proxy_status, proxy_error)
         VALUES (?1, ?2, ?3, ?4, 'ready', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 'error', 'The original file is missing')",
        params![
            project_id,
            file_path,
            file_name,
            kind.as_str(),
            file_size as i64,
            meta.duration_seconds,
            meta.width,
            meta.height,
            meta.frame_rate,
            meta.video_codec,
            meta.audio_codec,
            meta.audio_channels,
            meta.sample_rate,
        ],
    )?;
    Ok(conn.last_insert_rowid())
}

/// Points an asset at a new file (relinking) and queues it for re-processing.
/// Returns the generated files of the old version so they can be deleted.
pub fn relink(conn: &Connection, id: i64, file_path: &str, file_name: &str, file_size: u64) -> AppResult<Vec<String>> {
    let old: Option<(Option<String>, Option<String>, Option<String>)> = conn
        .query_row("SELECT thumbnail_path, proxy_path, reverse_path FROM media_assets WHERE id = ?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .optional()?;
    let Some((thumb, proxy, reverse)) = old else {
        return Err(crate::error::AppError::NotFound(format!("media asset {id}")));
    };
    conn.execute(
        "UPDATE media_assets SET file_path = ?2, file_name = ?3, file_size = ?4, status = 'processing', error = NULL,
            thumbnail_path = NULL, proxy_status = 'pending', proxy_path = NULL, proxy_error = NULL,
            reverse_status = CASE WHEN reverse_status = 'none' THEN 'none' ELSE 'pending' END,
            reverse_path = NULL, reverse_span = NULL, reverse_error = NULL
         WHERE id = ?1",
        params![id, file_path, file_name, file_size as i64],
    )?;
    Ok([thumb, proxy, reverse].into_iter().flatten().collect())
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
        "UPDATE media_assets SET status = 'processing', error = NULL,
            proxy_status = 'pending', proxy_error = NULL WHERE id = ?1",
        [id],
    )?;
    Ok(changed > 0)
}

/// Deletes the rows and returns the generated files (thumbnails, proxies)
/// that belonged to them, so the caller can delete those too.
pub fn delete(conn: &Connection, ids: &[i64]) -> AppResult<Vec<String>> {
    let mut files = Vec::new();
    for &id in ids {
        if let Some((thumb, proxy, reverse)) = conn
            .query_row("SELECT thumbnail_path, proxy_path, reverse_path FROM media_assets WHERE id = ?1", [id], |r| {
                Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?))
            })
            .optional()?
        {
            files.extend(thumb);
            files.extend(proxy);
            files.extend(reverse);
        }
        conn.execute("DELETE FROM media_assets WHERE id = ?1", [id])?;
    }
    Ok(files)
}

// ---- proxies ------------------------------------------------------------------

/// Ready assets whose proxy still needs to be made (pending, interrupted, or
/// marked ready but the file was deleted from the cache).
pub fn ids_needing_proxy(conn: &Connection) -> AppResult<Vec<i64>> {
    let mut stmt = conn.prepare(
        "SELECT id, proxy_status, proxy_path FROM media_assets WHERE status = 'ready' ORDER BY id",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?))
    })?;
    let mut ids = Vec::new();
    for row in rows {
        let (id, status, path) = row?;
        let needs = match ProxyStatus::parse(&status) {
            ProxyStatus::Error => false,
            ProxyStatus::Ready => !path.is_some_and(|p| Path::new(&p).is_file()),
            ProxyStatus::Pending | ProxyStatus::Processing => true,
        };
        if needs {
            ids.push(id);
        }
    }
    Ok(ids)
}

pub fn set_proxy_status(conn: &Connection, id: i64, status: ProxyStatus, error: Option<&str>) -> AppResult<bool> {
    let changed = conn.execute(
        "UPDATE media_assets SET proxy_status = ?2, proxy_error = ?3 WHERE id = ?1",
        params![id, status.as_str(), error],
    )?;
    Ok(changed > 0)
}

/// Stores a finished proxy. Returns `None` if the asset no longer exists,
/// otherwise `Some(previous proxy path)` so the caller can delete the old file.
pub fn set_proxy_ready(conn: &Connection, id: i64, path: &str) -> AppResult<Option<Option<String>>> {
    let previous: Option<Option<String>> = conn
        .query_row("SELECT proxy_path FROM media_assets WHERE id = ?1", [id], |r| r.get(0))
        .optional()?;
    let Some(previous) = previous else { return Ok(None) };
    conn.execute(
        "UPDATE media_assets SET proxy_status = 'ready', proxy_path = ?2, proxy_error = NULL WHERE id = ?1",
        params![id, path],
    )?;
    Ok(Some(previous))
}

// ---- reversed proxies -------------------------------------------------------------

pub fn set_reverse_status(conn: &Connection, id: i64, status: ReverseStatus, error: Option<&str>) -> AppResult<bool> {
    let changed = conn.execute(
        "UPDATE media_assets SET reverse_status = ?2, reverse_error = ?3 WHERE id = ?1",
        params![id, status.as_str(), error],
    )?;
    Ok(changed > 0)
}

/// Stores a finished reversed proxy; returns the previous file (to delete), or None if the asset is gone.
pub fn set_reverse_ready(conn: &Connection, id: i64, path: &str, span: f64) -> AppResult<Option<Option<String>>> {
    let previous: Option<Option<String>> = conn
        .query_row("SELECT reverse_path FROM media_assets WHERE id = ?1", [id], |r| r.get(0))
        .optional()?;
    let Some(previous) = previous else { return Ok(None) };
    conn.execute(
        "UPDATE media_assets SET reverse_status = 'ready', reverse_path = ?2, reverse_span = ?3, reverse_error = NULL WHERE id = ?1",
        params![id, path, span],
    )?;
    Ok(Some(previous))
}

/// Assets whose reversed proxy was requested but not finished (interrupted session).
pub fn ids_needing_reverse(conn: &Connection) -> AppResult<Vec<i64>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM media_assets WHERE status = 'ready' AND proxy_status = 'ready'
           AND reverse_status IN ('pending', 'processing') ORDER BY id",
    )?;
    let rows = stmt.query_map([], |r| r.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}
