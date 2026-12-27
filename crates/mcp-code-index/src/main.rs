//! mcp-code-index v1.4.0 — Zero-dependency Win32 Incremental Polyglot Symbol Table,
//! Inverted Okapi BM25 Code Search, PageRank Repo-Map & Instant TCP Port Probe Daemon.

mod indexer;
mod json;
mod parser;
mod win32;

use std::env;
use std::fmt::Write as _;
use std::io::{self, BufRead, Write};

use crate::indexer::IndexServer;
use crate::json::{parse_json, push_json_str};
use crate::win32::is_local_tcp_port_listening;

fn inject_id_field(id: u64, payload_json: &str) -> String {
    if let Some(rest) = payload_json.strip_prefix('{') {
        let mut out = String::with_capacity(payload_json.len() + 20);
        let _ = write!(out, "{{\"id\":{},{}", id, rest);
        out
    } else {
        format!("{{\"id\":{},\"ok\":false,\"error\":\"malformed_payload\"}}", id)
    }
}

fn run_daemon() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = stdin.lock();
    let mut line = String::with_capacity(1024);
    let mut server = IndexServer::new();

    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {}
            Err(_) => break,
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req = match parse_json(trimmed) {
            Some(v) => v,
            None => {
                let mut out = stdout.lock();
                let _ = writeln!(out, "{{\"id\":0,\"ok\":false,\"error\":\"invalid_json\"}}");
                let _ = out.flush();
                continue;
            }
        };
        let id = req.get_u64("id").unwrap_or(0);
        let op = req.get_str("op").unwrap_or("");
        let resp = match op {
            "ping" => format!("{{\"id\":{},\"ok\":true,\"version\":\"1.4.0\"}}", id),
            "reset" => {
                server.reset();
                format!("{{\"id\":{},\"ok\":true}}", id)
            }
            "check_port" => {
                let port = req.get_u64("port").unwrap_or(0) as u16;
                let listening = is_local_tcp_port_listening(port);
                format!("{{\"id\":{},\"ok\":true,\"listening\":{}}}", id, listening)
            }
            "search" => {
                let root = req.get_str("root").unwrap_or("");
                let query = req.get_str("query").unwrap_or("");
                let limit = req.get_u64("limit").unwrap_or(5) as usize;
                let body = server.query_search_json(root, query, limit);
                inject_id_field(id, &body)
            }
            "read_symbol" => {
                let root = req.get_str("root").unwrap_or("");
                let symbol = req.get_str("symbol").unwrap_or("");
                let rel_path = req.get_str("path");
                let context_lines = req.get_u64("contextLines").unwrap_or(2) as usize;
                let body = server.read_symbol_json(root, symbol, rel_path, context_lines);
                inject_id_field(id, &body)
            }
            "outline" => {
                let path = req.get_str("path").unwrap_or("");
                let display = req.get_str("displayPath").unwrap_or("");
                let body = IndexServer::outline_json(path, display);
                inject_id_field(id, &body)
            }
            "repo_map" => {
                let root = req.get_str("root").unwrap_or("");
                let limit = req.get_u64("limit").unwrap_or(15) as usize;
                let body = server.repo_map_json(root, limit);
                inject_id_field(id, &body)
            }
            _ => {
                let mut s = format!("{{\"id\":{},\"ok\":false,\"error\":", id);
                push_json_str(&mut s, &format!("unknown_op:{}", op));
                s.push('}');
                s
            }
        };
        let mut out = stdout.lock();
        let _ = writeln!(out, "{}", resp);
        let _ = out.flush();
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() <= 1 || args[1] == "-h" || args[1] == "--help" {
        println!(
            "mcp-code-index v1.4.0 — Win32 Incremental Polyglot Symbol Table, Okapi BM25 & PageRank Daemon\n\
             Usage:\n  \
               mcp-code-index --daemon\n  \
               mcp-code-index --search <root> <query> [limit]\n  \
               mcp-code-index --symbol <root> <symbol> [context_lines]\n  \
               mcp-code-index --outline <file_path> [display_path]\n  \
               mcp-code-index --repo-map <root> [limit]\n  \
               mcp-code-index --version"
        );
        return;
    }
    match args[1].as_str() {
        "-v" | "--version" => println!("mcp-code-index 1.4.0"),
        "--daemon" => run_daemon(),
        "--outline" => {
            if args.len() < 3 {
                eprintln!("{{\"ok\":false,\"error\":\"missing_file_path\"}}");
                std::process::exit(2);
            }
            let disp = args.get(3).map(|s| s.as_str()).unwrap_or("");
            println!("{}", IndexServer::outline_json(&args[2], disp));
        }
        "--search" => {
            if args.len() < 4 {
                eprintln!("{{\"ok\":false,\"error\":\"missing_root_or_query\"}}");
                std::process::exit(2);
            }
            let lim = args.get(4).and_then(|s| s.parse::<usize>().ok()).unwrap_or(5);
            let mut srv = IndexServer::new();
            println!("{}", srv.query_search_json(&args[2], &args[3], lim));
        }
        "--symbol" => {
            if args.len() < 4 {
                eprintln!("{{\"ok\":false,\"error\":\"missing_root_or_symbol\"}}");
                std::process::exit(2);
            }
            let ctx = args.get(4).and_then(|s| s.parse::<usize>().ok()).unwrap_or(2);
            let mut srv = IndexServer::new();
            println!("{}", srv.read_symbol_json(&args[2], &args[3], None, ctx));
        }
        "--repo-map" => {
            if args.len() < 3 {
                eprintln!("{{\"ok\":false,\"error\":\"missing_root\"}}");
                std::process::exit(2);
            }
            let lim = args.get(3).and_then(|s| s.parse::<usize>().ok()).unwrap_or(15);
            let mut srv = IndexServer::new();
            println!("{}", srv.repo_map_json(&args[2], lim));
        }
        other => {
            let mut s = String::from("{\"ok\":false,\"error\":");
            push_json_str(&mut s, &format!("unknown_flag:{}", other));
            s.push('}');
            eprintln!("{}", s);
            std::process::exit(2);
        }
    }
}
