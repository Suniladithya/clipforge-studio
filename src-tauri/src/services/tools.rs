//! Finds FFmpeg and FFprobe, and reports whether they work.
//!
//! Search order (the first existing file wins):
//! 1. bundled with the app: `<resources>/ffmpeg/<tool>.exe` (installer builds made with
//!    `scripts/bundle-ffmpeg.ps1`);
//! 2. portable: an `ffmpeg` folder next to the app's executable;
//! 3. every folder on PATH;
//! 4. common install places: winget (links and Gyan.FFmpeg package folders),
//!    Chocolatey, Scoop, `C:\ffmpeg\bin`, `Program Files\ffmpeg\bin`.
//!
//! Tools are always started by full path, so Windows' own search (which
//! also looks in the current folder) is never used to pick a binary.
//! [`refresh`] searches again, so FFmpeg installed while the app is running
//! is picked up without a restart.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{OnceLock, RwLock};

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolSource {
    Bundled,
    Portable,
    Path,
    Installed,
    NotFound,
}

#[derive(Debug, Clone)]
struct Located {
    path: PathBuf,
    source: ToolSource,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    available: bool,
    /// First line of `<tool> -version`, e.g. "ffmpeg version 7.1 ...".
    version: Option<String>,
    /// Where it was found.
    source: ToolSource,
    path: Option<String>,
}

const TOOLS: [&str; 2] = ["ffmpeg", "ffprobe"];

static RESOURCE_DIR: OnceLock<Option<PathBuf>> = OnceLock::new();
static FOUND: RwLock<Vec<(&'static str, Located)>> = RwLock::new(Vec::new());

/// Called once at startup with the app's resource folder (where bundled tools live).
pub fn init(resource_dir: Option<PathBuf>) {
    let _ = RESOURCE_DIR.set(resource_dir.map(plain_path));
    refresh();
}

/// Searches for the tools again.
pub fn refresh() {
    let found = TOOLS.iter().map(|&name| (name, locate(name, RESOURCE_DIR.get().cloned().flatten().as_deref()))).collect();
    if let Ok(mut f) = FOUND.write() {
        *f = found;
    }
}

/// What to start for `name` ("ffmpeg" / "ffprobe"): the found file, or the bare
/// name when nothing was found (starting it then fails with "not found").
pub fn resolve(name: &str) -> PathBuf {
    if let Ok(f) = FOUND.read() {
        if let Some((_, l)) = f.iter().find(|(n, _)| *n == name) {
            return l.path.clone();
        }
    }
    // Not initialised (unit tests): search now.
    locate(name, None).path
}

/// `\\?\C:\...` -> `C:\...` (Windows' extended-length prefix, which
/// resource paths carry, reads badly in messages). UNC paths are kept.
fn plain_path(p: PathBuf) -> PathBuf {
    match p.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(rest) if !rest.starts_with("UNC") => PathBuf::from(rest),
        _ => p,
    }
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

fn env_dir(var: &str) -> Option<PathBuf> {
    std::env::var_os(var).map(PathBuf::from).filter(|p| p.is_absolute())
}

/// Install places of the usual Windows package managers and manual installs.
fn installed_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(local) = env_dir("LOCALAPPDATA") {
        let winget = local.join("Microsoft").join("WinGet");
        dirs.push(winget.join("Links"));
        // winget's Gyan.FFmpeg packages: Packages\Gyan.FFmpeg*\<build>\bin
        if let Ok(pkgs) = std::fs::read_dir(winget.join("Packages")) {
            for pkg in pkgs.flatten().filter(|p| p.file_name().to_string_lossy().starts_with("Gyan.FFmpeg")) {
                if let Ok(builds) = std::fs::read_dir(pkg.path()) {
                    dirs.extend(builds.flatten().map(|b| b.path().join("bin")));
                }
            }
        }
    }
    if let Some(pd) = env_dir("ProgramData") {
        dirs.push(pd.join("chocolatey").join("bin"));
    }
    if let Some(home) = env_dir("USERPROFILE") {
        dirs.push(home.join("scoop").join("shims"));
    }
    if let Some(pf) = env_dir("ProgramFiles") {
        dirs.push(pf.join("ffmpeg").join("bin"));
    }
    dirs.push(PathBuf::from(r"C:\ffmpeg\bin"));
    dirs
}

fn locate(name: &str, resource_dir: Option<&Path>) -> Located {
    let file = exe(name);
    let mut candidates: Vec<(PathBuf, ToolSource)> = Vec::new();
    if let Some(res) = resource_dir {
        candidates.push((res.join("ffmpeg").join(&file), ToolSource::Bundled));
    }
    if let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) {
        candidates.push((dir.join("ffmpeg").join(&file), ToolSource::Portable));
    }
    if let Some(path) = std::env::var_os("PATH") {
        candidates.extend(std::env::split_paths(&path).filter(|d| d.is_absolute()).map(|d| (d.join(&file), ToolSource::Path)));
    }
    candidates.extend(installed_dirs().into_iter().map(|d| (d.join(&file), ToolSource::Installed)));
    candidates
        .into_iter()
        .find(|(p, _)| p.is_file())
        .map(|(path, source)| Located { path, source })
        .unwrap_or_else(|| Located { path: PathBuf::from(name), source: ToolSource::NotFound })
}

/// Checks whether a tool can be started and reports its version and location.
/// Only fixed, compile-time tool names are passed in: no user input reaches here.
pub fn probe_tool(name: &'static str) -> ToolStatus {
    let located = FOUND
        .read()
        .ok()
        .and_then(|f| f.iter().find(|(n, _)| *n == name).map(|(_, l)| l.clone()))
        .unwrap_or_else(|| locate(name, None));
    let mut cmd = Command::new(&located.path);
    cmd.arg("-version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: don't flash a console window.
        cmd.creation_flags(0x0800_0000);
    }

    let path = (located.source != ToolSource::NotFound).then(|| located.path.to_string_lossy().into_owned());
    match cmd.output() {
        Ok(out) if out.status.success() => {
            let version = String::from_utf8_lossy(&out.stdout).lines().next().map(|l| l.trim().to_string());
            ToolStatus { available: true, version, source: located.source, path }
        }
        _ => ToolStatus { available: false, version: None, source: located.source, path },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_copy_wins_and_missing_tools_fall_back_to_the_name() {
        let dir = std::env::temp_dir().join(format!("cf-tools-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("ffmpeg")).unwrap();
        std::fs::write(dir.join("ffmpeg").join(exe("ffprobe")), b"").unwrap();
        let l = locate("ffprobe", Some(&dir));
        assert_eq!(l.source, ToolSource::Bundled);
        assert_eq!(l.path, dir.join("ffmpeg").join(exe("ffprobe")));
        assert_eq!(plain_path(PathBuf::from(r"\\?\C:\Apps\x")), PathBuf::from(r"C:\Apps\x"));
        assert_eq!(plain_path(PathBuf::from(r"\\?\UNC\srv\x")), PathBuf::from(r"\\?\UNC\srv\x"));
        let none = locate("clipforge-no-such-tool", Some(&dir));
        assert_eq!((none.source, none.path), (ToolSource::NotFound, PathBuf::from("clipforge-no-such-tool")));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
