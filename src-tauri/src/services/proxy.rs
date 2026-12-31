//! Playback proxies.
//!
//! The editor never plays original files. Every ready asset gets a small,
//! uniformly-encoded copy in the app's cache folder:
//!
//! | kind  | proxy                                                              |
//! |-------|--------------------------------------------------------------------|
//! | video | H.264 (yuv420p) + AAC stereo MP4, at most 1280x720, keyframe every 0.5 s |
//! | audio | AAC stereo 48 kHz in MP4 (.m4a)                                     |
//! | image | WebP (alpha kept), at most 1920 px on the long side                 |
//!
//! Why every file and not only large ones: WebView2 can't decode some of the
//! supported formats (AVI/Xvid, many MKV/MOV codecs), dense keyframes make
//! seeking fast, 720p keeps decoding cheap on integrated GPUs when several
//! tracks overlap, and the UI is only ever allowed to read this one folder.
//! Final export (a later phase) reads the originals, never proxies.
//!
//! One worker thread, so proxy encoding never competes with more than one
//! FFmpeg import job on a 4-thread CPU.
//!
//! The same worker makes *reversed* proxies on demand (when a clip is set to
//! play in reverse): the proxy reversed in chunks, see `services::reverse`.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::media_import::AssetNotifier;
use super::process::{self, CANCELLED, FFMPEG};
use crate::db::{media_repo, Db};
use crate::error::{AppError, AppResult};
use crate::models::media::{MediaAsset, MediaKind, MediaStatus, ProxyStatus, ReverseStatus};

pub const MAX_PROXY_WIDTH: u32 = 1280;
pub const MAX_PROXY_HEIGHT: u32 = 720;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

type CurrentJob = Arc<Mutex<Option<(i64, Arc<AtomicBool>)>>>;

pub struct ProxyService {
    db: Db,
    dir: PathBuf,
    queue: Sender<Job>,
    /// The asset being encoded right now and its cancel flag.
    current: CurrentJob,
}

impl ProxyService {
    pub fn start(db: Db, dir: PathBuf, notifier: Arc<dyn AssetNotifier>) -> AppResult<Arc<Self>> {
        std::fs::create_dir_all(&dir)?;
        let (tx, rx) = mpsc::channel::<Job>();
        let current: CurrentJob = Arc::new(Mutex::new(None));
        {
            let (db, dir, current) = (db.clone(), dir.clone(), current.clone());
            thread::Builder::new()
                .name("proxy-worker".into())
                .spawn(move || worker_loop(&db, &dir, &rx, &current, notifier.as_ref()))
                .map_err(|e| AppError::Internal(format!("could not start proxy worker: {e}")))?;
        }
        Ok(Arc::new(Self { db, dir, queue: tx, current }))
    }

    pub fn enqueue(&self, id: i64) {
        let _ = self.queue.send(Job::Proxy(id));
    }

    /// Asks for the reversed playback copy of an asset. Returns at once; the
    /// asset updates (event) when it is ready.
    pub fn request_reverse(&self, id: i64) -> AppResult<MediaAsset> {
        let conn = self.db.conn()?;
        let asset = media_repo::get(&conn, id)?.ok_or_else(|| AppError::NotFound(format!("media asset {id}")))?;
        if asset.kind == MediaKind::Image {
            return Err(AppError::InvalidInput("pictures can't be reversed".into()));
        }
        let ready = asset.reverse_status == ReverseStatus::Ready && asset.reverse_path.as_deref().is_some_and(|p| Path::new(p).is_file());
        if !ready && !matches!(asset.reverse_status, ReverseStatus::Pending | ReverseStatus::Processing) {
            media_repo::set_reverse_status(&conn, id, ReverseStatus::Pending, None)?;
            let _ = self.queue.send(Job::Reverse(id));
        }
        drop(conn);
        media_repo::get(&*self.db.conn()?, id)?.ok_or_else(|| AppError::NotFound(format!("media asset {id}")))
    }

    /// Queues every ready asset that has no usable proxy (first run after
    /// upgrading, an interrupted session, or a cleared cache).
    pub fn resume(&self) -> AppResult<usize> {
        let ids = media_repo::ids_needing_proxy(&*self.db.conn()?)?;
        for &id in &ids {
            media_repo::set_proxy_status(&*self.db.conn()?, id, ProxyStatus::Pending, None)?;
            self.enqueue(id);
        }
        let reverse = media_repo::ids_needing_reverse(&*self.db.conn()?)?;
        for &id in &reverse {
            let _ = self.queue.send(Job::Reverse(id));
        }
        Ok(ids.len() + reverse.len())
    }

    /// Re-queues one asset (after a proxy error).
    pub fn retry(&self, id: i64) -> AppResult<MediaAsset> {
        let conn = self.db.conn()?;
        let asset = media_repo::get(&conn, id)?.ok_or_else(|| AppError::NotFound(format!("media asset {id}")))?;
        if asset.status != MediaStatus::Ready {
            return Err(AppError::InvalidInput("the file must import successfully first".into()));
        }
        media_repo::set_proxy_status(&conn, id, ProxyStatus::Pending, None)?;
        drop(conn);
        self.enqueue(id);
        media_repo::get(&*self.db.conn()?, id)?.ok_or_else(|| AppError::NotFound(format!("media asset {id}")))
    }

    /// Stops the running encode if it belongs to one of these assets.
    pub fn cancel(&self, ids: &[i64]) {
        if let Ok(current) = self.current.lock() {
            if let Some((id, flag)) = current.as_ref() {
                if ids.contains(id) {
                    flag.store(true, Ordering::Relaxed);
                }
            }
        }
    }

    /// Deletes a proxy file, but only one inside our own proxies folder.
    pub fn delete_file(&self, path: &Path) -> bool {
        if path.starts_with(&self.dir) {
            let _ = std::fs::remove_file(path);
            true
        } else {
            false
        }
    }
}

enum Job {
    Proxy(i64),
    Reverse(i64),
}

fn worker_loop(db: &Db, dir: &Path, rx: &Receiver<Job>, current: &CurrentJob, notifier: &dyn AssetNotifier) {
    while let Ok(job) = rx.recv() {
        let id = match job {
            Job::Proxy(id) | Job::Reverse(id) => id,
        };
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut c) = current.lock() {
            *c = Some((id, flag.clone()));
        }
        let result = match job {
            Job::Proxy(id) => make_proxy(db, dir, id, &flag, notifier),
            Job::Reverse(id) => make_reverse(db, dir, id, &flag, notifier),
        };
        match result {
            Ok(Some(asset)) => {
                // Announce this result first: the reversal below sends newer states of the same asset.
                notifier.asset_updated(&asset);
                // A reversal asked for before the proxy existed (e.g. after relinking).
                if asset.proxy_status == ProxyStatus::Ready && asset.reverse_status == ReverseStatus::Pending {
                    if let Job::Proxy(id) = job {
                        reverse_after_proxy(db, dir, id, &flag, notifier);
                    }
                }
            }
            Ok(None) => {}
            Err(e) => eprintln!("[proxy] asset {id}: {e}"),
        }
        if let Ok(mut c) = current.lock() {
            *c = None;
        }
    }
}

/// FFmpeg arguments for a proxy. `fps` sets the keyframe interval (0.5 s).
pub fn proxy_args(kind: MediaKind, src: &Path, dest: &Path, fps: Option<f64>) -> Vec<OsString> {
    let mut a: Vec<OsString> = ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-i"]
        .iter()
        .map(OsString::from)
        .collect();
    a.push(src.as_os_str().to_owned());
    let mut push = |items: &[&str]| a.extend(items.iter().map(OsString::from));
    match kind {
        MediaKind::Video => {
            let gop = ((fps.unwrap_or(30.0) / 2.0).round() as u32).max(1).to_string();
            let scale = format!(
                "scale='min({MAX_PROXY_WIDTH},iw)':'min({MAX_PROXY_HEIGHT},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p"
            );
            push(&["-map", "0:v:0", "-map", "0:a:0?", "-vf", &scale]);
            push(&["-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-bf", "0"]);
            push(&["-g", &gop, "-keyint_min", &gop, "-sc_threshold", "0"]);
            push(&["-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000"]);
            push(&["-movflags", "+faststart", "-threads", "2", "-f", "mp4"]);
        }
        MediaKind::Audio => {
            push(&["-map", "0:a:0", "-vn", "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-ar", "48000"]);
            push(&["-movflags", "+faststart", "-threads", "2", "-f", "mp4"]);
        }
        MediaKind::Image => {
            push(&[
                "-frames:v",
                "1",
                "-vf",
                "scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease",
                "-c:v",
                "libwebp",
                "-quality",
                "88",
                "-f",
                "webp",
            ]);
        }
    }
    push(&["-progress", "pipe:1", "-nostats"]);
    a.push(dest.as_os_str().to_owned());
    a
}

fn extension(kind: MediaKind) -> &'static str {
    match kind {
        MediaKind::Video => "mp4",
        MediaKind::Audio => "m4a",
        MediaKind::Image => "webp",
    }
}

/// Generous upper bound: a slow laptop encodes 720p at well over 1x realtime.
fn timeout_for(asset: &MediaAsset) -> Duration {
    let secs = asset.duration_seconds.unwrap_or(0.0).max(0.0);
    Duration::from_secs(120 + (secs * 6.0) as u64)
}

/// Builds one proxy. Returns the updated asset to send to the UI, or None
/// when there is nothing to report (removed, not ready yet, already done).
pub(crate) fn make_proxy(
    db: &Db,
    dir: &Path,
    id: i64,
    cancel: &AtomicBool,
    notifier: &dyn AssetNotifier,
) -> AppResult<Option<MediaAsset>> {
    let Some(asset) = media_repo::get(&*db.conn()?, id)? else { return Ok(None) };
    if asset.status != MediaStatus::Ready {
        return Ok(None); // queued again once the import finishes
    }
    if asset.proxy_status == ProxyStatus::Ready && asset.proxy_path.as_deref().is_some_and(|p| Path::new(p).is_file()) {
        return Ok(None); // duplicate queue entry
    }

    let fail = |msg: &str| -> AppResult<Option<MediaAsset>> {
        let conn = db.conn()?;
        media_repo::set_proxy_status(&conn, id, ProxyStatus::Error, Some(msg))?;
        media_repo::get(&conn, id)
    };
    let src = PathBuf::from(&asset.file_path);
    if !src.is_file() {
        return fail("The original file was moved or deleted");
    }

    media_repo::set_proxy_status(&*db.conn()?, id, ProxyStatus::Processing, None)?;
    if let Some(a) = media_repo::get(&*db.conn()?, id)? {
        notifier.asset_updated(&a);
    }

    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let dest = dir.join(format!("{id}-{stamp}.{}", extension(asset.kind)));
    let tmp = dir.join(format!("{id}-{stamp}.tmp"));
    let args = proxy_args(asset.kind, &src, &tmp, asset.frame_rate);

    let total_us = asset.duration_seconds.unwrap_or(0.0) * 1_000_000.0;
    let mut last_report = Instant::now() - PROGRESS_INTERVAL;
    let result = process::run_streaming(FFMPEG, &args, timeout_for(&asset), cancel, |line| {
        if total_us <= 0.0 || last_report.elapsed() < PROGRESS_INTERVAL {
            return;
        }
        if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.trim().parse::<f64>().ok()) {
            last_report = Instant::now();
            notifier.proxy_progress(id, (us / total_us).clamp(0.0, 1.0) as f32);
        }
    });

    let output = match result {
        Ok(out) => out,
        Err(AppError::Internal(m)) if m == CANCELLED => {
            let _ = std::fs::remove_file(&tmp);
            return Ok(None);
        }
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            return fail(&format!("Could not create the preview copy: {e}"));
        }
    };
    if !output.success || !tmp.is_file() {
        let _ = std::fs::remove_file(&tmp);
        return fail(&format!("Could not create the preview copy ({})", output.error_summary()));
    }
    std::fs::rename(&tmp, &dest)?;

    let conn = db.conn()?;
    match media_repo::set_proxy_ready(&conn, id, &dest.to_string_lossy())? {
        None => {
            let _ = std::fs::remove_file(&dest); // removed from the project while encoding
            Ok(None)
        }
        Some(previous) => {
            if let Some(old) = previous.map(PathBuf::from) {
                if old != dest && old.starts_with(dir) {
                    let _ = std::fs::remove_file(old);
                }
            }
            media_repo::get(&conn, id)
        }
    }
}

fn reverse_after_proxy(db: &Db, dir: &Path, id: i64, flag: &AtomicBool, notifier: &dyn AssetNotifier) {
    match make_reverse(db, dir, id, flag, notifier) {
        Ok(Some(a)) => notifier.asset_updated(&a),
        Ok(None) => {}
        Err(e) => eprintln!("[proxy] reverse of asset {id}: {e}"),
    }
}

/// Makes the reversed playback copy from the asset's proxy.
pub(crate) fn make_reverse(db: &Db, dir: &Path, id: i64, cancel: &AtomicBool, notifier: &dyn AssetNotifier) -> AppResult<Option<MediaAsset>> {
    let Some(asset) = media_repo::get(&*db.conn()?, id)? else { return Ok(None) };
    if asset.reverse_status == ReverseStatus::Ready && asset.reverse_path.as_deref().is_some_and(|p| Path::new(p).is_file()) {
        return Ok(None);
    }
    let proxy = match (&asset.proxy_status, &asset.proxy_path) {
        (ProxyStatus::Ready, Some(p)) if Path::new(p).is_file() => PathBuf::from(p),
        _ => return Ok(None), // made once the proxy is ready (see worker_loop)
    };
    media_repo::set_reverse_status(&*db.conn()?, id, ReverseStatus::Processing, None)?;
    if let Some(a) = media_repo::get(&*db.conn()?, id)? {
        notifier.asset_updated(&a);
    }
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let work = dir.join(format!("rev-{id}-{stamp}"));
    let tmp = work.join("out.mp4");
    let dest = dir.join(format!("{id}-{stamp}-rev.{}", if asset.kind == MediaKind::Audio { "m4a" } else { "mp4" }));
    let result = super::reverse::reverse_proxy(&proxy, &tmp, &work, cancel, |p| notifier.proxy_progress(id, p as f32));
    let outcome = result.and_then(|span| {
        std::fs::rename(&tmp, &dest)?;
        Ok(span)
    });
    let _ = std::fs::remove_dir_all(&work);
    let conn = db.conn()?;
    match outcome {
        Ok(span) => match media_repo::set_reverse_ready(&conn, id, &dest.to_string_lossy(), span)? {
            None => {
                let _ = std::fs::remove_file(&dest);
                Ok(None)
            }
            Some(previous) => {
                if let Some(old) = previous.map(PathBuf::from) {
                    if old != dest && old.starts_with(dir) {
                        let _ = std::fs::remove_file(old);
                    }
                }
                media_repo::get(&conn, id)
            }
        },
        Err(AppError::Internal(m)) if m == CANCELLED => {
            media_repo::set_reverse_status(&conn, id, ReverseStatus::Pending, None)?;
            Ok(None)
        }
        Err(e) => {
            media_repo::set_reverse_status(&conn, id, ReverseStatus::Error, Some(&format!("Could not make the reversed preview: {e}")))?;
            media_repo::get(&conn, id)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::DEFAULT_PROJECT_ID;
    use crate::services::{media_import, probe};
    use std::process::Command;

    struct Quiet;
    impl AssetNotifier for Quiet {
        fn asset_updated(&self, _: &MediaAsset) {}
    }

    fn ffmpeg(args: &[&str]) {
        assert!(Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y"])
            .args(args)
            .status()
            .expect("ffmpeg on PATH")
            .success());
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let d = std::env::temp_dir().join(format!("clipforge-proxy-{tag}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// Imports a file synchronously (probe + thumbnail) and returns its id.
    fn import(db: &Db, dir: &Path, file: &Path) -> i64 {
        let kind = MediaKind::from_path(file).unwrap();
        let name = file.file_name().unwrap().to_string_lossy().into_owned();
        let a = media_repo::insert_processing(&db.conn().unwrap(), DEFAULT_PROJECT_ID, &file.to_string_lossy(), &name, kind, 1).unwrap();
        media_import::process_asset(db, &dir.join("thumbs"), a.id).unwrap();
        a.id
    }

    fn keyframe_times(file: &Path) -> Vec<f64> {
        let out = Command::new("ffprobe")
            .args(["-v", "error", "-select_streams", "v:0", "-skip_frame", "nokey", "-show_entries", "frame=pts_time", "-of", "csv=p=0"])
            .arg(file)
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).lines().filter_map(|l| l.trim().trim_end_matches(',').parse().ok()).collect()
    }

    #[test]
    fn makes_playable_proxies_for_video_audio_and_image() {
        let dir = temp_dir("all");
        let video = dir.join("big.mov");
        let audio = dir.join("tone.wav");
        let image = dir.join("alpha.png");
        ffmpeg(&[
            "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30:duration=3",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
            "-c:v", "mpeg4", "-q:v", "5", "-c:a", "pcm_s16le", "-shortest", video.to_str().unwrap(),
        ]);
        ffmpeg(&["-f", "lavfi", "-i", "sine=frequency=220:duration=2", "-ac", "1", audio.to_str().unwrap()]);
        ffmpeg(&["-f", "lavfi", "-i", "color=c=red@0.5:size=2400x1200,format=rgba", "-frames:v", "1", image.to_str().unwrap()]);

        let db = Db::open_in_memory().unwrap();
        let proxies = dir.join("proxies");
        std::fs::create_dir_all(&proxies).unwrap();
        let never = AtomicBool::new(false);

        // Video: MPEG-4 Part 2 + PCM in MOV (not playable in WebView2) -> H.264/AAC MP4, 720p, 0.5 s GOP.
        let v = import(&db, &dir, &video);
        let asset = make_proxy(&db, &proxies, v, &never, &Quiet).unwrap().unwrap();
        assert_eq!(asset.proxy_status, ProxyStatus::Ready, "{:?}", asset.proxy_error);
        let p = PathBuf::from(asset.proxy_path.unwrap());
        assert!(p.starts_with(&proxies) && p.extension().unwrap() == "mp4");
        let meta = probe::probe(&p).unwrap();
        assert_eq!(meta.video_codec.as_deref(), Some("h264"));
        assert_eq!(meta.audio_codec.as_deref(), Some("aac"));
        assert_eq!((meta.width, meta.height), (Some(1280), Some(720)));
        assert_eq!(meta.frame_rate, Some(30.0), "frame rate must be preserved");
        assert!((meta.duration_seconds.unwrap() - 3.0).abs() < 0.1);
        let keys = keyframe_times(&p);
        assert!(keys.len() >= 6, "expected a keyframe every 0.5 s, got {keys:?}");

        // Audio -> AAC .m4a
        let a = import(&db, &dir, &audio);
        let asset = make_proxy(&db, &proxies, a, &never, &Quiet).unwrap().unwrap();
        let meta = probe::probe(Path::new(asset.proxy_path.as_ref().unwrap())).unwrap();
        assert_eq!((meta.audio_codec.as_deref(), meta.audio_channels, meta.has_video), (Some("aac"), Some(2), false));

        // Image -> WebP, downscaled to 1920 wide, alpha kept.
        let i = import(&db, &dir, &image);
        let asset = make_proxy(&db, &proxies, i, &never, &Quiet).unwrap().unwrap();
        let ip = PathBuf::from(asset.proxy_path.unwrap());
        assert_eq!(ip.extension().unwrap(), "webp");
        let meta = probe::probe(&ip).unwrap();
        assert_eq!((meta.width, meta.height), (Some(1920), Some(960)));

        // Already done -> no second encode.
        assert!(make_proxy(&db, &proxies, v, &never, &Quiet).unwrap().is_none());
        assert!(video.is_file() && audio.is_file() && image.is_file(), "originals untouched");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cancelling_stops_the_encode_and_leaves_no_files() {
        let dir = temp_dir("cancel");
        let video = dir.join("long.mp4");
        ffmpeg(&[
            "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=40",
            "-c:v", "libx264", "-preset", "ultrafast", video.to_str().unwrap(),
        ]);
        let db = Db::open_in_memory().unwrap();
        let proxies = dir.join("proxies");
        std::fs::create_dir_all(&proxies).unwrap();
        let v = import(&db, &dir, &video);

        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        let stopper = thread::spawn(move || {
            thread::sleep(Duration::from_millis(400));
            flag.store(true, Ordering::Relaxed);
        });
        let started = Instant::now();
        let r = make_proxy(&db, &proxies, v, &cancel, &Quiet).unwrap();
        stopper.join().unwrap();
        assert!(r.is_none());
        assert!(started.elapsed() < Duration::from_secs(5), "cancel took {:?}", started.elapsed());
        assert_eq!(std::fs::read_dir(&proxies).unwrap().count(), 0, "temp file must be removed");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn missing_original_is_a_proxy_error() {
        let dir = temp_dir("missing");
        let img = dir.join("gone.png");
        ffmpeg(&["-f", "lavfi", "-i", "color=c=blue:size=64x64", "-frames:v", "1", img.to_str().unwrap()]);
        let db = Db::open_in_memory().unwrap();
        let id = import(&db, &dir, &img);
        std::fs::remove_file(&img).unwrap();
        let asset = make_proxy(&db, &dir, id, &AtomicBool::new(false), &Quiet).unwrap().unwrap();
        assert_eq!(asset.proxy_status, ProxyStatus::Error);
        assert!(asset.proxy_error.unwrap().contains("moved or deleted"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
