//! Reversed clips in export.
//!
//! The filter graph only plays sources forwards (`time` must increase). Before
//! rendering, every reversed layer or audio part gets a reversed copy of just
//! the source range it uses, made in chunks (`services::reverse`), and its
//! source-time series is mirrored into that copy:
//!
//! * video, frames `first..end` at the source rate: `t' = end/fps − t`
//! * audio over `[from, to)`: `t' = to − t`
//!
//! The copies get synthetic (negative) asset ids, resolved by `Overlay`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use super::graph::{MediaResolver, Original};
use crate::error::{AppError, AppResult};
use crate::models::export::{ExportPlan, ExportSource, Series};
use crate::services::reverse::{self, VideoRange};

/// Resolves the synthetic ids of reversed copies, and everything else through `inner`.
pub struct Overlay<'a> {
    pub inner: &'a dyn MediaResolver,
    pub extra: HashMap<i64, Original>,
}

impl MediaResolver for Overlay<'_> {
    fn original(&self, asset_id: i64) -> AppResult<Original> {
        match self.extra.get(&asset_id) {
            Some(o) => Ok(Original { path: o.path.clone(), frame_rate: o.frame_rate }),
            None => self.inner.original(asset_id),
        }
    }
}

/// Min and max of a series over frames `[a, b)` (it is piecewise linear).
fn range_over(s: &Series, a: i64, b: i64) -> Option<(f64, f64)> {
    if b <= a {
        return None;
    }
    let mut lo = f64::INFINITY;
    let mut hi = f64::NEG_INFINITY;
    let mut take = |v: f64| {
        lo = lo.min(v);
        hi = hi.max(v);
    };
    take(s.at(a as f64));
    take(s.at((b - 1) as f64));
    for (&f, &v) in s.f.iter().zip(&s.v) {
        if f >= a && f < b {
            take(v);
        }
    }
    Some((lo, hi))
}

fn mirror(s: &Series, about: f64) -> Series {
    Series { f: s.f.clone(), v: s.v.iter().map(|v| (about - v).max(0.0)).collect() }
}

pub fn has_reversed(plan: &ExportPlan) -> bool {
    plan.layers.iter().any(|l| matches!(l.source, ExportSource::Video { reversed: true, .. })) || plan.audio.iter().any(|a| a.reversed)
}

/// Makes the reversed copies `plan` needs for output frames `[a, b)` in `dir`
/// and rewrites `plan` to use them. `progress` gets 0..1.
pub fn prepare(
    plan: &mut ExportPlan,
    frames: (i64, i64),
    media: &dyn MediaResolver,
    dir: &Path,
    cancel: &AtomicBool,
    mut progress: impl FnMut(f64),
) -> AppResult<HashMap<i64, Original>> {
    let mut extra = HashMap::new();
    if !has_reversed(plan) {
        return Ok(extra);
    }
    let (fa, fb) = frames;
    let overlap = |start: i64, count: i64| (start.max(fa), (start + count).min(fb));

    // Needed source range per asset (video and audio separately).
    let mut video: HashMap<i64, (f64, f64)> = HashMap::new();
    let mut audio: HashMap<i64, (f64, f64, u32)> = HashMap::new();
    for l in &plan.layers {
        if let ExportSource::Video { asset_id, time, reversed: true } = &l.source {
            let (a, b) = overlap(l.start, l.count);
            if let Some((lo, hi)) = range_over(time, a, b) {
                let e = video.entry(*asset_id).or_insert((lo, hi));
                *e = (e.0.min(lo), e.1.max(hi));
            }
        }
    }
    for t in plan.audio.iter().filter(|t| t.reversed) {
        let (a, b) = overlap(t.start, t.count);
        // One extra frame: audio of the last frame runs to its end.
        if let Some((lo, hi)) = range_over(&t.time, a, (b + 1).min(t.start + t.count + 1)) {
            let e = audio.entry(t.asset_id).or_insert((lo, hi, t.channels));
            *e = (e.0.min(lo), e.1.max(hi), e.2.max(t.channels));
        }
    }

    let jobs = (video.len() + audio.len()).max(1) as f64;
    let mut done = 0.0;
    let mut next_id = -1i64;
    let mut video_map: HashMap<i64, (i64, f64)> = HashMap::new();
    let mut ids: Vec<_> = video.keys().copied().collect();
    ids.sort_unstable();
    for asset in ids {
        let (lo, hi) = video[&asset];
        let o = media.original(asset)?;
        let fps = o.frame_rate.filter(|f| *f > 0.0 && f.is_finite()).ok_or_else(|| AppError::InvalidInput("a reversed clip's video has no frame rate".into()))?;
        let total = reverse::probe(&o.path)?.video_frames.unwrap_or(i64::MAX);
        let first = ((lo * fps).floor() as i64 - 2).max(0);
        let end = ((hi * fps).ceil() as i64 + 2).min(total).max(first + 1);
        let range = VideoRange { fps, first, end };
        let out = dir.join(format!("reversed-v{asset}.mkv"));
        reverse::reverse_video(
            &o.path,
            &range,
            &["-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p", "-threads", "2"],
            &out,
            dir,
            cancel,
            |p| progress((done + p) / jobs),
        )?;
        done += 1.0;
        let id = next_id;
        next_id -= 1;
        extra.insert(id, Original { path: out, frame_rate: Some(fps) });
        video_map.insert(asset, (id, range.span()));
    }
    let mut audio_map: HashMap<i64, (i64, f64)> = HashMap::new();
    let mut ids: Vec<_> = audio.keys().copied().collect();
    ids.sort_unstable();
    for asset in ids {
        let (lo, hi, channels) = audio[&asset];
        let o = media.original(asset)?;
        let (from, to) = ((lo - 0.5).max(0.0), hi + 0.5);
        let out: PathBuf = dir.join(format!("reversed-a{asset}.wav"));
        reverse::reverse_audio(&o.path, from, to, 48_000, channels.clamp(1, 2), &out, dir, cancel)?;
        done += 1.0;
        progress(done / jobs);
        let id = next_id;
        next_id -= 1;
        extra.insert(id, Original { path: out, frame_rate: None });
        audio_map.insert(asset, (id, to));
    }

    for l in &mut plan.layers {
        if let ExportSource::Video { asset_id, time, reversed } = &mut l.source {
            if let (true, Some(&(id, span))) = (*reversed, video_map.get(asset_id)) {
                *asset_id = id;
                *time = mirror(time, span);
                *reversed = false;
            }
        }
    }
    for t in &mut plan.audio {
        if let (true, Some(&(id, to))) = (t.reversed, audio_map.get(&t.asset_id)) {
            t.asset_id = id;
            t.time = mirror(&t.time, to);
            t.channels = t.channels.clamp(1, 2);
            t.reversed = false;
        }
    }
    Ok(extra)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_and_mirrors() {
        let s = Series { f: vec![0, 10, 20], v: vec![5.0, 4.0, 1.0] };
        assert_eq!(range_over(&s, 0, 21), Some((1.0, 5.0)));
        assert_eq!(range_over(&s, 12, 15).map(|(a, b)| ((a * 10.0).round(), (b * 10.0).round())), Some((28.0, 34.0)));
        assert_eq!(range_over(&s, 5, 5), None);
        let m = mirror(&s, 6.0);
        assert_eq!(m.v, vec![1.0, 2.0, 5.0]);
    }
}
