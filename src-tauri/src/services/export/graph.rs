//! Builds the FFmpeg command for one segment of an export plan: inputs, one
//! filter graph (written to a script file), per-layer command files, and the
//! outputs (a PNG frame, or an H.264 segment plus its PCM audio).
//!
//! Every layer runs, in the preview's order (src/render/webgl.ts):
//!
//!   timing (source time → output frames) → crop → flip → scale
//!   → colour stage 1 (lutrgb) → stage 2 + opacity (colorchannelmixer)
//!   → sharpen (convolution) → blur (gblur) → glitch/vignette/wipe (geq)
//!   → placement → overlay on the frames below.
//!
//! Values that change over time are driven per frame, either by expressions
//! (`t`, `T`, `in`) or by `sendcmd` command files written next to the graph.
//! Placement uses a fixed-size layer with `rotate` + `overlay` when the layer
//! keeps its size, and a perspective warp onto a canvas-sized frame when it
//! scales (zoom, pop, zoom transitions), so no filter ever sees a frame size change.

use std::ffi::OsString;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use super::expr::{compress, enable_ranges, esc, inverse, num, pwl};
use crate::error::{AppError, AppResult};
use crate::models::export::{decode_png, EncoderSpeed, ExportAudio, ExportLayer, ExportPlan, ExportSettings, ExportSource, Series, VideoEncoder};

/// An asset's original file, and its frame rate when it is a video.
pub struct Original {
    pub path: PathBuf,
    pub frame_rate: Option<f64>,
}

/// Resolves an asset id to its original file (never a path from the UI).
pub trait MediaResolver {
    fn original(&self, asset_id: i64) -> AppResult<Original>;
}

pub enum Output<'a> {
    /// Frame `frame` as a PNG (the segment must end right after it).
    Png { frame: i64, path: &'a Path },
    /// An H.264 video segment and its float PCM audio.
    Encode { video: &'a Path, audio: &'a Path, settings: &'a ExportSettings },
}

/// Sharpen kernel scale: FFmpeg's convolution takes integers.
const KERNEL_SCALE: f64 = 1000.0;
/// Inputs (layers + audio clips) one FFmpeg run may open at once.
/// Seconds of tolerance when deciding which source frame shows: the same as
/// `sourceFrameMiddle` in src/render/plan.ts. After `-ss`, FFmpeg rounds the
/// seek offset to the stream's timebase (1/15360 s in MP4, 1 ms in MKV/WebM),
/// so a frame due exactly on a boundary needs this much slack to be picked
/// the same way as in the preview. 2 ms is an eighth of a 60 fps frame.
const SOURCE_FRAME_EPSILON: f64 = 0.002;

pub const MAX_INPUTS: usize = 16;

/// Splits the plan into frame ranges that each need at most MAX_INPUTS inputs
/// (a range is never split below one stretch between layer boundaries).
pub fn segments(plan: &ExportPlan) -> Vec<(i64, i64)> {
    let spans: Vec<(i64, i64)> = plan
        .layers
        .iter()
        .map(|l| (l.start, l.end()))
        .chain(plan.audio.iter().map(|a| (a.start, a.end())))
        .collect();
    let mut cuts: Vec<i64> = spans.iter().flat_map(|&(s, e)| [s, e]).filter(|&x| x > plan.start && x < plan.end()).collect();
    cuts.push(plan.end());
    cuts.sort_unstable();
    cuts.dedup();
    let used = |a: i64, b: i64| spans.iter().filter(|&&(s, e)| s < b && e > a).count();
    let mut out = Vec::new();
    let mut a = plan.start;
    let mut prev = a;
    for &c in &cuts {
        if prev > a && used(a, c) > MAX_INPUTS {
            out.push((a, prev));
            a = prev;
        }
        prev = c;
    }
    out.push((a, plan.end()));
    out
}

struct Builder<'a> {
    plan: &'a ExportPlan,
    media: &'a dyn MediaResolver,
    dir: &'a Path,
    tag: String,
    fps: f64,
    a: i64,
    b: i64,
    args: Vec<OsString>,
    inputs: usize,
    graph: String,
}

/// Per-frame values over `[from, to)`.
fn samples(s: &Series, from: i64, to: i64) -> Vec<f64> {
    (from..to).map(|x| s.at(x as f64)).collect()
}

fn lut(g: f64, k: f64, b: f64) -> String {
    format!("clip(((val/255*{}-0.5)*{}+0.5+{})*255,0,255)", num(g), num(k), num(b))
}

fn kernel(a: f64) -> String {
    let centre = (KERNEL_SCALE * (1.0 + 4.0 * a)).round() as i64;
    let edge = (KERNEL_SCALE * a).round() as i64;
    if edge == 0 {
        return format!("0 0 0 0 {centre} 0 0 0 0");
    }
    format!("0 -{edge} 0 -{edge} {centre} -{edge} 0 -{edge} 0")
}

const MIXER: [&str; 9] = ["rr", "rg", "rb", "gr", "gg", "gb", "br", "bg", "bb"];

/// The fract(sin(…)) hash of src/render/evaluate.ts `hash01`, as an expression.
fn hash(a: &str, b: &str, c: f64) -> String {
    let v = format!("sin({a}*12.9898+{b}*78.233+{})*43758.5453", num(c * 37.719));
    format!("({v}-floor({v}))")
}

impl Builder<'_> {
    fn input(&mut self, pre: &[String], path: OsString) -> usize {
        for p in pre {
            self.args.push(p.into());
        }
        self.args.push("-i".into());
        self.args.push(path);
        self.inputs += 1;
        self.inputs - 1
    }

    fn write(&self, name: &str, bytes: &[u8]) -> AppResult<()> {
        std::fs::write(self.dir.join(name), bytes)?;
        Ok(())
    }

    /// Source and timing: a stream of exactly the frames [la, lb), with
    /// timestamps in output frames (time base 1/fps).
    fn source(&mut self, i: usize, l: &ExportLayer, la: i64, lb: i64) -> AppResult<(String, bool)> {
        let fps = self.fps;
        let trim = format!("trim=start_pts={la}:end_pts={lb}");
        match &l.source {
            ExportSource::Video { asset_id, time, .. } => {
                let o = self.media.original(*asset_id)?;
                let fr = o.frame_rate.filter(|r| r.is_finite() && *r > 0.0).unwrap_or(30.0);
                let first = time.at(la as f64);
                let s0 = (first - 0.1 - 1.0 / fr).max(0.0);
                let dur = time.at(lb as f64) - s0 + 1.0;
                let k = self.input(&["-ss".into(), num(s0), "-t".into(), num(dur)], o.path.into_os_string());
                // Each source frame is stamped with the output frame at which the
                // preview starts showing it (the inverse of the source-time curve);
                // fps then shows, in every output frame, the latest frame stamped
                // at or before it.
                // Stamped SOURCE_FRAME_EPSILON early (see there).
                let map = esc(&format!(
                    "st(0,PTS*TB+{});({})/{}/TB",
                    num(s0 - SOURCE_FRAME_EPSILON),
                    inverse(time, "ld(0)"),
                    num(fps)
                ));
                Ok((
                    format!(
                        "[{k}:v]settb=1/1000000,setpts='{map}',tpad=stop_mode=clone:stop_duration=2,fps=fps={fps}:start_time={}:round=up,{trim}",
                        num(la as f64 / fps)
                    ),
                    false,
                ))
            }
            ExportSource::Image { asset_id } => {
                let o = self.media.original(*asset_id)?;
                let k = self.input(&[], o.path.into_os_string());
                Ok((format!("[{k}:v]"), true))
            }
            ExportSource::Raster { images, changes } => {
                // The changes that show during [la, lb).
                let first = changes.iter().rposition(|c| c.frame <= la).unwrap_or(0);
                let shown: Vec<_> = changes[first..].iter().filter(|c| c.frame < lb).collect();
                let mut written = std::collections::HashMap::new();
                for c in &shown {
                    if let std::collections::hash_map::Entry::Vacant(slot) = written.entry(c.image) {
                        let name = format!("{}-r{i}-{}.png", self.tag, c.image);
                        self.write(&name, &decode_png(&images[c.image])?)?;
                        slot.insert(name);
                    }
                }
                if shown.len() == 1 {
                    let k = self.input(&[], written[&shown[0].image].clone().into());
                    return Ok((format!("[{k}:v]"), true));
                }
                let mut list = String::from("ffconcat version 1.0\n");
                for (j, c) in shown.iter().enumerate() {
                    let from = c.frame.max(la);
                    let to = shown.get(j + 1).map_or(lb, |n| n.frame);
                    let _ = writeln!(list, "file '{}'\nduration {}", written[&c.image], num((to - from) as f64 / fps));
                }
                let name = format!("{}-r{i}.ffconcat", self.tag);
                self.write(&name, list.as_bytes())?;
                let k = self.input(&["-f".into(), "concat".into(), "-safe".into(), "0".into()], name.into());
                Ok((
                    format!(
                        "[{k}:v]settb=1/1000000,setpts=PTS+{}/TB,tpad=stop_mode=clone:stop_duration=2,fps=fps={fps}:start_time={}:round=near,{trim}",
                        num(la as f64 / fps),
                        num(la as f64 / fps)
                    ),
                    false,
                ))
            }
        }
    }

    fn layer(&mut self, i: usize, l: &ExportLayer) -> AppResult<()> {
        let (la, lb) = (l.start.max(self.a), l.end().min(self.b));
        let (w, h) = (self.plan.width as f64, self.plan.height as f64);
        let fps = self.fps;
        let frames = la..lb;
        let at = |s: &Series, x: i64| s.at(x as f64);

        // Placement: fixed size (rotate + overlay) or warped (perspective).
        let fixed = samples(&l.width, la, lb).iter().all(|v| (v - at(&l.width, la)).abs() < 0.01)
            && samples(&l.height, la, lb).iter().all(|v| (v - at(&l.height, la)).abs() < 0.01);
        let (ww, wh) = if fixed {
            (at(&l.width, la).round().max(1.0), at(&l.height, la).round().max(1.0))
        } else {
            // Working size: the largest size the layer reaches, but no bigger than
            // fits the canvas (it is padded to the canvas for the warp).
            let (mw, mh) = (frames.clone().map(|x| at(&l.width, x)).fold(1.0, f64::max), frames.clone().map(|x| at(&l.height, x)).fold(1.0, f64::max));
            let cap = (w / mw).min(h / mh).min(1.0);
            ((mw * cap).round().max(1.0), (mh * cap).round().max(1.0))
        };

        let (timing, still) = self.source(i, l, la, lb)?;
        let mut stat: Vec<String> = vec!["format=rgba".into()];
        let c = l.crop;
        if c.left > 0.0 || c.top > 0.0 || c.right > 0.0 || c.bottom > 0.0 {
            stat.push(format!(
                "crop=w=iw*{}:h=ih*{}:x=iw*{}:y=ih*{}:exact=1",
                num(1.0 - c.left - c.right),
                num(1.0 - c.top - c.bottom),
                num(c.left),
                num(c.top)
            ));
        }
        if l.flip_h {
            stat.push("hflip".into());
        }
        if l.flip_v {
            stat.push("vflip".into());
        }
        stat.push(format!("scale={ww}:{wh}:flags=bilinear+accurate_rnd+full_chroma_int"));

        let mut dynamic: Vec<String> = Vec::new();
        let mut cmds: Vec<(i64, String)> = Vec::new();

        // Colour stage 1.
        let stage1 = |x: i64| (at(&l.gain[0], x), at(&l.gain[1], x), at(&l.gain[2], x), at(&l.contrast, x), at(&l.brightness, x));
        if frames.clone().any(|x| {
            let (r, g, b, k, br) = stage1(x);
            [r, g, b, k].iter().any(|v| (v - 1.0).abs() > 1e-9) || br.abs() > 1e-9
        }) {
            let name = format!("lutrgb@c{i}");
            let mut prev = [String::new(), String::new(), String::new()];
            for x in frames.clone() {
                let (r, g, b, k, br) = stage1(x);
                let e = [lut(r, k, br), lut(g, k, br), lut(b, k, br)];
                if x == la {
                    dynamic.push(format!("{name}=r='{}':g='{}':b='{}'", esc(&e[0]), esc(&e[1]), esc(&e[2])));
                } else {
                    for (ch, (new, old)) in ["r", "g", "b"].iter().zip(e.iter().zip(&prev)) {
                        if new != old {
                            cmds.push((x, format!("{name} {ch} '{new}'")));
                        }
                    }
                }
                prev = e;
            }
        }

        // Colour stage 2 (3×3) with the layer opacity on alpha.
        let mixer = |x: i64| {
            let mut m: Vec<f64> = l.matrix.iter().map(|s| at(s, x).clamp(-2.0, 2.0)).collect();
            m.push(at(&l.opacity, x));
            m
        };
        const ID: [f64; 10] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0];
        if frames.clone().any(|x| mixer(x).iter().zip(ID).any(|(a, b)| (a - b).abs() > 1e-9)) {
            let name = format!("colorchannelmixer@m{i}");
            let mut prev: Vec<String> = Vec::new();
            for x in frames.clone() {
                let m: Vec<String> = mixer(x).into_iter().map(num).collect();
                let keys = MIXER.iter().chain(["aa"].iter());
                if x == la {
                    let opts: Vec<String> = keys.zip(&m).map(|(k, v)| format!("{k}={v}")).collect();
                    dynamic.push(format!("{name}={}", opts.join(":")));
                } else {
                    for (k, (new, old)) in keys.zip(m.iter().zip(&prev)) {
                        if new != old {
                            cmds.push((x, format!("{name} {k} {new}")));
                        }
                    }
                }
                prev = m;
            }
        }

        // Sharpen (identity kernel where the amount is 0).
        if frames.clone().any(|x| at(&l.sharpen, x) > 0.0) {
            let name = format!("convolution@s{i}");
            let rdiv = num(1.0 / KERNEL_SCALE);
            let mut prev = String::new();
            for x in frames.clone() {
                let k = kernel(at(&l.sharpen, x));
                if x == la {
                    dynamic.push(format!(
                        "{name}=0m='{k}':1m='{k}':2m='{k}':3m='0 0 0 0 1 0 0 0 0':0rdiv={rdiv}:1rdiv={rdiv}:2rdiv={rdiv}:3rdiv=1"
                    ));
                } else if k != prev {
                    for p in ["0m", "1m", "2m"] {
                        cmds.push((x, format!("{name} {p} '{k}'")));
                    }
                }
                prev = k;
            }
        }

        // Blur, in working-size pixels; off (not evaluated) where sigma is 0.
        let sigma = |x: i64| at(&l.blur, x) * if fixed { 1.0 } else { ww / at(&l.width, x).max(1e-6) };
        if let Some(on) = enable_ranges(la, lb, self.plan.fps, |x| sigma(x) > 0.001) {
            let name = format!("gblur@b{i}");
            let first = frames.clone().find(|&x| sigma(x) > 0.001).unwrap_or(la);
            let mut prev = num(sigma(first));
            dynamic.push(format!("{name}=sigma={prev}:steps=4:enable='{}'", esc(&on)));
            for x in frames.clone().filter(|&x| x > first) {
                let s = num(sigma(x).max(0.001));
                if s != prev {
                    cmds.push((x, format!("{name} sigma {s}")));
                    prev = s;
                }
            }
        }

        // Glitch, vignette and wipe mask: one geq pass, active only on the frames
        // that need it. Values come from expressions of the frame time T.
        let v = &l.visible;
        let masked = |x: i64| at(&v.x0, x) > 0.0 || at(&v.y0, x) > 0.0 || at(&v.x1, x) < 1.0 || at(&v.y1, x) < 1.0;
        let glitchy = |x: i64| at(&l.glitch, x) > 0.0;
        let vig = |x: i64| at(&l.vignette_amount, x) > 0.0;
        if let Some(on) = enable_ranges(la, lb, self.plan.fps, |x| masked(x) || glitchy(x) || vig(x)) {
            let tx = format!("(T*{})", num(fps));
            let any_glitch = frames.clone().any(glitchy);
            // Glitch: per-band shift and colour split, the same hash as the UI.
            let pre = if any_glitch {
                format!(
                    "st(0,floor(T*15+0.000001));st(1,floor((Y+0.5)/H*12));st(2,{});st(3,{});st(4,{});st(5,{});\
                     st(6,if(lt(ld(4),ld(2)*0.7),(ld(3)-0.5)*0.16*ld(2),0));st(7,0.012*ld(2)*if(gt(ld(5),0.3),1,0.3));",
                    pwl(&l.glitch, &tx),
                    hash("ld(0)", "ld(1)", 1.0),
                    hash("ld(0)", "ld(1)", 2.0),
                    hash("ld(0)", "99", 3.0),
                )
            } else {
                String::new()
            };
            let sample = |ch: &str, sp: f64| {
                if any_glitch {
                    let x = format!("(X+(ld(6)+ld(7)*{})*W)", num(sp));
                    format!("if(between({x},-0.5,W-0.5),{ch}({x},Y),0)")
                } else {
                    format!("{ch}(X,Y)")
                }
            };
            let vignette = if frames.clone().any(vig) {
                let (amt, size) = (pwl(&l.vignette_amount, &tx), pwl(&l.vignette_size, &tx));
                format!("*(1-{amt}*pow(clip((hypot(((X+0.5)/W-0.5)*2,((Y+0.5)/H-0.5)*2)/sqrt(2)-{size})/max(1-{size},0.001),0,1),2))")
            } else {
                String::new()
            };
            let mask = if frames.clone().any(masked) {
                format!(
                    "*between((X+0.5)/W,{},{})*between((Y+0.5)/H,{},{})",
                    pwl(&v.x0, &tx),
                    pwl(&v.x1, &tx),
                    pwl(&v.y0, &tx),
                    pwl(&v.y1, &tx)
                )
            } else {
                String::new()
            };
            let alpha = if any_glitch { format!("max({},max({},{}))", sample("alpha", 0.0), sample("alpha", 1.0), sample("alpha", -1.0)) } else { "alpha(X,Y)".into() };
            dynamic.push(format!(
                "geq=r='{}':g='{}':b='{}':a='{}':enable='{}'",
                esc(&format!("{pre}{}{vignette}", sample("r", 1.0))),
                esc(&format!("{pre}{}{vignette}", sample("g", 0.0))),
                esc(&format!("{pre}{}{vignette}", sample("b", -1.0))),
                esc(&format!("{pre}{alpha}{mask}")),
                esc(&on)
            ));
        }

        // Placement.
        let (ox, oy);
        if fixed {
            let rot: Vec<f64> = samples(&l.rotation, la, lb);
            if rot.iter().any(|r| r.rem_euclid(360.0).abs() > 1e-9 && (r.rem_euclid(360.0) - 360.0).abs() > 1e-9) {
                if rot.iter().all(|r| (r - rot[0]).abs() < 1e-9) {
                    let rad = num(rot[0].to_radians());
                    dynamic.push(format!("rotate=a={rad}:ow='rotw({rad})':oh='roth({rad})':c=none:bilinear=1"));
                } else {
                    let d = ww.hypot(wh).ceil() + 2.0;
                    let rad = Series { f: l.rotation.f.clone(), v: l.rotation.v.iter().map(|r| r.to_radians()).collect() };
                    dynamic.push(format!("rotate=a='{}':ow={d}:oh={d}:c=none:bilinear=1", esc(&pwl(&rad, &format!("(t*{})", num(fps))))));
                }
            }
            let tx = format!("(t*{})", num(fps));
            ox = format!("'{}'", esc(&format!("floor({}-overlay_w/2+0.5)", pwl(&l.cx, &tx))));
            oy = format!("'{}'", esc(&format!("floor({}-overlay_h/2+0.5)", pwl(&l.cy, &tx))));
        } else {
            // Pad the working-size layer onto a canvas-sized frame and warp it:
            // the padded frame's corners go where the layer's transform sends them
            // (pixel-centre convention, as the GPU samples).
            let (px, py) = (((w - ww) / 2.0).floor(), ((h - wh) / 2.0).floor());
            dynamic.push(format!("pad={}:{}:{px}:{py}:color=black@0", w as u32, h as u32));
            let (pcx, pcy) = (px + ww / 2.0, py + wh / 2.0);
            let mut corners: [Vec<f64>; 8] = Default::default();
            for x in frames.clone() {
                let (cx, cy, sw, sh) = (at(&l.cx, x), at(&l.cy, x), at(&l.width, x) / ww, at(&l.height, x) / wh);
                let (sin, cos) = at(&l.rotation, x).to_radians().sin_cos();
                for (k, (u, vv)) in [(0.0, 0.0), (w, 0.0), (0.0, h), (w, h)].into_iter().enumerate() {
                    let (dx, dy) = ((u + 0.5 - pcx) * sw, (vv + 0.5 - pcy) * sh);
                    corners[2 * k].push(cx + dx * cos - dy * sin - 0.5);
                    corners[2 * k + 1].push(cy + dx * sin + dy * cos - 0.5);
                }
            }
            let xin = format!("(in+{la})");
            let names = ["x0", "y0", "x1", "y1", "x2", "y2", "x3", "y3"];
            let opts: Vec<String> = names.iter().zip(&corners).map(|(n, vals)| format!("{n}='{}'", esc(&pwl(&compress(vals, la, 0.01), &xin)))).collect();
            dynamic.push(format!("perspective={}:sense=destination:eval=frame:interpolation=linear", opts.join(":")));
            ox = "0".into();
            oy = "0".into();
        }

        if !cmds.is_empty() {
            let mut file = String::new();
            for (x, c) in &cmds {
                let _ = writeln!(file, "{} {c};", num((*x as f64 - 0.5) / fps));
            }
            let name = format!("{}-c{i}.cmd", self.tag);
            self.write(&name, file.as_bytes())?;
            dynamic.insert(0, format!("sendcmd=f={name}"));
        }

        let chain = if still {
            // A still picture: process the static part once, then repeat it.
            format!(
                "{timing}{},loop=loop=-1:size=1,settb=1/{fps},setpts=N+{la},trim=end_frame={}{}",
                stat.join(","),
                lb - la,
                dynamic.iter().map(|d| format!(",{d}")).collect::<String>()
            )
        } else {
            format!("{timing},{}{}", stat.join(","), dynamic.iter().map(|d| format!(",{d}")).collect::<String>())
        };
        let _ = write!(
            self.graph,
            ";{chain}[L{i}];[base{i}][L{i}]overlay=x={ox}:y={oy}:format=rgb:eof_action=pass[base{}]",
            i + 1
        );
        Ok(())
    }

    /// One audio clip, placed sample-exactly at its timeline position.
    fn audio(&mut self, j: usize, t: &ExportAudio, sr: u32) -> AppResult<String> {
        let (xa, xb) = (t.start.max(self.a), t.end().min(self.b));
        let fps = self.fps;
        let samples_at = |x: i64| (x as f64 * sr as f64 / fps).floor() as i64;
        let (sa, sb) = (t.time.at(xa as f64), t.time.at(xb as f64));
        let s0 = (sa - 0.5).max(0.0);
        let o = self.media.original(t.asset_id)?;
        let k = self.input(&["-vn".into(), "-ss".into(), num(s0), "-t".into(), num(sb - s0 + 0.5)], o.path.into_os_string());
        let len = samples_at(xb) - samples_at(xa);
        let delay = samples_at(xa) - samples_at(self.a);
        let mut f: Vec<String> = Vec::new();
        if t.channels == 1 {
            f.push("pan=stereo|c0=c0|c1=c0".into()); // as the browser plays mono: same level on both sides
        }
        f.push(format!("aresample={sr},aformat=sample_fmts=fltp:channel_layouts=stereo"));
        f.push(format!("atrim=start={}:end={},asetpts=PTS-STARTPTS", num(sa - s0), num(sb - s0)));
        // Speed: pitch-preserving tempo, like the preview's playbackRate.
        let rates: Vec<f64> = (xa..xb).map(|x| (t.time.at((x + 1) as f64) - t.time.at(x as f64)) * fps).collect();
        let (lo, hi) = rates.iter().fold((f64::INFINITY, 0.0f64), |(a, b), &r| (a.min(r), b.max(r)));
        if lo > 0.0 && (hi - lo > 1e-6 || (lo - 1.0).abs() > 1e-6) {
            let stages = if lo >= 0.5 { 1 } else { (lo.ln() / 0.5f64.ln()).ceil() as i32 };
            let stage = |r: f64| r.powf(1.0 / stages as f64).clamp(0.5, 100.0);
            if hi - lo > 1e-6 {
                let mut file = String::new();
                let mut prev = String::new();
                for (x, r) in (xa..xb).zip(&rates) {
                    let v = num(stage(*r));
                    if v != prev {
                        for s in 0..stages {
                            let _ = writeln!(file, "{} atempo@t{j}_{s} tempo {v};", num((t.time.at(x as f64) - sa).max(0.0)));
                        }
                        prev = v;
                    }
                }
                let name = format!("{}-a{j}.cmd", self.tag);
                self.write(&name, file.as_bytes())?;
                f.push(format!("asendcmd=f={name}"));
            }
            for s in 0..stages {
                f.push(format!("atempo@t{j}_{s}=tempo={}", num(stage(rates[0]))));
            }
        }
        f.push(format!("asetpts=N/{sr}/TB"));
        f.push(format!("volume='{}':eval=frame", esc(&pwl(&t.gain, &format!("({xa}+t*{})", num(fps))))));
        f.push(format!("apad=whole_len={len},atrim=end_sample={len}"));
        if delay > 0 {
            f.push(format!("adelay=delays={delay}S:all=1"));
        }
        Ok(format!("[{k}:a]{}", f.join(",")))
    }
}

fn encoder_args(s: &ExportSettings, fps: u32) -> Vec<String> {
    let rate = s.video_bitrate;
    let mut a: Vec<String> = match s.encoder {
        VideoEncoder::X264 => {
            let preset = match s.speed {
                EncoderSpeed::Fast => "veryfast",
                EncoderSpeed::Balanced => "fast",
                EncoderSpeed::Quality => "medium",
            };
            vec!["-c:v".into(), "libx264".into(), "-preset".into(), preset.into(), "-profile:v".into(), "high".into()]
        }
        VideoEncoder::Qsv => {
            let preset = match s.speed {
                EncoderSpeed::Fast => "veryfast",
                EncoderSpeed::Balanced => "medium",
                EncoderSpeed::Quality => "slow",
            };
            vec!["-c:v".into(), "h264_qsv".into(), "-preset".into(), preset.into(), "-profile:v".into(), "high".into()]
        }
    };
    a.extend(
        [
            "-b:v",
            &format!("{rate}k"),
            "-maxrate",
            &format!("{}k", rate * 3 / 2),
            "-bufsize",
            &format!("{}k", rate * 2),
            "-g",
            &(fps * 2).to_string(),
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_range",
            "tv",
        ]
        .map(String::from),
    );
    a
}

/// The FFmpeg arguments for frames [a, b) of `plan`. Rasters, command files
/// and the graph script are written into `dir` (FFmpeg runs with `dir` as its
/// working directory, so the graph refers to them by plain file names);
/// `tag` keeps names unique within it.
pub fn build(plan: &ExportPlan, media: &dyn MediaResolver, dir: &Path, tag: &str, (a, b): (i64, i64), out: Output) -> AppResult<Vec<OsString>> {
    if a < plan.start || b > plan.end() || a >= b {
        return Err(AppError::InvalidInput("segment outside the plan".into()));
    }
    let mut bld = Builder {
        plan,
        media,
        dir,
        tag: tag.into(),
        fps: plan.fps as f64,
        a,
        b,
        args: ["-hide_banner", "-nostdin", "-loglevel", "error", "-y"].iter().map(OsString::from).collect(),
        inputs: 0,
        graph: format!(
            "color=c=black:s={}x{}:r={}:d={},setpts=PTS+{a},format=gbrp[base0]",
            plan.width,
            plan.height,
            plan.fps,
            // Half a frame short of the end, so rounding never adds a frame.
            num(((b - a) as f64 - 0.5) / plan.fps as f64)
        ),
    };
    let layers: Vec<&ExportLayer> = plan.layers.iter().filter(|l| l.start < b && l.end() > a).collect();
    for (i, l) in layers.iter().enumerate() {
        bld.layer(i, l)?;
    }
    let top = format!("base{}", layers.len());
    let mut maps: Vec<OsString> = Vec::new();
    match out {
        Output::Png { frame, path } => {
            if frame < a || frame >= b {
                return Err(AppError::InvalidInput("frame outside the segment".into()));
            }
            let _ = write!(bld.graph, ";[{top}]trim=start_pts={frame},format=rgb24[vout]");
            for x in ["-map", "[vout]", "-frames:v", "1", "-fps_mode", "passthrough", "-c:v", "png", "-f", "image2"] {
                maps.push(x.into());
            }
            maps.push(path.as_os_str().to_owned());
        }
        Output::Encode { video, audio, settings } => {
            let pix = if settings.encoder == VideoEncoder::Qsv { "nv12" } else { "yuv420p" };
            let _ = write!(bld.graph, ";[{top}]setpts=PTS-STARTPTS,scale=out_color_matrix=bt709:out_range=tv,format={pix}[vout]");
            let sr = settings.sample_rate;
            let total = |x: i64| (x as f64 * sr as f64 / plan.fps as f64).floor() as i64;
            let len = total(b) - total(a);
            let _ = write!(bld.graph, ";anullsrc=r={sr}:cl=stereo,atrim=end_sample={len}[A0]");
            let tracks: Vec<&ExportAudio> = plan.audio.iter().filter(|t| t.start < b && t.end() > a).collect();
            for (j, t) in tracks.iter().enumerate() {
                let chain = bld.audio(j, t, sr)?;
                let _ = write!(bld.graph, ";{chain}[A{}]", j + 1);
            }
            let ins: String = (0..=tracks.len()).map(|j| format!("[A{j}]")).collect();
            let _ = write!(
                bld.graph,
                ";{ins}amix=inputs={}:duration=first:normalize=0:dropout_transition=0,atrim=end_sample={len}[aout]",
                tracks.len() + 1
            );
            maps.extend(["-map", "[vout]", "-fps_mode", "passthrough"].map(OsString::from));
            maps.extend(encoder_args(settings, plan.fps).into_iter().map(OsString::from));
            maps.extend(["-an", "-f", "mp4"].map(OsString::from));
            maps.push(video.as_os_str().to_owned());
            maps.extend(["-map", "[aout]", "-c:a", "pcm_f32le", "-f", "wav", "-rf64", "auto"].map(OsString::from));
            maps.push(audio.as_os_str().to_owned());
        }
    }
    let script = format!("{tag}-graph.txt");
    std::fs::write(dir.join(&script), &bld.graph)?;
    let mut args = bld.args;
    args.push("-/filter_complex".into());
    args.push(script.into());
    args.extend(maps);
    Ok(args)
}

/// Final pass: joins the segments (video copied, audio encoded to AAC) into `out`.
pub fn mux_args(video_list: &str, audio_list: &str, s: &ExportSettings, out: &Path) -> Vec<OsString> {
    let mut a: Vec<OsString> = ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", video_list, "-f", "concat", "-safe", "0", "-i", audio_list]
        .map(OsString::from)
        .to_vec();
    for x in [
        "-map".to_string(),
        "0:v".into(),
        "-map".into(),
        "1:a".into(),
        "-c:v".into(),
        "copy".into(),
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        format!("{}k", s.audio_bitrate),
        "-ar".into(),
        s.sample_rate.to_string(),
        "-ac".into(),
        s.channels.to_string(),
        "-movflags".into(),
        "+faststart".into(),
        "-f".into(),
        "mp4".into(),
    ] {
        a.push(x.into());
    }
    a.push(out.as_os_str().to_owned());
    a
}
