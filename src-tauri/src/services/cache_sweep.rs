//! Startup cleanup of the app's own cache folders.
//!
//! Thumbnails, proxies, reversed copies and waveforms are regenerable, and
//! files that no media asset refers to any more are just wasted disk space.
//! They pile up from work folders left behind when the app is killed during a
//! reversal or export, from temporary files, and from assets whose rows are
//! gone. Once per launch, on a background thread, this removes them.
//!
//! Safety rules:
//! - only direct children of the given cache folders are considered;
//! - symbolic links and junctions are never followed or removed;
//! - only entries last modified before this launch are touched, so nothing a
//!   job started since launch is writing can be deleted.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::db::Db;
use crate::error::AppResult;

/// What the sweep removed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct SweepReport {
    pub entries: usize,
    pub bytes: u64,
}

/// Folders to clean, with how to tell whether an entry is still in use.
pub struct CacheDirs {
    /// Hold files named by `media_assets` paths (thumbnails, proxies, reversed copies).
    pub referenced: Vec<PathBuf>,
    /// `{asset id}-…` files, kept while that asset exists.
    pub waveforms: PathBuf,
    /// Per-job scratch folders, never needed after the launch that made them.
    pub scratch: Vec<PathBuf>,
}

fn key(p: &Path) -> String {
    p.to_string_lossy().replace('/', "\\").to_lowercase()
}

/// Paths of generated files the database refers to, and the asset ids.
fn in_use(db: &Db) -> AppResult<(HashSet<String>, HashSet<i64>)> {
    let conn = db.conn()?;
    let mut stmt = conn.prepare("SELECT id, thumbnail_path, proxy_path, reverse_path FROM media_assets")?;
    let mut paths = HashSet::new();
    let mut ids = HashSet::new();
    let rows = stmt.query_map([], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?))
    })?;
    for row in rows {
        let (id, a, b, c) = row?;
        ids.insert(id);
        for p in [a, b, c].into_iter().flatten() {
            paths.insert(key(Path::new(&p)));
        }
    }
    Ok((paths, ids))
}

fn size_of(path: &Path) -> u64 {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => std::fs::read_dir(path)
            .map(|it| it.flatten().map(|e| size_of(&e.path())).sum())
            .unwrap_or(0),
        Ok(m) => m.len(),
        Err(_) => 0,
    }
}

/// Removes one stale entry (file or plain folder). Links are skipped.
fn remove(path: &Path, before: SystemTime, report: &mut SweepReport) {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return };
    if meta.file_type().is_symlink() {
        return;
    }
    if meta.modified().map(|m| m >= before).unwrap_or(true) {
        return; // made during this launch: may still be in use
    }
    let bytes = size_of(path);
    let removed = if meta.is_dir() { std::fs::remove_dir_all(path) } else { std::fs::remove_file(path) };
    if removed.is_ok() {
        report.entries += 1;
        report.bytes += bytes;
    }
}

fn children(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir).map(|it| it.flatten().map(|e| e.path()).collect()).unwrap_or_default()
}

/// Cleans the cache folders. `before` is the launch time.
pub fn sweep(db: &Db, dirs: &CacheDirs, before: SystemTime) -> AppResult<SweepReport> {
    let (paths, ids) = in_use(db)?;
    let mut report = SweepReport::default();
    for dir in &dirs.referenced {
        for entry in children(dir) {
            if !paths.contains(&key(&entry)) {
                remove(&entry, before, &mut report);
            }
        }
    }
    for entry in children(&dirs.waveforms) {
        let id = entry
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.split('-').next())
            .and_then(|n| n.parse::<i64>().ok());
        if !id.is_some_and(|id| ids.contains(&id)) {
            remove(&entry, before, &mut report);
        }
    }
    for dir in &dirs.scratch {
        for entry in children(dir) {
            remove(&entry, before, &mut report);
        }
    }
    Ok(report)
}

/// Runs [`sweep`] on a low-priority background thread and logs the result.
pub fn sweep_in_background(db: Db, dirs: CacheDirs) {
    let before = SystemTime::now();
    let _ = std::thread::Builder::new().name("cache-sweep".into()).spawn(move || match sweep(&db, &dirs, before) {
        Ok(r) if r.entries > 0 => eprintln!("[cache] removed {} unused item(s), {:.1} MB", r.entries, r.bytes as f64 / 1e6),
        Ok(_) => {}
        Err(e) => eprintln!("[cache] cleanup skipped: {e}"),
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;

    #[test]
    fn removes_only_unreferenced_entries_from_before_launch() {
        let root = std::env::temp_dir().join(format!("cf-sweep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (proxies, waves, export) = (root.join("proxies"), root.join("waveforms"), root.join("export"));
        for d in [&proxies, &waves, &export] {
            std::fs::create_dir_all(d).unwrap();
        }
        let db = Db::open(&root.join("t.db")).unwrap();
        let kept = proxies.join("1-100.mp4");
        std::fs::write(&kept, b"proxy").unwrap();
        {
            let c = db.conn().unwrap();
            c.execute(
                "INSERT INTO media_assets (id, project_id, kind, file_path, file_name, file_size, status, proxy_status, proxy_path)
                 VALUES (1, 1, 'video', 'C:\\a.mp4', 'a.mp4', 1, 'ready', 'ready', ?1)",
                [kept.to_string_lossy().to_uppercase()],
            )
            .unwrap();
        }
        let orphan = proxies.join("9-100.mp4");
        std::fs::write(&orphan, b"old").unwrap();
        std::fs::create_dir_all(proxies.join("rev-9-1")).unwrap();
        std::fs::write(proxies.join("rev-9-1").join("chunk.mkv"), b"12345").unwrap();
        std::fs::write(waves.join("1-10-20.peaks"), b"keep").unwrap();
        std::fs::write(waves.join("7-10-20.peaks"), b"gone").unwrap();
        std::fs::create_dir_all(export.join("job-3")).unwrap();

        let launch = SystemTime::now() + std::time::Duration::from_secs(5);
        // Anything newer than the launch is left alone.
        let early = sweep(&db, &dirs(&proxies, &waves, &export), SystemTime::UNIX_EPOCH).unwrap();
        assert_eq!(early, SweepReport::default());

        let r = sweep(&db, &dirs(&proxies, &waves, &export), launch).unwrap();
        assert_eq!(r.entries, 4, "{r:?}");
        assert!(kept.is_file() && waves.join("1-10-20.peaks").is_file());
        assert!(!orphan.exists() && !proxies.join("rev-9-1").exists() && !waves.join("7-10-20.peaks").exists());
        assert!(!export.join("job-3").exists());
        assert_eq!(r.bytes, 3 + 5 + 4);
        drop(db);
        let _ = std::fs::remove_dir_all(&root);
    }

    fn dirs(proxies: &Path, waves: &Path, export: &Path) -> CacheDirs {
        CacheDirs { referenced: vec![proxies.to_path_buf()], waveforms: waves.to_path_buf(), scratch: vec![export.to_path_buf()] }
    }
}
