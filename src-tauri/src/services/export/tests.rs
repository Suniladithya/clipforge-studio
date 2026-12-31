use std::ffi::OsString;
use std::sync::mpsc;

use super::*;
use crate::models::export::{Crop, EncoderSpeed, ExportAudio, ExportLayer, ExportSource, Series, Visible, VideoEncoder};

struct Files(PathBuf, Option<f64>);
impl MediaResolver for Files {
    fn original(&self, _: i64) -> AppResult<Original> {
        Ok(Original { path: self.0.clone(), frame_rate: self.1 })
    }
}

fn c(v: f64) -> Series {
    Series::constant(0, v)
}

fn layer(source: ExportSource, count: i64, w: f64, h: f64) -> ExportLayer {
    ExportLayer {
        start: 0,
        count,
        source,
        crop: Crop { left: 0.0, top: 0.0, right: 0.0, bottom: 0.0 },
        flip_h: false,
        flip_v: false,
        cx: c(w / 2.0),
        cy: c(h / 2.0),
        width: c(w),
        height: c(h),
        rotation: c(0.0),
        opacity: c(1.0),
        gain: [c(1.0), c(1.0), c(1.0)],
        contrast: c(1.0),
        brightness: c(0.0),
        matrix: [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0].map(c).to_vec(),
        sharpen: c(0.0),
        blur: c(0.0),
        vignette_amount: c(0.0),
        vignette_size: c(1.0),
        glitch: c(0.0),
        visible: Visible { x0: c(0.0), y0: c(0.0), x1: c(1.0), y1: c(1.0) },
    }
}

fn plan(w: u32, h: u32, count: i64, layers: Vec<ExportLayer>) -> ExportPlan {
    ExportPlan { width: w, height: h, fps: 30, start: 0, count, layers, audio: vec![] }
}

fn have_ffmpeg() -> bool {
    process::run(FFMPEG, &["-version".into()], Duration::from_secs(10)).map(|o| o.success).unwrap_or(false)
}

fn ff(args: &[&str]) -> process::ProcessOutput {
    let a: Vec<OsString> = args.iter().map(OsString::from).collect();
    process::run(FFMPEG, &a, Duration::from_secs(120)).unwrap()
}

fn temp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("clipforge-export-test-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// Decodes a PNG to raw RGB24.
fn rgb(png: &[u8], dir: &Path) -> Vec<u8> {
    let p = dir.join("decode.png");
    std::fs::write(&p, png).unwrap();
    let out = ff(&["-hide_banner", "-loglevel", "error", "-i", p.to_str().unwrap(), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    out.stdout
}

#[test]
fn every_stage_appears_in_preview_order() {
    let dir = temp("order");
    let mut l = layer(ExportSource::Image { asset_id: 1 }, 10, 64.0, 32.0);
    l.crop.left = 0.25;
    l.flip_h = true;
    l.brightness = c(0.1);
    l.matrix[1] = c(0.5);
    l.sharpen = c(0.5);
    l.blur = c(2.0);
    l.vignette_amount = c(0.5);
    l.glitch = c(0.3);
    l.rotation = c(30.0);
    l.opacity = c(0.5);
    let p = plan(64, 32, 10, vec![l]);
    let out = dir.join("x.png");
    graph::build(&p, &Files("in.png".into(), None), &dir, "t", (0, 10), Output::Png { frame: 9, path: &out }).unwrap();
    let g = std::fs::read_to_string(dir.join("t-graph.txt")).unwrap();
    let order = ["crop=", "hflip", "scale=", "loop=", "lutrgb@", "colorchannelmixer@", "convolution@", "gblur@", "geq=", "rotate=", "overlay="];
    let pos: Vec<usize> = order.iter().map(|s| g.find(s).unwrap_or_else(|| panic!("{s} missing in {g}"))).collect();
    assert!(pos.windows(2).all(|w| w[0] < w[1]), "{g}");
    assert!(g.contains("0 -500 0 -500 3000 -500 0 -500 0"));
    assert!(g.contains("aa=0.5"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn animated_values_become_commands_and_expressions() {
    let dir = temp("anim");
    let mut l = layer(ExportSource::Image { asset_id: 1 }, 30, 64.0, 32.0);
    l.opacity = Series { f: vec![0, 29], v: vec![0.0, 1.0] };
    l.cx = Series { f: vec![0, 29], v: vec![0.0, 64.0] };
    l.blur = Series { f: vec![10, 20], v: vec![0.0, 4.0] };
    let p = plan(64, 32, 30, vec![l]);
    let out = dir.join("x.png");
    graph::build(&p, &Files("in.png".into(), None), &dir, "t", (0, 30), Output::Png { frame: 29, path: &out }).unwrap();
    let g = std::fs::read_to_string(dir.join("t-graph.txt")).unwrap();
    let cmds = std::fs::read_to_string(dir.join("t-c0.cmd")).unwrap();
    assert!(g.contains("sendcmd=f=t-c0.cmd"), "{g}");
    assert!(cmds.contains("colorchannelmixer@m0 aa "), "{cmds}");
    assert!(cmds.contains("gblur@b0 sigma "), "{cmds}");
    // Blur only runs where it is non-zero.
    assert!(g.contains("enable='between(t\\,0.35"), "{g}");
    // The position is an expression of the frame time.
    assert!(g.contains("overlay=x='floor((0+(clip((t*30)"), "{g}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn rejects_bad_plans() {
    let mut p = plan(64, 32, 10, vec![layer(ExportSource::Image { asset_id: 1 }, 10, 64.0, 32.0)]);
    assert!(p.validate().is_ok());
    p.layers[0].opacity = c(f64::NAN);
    assert!(p.validate().is_err());
    p.layers[0].opacity = c(1.0);
    p.layers[0].count = 11; // past the end
    assert!(p.validate().is_err());
    p.layers[0].count = 10;
    p.layers[0].source = ExportSource::Raster { images: vec!["aGVsbG8=".into()], changes: vec![] };
    assert!(p.validate().is_err());
    p.layers[0].source = ExportSource::Image { asset_id: 1 };
    p.layers[0].cx = Series { f: vec![3, 2], v: vec![0.0, 1.0] }; // frames must increase
    assert!(p.validate().is_err());
    p.layers[0].cx = c(1.0);
    p.fps = 29;
    assert!(p.validate().is_err());
}

#[test]
fn segments_limit_open_inputs() {
    let layers: Vec<ExportLayer> = (0..40)
        .map(|i| {
            let mut l = layer(ExportSource::Image { asset_id: 1 }, 10, 8.0, 8.0);
            l.start = i * 10;
            l
        })
        .collect();
    let mut p = plan(8, 8, 400, layers);
    assert_eq!(graph::segments(&p), vec![(0, 160), (160, 320), (320, 400)]);
    p.layers.truncate(3);
    p.count = 30;
    assert_eq!(graph::segments(&p), vec![(0, 30)]);
}

/// A solid colour through the whole layer pipeline matches the reference
/// colour maths (src/render/color.ts) within 2/255.
#[test]
fn colour_pipeline_matches_reference_maths() {
    if !have_ffmpeg() {
        return;
    }
    let dir = temp("colour");
    let src = dir.join("solid.png");
    assert!(ff(&["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0x6699cc:s=64x32:d=1", "-frames:v", "1", src.to_str().unwrap()]).success);
    let mut l = layer(ExportSource::Image { asset_id: 1 }, 3, 64.0, 32.0);
    let gain = [1.2, 1.0, 0.8];
    l.gain = gain.map(c);
    l.contrast = c(1.3);
    l.brightness = c(0.05);
    let m = [0.6063, 0.3576, 0.0361, 0.1063, 0.8576, 0.0361, 0.1063, 0.3576, 0.5361];
    l.matrix = m.map(c).to_vec();
    let png = render_png(&plan(64, 32, 3, vec![l]), 2, &Files(src, None), &dir).unwrap();
    let px = rgb(&png, &dir);
    let i = (16 * 64 + 32) * 3;
    let input = [0x66 as f64 / 255.0, 0x99 as f64 / 255.0, 0xcc as f64 / 255.0];
    let s1: Vec<f64> = (0..3).map(|k| (((input[k] * gain[k]) - 0.5) * 1.3 + 0.5 + 0.05).clamp(0.0, 1.0)).collect();
    for r in 0..3 {
        let e = ((m[r * 3] * s1[0] + m[r * 3 + 1] * s1[1] + m[r * 3 + 2] * s1[2]).clamp(0.0, 1.0) * 255.0).round();
        assert!((px[i + r] as f64 - e).abs() <= 2.0, "channel {r}: {} vs {e}", px[i + r]);
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// A layer that changes size is warped by `perspective` instead of placed by
/// `overlay`. At the same size, both placements must give the same picture.
#[test]
fn warped_and_fixed_placement_agree() {
    if !have_ffmpeg() {
        return;
    }
    let dir = temp("warp");
    let src = dir.join("pattern.png");
    assert!(ff(&["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=160x90:d=1", "-frames:v", "1", src.to_str().unwrap()]).success);
    let media = Files(src, None);
    let mut l = layer(ExportSource::Image { asset_id: 1 }, 5, 96.0, 54.0);
    l.cx = c(70.0);
    l.cy = c(40.0);
    l.rotation = c(20.0);
    let fixed = rgb(&render_png(&plan(160, 90, 5, vec![l.clone()]), 4, &media, &dir).unwrap(), &dir);
    // Same size at frame 4, larger before it: forces the warp path.
    l.width = Series { f: vec![0, 4], v: vec![150.0, 96.0] };
    l.height = Series { f: vec![0, 4], v: vec![84.375, 54.0] };
    let warped = rgb(&render_png(&plan(160, 90, 5, vec![l]), 4, &media, &dir).unwrap(), &dir);
    assert_eq!(fixed.len(), warped.len());
    let mean = fixed.iter().zip(&warped).map(|(a, b)| (*a as f64 - *b as f64).abs()).sum::<f64>() / fixed.len() as f64;
    // Both are bilinear resamplings of the same picture; they differ only by
    // rounding and the working-size resample.
    assert!(mean < 6.0, "mean difference {mean}");
    let _ = std::fs::remove_dir_all(&dir);
}

/// Video timing: with a speed change, each output frame shows the source frame
/// that contains the requested source time (the preview's rule).
#[test]
fn video_frames_follow_the_speed_curve() {
    if !have_ffmpeg() {
        return;
    }
    let dir = temp("timing");
    let src = dir.join("frames.mkv");
    // Frame k of a 25 fps source has grey level 4k.
    assert!(ff(&[
        "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=32x32:r=25:d=2.4,format=gray,geq=lum='N*4'", "-c:v", "ffv1", src.to_str().unwrap()
    ])
    .success);
    let media = Files(src, Some(25.0));
    // 30 fps output: speed 1 for 10 frames, then 2.5×; times at frame middles.
    let mut knots = Vec::new();
    let mut s = 0.2 + 0.5 / 30.0;
    for x in 0..=30 {
        knots.push(s);
        s += if x < 10 { 1.0 / 30.0 } else { 2.5 / 30.0 };
    }
    let time = expr::compress(&knots, 0, 1e-9);
    assert_eq!(time.f.len(), 3);
    let l = layer(ExportSource::Video { asset_id: 1, time, reversed: false }, 30, 32.0, 32.0);
    let p = plan(32, 32, 30, vec![l]);
    for x in [0i64, 5, 9, 10, 11, 17, 29] {
        let px = rgb(&render_png(&p, x, &media, &dir).unwrap(), &dir);
        let got = (px[(16 * 32 + 16) * 3] as f64 / 4.0).round() as i64;
        let want = (knots[x as usize] * 25.0 + 1e-9).floor() as i64;
        assert!((got - want).abs() == 0, "output frame {x}: source frame {got}, expected {want}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// A reversed clip renders source frames backwards: the exporter reverses
/// the needed range first and mirrors the source-time series into it.
#[test]
fn reversed_clips_show_source_frames_backwards() {
    if !have_ffmpeg() {
        return;
    }
    let dir = temp("reversed");
    let src = dir.join("ramp.mkv");
    assert!(ff(&[
        "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=32x32:r=25:d=2.4,format=gray,geq=lum='N*4'", "-c:v", "ffv1", src.to_str().unwrap()
    ])
    .success);
    let media = Files(src, Some(25.0));
    // 30 fps output at 1.5× backwards from source 2.2 s; times at frame middles.
    let knots: Vec<f64> = (0..=30).map(|x| 2.2 - (x as f64 + 0.5) * 1.5 / 30.0).collect();
    let time = expr::compress(&knots, 0, 1e-9);
    let l = layer(ExportSource::Video { asset_id: 1, time, reversed: true }, 30, 32.0, 32.0);
    let p = plan(32, 32, 30, vec![l]);
    for x in [0i64, 7, 19, 29] {
        let px = rgb(&render_png(&p, x, &media, &dir).unwrap(), &dir);
        let got = (px[(16 * 32 + 16) * 3] as f64 / 4.0).round() as i64;
        let want = (knots[x as usize] * 25.0).floor() as i64;
        assert!((got - want).abs() <= 1, "output frame {x}: source frame {got}, expected {want}");
    }
    let _ = std::fs::remove_dir_all(&dir);
}

struct Events(Mutex<mpsc::Sender<(Option<ExportProgress>, Option<ExportFinished>)>>);
impl ExportNotifier for Events {
    fn progress(&self, p: &ExportProgress) {
        let _ = self.0.lock().unwrap().send((Some(p.clone()), None));
    }
    fn finished(&self, f: &ExportFinished) {
        let _ = self.0.lock().unwrap().send((None, Some(f.clone())));
    }
}

fn settings() -> ExportSettings {
    ExportSettings { video_bitrate: 1000, audio_bitrate: 128, sample_rate: 48_000, channels: 2, encoder: VideoEncoder::X264, speed: EncoderSpeed::Fast }
}

/// A whole export: two segments, a moving layer and a tone; the MP4 has the
/// exact frame count, H.264 + AAC, and the tone where it was placed.
#[test]
fn exports_an_mp4_with_video_and_audio() {
    if !have_ffmpeg() {
        return;
    }
    let dir = temp("mp4");
    let src = dir.join("clip.mkv");
    assert!(ff(&[
        "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=64x36:r=30:d=3", "-f", "lavfi", "-i", "sine=f=440:r=48000:d=3", "-c:v", "ffv1", "-c:a", "pcm_s16le", "-ac", "1", src.to_str().unwrap()
    ])
    .success);
    let media = Files(src, Some(30.0));
    let time = Series { f: vec![0, 60], v: vec![0.5 / 30.0, 2.0 + 0.5 / 30.0] };
    let mut l = layer(ExportSource::Video { asset_id: 1, time, reversed: false }, 60, 64.0, 36.0);
    l.cx = Series { f: vec![0, 59], v: vec![0.0, 64.0] };
    let audio = ExportAudio { start: 30, count: 30, asset_id: 1, channels: 1, time: Series { f: vec![30, 60], v: vec![0.0, 1.0] }, gain: c(0.5), reversed: false };
    let mut p = plan(64, 36, 60, vec![l]);
    p.audio.push(audio);
    let (tx, rx) = mpsc::channel();
    let svc = Arc::new(ExportService::new(dir.join("scratch"), Arc::new(Events(Mutex::new(tx)))));
    let dest = dir.join("out.mp4");
    svc.start(p, settings(), dest.clone(), Box::new(media)).unwrap();
    let mut progressed = false;
    let finished = loop {
        let (p, f) = rx.recv_timeout(Duration::from_secs(120)).expect("export timed out");
        progressed |= p.is_some_and(|p| p.progress > 0.0);
        if let Some(f) = f {
            break f;
        }
    };
    assert_eq!(finished.status, "done", "{:?}", finished.error);
    assert!(progressed);
    assert!(!dir.join("out.part.mp4").exists());
    let probe = process::run(
        "ffprobe",
        &["-v", "error", "-count_frames", "-show_entries", "stream=codec_name,nb_read_frames,width,height,r_frame_rate", "-of", "csv=p=0", dest.to_str().unwrap()].map(OsString::from),
        Duration::from_secs(30),
    )
    .unwrap();
    let info = String::from_utf8_lossy(&probe.stdout);
    assert!(info.contains("h264,64,36,30/1,60"), "{info}");
    assert!(info.contains("aac"), "{info}");
    // Silence for the first second, the tone (gain 0.5) in the second.
    let pcm = ff(&["-hide_banner", "-loglevel", "error", "-i", dest.to_str().unwrap(), "-f", "f32le", "-"]).stdout;
    // Left channel of the stereo mix (the mono source plays on both sides).
    let s: Vec<f32> = pcm.chunks_exact(8).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let rms = |a: usize, b: usize| (s[a..b].iter().map(|x| x * x).sum::<f32>() / (b - a) as f32).sqrt();
    assert!(rms(1000, 44_000) < 0.001, "silence {}", rms(1000, 44_000));
    let tone = rms(52_000, 92_000);
    // FFmpeg's sine source has amplitude 1/8: RMS = 0.125 × gain 0.5 / √2.
    assert!((tone - 0.125 * 0.5 / 2f32.sqrt()).abs() < 0.003, "tone rms {tone}");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn cancelling_leaves_nothing_behind() {
    if !have_ffmpeg() {
        return;
    }
    let dir = temp("cancel");
    let src = dir.join("clip.mkv");
    assert!(ff(&["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=20", "-c:v", "ffv1", src.to_str().unwrap()]).success);
    let time = Series { f: vec![0, 600], v: vec![0.0, 20.0] };
    let mut l = layer(ExportSource::Video { asset_id: 1, time, reversed: false }, 600, 640.0, 360.0);
    l.blur = c(20.0);
    let p = ExportPlan { width: 640, height: 360, fps: 30, start: 0, count: 600, layers: vec![l], audio: vec![] };
    let (tx, rx) = mpsc::channel();
    let svc = Arc::new(ExportService::new(dir.join("scratch"), Arc::new(Events(Mutex::new(tx)))));
    let dest = dir.join("out.mp4");
    let id = svc.start(p.clone(), settings(), dest.clone(), Box::new(Files(src.clone(), Some(30.0)))).unwrap();
    // A second export is refused while one runs.
    assert!(svc.start(p.clone(), settings(), dest.clone(), Box::new(Files(src.clone(), Some(30.0)))).is_err());
    loop {
        let (p, _) = rx.recv_timeout(Duration::from_secs(60)).unwrap();
        if p.is_some_and(|p| p.frame > 0) {
            break;
        }
    }
    assert!(svc.cancel(id));
    let finished = loop {
        if let (_, Some(f)) = rx.recv_timeout(Duration::from_secs(60)).unwrap() {
            break f;
        }
    };
    assert_eq!(finished.status, "cancelled");
    assert!(!dest.exists() && !dir.join("out.part.mp4").exists());
    assert!(std::fs::read_dir(dir.join("scratch")).map(|d| d.count() == 0).unwrap_or(true));

    // Quitting mid-export: shutdown() returns only once the job has stopped and cleaned up.
    let id = svc.start(p.clone(), settings(), dest.clone(), Box::new(Files(src.clone(), Some(30.0)))).unwrap();
    while !matches!(rx.recv_timeout(Duration::from_secs(60)).unwrap(), (Some(p), _) if p.job_id == id && p.frame > 0) {}
    svc.shutdown(Duration::from_secs(10));
    assert!(!dest.exists() && !dir.join("out.part.mp4").exists());
    assert!(svc.start(p, settings(), dest.clone(), Box::new(Files(src, Some(30.0)))).is_ok(), "the job slot is free again");
    svc.shutdown(Duration::from_secs(10));
    let _ = std::fs::remove_dir_all(&dir);
}
