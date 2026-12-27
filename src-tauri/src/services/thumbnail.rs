//! Small JPEG thumbnails for the media library, made with FFmpeg.
//!
//! Videos: `-ss` is placed *before* `-i`, so FFmpeg seeks by keyframe index and
//! decodes only a handful of frames instead of reading the file from the start.
//! Images: decoded once and scaled down, so the UI never loads full-size images.

use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use super::process::{self, FFMPEG};
use crate::error::{AppError, AppResult};

const THUMB_TIMEOUT: Duration = Duration::from_secs(60);
const THUMB_WIDTH: u32 = 320;

pub fn video_thumbnail(src: &Path, dest: &Path, duration: Option<f64>) -> AppResult<()> {
    // Skip black intro frames: 10% in, capped at 5 s.
    let at = duration.map(|d| (d * 0.1).min(5.0)).unwrap_or(0.0);
    match extract_frame(src, dest, at, &format!("scale={THUMB_WIDTH}:-2:flags=bilinear")) {
        Err(_) if at > 0.0 => extract_frame(src, dest, 0.0, &format!("scale={THUMB_WIDTH}:-2:flags=bilinear")),
        other => other,
    }
}

pub fn image_preview(src: &Path, dest: &Path) -> AppResult<()> {
    // Never upscale small images; keep aspect ratio.
    extract_frame(src, dest, 0.0, &format!("scale='min({THUMB_WIDTH},iw)':-1:flags=bilinear"))
}

fn extract_frame(src: &Path, dest: &Path, at_seconds: f64, filter: &str) -> AppResult<()> {
    let mut args: Vec<OsString> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-nostdin".into(),
        "-y".into(),
        "-threads".into(),
        "2".into(),
    ];
    if at_seconds > 0.0 {
        args.push("-ss".into());
        args.push(format!("{at_seconds:.3}").into());
    }
    args.extend([
        OsString::from("-i"),
        src.as_os_str().to_owned(),
        "-an".into(),
        "-sn".into(),
        "-dn".into(),
        "-frames:v".into(),
        "1".into(),
        "-vf".into(),
        filter.into(),
        "-q:v".into(),
        "5".into(),
        dest.as_os_str().to_owned(),
    ]);

    let out = process::run(FFMPEG, &args, THUMB_TIMEOUT)?;
    let produced = dest.metadata().map(|m| m.len() > 0).unwrap_or(false);
    if out.success && produced {
        Ok(())
    } else {
        let _ = std::fs::remove_file(dest);
        Err(AppError::Internal(format!(
            "thumbnail generation failed: {}",
            out.error_summary()
        )))
    }
}
