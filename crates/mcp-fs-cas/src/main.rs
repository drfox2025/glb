//! `mcp-fs-cas` — Persistent Multi-Threaded NTFS Workspace Manifest Scanner & CAS Stager
//! Replaces sequential pure-JS `scanWorkspaceManifestAsync` (`fsp.readdir` + `fsp.stat` +
//! `createReadStream` + `fsp.copyFile`) with buffered Win32 `FindFirstFileExW` (`LARGE_FETCH`),
//! inline zero-thread memo resolution, hardware CNG SHA-256 (`bcrypt.dll`), Win32 `CopyFileW`
//! kernel-cache CAS staging, and a persistent `(path, size, ftLastWriteTime_100ns) -> sha256` memo table.

mod json;
mod win32;

use std::collections::HashMap;
use std::env;
use std::fs::{self, File};
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::process;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::thread;
use std::time::{Duration, Instant};

const VERSION: &str = "1.4.0";
const MAX_CAS_FILE_BYTES: u64 = 256 * 1024 * 1024;
const DEFAULT_SINGLE_HASH_CAP: u64 = 16 * 1024 * 1024;
const DEFAULT_CAS_COPY_CAP: u64 = 16 * 1024 * 1024;
const MAX_MEMO_ENTRIES: usize = 120_000;

fn is_skipped_dir(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | "node_modules"
            | ".agents"
            | ".bridge"
            | ".sessions"
            | ".worktrees"
            | "worktrees"
            | "ComputerMCP-Portable"
            | "__pycache__"
            | ".pytest_cache"
            | "Transfers"
            | "logs"
            | "qwen_studio_outputs"
            | "gemini_cloud_images"
            | "dist"
            | "target"
    )
}

fn is_sqlite_filename(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let base = lower
        .strip_suffix("-wal")
        .or_else(|| lower.strip_suffix("-shm"))
        .or_else(|| lower.strip_suffix("-journal"))
        .unwrap_or(&lower);
    base.ends_with(".sqlite") || base.ends_with(".sqlite3") || base.ends_with(".db")
}

#[derive(Clone)]
struct MemoEntry {
    size: u64,
    write_ticks_100ns: u64,
    sha256: String,
}

struct MissWorkItem {
    rel: String,
    abs: PathBuf,
    size: u64,
    write_ticks_100ns: u64,
    mtime_ms: f64,
    need_cas: bool,
    known_sha: Option<String>,
}

struct ScannedItem {
    rel: String,
    sha256: String,
    size: u64,
    mtime_ms: f64,
    memo_update: Option<(String, MemoEntry)>,
}

struct ScanOptions {
    root: PathBuf,
    store_in_cas: bool,
    sqlite_only_cas: bool,
    max_files: usize,
    max_scan_ms: u64,
    max_single_file_hash_bytes: u64,
    max_cas_copy_bytes: u64,
}

struct CasShardBitset {
    bits: [AtomicU64; 4],
}

impl CasShardBitset {
    fn new() -> Self {
        Self {
            bits: [
                AtomicU64::new(0),
                AtomicU64::new(0),
                AtomicU64::new(0),
                AtomicU64::new(0),
            ],
        }
    }

    fn ensure_shard(&self, cas_base: &Path, shard_hex: &str, shard_byte: u8) {
        let word = (shard_byte >> 6) as usize;
        let mask = 1u64 << (shard_byte & 63);
        if (self.bits[word].load(Ordering::Acquire) & mask) != 0 {
            return;
        }
        let dir = cas_base.join(shard_hex);
        if fs::create_dir_all(&dir).is_ok() {
            self.bits[word].fetch_or(mask, Ordering::Release);
        }
    }
}

struct DaemonState {
    memo: HashMap<String, MemoEntry>,
    inline_hasher: win32::ThreadSha256Hasher,
    inline_scratch: Vec<u8>,
}

impl DaemonState {
    fn new() -> Self {
        Self {
            memo: HashMap::with_capacity(8192),
            inline_hasher: win32::ThreadSha256Hasher::new(),
            inline_scratch: vec![0u8; 65_536],
        }
    }
}

fn stage_file_copy_in_cas(
    cas_base: &Path,
    shards: &CasShardBitset,
    sha: &str,
    abs_src: &Path,
    tid: usize,
    seq: usize,
) {
    let shard = &sha[..2];
    if let Ok(b) = u8::from_str_radix(shard, 16) {
        shards.ensure_shard(cas_base, shard, b);
    }
    let shard_dir = cas_base.join(shard);
    let dest = shard_dir.join(sha);
    if win32::file_exists_fast(&dest) {
        return;
    }
    let tmp = shard_dir.join(format!("{}.{}.{}.{}.tmp", sha, process::id(), tid, seq));
    let _ = win32::copy_and_atomic_rename(abs_src, &tmp, &dest);
}

fn win32_open_path(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if s.len() >= 240 && !s.starts_with(r"\\?\") {
        PathBuf::from(format!(r"\\?\{}", s))
    } else {
        p.to_path_buf()
    }
}

fn process_miss_item(
    item: &MissWorkItem,
    cas_base: &Path,
    shards: &CasShardBitset,
    hasher: &mut win32::ThreadSha256Hasher,
    scratch: &mut [u8],
    tid: usize,
    seq: &mut usize,
) -> Option<ScannedItem> {
    if let Some(ref hit_sha) = item.known_sha {
        if item.need_cas {
            *seq += 1;
            stage_file_copy_in_cas(cas_base, shards, hit_sha, &item.abs, tid, *seq);
        }
        return Some(ScannedItem {
            rel: item.rel.clone(),
            sha256: hit_sha.clone(),
            size: item.size,
            mtime_ms: item.mtime_ms,
            memo_update: None,
        });
    }

    let f = File::open(win32_open_path(&item.abs)).ok()?;
    let digest = hasher.hash_reader(f, scratch).ok()?;
    let sha = win32::hex_encode_32(&digest);
    if item.need_cas {
        *seq += 1;
        stage_file_copy_in_cas(cas_base, shards, &sha, &item.abs, tid, *seq);
    }
    Some(ScannedItem {
        rel: item.rel.clone(),
        sha256: sha.clone(),
        size: item.size,
        mtime_ms: item.mtime_ms,
        memo_update: Some((
            item.abs.to_string_lossy().into_owned(),
            MemoEntry {
                size: item.size,
                write_ticks_100ns: item.write_ticks_100ns,
                sha256: sha,
            },
        )),
    })
}

fn execute_scan(opts: &ScanOptions, state: &mut DaemonState) -> (Vec<ScannedItem>, bool) {
    let started = Instant::now();
    let deadline = Duration::from_millis(opts.max_scan_ms.max(1));
    let cas_base = opts.root.join(".agents").join("cas");

    let mut ready_items: Vec<ScannedItem> = Vec::with_capacity(opts.max_files.min(4096));
    let mut misses: Vec<MissWorkItem> = Vec::new();
    let mut total_seen = 0usize;
    let mut truncated = false;

    // Phase 1: Zero-lstat NTFS directory sweep (`FindFirstFileExW` + `FIND_FIRST_EX_LARGE_FETCH`).
    let mut dir_stack: Vec<(String, PathBuf)> = Vec::with_capacity(128);
    dir_stack.push((String::new(), opts.root.clone()));

    while let Some((rel_dir, abs_dir)) = dir_stack.pop() {
        if total_seen >= opts.max_files || started.elapsed() > deadline {
            truncated = true;
            break;
        }
        let entries = win32::read_dir_ntfs_fast(&abs_dir);
        let mut subdirs_to_push: Vec<(String, PathBuf)> = Vec::new();

        for ent in entries {
            if total_seen >= opts.max_files || started.elapsed() > deadline {
                truncated = true;
                break;
            }
            if ent.is_reparse_point() || is_skipped_dir(&ent.name) {
                continue;
            }
            let rel = if rel_dir.is_empty() {
                ent.name.clone()
            } else {
                format!("{}/{}", rel_dir, ent.name)
            };
            let abs = abs_dir.join(&ent.name);

            if ent.is_dir() {
                subdirs_to_push.push((rel, abs));
            } else {
                if ent.size > MAX_CAS_FILE_BYTES {
                    continue;
                }
                total_seen += 1;
                let is_sqlite = is_sqlite_filename(&ent.name);
                let mtime_ms = ent.mtime_ms();
                let use_fast_fp = !is_sqlite && ent.size > opts.max_single_file_hash_bytes;

                if use_fast_fp {
                    ready_items.push(ScannedItem {
                        rel,
                        sha256: format!("stat:{}:{}", ent.size, mtime_ms.trunc() as i64),
                        size: ent.size,
                        mtime_ms,
                        memo_update: None,
                    });
                    continue;
                }

                let need_cas = if opts.sqlite_only_cas {
                    is_sqlite
                } else {
                    opts.store_in_cas && ent.size <= opts.max_cas_copy_bytes
                };

                let abs_str = abs.to_string_lossy();
                if let Some(m) = state.memo.get(abs_str.as_ref()) {
                    if m.size == ent.size && m.write_ticks_100ns == ent.write_ticks_100ns {
                        if !need_cas {
                            ready_items.push(ScannedItem {
                                rel,
                                sha256: m.sha256.clone(),
                                size: ent.size,
                                mtime_ms,
                                memo_update: None,
                            });
                            continue;
                        }
                        let cas_dest = cas_base.join(&m.sha256[..2]).join(&m.sha256);
                        if win32::file_exists_fast(&cas_dest) {
                            ready_items.push(ScannedItem {
                                rel,
                                sha256: m.sha256.clone(),
                                size: ent.size,
                                mtime_ms,
                                memo_update: None,
                            });
                            continue;
                        }
                        misses.push(MissWorkItem {
                            rel,
                            abs,
                            size: ent.size,
                            write_ticks_100ns: ent.write_ticks_100ns,
                            mtime_ms,
                            need_cas: true,
                            known_sha: Some(m.sha256.clone()),
                        });
                        continue;
                    }
                }

                misses.push(MissWorkItem {
                    rel,
                    abs,
                    size: ent.size,
                    write_ticks_100ns: ent.write_ticks_100ns,
                    mtime_ms,
                    need_cas,
                    known_sha: None,
                });
            }
        }
        for sub in subdirs_to_push.into_iter().rev() {
            dir_stack.push(sub);
        }
        if truncated {
            break;
        }
    }

    if misses.is_empty() {
        return (ready_items, truncated);
    }

    let shards = CasShardBitset::new();
    let miss_count = misses.len();

    if miss_count < 48 {
        let mut seq = 0usize;
        for (i, item) in misses.iter().enumerate() {
            if (i & 15) == 15 && started.elapsed() > deadline {
                truncated = true;
                break;
            }
            if let Some(mut res) = process_miss_item(
                item,
                &cas_base,
                &shards,
                &mut state.inline_hasher,
                &mut state.inline_scratch,
                0,
                &mut seq,
            ) {
                if let Some((k, v)) = res.memo_update.take() {
                    if state.memo.len() > MAX_MEMO_ENTRIES {
                        state.memo.clear();
                    }
                    state.memo.insert(k, v);
                }
                ready_items.push(res);
            }
        }
        return (ready_items, truncated);
    }

    let hw_threads = thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let any_cas_writes = misses.iter().any(|m| m.need_cas);
    let max_pool = if any_cas_writes { 6 } else { 8 };
    let worker_count = hw_threads.clamp(2, max_pool).min(miss_count / 16);

    let next_idx = AtomicUsize::new(0);
    let worker_truncated = AtomicBool::new(truncated);

    let per_thread_results: Vec<Vec<ScannedItem>> = thread::scope(|scope| {
        let mut handles = Vec::with_capacity(worker_count);
        for tid in 0..worker_count {
            let misses_ref = &misses;
            let shards_ref = &shards;
            let cas_base_ref = &cas_base;
            let idx_ref = &next_idx;
            let trunc_ref = &worker_truncated;

            handles.push(scope.spawn(move || {
                let mut hasher = win32::ThreadSha256Hasher::new();
                let mut scratch = [0u8; 65_536];
                let mut local_out: Vec<ScannedItem> = Vec::with_capacity((miss_count / worker_count) + 8);
                let mut seq = 0usize;

                loop {
                    let idx = idx_ref.fetch_add(1, Ordering::Relaxed);
                    if idx >= miss_count {
                        break;
                    }
                    if (idx & 15) == 15 && started.elapsed() > deadline {
                        trunc_ref.store(true, Ordering::Relaxed);
                        break;
                    }
                    if let Some(res) = process_miss_item(
                        &misses_ref[idx],
                        cas_base_ref,
                        shards_ref,
                        &mut hasher,
                        &mut scratch,
                        tid + 1,
                        &mut seq,
                    ) {
                        local_out.push(res);
                    }
                }
                local_out
            }));
        }
        handles.into_iter().filter_map(|h| h.join().ok()).collect()
    });

    if state.memo.len() > MAX_MEMO_ENTRIES {
        state.memo.clear();
    }
    for chunk in per_thread_results {
        for mut item in chunk {
            if let Some((k, v)) = item.memo_update.take() {
                state.memo.insert(k, v);
            }
            ready_items.push(item);
        }
    }
    (ready_items, worker_truncated.load(Ordering::Relaxed))
}

fn handle_request_line(line: &str, state: &mut DaemonState) -> String {
    let Some(req) = json::parse_json(line) else {
        return "{\"id\":0,\"ok\":false,\"error\":\"invalid_json\"}\n".to_string();
    };
    let id = req.get_u64("id").unwrap_or(0);
    let op = req.get_str("op").unwrap_or("scan");

    if op == "ping" {
        return format!("{{\"id\":{},\"ok\":true,\"version\":\"{}\"}}\n", id, VERSION);
    }
    if op == "reset_memo" {
        state.memo.clear();
        return format!("{{\"id\":{},\"ok\":true}}\n", id);
    }
    if op != "scan" {
        return format!("{{\"id\":{},\"ok\":false,\"error\":\"unknown_op\"}}\n", id);
    }

    let Some(root_str) = req.get_str("root") else {
        return format!("{{\"id\":{},\"ok\":false,\"error\":\"missing_root\"}}\n", id);
    };
    let root_path = PathBuf::from(root_str);
    if !root_path.is_dir() {
        return format!(
            "{{\"id\":{},\"ok\":true,\"truncated\":false,\"count\":0,\"entries\":[]}}\n",
            id
        );
    }

    let opts = ScanOptions {
        root: root_path,
        store_in_cas: req.get_bool("storeInCas").unwrap_or(false),
        sqlite_only_cas: req.get_bool("sqliteOnlyCas").unwrap_or(false),
        max_files: req.get_u64("maxFiles").unwrap_or(2000) as usize,
        max_scan_ms: req.get_u64("maxScanMs").unwrap_or(450),
        max_single_file_hash_bytes: req
            .get_u64("maxSingleFileHashBytes")
            .unwrap_or(DEFAULT_SINGLE_HASH_CAP),
        max_cas_copy_bytes: req
            .get_u64("maxCasCopyBytes")
            .unwrap_or(DEFAULT_CAS_COPY_CAP),
    };

    let (items, truncated) = execute_scan(&opts, state);

    let mut out = String::with_capacity(96 + items.len() * 112);
    use std::fmt::Write;
    for item in &items {
        let _ = writeln!(
            out,
            "@\t{}\t{}\t{}\t{}",
            item.rel, item.sha256, item.size, item.mtime_ms
        );
    }
    let _ = writeln!(
        out,
        "{{\"id\":{},\"ok\":true,\"truncated\":{},\"count\":{}}}",
        id,
        if truncated { "true" } else { "false" },
        items.len()
    );
    out
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.iter().any(|a| a == "--version" || a == "-v") {
        println!("mcp-fs-cas v{} (Rust Win32 Multi-Threaded NTFS CAS Engine)", VERSION);
        return;
    }

    let mut state = DaemonState::new();
    let stdin = io::stdin();
    let mut stdout = io::stdout();
    let mut reader = stdin.lock();
    let mut line = String::with_capacity(1024);

    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                if line.trim().is_empty() {
                    continue;
                }
                let resp = handle_request_line(&line, &mut state);
                if stdout.write_all(resp.as_bytes()).is_err() || stdout.flush().is_err() {
                    break;
                }
            }
            Err(_) => break,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cng_sha256_matches_fips_180_4_software_oracle() {
        let mut hasher = win32::ThreadSha256Hasher::new();
        for sample in [
            b"".as_slice(),
            b"abc".as_slice(),
            b"Computer MCP Stage 2 NTFS CAS Engine".as_slice(),
            &vec![0x5Au8; 300_000],
        ] {
            let hw = hasher.hash_bytes(sample);
            let sw = win32::software_sha256(sample);
            assert_eq!(hw, sw);
        }
        assert_eq!(
            win32::hex_encode_32(&hasher.hash_bytes(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn sqlite_filename_matcher_covers_wal_shm_journal() {
        assert!(is_sqlite_filename("app.sqlite"));
        assert!(is_sqlite_filename("APP.SQLITE3-WAL"));
        assert!(is_sqlite_filename("state.db-shm"));
        assert!(is_sqlite_filename("state.db-journal"));
        assert!(!is_sqlite_filename("app.sqlite.bak"));
        assert!(!is_sqlite_filename("index.mjs"));
    }

    #[test]
    fn scan_stages_cas_skips_ignored_dirs_and_hits_inline_warm_memo() {
        let tmp = env::temp_dir().join(format!("mcp_fs_cas_test_{}", process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(tmp.join("src")).unwrap();
        fs::create_dir_all(tmp.join("node_modules").join("pkg")).unwrap();
        fs::create_dir_all(tmp.join("db")).unwrap();

        fs::write(tmp.join("src").join("a.mjs"), b"export const a = 1;\n").unwrap();
        fs::write(tmp.join("node_modules").join("pkg").join("x.js"), b"skip").unwrap();
        fs::write(tmp.join("db").join("app.sqlite"), b"SQLITE_DATA").unwrap();

        let mut state = DaemonState::new();
        let req = format!(
            "{{\"id\":7,\"op\":\"scan\",\"root\":{},\"storeInCas\":true,\"sqliteOnlyCas\":false,\"maxFiles\":100,\"maxScanMs\":5000}}",
            {
                let mut s = String::new();
                json::push_json_str(&mut s, &tmp.to_string_lossy());
                s
            }
        );
        let resp_str = handle_request_line(&req, &mut state);
        let ctrl_line = resp_str.lines().last().expect("control json line");
        let parsed = json::parse_json(ctrl_line).expect("valid scan response");
        assert_eq!(parsed.get_bool("ok"), Some(true));
        assert_eq!(parsed.get_u64("count"), Some(2));
        assert_eq!(state.memo.len(), 2);

        let mut h = win32::ThreadSha256Hasher::new();
        let sha_a = win32::hex_encode_32(&h.hash_bytes(b"export const a = 1;\n"));
        assert!(tmp.join(".agents").join("cas").join(&sha_a[..2]).join(&sha_a).is_file());

        // Test sqliteOnlyCas: true only stages SQLite when CAS is wiped
        let _ = fs::remove_dir_all(tmp.join(".agents"));
        let req_sql = format!(
            "{{\"id\":8,\"op\":\"scan\",\"root\":{},\"storeInCas\":true,\"sqliteOnlyCas\":true,\"maxFiles\":100,\"maxScanMs\":5000}}",
            {
                let mut s = String::new();
                json::push_json_str(&mut s, &tmp.to_string_lossy());
                s
            }
        );
        let resp_sql = handle_request_line(&req_sql, &mut state);
        let ctrl_sql = resp_sql.lines().last().expect("control sql line");
        let parsed_sql = json::parse_json(ctrl_sql).unwrap();
        assert_eq!(parsed_sql.get_u64("count"), Some(2));
        assert!(!tmp.join(".agents").join("cas").join(&sha_a[..2]).join(&sha_a).is_file());
        let sha_sql = win32::hex_encode_32(&h.hash_bytes(b"SQLITE_DATA"));
        assert!(tmp.join(".agents").join("cas").join(&sha_sql[..2]).join(&sha_sql).is_file());

        let _ = fs::remove_dir_all(&tmp);
    }
}
