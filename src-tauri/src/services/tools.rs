use std::process::{Command, Stdio};

use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    available: bool,
    /// First line of `<tool> -version`, e.g. "ffmpeg version 7.1 ...".
    version: Option<String>,
}

/// Checks whether an external CLI tool (ffmpeg / ffprobe) can be launched.
/// Only fixed, compile-time tool names are passed in: no user input reaches here.
pub fn probe_tool(name: &'static str) -> ToolStatus {
    let mut cmd = Command::new(name);
    cmd.arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: don't flash a console window.
        cmd.creation_flags(0x0800_0000);
    }

    match cmd.output() {
        Ok(out) if out.status.success() => {
            let version = String::from_utf8_lossy(&out.stdout)
                .lines()
                .next()
                .map(|l| l.trim().to_string());
            ToolStatus { available: true, version }
        }
        _ => ToolStatus { available: false, version: None },
    }
}
