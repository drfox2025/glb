//! mcp-media-glb v1.4.0 — Zero-dependency Win32 WIC 4K Image Forensics, Radix-2 2D FFT,
//! Streaming PNG Slice-by-4 CRC32 & Binary glTF 2.0 (.glb) 3D Topology Daemon for Computer MCP.

mod forensics;
mod inspect;
mod json;
mod wic;

use std::env;
use std::fmt::Write as _;
use std::io::{self, BufRead, Write};

use crate::forensics::run_image_forensics_json;
use crate::inspect::inspect_artifact_json;
use crate::json::{parse_json, push_json_str};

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
            "forensics" => {
                let path = req.get_str("path").unwrap_or("");
                let cat = req.get_str("category").unwrap_or("auto");
                let body = run_image_forensics_json(path, cat);
                inject_id_field(id, &body)
            }
            "inspect" => {
                let path = req.get_str("path").unwrap_or("");
                let fmt = req.get_str("format").unwrap_or("");
                let min_bytes = req.get_u64("minBytes").unwrap_or(1);
                let body = inspect_artifact_json(path, fmt, min_bytes);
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
            "mcp-media-glb v1.4.0 — Win32 WIC Image Forensics, 2D FFT & glTF 2.0 (.glb) 3D Topology Auditor\n\
             Usage:\n  \
               mcp-media-glb --daemon\n  \
               mcp-media-glb --forensics <image_path> [category]\n  \
               mcp-media-glb --inspect <artifact_path> [format] [min_bytes]\n  \
               mcp-media-glb --version"
        );
        return;
    }
    match args[1].as_str() {
        "-v" | "--version" => {
            println!("mcp-media-glb 1.4.0");
        }
        "--daemon" => {
            run_daemon();
        }
        "--forensics" => {
            if args.len() < 3 {
                eprintln!("{{\"ok\":false,\"error\":\"missing_image_path\"}}");
                std::process::exit(2);
            }
            let cat = args.get(3).map(|s| s.as_str()).unwrap_or("auto");
            println!("{}", run_image_forensics_json(&args[2], cat));
        }
        "--inspect" => {
            if args.len() < 3 {
                eprintln!("{{\"ok\":false,\"error\":\"missing_artifact_path\"}}");
                std::process::exit(2);
            }
            let fmt = args.get(3).map(|s| s.as_str()).unwrap_or("");
            let min_b = args.get(4).and_then(|s| s.parse::<u64>().ok()).unwrap_or(1);
            println!("{}", inspect_artifact_json(&args[2], fmt, min_b));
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
