use std::path::Path;

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Video,
    Audio,
    Image,
}

impl MediaKind {
    pub fn as_str(self) -> &'static str {
        match self {
            MediaKind::Video => "video",
            MediaKind::Audio => "audio",
            MediaKind::Image => "image",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "video" => Some(MediaKind::Video),
            "audio" => Some(MediaKind::Audio),
            "image" => Some(MediaKind::Image),
            _ => None,
        }
    }

    /// The supported formats, decided by file extension (case-insensitive).
    pub fn from_path(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        match ext.as_str() {
            "mp4" | "mov" | "mkv" | "avi" | "webm" => Some(MediaKind::Video),
            "mp3" | "wav" | "aac" => Some(MediaKind::Audio),
            "png" | "jpg" | "jpeg" | "webp" => Some(MediaKind::Image),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaStatus {
    /// Queued or being probed / thumbnailed in the background.
    Processing,
    Ready,
    Error,
}

impl MediaStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            MediaStatus::Processing => "processing",
            MediaStatus::Ready => "ready",
            MediaStatus::Error => "error",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "ready" => MediaStatus::Ready,
            "error" => MediaStatus::Error,
            _ => MediaStatus::Processing,
        }
    }
}

/// State of an asset's preview proxy (a small, uniformly-encoded copy used
/// only for playback in the editor; exports always read the original).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ProxyStatus {
    /// Waiting in the proxy queue (or not started yet).
    Pending,
    Processing,
    Ready,
    Error,
}

impl ProxyStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            ProxyStatus::Pending => "pending",
            ProxyStatus::Processing => "processing",
            ProxyStatus::Ready => "ready",
            ProxyStatus::Error => "error",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "processing" => ProxyStatus::Processing,
            "ready" => ProxyStatus::Ready,
            "error" => ProxyStatus::Error,
            _ => ProxyStatus::Pending,
        }
    }
}

/// One imported file, as stored in the project database and sent to the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAsset {
    pub id: i64,
    pub project_id: i64,
    pub file_path: String,
    pub file_name: String,
    pub kind: MediaKind,
    pub status: MediaStatus,
    pub error: Option<String>,
    pub file_size: u64,
    pub duration_seconds: Option<f64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub frame_rate: Option<f64>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub audio_channels: Option<u32>,
    pub sample_rate: Option<u32>,
    pub thumbnail_path: Option<String>,
    pub imported_at: String,
    pub proxy_status: ProxyStatus,
    /// Playback proxy inside the app's proxies cache folder, once ready.
    pub proxy_path: Option<String>,
    pub proxy_error: Option<String>,
    /// Reversed playback copy (made on demand when a clip is reversed).
    pub reverse_status: ReverseStatus,
    pub reverse_path: Option<String>,
    /// Seconds: time in the reversed copy = reverse_span − time in the source.
    pub reverse_span: Option<f64>,
    pub reverse_error: Option<String>,
    /// True when the original file is no longer at `file_path`. Computed on read, not stored.
    pub missing: bool,
}

/// State of an asset's reversed proxy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReverseStatus {
    None,
    Pending,
    Processing,
    Ready,
    Error,
}

impl ReverseStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            ReverseStatus::None => "none",
            ReverseStatus::Pending => "pending",
            ReverseStatus::Processing => "processing",
            ReverseStatus::Ready => "ready",
            ReverseStatus::Error => "error",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "pending" => ReverseStatus::Pending,
            "processing" => ReverseStatus::Processing,
            "ready" => ReverseStatus::Ready,
            "error" => ReverseStatus::Error,
            _ => ReverseStatus::None,
        }
    }
}

/// Metadata extracted by FFprobe.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MediaMetadata {
    pub duration_seconds: Option<f64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub frame_rate: Option<f64>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub audio_channels: Option<u32>,
    pub sample_rate: Option<u32>,
    pub has_video: bool,
    pub has_audio: bool,
}

/// A file the import command refused before queueing it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RejectedFile {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    /// Newly created assets, all in `processing` state.
    pub queued: Vec<MediaAsset>,
    pub rejected: Vec<RejectedFile>,
}
