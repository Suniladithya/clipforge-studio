//! Reversing media without holding it all in memory.
//!
//! FFmpeg's `reverse`/`areverse` filters buffer everything they reverse, which
//! for a minute of 1080p video is gigabytes. Here the range is cut into short
//! chunks (2 s), each chunk is reversed on its own, and the chunks are joined
//! last-to-first. Memory stays at one chunk; the result is identical.
//!
//! Timing contract (used by the preview and the exporter): for a video range
//! of source frames `first..end` at `fps`, the reversed file's frame `n` is
//! source frame `end − 1 − n`, so a source time `s` is at time `span − s` in
//! the reversed file, with `span = end / fps`. Audio reversed over
//! `[from, to)` is at time `to − s`.

use std::ffi::OsString;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use super::export::expr::num;
use super::process::{self, SpawnOptions, FFMPEG};
use crate::error::{AppError, AppResult};

pub const CHUNK_SECONDS: f64 = 2.0;
const TIMEOUT: Duration = Duration::from_secs(30 * 60);

pub struct VideoRange {
    pub fps: f64,
    /// First source frame (inclusive).
    pub first: i64,
    /// Last source frame + 1.
    pub end: i64,
}

impl VideoRange {
    pub fn span(&self) -> f64 {
        self.end as f64 / self.fps
    }
}

fn os(args: &[&str]) -> Vec<OsString> {
    args.iter().map(OsString::from).collect()
}

fn run(args: Vec<OsString>, cancel: &AtomicBool, cwd: &Path) -> AppResult<()> {
    let opts = SpawnOptions { cwd: Some(cwd), low_priority: true };
    let out = process::run_streaming_with(FFMPEG, &args, opts, TIMEOUT, cancel, |_| {})?;
    if !out.success {
        return Err(AppError::Internal(format!("reversing failed: {}", out.error_summary())));
    }
    Ok(())
}

/// Reverses source frames `range` of `src` into `out` (video only), encoding
/// each chunk with `encode` (codec arguments). `progress` gets 0..1.
pub fn reverse_video(
    src: &Path,
    range: &VideoRange,
    encode: &[&str],
    out: &Path,
    work: &Path,
    cancel: &AtomicBool,
    mut progress: impl FnMut(f64),
) -> AppResult<()> {
    if range.end <= range.first || range.fps.is_nan() || range.fps <= 0.0 {
        return Err(AppError::InvalidInput("nothing to reverse".into()));
    }
    let chunk = ((CHUNK_SECONDS * range.fps).round() as i64).max(1);
    let total = range.end - range.first;
    let mut list = String::from("ffconcat version 1.0\n");
    let mut hi = range.end;
    let mut j = 0;
    while hi > range.first {
        let lo = (hi - chunk).max(range.first);
        // Seek a second early, then cut at frame *midpoints*, so timestamp
        // rounding can never move a frame across a chunk boundary.
        let seek = (lo as f64 / range.fps - 1.0).max(0.0);
        let a = (lo as f64 - 0.5) / range.fps - seek;
        let b = (hi as f64 - 0.5) / range.fps - seek;
        let name = format!("rv{j:05}.mkv");
        let mut args = os(&["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-ss", &num(seek), "-i"]);
        args.push(src.as_os_str().to_owned());
        args.extend(os(&[
            "-an",
            "-sn",
            "-dn",
            "-vf",
            &format!("trim=start={}:end={},setpts=PTS-STARTPTS,reverse,setpts=N/{}/TB", num(a), num(b), num(range.fps)),
            "-fps_mode",
            "passthrough",
        ]));
        args.extend(os(encode));
        args.push(name.clone().into());
        run(args, cancel, work)?;
        let _ = writeln!(list, "file '{name}'");
        progress((range.end - lo) as f64 / total as f64);
        hi = lo;
        j += 1;
    }
    let list_path = work.join("rv-video.ffconcat");
    std::fs::write(&list_path, list)?;
    let mut args = os(&["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", "rv-video.ffconcat", "-c", "copy"]);
    args.push(out.as_os_str().to_owned());
    run(args, cancel, work)?;
    for k in 0..j {
        let _ = std::fs::remove_file(work.join(format!("rv{k:05}.mkv")));
    }
    let _ = std::fs::remove_file(list_path);
    Ok(())
}

/// Reverses the audio of `src` over `[from, to)` seconds into a float WAV at
/// `rate`/`channels`. Past the end of the audio is silence, so the output is
/// always exactly `to − from` long.
#[allow(clippy::too_many_arguments)]
pub fn reverse_audio(
    src: &Path,
    from: f64,
    to: f64,
    rate: u32,
    channels: u32,
    out: &Path,
    work: &Path,
    cancel: &AtomicBool,
) -> AppResult<()> {
    if to <= from {
        return Err(AppError::InvalidInput("nothing to reverse".into()));
    }
    let samples = |t: f64| (t * rate as f64).round() as i64;
    let (s_from, s_to) = (samples(from), samples(to));
    let chunk = samples(CHUNK_SECONDS * 5.0); // audio is light: 10 s chunks
    let mut list = String::from("ffconcat version 1.0\n");
    let mut hi = s_to;
    let mut j = 0;
    while hi > s_from {
        let lo = (hi - chunk).max(s_from);
        let n = hi - lo;
        let seek = (lo as f64 / rate as f64 - 1.0).max(0.0);
        let skip = lo - samples(seek);
        let name = format!("ra{j:05}.wav");
        let mut args = os(&["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-ss", &num(seek), "-i"]);
        args.push(src.as_os_str().to_owned());
        args.extend(os(&[
            "-vn",
            "-sn",
            "-dn",
            "-af",
            &format!(
                "aresample={rate},aformat=sample_fmts=flt:channel_layouts={},asetpts=N/SR/TB,atrim=start_sample={skip}:end_sample={},apad=whole_len={n},atrim=end_sample={n},areverse",
                if channels == 1 { "mono" } else { "stereo" },
                skip + n
            ),
            "-c:a",
            "pcm_f32le",
        ]));
        args.push(name.clone().into());
        run(args, cancel, work)?;
        let _ = writeln!(list, "file '{name}'");
        hi = lo;
        j += 1;
    }
    std::fs::write(work.join("ra-audio.ffconcat"), list)?;
    let mut args = os(&["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", "ra-audio.ffconcat", "-c", "copy"]);
    args.push(out.as_os_str().to_owned());
    run(args, cancel, work)?;
    for k in 0..j {
        let _ = std::fs::remove_file(work.join(format!("ra{k:05}.wav")));
    }
    let _ = std::fs::remove_file(work.join("ra-audio.ffconcat"));
    Ok(())
}

/// Frames and audio facts of a file (for reversing proxies).
pub struct Probe {
    pub video_frames: Option<i64>,
    pub fps: Option<f64>,
    pub audio: Option<(u32, f64)>,
}

/// Counts video frames exactly (packets) and reads the audio rate and duration.
pub fn probe(src: &Path) -> AppResult<Probe> {
    let mut args = os(&[
        "-v",
        "error",
        "-count_packets",
        "-show_entries",
        "stream=codec_type,nb_read_packets,avg_frame_rate,r_frame_rate,sample_rate,duration",
        "-of",
        "json",
    ]);
    args.push(src.as_os_str().to_owned());
    let out = process::run(process::FFPROBE, &args, Duration::from_secs(300))?;
    if !out.success {
        return Err(AppError::Internal(format!("could not read {}: {}", src.display(), out.error_summary())));
    }
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|e| AppError::Internal(e.to_string()))?;
    let mut p = Probe { video_frames: None, fps: None, audio: None };
    let rate = |s: &str| -> Option<f64> {
        let (a, b) = s.split_once('/')?;
        let (a, b) = (a.parse::<f64>().ok()?, b.parse::<f64>().ok()?);
        (b > 0.0 && a > 0.0).then_some(a / b)
    };
    for s in v["streams"].as_array().into_iter().flatten() {
        match s["codec_type"].as_str() {
            Some("video") if p.video_frames.is_none() => {
                p.video_frames = s["nb_read_packets"].as_str().and_then(|n| n.parse().ok());
                p.fps = s["avg_frame_rate"].as_str().and_then(rate).or_else(|| s["r_frame_rate"].as_str().and_then(rate));
            }
            Some("audio") if p.audio.is_none() => {
                let sr = s["sample_rate"].as_str().and_then(|n| n.parse().ok()).unwrap_or(48000);
                let d = s["duration"].as_str().and_then(|n| n.parse().ok()).unwrap_or(0.0);
                p.audio = Some((sr, d));
            }
            _ => {}
        }
    }
    Ok(p)
}

/// The reversed playback copy of a proxy: video reversed (same encoding as
/// proxies) plus reversed audio, in one MP4. Returns the span (see module docs).
pub fn reverse_proxy(proxy: &Path, out: &Path, work: &Path, cancel: &AtomicBool, progress: impl FnMut(f64)) -> AppResult<f64> {
    std::fs::create_dir_all(work)?;
    let p = probe(proxy)?;
    let mut inputs: Vec<PathBuf> = Vec::new();
    let span;
    match (p.video_frames, p.fps) {
        (Some(n), Some(fps)) if n > 0 => {
            let range = VideoRange { fps, first: 0, end: n };
            span = range.span();
            let v = work.join("video.mp4");
            let g = (fps / 2.0).round().max(1.0).to_string();
            reverse_video(proxy, &range, &["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-g", &g, "-threads", "2"], &v, work, cancel, progress)?;
            inputs.push(v);
        }
        _ => {
            span = p.audio.map(|a| a.1).filter(|d| *d > 0.0).ok_or_else(|| AppError::InvalidInput("the preview copy has no audio or video".into()))?;
        }
    }
    if let Some((rate, _)) = p.audio {
        let a = work.join("audio.wav");
        reverse_audio(proxy, 0.0, span, rate, 2, &a, work, cancel)?;
        inputs.push(a);
    }
    let mut args = os(&["-hide_banner", "-nostdin", "-loglevel", "error", "-y"]);
    for i in &inputs {
        args.push("-i".into());
        args.push(i.as_os_str().to_owned());
    }
    let video = p.video_frames.is_some_and(|n| n > 0);
    args.extend(os(&["-map", "0"]));
    if inputs.len() > 1 {
        args.extend(os(&["-map", "1"]));
    }
    if video {
        args.extend(os(&["-c:v", "copy"]));
    }
    args.extend(os(&["-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"]));
    args.push(out.as_os_str().to_owned());
    run(args, cancel, work)?;
    for i in inputs {
        let _ = std::fs::remove_file(i);
    }
    Ok(span)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ff(args: &[&str]) -> bool {
        process::run(FFMPEG, &os(args), Duration::from_secs(120)).map(|o| o.success).unwrap_or(false)
    }

    /// Mean luma of every frame of a video (frame order).
    fn lumas(file: &Path) -> Vec<f64> {
        let out = process::run(
            FFMPEG,
            &os(&["-v", "error", "-i", &file.to_string_lossy(), "-vf", "scale=8:8,format=gray", "-f", "rawvideo", "-"]),
            Duration::from_secs(60),
        )
        .unwrap();
        out.stdout.chunks(64).map(|c| c.iter().map(|&b| b as f64).sum::<f64>() / 64.0).collect()
    }

    #[test]
    fn chunked_reverse_is_exact_and_matches_the_span_contract() {
        if !ff(&["-version"]) {
            return;
        }
        let dir = std::env::temp_dir().join(format!("cf-reverse-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("ramp.mkv");
        // 25 fps, 5 s: frame k has grey level 2k (lossless), plus a tone that starts at 1 s.
        assert!(ff(&[
            "-hide_banner", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i", "color=c=black:s=64x64:r=25:d=5,format=gray,geq=lum='2*N':cb=128:cr=128",
            "-f", "lavfi", "-i", "aevalsrc=if(lt(t\\,1)\\,0\\,0.5*sin(2*PI*300*t)):s=48000:d=5",
            "-c:v", "ffv1", "-c:a", "pcm_s16le", &src.to_string_lossy(),
        ]));
        let never = AtomicBool::new(false);
        let range = VideoRange { fps: 25.0, first: 13, end: 117 }; // 104 frames, not a whole number of chunks
        let out = dir.join("rev.mkv");
        let mut last = 0.0;
        reverse_video(&src, &range, &["-c:v", "ffv1"], &out, &dir, &never, |p| last = p).unwrap();
        assert!((last - 1.0).abs() < 1e-9);
        let got = lumas(&out);
        assert_eq!(got.len(), 104);
        for (n, l) in got.iter().enumerate() {
            let k = range.end - 1 - n as i64;
            assert!((l - 2.0 * k as f64).abs() < 1.5, "frame {n}: luma {l}, expected source frame {k}");
        }

        // Audio: reversed over [0.5, 3.0); in the output, t = 3.0 − s, so the
        // tone (s ≥ 1) occupies [0, 2.0) and silence the last 0.5 s.
        let wav = dir.join("rev.wav");
        reverse_audio(&src, 0.5, 3.0, 48000, 1, &wav, &dir, &never).unwrap();
        let raw = process::run(FFMPEG, &os(&["-v", "error", "-i", &wav.to_string_lossy(), "-f", "f32le", "-"]), Duration::from_secs(60)).unwrap().stdout;
        let s: Vec<f32> = raw.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        assert_eq!(s.len(), 120_000);
        let peak = |a: f64, b: f64| s[(a * 48000.0) as usize..(b * 48000.0) as usize].iter().fold(0f32, |m, v| m.max(v.abs()));
        assert!(peak(0.05, 1.95) > 0.45, "tone missing");
        assert!(peak(2.02, 2.5) < 1e-4, "expected silence at the end");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
