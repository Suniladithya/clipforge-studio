//! Rendering and export: turns an export plan into an MP4 (H.264 + AAC) or a
//! single PNG frame with FFmpeg, from the ORIGINAL media files.
//!
//! An export runs on its own thread, one at a time:
//!   1. the plan is split into segments of at most MAX_INPUTS inputs;
//!   2. each segment is rendered by one FFmpeg run: one filter graph for all
//!      its layers and audio → an H.264 segment + float PCM audio;
//!   3. a final pass joins the segments (video copied) and encodes AAC into
//!      `<destination>.part`, which is renamed to the destination on success.
//!
//! Progress comes from FFmpeg's `-progress` output; cancelling kills FFmpeg.
//! Temporary files always go, and nothing is left at the destination unless
//! the export finished.

pub mod expr;
pub mod graph;
pub mod reversed;

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::db::{media_repo, Db};
use crate::error::{AppError, AppResult};
use crate::models::export::{ExportPlan, ExportSettings};
use crate::services::process::{self, SpawnOptions, CANCELLED, FFMPEG};
use graph::{MediaResolver, Original, Output};

const FRAME_TIMEOUT: Duration = Duration::from_secs(300);
const EXPORT_TIMEOUT: Duration = Duration::from_secs(24 * 3600);
/// Share of the progress bar for rendering; the rest is the final mux.
const RENDER_SHARE: f64 = 0.97;

/// Resolves asset ids through the media table; offline files are an error.
pub struct DbMedia(pub Db);

impl MediaResolver for DbMedia {
    fn original(&self, asset_id: i64) -> AppResult<Original> {
        let asset = media_repo::get(&*self.0.conn()?, asset_id)?
            .ok_or_else(|| AppError::NotFound(format!("media {asset_id} is not in the project")))?;
        let path = PathBuf::from(&asset.file_path);
        if !path.is_file() {
            return Err(AppError::NotFound(format!("{} is offline (the file was moved or deleted)", asset.file_name)));
        }
        Ok(Original { path, frame_rate: asset.frame_rate })
    }
}

fn unique() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

/// Renders frame `frame` of `plan` and returns the PNG bytes.
pub fn render_png(plan: &ExportPlan, frame: i64, media: &dyn MediaResolver, scratch: &Path) -> AppResult<Vec<u8>> {
    plan.validate()?;
    let dir = scratch.join(format!("frame-{}-{}", std::process::id(), unique()));
    std::fs::create_dir_all(&dir)?;
    let result = (|| {
        let mut plan = plan.clone();
        let never = AtomicBool::new(false);
        // The graph reads the layer from the plan start up to the frame.
        let range = (plan.start, frame + 1);
        let extra = reversed::prepare(&mut plan, range, media, &dir, &never, |_| {})?;
        let overlay = reversed::Overlay { inner: media, extra };
        let out = dir.join("frame.png");
        let args = graph::build(&plan, &overlay, &dir, "f", (plan.start, frame + 1), Output::Png { frame, path: &out })?;
        let opts = SpawnOptions { cwd: Some(&dir), low_priority: false };
        let output = process::run_streaming_with(FFMPEG, &args, opts, FRAME_TIMEOUT, &never, |_| {})?;
        if !output.success {
            return Err(AppError::Internal(format!("render failed: {}", output.error_summary())));
        }
        Ok(std::fs::read(&out)?)
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    pub job_id: u64,
    /// "rendering" or "finalizing".
    pub phase: &'static str,
    /// 0..1 over the whole job.
    pub progress: f64,
    pub frame: i64,
    pub total_frames: i64,
    /// Frames rendered per second so far.
    pub speed: f64,
    pub elapsed_seconds: f64,
    /// Estimated seconds left, once there is enough to measure.
    pub eta_seconds: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportFinished {
    pub job_id: u64,
    /// "done", "cancelled" or "failed".
    pub status: &'static str,
    pub path: Option<String>,
    pub error: Option<String>,
    pub elapsed_seconds: f64,
    pub file_size: Option<u64>,
}

pub trait ExportNotifier: Send + Sync {
    fn progress(&self, p: &ExportProgress);
    fn finished(&self, f: &ExportFinished);
}

struct Job {
    id: u64,
    cancel: AtomicBool,
}

pub struct ExportService {
    scratch: PathBuf,
    notifier: Arc<dyn ExportNotifier>,
    current: Mutex<Option<Arc<Job>>>,
    /// Finished exports' files, by job id (for "Show in folder").
    done: Mutex<HashMap<u64, PathBuf>>,
}

impl ExportService {
    pub fn new(scratch: PathBuf, notifier: Arc<dyn ExportNotifier>) -> Self {
        // Leftovers from a crash or a forced quit.
        let _ = std::fs::remove_dir_all(&scratch);
        ExportService { scratch, notifier, current: Mutex::new(None), done: Mutex::new(HashMap::new()) }
    }

    /// Starts exporting `plan` to `dest` in the background; returns the job id.
    pub fn start(
        self: &Arc<Self>,
        plan: ExportPlan,
        settings: ExportSettings,
        dest: PathBuf,
        media: Box<dyn MediaResolver + Send>,
    ) -> AppResult<u64> {
        plan.validate()?;
        settings.validate()?;
        let mut current = self.current.lock().map_err(|_| AppError::Internal("export state poisoned".into()))?;
        if current.is_some() {
            return Err(AppError::InvalidInput("an export is already running".into()));
        }
        let job = Arc::new(Job { id: unique(), cancel: AtomicBool::new(false) });
        *current = Some(job.clone());
        drop(current);
        let id = job.id;
        let me = self.clone();
        let spawned = std::thread::Builder::new().name(format!("export-{id}")).spawn(move || me.run(job, plan, settings, dest, media));
        if let Err(e) = spawned {
            if let Ok(mut c) = self.current.lock() {
                *c = None;
            }
            return Err(AppError::Internal(e.to_string()));
        }
        Ok(id)
    }

    /// Asks the running export to stop. Returns false if `job_id` isn't running.
    pub fn cancel(&self, job_id: u64) -> bool {
        match self.current.lock().ok().and_then(|c| c.clone()) {
            Some(job) if job.id == job_id => {
                job.cancel.store(true, Ordering::Relaxed);
                true
            }
            _ => false,
        }
    }

    /// On quit: stops a running export and waits (up to `limit`) for FFmpeg to
    /// be killed and the partial file removed.
    pub fn shutdown(&self, limit: Duration) {
        let running = self.current.lock().ok().and_then(|c| c.clone());
        let Some(job) = running else { return };
        job.cancel.store(true, Ordering::Relaxed);
        let until = Instant::now() + limit;
        while Instant::now() < until && self.current.lock().map(|c| c.is_some()).unwrap_or(false) {
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// The file a finished export wrote.
    pub fn finished_path(&self, job_id: u64) -> Option<PathBuf> {
        self.done.lock().ok().and_then(|d| d.get(&job_id).cloned())
    }

    fn run(&self, job: Arc<Job>, plan: ExportPlan, settings: ExportSettings, dest: PathBuf, media: Box<dyn MediaResolver + Send>) {
        let started = Instant::now();
        let dir = self.scratch.join(format!("job-{}", job.id));
        let part = part_path(&dest);
        let result = std::fs::create_dir_all(&dir)
            .map_err(AppError::from)
            .and_then(|_| self.render(&job, &plan, &settings, &*media, &dir, &part, started));
        let _ = std::fs::remove_dir_all(&dir);
        let result = result.and_then(|_| {
            std::fs::rename(&part, &dest).map_err(|e| AppError::Io(format!("could not save {}: {e}", dest.display())))
        });
        if result.is_err() {
            let _ = std::fs::remove_file(&part);
        }
        let elapsed = started.elapsed().as_secs_f64();
        let finished = match result {
            Ok(()) => {
                if let Ok(mut d) = self.done.lock() {
                    d.insert(job.id, dest.clone());
                }
                ExportFinished {
                    job_id: job.id,
                    status: "done",
                    path: Some(dest.to_string_lossy().into_owned()),
                    error: None,
                    elapsed_seconds: elapsed,
                    file_size: std::fs::metadata(&dest).ok().map(|m| m.len()),
                }
            }
            Err(e) => {
                let cancelled = job.cancel.load(Ordering::Relaxed) || matches!(&e, AppError::Internal(m) if m == CANCELLED);
                ExportFinished {
                    job_id: job.id,
                    status: if cancelled { "cancelled" } else { "failed" },
                    path: None,
                    error: if cancelled { None } else { Some(e.to_string()) },
                    elapsed_seconds: elapsed,
                    file_size: None,
                }
            }
        };
        if let Ok(mut c) = self.current.lock() {
            *c = None;
        }
        self.notifier.finished(&finished);
    }

    #[allow(clippy::too_many_arguments)]
    fn render(
        &self,
        job: &Job,
        plan: &ExportPlan,
        settings: &ExportSettings,
        media: &dyn MediaResolver,
        dir: &Path,
        part: &Path,
        started: Instant,
    ) -> AppResult<()> {
        let total = plan.count;
        let opts = SpawnOptions { cwd: Some(dir), low_priority: true };
        let mut done_before = 0i64;
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let mut emit = |phase: &'static str, frame: i64, progress: f64, force: bool| {
            if !force && last_emit.elapsed() < Duration::from_millis(250) {
                return;
            }
            last_emit = Instant::now();
            let elapsed = started.elapsed().as_secs_f64();
            let speed = if elapsed > 0.0 { frame as f64 / elapsed } else { 0.0 };
            let eta = (frame >= 5 && elapsed > 1.5 && phase == "rendering")
                .then(|| (total - frame) as f64 / speed.max(1e-6) * 1.03 + 1.0);
            self.notifier.progress(&ExportProgress {
                job_id: job.id,
                phase,
                progress: progress.clamp(0.0, 1.0),
                frame,
                total_frames: total,
                speed,
                elapsed_seconds: elapsed,
                eta_seconds: eta,
            });
        };
        // Reversed clips: reversed copies of the ranges they use, first.
        let mut plan = plan.clone();
        let extra = if reversed::has_reversed(&plan) {
            emit("preparing", 0, 0.0, true);
            let range = (plan.start, plan.end());
            reversed::prepare(&mut plan, range, media, dir, &job.cancel, |p| emit("preparing", 0, p, false))?
        } else {
            Default::default()
        };
        let overlay = reversed::Overlay { inner: media, extra };
        let (plan, media) = (&plan, &overlay as &dyn MediaResolver);
        emit("rendering", 0, 0.0, true);

        let segs = graph::segments(plan);
        let mut vlist = String::new();
        let mut alist = String::new();
        for (si, &(a, b)) in segs.iter().enumerate() {
            if job.cancel.load(Ordering::Relaxed) {
                return Err(AppError::Internal(CANCELLED.into()));
            }
            let (video, audio) = (dir.join(format!("seg{si}.mp4")), dir.join(format!("seg{si}.wav")));
            let mut args = graph::build(plan, media, dir, &format!("s{si}"), (a, b), Output::Encode { video: &video, audio: &audio, settings })?;
            args.splice(1..1, ["-progress", "pipe:1", "-nostats"].map(OsString::from));
            let out = process::run_streaming_with(FFMPEG, &args, opts, EXPORT_TIMEOUT, &job.cancel, |line| {
                if let Some(n) = line.strip_prefix("frame=").and_then(|v| v.trim().parse::<i64>().ok()) {
                    let f = done_before + n.min(b - a);
                    emit("rendering", f, RENDER_SHARE * f as f64 / total as f64, false);
                }
            })?;
            if !out.success {
                return Err(AppError::Internal(format!("FFmpeg could not render frames {a}–{b}: {}", out.error_summary())));
            }
            done_before += b - a;
            vlist.push_str(&format!("file 'seg{si}.mp4'\n"));
            alist.push_str(&format!("file 'seg{si}.wav'\n"));
        }

        emit("finalizing", total, RENDER_SHARE, true);
        std::fs::write(dir.join("video.ffconcat"), format!("ffconcat version 1.0\n{vlist}"))?;
        std::fs::write(dir.join("audio.ffconcat"), format!("ffconcat version 1.0\n{alist}"))?;
        let mut args = graph::mux_args("video.ffconcat", "audio.ffconcat", settings, part);
        args.splice(1..1, ["-progress", "pipe:1", "-nostats"].map(OsString::from));
        let duration_us = total as f64 / plan.fps as f64 * 1e6;
        let out = process::run_streaming_with(FFMPEG, &args, opts, EXPORT_TIMEOUT, &job.cancel, |line| {
            if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.trim().parse::<f64>().ok()) {
                emit("finalizing", total, RENDER_SHARE + (1.0 - RENDER_SHARE) * (us / duration_us).clamp(0.0, 1.0), false);
            }
        })?;
        if !out.success {
            return Err(AppError::Internal(format!("FFmpeg could not write the MP4: {}", out.error_summary())));
        }
        Ok(())
    }
}

/// `<name>.part.mp4` next to the destination (same folder, so the final rename is instant).
fn part_path(dest: &Path) -> PathBuf {
    let stem = dest.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "export".into());
    dest.with_file_name(format!("{stem}.part.mp4"))
}

/// Whether this machine's FFmpeg can encode with Intel Quick Sync (checked once).
pub fn qsv_available() -> bool {
    static QSV: OnceLock<bool> = OnceLock::new();
    *QSV.get_or_init(|| {
        let args: Vec<OsString> = ["-hide_banner", "-nostdin", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=gray:s=256x144:r=30:d=0.3", "-c:v", "h264_qsv", "-f", "null", "-"]
            .map(OsString::from)
            .to_vec();
        process::run(FFMPEG, &args, Duration::from_secs(20)).map(|o| o.success).unwrap_or(false)
    })
}

#[cfg(test)]
mod tests;
