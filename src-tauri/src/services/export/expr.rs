//! FFmpeg expression builders for time series.
//!
//! A series becomes a balanced tree of `if(lt(x, knot), left, right)` with a
//! straight line in each leaf, so a curve with k knots costs O(log k)
//! comparisons per evaluation. Commas are written raw; `esc` escapes them for
//! use inside a filter graph.

use crate::models::export::Series;

/// Plain decimal with up to 9 fractional digits, never exponent notation.
pub fn num(v: f64) -> String {
    let s = format!("{v:.9}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" || s.is_empty() { "0".into() } else { s.into() }
}

/// Escapes commas for a filter-graph option value (inside quotes).
pub fn esc(expr: &str) -> String {
    expr.replace(',', "\\,")
}

fn tree(lo: usize, hi: usize, x: &str, split: &impl Fn(usize) -> f64, leaf: &impl Fn(usize) -> String) -> String {
    if hi - lo == 1 {
        return leaf(lo);
    }
    let mid = (lo + hi) / 2;
    format!("if(lt({x},{}),{},{})", num(split(mid)), tree(lo, mid, x, split, leaf), tree(mid, hi, x, split, leaf))
}

/// The series as an expression of `x` (frames): linear between knots, holding
/// outside them.
pub fn pwl(s: &Series, x: &str) -> String {
    if s.is_constant() {
        return num(s.v[0]);
    }
    let (f, v) = (&s.f, &s.v);
    let leaf = |i: usize| {
        let (f0, f1) = (f[i] as f64, f[i + 1] as f64);
        let slope = (v[i + 1] - v[i]) / (f1 - f0);
        if slope.abs() < 1e-15 {
            num(v[i])
        } else {
            format!("({}+(clip({x},{},{})-{})*{})", num(v[i]), num(f0), num(f1), num(f0), num(slope))
        }
    };
    tree(0, f.len() - 1, x, &|i| f[i] as f64, &leaf)
}

/// The inverse of a non-decreasing series: the (fractional) frame at which it
/// reaches the value `y`, extrapolated linearly beyond the ends. Flat stretches
/// (a clip held on its last frame) map to where they begin.
pub fn inverse(s: &Series, y: &str) -> String {
    let mut fv: Vec<(f64, f64)> = Vec::with_capacity(s.f.len());
    for (&f, &v) in s.f.iter().zip(&s.v) {
        if fv.last().is_none_or(|&(_, last)| v > last + 1e-12) {
            fv.push((f as f64, v));
        }
    }
    if fv.len() == 1 {
        // A frozen picture: everything up to the value shows from the first
        // frame on; anything later maps far beyond.
        let (f0, v0) = fv[0];
        return format!("({}+({y}-{})*1000000)", num(f0), num(v0));
    }
    let leaf = |i: usize| {
        let ((f0, v0), (f1, v1)) = (fv[i], fv[i + 1]);
        format!("({}+({y}-{})*{})", num(f0), num(v0), num((f1 - f0) / (v1 - v0)))
    };
    tree(0, fv.len() - 1, y, &|i| fv[i].1, &leaf)
}

/// Compresses per-frame samples (`values[i]` at frame `start + i`) into a
/// series with every sample within `tol` (same algorithm as the UI's
/// src/render/series.ts).
pub fn compress(values: &[f64], start: i64, tol: f64) -> Series {
    let n = values.len();
    let mut f = vec![start];
    let mut v = vec![values[0]];
    let (mut a, mut av) = (0usize, values[0]);
    let (mut lo, mut hi) = (f64::NEG_INFINITY, f64::INFINITY);
    for (i, &x) in values.iter().enumerate().skip(1) {
        let d = (i - a) as f64;
        let (nlo, nhi) = (lo.max((x - tol - av) / d), hi.min((x + tol - av) / d));
        if nlo <= nhi {
            (lo, hi) = (nlo, nhi);
            continue;
        }
        let end = i - 1;
        let ev = av + (lo + hi) / 2.0 * (end - a) as f64;
        f.push(start + end as i64);
        v.push(ev);
        (a, av) = (end, ev);
        let d2 = (i - a) as f64;
        (lo, hi) = ((x - tol - av) / d2, (x + tol - av) / d2);
    }
    if n - 1 != a {
        f.push(start + (n - 1) as i64);
        v.push(av + (lo + hi) / 2.0 * (n - 1 - a) as f64);
    }
    if v.iter().all(|x| (x - v[0]).abs() <= tol) {
        return Series::constant(start, v[0]);
    }
    Series { f, v }
}

/// `between(t, a, b)` ranges (seconds) covering the frames in `[from, to)`
/// where `active(frame)` holds; None when it never does.
pub fn enable_ranges(from: i64, to: i64, fps: u32, active: impl Fn(i64) -> bool) -> Option<String> {
    let mut parts = Vec::new();
    let mut run: Option<i64> = None;
    for x in from..=to {
        let on = x < to && active(x);
        match (on, run) {
            (true, None) => run = Some(x),
            (false, Some(a)) => {
                let f = fps as f64;
                parts.push(format!("between(t,{},{})", num((a as f64 - 0.5) / f), num((x as f64 - 0.5) / f)));
                run = None;
            }
            _ => {}
        }
    }
    if parts.is_empty() { None } else { Some(parts.join("+")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Minimal evaluator for the expressions built here: if/lt/clip, + - * /, parentheses.
    fn eval(e: &str, x: f64) -> f64 {
        fn parse(s: &[u8], i: &mut usize, x: f64) -> f64 {
            let mut v = term(s, i, x);
            while *i < s.len() && (s[*i] == b'+' || s[*i] == b'-') {
                let op = s[*i];
                *i += 1;
                let r = term(s, i, x);
                v = if op == b'+' { v + r } else { v - r };
            }
            v
        }
        fn term(s: &[u8], i: &mut usize, x: f64) -> f64 {
            let mut v = atom(s, i, x);
            while *i < s.len() && (s[*i] == b'*' || s[*i] == b'/') {
                let op = s[*i];
                *i += 1;
                let r = atom(s, i, x);
                v = if op == b'*' { v * r } else { v / r };
            }
            v
        }
        fn args(s: &[u8], i: &mut usize, x: f64) -> Vec<f64> {
            *i += 1; // (
            let mut out = vec![parse(s, i, x)];
            while s[*i] == b',' {
                *i += 1;
                out.push(parse(s, i, x));
            }
            *i += 1; // )
            out
        }
        fn atom(s: &[u8], i: &mut usize, x: f64) -> f64 {
            if s[*i] == b'(' {
                *i += 1;
                let v = parse(s, i, x);
                *i += 1;
                return v;
            }
            if s[*i] == b'-' {
                *i += 1;
                return -atom(s, i, x);
            }
            let st = *i;
            while *i < s.len() && (s[*i].is_ascii_alphanumeric() || s[*i] == b'.') {
                *i += 1;
            }
            let word = std::str::from_utf8(&s[st..*i]).unwrap();
            match word {
                "x" => x,
                "if" => {
                    let a = args(s, i, x);
                    if a[0] != 0.0 { a[1] } else { a[2] }
                }
                "lt" => {
                    let a = args(s, i, x);
                    if a[0] < a[1] { 1.0 } else { 0.0 }
                }
                "clip" => {
                    let a = args(s, i, x);
                    a[0].clamp(a[1], a[2])
                }
                w => w.parse().unwrap(),
            }
        }
        let mut i = 0;
        parse(e.as_bytes(), &mut i, x)
    }

    #[test]
    fn pwl_matches_the_series_everywhere() {
        let s = Series { f: vec![0, 10, 13, 40, 41], v: vec![1.0, 3.0, -2.0, -2.0, 7.5] };
        let e = pwl(&s, "x");
        for k in -5..50 {
            let x = k as f64 * 0.97;
            assert!((eval(&e, x) - s.at(x)).abs() < 1e-6, "x={x}: {} vs {}", eval(&e, x), s.at(x));
        }
        assert_eq!(pwl(&Series::constant(4, 0.25), "x"), "0.25");
    }

    #[test]
    fn inverse_inverts_and_extrapolates() {
        // Speed 2 for 10 frames, then 0.5.
        let s = Series { f: vec![0, 10, 20], v: vec![1.0, 1.0 + 20.0 / 30.0, 1.0 + 20.0 / 30.0 + 5.0 / 30.0] };
        let e = inverse(&s, "x");
        for k in 0..=20 {
            let y = s.at(k as f64);
            assert!((eval(&e, y) - k as f64).abs() < 1e-6);
        }
        assert!((eval(&e, 0.9) - (-1.5)).abs() < 1e-6); // before: slope of the first segment
        // Held tail: the flat part maps to where it starts.
        let held = Series { f: vec![0, 5, 9], v: vec![2.0, 3.0, 3.0] };
        assert!((eval(&inverse(&held, "x"), 3.0) - 5.0).abs() < 1e-9);
    }

    #[test]
    fn compress_keeps_lines_and_curves() {
        let line: Vec<f64> = (0..1000).map(|i| 0.5 + i as f64 * 0.04).collect();
        let s = compress(&line, 100, 1e-7);
        assert_eq!(s.f, vec![100, 1099]);
        let flat = compress(&[2.0; 50], 7, 1e-6);
        assert_eq!((flat.f, flat.v), (vec![7], vec![2.0]));
        let curve: Vec<f64> = (0..300).map(|i| (i as f64 / 40.0).sin() * 100.0).collect();
        let s = compress(&curve, 0, 0.5);
        assert!(s.f.len() < 80, "{} knots", s.f.len());
        for (i, c) in curve.iter().enumerate() {
            assert!((s.at(i as f64) - c).abs() <= 0.500001);
        }
    }

    #[test]
    fn enable_ranges_cover_active_frames() {
        assert_eq!(enable_ranges(0, 10, 10, |_| false), None);
        assert_eq!(enable_ranges(0, 10, 10, |x| (2..4).contains(&x) || x == 9).unwrap(), "between(t,0.15,0.35)+between(t,0.85,0.95)");
    }

    #[test]
    fn numbers_never_use_exponents() {
        assert_eq!(num(1e-12), "0");
        assert_eq!(num(-0.0), "0");
        assert_eq!(num(1234567.5), "1234567.5");
        assert_eq!(num(0.000001234), "0.000001234");
    }
}
