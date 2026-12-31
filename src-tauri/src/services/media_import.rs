//! Media import pipeline.
//!
//! `import()` only validates paths and inserts `processing` rows; it returns
//! immediately. Background worker threads then probe each file, create its
//! thumbnail and mark it ready/error, notifying the UI after every asset.
//! Original files are only ever read, never moved, copied or modified.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use super::proxy::ProxyService;
use super::{probe, thumbnail};
use crate::db::{media_repo, Db};
use crate::error::{AppError, AppResult};
use crate::models::media::{ImportResult, MediaAsset, MediaKind, MediaStatus, RejectedFile};

/// Most files accepted in a single import call.
pub const MAX_FILES_PER_IMPORT: usize = 500;

/// Receives every asset whose processing finished (ready or error).
pub trait AssetNotifier: Send + Sync + 'static {
    fn asset_updated(&self, asset: &MediaAsset);
    /// Proxy encoding progress, 0.0..=1.0 (throttled by the caller).
    fn proxy_progress(&self, _id: i64, _progress: f32) {}
}

pub struct ImportService {
    db: Db,
    thumbs_dir: PathBuf,
    queue: Sender<i64>,
    /// Gets each asset once it is ready (None in tests that don't need proxies).
    proxies: Option<Arc<ProxyService>>,
}

impl ImportService {
    /// Starts `workers` background threads. Kept low (1–2) on purpose: each job
    /// runs FFprobe/FFmpeg, and the target machine is a 4-thread laptop CPU.
    pub fn start(
        db: Db,
        thumbs_dir: PathBuf,
        notifier: Arc<dyn AssetNotifier>,
        workers: usize,
        proxies: Option<Arc<ProxyService>>,
    ) -> AppResult<Arc<Self>> {
        std::fs::create_dir_all(&thumbs_dir)?;
        let (tx, rx) = mpsc::channel::<i64>();
        let rx = Arc::new(Mutex::new(rx));

        for n in 0..workers.max(1) {
            let (db, dir, rx, notifier) = (db.clone(), thumbs_dir.clone(), rx.clone(), notifier.clone());
            let proxies = proxies.clone();
            thread::Builder::new()
                .name(format!("media-worker-{n}"))
                .spawn(move || worker_loop(&db, &dir, &rx, notifier.as_ref(), proxies.as_deref()))
                .map_err(|e| AppError::Internal(format!("could not start media worker: {e}")))?;
        }

        Ok(Arc::new(Self { db, thumbs_dir, queue: tx, proxies }))
    }

    pub fn import(&self, project_id: i64, paths: Vec<String>) -> AppResult<ImportResult> {
        let mut queued = Vec::new();
        let mut rejected = Vec::new();

        for (i, raw) in paths.into_iter().enumerate() {
            if i >= MAX_FILES_PER_IMPORT {
                rejected.push(RejectedFile {
                    path: raw,
                    reason: format!("Too many files in one import (limit {MAX_FILES_PER_IMPORT})"),
                });
                continue;
            }
            match self.validate(project_id, &raw) {
                Ok((path, kind, size)) => {
                    let name = path
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_else(|| raw.clone());
                    let path_str = path.to_string_lossy().into_owned();
                    let asset = {
                        let conn = self.db.conn()?;
                        media_repo::insert_processing(&conn, project_id, &path_str, &name, kind, size)?
                    };
                    self.enqueue(asset.id)?;
                    queued.push(asset);
                }
                Err(reason) => rejected.push(RejectedFile { path: raw, reason }),
            }
        }
        Ok(ImportResult { queued, rejected })
    }

    /// Checks a user-supplied path. The error string is shown to the user.
    fn validate(&self, project_id: i64, raw: &str) -> Result<(PathBuf, MediaKind, u64), String> {
        let path = Path::new(raw);
        let meta = std::fs::metadata(path).map_err(|_| "File not found".to_string())?;
        if meta.is_dir() {
            return Err("Folders can't be imported; select the files inside".into());
        }
        let kind = MediaKind::from_path(path).ok_or_else(|| {
            let ext = path.extension().map(|e| e.to_string_lossy().to_uppercase());
            match ext {
                Some(ext) => format!("Unsupported format (.{ext})"),
                None => "Unsupported format (no file extension)".into(),
            }
        })?;
        let path = normalize(path).map_err(|e| format!("Can't access file: {e}"))?;
        let conn = self.db.conn().map_err(|e| e.to_string())?;
        if media_repo::exists(&conn, project_id, &path.to_string_lossy()).map_err(|e| e.to_string())? {
            return Err("Already in this project".into());
        }
        Ok((path, kind, meta.len()))
    }

    fn enqueue(&self, id: i64) -> AppResult<()> {
        self.queue
            .send(id)
            .map_err(|_| AppError::Internal("media workers have stopped".into()))
    }

    /// Re-queues assets left in `processing` by a previous session that was closed mid-import.
    pub fn resume_interrupted(&self) -> AppResult<usize> {
        let ids = media_repo::ids_with_status(&*self.db.conn()?, MediaStatus::Processing)?;
        for &id in &ids {
            self.enqueue(id)?;
        }
        Ok(ids.len())
    }

    pub fn retry(&self, id: i64) -> AppResult<MediaAsset> {
        let asset = {
            let conn = self.db.conn()?;
            if !media_repo::mark_processing(&conn, id)? {
                return Err(AppError::NotFound(format!("media asset {id}")));
            }
            media_repo::get(&conn, id)?.ok_or_else(|| AppError::NotFound(format!("media asset {id}")))?
        };
        self.enqueue(id)?;
        Ok(asset)
    }

    /// Removes assets from the project and deletes their generated thumbnails
    /// and proxies (stopping a proxy encode in progress). The user's original
    /// media files are never touched.
    pub fn remove(&self, ids: &[i64]) -> AppResult<()> {
        if let Some(p) = &self.proxies {
            p.cancel(ids);
        }
        let files = media_repo::delete(&*self.db.conn()?, ids)?;
        for f in files {
            self.delete_generated(Path::new(&f));
        }
        Ok(())
    }

    /// Adds a file from an opened project to the library of `project_id`
    /// (or finds it there) and returns its id. The file is processed like an import.
    pub fn adopt(&self, project_id: i64, path: &Path) -> AppResult<i64> {
        let path = normalize(path).map_err(|e| AppError::Io(format!("{}: {e}", path.display())))?;
        let path_str = path.to_string_lossy().into_owned();
        let conn = self.db.conn()?;
        if let Some(id) = media_repo::find_by_path(&conn, project_id, &path_str)? {
            return Ok(id);
        }
        let kind = MediaKind::from_path(&path).ok_or_else(|| AppError::InvalidInput(format!("unsupported file {path_str}")))?;
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path_str.clone());
        let asset = media_repo::insert_processing(&conn, project_id, &path_str, &name, kind, size)?;
        drop(conn);
        self.enqueue(asset.id)?;
        Ok(asset.id)
    }

    /// Points a (missing) asset at another file of the same kind, keeping its
    /// id so every clip using it follows. Metadata, thumbnail and proxies are
    /// made again from the new file. The old and new files are never modified.
    pub fn relink(&self, id: i64, new_path: &Path) -> AppResult<MediaAsset> {
        let current = media_repo::get(&*self.db.conn()?, id)?.ok_or_else(|| AppError::NotFound(format!("media asset {id}")))?;
        let meta = std::fs::metadata(new_path).map_err(|_| AppError::NotFound(format!("file {}", new_path.display())))?;
        if !meta.is_file() {
            return Err(AppError::InvalidInput("choose a file, not a folder".into()));
        }
        let kind = MediaKind::from_path(new_path);
        if kind != Some(current.kind) {
            return Err(AppError::InvalidInput(format!(
                "{} is not a {} file",
                new_path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                current.kind.as_str()
            )));
        }
        let path = normalize(new_path).map_err(|e| AppError::Io(e.to_string()))?;
        let path_str = path.to_string_lossy().into_owned();
        {
            let conn = self.db.conn()?;
            if let Some(other) = media_repo::find_by_path(&conn, current.project_id, &path_str)? {
                if other != id {
                    return Err(AppError::InvalidInput("that file is already in this project as another item".into()));
                }
            }
        }
        if let Some(p) = &self.proxies {
            p.cancel(&[id]);
        }
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let old = media_repo::relink(&*self.db.conn()?, id, &path_str, &name, meta.len())?;
        for f in old {
            self.delete_generated(Path::new(&f));
        }
        self.enqueue(id)?;
        media_repo::get(&*self.db.conn()?, id)?.ok_or_else(|| AppError::NotFound(format!("media asset {id}")))
    }

    /// Removes every asset of a project (its generated files too).
    pub fn remove_project_media(&self, project_id: i64) -> AppResult<()> {
        let ids: Vec<i64> = media_repo::list(&*self.db.conn()?, project_id)?.into_iter().map(|a| a.id).collect();
        self.remove(&ids)
    }

    /// Only deletes files inside our own thumbnails or proxies folders.
    fn delete_generated(&self, path: &Path) {
        if path.starts_with(&self.thumbs_dir) {
            let _ = std::fs::remove_file(path);
        } else if let Some(p) = &self.proxies {
            p.delete_file(path);
        }
    }
}

fn worker_loop(
    db: &Db,
    thumbs_dir: &Path,
    rx: &Mutex<Receiver<i64>>,
    notifier: &dyn AssetNotifier,
    proxies: Option<&ProxyService>,
) {
    loop {
        // Hold the lock only while waiting for the next job, not while processing it.
        let next = match rx.lock() {
            Ok(guard) => guard.recv(),
            Err(_) => return,
        };
        let Ok(id) = next else { return }; // channel closed: app is shutting down
        match process_asset(db, thumbs_dir, id) {
            Ok(Some(asset)) => {
                notifier.asset_updated(&asset);
                if asset.status == MediaStatus::Ready {
                    if let Some(p) = proxies {
                        p.enqueue(asset.id);
                    }
                }
            }
            Ok(None) => {} // removed while queued
            Err(e) => eprintln!("[media] asset {id}: {e}"),
        }
    }
}

/// Probes one asset and builds its thumbnail. Returns the updated asset, or
/// None if it was removed from the project in the meantime.
pub(crate) fn process_asset(db: &Db, thumbs_dir: &Path, id: i64) -> AppResult<Option<MediaAsset>> {
    let Some(asset) = media_repo::get(&*db.conn()?, id)? else {
        return Ok(None);
    };
    let src = PathBuf::from(&asset.file_path);

    let fail = |msg: String| -> AppResult<Option<MediaAsset>> {
        let conn = db.conn()?;
        media_repo::mark_error(&conn, id, &msg)?;
        media_repo::get(&conn, id)
    };

    if !src.is_file() {
        return fail("The original file was moved or deleted".into());
    }

    // DB lock is NOT held during the slow FFprobe/FFmpeg work below.
    let mut meta = match probe::probe(&src) {
        Ok(m) => m,
        Err(e) => return fail(message(e)),
    };

    match asset.kind {
        MediaKind::Video if !meta.has_video => return fail("No video stream found in this file".into()),
        MediaKind::Audio if !meta.has_audio => return fail("No audio stream found in this file".into()),
        MediaKind::Image if !meta.has_video => return fail("Could not decode this image".into()),
        MediaKind::Audio => {
            // Ignore any embedded cover art dimensions for audio.
            meta.width = None;
            meta.height = None;
            meta.frame_rate = None;
            meta.video_codec = None;
        }
        MediaKind::Image => {
            // Still images have no meaningful duration or frame rate.
            meta.duration_seconds = None;
            meta.frame_rate = None;
        }
        MediaKind::Video => {}
    }

    // A thumbnail failure is not fatal: the asset is still usable, the UI shows an icon.
    let thumb = match asset.kind {
        MediaKind::Audio => None,
        kind => {
            let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
            let dest = thumbs_dir.join(format!("{id}-{stamp}.jpg"));
            let made = if kind == MediaKind::Video {
                thumbnail::video_thumbnail(&src, &dest, meta.duration_seconds)
            } else {
                thumbnail::image_preview(&src, &dest)
            };
            match made {
                Ok(()) => Some(dest),
                Err(e) => {
                    eprintln!("[media] thumbnail for asset {id}: {e}");
                    None
                }
            }
        }
    };

    let conn = db.conn()?;
    let thumb_str = thumb.as_ref().map(|p| p.to_string_lossy().into_owned());
    if !media_repo::mark_ready(&conn, id, &meta, thumb_str.as_deref())? {
        if let Some(t) = &thumb {
            let _ = std::fs::remove_file(t); // asset was removed while we worked
        }
        return Ok(None);
    }
    media_repo::get(&conn, id)
}

fn message(e: AppError) -> String {
    match e {
        AppError::InvalidInput(m) | AppError::NotFound(m) | AppError::Internal(m) | AppError::Io(m) => m,
        AppError::Database(m) => format!("Database error: {m}"),
    }
}

/// Absolute, canonical path without Windows' `\\?\` prefix, so the same file
/// always maps to the same string (used for duplicate detection).
fn normalize(path: &Path) -> std::io::Result<PathBuf> {
    let canonical = std::fs::canonicalize(path)?;
    let s = canonical.to_string_lossy();
    Ok(match s.strip_prefix(r"\\?\") {
        Some(rest) if !rest.starts_with("UNC\\") => PathBuf::from(rest),
        Some(rest) => PathBuf::from(format!(r"\\{}", &rest[4..])),
        None => canonical,
    })
}

#[cfg(test)]
mod tests {
    //! End-to-end tests with real media files generated by FFmpeg
    //! (requires ffmpeg and ffprobe on PATH, as the app itself does).
    use super::*;
    use crate::db::DEFAULT_PROJECT_ID;
    use std::process::Command;
    use std::time::{Duration, Instant};

    struct CollectingNotifier(Mutex<Vec<MediaAsset>>);
    impl AssetNotifier for CollectingNotifier {
        fn asset_updated(&self, asset: &MediaAsset) {
            self.0.lock().unwrap().push(asset.clone());
        }
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("clipforge-test-{tag}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn ffmpeg(args: &[&str]) {
        let ok = Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y"])
            .args(args)
            .status()
            .expect("ffmpeg must be on PATH to run media tests")
            .success();
        assert!(ok, "ffmpeg failed: {args:?}");
    }

    /// Generates one real file of each kind.
    fn make_samples(dir: &Path) -> (PathBuf, PathBuf, PathBuf) {
        let video = dir.join("sample clip.mp4");
        let image = dir.join("still.png");
        let audio = dir.join("tone.wav");
        ffmpeg(&[
            "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=3",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2", "-shortest",
            video.to_str().unwrap(),
        ]);
        ffmpeg(&["-f", "lavfi", "-i", "testsrc2=size=800x600", "-frames:v", "1", image.to_str().unwrap()]);
        ffmpeg(&[
            "-f", "lavfi", "-i", "sine=frequency=220:duration=2:sample_rate=48000",
            "-ac", "1", audio.to_str().unwrap(),
        ]);
        (video, image, audio)
    }

    fn wait_until_processed(db: &Db) {
        let start = Instant::now();
        loop {
            let pending = media_repo::ids_with_status(&db.conn().unwrap(), MediaStatus::Processing).unwrap();
            if pending.is_empty() {
                return;
            }
            assert!(start.elapsed() < Duration::from_secs(90), "import did not finish in time");
            thread::sleep(Duration::from_millis(100));
        }
    }

    #[test]
    fn imports_real_video_image_and_audio() {
        let dir = temp_dir("import");
        let (video, image, audio) = make_samples(&dir);
        let thumbs = dir.join("thumbs");
        let db = Db::open_in_memory().unwrap();
        let notifier = Arc::new(CollectingNotifier(Mutex::new(Vec::new())));
        let svc = ImportService::start(db.clone(), thumbs.clone(), notifier.clone(), 2, None).unwrap();

        let paths = [&video, &image, &audio].map(|p| p.to_string_lossy().into_owned()).to_vec();
        let result = svc.import(DEFAULT_PROJECT_ID, paths).unwrap();
        assert_eq!(result.queued.len(), 3, "rejected: {:?}", result.rejected);
        assert!(result.queued.iter().all(|a| a.status == MediaStatus::Processing));

        wait_until_processed(&db);
        let assets = media_repo::list(&db.conn().unwrap(), DEFAULT_PROJECT_ID).unwrap();
        let by_kind = |k: MediaKind| assets.iter().find(|a| a.kind == k).unwrap().clone();

        let v = by_kind(MediaKind::Video);
        assert_eq!(v.status, MediaStatus::Ready, "video error: {:?}", v.error);
        assert_eq!((v.width, v.height), (Some(640), Some(360)));
        assert_eq!(v.frame_rate, Some(30.0));
        assert_eq!(v.video_codec.as_deref(), Some("h264"));
        assert_eq!(v.audio_codec.as_deref(), Some("aac"));
        assert_eq!(v.audio_channels, Some(2));
        assert!((v.duration_seconds.unwrap() - 3.0).abs() < 0.2);
        assert!(v.file_size > 0);
        let vthumb = PathBuf::from(v.thumbnail_path.as_ref().expect("video thumbnail"));
        assert!(vthumb.is_file() && vthumb.starts_with(&thumbs));

        let i = by_kind(MediaKind::Image);
        assert_eq!(i.status, MediaStatus::Ready, "image error: {:?}", i.error);
        assert_eq!((i.width, i.height), (Some(800), Some(600)));
        assert_eq!(i.duration_seconds, None);
        assert!(PathBuf::from(i.thumbnail_path.as_ref().expect("image preview")).is_file());

        let a = by_kind(MediaKind::Audio);
        assert_eq!(a.status, MediaStatus::Ready, "audio error: {:?}", a.error);
        assert_eq!(a.audio_codec.as_deref(), Some("pcm_s16le"));
        assert_eq!(a.audio_channels, Some(1));
        assert_eq!(a.sample_rate, Some(48000));
        assert!((a.duration_seconds.unwrap() - 2.0).abs() < 0.1);
        assert_eq!(a.thumbnail_path, None);

        assert_eq!(notifier.0.lock().unwrap().len(), 3, "UI must be notified once per asset");

        // Removing deletes our thumbnail but never the original file.
        svc.remove(&[v.id]).unwrap();
        assert!(!vthumb.exists());
        assert!(video.is_file(), "original video must be kept");
        assert!(media_repo::get(&db.conn().unwrap(), v.id).unwrap().is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_unsupported_missing_and_duplicate_files() {
        let dir = temp_dir("reject");
        let (video, _, _) = make_samples(&dir);
        let text = dir.join("notes.txt");
        std::fs::write(&text, "hello").unwrap();
        let db = Db::open_in_memory().unwrap();
        let svc = ImportService::start(db.clone(), dir.join("thumbs"), Arc::new(CollectingNotifier(Mutex::new(vec![]))), 1, None).unwrap();

        let v = video.to_string_lossy().into_owned();
        let result = svc
            .import(
                DEFAULT_PROJECT_ID,
                vec![
                    v.clone(),
                    v.clone(), // duplicate in the same batch
                    text.to_string_lossy().into_owned(),
                    dir.join("missing.mp4").to_string_lossy().into_owned(),
                    dir.to_string_lossy().into_owned(), // a folder
                ],
            )
            .unwrap();
        assert_eq!(result.queued.len(), 1);
        let reasons: Vec<_> = result.rejected.iter().map(|r| r.reason.as_str()).collect();
        assert_eq!(reasons.len(), 4, "{reasons:?}");
        assert!(reasons.contains(&"Already in this project"));
        assert!(reasons.contains(&"Unsupported format (.TXT)"));
        assert!(reasons.contains(&"File not found"));
        assert!(reasons.iter().any(|r| r.starts_with("Folders")));
        wait_until_processed(&db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn raw_aac_duration_is_exact_not_estimated() {
        let dir = temp_dir("aac");
        let aac = dir.join("tone.aac");
        ffmpeg(&[
            "-f", "lavfi", "-i", "sine=frequency=330:duration=3:sample_rate=48000",
            "-ac", "2", "-c:a", "aac", "-f", "adts", aac.to_str().unwrap(),
        ]);
        let meta = probe::probe(&aac).unwrap();
        let d = meta.duration_seconds.unwrap();
        // Bitrate estimation is typically off by >0.5 s here; packet counting is within one frame.
        assert!((d - 3.0).abs() < 0.05, "duration was {d}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_file_ends_in_error_state() {
        let dir = temp_dir("corrupt");
        let fake = dir.join("broken.mp4");
        std::fs::write(&fake, b"this is not a video").unwrap();
        let db = Db::open_in_memory().unwrap();
        let notifier = Arc::new(CollectingNotifier(Mutex::new(vec![])));
        let svc = ImportService::start(db.clone(), dir.join("thumbs"), notifier.clone(), 1, None).unwrap();

        let result = svc.import(DEFAULT_PROJECT_ID, vec![fake.to_string_lossy().into_owned()]).unwrap();
        wait_until_processed(&db);
        let asset = media_repo::get(&db.conn().unwrap(), result.queued[0].id).unwrap().unwrap();
        assert_eq!(asset.status, MediaStatus::Error);
        let error = asset.error.expect("error message");
        assert!(error.starts_with("Not a readable media file"), "{error}");
        assert!(!error.contains(&*fake.to_string_lossy()), "path should not be repeated: {error}");
        assert!(fake.is_file(), "original file must be kept");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
