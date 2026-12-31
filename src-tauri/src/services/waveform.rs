//! Audio waveforms for the timeline: one peak per 10 ms (100 per second),
//! as bytes 0..255 (linear amplitude). Computed once per file by decoding the
//! audio at 8 kHz mono with FFmpeg (at below-normal priority), then cached.

use std::ffi::OsString;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::{Duration, UNIX_EPOCH};

use super::process::{self, SpawnOptions, FFMPEG};
use crate::error::{AppError, AppResult};

pub const PEAKS_PER_SECOND: u32 = 100;
const RATE: u32 = 8000;
const BUCKET: usize = (RATE / PEAKS_PER_SECOND) as usize;
const TIMEOUT: Duration = Duration::from_secs(15 * 60);

/// One decode at a time: waveforms are requested in bursts as clips scroll into view.
static RUNNING: Mutex<()> = Mutex::new(());

/// Cache file name: changes when the source file changes.
fn cache_name(id: i64, src: &Path) -> AppResult<String> {
    let meta = std::fs::metadata(src).map_err(|_| AppError::NotFound(format!("audio of asset {id}")))?;
    let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
    Ok(format!("{id}-{}-{mtime}.peaks", meta.len()))
}

/// Peaks for asset `id` read from `src`, from the cache in `dir` if present.
pub fn peaks(id: i64, src: &Path, dir: &Path) -> AppResult<Vec<u8>> {
    let name = cache_name(id, src)?;
    let cached = dir.join(&name);
    if let Ok(bytes) = std::fs::read(&cached) {
        return Ok(bytes);
    }
    let _one = RUNNING.lock().map_err(|_| AppError::Internal("waveform lock poisoned".into()))?;
    if let Ok(bytes) = std::fs::read(&cached) {
        return Ok(bytes); // made while we waited
    }
    std::fs::create_dir_all(dir)?;
    let raw = dir.join(format!("{name}.raw"));
    let result = decode(src, &raw).and_then(|_| bucket(&raw));
    let _ = std::fs::remove_file(&raw);
    let peaks = result?;
    // Old versions of this asset's waveform.
    if let Ok(entries) = std::fs::read_dir(dir) {
        for e in entries.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if n.starts_with(&format!("{id}-")) && n.ends_with(".peaks") && n != name {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    let tmp = dir.join(format!("{name}.tmp"));
    std::fs::write(&tmp, &peaks)?;
    std::fs::rename(&tmp, &cached)?;
    Ok(peaks)
}

fn decode(src: &Path, raw: &Path) -> AppResult<()> {
    let mut args: Vec<OsString> = ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-i"].map(OsString::from).to_vec();
    args.push(src.as_os_str().to_owned());
    for a in ["-vn", "-sn", "-dn", "-ac", "1", "-ar", "8000", "-f", "s16le", "-c:a", "pcm_s16le"] {
        args.push(a.into());
    }
    args.push(raw.as_os_str().to_owned());
    let never = AtomicBool::new(false);
    let opts = SpawnOptions { cwd: None, low_priority: true };
    let out = process::run_streaming_with(FFMPEG, &args, opts, TIMEOUT, &never, |_| {})?;
    if !out.success {
        return Err(AppError::Internal(format!("could not read the audio: {}", out.error_summary())));
    }
    Ok(())
}

/// Max |sample| per bucket, streamed so long files never sit in memory.
fn bucket(raw: &Path) -> AppResult<Vec<u8>> {
    let mut f = std::io::BufReader::with_capacity(1 << 16, std::fs::File::open(raw)?);
    let mut peaks = Vec::new();
    let mut buf = [0u8; BUCKET * 2];
    loop {
        let mut filled = 0;
        while filled < buf.len() {
            let n = f.read(&mut buf[filled..])?;
            if n == 0 {
                break;
            }
            filled += n;
        }
        if filled < 2 {
            break;
        }
        let peak = buf[..filled & !1]
            .chunks_exact(2)
            .map(|b| i16::from_le_bytes([b[0], b[1]]).unsigned_abs())
            .max()
            .unwrap_or(0);
        peaks.push(((peak as u32 * 255 + 16383) / 32768).min(255) as u8);
        if filled < buf.len() {
            break;
        }
    }
    Ok(peaks)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peaks_follow_the_loudness_and_are_cached() {
        if process::run(FFMPEG, &[OsString::from("-version")], Duration::from_secs(20)).is_err() {
            return;
        }
        let dir = std::env::temp_dir().join(format!("cf-wave-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("tone.wav");
        // 1 s silence, then 1 s of a half-scale tone.
        let args: Vec<OsString> = [
            "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
            "aevalsrc=if(lt(t\\,1)\\,0\\,0.5*sin(2*PI*440*t)):s=48000:d=2",
        ]
        .map(OsString::from)
        .into_iter()
        .chain([src.as_os_str().to_owned()])
        .collect();
        assert!(process::run(FFMPEG, &args, Duration::from_secs(30)).unwrap().success);
        let p = peaks(5, &src, &dir.join("cache")).unwrap();
        assert!((198..=202).contains(&p.len()), "{} peaks", p.len());
        assert!(p[10..90].iter().all(|&v| v <= 1));
        assert!(p[110..190].iter().all(|&v| (120..=135).contains(&v)), "{:?}", &p[110..120]);
        // Second call reads the cache.
        assert_eq!(std::fs::read_dir(dir.join("cache")).unwrap().count(), 1);
        assert_eq!(peaks(5, &src, &dir.join("cache")).unwrap(), p);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
