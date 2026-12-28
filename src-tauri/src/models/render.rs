//! A frame to render, as evaluated by the UI (src/render/plan.ts). All
//! keyframes, speed ramps, transitions and text animation are already applied;
//! this is a flat list of layers with numbers only. Media is referenced by
//! asset id and resolved to the original file here, never by a UI-given path.

use serde::Deserialize;

use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RenderSource {
    #[serde(rename_all = "camelCase")]
    Video { asset_id: i64, time: f64 },
    #[serde(rename_all = "camelCase")]
    Image { asset_id: i64 },
    /// A PNG rasterised by the UI (text), exactly as the preview draws it.
    Raster { png: Vec<u8> },
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Crop {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Rect01 {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ColorOps {
    pub gain: [f64; 3],
    pub contrast: f64,
    pub brightness: f64,
    /// Row-major 3×3.
    pub matrix: [f64; 9],
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Vignette {
    pub amount: f64,
    pub size: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Glitch {
    pub bands: Vec<f64>,
    pub split: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderLayer {
    pub source: RenderSource,
    pub crop: Crop,
    pub flip_h: bool,
    pub flip_v: bool,
    pub cx: f64,
    pub cy: f64,
    pub width: f64,
    pub height: f64,
    pub rotation: f64,
    pub opacity: f64,
    pub color: ColorOps,
    pub sharpen: f64,
    pub blur: f64,
    pub vignette: Vignette,
    pub glitch: Option<Glitch>,
    pub visible: Rect01,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RenderFrameRequest {
    pub width: u32,
    pub height: u32,
    pub layers: Vec<RenderLayer>,
}

pub const MAX_LAYERS: usize = 64;
const MAX_SIDE: u32 = 8192;
const MAX_RASTER_BYTES: usize = 64 * 1024 * 1024;

fn finite(name: &str, values: &[f64]) -> AppResult<()> {
    if values.iter().all(|v| v.is_finite()) {
        Ok(())
    } else {
        Err(AppError::InvalidInput(format!("{name}: not a finite number")))
    }
}

impl RenderFrameRequest {
    /// Rejects anything that could not have come from the evaluator: sizes,
    /// non-finite numbers, out-of-range fractions. Every number later goes
    /// into the filter graph, so this is also what keeps that graph well-formed.
    pub fn validate(&self) -> AppResult<()> {
        if !(2..=MAX_SIDE).contains(&self.width) || !(2..=MAX_SIDE).contains(&self.height) {
            return Err(AppError::InvalidInput("frame size out of range".into()));
        }
        if self.layers.len() > MAX_LAYERS {
            return Err(AppError::InvalidInput("too many layers".into()));
        }
        for (i, l) in self.layers.iter().enumerate() {
            let w = |s: &str| format!("layer {i}: {s}");
            finite(&w("geometry"), &[l.cx, l.cy, l.width, l.height, l.rotation, l.opacity, l.sharpen, l.blur])?;
            finite(&w("colour"), &l.color.gain)?;
            finite(&w("colour"), &l.color.matrix)?;
            finite(&w("colour"), &[l.color.contrast, l.color.brightness, l.vignette.amount, l.vignette.size])?;
            let c = l.crop;
            finite(&w("crop"), &[c.left, c.top, c.right, c.bottom])?;
            if [c.left, c.top, c.right, c.bottom].iter().any(|v| !(0.0..=0.95).contains(v)) || c.left + c.right >= 0.99 || c.top + c.bottom >= 0.99 {
                return Err(AppError::InvalidInput(w("crop out of range")));
            }
            let v = l.visible;
            finite(&w("visible"), &[v.x0, v.y0, v.x1, v.y1])?;
            if !(l.width >= 0.5 && l.height >= 0.5 && l.width <= 4.0 * MAX_SIDE as f64 && l.height <= 4.0 * MAX_SIDE as f64) {
                return Err(AppError::InvalidInput(w("layer size out of range")));
            }
            if !(0.0..=1.0).contains(&l.opacity) || l.blur < 0.0 || l.blur > 500.0 || !(0.0..=10.0).contains(&l.sharpen) {
                return Err(AppError::InvalidInput(w("effect value out of range")));
            }
            if let Some(g) = &l.glitch {
                finite(&w("glitch"), &g.bands)?;
                finite(&w("glitch"), &[g.split])?;
                if g.bands.len() != 12 {
                    return Err(AppError::InvalidInput(w("glitch needs 12 bands")));
                }
            }
            match &l.source {
                RenderSource::Video { time, .. } => {
                    finite(&w("time"), &[*time])?;
                    if *time < 0.0 {
                        return Err(AppError::InvalidInput(w("negative time")));
                    }
                }
                RenderSource::Raster { png } => {
                    if png.len() > MAX_RASTER_BYTES || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
                        return Err(AppError::InvalidInput(w("raster is not a PNG")));
                    }
                }
                RenderSource::Image { .. } => {}
            }
        }
        Ok(())
    }
}
