//! mcp-host-guard v1.4.0 — Zero-dependency Win32 Host Resource Guard,
//! CPU Affinity/Priority Controller, Supervisor Probe & Stuck-Modifier Healer Daemon.

mod json;
mod modifiers;
mod win32;

use std::env;
use std::fmt::Write as _;
use std::io::{self, BufRead, Write};

use crate::json::{parse_json, push_json_str};
use crate::modifiers::check_and_heal_modifiers_json;
use crate::win32::GuardState;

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
    let mut state = GuardState::new();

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
        let caller_pid = req.get_u64("callerPid").map(|p| p as u32);

        let resp = match op {
            "ping" => format!("{{\"id\":{},\"ok\":true,\"version\":\"1.4.0\"}}", id),
            "snapshot" => {
                let body = state.snapshot_json(caller_pid);
                inject_id_field(id, &body)
            }
            "apply" => {
                if let Some(plan) = req.get("plan") {
                    let body = state.apply_plan_json(plan, caller_pid);
                    inject_id_field(id, &body)
                } else {
                    format!("{{\"id\":{},\"ok\":false,\"error\":\"missing_plan\"}}", id)
                }
            }
            "check_modifiers" => {
                let min_idle_ms = req.get_u64("minIdleMs").unwrap_or(1500) as u32;
                let dry_run = req.get_bool("dryRun").unwrap_or(false);
                let body = check_and_heal_modifiers_json(min_idle_ms, dry_run);
                inject_id_field(id, &body)
            }
            "supervisor_probe" => {
                let body = state.supervisor_probe_or_recycle_json(false);
                inject_id_field(id, &body)
            }
            "recycle_hung_launcher" => {
                let body = state.supervisor_probe_or_recycle_json(true);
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
            "mcp-host-guard v1.4.0 — Win32 Process/CPU/Memory Resource Guard & Stuck-Modifier Healer\n\
             Usage:\n  \
               mcp-host-guard --daemon\n  \
               mcp-host-guard --snapshot\n  \
               mcp-host-guard --apply <plan_json>\n  \
               mcp-host-guard --check-modifiers [min_idle_ms] [0|1]\n  \
               mcp-host-guard --supervisor-probe\n  \
               mcp-host-guard --recycle-hung-launcher\n  \
               mcp-host-guard --version"
        );
        return;
    }
    match args[1].as_str() {
        "-v" | "--version" => println!("mcp-host-guard 1.4.0"),
        "--daemon" => run_daemon(),
        "--snapshot" => {
            let mut st = GuardState::new();
            println!("{}", st.snapshot_json(None));
        }
        "--apply" => {
            if args.len() < 3 {
                eprintln!("{{\"ok\":false,\"error\":\"missing_plan_json\"}}");
                std::process::exit(2);
            }
            match parse_json(&args[2]) {
                Some(plan) => {
                    let st = GuardState::new();
                    println!("{}", st.apply_plan_json(&plan, None));
                }
                None => {
                    eprintln!("{{\"ok\":false,\"error\":\"invalid_plan_json\"}}");
                    std::process::exit(2);
                }
            }
        }
        "--check-modifiers" => {
            let min_idle = args.get(2).and_then(|s| s.parse::<u32>().ok()).unwrap_or(1500);
            let dry_run = args.get(3).map(|s| s == "1" || s == "true").unwrap_or(false);
            println!("{}", check_and_heal_modifiers_json(min_idle, dry_run));
        }
        "--supervisor-probe" => {
            let st = GuardState::new();
            println!("{}", st.supervisor_probe_or_recycle_json(false));
        }
        "--recycle-hung-launcher" => {
            let st = GuardState::new();
            println!("{}", st.supervisor_probe_or_recycle_json(true));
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
