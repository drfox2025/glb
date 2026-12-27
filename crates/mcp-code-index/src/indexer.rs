//! Incremental In-Memory Workspace Indexer:
//! - mtime_100ns + size delta updates via Win32 FindFirstFileExW (0 file reads on warm unchanged hits)
//! - Multi-threaded parallel parsing on cold indexing (>=16 dirty files), zero-thread inline updates on warm edits
//! - O(1) Hash-Indexed Polyglot Symbol Definition Resolver (up to 10,000 files)
//! - Inverted Okapi BM25 + Exact-Symbol/Phrase-Boosted Code Search
//! - Generation-Cached 12-Iteration PageRank Repo Map

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::fs;
use std::path::Path;
use std::sync::Mutex;
use std::thread;

use crate::json::push_json_str;
use crate::parser::{
    compute_symbol_span, format_file_outline, parse_source_file, tokenize_query_terms, ParsedSource,
};
use crate::win32::{normalize_source_ext, walk_workspace_sources, SourceFileStat};

const MAX_INDEXED_FILES: usize = 10_000;
const MAX_CACHED_WORKSPACES: usize = 8;

struct IndexedFile {
    ext: String,
    size: u64,
    mtime_100ns: u64,
    parsed: ParsedSource,
}

#[derive(Clone)]
struct RankedRepoEntry {
    path: String,
    lines: usize,
    rank_score: f64,
    importers_count: usize,
    imports_count: usize,
    exported_symbols: Vec<String>,
    top_level_symbols: Vec<String>,
}

struct WorkspaceIndex {
    generation: u64,
    last_used_seq: u64,
    files: HashMap<String, IndexedFile>,
    sorted_paths: Vec<String>,
    symbol_by_name: HashMap<String, Vec<(String, usize, u8)>>,
    inverted_bm25: HashMap<String, HashMap<String, u32>>,
    total_tokens_sum: u64,
    cached_repo_map: Option<(u64, Vec<RankedRepoEntry>, usize)>,
}

impl WorkspaceIndex {
    fn new() -> Self {
        Self {
            generation: 0,
            last_used_seq: 0,
            files: HashMap::new(),
            sorted_paths: Vec::new(),
            symbol_by_name: HashMap::new(),
            inverted_bm25: HashMap::new(),
            total_tokens_sum: 0,
            cached_repo_map: None,
        }
    }

    fn remove_file_locked(&mut self, rel_path: &str) {
        if let Some(old) = self.files.remove(rel_path) {
            self.total_tokens_sum = self.total_tokens_sum.saturating_sub(old.parsed.total_tokens as u64);
            for (tok, _) in &old.parsed.token_freqs {
                let mut drop_tok = false;
                if let Some(postings) = self.inverted_bm25.get_mut(tok) {
                    postings.remove(rel_path);
                    drop_tok = postings.is_empty();
                }
                if drop_tok {
                    self.inverted_bm25.remove(tok);
                }
            }
            for sym in &old.parsed.symbols {
                let mut drop_sym = false;
                if let Some(locs) = self.symbol_by_name.get_mut(&sym.name) {
                    locs.retain(|(p, _, _)| p != rel_path);
                    drop_sym = locs.is_empty();
                }
                if drop_sym {
                    self.symbol_by_name.remove(&sym.name);
                }
            }
        }
    }

    fn insert_file_locked(&mut self, rel_path: String, ext: String, size: u64, mtime_100ns: u64, parsed: ParsedSource) {
        self.total_tokens_sum += parsed.total_tokens as u64;
        for (tok, tf) in &parsed.token_freqs {
            self.inverted_bm25
                .entry(tok.clone())
                .or_default()
                .insert(rel_path.clone(), *tf);
        }
        for (idx, sym) in parsed.symbols.iter().enumerate() {
            let locs = self.symbol_by_name.entry(sym.name.clone()).or_default();
            locs.push((rel_path.clone(), idx, sym.priority));
        }
        self.files.insert(
            rel_path,
            IndexedFile {
                ext,
                size,
                mtime_100ns,
                parsed,
            },
        );
    }
}

pub struct IndexServer {
    seq: u64,
    workspaces: HashMap<String, WorkspaceIndex>,
}

impl IndexServer {
    pub fn new() -> Self {
        Self {
            seq: 0,
            workspaces: HashMap::new(),
        }
    }

    pub fn reset(&mut self) {
        self.workspaces.clear();
    }

    fn canonical_key(root: &Path) -> String {
        let resolved = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
        resolved.to_string_lossy().to_ascii_lowercase()
    }

    fn sync_workspace(&mut self, root: &Path) -> &mut WorkspaceIndex {
        self.seq += 1;
        let key = Self::canonical_key(root);
        if !self.workspaces.contains_key(&key) && self.workspaces.len() >= MAX_CACHED_WORKSPACES {
            if let Some(oldest_key) = self
                .workspaces
                .iter()
                .min_by_key(|(_, ws)| ws.last_used_seq)
                .map(|(k, _)| k.clone())
            {
                self.workspaces.remove(&oldest_key);
            }
        }
        let cur_seq = self.seq;
        let ws = self.workspaces.entry(key).or_insert_with(WorkspaceIndex::new);
        ws.last_used_seq = cur_seq;

        let stats = walk_workspace_sources(root, MAX_INDEXED_FILES);
        let mut live_set: HashSet<&str> = HashSet::with_capacity(stats.len());
        let mut dirty: Vec<&SourceFileStat> = Vec::new();

        for st in &stats {
            live_set.insert(st.rel_path.as_str());
            match ws.files.get(&st.rel_path) {
                Some(existing) if existing.size == st.size && existing.mtime_100ns == st.mtime_100ns => {}
                _ => dirty.push(st),
            }
        }

        let deleted: Vec<String> = ws
            .files
            .keys()
            .filter(|k| !live_set.contains(k.as_str()))
            .cloned()
            .collect();

        if deleted.is_empty() && dirty.is_empty() {
            return ws;
        }

        for d in &deleted {
            ws.remove_file_locked(d);
        }

        let parsed_batch: Vec<(String, String, u64, u64, ParsedSource)> = if dirty.len() >= 16 {
            let n_threads = thread::available_parallelism()
                .map(|n| n.get().clamp(2, 8))
                .unwrap_or(4)
                .min(dirty.len());
            let queue = Mutex::new(0usize);
            let out_mutex: Mutex<Vec<(String, String, u64, u64, ParsedSource)>> =
                Mutex::new(Vec::with_capacity(dirty.len()));
            thread::scope(|s| {
                for _ in 0..n_threads {
                    s.spawn(|| {
                        let mut local = Vec::new();
                        loop {
                            let idx = {
                                let mut g = queue.lock().unwrap();
                                if *g >= dirty.len() {
                                    break;
                                }
                                let cur = *g;
                                *g += 1;
                                cur
                            };
                            let item = dirty[idx];
                            if let Ok(text) = fs::read_to_string(&item.abs_path) {
                                let parsed = parse_source_file(&text, &item.ext);
                                local.push((
                                    item.rel_path.clone(),
                                    item.ext.clone(),
                                    item.size,
                                    item.mtime_100ns,
                                    parsed,
                                ));
                            }
                        }
                        if !local.is_empty() {
                            out_mutex.lock().unwrap().extend(local);
                        }
                    });
                }
            });
            out_mutex.into_inner().unwrap()
        } else {
            let mut local = Vec::with_capacity(dirty.len());
            for item in dirty {
                if let Ok(text) = fs::read_to_string(&item.abs_path) {
                    let parsed = parse_source_file(&text, &item.ext);
                    local.push((
                        item.rel_path.clone(),
                        item.ext.clone(),
                        item.size,
                        item.mtime_100ns,
                        parsed,
                    ));
                }
            }
            local
        };

        let mut touched_symbols: HashSet<String> = HashSet::new();
        for (rel, ext, sz, mt, parsed) in parsed_batch {
            ws.remove_file_locked(&rel);
            for s in &parsed.symbols {
                touched_symbols.insert(s.name.clone());
            }
            ws.insert_file_locked(rel, ext, sz, mt, parsed);
        }

        // Keep symbol locations deterministically sorted by (priority, rel_path, symbol_idx)
        for sym_name in touched_symbols {
            if let Some(locs) = ws.symbol_by_name.get_mut(&sym_name) {
                locs.sort_unstable_by(|a, b| a.2.cmp(&b.2).then_with(|| a.0.cmp(&b.0)).then_with(|| a.1.cmp(&b.1)));
            }
        }

        ws.sorted_paths = ws.files.keys().cloned().collect();
        ws.sorted_paths.sort_unstable();
        ws.generation += 1;
        ws
    }

    pub fn query_search_json(&mut self, root_str: &str, query: &str, limit: usize) -> String {
        let clean_query = query.trim();
        if root_str.is_empty() || clean_query.is_empty() {
            return "{\"ok\":true,\"passages\":[]}".to_string();
        }
        let cap = limit.clamp(1, 50);
        let ws = self.sync_workspace(Path::new(root_str));
        let n_docs = ws.files.len();
        if n_docs == 0 {
            return "{\"ok\":true,\"passages\":[]}".to_string();
        }

        let q_lower = clean_query.to_ascii_lowercase();
        let raw_terms: Vec<String> = q_lower
            .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '$'))
            .filter(|t| t.len() >= 2)
            .map(|s| s.to_string())
            .collect();
        let bm25_tokens = tokenize_query_terms(clean_query);
        let avg_dl = ((ws.total_tokens_sum as f64) / (n_docs.max(1) as f64)).max(1.0);
        const K1: f64 = 1.5;
        const B: f64 = 0.75;

        let mut file_scores: HashMap<&str, f64> = HashMap::new();
        for tok in &bm25_tokens {
            if let Some(postings) = ws.inverted_bm25.get(tok) {
                let df = postings.len() as f64;
                let idf = (1.0 + ((n_docs as f64) - df + 0.5) / (df + 0.5)).ln().max(0.05);
                for (rel_path, &tf_u32) in postings {
                    if let Some(f) = ws.files.get(rel_path) {
                        let tf = tf_u32 as f64;
                        let dl = (f.parsed.total_tokens.max(1)) as f64;
                        let denom = tf + K1 * (1.0 - B + B * (dl / avg_dl));
                        let s = idf * ((tf * (K1 + 1.0)) / denom);
                        *file_scores.entry(rel_path.as_str()).or_insert(0.0) += s;
                    }
                }
            }
        }

        // Exact symbol name boost & path match boost
        for raw_t in &raw_terms {
            for (sym_name, locs) in &ws.symbol_by_name {
                if sym_name.eq_ignore_ascii_case(raw_t) {
                    for (rel_p, _, _) in locs {
                        *file_scores.entry(rel_p.as_str()).or_insert(0.0) += 12.0;
                    }
                }
            }
        }
        for (&rel_p, sc) in file_scores.iter_mut() {
            let lp = rel_p.to_ascii_lowercase();
            for raw_t in &raw_terms {
                if lp.contains(raw_t) {
                    *sc += 3.5;
                }
            }
        }

        // Fallback substring scan only if query contains punctuation/operators with 0 inverted hits
        let mut candidate_files: Vec<(&str, f64)> = if !file_scores.is_empty() {
            file_scores.into_iter().collect()
        } else {
            ws.sorted_paths
                .iter()
                .map(|p| (p.as_str(), 1.0))
                .collect()
        };
        candidate_files.sort_unstable_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(core::cmp::Ordering::Equal)
                .then_with(|| a.0.cmp(b.0))
        });

        struct PassageHit {
            path: String,
            line: usize,
            is_def: bool,
            score: f64,
            text: String,
        }
        let mut passages: Vec<PassageHit> = Vec::new();
        let inspect_cap = (cap * 6).max(32);

        for (rel_path, doc_bm25) in candidate_files.into_iter().take(inspect_cap) {
            let f = match ws.files.get(rel_path) {
                Some(x) => x,
                None => continue,
            };
            let def_lines: HashSet<usize> = f.parsed.symbols.iter().map(|s| s.header_line_idx).collect();
            let lines = &f.parsed.lines;
            let mut i = 0usize;
            while i < lines.len() {
                let line_lower = lines[i].to_ascii_lowercase();
                let mut line_score = 0.0f64;
                if line_lower.contains(&q_lower) {
                    line_score += 8.0;
                }
                for t in &raw_terms {
                    if line_lower.contains(t) {
                        line_score += 2.5;
                    }
                }
                if line_score == 0.0 && raw_terms.is_empty() && bm25_tokens.iter().any(|bt| line_lower.contains(bt)) {
                    line_score += 2.0;
                }
                if line_score > 0.0 {
                    let is_def = def_lines.contains(&i);
                    if is_def {
                        line_score += 5.0;
                    }
                    let total_score = ((doc_bm25 + line_score) * 100.0).round() / 100.0;
                    let start = i.saturating_sub(1);
                    let end = (i + 4).min(lines.len());
                    let mut snippet = String::with_capacity(256);
                    for (offset, ln) in lines[start..end].iter().enumerate() {
                        if offset > 0 {
                            snippet.push('\n');
                        }
                        let _ = write!(snippet, "{}: {}", start + offset + 1, ln);
                    }
                    passages.push(PassageHit {
                        path: rel_path.to_string(),
                        line: i + 1,
                        is_def,
                        score: total_score,
                        text: snippet,
                    });
                    i += 3;
                    continue;
                }
                i += 1;
            }
        }

        passages.sort_unstable_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(core::cmp::Ordering::Equal)
                .then_with(|| a.path.cmp(&b.path))
                .then_with(|| a.line.cmp(&b.line))
        });

        let mut out = String::from("{\"ok\":true,\"passages\":[");
        for (idx, p) in passages.iter().take(cap).enumerate() {
            if idx > 0 {
                out.push(',');
            }
            out.push_str("{\"path\":");
            push_json_str(&mut out, &p.path);
            let _ = write!(
                out,
                ",\"line\":{},\"kind\":\"{}\",\"score\":{},\"text\":",
                p.line,
                if p.is_def { "def" } else { "match" },
                p.score
            );
            push_json_str(&mut out, &p.text);
            out.push('}');
        }
        out.push_str("]}");
        out
    }

    pub fn read_symbol_json(
        &mut self,
        root_str: &str,
        symbol: &str,
        rel_path_opt: Option<&str>,
        context_lines: usize,
    ) -> String {
        let clean_sym = symbol.trim();
        let ctx = context_lines.min(50);

        if let Some(target_rel) = rel_path_opt.filter(|s| !s.is_empty()) {
            let norm_rel = target_rel.replace('\\', "/").trim_start_matches("./").to_string();
            let ws = self.sync_workspace(Path::new(root_str));
            if let Some(f) = ws.files.get(&norm_rel) {
                if let Some(best_sym) = f
                    .parsed
                    .symbols
                    .iter()
                    .filter(|s| s.name == clean_sym)
                    .min_by_key(|s| (s.priority, s.header_line_idx))
                {
                    return format_found_symbol_json(
                        clean_sym,
                        &norm_rel,
                        best_sym.kind,
                        best_sym.header_line_idx,
                        &f.parsed.lines,
                        &f.ext,
                        ctx,
                    );
                }
            } else {
                // Direct single-file fallback if extension was outside default walk cap
                let abs = Path::new(root_str).join(&norm_rel);
                if let Ok(text) = fs::read_to_string(&abs) {
                    let ext = normalize_source_ext(&norm_rel).unwrap_or(".js");
                    let parsed = parse_source_file(&text, ext);
                    if let Some(best_sym) = parsed
                        .symbols
                        .iter()
                        .filter(|s| s.name == clean_sym)
                        .min_by_key(|s| (s.priority, s.header_line_idx))
                    {
                        return format_found_symbol_json(
                            clean_sym,
                            &norm_rel,
                            best_sym.kind,
                            best_sym.header_line_idx,
                            &parsed.lines,
                            ext,
                            ctx,
                        );
                    }
                }
            }
            let mut out = String::from("{\"ok\":true,\"found\":false,\"symbol\":");
            push_json_str(&mut out, clean_sym);
            out.push_str(",\"path\":");
            push_json_str(&mut out, &norm_rel);
            out.push_str(",\"message\":");
            push_json_str(&mut out, &format!("Symbol \"{}\" not found in {}", clean_sym, norm_rel));
            out.push('}');
            return out;
        }

        let ws = self.sync_workspace(Path::new(root_str));
        if let Some(locs) = ws.symbol_by_name.get(clean_sym) {
            if let Some((rel_p, sym_idx, _)) = locs.first() {
                if let Some(f) = ws.files.get(rel_p) {
                    if let Some(sym_def) = f.parsed.symbols.get(*sym_idx) {
                        return format_found_symbol_json(
                            clean_sym,
                            rel_p,
                            sym_def.kind,
                            sym_def.header_line_idx,
                            &f.parsed.lines,
                            &f.ext,
                            ctx,
                        );
                    }
                }
            }
        }

        let mut out = String::from("{\"ok\":true,\"found\":false,\"symbol\":");
        push_json_str(&mut out, clean_sym);
        out.push_str(",\"path\":null,\"message\":");
        push_json_str(&mut out, &format!("Symbol \"{}\" not found in workspace", clean_sym));
        out.push('}');
        out
    }

    pub fn outline_json(abs_path_str: &str, display_path: &str) -> String {
        let p = Path::new(abs_path_str);
        let meta = match fs::metadata(p) {
            Ok(m) if m.is_file() && m.len() <= 4 * 1024 * 1024 => m,
            _ => return "{\"ok\":true,\"outline\":null}".to_string(),
        };
        let _ = meta;
        let content = match fs::read_to_string(p) {
            Ok(c) => c,
            Err(_) => return "{\"ok\":true,\"outline\":null}".to_string(),
        };
        let ext = p
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(normalize_source_ext)
            .unwrap_or(".js");
        let parsed = parse_source_file(&content, ext);
        let disp = if display_path.is_empty() {
            p.file_name().and_then(|n| n.to_str()).unwrap_or(abs_path_str)
        } else {
            display_path
        };
        let formatted = format_file_outline(&parsed, disp);
        let mut out = String::with_capacity(formatted.len() + 32);
        out.push_str("{\"ok\":true,\"outline\":");
        push_json_str(&mut out, &formatted);
        out.push('}');
        out
    }

    pub fn repo_map_json(&mut self, root_str: &str, limit: usize) -> String {
        let cap = limit.clamp(1, 50);
        let ws = self.sync_workspace(Path::new(root_str));
        let total_files = ws.files.len();

        let need_recompute = match &ws.cached_repo_map {
            Some((gen, _, _)) => *gen != ws.generation,
            None => true,
        };

        if need_recompute {
            let mut total_raw_bytes = 0usize;
            let n = total_files.max(1);
            let mut path_to_idx: HashMap<&str, usize> = HashMap::with_capacity(total_files);
            for (idx, p) in ws.sorted_paths.iter().enumerate() {
                path_to_idx.insert(p.as_str(), idx);
                if let Some(f) = ws.files.get(p) {
                    total_raw_bytes += f.parsed.raw_bytes;
                }
            }

            let mut out_edges: Vec<Vec<usize>> = vec![Vec::new(); total_files];
            let mut in_counts: Vec<usize> = vec![0usize; total_files];

            for (src_idx, src_path) in ws.sorted_paths.iter().enumerate() {
                let f = match ws.files.get(src_path) {
                    Some(x) => x,
                    None => continue,
                };
                let src_dir = match src_path.rfind('/') {
                    Some(slash) => &src_path[..slash],
                    None => "",
                };
                for spec in &f.parsed.imports {
                    let resolved_idx = if spec.starts_with('.') {
                        let base = normalize_posix_join(src_dir, spec);
                        let cands = [
                            base.clone(),
                            format!("{}.mjs", base),
                            format!("{}.js", base),
                            format!("{}.ts", base),
                            format!("{}.py", base),
                            format!("{}/index.mjs", base),
                            format!("{}/index.js", base),
                        ];
                        cands.iter().find_map(|c| path_to_idx.get(c.as_str()).copied())
                    } else {
                        let py_cand = format!("{}.py", spec.replace('.', "/"));
                        path_to_idx.get(py_cand.as_str()).copied()
                    };
                    if let Some(tgt_idx) = resolved_idx {
                        if tgt_idx != src_idx {
                            in_counts[tgt_idx] += 1;
                            if !out_edges[src_idx].contains(&tgt_idx) {
                                out_edges[src_idx].push(tgt_idx);
                            }
                        }
                    }
                }
            }

            // 12-iteration PageRank (damping = 0.85)
            let damping = 0.85f64;
            let inv_n = 1.0 / (n as f64);
            let mut ranks = vec![inv_n; total_files];
            for _ in 0..12 {
                let mut next = vec![(1.0 - damping) * inv_n; total_files];
                let mut dangling_mass = 0.0f64;
                for i in 0..total_files {
                    let outs = &out_edges[i];
                    if !outs.is_empty() {
                        let share = (damping * ranks[i]) / (outs.len() as f64);
                        for &t in outs {
                            next[t] += share;
                        }
                    } else {
                        dangling_mass += damping * ranks[i];
                    }
                }
                if dangling_mass > 0.0 {
                    let add = dangling_mass * inv_n;
                    for v in &mut next {
                        *v += add;
                    }
                }
                ranks = next;
            }

            let mut ranked: Vec<RankedRepoEntry> = Vec::with_capacity(total_files);
            for (i, p) in ws.sorted_paths.iter().enumerate() {
                if let Some(f) = ws.files.get(p) {
                    let rank_score = ((ranks[i] * 100.0) * 100.0).round() / 100.0;
                    ranked.push(RankedRepoEntry {
                        path: p.clone(),
                        lines: f.parsed.lines.len(),
                        rank_score,
                        importers_count: in_counts[i],
                        imports_count: out_edges[i].len(),
                        exported_symbols: f.parsed.exported.iter().take(20).cloned().collect(),
                        top_level_symbols: f.parsed.top_level.iter().take(15).cloned().collect(),
                    });
                }
            }
            ranked.sort_unstable_by(|a, b| {
                b.rank_score
                    .partial_cmp(&a.rank_score)
                    .unwrap_or(core::cmp::Ordering::Equal)
                    .then_with(|| b.importers_count.cmp(&a.importers_count))
                    .then_with(|| a.path.cmp(&b.path))
            });
            ws.cached_repo_map = Some((ws.generation, ranked, total_raw_bytes));
        }

        let (_, ref all_ranked, total_raw_bytes) = ws.cached_repo_map.as_ref().unwrap();
        let mut arr_json = String::with_capacity(cap * 180);
        arr_json.push('[');
        for (idx, item) in all_ranked.iter().take(cap).enumerate() {
            if idx > 0 {
                arr_json.push(',');
            }
            arr_json.push_str("{\"path\":");
            push_json_str(&mut arr_json, &item.path);
            let _ = write!(
                arr_json,
                ",\"lines\":{},\"rankScore\":{},\"importersCount\":{},\"importsCount\":{},\"exportedSymbols\":[",
                item.lines, item.rank_score, item.importers_count, item.imports_count
            );
            for (ei, es) in item.exported_symbols.iter().enumerate() {
                if ei > 0 {
                    arr_json.push(',');
                }
                push_json_str(&mut arr_json, es);
            }
            arr_json.push_str("],\"topLevelSymbols\":[");
            for (ti, ts) in item.top_level_symbols.iter().enumerate() {
                if ti > 0 {
                    arr_json.push(',');
                }
                push_json_str(&mut arr_json, ts);
            }
            arr_json.push_str("]}");
        }
        arr_json.push(']');

        let response_bytes = arr_json.len();
        let raw_toks = (total_raw_bytes + 3) / 4;
        let ret_toks = (response_bytes + 3) / 4;
        let savings = if *total_raw_bytes > 0 {
            (((1.0 - (response_bytes as f64) / (*total_raw_bytes as f64)) * 100.0) * 10.0).round() / 10.0
        } else {
            0.0
        };

        let mut out = String::with_capacity(arr_json.len() + 200);
        let _ = write!(
            out,
            "{{\"ok\":true,\"mode\":\"repo_map\",\"totalFilesIndexed\":{},\"rankedFiles\":{},\"tokenEfficiency\":{{\"rawWorkspaceTokensApprox\":{},\"returnedTokensApprox\":{},\"savingsPercent\":{}}}}}",
            total_files, arr_json, raw_toks, ret_toks, savings
        );
        out
    }
}

fn normalize_posix_join(base_dir: &str, rel_spec: &str) -> String {
    let mut stack: Vec<&str> = if base_dir.is_empty() {
        Vec::new()
    } else {
        base_dir.split('/').filter(|s| !s.is_empty()).collect()
    };
    for seg in rel_spec.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        } else if seg == ".." {
            stack.pop();
        } else {
            stack.push(seg);
        }
    }
    stack.join("/")
}

fn format_found_symbol_json(
    symbol: &str,
    norm_path: &str,
    kind: &str,
    header_line_idx: usize,
    lines: &[String],
    ext: &str,
    context_lines: usize,
) -> String {
    let (sym_start_idx, sym_end_idx) = compute_symbol_span(lines, header_line_idx, ext);
    let start_line = (sym_start_idx + 1).saturating_sub(context_lines).max(1);
    let end_line = (sym_end_idx + 1 + context_lines).min(lines.len().max(1));
    let mut numbered = String::with_capacity(256);
    if !lines.is_empty() && start_line <= end_line {
        for (idx, ln) in lines[start_line - 1..end_line].iter().enumerate() {
            if idx > 0 {
                numbered.push('\n');
            }
            let _ = write!(numbered, "{} | {}", start_line + idx, ln);
        }
    }
    let mut out = String::with_capacity(numbered.len() + 200);
    out.push_str("{\"ok\":true,\"found\":true,\"symbol\":");
    push_json_str(&mut out, symbol);
    out.push_str(",\"kind\":");
    push_json_str(&mut out, kind);
    out.push_str(",\"path\":");
    push_json_str(&mut out, norm_path);
    let _ = write!(
        out,
        ",\"symbol_start_line\":{},\"symbol_end_line\":{},\"start_line\":{},\"end_line\":{},\"total_lines\":{},\"content\":",
        sym_start_idx + 1,
        sym_end_idx + 1,
        start_line,
        end_line,
        lines.len()
    );
    push_json_str(&mut out, &numbered);
    out.push('}');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_js_and_python_symbol_spans_match_ide_tools() {
        let js_src = [
            "// Header comment",
            "export function computeAlpha(a, b) {",
            "  const sum = a + b;",
            "  if (sum > 10) {",
            "    return { ok: true, sum };",
            "  }",
            "  return { ok: false, sum };",
            "}",
            "",
            "export class MatrixEngine {",
            "  multiply(x, y) {",
            "    return x * y;",
            "  }",
            "}",
        ]
        .join("\n");
        let parsed_js = parse_source_file(&js_src, ".mjs");
        let alpha = parsed_js
            .symbols
            .iter()
            .find(|s| s.name == "computeAlpha")
            .expect("computeAlpha");
        assert_eq!(alpha.kind, "function");
        let (s_idx, e_idx) = compute_symbol_span(&parsed_js.lines, alpha.header_line_idx, ".mjs");
        assert_eq!(s_idx + 1, 1);
        assert_eq!(e_idx + 1, 8);

        let py_src = [
            "import math",
            "",
            "def compute_orbit(radius, mass):",
            "    velocity = math.sqrt(mass / max(radius, 1))",
            "    return {",
            "        \"velocity\": velocity,",
            "        \"stable\": velocity > 0",
            "    }",
            "",
            "GLOBAL_FLAG = True",
        ]
        .join("\n");
        let parsed_py = parse_source_file(&py_src, ".py");
        let orb = parsed_py
            .symbols
            .iter()
            .find(|s| s.name == "compute_orbit")
            .expect("compute_orbit");
        assert_eq!(orb.kind, "function");
        let (ps, pe) = compute_symbol_span(&parsed_py.lines, orb.header_line_idx, ".py");
        assert_eq!(ps + 1, 3);
        assert_eq!(pe + 1, 8);
    }

    #[test]
    fn test_subword_bm25_tokenizer_splits_camelcase_and_snakecase() {
        let toks = tokenize_query_terms("MatrixHarmonicSolver compute_quantum_orbit");
        assert!(toks.contains(&"matrixharmonicsolver".to_string()));
        assert!(toks.contains(&"matrix".to_string()));
        assert!(toks.contains(&"harmonic".to_string()));
        assert!(toks.contains(&"solver".to_string()));
        assert!(toks.contains(&"quantum".to_string()));
        assert!(toks.contains(&"orbit".to_string()));
    }
}
