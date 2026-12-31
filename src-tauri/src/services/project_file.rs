//! The `.cfproj` project file (documented in docs/project-format.md).
//!
//! ```json
//! {
//!   "format": "clipforge-project", "formatVersion": 1,
//!   "app": "ClipForge Studio 0.1.0", "savedAt": "2026-12-31T10:00:00Z",
//!   "project": { ...timeline: settings, tracks, clips, markers... },
//!   "exportSettings": { ... },
//!   "assets": [ { "id": 3, "kind": "video", "path": "D:\\clips\\a.mp4",
//!                 "relativePath": "clips\\a.mp4", "fileName": "a.mp4", ... } ]
//! }
//! ```
//!
//! The UI owns `project` and `exportSettings` (it validates the timeline in
//! full when loading). Rust adds the header and the asset references, writes
//! the file atomically, and on open maps the file's assets onto the media
//! library, so clips keep pointing at the right media on any machine.

use std::io::Write;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::db::project_repo::{check_document, MAX_DOCUMENT_BYTES};
use crate::error::{AppError, AppResult};
use crate::models::media::{MediaAsset, MediaKind, MediaMetadata};

pub const FORMAT: &str = "clipforge-project";
pub const FORMAT_VERSION: u64 = 1;
pub const EXTENSION: &str = "cfproj";
const MAX_ASSETS: usize = 20_000;

/// An asset reference read from a project file.
#[derive(Debug, Clone, PartialEq)]
pub struct FileAsset {
    pub id: i64,
    pub kind: MediaKind,
    pub path: String,
    pub relative_path: Option<String>,
    pub file_name: String,
    pub file_size: u64,
    pub meta: MediaMetadata,
}

#[derive(Debug)]
pub struct ProjectFile {
    /// `{"project": ..., "exportSettings": ...}`: the UI's payload.
    pub payload: String,
    pub name: String,
    pub assets: Vec<FileAsset>,
}

/// Builds the file text from the UI payload and the library's assets.
pub fn compose(payload: &str, assets: &[MediaAsset], file_path: &Path, saved_at: &str) -> AppResult<String> {
    check_document(payload)?;
    let value: Value = serde_json::from_str(payload).map_err(|e| AppError::InvalidInput(e.to_string()))?;
    let obj = value.as_object().ok_or_else(|| AppError::InvalidInput("payload must be an object".into()))?;
    let project = obj.get("project").ok_or_else(|| AppError::InvalidInput("payload has no project".into()))?;
    let dir = file_path.parent().unwrap_or(Path::new(""));
    let refs: Vec<Value> = assets
        .iter()
        .map(|a| {
            json!({
                "id": a.id,
                "kind": a.kind.as_str(),
                "path": a.file_path,
                "relativePath": relative_path(dir, Path::new(&a.file_path)),
                "fileName": a.file_name,
                "fileSize": a.file_size,
                "durationSeconds": a.duration_seconds,
                "width": a.width,
                "height": a.height,
                "frameRate": a.frame_rate,
                "videoCodec": a.video_codec,
                "audioCodec": a.audio_codec,
                "audioChannels": a.audio_channels,
                "sampleRate": a.sample_rate,
            })
        })
        .collect();
    let file = json!({
        "format": FORMAT,
        "formatVersion": FORMAT_VERSION,
        "app": format!("ClipForge Studio {}", env!("CARGO_PKG_VERSION")),
        "savedAt": saved_at,
        "project": project,
        "exportSettings": obj.get("exportSettings").cloned().unwrap_or(Value::Null),
        "assets": refs,
    });
    serde_json::to_string_pretty(&file).map_err(|e| AppError::Internal(e.to_string()))
}

fn bad(msg: impl Into<String>) -> AppError {
    AppError::InvalidInput(format!("not a valid ClipForge project: {}", msg.into()))
}

/// Reads and checks a project file's text.
pub fn parse(text: &str) -> AppResult<ProjectFile> {
    if text.len() > MAX_DOCUMENT_BYTES {
        return Err(bad("the file is too large"));
    }
    let value: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| bad(e.to_string()))?;
    let obj = value.as_object().ok_or_else(|| bad("not a JSON object"))?;
    if obj.get("format").and_then(Value::as_str) != Some(FORMAT) {
        return Err(bad("missing \"format\": \"clipforge-project\""));
    }
    let version = obj.get("formatVersion").and_then(Value::as_u64).ok_or_else(|| bad("missing formatVersion"))?;
    if version > FORMAT_VERSION {
        return Err(AppError::InvalidInput(format!(
            "this project was saved by a newer version of ClipForge Studio (format {version}); update the app to open it"
        )));
    }
    let project = obj.get("project").filter(|p| p.is_object()).ok_or_else(|| bad("missing project"))?;
    let mut payload = Map::new();
    payload.insert("project".into(), project.clone());
    payload.insert("exportSettings".into(), obj.get("exportSettings").cloned().unwrap_or(Value::Null));
    let payload = Value::Object(payload).to_string();
    let name = check_document(&payload)?;

    let list = match obj.get("assets") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(a)) => a.clone(),
        Some(_) => return Err(bad("assets must be a list")),
    };
    if list.len() > MAX_ASSETS {
        return Err(bad("too many assets"));
    }
    let mut assets = Vec::with_capacity(list.len());
    let mut ids = std::collections::HashSet::new();
    for (i, a) in list.iter().enumerate() {
        let where_ = |f: &str| bad(format!("assets[{i}].{f}"));
        let o = a.as_object().ok_or_else(|| where_("(not an object)"))?;
        let id = o.get("id").and_then(Value::as_i64).filter(|&id| id > 0).ok_or_else(|| where_("id"))?;
        if !ids.insert(id) {
            return Err(where_("id (duplicate)"));
        }
        let kind = o.get("kind").and_then(Value::as_str).and_then(MediaKind::parse).ok_or_else(|| where_("kind"))?;
        let path = o.get("path").and_then(Value::as_str).filter(|p| !p.trim().is_empty() && p.len() < 4096).ok_or_else(|| where_("path"))?;
        let s = |k: &str| o.get(k).and_then(Value::as_str).map(|v| v.chars().take(64).collect::<String>());
        let u = |k: &str| o.get(k).and_then(Value::as_u64).and_then(|v| u32::try_from(v).ok());
        let f = |k: &str| o.get(k).and_then(Value::as_f64).filter(|v| v.is_finite() && *v >= 0.0);
        let file_name = o
            .get("fileName")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default());
        assets.push(FileAsset {
            id,
            kind,
            path: path.to_string(),
            relative_path: o.get("relativePath").and_then(Value::as_str).filter(|p| p.len() < 4096).map(str::to_string),
            file_name,
            file_size: o.get("fileSize").and_then(Value::as_u64).unwrap_or(0),
            meta: MediaMetadata {
                duration_seconds: f("durationSeconds"),
                width: u("width"),
                height: u("height"),
                frame_rate: f("frameRate"),
                video_codec: s("videoCodec"),
                audio_codec: s("audioCodec"),
                audio_channels: u("audioChannels"),
                sample_rate: u("sampleRate"),
                has_video: kind != MediaKind::Audio,
                has_audio: o.get("audioCodec").is_some_and(|v| !v.is_null()),
            },
        });
    }
    Ok(ProjectFile { payload, name, assets })
}

/// Where an asset is now: its saved absolute path, else the same relative
/// location next to the project (a project folder that was moved or copied
/// to another drive or machine). The bool says whether a file was found.
pub fn resolve(asset: &FileAsset, project_dir: &Path) -> (PathBuf, bool) {
    let abs = PathBuf::from(&asset.path);
    if abs.is_file() {
        return (abs, true);
    }
    if let Some(rel) = &asset.relative_path {
        let rel = Path::new(rel);
        // Only plain relative paths ("..", names); never an absolute or drive path from the file.
        if rel.components().all(|c| matches!(c, Component::Normal(_) | Component::ParentDir | Component::CurDir)) {
            let candidate = project_dir.join(rel);
            if candidate.is_file() {
                return (candidate.canonicalize().map(strip_verbatim).unwrap_or(candidate), true);
            }
        }
    }
    (abs, false)
}

/// `\\?\C:\x` → `C:\x` (canonicalize adds the verbatim prefix on Windows).
fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC") => PathBuf::from(rest),
        _ => p,
    }
}

/// `target` relative to `base`, if they share a drive/root ("../clips/a.mp4").
pub fn relative_path(base: &Path, target: &Path) -> Option<String> {
    let b: Vec<Component> = base.components().collect();
    let t: Vec<Component> = target.components().collect();
    let eq = |x: &Component, y: &Component| x.as_os_str().to_string_lossy().eq_ignore_ascii_case(&y.as_os_str().to_string_lossy());
    if b.is_empty() || t.is_empty() || !eq(&b[0], &t[0]) {
        return None;
    }
    let common = b.iter().zip(&t).take_while(|(x, y)| eq(x, y)).count();
    // Always "/" so the file reads the same on any system (Windows accepts both).
    let parts: Vec<String> = std::iter::repeat_n("..".to_string(), b.len() - common)
        .chain(t[common..].iter().map(|c| c.as_os_str().to_string_lossy().into_owned()))
        .collect();
    Some(parts.join("/"))
}

/// Writes `text` so that a crash or full disk never leaves a half-written
/// project: write a temporary file next to it, flush it to disk, keep the
/// previous version as `<name>.cfproj.bak`, then rename into place.
pub fn write_atomic(path: &Path, text: &str) -> AppResult<()> {
    let tmp = path.with_extension(format!("{EXTENSION}.tmp"));
    let result = (|| -> std::io::Result<()> {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        drop(f);
        if path.is_file() {
            std::fs::copy(path, backup_path(path))?;
        }
        std::fs::rename(&tmp, path)
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::Io(format!("could not save {}: {e}", path.display())));
    }
    Ok(())
}

pub fn backup_path(path: &Path) -> PathBuf {
    path.with_extension(format!("{EXTENSION}.bak"))
}

/// Reads a project file; if it is damaged but the backup from the previous
/// save is fine, opens that instead (the bool says so).
pub fn read(path: &Path) -> AppResult<(ProjectFile, bool)> {
    let meta = std::fs::metadata(path).map_err(|_| AppError::NotFound(format!("project file {}", path.display())))?;
    if meta.len() as usize > MAX_DOCUMENT_BYTES {
        return Err(bad("the file is too large"));
    }
    let text = std::fs::read_to_string(path).map_err(|e| AppError::Io(format!("could not read {}: {e}", path.display())))?;
    match parse(&text) {
        Ok(f) => Ok((f, false)),
        Err(e) => {
            let bak = backup_path(path);
            match std::fs::read_to_string(&bak).ok().and_then(|t| parse(&t).ok()) {
                Some(f) => Ok((f, true)),
                None => Err(e),
            }
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetMapping {
    /// Id in the project file.
    pub from: i64,
    /// Id in this machine's media library.
    pub to: i64,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(id: i64, path: &str) -> MediaAsset {
        MediaAsset {
            id,
            project_id: 1,
            file_path: path.into(),
            file_name: Path::new(path).file_name().unwrap().to_string_lossy().into(),
            kind: MediaKind::Video,
            status: crate::models::media::MediaStatus::Ready,
            error: None,
            file_size: 1234,
            duration_seconds: Some(12.5),
            width: Some(1920),
            height: Some(1080),
            frame_rate: Some(30.0),
            video_codec: Some("h264".into()),
            audio_codec: Some("aac".into()),
            audio_channels: Some(2),
            sample_rate: Some(48000),
            thumbnail_path: None,
            imported_at: String::new(),
            proxy_status: crate::models::media::ProxyStatus::Ready,
            proxy_path: None,
            proxy_error: None,
            reverse_status: crate::models::media::ReverseStatus::None,
            reverse_path: None,
            reverse_span: None,
            reverse_error: None,
            missing: false,
        }
    }

    const PAYLOAD: &str = r#"{"project":{"schemaVersion":3,"name":"Trip","clips":{}},"exportSettings":{"resolution":"720p"}}"#;

    #[test]
    fn compose_then_parse_round_trips() {
        let text = compose(PAYLOAD, &[asset(7, r"D:\work\clips\a.mp4")], Path::new(r"D:\work\trip.cfproj"), "2026-12-31T00:00:00Z").unwrap();
        let f = parse(&text).unwrap();
        assert_eq!(f.name, "Trip");
        let payload: Value = serde_json::from_str(&f.payload).unwrap();
        assert_eq!(payload["exportSettings"]["resolution"], "720p");
        assert_eq!(payload["project"]["name"], "Trip");
        assert_eq!(f.assets.len(), 1);
        let a = &f.assets[0];
        assert_eq!((a.id, a.kind, a.file_size), (7, MediaKind::Video, 1234));
        assert_eq!(a.relative_path.as_deref(), Some("clips/a.mp4"));
        assert_eq!(a.meta.frame_rate, Some(30.0));
    }

    #[test]
    fn rejects_foreign_newer_and_broken_files() {
        assert!(parse("{}").is_err());
        assert!(parse(r#"{"format":"clipforge-project","formatVersion":1}"#).is_err());
        let newer = r#"{"format":"clipforge-project","formatVersion":9,"project":{"schemaVersion":3,"name":"x"}}"#;
        assert!(parse(newer).unwrap_err().to_string().contains("newer version"));
        let dup = r#"{"format":"clipforge-project","formatVersion":1,"project":{"schemaVersion":3,"name":"x"},
            "assets":[{"id":1,"kind":"video","path":"a.mp4"},{"id":1,"kind":"video","path":"b.mp4"}]}"#;
        assert!(parse(dup).is_err());
        let bad_kind = r#"{"format":"clipforge-project","formatVersion":1,"project":{"schemaVersion":3,"name":"x"},
            "assets":[{"id":1,"kind":"exe","path":"a.exe"}]}"#;
        assert!(parse(bad_kind).is_err());
    }

    #[test]
    fn relative_paths() {
        let rel = |b: &str, t: &str| relative_path(Path::new(b), Path::new(t));
        assert_eq!(rel(r"D:\work", r"D:\work\a.mp4").as_deref(), Some("a.mp4"));
        assert_eq!(rel(r"D:\work\proj", r"D:\media\a.mp4").as_deref(), Some("../../media/a.mp4"));
        assert_eq!(rel(r"d:\Work", r"D:\work\x\a.mp4").as_deref(), Some("x/a.mp4"));
        assert_eq!(rel(r"C:\work", r"D:\a.mp4"), None);
    }

    #[test]
    fn moved_project_folders_find_media_relatively_and_saves_are_atomic() {
        let dir = std::env::temp_dir().join(format!("cf-projfile-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("moved").join("clips")).unwrap();
        std::fs::write(dir.join("moved").join("clips").join("a.mp4"), b"x").unwrap();
        let a = FileAsset {
            id: 1,
            kind: MediaKind::Video,
            path: r"Z:\gone\clips\a.mp4".into(),
            relative_path: Some("clips/a.mp4".into()),
            file_name: "a.mp4".into(),
            file_size: 1,
            meta: MediaMetadata::default(),
        };
        let (p, found) = resolve(&a, &dir.join("moved"));
        assert!(found && p.ends_with(r"clips\a.mp4"), "{p:?}");
        // Absolute paths hidden in relativePath are ignored.
        let sneaky = FileAsset { relative_path: Some(r"C:\Windows\notepad.exe".into()), ..a.clone() };
        assert!(!resolve(&sneaky, &dir).1);

        let file = dir.join("p.cfproj");
        write_atomic(&file, "one").unwrap();
        write_atomic(&file, "two").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "two");
        assert_eq!(std::fs::read_to_string(backup_path(&file)).unwrap(), "one");
        assert!(!file.with_extension("cfproj.tmp").exists());

        // A damaged file falls back to the backup of the previous save.
        let good = compose(PAYLOAD, &[], &file, "t").unwrap();
        write_atomic(&file, &good).unwrap();
        write_atomic(&file, "{ damaged").unwrap();
        let (f, from_backup) = read(&file).unwrap();
        assert!(from_backup && f.name == "Trip");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
