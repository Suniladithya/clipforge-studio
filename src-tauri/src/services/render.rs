//! Final frame renderer: turns a RenderFrameRequest into one FFmpeg filter
//! graph over the ORIGINAL media files and renders a PNG.
//!
//! Per layer, in the same order as the WebGL preview (src/render/webgl.ts):
//!   crop → flip → scale (bilinear, to the layer's output size)
//!   → colour stage 1 (lutrgb) → colour stage 2 (colorchannelmixer)
//!   → sharpen (convolution) → blur (gblur)
//!   → glitch / vignette / wipe mask (geq) → rotate → opacity → overlay.

use std::ffi::OsString;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::error::{AppError, AppResult};
use crate::models::render::{RenderFrameRequest, RenderLayer, RenderSource};
use crate::services::process::{self, FFMPEG};

const TIMEOUT: Duration = Duration::from_secs(180);
/// Sharpen kernel scale: FFmpeg's convolution takes integers.
const KERNEL_SCALE: f64 = 1000.0;

/// Number formatting for the graph: plain decimal, never exponent notation.
fn n(v: f64) -> String {
    let s = format!("{v:.6}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" || s.is_empty() { "0".into() } else { s.into() }
}

fn is_identity(m: &[f64; 9]) -> bool {
    const I: [f64; 9] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    m.iter().zip(I).all(|(a, b)| (a - b).abs() < 1e-9)
}

/// The filter chain for one layer, from its input pad to `[l{i}]`.
pub fn layer_chain(l: &RenderLayer, input: usize, index: usize) -> String {
    let mut f: Vec<String> = vec!["format=rgba".into()];
    let c = l.crop;
    if c.left > 0.0 || c.top > 0.0 || c.right > 0.0 || c.bottom > 0.0 {
        f.push(format!(
            "crop=w=iw*{}:h=ih*{}:x=iw*{}:y=ih*{}:exact=1",
            n(1.0 - c.left - c.right),
            n(1.0 - c.top - c.bottom),
            n(c.left),
            n(c.top)
        ));
    }
    if l.flip_h {
        f.push("hflip".into());
    }
    if l.flip_v {
        f.push("vflip".into());
    }
    let lw = l.width.round().max(1.0) as u32;
    let lh = l.height.round().max(1.0) as u32;
    f.push(format!("scale={lw}:{lh}:flags=bilinear+accurate_rnd+full_chroma_int"));

    // Colour stage 1: per channel clamp((v·gain − 0.5)·k + 0.5 + b).
    let col = &l.color;
    let stage1 = col.gain.iter().any(|g| (g - 1.0).abs() > 1e-9) || (col.contrast - 1.0).abs() > 1e-9 || col.brightness.abs() > 1e-9;
    if stage1 {
        let e = |g: f64| format!("clip(((val/255*{}-0.5)*{}+0.5+{})*255\\,0\\,255)", n(g), n(col.contrast), n(col.brightness));
        f.push(format!("lutrgb=r='{}':g='{}':b='{}'", e(col.gain[0]), e(col.gain[1]), e(col.gain[2])));
    }
    // Colour stage 2: 3×3 matrix (saturation, grayscale, sepia).
    if !is_identity(&col.matrix) {
        let m = col.matrix;
        f.push(format!(
            "colorchannelmixer=rr={}:rg={}:rb={}:gr={}:gg={}:gb={}:br={}:bg={}:bb={}",
            n(m[0]),
            n(m[1]),
            n(m[2]),
            n(m[3]),
            n(m[4]),
            n(m[5]),
            n(m[6]),
            n(m[7]),
            n(m[8])
        ));
    }
    if l.sharpen > 0.0 {
        let centre = (KERNEL_SCALE * (1.0 + 4.0 * l.sharpen)).round() as i64;
        let edge = (KERNEL_SCALE * l.sharpen).round() as i64;
        let k = format!("0 -{edge} 0 -{edge} {centre} -{edge} 0 -{edge} 0");
        let rdiv = n(1.0 / KERNEL_SCALE);
        f.push(format!(
            "convolution=0m='{k}':1m='{k}':2m='{k}':3m='0 0 0 0 1 0 0 0 0':0rdiv={rdiv}:1rdiv={rdiv}:2rdiv={rdiv}:3rdiv=1"
        ));
    }
    if l.blur > 0.0 {
        f.push(format!("gblur=sigma={}:steps=4", n(l.blur)));
    }
    if let Some(geq) = geq_expr(l) {
        f.push(geq);
    }
    if l.rotation.rem_euclid(360.0).abs() > 1e-9 {
        let rad = n(l.rotation.to_radians());
        f.push(format!("rotate=a={rad}:ow='rotw({rad})':oh='roth({rad})':c=none:bilinear=1"));
    }
    if l.opacity < 1.0 {
        f.push(format!("colorchannelmixer=aa={}", n(l.opacity)));
    }
    format!("[{input}:v]{}[l{index}]", f.join(","))
}

/// Glitch (band shift + colour split), vignette and wipe mask as one geq pass,
/// with the same pixel-centre maths as the composite shader.
fn geq_expr(l: &RenderLayer) -> Option<String> {
    let v = l.visible;
    let masked = v.x0 > 0.0 || v.y0 > 0.0 || v.x1 < 1.0 || v.y1 < 1.0;
    let vig = l.vignette.amount > 0.0;
    if l.glitch.is_none() && !vig && !masked {
        return None;
    }
    // Horizontal offset in pixels for this row's band, plus the channel split.
    let shift = l.glitch.as_ref().map(|g| {
        let mut s = String::from("0");
        for (i, b) in g.bands.iter().enumerate() {
            if b.abs() > 1e-9 {
                let _ = write!(s, "+{}*eq(floor((Y+0.5)/H*12)\\,{i})", n(*b));
            }
        }
        (s, g.split)
    });
    let sample = |ch: &str, split: f64| -> String {
        match &shift {
            None => format!("{ch}(X\\,Y)"),
            Some((s, sp)) => {
                let x = format!("(X+({s}+{})*W)", n(split * sp));
                format!("if(between({x}\\,-0.5\\,W-0.5)\\,{ch}({x}\\,Y)\\,0)")
            }
        }
    };
    let vignette = if vig {
        let size = l.vignette.size;
        format!(
            "*(1-{}*pow(clip((hypot(((X+0.5)/W-0.5)*2\\,((Y+0.5)/H-0.5)*2)/sqrt(2)-{})/{}\\,0\\,1)\\,2))",
            n(l.vignette.amount),
            n(size),
            n((1.0 - size).max(0.001))
        )
    } else {
        String::new()
    };
    let mask = if masked {
        format!(
            "*between((X+0.5)/W\\,{}\\,{})*between((Y+0.5)/H\\,{}\\,{})",
            n(v.x0),
            n(v.x1),
            n(v.y0),
            n(v.y1)
        )
    } else {
        String::new()
    };
    let alpha = if shift.is_some() {
        format!("max({}\\,max({}\\,{}))", sample("alpha", 0.0), sample("alpha", 1.0), sample("alpha", -1.0))
    } else {
        "alpha(X\\,Y)".into()
    };
    Some(format!(
        "geq=r='{}{vignette}':g='{}{vignette}':b='{}{vignette}':a='{alpha}{mask}'",
        sample("r", 1.0),
        sample("g", 0.0),
        sample("b", -1.0),
    ))
}

/// An asset's original file, and its frame rate when it is a video.
pub struct Original {
    pub path: PathBuf,
    pub frame_rate: Option<f64>,
}

/// Resolves an asset id to its original file.
pub trait MediaResolver {
    fn original(&self, asset_id: i64) -> AppResult<Original>;
}

/// Seek target that makes FFmpeg output the frame *showing* at `time` (as a
/// player does), not the first frame at or after it: the start of the frame
/// containing `time`, minus a quarter frame for timestamp rounding.
pub fn seek_time(time: f64, frame_rate: Option<f64>) -> f64 {
    match frame_rate {
        Some(fps) if fps.is_finite() && fps > 0.0 => {
            let frame = (time * fps + 1e-6).floor();
            (frame / fps - 0.25 / fps).max(0.0)
        }
        _ => time,
    }
}

/// FFmpeg arguments that render `req` into `out` (PNG). Rasters are written
/// into `temp_dir`; their paths are returned so the caller can delete them.
pub fn build_args(
    req: &RenderFrameRequest,
    media: &dyn MediaResolver,
    temp_dir: &Path,
    out: &Path,
) -> AppResult<(Vec<OsString>, Vec<PathBuf>)> {
    req.validate()?;
    let mut args: Vec<OsString> = ["-hide_banner", "-nostdin", "-loglevel", "error", "-y"].iter().map(OsString::from).collect();
    // Input 0: the black canvas.
    args.extend(["-f", "lavfi", "-i"].map(OsString::from));
    args.push(format!("color=c=black:s={}x{}:d=1:r=1", req.width, req.height).into());
    let mut temps = Vec::new();
    for (i, l) in req.layers.iter().enumerate() {
        match &l.source {
            RenderSource::Video { asset_id, time } => {
                let original = media.original(*asset_id)?;
                args.push("-ss".into());
                args.push(format!("{:.6}", seek_time(*time, original.frame_rate)).into());
                args.push("-i".into());
                args.push(original.path.into_os_string());
            }
            RenderSource::Image { asset_id } => {
                args.push("-i".into());
                args.push(media.original(*asset_id)?.path.into_os_string());
            }
            RenderSource::Raster { png } => {
                let path = temp_dir.join(format!("raster-{}-{i}.png", std::process::id()));
                std::fs::write(&path, png)?;
                args.push("-i".into());
                args.push(path.clone().into_os_string());
                temps.push(path);
            }
        }
    }
    let mut graph = String::from("[0:v]format=rgba[base0]");
    for (i, l) in req.layers.iter().enumerate() {
        graph.push(';');
        graph.push_str(&layer_chain(l, i + 1, i));
        let _ = write!(
            graph,
            ";[base{i}][l{i}]overlay=x='{}-overlay_w/2':y='{}-overlay_h/2':format=rgb:eof_action=pass[base{}]",
            n(l.cx),
            n(l.cy),
            i + 1
        );
    }
    let _ = write!(graph, ";[base{}]format=rgb24[out]", req.layers.len());
    args.push("-filter_complex".into());
    args.push(graph.into());
    for a in ["-map", "[out]", "-frames:v", "1", "-c:v", "png", "-f", "image2"] {
        args.push(a.into());
    }
    args.push(out.as_os_str().to_owned());
    Ok((args, temps))
}

/// Renders the frame and returns the PNG bytes.
pub fn render_frame(req: &RenderFrameRequest, media: &dyn MediaResolver, temp_dir: &Path) -> AppResult<Vec<u8>> {
    std::fs::create_dir_all(temp_dir)?;
    let out = temp_dir.join(format!("frame-{}-{}.png", std::process::id(), unique()));
    let (args, temps) = build_args(req, media, temp_dir, &out)?;
    let result = process::run(FFMPEG, &args, TIMEOUT);
    for t in temps {
        let _ = std::fs::remove_file(t);
    }
    let output = result?;
    if !output.success {
        let _ = std::fs::remove_file(&out);
        return Err(AppError::Internal(format!("render failed: {}", output.error_summary())));
    }
    let bytes = std::fs::read(&out);
    let _ = std::fs::remove_file(&out);
    Ok(bytes?)
}

fn unique() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::render::{ColorOps, Crop, Glitch, Rect01, Vignette};

    struct Files(PathBuf);
    impl MediaResolver for Files {
        fn original(&self, _: i64) -> AppResult<Original> {
            Ok(Original { path: self.0.clone(), frame_rate: None })
        }
    }

    fn layer(source: RenderSource) -> RenderLayer {
        RenderLayer {
            source,
            crop: Crop { left: 0.0, top: 0.0, right: 0.0, bottom: 0.0 },
            flip_h: false,
            flip_v: false,
            cx: 32.0,
            cy: 16.0,
            width: 64.0,
            height: 32.0,
            rotation: 0.0,
            opacity: 1.0,
            color: ColorOps { gain: [1.0; 3], contrast: 1.0, brightness: 0.0, matrix: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0] },
            sharpen: 0.0,
            blur: 0.0,
            vignette: Vignette { amount: 0.0, size: 1.0 },
            glitch: None,
            visible: Rect01 { x0: 0.0, y0: 0.0, x1: 1.0, y1: 1.0 },
        }
    }

    #[test]
    fn seeks_to_the_start_of_the_showing_frame() {
        // 30 fps: t = 3.0167 s is inside frame 90 (3.000-3.033).
        assert!((seek_time(3.0167, Some(30.0)) - (3.0 - 0.25 / 30.0)).abs() < 1e-9);
        // Exactly on a frame boundary: that frame.
        assert!((seek_time(3.0, Some(30.0)) - (3.0 - 0.25 / 30.0)).abs() < 1e-9);
        assert_eq!(seek_time(0.01, Some(30.0)), 0.0);
        assert_eq!(seek_time(1.5, None), 1.5);
    }

    #[test]
    fn numbers_never_use_exponents() {
        assert_eq!(n(1e-9), "0");
        assert_eq!(n(-0.0000001), "0");
        assert_eq!(n(0.25), "0.25");
        assert_eq!(n(1e7), "10000000");
    }

    #[test]
    fn plain_layer_is_crop_free_and_unfiltered() {
        let c = layer_chain(&layer(RenderSource::Image { asset_id: 1 }), 1, 0);
        assert_eq!(c, "[1:v]format=rgba,scale=64:32:flags=bilinear+accurate_rnd+full_chroma_int[l0]");
    }

    #[test]
    fn every_stage_appears_in_preview_order() {
        let mut l = layer(RenderSource::Image { asset_id: 1 });
        l.crop.left = 0.25;
        l.flip_h = true;
        l.color.brightness = 0.1;
        l.color.matrix[1] = 0.5;
        l.sharpen = 0.5;
        l.blur = 2.0;
        l.vignette = Vignette { amount: 0.5, size: 0.3 };
        l.glitch = Some(Glitch { bands: vec![0.0; 12], split: 0.01 });
        l.rotation = 30.0;
        l.opacity = 0.5;
        let c = layer_chain(&l, 1, 0);
        let order = ["crop=", "hflip", "scale=", "lutrgb=", "colorchannelmixer=rr", "convolution=", "gblur=", "geq=", "rotate=", "colorchannelmixer=aa"];
        let pos: Vec<usize> = order.iter().map(|s| c.find(s).unwrap_or_else(|| panic!("{s} missing in {c}"))).collect();
        assert!(pos.windows(2).all(|w| w[0] < w[1]), "{c}");
        assert!(c.contains("0 -500 0 -500 3000 -500 0 -500 0"));
    }

    #[test]
    fn rejects_bad_requests() {
        let mut req = RenderFrameRequest { width: 64, height: 32, layers: vec![layer(RenderSource::Image { asset_id: 1 })] };
        assert!(req.validate().is_ok());
        req.layers[0].opacity = f64::NAN;
        assert!(req.validate().is_err());
        req.layers[0].opacity = 1.0;
        req.layers[0].source = RenderSource::Raster { png: b"not a png".to_vec() };
        assert!(req.validate().is_err());
        req.width = 1;
        assert!(req.validate().is_err());
    }

    /// Renders a solid colour through FFmpeg and checks the pixel against the
    /// reference colour maths (src/render/color.ts). Skipped without FFmpeg.
    #[test]
    fn colour_pipeline_matches_reference_maths() {
        if process::run(FFMPEG, &["-version".into()], Duration::from_secs(10)).is_err() {
            eprintln!("ffmpeg not found; skipping");
            return;
        }
        let dir = std::env::temp_dir().join(format!("clipforge-render-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("solid.png");
        let gen: Vec<OsString> = ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0x6699cc:s=64x32:d=1", "-frames:v", "1"]
            .iter()
            .map(OsString::from)
            .chain([src.clone().into_os_string()])
            .collect();
        assert!(process::run(FFMPEG, &gen, Duration::from_secs(30)).unwrap().success);

        let mut l = layer(RenderSource::Image { asset_id: 1 });
        l.color = ColorOps {
            gain: [1.2, 1.0, 0.8],
            contrast: 1.3,
            brightness: 0.05,
            // Rec. 709 saturation 0.5.
            matrix: [0.6063, 0.3576, 0.0361, 0.1063, 0.8576, 0.0361, 0.1063, 0.3576, 0.5361],
        };
        let req = RenderFrameRequest { width: 64, height: 32, layers: vec![l.clone()] };
        let png = render_frame(&req, &Files(src), &dir).unwrap();
        let out = dir.join("out.png");
        std::fs::write(&out, &png).unwrap();
        // Decode the centre pixel with FFmpeg as raw RGB.
        let dec: Vec<OsString> = ["-hide_banner", "-loglevel", "error", "-i"]
            .iter()
            .map(OsString::from)
            .chain([out.into_os_string()])
            .chain(["-vf", "crop=1:1:32:16", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"].iter().map(OsString::from))
            .collect();
        let raw = process::run(FFMPEG, &dec, Duration::from_secs(30)).unwrap().stdout;
        let _ = std::fs::remove_dir_all(&dir);

        let input = [0x66 as f64 / 255.0, 0x99 as f64 / 255.0, 0xcc as f64 / 255.0];
        let s1: Vec<f64> = (0..3).map(|i| (((input[i] * l.color.gain[i]) - 0.5) * 1.3 + 0.5 + 0.05).clamp(0.0, 1.0)).collect();
        let m = l.color.matrix;
        let expect: Vec<f64> =
            (0..3).map(|r| ((m[r * 3] * s1[0] + m[r * 3 + 1] * s1[1] + m[r * 3 + 2] * s1[2]).clamp(0.0, 1.0) * 255.0).round()).collect();
        for i in 0..3 {
            assert!((raw[i] as f64 - expect[i]).abs() <= 2.0, "channel {i}: got {raw:?}, expected {expect:?}");
        }
    }
}
