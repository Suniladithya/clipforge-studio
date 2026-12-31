//! Projects: the working copy, project files, recovery, recent projects,
//! templates and subtitle files.
//!
//! The UI owns the timeline model. After every edit it autosaves the
//! *working copy* (`save_project`) into SQLite, which is what crash recovery
//! restores. "Save" writes the working copy to the `.cfproj` file the user
//! chose (`save_project_file`); file paths always come from native dialogs or
//! the database, never from the UI.

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::commands::render::sanitize_name;
use crate::db::{self, media_repo, project_repo, template_repo, Db};
use crate::error::{AppError, AppResult};
use crate::services::media_import::ImportService;
use crate::services::project_file::{self, AssetMapping, EXTENSION};
use crate::state::AppState;

const MAX_SUBTITLE_BYTES: u64 = 5 * 1024 * 1024;
const RECENT_LIMIT: usize = 15;

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}


/// What the UI loads. `document` is the payload to load, or None for an empty project.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedProject {
    pub id: i64,
    pub name: String,
    pub file_path: Option<String>,
    pub document: Option<String>,
    /// The document has edits that are not in the project file.
    pub dirty: bool,
    /// Asset ids in `document` → ids in this machine's media library (only when read from a file).
    pub asset_map: Vec<AssetMapping>,
    /// The last session ended unexpectedly and `document` holds edits that
    /// were never saved: the UI asks whether to keep them.
    pub recovery: Option<Recovery>,
    /// The project file was damaged and its backup (previous save) was opened instead.
    pub from_backup: bool,
    /// Something the user should know (shown once), e.g. the project file could not be read.
    pub notice: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recovery {
    /// When the unsaved edits were last autosaved.
    pub autosaved_at: Option<String>,
    /// When the project file was last saved (None: never saved).
    pub file_saved_at: Option<String>,
}

struct Ctx {
    db: Db,
    importer: std::sync::Arc<ImportService>,
}

impl Ctx {
    fn new(state: &AppState) -> Self {
        Self { db: state.db.clone(), importer: state.importer.clone() }
    }
}

fn set_current(state: &AppState, id: i64) -> AppResult<()> {
    db::set_state(&*state.db.conn()?, "current_project_id", &id.to_string())?;
    state.current_project.store(id, Ordering::SeqCst);
    Ok(())
}

fn path_string(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// Reads a project file into project `id`'s library and returns it opened.
fn open_from_file(ctx: &Ctx, path: &Path, id: i64) -> AppResult<OpenedProject> {
    let (file, from_backup) = project_file::read(path)?;
    let dir = path.parent().unwrap_or(Path::new(""));
    let mut asset_map = Vec::with_capacity(file.assets.len());
    for a in &file.assets {
        let (resolved, found) = project_file::resolve(a, dir);
        let to = if found {
            match ctx.importer.adopt(id, &resolved) {
                Ok(to) => to,
                Err(_) => offline(ctx, id, a)?,
            }
        } else {
            offline(ctx, id, a)?
        };
        asset_map.push(AssetMapping { from: a.id, to });
    }
    let conn = ctx.db.conn()?;
    // The file's content becomes the working copy (not dirty).
    project_repo::mark_saved(&conn, id, &path_string(path), &file.payload)?;
    if from_backup {
        // The damaged file stays as it is until the user saves again.
        conn.execute("UPDATE projects SET dirty = 1 WHERE id = ?1", [id])?;
    }
    let rec = project_repo::load(&conn, id)?;
    Ok(OpenedProject {
        id,
        name: file.name,
        file_path: Some(path_string(path)),
        document: Some(file.payload),
        dirty: from_backup,
        asset_map,
        recovery: None,
        from_backup,
        notice: from_backup.then(|| {
            format!(
                "{} was damaged, so the previous save (its .bak backup) was opened. Save to repair the file.",
                rec.file_path.as_deref().map(|p| Path::new(p).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()).unwrap_or_default()
            )
        }),
    })
}

fn offline(ctx: &Ctx, project_id: i64, a: &project_file::FileAsset) -> AppResult<i64> {
    let conn = ctx.db.conn()?;
    if let Some(id) = media_repo::find_by_path(&conn, project_id, &a.path)? {
        return Ok(id);
    }
    media_repo::insert_offline(&conn, project_id, &a.path, &a.file_name, a.kind, a.file_size, &a.meta)
}

/// The project row as the UI should open it: the working copy if there is
/// one, else the project file.
fn open_row(ctx: &Ctx, id: i64, unclean: bool) -> AppResult<OpenedProject> {
    let rec = project_repo::load(&*ctx.db.conn()?, id)?;
    if let Some(document) = rec.document.clone() {
        let recovery = (unclean && rec.dirty).then(|| Recovery {
            autosaved_at: rec.updated_at.clone(),
            file_saved_at: rec.file_saved_at.clone(),
        });
        return Ok(OpenedProject {
            id,
            name: rec.name,
            file_path: rec.file_path,
            document: Some(document),
            dirty: rec.dirty,
            asset_map: Vec::new(),
            recovery,
            from_backup: false,
            notice: None,
        });
    }
    if let Some(path) = rec.file_path.as_deref() {
        match open_from_file(ctx, Path::new(path), id) {
            Ok(p) => return Ok(p),
            Err(e) => {
                return Ok(OpenedProject {
                    id,
                    name: rec.name,
                    file_path: rec.file_path.clone(),
                    document: None,
                    dirty: false,
                    asset_map: Vec::new(),
                    recovery: None,
                    from_backup: false,
                    notice: Some(format!("Could not open {path}: {e}")),
                })
            }
        }
    }
    Ok(OpenedProject {
        id,
        name: rec.name,
        file_path: None,
        document: None,
        dirty: false,
        asset_map: Vec::new(),
        recovery: None,
        from_backup: false,
        notice: None,
    })
}

/// The project that was open last time (with a recovery offer after a crash).
#[tauri::command]
pub async fn load_project(state: State<'_, AppState>) -> AppResult<OpenedProject> {
    let ctx = Ctx::new(&state);
    let (id, unclean) = (state.project_id(), state.unclean_start);
    blocking(move || open_row(&ctx, id, unclean)).await
}

/// Autosaves the working copy (the UI calls this shortly after every edit).
#[tauri::command]
pub async fn save_project(state: State<'_, AppState>, document: String) -> AppResult<()> {
    let db = state.db.clone();
    let id = state.project_id();
    blocking(move || project_repo::save(&*db.conn()?, id, &document)).await
}

/// Leaves the current project. An untitled project is deleted (the UI has
/// already asked whether to save it); a saved one stays in Recent with its
/// working copy, so unsaved edits are still offered back next time it opens.
fn leave_current(ctx: &Ctx, current: i64, next: i64) -> AppResult<()> {
    if current == next {
        return Ok(());
    }
    let rec = project_repo::load(&*ctx.db.conn()?, current)?;
    if rec.file_path.is_none() {
        ctx.importer.remove_project_media(current)?;
        project_repo::delete(&*ctx.db.conn()?, current)?;
    }
    Ok(())
}

/// Starts a new, untitled project, optionally from a template (payload JSON
/// without media). The UI has saved or discarded the current one.
#[tauri::command]
pub async fn new_project(state: State<'_, AppState>, document: Option<String>) -> AppResult<OpenedProject> {
    let ctx = Ctx::new(&state);
    let current = state.project_id();
    let id = blocking(move || {
        let name = match &document {
            Some(d) => project_repo::check_document(d)?,
            None => "Untitled Project".into(),
        };
        let id = project_repo::create(&*ctx.db.conn()?, &name)?;
        if let Some(d) = &document {
            let conn = ctx.db.conn()?;
            project_repo::save(&conn, id, d)?;
            project_repo::discard_dirty(&conn, id)?;
        }
        leave_current(&ctx, current, id)?;
        Ok(id)
    })
    .await?;
    set_current(&state, id)?;
    let ctx = Ctx::new(&state);
    blocking(move || open_row(&ctx, id, false)).await
}

async fn open_path(state: &AppState, path: PathBuf) -> AppResult<OpenedProject> {
    let ctx = Ctx::new(state);
    let current = state.project_id();
    let opened = blocking(move || {
        // Check the file before leaving the current project.
        let (file, _) = project_file::read(&path)?;
        let path_str = path_string(&path);
        let id = project_repo::for_file(&*ctx.db.conn()?, &path_str, &file.name)?;
        let rec = project_repo::load(&*ctx.db.conn()?, id)?;
        let opened = if rec.dirty && rec.document.is_some() {
            // Unsaved edits from an earlier session (it crashed, or the app
            // was closed while autosave to file was off): offer them back.
            let mut p = open_row(&ctx, id, true)?;
            if p.recovery.is_none() {
                p.recovery = Some(Recovery { autosaved_at: rec.updated_at, file_saved_at: rec.file_saved_at });
            }
            p
        } else {
            open_from_file(&ctx, &path, id)?
        };
        leave_current(&ctx, current, id)?;
        Ok(opened)
    })
    .await?;
    set_current(state, opened.id)?;
    Ok(opened)
}

/// Shows the Open dialog. None when cancelled.
#[tauri::command]
pub async fn open_project_dialog(app: AppHandle, state: State<'_, AppState>) -> AppResult<Option<OpenedProject>> {
    let dialog = app.dialog().file().add_filter("ClipForge project", &[EXTENSION]).set_title("Open project");
    let picked = blocking(move || Ok(dialog.blocking_pick_file())).await?;
    let Some(picked) = picked else { return Ok(None) };
    let path = picked.into_path().map_err(|e| AppError::InvalidInput(e.to_string()))?;
    open_path(&state, path).await.map(Some)
}

#[tauri::command]
pub async fn open_recent_project(state: State<'_, AppState>, id: i64) -> AppResult<OpenedProject> {
    let db = state.db.clone();
    let path = blocking(move || project_repo::load(&*db.conn()?, id)).await?.file_path;
    let path = path.ok_or_else(|| AppError::NotFound("that project has no file".into()))?;
    open_path(&state, PathBuf::from(path)).await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedProject {
    pub file_path: String,
    pub file_name: String,
    pub saved_at: String,
}

fn now_iso() -> String {
    // Seconds since the epoch formatted as UTC, without a date crate.
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem / 60 % 60, rem % 60)
}

/// Saves the working copy `document` to the project file. With `save_as`, or
/// for an untitled project, asks where first (None if cancelled).
#[tauri::command]
pub async fn save_project_file(app: AppHandle, state: State<'_, AppState>, document: String, save_as: bool) -> AppResult<Option<SavedProject>> {
    let id = state.project_id();
    let name = project_repo::check_document(&document)?;
    let db = state.db.clone();
    let existing = blocking(move || project_repo::load(&*db.conn()?, id)).await?.file_path;
    let path = match existing {
        Some(p) if !save_as => PathBuf::from(p),
        _ => {
            let mut dialog = app.dialog().file().add_filter("ClipForge project", &[EXTENSION]).set_title("Save project").set_file_name(sanitize_name(&name, EXTENSION));
            if let Some(dir) = state.db.conn().ok().and_then(|c| project_repo::load(&c, id).ok()).and_then(|r| r.file_path).and_then(|p| Path::new(&p).parent().map(Path::to_path_buf)) {
                dialog = dialog.set_directory(dir);
            }
            let picked = blocking(move || Ok(dialog.blocking_save_file())).await?;
            let Some(picked) = picked else { return Ok(None) };
            let mut p = picked.into_path().map_err(|e| AppError::InvalidInput(e.to_string()))?;
            if p.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case(EXTENSION)) != Some(true) {
                p.set_extension(EXTENSION);
            }
            p
        }
    };
    let db = state.db.clone();
    let saved = blocking(move || {
        let saved_at = now_iso();
        let assets = media_repo::list(&*db.conn()?, id)?;
        let text = project_file::compose(&document, &assets, &path, &saved_at)?;
        project_file::write_atomic(&path, &text)?;
        project_repo::mark_saved(&*db.conn()?, id, &path_string(&path), &document)?;
        Ok(SavedProject {
            file_path: path_string(&path),
            file_name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            saved_at,
        })
    })
    .await?;
    Ok(Some(saved))
}

/// Drops the unsaved edits of the current project and reopens it as last
/// saved (an untitled project becomes empty).
#[tauri::command]
pub async fn discard_project_changes(state: State<'_, AppState>) -> AppResult<OpenedProject> {
    let ctx = Ctx::new(&state);
    let id = state.project_id();
    blocking(move || {
        project_repo::discard(&*ctx.db.conn()?, id)?;
        open_row(&ctx, id, false)
    })
    .await
}

#[tauri::command]
pub async fn recent_projects(state: State<'_, AppState>) -> AppResult<Vec<project_repo::RecentProject>> {
    let db = state.db.clone();
    blocking(move || project_repo::recent(&*db.conn()?, RECENT_LIMIT)).await
}

/// Forgets a project (its library cache and unsaved edits). The project
/// file and media on disk are not touched.
#[tauri::command]
pub async fn remove_recent_project(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    if id == state.project_id() {
        return Err(AppError::InvalidInput("the open project can't be removed from Recent".into()));
    }
    let ctx = Ctx::new(&state);
    blocking(move || {
        ctx.importer.remove_project_media(id)?;
        project_repo::delete(&*ctx.db.conn()?, id)
    })
    .await
}

#[tauri::command]
pub async fn list_templates(state: State<'_, AppState>) -> AppResult<Vec<template_repo::Template>> {
    let db = state.db.clone();
    blocking(move || template_repo::list(&*db.conn()?)).await
}

#[tauri::command]
pub async fn save_template(state: State<'_, AppState>, name: String, document: String) -> AppResult<i64> {
    let db = state.db.clone();
    blocking(move || template_repo::save(&*db.conn()?, &name, &document)).await
}

#[tauri::command]
pub async fn delete_template(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    let db = state.db.clone();
    blocking(move || template_repo::delete(&*db.conn()?, id)).await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleFile {
    pub file_name: String,
    pub text: String,
}

/// Decodes subtitle bytes: UTF-8 (with or without BOM), UTF-16 with BOM,
/// else Windows-1252 (common for older .srt files).
pub fn decode_text(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(rest).into_owned();
    }
    let utf16 = |rest: &[u8], le: bool| {
        let units: Vec<u16> = rest.chunks_exact(2).map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) }).collect();
        String::from_utf16_lossy(&units)
    };
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return utf16(rest, true);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return utf16(rest, false);
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => bytes
            .iter()
            .map(|&b| match b {
                0x80..=0x9F => WIN1252[(b - 0x80) as usize],
                _ => b as char,
            })
            .collect(),
    }
}

const WIN1252: [char; 32] = [
    '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž', '\u{8f}', '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™',
    'š', '›', 'œ', '\u{9d}', 'ž', 'Ÿ',
];

/// Shows an Open dialog for an .srt file and returns its text.
#[tauri::command]
pub async fn read_subtitles_dialog(app: AppHandle) -> AppResult<Option<SubtitleFile>> {
    let dialog = app.dialog().file().add_filter("SubRip subtitles", &["srt"]).set_title("Import subtitles");
    let picked = blocking(move || Ok(dialog.blocking_pick_file())).await?;
    let Some(picked) = picked else { return Ok(None) };
    let path = picked.into_path().map_err(|e| AppError::InvalidInput(e.to_string()))?;
    blocking(move || {
        let len = std::fs::metadata(&path)?.len();
        if len > MAX_SUBTITLE_BYTES {
            return Err(AppError::InvalidInput("the subtitle file is larger than 5 MB".into()));
        }
        let bytes = std::fs::read(&path)?;
        Ok(Some(SubtitleFile {
            file_name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            text: decode_text(&bytes),
        }))
    })
    .await
}

/// Shows a Save dialog and writes `text` (SRT) as UTF-8. Returns the file name, or None if cancelled.
#[tauri::command]
pub async fn write_subtitles_dialog(app: AppHandle, text: String, suggested_name: String) -> AppResult<Option<String>> {
    if text.len() as u64 > MAX_SUBTITLE_BYTES {
        return Err(AppError::InvalidInput("too many subtitles".into()));
    }
    let dialog = app.dialog().file().add_filter("SubRip subtitles", &["srt"]).set_title("Export subtitles").set_file_name(sanitize_name(&suggested_name, "srt"));
    let picked = blocking(move || Ok(dialog.blocking_save_file())).await?;
    let Some(picked) = picked else { return Ok(None) };
    let mut path = picked.into_path().map_err(|e| AppError::InvalidInput(e.to_string()))?;
    if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("srt")) != Some(true) {
        path.set_extension("srt");
    }
    blocking(move || {
        std::fs::write(&path, text.as_bytes())?;
        Ok(Some(path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_common_subtitle_encodings() {
        assert_eq!(decode_text("héllo".as_bytes()), "héllo");
        assert_eq!(decode_text(&[0xEF, 0xBB, 0xBF, b'h', b'i']), "hi");
        assert_eq!(decode_text(&[0xFF, 0xFE, b'h', 0, b'i', 0]), "hi");
        assert_eq!(decode_text(&[b'c', 0xE9, b' ', 0x93, b'q', 0x94]), "cé “q”");
    }

    #[test]
    fn iso_dates() {
        let s = now_iso();
        assert_eq!(s.len(), 20);
        assert!(s.starts_with("20") && s.ends_with('Z'));
    }
}
