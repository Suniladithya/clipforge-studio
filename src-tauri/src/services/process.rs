//! Runs external tools (FFmpeg / FFprobe) safely: no console window, no shell,
//! stdout/stderr drained on their own threads (so a chatty tool can't deadlock
//! on a full pipe), and a hard timeout that kills hung processes.

use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use crate::error::{AppError, AppResult};

pub const FFPROBE: &str = "ffprobe";
pub const FFMPEG: &str = "ffmpeg";

pub struct ProcessOutput {
    pub success: bool,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl ProcessOutput {
    /// Last non-empty stderr line: FFmpeg's most useful error message.
    pub fn error_summary(&self) -> String {
        String::from_utf8_lossy(&self.stderr)
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .map(|l| l.trim().to_string())
            .unwrap_or_else(|| "unknown error".into())
    }
}

/// Upper bound on captured output; protects memory against runaway tools.
const MAX_CAPTURE: usize = 8 * 1024 * 1024;

/// How a child process is started.
#[derive(Default, Clone, Copy)]
pub struct SpawnOptions<'a> {
    /// Working directory (default: the app's).
    pub cwd: Option<&'a std::path::Path>,
    /// Below-normal CPU priority, for long renders: the editor stays responsive.
    pub low_priority: bool,
}

fn spawn(program: &str, args: &[OsString], opts: SpawnOptions) -> AppResult<Child> {
    // Always by full path (see services::tools): never Windows' own search order.
    let mut cmd = Command::new(super::tools::resolve(program));
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = opts.cwd {
        cmd.current_dir(dir);
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
        cmd.creation_flags(CREATE_NO_WINDOW | if opts.low_priority { BELOW_NORMAL_PRIORITY_CLASS } else { 0 });
    }
    #[cfg(not(windows))]
    let _ = opts.low_priority;

    cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            AppError::NotFound(format!(
                "{program} was not found. Install FFmpeg (for example: winget install Gyan.FFmpeg), then use \"Check again\" in the status bar."
            ))
        } else {
            AppError::Io(format!("could not start {program}: {e}"))
        }
    })
}

/// Reads a pipe to the end on its own thread, keeping at most MAX_CAPTURE
/// bytes. It keeps reading (and discarding) past the cap so the child never
/// blocks on a full pipe.
fn drain(pipe: Option<impl Read + Send + 'static>) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut kept = Vec::new();
        let Some(mut p) = pipe else { return kept };
        let mut chunk = [0u8; 16 * 1024];
        loop {
            match p.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let room = MAX_CAPTURE.saturating_sub(kept.len());
                    kept.extend_from_slice(&chunk[..n.min(room)]);
                }
            }
        }
        kept
    })
}

fn kill(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

pub fn run(program: &str, args: &[OsString], timeout: Duration) -> AppResult<ProcessOutput> {
    let mut child = spawn(program, args, SpawnOptions::default())?;
    let out_thread = drain(child.stdout.take());
    let err_thread = drain(child.stderr.take());

    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if started.elapsed() > timeout {
            kill(&mut child);
            return Err(AppError::Internal(format!("{program} timed out after {}s", timeout.as_secs())));
        }
        thread::sleep(Duration::from_millis(25));
    };

    Ok(ProcessOutput {
        success: status.success(),
        stdout: out_thread.join().unwrap_or_default(),
        stderr: err_thread.join().unwrap_or_default(),
    })
}

/// Message used when a job is cancelled through its flag.
pub const CANCELLED: &str = "cancelled";

/// Like `run`, but hands each stdout line to `on_line` as it arrives (used for
/// FFmpeg's `-progress pipe:1`) and kills the process as soon as `cancel` is set.
/// The returned output's `stdout` is empty (lines went to `on_line`).
pub fn run_streaming(
    program: &str,
    args: &[OsString],
    timeout: Duration,
    cancel: &AtomicBool,
    on_line: impl FnMut(&str),
) -> AppResult<ProcessOutput> {
    run_streaming_with(program, args, SpawnOptions::default(), timeout, cancel, on_line)
}

/// `run_streaming` with spawn options (working directory, priority).
pub fn run_streaming_with(
    program: &str,
    args: &[OsString],
    opts: SpawnOptions,
    timeout: Duration,
    cancel: &AtomicBool,
    mut on_line: impl FnMut(&str),
) -> AppResult<ProcessOutput> {
    let mut child = spawn(program, args, opts)?;
    let err_thread = drain(child.stderr.take());
    let (tx, rx) = mpsc::channel::<String>();
    let stdout = child.stdout.take();
    let out_thread = thread::spawn(move || {
        if let Some(out) = stdout {
            for line in BufReader::new(out).lines() {
                let Ok(line) = line else { break };
                if tx.send(line).is_err() {
                    break;
                }
            }
        }
    });

    let started = Instant::now();
    let status = loop {
        while let Ok(line) = rx.try_recv() {
            on_line(&line);
        }
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if cancel.load(Ordering::Relaxed) {
            kill(&mut child);
            return Err(AppError::Internal(CANCELLED.into()));
        }
        if started.elapsed() > timeout {
            kill(&mut child);
            return Err(AppError::Internal(format!("{program} timed out after {}s", timeout.as_secs())));
        }
        if let Ok(line) = rx.recv_timeout(Duration::from_millis(50)) {
            on_line(&line);
        }
    };
    let _ = out_thread.join();
    for line in rx.try_iter() {
        on_line(&line);
    }

    Ok(ProcessOutput {
        success: status.success(),
        stdout: Vec::new(),
        stderr: err_thread.join().unwrap_or_default(),
    })
}
