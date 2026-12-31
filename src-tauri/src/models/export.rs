//! An export plan, as sampled by the UI from the same evaluator the preview
//! draws from (src/render/export.ts). Every layer property is a compressed
//! time series over output frames; media is referenced by asset id and
//! resolved to the original file here, never by a UI-given path.

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// Knots (frame, value) joined by straight lines, holding outside.
#[derive(Debug, Clone, Deserialize)]
pub struct Series {
    pub f: Vec<i64>,
    pub v: Vec<f64>,
}

impl Series {
    pub fn constant(frame: i64, value: f64) -> Self {
        Series { f: vec![frame], v: vec![value] }
    }

    /// Value at `frame`, holding the end values outside the knots.
    pub fn at(&self, frame: f64) -> f64 {
        let (f, v) = (&self.f, &self.v);
        if frame <= f[0] as f64 {
            return v[0];
        }
        let last = f.len() - 1;
        if frame >= f[last] as f64 {
            return v[last];
        }
        let i = f.partition_point(|&x| (x as f64) <= frame) - 1;
        let (f0, f1) = (f[i] as f64, f[i + 1] as f64);
        v[i] + (v[i + 1] - v[i]) * (frame - f0) / (f1 - f0)
    }

    pub fn is_constant(&self) -> bool {
        self.v.iter().all(|x| (x - self.v[0]).abs() < 1e-12)
    }

    fn validate(&self, name: &str, lo: f64, hi: f64) -> AppResult<()> {
        if self.f.is_empty() || self.f.len() != self.v.len() || self.f.len() > 1_000_000 {
            return Err(AppError::InvalidInput(format!("{name}: malformed series")));
        }
        if self.f.windows(2).any(|w| w[1] <= w[0]) {
            return Err(AppError::InvalidInput(format!("{name}: frames must increase")));
        }
        if self.v.iter().any(|x| !x.is_finite() || *x < lo || *x > hi) {
            return Err(AppError::InvalidInput(format!("{name}: value out of range")));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RasterChange {
    pub frame: i64,
    pub image: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ExportSource {
    #[serde(rename_all = "camelCase")]
    Video {
        asset_id: i64,
        time: Series,
        /// The clip plays backwards (`time` decreases). The exporter renders it
        /// from a reversed copy of the needed range; see `export::reversed`.
        #[serde(default)]
        reversed: bool,
    },
    #[serde(rename_all = "camelCase")]
    Image { asset_id: i64 },
    /// PNGs rasterised by the UI (text, offline cards), base64.
    Raster { images: Vec<String>, changes: Vec<RasterChange> },
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Crop {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Visible {
    pub x0: Series,
    pub y0: Series,
    pub x1: Series,
    pub y1: Series,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportLayer {
    pub start: i64,
    pub count: i64,
    pub source: ExportSource,
    pub crop: Crop,
    pub flip_h: bool,
    pub flip_v: bool,
    pub cx: Series,
    pub cy: Series,
    pub width: Series,
    pub height: Series,
    pub rotation: Series,
    pub opacity: Series,
    pub gain: [Series; 3],
    pub contrast: Series,
    pub brightness: Series,
    pub matrix: Vec<Series>,
    pub sharpen: Series,
    pub blur: Series,
    pub vignette_amount: Series,
    pub vignette_size: Series,
    pub glitch: Series,
    pub visible: Visible,
}

impl ExportLayer {
    pub fn end(&self) -> i64 {
        self.start + self.count
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportAudio {
    pub start: i64,
    pub count: i64,
    pub asset_id: i64,
    pub channels: u32,
    pub time: Series,
    pub gain: Series,
    /// Plays backwards (`time` decreases).
    #[serde(default)]
    pub reversed: bool,
}

impl ExportAudio {
    pub fn end(&self) -> i64 {
        self.start + self.count
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct ExportPlan {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub start: i64,
    pub count: i64,
    pub layers: Vec<ExportLayer>,
    pub audio: Vec<ExportAudio>,
}

pub const FRAME_RATES: [u32; 5] = [24, 25, 30, 50, 60];
const MAX_FRAMES: i64 = 60 * 60 * 60 * 4; // four hours at 60 fps
const BIG: f64 = 1e7;

impl ExportPlan {
    pub fn end(&self) -> i64 {
        self.start + self.count
    }

    pub fn validate(&self) -> AppResult<()> {
        let bad = |m: &str| Err(AppError::InvalidInput(m.into()));
        if !(16..=7680).contains(&self.width) || !(16..=7680).contains(&self.height) {
            return bad("output size out of range");
        }
        if !FRAME_RATES.contains(&self.fps) {
            return bad("unsupported frame rate");
        }
        if self.start < 0 || self.count < 1 || self.count > MAX_FRAMES {
            return bad("frame range out of bounds");
        }
        if self.layers.len() > 10_000 || self.audio.len() > 10_000 {
            return bad("too many layers");
        }
        for l in &self.layers {
            if l.count < 1 || l.start < self.start || l.end() > self.end() {
                return bad("layer outside the plan");
            }
            let c = l.crop;
            for v in [c.left, c.top, c.right, c.bottom] {
                if !v.is_finite() || !(0.0..0.95).contains(&v) {
                    return bad("crop out of range");
                }
            }
            if c.left + c.right > 0.95 || c.top + c.bottom > 0.95 {
                return bad("crop out of range");
            }
            l.cx.validate("cx", -BIG, BIG)?;
            l.cy.validate("cy", -BIG, BIG)?;
            l.width.validate("width", 0.0, 100_000.0)?;
            l.height.validate("height", 0.0, 100_000.0)?;
            l.rotation.validate("rotation", -BIG, BIG)?;
            l.opacity.validate("opacity", 0.0, 1.0)?;
            for g in &l.gain {
                g.validate("gain", 0.0, 64.0)?;
            }
            l.contrast.validate("contrast", 0.0, 4.0)?;
            l.brightness.validate("brightness", -2.0, 2.0)?;
            if l.matrix.len() != 9 {
                return bad("matrix must have 9 series");
            }
            for m in &l.matrix {
                m.validate("matrix", -4.0, 4.0)?;
            }
            l.sharpen.validate("sharpen", 0.0, 16.0)?;
            l.blur.validate("blur", 0.0, 1024.0)?;
            l.vignette_amount.validate("vignette", 0.0, 1.0)?;
            l.vignette_size.validate("vignette size", 0.0, 1.0)?;
            l.glitch.validate("glitch", 0.0, 1.0)?;
            for s in [&l.visible.x0, &l.visible.y0, &l.visible.x1, &l.visible.y1] {
                s.validate("visible", 0.0, 1.0)?;
            }
            match &l.source {
                ExportSource::Video { time, .. } => time.validate("source time", 0.0, 1e6)?,
                ExportSource::Image { .. } => {}
                ExportSource::Raster { images, changes } => {
                    if images.is_empty() || images.len() > 10_000 || changes.is_empty() {
                        return bad("raster layer without images");
                    }
                    if changes[0].frame != l.start
                        || changes.windows(2).any(|w| w[1].frame <= w[0].frame)
                        || changes.iter().any(|c| c.image >= images.len() || c.frame >= l.end())
                    {
                        return bad("malformed raster changes");
                    }
                    if images.iter().map(String::len).sum::<usize>() > 256 * 1024 * 1024 {
                        return bad("rasters too large");
                    }
                }
            }
        }
        for a in &self.audio {
            if a.count < 1 || a.start < self.start || a.end() > self.end() || !(1..=32).contains(&a.channels) {
                return bad("audio outside the plan");
            }
            a.time.validate("audio time", 0.0, 1e6)?;
            a.gain.validate("audio gain", 0.0, 16.0)?;
        }
        Ok(())
    }
}

/// Decodes standard base64 (the UI's btoa output) into PNG bytes and checks the signature.
pub fn decode_png(b64: &str) -> AppResult<Vec<u8>> {
    fn val(c: u8) -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a') as u32 + 26),
            b'0'..=b'9' => Some((c - b'0') as u32 + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let s = b64.trim_end_matches('=').as_bytes();
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut acc = 0u32;
    let mut bits = 0;
    for &c in s {
        let v = val(c).ok_or_else(|| AppError::InvalidInput("raster is not base64".into()))?;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    if !out.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(AppError::InvalidInput("raster is not a PNG".into()));
    }
    Ok(out)
}

/// Encoder for the video stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum VideoEncoder {
    /// libx264 (software).
    X264,
    /// Intel Quick Sync (h264_qsv), when the GPU supports it.
    Qsv,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EncoderSpeed {
    Fast,
    Balanced,
    Quality,
}

/// Output settings chosen in the export dialog (resolution and frame rate are in the plan).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSettings {
    /// Video bitrate, kbit/s.
    pub video_bitrate: u32,
    /// AAC bitrate, kbit/s.
    pub audio_bitrate: u32,
    pub sample_rate: u32,
    pub channels: u32,
    pub encoder: VideoEncoder,
    pub speed: EncoderSpeed,
}

impl ExportSettings {
    pub fn validate(&self) -> AppResult<()> {
        let bad = |m: &str| Err(AppError::InvalidInput(m.into()));
        if !(500..=100_000).contains(&self.video_bitrate) {
            return bad("video bitrate must be 0.5–100 Mbit/s");
        }
        if ![96, 128, 160, 192, 256, 320].contains(&self.audio_bitrate) {
            return bad("unsupported audio bitrate");
        }
        if ![44_100, 48_000].contains(&self.sample_rate) {
            return bad("unsupported sample rate");
        }
        if ![1, 2].contains(&self.channels) {
            return bad("channels must be mono or stereo");
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn series_interpolates_and_holds() {
        let s = Series { f: vec![10, 20], v: vec![0.0, 1.0] };
        assert_eq!(s.at(5.0), 0.0);
        assert_eq!(s.at(15.0), 0.5);
        assert_eq!(s.at(25.0), 1.0);
        assert!(!s.is_constant());
        assert!(Series::constant(3, 2.0).is_constant());
    }

    #[test]
    fn base64_png_roundtrip() {
        // "\x89PNG\r\n\x1a\n" + "ab"
        assert_eq!(decode_png("iVBORw0KGgphYg==").unwrap(), b"\x89PNG\r\n\x1a\nab");
        assert!(decode_png("aGVsbG8=").is_err()); // "hello": not a PNG
        assert!(decode_png("@@@").is_err());
    }
}
