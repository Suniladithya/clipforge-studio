//! Metadata extraction with FFprobe. FFprobe reads only container headers and
//! stream info, never decoding the whole file, so it is cheap even for huge videos.

use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

use serde_json::Value;

use super::process::{self, FFPROBE};
use crate::error::{AppError, AppResult};
use crate::models::media::MediaMetadata;

const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

pub fn probe(path: &Path) -> AppResult<MediaMetadata> {
    let args: Vec<OsString> = vec![
        "-v".into(),
        "error".into(),
        "-print_format".into(),
        "json".into(),
        "-show_format".into(),
        "-show_streams".into(),
        path.as_os_str().to_owned(),
    ];
    let out = process::run(FFPROBE, &args, PROBE_TIMEOUT)?;
    if !out.success {
        // FFprobe prefixes errors with the full path; the UI already shows which file it is.
        let summary = out.error_summary();
        let prefix = format!("{}: ", path.display());
        let reason = summary.strip_prefix(&prefix).unwrap_or(&summary);
        return Err(AppError::InvalidInput(format!("Not a readable media file ({reason})")));
    }
    let json = String::from_utf8_lossy(&out.stdout);
    let mut meta = parse_probe_json(&json)?;

    // Raw ADTS .aac has no duration header: FFprobe guesses from the bitrate and
    // can be off by seconds. Count packets instead (parses headers, no decoding).
    let is_raw_aac = serde_json::from_str::<Value>(&json)
        .map(|v| v["format"]["format_name"] == "aac")
        .unwrap_or(false);
    if is_raw_aac {
        if let Some(exact) = raw_aac_duration(path) {
            meta.duration_seconds = Some(exact);
        }
    }
    Ok(meta)
}

fn raw_aac_duration(path: &Path) -> Option<f64> {
    let args: Vec<OsString> = vec![
        "-v".into(),
        "error".into(),
        "-select_streams".into(),
        "a:0".into(),
        "-count_packets".into(),
        "-show_entries".into(),
        "stream=nb_read_packets,sample_rate,profile".into(),
        "-print_format".into(),
        "json".into(),
        path.as_os_str().to_owned(),
    ];
    let out = process::run(FFPROBE, &args, PROBE_TIMEOUT).ok().filter(|o| o.success)?;
    let v: Value = serde_json::from_slice(&out.stdout).ok()?;
    let stream = &v["streams"][0];
    let packets = num(&stream["nb_read_packets"])?;
    let rate = num(&stream["sample_rate"]).filter(|r| *r > 0.0)?;
    // AAC-LC packets carry 1024 samples; HE-AAC (SBR) reports the doubled
    // output rate, so its packets decode to 2048 samples.
    let samples = if stream["profile"].as_str().is_some_and(|p| p.starts_with("HE")) { 2048.0 } else { 1024.0 };
    Some(((packets * samples / rate) * 1000.0).round() / 1000.0)
}

/// Parses `ffprobe -print_format json -show_format -show_streams` output.
pub fn parse_probe_json(json: &str) -> AppResult<MediaMetadata> {
    let root: Value = serde_json::from_str(json)
        .map_err(|e| AppError::Internal(format!("unexpected FFprobe output: {e}")))?;
    let streams = root["streams"].as_array().cloned().unwrap_or_default();

    let is_cover_art = |s: &Value| s["disposition"]["attached_pic"].as_i64() == Some(1);
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video" && !is_cover_art(s));
    let audio = streams.iter().find(|s| s["codec_type"] == "audio");

    let duration = num(&root["format"]["duration"])
        .or_else(|| video.and_then(|v| num(&v["duration"])))
        .or_else(|| audio.and_then(|a| num(&a["duration"])))
        .filter(|d| d.is_finite() && *d > 0.0);

    let mut meta = MediaMetadata {
        duration_seconds: duration,
        has_video: video.is_some(),
        has_audio: audio.is_some(),
        ..Default::default()
    };

    if let Some(v) = video {
        meta.width = uint(&v["width"]);
        meta.height = uint(&v["height"]);
        meta.video_codec = v["codec_name"].as_str().map(str::to_string);
        meta.frame_rate = fraction(&v["avg_frame_rate"]).or_else(|| fraction(&v["r_frame_rate"]));
    }
    if let Some(a) = audio {
        meta.audio_codec = a["codec_name"].as_str().map(str::to_string);
        meta.audio_channels = uint(&a["channels"]);
        meta.sample_rate = uint(&a["sample_rate"]);
    }
    Ok(meta)
}

/// FFprobe prints many numbers as strings ("12.345").
fn num(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str()?.parse().ok())
}

fn uint(v: &Value) -> Option<u32> {
    num(v).filter(|n| *n > 0.0).map(|n| n as u32)
}

/// "30000/1001" -> 29.97. "0/0" (unknown) -> None.
fn fraction(v: &Value) -> Option<f64> {
    let (n, d) = v.as_str()?.split_once('/')?;
    let (n, d): (f64, f64) = (n.parse().ok()?, d.parse().ok()?);
    (d > 0.0 && n > 0.0).then(|| (n / d * 1000.0).round() / 1000.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_video_with_audio() {
        let json = r#"{
          "streams": [
            {"codec_type":"video","codec_name":"h264","width":1920,"height":1080,
             "avg_frame_rate":"30000/1001","r_frame_rate":"30000/1001","disposition":{"attached_pic":0}},
            {"codec_type":"audio","codec_name":"aac","channels":2,"sample_rate":"48000"}
          ],
          "format": {"duration":"12.500000","size":"1000"}
        }"#;
        let m = parse_probe_json(json).unwrap();
        assert_eq!(m.width, Some(1920));
        assert_eq!(m.height, Some(1080));
        assert_eq!(m.frame_rate, Some(29.97));
        assert_eq!(m.video_codec.as_deref(), Some("h264"));
        assert_eq!(m.audio_codec.as_deref(), Some("aac"));
        assert_eq!(m.audio_channels, Some(2));
        assert_eq!(m.sample_rate, Some(48000));
        assert_eq!(m.duration_seconds, Some(12.5));
    }

    #[test]
    fn ignores_cover_art_in_audio_files() {
        let json = r#"{
          "streams": [
            {"codec_type":"audio","codec_name":"mp3","channels":2,"sample_rate":"44100"},
            {"codec_type":"video","codec_name":"mjpeg","width":500,"height":500,
             "avg_frame_rate":"0/0","disposition":{"attached_pic":1}}
          ],
          "format": {"duration":"180.0"}
        }"#;
        let m = parse_probe_json(json).unwrap();
        assert!(!m.has_video);
        assert!(m.has_audio);
        assert_eq!(m.width, None);
    }

    #[test]
    fn unknown_frame_rate_is_none() {
        assert_eq!(fraction(&Value::String("0/0".into())), None);
        assert_eq!(fraction(&Value::String("25/1".into())), Some(25.0));
    }
}
