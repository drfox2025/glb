//! Computer MCP / Gemini Local Bridge Native Win32 Supervisor (`ComputerMCP.exe` v1.4.0)
//! Replaces `cmd/runner/main.go` (6.50 MB Go binary) with a zero-dependency native Rust
//! Win32 Job Object supervisor (< 300 KB, < 10 ms cold startup, direct HKCU registry API).

mod json;
mod win32;

use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{self, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const VERSION: &str = "1.4.0";
const DEFAULT_PORT: u16 = 8787;
const DEFAULT_GUI_PORT: u16 = 8788;
const MAX_RUNNER_LOG_BYTES: u64 = 10 * 1024 * 1024;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

struct RotatingLogInner {
    path: PathBuf,
    file: Option<File>,
    written: u64,
}

#[derive(Clone)]
struct RotatingLogWriter {
    inner: Arc<Mutex<RotatingLogInner>>,
}

impl RotatingLogWriter {
    fn open(path: PathBuf, max_bytes: u64) -> io::Result<Self> {
        let backup = path.with_extension("log.1");
        if let Ok(meta) = fs::metadata(&path) {
            if meta.len() >= max_bytes {
                let _ = fs::remove_file(&backup);
                let _ = fs::rename(&path, &backup);
            }
        }
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        let written = file.metadata().map(|m| m.len()).unwrap_or(0);
        Ok(Self {
            inner: Arc::new(Mutex::new(RotatingLogInner {
                path,
                file: Some(file),
                written,
            })),
        })
    }

    fn write_bytes(&self, buf: &[u8], max_bytes: u64) {
        if let Ok(mut guard) = self.inner.lock() {
            if guard.file.is_none() {
                return;
            }
            if guard.written + (buf.len() as u64) > max_bytes {
                guard.file = None;
                let backup = guard.path.with_extension("log.1");
                let _ = fs::remove_file(&backup);
                let _ = fs::rename(&guard.path, &backup);
                if let Ok(nf) = OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&guard.path)
                {
                    guard.file = Some(nf);
                    guard.written = 0;
                } else {
                    return;
                }
            }
            if let Some(ref mut f) = guard.file {
                if let Ok(n) = f.write(buf) {
                    guard.written += n as u64;
                }
            }
        }
    }
}

fn print_banner() {
    let _ = io::stdout().write_all(
        concat!(
            "==================================================================\n",
            "           COMPUTER MCP RUNNER (v1.4.0) - Windows\n",
            "       Secure Local Workspace & Cloud-Agent IDE Bridge\n",
            "==================================================================\n"
        )
        .as_bytes(),
    );
}

fn print_usage() {
    let _ = io::stdout().write_all(
        concat!(
            "==================================================================\n",
            "           COMPUTER MCP RUNNER (v1.4.0) - Windows\n",
            "       Secure Local Workspace & Cloud-Agent IDE Bridge\n",
            "==================================================================\n",
            "Usage: ComputerMCP.exe [options]\n\n",
            "Options:\n",
            "  --headless            Run in background without console window\n",
            "  --no-open             Do not open browser on startup\n",
            "  --open                Open dashboard in default browser when server is ready (default true)\n",
            "  --policy <mode>       Approval policy (auto, read_auto, manual)\n",
            "  --port <port>         MCP Bridge listen port (default 8787)\n",
            "  --gui-port <port>     GUI Dashboard listen port (default 8788)\n",
            "  --status              Check if server is currently running and print status\n",
            "  --workspace <dir>     Target project workspace directory\n",
            "  --version             Print runner version and exit\n\n",
            "Examples:\n",
            "  ComputerMCP.exe                   Start server & open dashboard in browser\n",
            "  ComputerMCP.exe --no-open         Start server without opening browser\n",
            "  ComputerMCP.exe --status          Check live server status and exit\n",
            "  ComputerMCP.exe --port 8787       Run with custom bridge port\n"
        )
        .as_bytes(),
    );
}

#[derive(Debug, Clone)]
struct CliFlags {
    open: bool,
    no_open: bool,
    status: bool,
    headless: bool,
    help: bool,
    version: bool,
    port: u16,
    gui_port: u16,
    workspace: String,
    policy: String,
}

impl Default for CliFlags {
    fn default() -> Self {
        Self {
            open: true,
            no_open: false,
            status: false,
            headless: false,
            help: false,
            version: false,
            port: DEFAULT_PORT,
            gui_port: DEFAULT_GUI_PORT,
            workspace: String::new(),
            policy: String::new(),
        }
    }
}

fn parse_bool_str(v: &str) -> Option<bool> {
    match v.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "t" => Some(true),
        "0" | "false" | "no" | "f" => Some(false),
        _ => None,
    }
}

fn parse_cli_args<I, S>(args: I) -> Result<CliFlags, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut out = CliFlags::default();
    let vec: Vec<String> = args.into_iter().map(|s| s.as_ref().to_string()).collect();
    let mut i = 0usize;
    while i < vec.len() {
        let raw = vec[i].as_str();
        if raw == "/?" || raw == "-h" || raw == "--help" || raw == "-help" {
            out.help = true;
            i += 1;
            continue;
        }
        if raw == "-v" || raw == "--version" || raw == "-version" {
            out.version = true;
            i += 1;
            continue;
        }
        let stripped = raw.strip_prefix("--").or_else(|| raw.strip_prefix('-'));
        let Some(flag_body) = stripped else {
            return Err(format!("unrecognized argument: {}", raw));
        };
        let (key, inline_val) = match flag_body.split_once('=') {
            Some((k, v)) => (k, Some(v)),
            None => (flag_body, None),
        };
        match key {
            "open" => {
                out.open = match inline_val {
                    Some(v) => parse_bool_str(v).ok_or_else(|| format!("invalid bool for --open: {}", v))?,
                    None => true,
                };
            }
            "no-open" => {
                out.no_open = match inline_val {
                    Some(v) => parse_bool_str(v).ok_or_else(|| format!("invalid bool for --no-open: {}", v))?,
                    None => true,
                };
            }
            "status" => {
                out.status = match inline_val {
                    Some(v) => parse_bool_str(v).ok_or_else(|| format!("invalid bool for --status: {}", v))?,
                    None => true,
                };
            }
            "headless" => {
                out.headless = match inline_val {
                    Some(v) => parse_bool_str(v).ok_or_else(|| format!("invalid bool for --headless: {}", v))?,
                    None => true,
                };
            }
            "port" => {
                let val_str = match inline_val {
                    Some(v) => v,
                    None => {
                        i += 1;
                        vec.get(i).map(|s| s.as_str()).ok_or("missing value for --port")?
                    }
                };
                out.port = val_str.parse::<u16>().map_err(|_| format!("invalid --port: {}", val_str))?;
            }
            "gui-port" => {
                let val_str = match inline_val {
                    Some(v) => v,
                    None => {
                        i += 1;
                        vec.get(i).map(|s| s.as_str()).ok_or("missing value for --gui-port")?
                    }
                };
                out.gui_port = val_str.parse::<u16>().map_err(|_| format!("invalid --gui-port: {}", val_str))?;
            }
            "workspace" => {
                let val_str = match inline_val {
                    Some(v) => v,
                    None => {
                        i += 1;
                        vec.get(i).map(|s| s.as_str()).ok_or("missing value for --workspace")?
                    }
                };
                out.workspace = val_str.to_string();
            }
            "policy" => {
                let val_str = match inline_val {
                    Some(v) => v,
                    None => {
                        i += 1;
                        vec.get(i).map(|s| s.as_str()).ok_or("missing value for --policy")?
                    }
                };
                out.policy = val_str.to_string();
            }
            _ => return Err(format!("unknown option: {}", raw)),
        }
        i += 1;
    }
    Ok(out)
}

#[allow(dead_code)]
pub fn parse_reg_query_output(out: &str, name: &str) -> String {
    for line in out.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with(name) || trimmed.len() <= name.len() {
            continue;
        }
        let sep = trimmed.as_bytes()[name.len()];
        if sep != b' ' && sep != b'\t' {
            continue;
        }
        let rest = trimmed[name.len()..].trim_start();
        for reg_type in ["REG_EXPAND_SZ", "REG_MULTI_SZ", "REG_SZ", "REG_DWORD", "REG_QWORD"] {
            if let Some(after) = rest.strip_prefix(reg_type) {
                return after.trim().to_string();
            }
        }
    }
    String::new()
}

pub fn resolve_effective_dsh_home(
    configured: &str,
    project_root: &Path,
    candidates: &[PathBuf],
) -> PathBuf {
    let has_dsh_runtime = |dir: &Path| -> bool {
        if dir.as_os_str().is_empty() {
            return false;
        }
        if dir
            .join("node_modules")
            .join("@deepseek-ai")
            .join("dsh-app-boot")
            .join("lib")
            .join("index.js")
            .is_file()
        {
            return true;
        }
        if dir
            .join("node_modules")
            .join("@deepseek-ai")
            .join("dsh")
            .join("package.json")
            .is_file()
        {
            return true;
        }
        dir.join("tsconfig.json").is_file()
    };

    let trimmed = configured.trim_end_matches(&['\\', '/'][..]);
    let base_lower = Path::new(trimmed)
        .file_name()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    let is_legacy_default = base_lower == "deepseek_harness" || base_lower == "deepseek-harness";
    let cfg_path = Path::new(configured);

    if !configured.is_empty() && !is_legacy_default && has_dsh_runtime(cfg_path) {
        return cfg_path.to_path_buf();
    }
    for cand in candidates {
        if has_dsh_runtime(cand) {
            return cand.clone();
        }
    }
    if !configured.is_empty() && has_dsh_runtime(cfg_path) {
        return cfg_path.to_path_buf();
    }
    if !configured.is_empty() && cfg_path.is_dir() {
        return cfg_path.to_path_buf();
    }
    project_root.to_path_buf()
}

fn default_dsh_candidates(project_root: &Path) -> Vec<PathBuf> {
    let names = [
        "Deepseek_harness_v022",
        "Deepseek-harness-v022",
        "Deepseek-harness",
        "Deepseek_harness",
    ];
    let mut out = Vec::with_capacity(8);
    if let Some(parent) = project_root.parent() {
        for n in &names {
            out.push(parent.join(n));
        }
    }
    let ws_sub = project_root.join("workspace");
    for n in &names {
        out.push(ws_sub.join(n));
    }
    out
}

fn which_in_path(exe_name: &str) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let full = dir.join(exe_name);
        if full.is_file() {
            return Some(full);
        }
    }
    None
}

fn find_node() -> Result<PathBuf, String> {
    if let Some(p) = which_in_path("node.exe").or_else(|| which_in_path("node")) {
        return Ok(p);
    }
    let mut candidates = vec![
        PathBuf::from(r"C:\Program Files\nodejs\node.exe"),
        PathBuf::from(r"C:\Program Files (x86)\nodejs\node.exe"),
    ];
    if let Ok(local_app) = env::var("LOCALAPPDATA") {
        candidates.push(Path::new(&local_app).join(r"Programs\node\node.exe"));
    }
    for c in candidates {
        if c.is_file() {
            return Ok(c);
        }
    }
    Err("node.exe not found in PATH or standard Program Files locations".to_string())
}

fn canonical_or_clean(p: &Path) -> PathBuf {
    match fs::canonicalize(p) {
        Ok(abs) => {
            let s = abs.to_string_lossy();
            if let Some(stripped) = s.strip_prefix(r"\\?\") {
                PathBuf::from(stripped)
            } else {
                abs
            }
        }
        Err(_) => p.to_path_buf(),
    }
}

fn find_project_root(custom: &str) -> Result<PathBuf, String> {
    if !custom.is_empty() {
        let p = Path::new(custom);
        if p.join("launcher.mjs").is_file() {
            return Ok(canonical_or_clean(p));
        }
    }
    if let Ok(exe) = env::current_exe() {
        let mut cur = exe.parent();
        for _ in 0..=3 {
            if let Some(dir) = cur {
                if dir.join("launcher.mjs").is_file() {
                    return Ok(canonical_or_clean(dir));
                }
                cur = dir.parent();
            }
        }
    }
    if let Ok(cwd) = env::current_dir() {
        if cwd.join("launcher.mjs").is_file() {
            return Ok(canonical_or_clean(&cwd));
        }
    }
    let reg_ws = env::var("WORKSPACE_ROOT")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| win32::query_user_reg("WORKSPACE_ROOT"));
    if !reg_ws.is_empty() {
        let p = Path::new(&reg_ws);
        if p.join("launcher.mjs").is_file() {
            return Ok(canonical_or_clean(p));
        }
        if let Some(parent) = p.parent() {
            if parent.join("launcher.mjs").is_file() {
                return Ok(canonical_or_clean(parent));
            }
        }
    }
    Err("could not locate Computer MCP project directory (launcher.mjs missing)".to_string())
}

fn ensure_bridge_key() -> String {
    let key_name = "BRIDGE_SECRET";
    if let Ok(existing) = env::var(key_name) {
        if existing.len() == 64 {
            return existing;
        }
    }
    let reg_val = win32::query_user_reg(key_name);
    if reg_val.len() == 64 {
        env::set_var(key_name, &reg_val);
        return reg_val;
    }
    let generated = win32::csprng_hex_32();
    win32::set_user_reg(key_name, &generated);
    env::set_var(key_name, &generated);
    generated
}

fn parse_content_length(header: &str) -> Option<usize> {
    for line in header.lines() {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                return v.trim().parse::<usize>().ok();
            }
        }
    }
    None
}

fn http_get_loopback(port: u16, req_path: &str, connect_timeout: Duration, io_timeout: Duration) -> Result<(u16, String), String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, connect_timeout)
        .map_err(|e| e.to_string())?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(io_timeout));
    let _ = stream.set_write_timeout(Some(io_timeout));

    let req = format!(
        "GET {} HTTP/1.0\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
        req_path, port
    );
    stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;

    let mut raw = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let mut expected_total: Option<usize> = None;
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                raw.extend_from_slice(&chunk[..n]);
                if expected_total.is_none() {
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head_str = String::from_utf8_lossy(&raw[..pos]);
                        if let Some(cl) = parse_content_length(&head_str) {
                            expected_total = Some(pos + 4 + cl);
                        }
                    }
                }
                if let Some(total) = expected_total {
                    if raw.len() >= total {
                        break;
                    }
                }
            }
            Err(e) => {
                if raw.is_empty() {
                    return Err(e.to_string());
                }
                break;
            }
        }
    }

    let text = String::from_utf8_lossy(&raw);
    let (head, body) = match text.split_once("\r\n\r\n") {
        Some((h, b)) => (h, b),
        None => match text.split_once("\n\n") {
            Some((h, b)) => (h, b),
            None => (text.as_ref(), ""),
        },
    };
    let status_line = head.lines().next().unwrap_or("");
    let code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(0);
    Ok((code, body.to_string()))
}

fn check_status(gui_port: u16) -> ! {
    let url = format!("http://127.0.0.1:{}/api/status", gui_port);
    let listening = win32::listening_local_tcp_ports();

    if !listening.contains(&gui_port) {
        println!("[-] Computer MCP is OFFLINE (cannot reach {})", url);
        println!("    Run ComputerMCP.exe to start the server.");
        process::exit(1);
    }

    let res = http_get_loopback(
        gui_port,
        "/api/status",
        Duration::from_millis(800),
        Duration::from_secs(2),
    );
    let (code, body) = match res {
        Ok(pair) => pair,
        Err(_) => {
            println!("[-] Computer MCP is OFFLINE (cannot reach {})", url);
            println!("    Run ComputerMCP.exe to start the server.");
            process::exit(1);
        }
    };

    if code != 200 {
        println!("[-] Server returned HTTP {} at {}", code, url);
        process::exit(1);
    }

    let Some(parsed) = json::parse_json(&body) else {
        println!("[+] Server is online, but returned unrecognized JSON.");
        process::exit(0);
    };

    let status = parsed.get_str("status").unwrap_or("");
    let active_ws = parsed.get_str("activeWorkspace").unwrap_or("");
    let root = parsed.get_str("root").unwrap_or("");
    let tunnel_status = parsed
        .get("tunnel")
        .and_then(|t| t.get_str("status"))
        .unwrap_or("");
    let mcp_url = parsed.get_str("url").unwrap_or("");

    let mut out = String::with_capacity(512);
    out.push_str("[+] Computer MCP is ONLINE!\n");
    out.push_str(&format!("    Status:           {}\n", status));
    out.push_str(&format!("    Active Workspace: {} ({})\n", active_ws, root));
    out.push_str(&format!("    Tunnel Status:    {}\n", tunnel_status));
    out.push_str(&format!("    Dashboard URL:    http://127.0.0.1:{}/\n", gui_port));
    if !mcp_url.is_empty() {
        out.push_str(&format!("    Gemini MCP URL:   {}\n", mcp_url));
    }
    for (port, label) in [(8807u16, "S22 MCP (:8807)"), (8797u16, "Note MCP (:8797)")] {
        if listening.contains(&port) {
            if let Ok((200, _)) = http_get_loopback(port, "/", Duration::from_millis(200), Duration::from_millis(400)) {
                out.push_str(&format!("    Companion:        {} ONLINE\n", label));
            }
        }
    }
    let _ = io::stdout().write_all(out.as_bytes());
    process::exit(0);
}

fn open_browser(url: &str) {
    let _ = Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", url])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}

fn auto_open_dashboard(gui_port: u16, stop_flag: Arc<AtomicBool>) {
    let url = format!("http://127.0.0.1:{}/", gui_port);
    for _ in 0..40 {
        if stop_flag.load(Ordering::Relaxed) {
            return;
        }
        thread::sleep(Duration::from_millis(500));
        if stop_flag.load(Ordering::Relaxed) {
            return;
        }
        if let Ok((200, _)) = http_get_loopback(
            gui_port,
            "/api/status",
            Duration::from_millis(500),
            Duration::from_secs(1),
        ) {
            println!("[Runner] Dashboard ready. Opening in browser: {}", url);
            open_browser(&url);
            return;
        }
    }
}

fn is_server_already_running(port: u16, gui_port: u16) -> bool {
    let listening = win32::listening_local_tcp_ports();
    if listening.contains(&gui_port) {
        if let Ok((200, _)) = http_get_loopback(
            gui_port,
            "/api/status",
            Duration::from_millis(500),
            Duration::from_millis(1200),
        ) {
            return true;
        }
    }
    if listening.contains(&port) {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        if TcpStream::connect_timeout(&addr, Duration::from_millis(500)).is_ok() {
            return true;
        }
    }
    false
}

fn wait_for_enter_on_exit() {
    print!("\nPress Enter to exit...");
    let _ = io::stdout().flush();
    let mut b = [0u8; 1];
    let _ = io::stdin().read(&mut b);
}

fn detect_tailscale_domain() -> String {
    if let Ok(d) = env::var("TAILSCALE_DOMAIN") {
        if !d.is_empty() {
            return d;
        }
    }
    let reg_d = win32::query_user_reg("TAILSCALE_DOMAIN");
    if !reg_d.is_empty() {
        return reg_d;
    }
    let ts_bin = env::var("TAILSCALE_BIN")
        .ok()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let pf = env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".to_string());
            Path::new(&pf).join("Tailscale").join("tailscale.exe")
        });
    if ts_bin.is_file() {
        if let Ok(out) = Command::new(&ts_bin)
            .args(["status", "--json"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if out.status.success() {
                let txt = String::from_utf8_lossy(&out.stdout);
                if let Some(parsed) = json::parse_json(&txt) {
                    if let Some(dns) = parsed.get("Self").and_then(|s| s.get_str("DNSName")) {
                        let domain = dns.trim_end_matches('.').to_string();
                        if !domain.is_empty() {
                            win32::set_user_reg("TAILSCALE_DOMAIN", &domain);
                            return domain;
                        }
                    }
                }
            }
        }
    }
    String::new()
}

fn forward_pipe<R: Read + Send + 'static>(
    mut reader: R,
    to_stderr: bool,
    logger: Option<RotatingLogWriter>,
) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            let chunk = &buf[..n];
            if to_stderr {
                let _ = io::stderr().write_all(chunk);
                let _ = io::stderr().flush();
            } else {
                let _ = io::stdout().write_all(chunk);
                let _ = io::stdout().flush();
            }
            if let Some(ref lf) = logger {
                lf.write_bytes(chunk, MAX_RUNNER_LOG_BYTES);
            }
        }
    })
}

fn main() {
    let flags = match parse_cli_args(env::args().skip(1)) {
        Ok(f) => f,
        Err(err) => {
            eprintln!("Error: {}\n", err);
            print_usage();
            process::exit(2);
        }
    };

    if flags.help {
        print_usage();
        return;
    }
    if flags.version {
        println!("ComputerMCP.exe v{} (Rust Win32 Native Supervisor)", VERSION);
        return;
    }
    if flags.status {
        check_status(flags.gui_port);
    }
    if flags.headless {
        win32::hide_console_window();
    }

    print_banner();

    if is_server_already_running(flags.port, flags.gui_port) {
        println!(
            "[+] Computer MCP is already running (dashboard http://127.0.0.1:{}/).",
            flags.gui_port
        );
        println!("    Not starting a second copy. Close this window; the running server is unaffected.");
        if flags.open && !flags.no_open && !flags.headless {
            open_browser(&format!("http://127.0.0.1:{}/", flags.gui_port));
        }
        if !flags.headless && win32::has_console_window() {
            thread::sleep(Duration::from_secs(6));
        }
        process::exit(0);
    }

    let node_path = match find_node() {
        Ok(p) => p,
        Err(e) => {
            println!("[-] Error: {}", e);
            println!("    Please install Node.js from https://nodejs.org or ensure node.exe is in PATH.");
            wait_for_enter_on_exit();
            process::exit(1);
        }
    };

    let project_root = match find_project_root(&flags.workspace) {
        Ok(p) => p,
        Err(e) => {
            println!("[-] Error: {}", e);
            wait_for_enter_on_exit();
            process::exit(1);
        }
    };

    if !flags.workspace.is_empty() {
        let ws_path = canonical_or_clean(Path::new(&flags.workspace));
        if ws_path.is_dir() {
            env::set_var("WORKSPACE_ROOT", &ws_path);
        }
    } else if env::var("WORKSPACE_ROOT").unwrap_or_default().is_empty() {
        let user_ws = win32::query_user_reg("WORKSPACE_ROOT");
        if !user_ws.is_empty() && Path::new(&user_ws).is_dir() {
            env::set_var("WORKSPACE_ROOT", &user_ws);
        } else {
            let ctrl_ws = project_root.join("ControlWorkspace");
            if ctrl_ws.is_dir() {
                env::set_var("WORKSPACE_ROOT", &ctrl_ws);
            } else {
                env::set_var("WORKSPACE_ROOT", &project_root);
            }
        }
    }

    let bridge_key = ensure_bridge_key();

    let tailscale_domain = detect_tailscale_domain();
    if !tailscale_domain.is_empty() {
        env::set_var("TAILSCALE_DOMAIN", &tailscale_domain);
    }

    let mut ngrok_domain = env::var("NGROK_DOMAIN").unwrap_or_default();
    if ngrok_domain.is_empty() {
        ngrok_domain = win32::query_user_reg("NGROK_DOMAIN");
        if !ngrok_domain.is_empty() {
            env::set_var("NGROK_DOMAIN", &ngrok_domain);
        }
    }

    let configured_dsh = env::var("DSH_HOME")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| win32::query_user_reg("DSH_HOME"));
    let dsh_candidates = default_dsh_candidates(&project_root);
    let effective_dsh = resolve_effective_dsh_home(&configured_dsh, &project_root, &dsh_candidates);
    env::set_var("DSH_HOME", &effective_dsh);

    let mut tunnel_provider = env::var("TUNNEL_PROVIDER")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| win32::query_user_reg("TUNNEL_PROVIDER"));
    if tunnel_provider.is_empty() {
        if !tailscale_domain.is_empty() {
            tunnel_provider = "tailscale".to_string();
        } else if !ngrok_domain.is_empty() {
            tunnel_provider = "ngrok".to_string();
        } else {
            tunnel_provider = "local".to_string();
        }
    } else if tunnel_provider == "tailscale" && tailscale_domain.is_empty() {
        println!("[!] Tailscale is not installed or signed in yet — falling back to Local/LAN mode.");
        println!("    Sign in to Tailscale and restart ComputerMCP.exe anytime to enable Cloud HTTPS Funnel.");
        tunnel_provider = "local".to_string();
    }
    env::set_var("TUNNEL_PROVIDER", &tunnel_provider);

    let mut docker_disabled = env::var("BRIDGE_DOCKER_DISABLED")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| win32::query_user_reg("BRIDGE_DOCKER_DISABLED"));
    if docker_disabled.is_empty() && which_in_path("docker.exe").is_none() && which_in_path("docker").is_none() {
        let pf = env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".to_string());
        let desktop_exe = Path::new(&pf).join("Docker").join("Docker").join("Docker Desktop.exe");
        if !desktop_exe.is_file() {
            docker_disabled = "1".to_string();
        }
    }
    if !docker_disabled.is_empty() {
        env::set_var("BRIDGE_DOCKER_DISABLED", &docker_disabled);
    }

    if !flags.policy.is_empty() {
        env::set_var("BRIDGE_APPROVAL_POLICY", &flags.policy);
    } else if env::var("BRIDGE_APPROVAL_POLICY").unwrap_or_default().is_empty() {
        env::set_var("BRIDGE_APPROVAL_POLICY", "auto");
    }

    env::set_var("PORT", flags.port.to_string());
    env::set_var("GUI_PORT", flags.gui_port.to_string());
    env::set_var("BRIDGE_SUPERVISED", "1");
    env::set_var("BRIDGE_SUPERVISOR_PID", process::id().to_string());

    let shown_domain = if tunnel_provider == "ngrok" && !ngrok_domain.is_empty() {
        ngrok_domain.clone()
    } else if tunnel_provider == "local" || tailscale_domain.is_empty() {
        format!("127.0.0.1:{} (Local/LAN mode)", flags.port)
    } else {
        tailscale_domain.clone()
    };

    println!("[+] Node Runtime:     {}", node_path.display());
    println!("[+] Project Root:     {}", project_root.display());
    println!("[+] Bridge Port:      {}", flags.port);
    println!(
        "[+] Dashboard Port:   {} (http://127.0.0.1:{}/)",
        flags.gui_port, flags.gui_port
    );
    println!("[+] Tunnel Endpoint:  {}", shown_domain);
    if bridge_key.len() >= 64 {
        println!("[+] 24/7 Key Digest:  {}...{}", &bridge_key[..8], &bridge_key[56..]);
    }
    println!("[+] Supervisor Mode:  Resilient Win32 JobObject (Code 75 reload & auto-recovery)");
    println!("------------------------------------------------------------------");

    win32::install_ctrl_handler();

    let mut stop_browser = Arc::new(AtomicBool::new(false));
    if flags.open && !flags.no_open {
        let sb = Arc::clone(&stop_browser);
        let gp = flags.gui_port;
        thread::spawn(move || auto_open_dashboard(gp, sb));
    }

    let logger = env::current_exe().ok().and_then(|exe| {
        let log_dir = exe.parent()?.join("logs");
        let _ = fs::create_dir_all(&log_dir);
        RotatingLogWriter::open(log_dir.join("runner.log"), MAX_RUNNER_LOG_BYTES).ok()
    });

    let log_line = |msg: &str| {
        print!("{}", msg);
        let _ = io::stdout().flush();
        if let Some(ref lf) = logger {
            let trimmed = msg.trim_start_matches(&['\r', '\n'][..]);
            let formatted = format!("{}{}", win32::local_timestamp_prefix(), trimmed);
            lf.write_bytes(formatted.as_bytes(), MAX_RUNNER_LOG_BYTES);
        }
    };

    log_line(&format!(
        "[Supervisor] ComputerMCP.exe v{} started (pid {})\n",
        VERSION,
        process::id()
    ));

    let job_guard = win32::JobGuard::new();
    let mut last_exit_code: i32 = -1;

    loop {
        if last_exit_code != 75 && is_server_already_running(flags.port, flags.gui_port) {
            log_line(&format!(
                "[Supervisor] Active Computer MCP detected on :{}/:{}. Exiting duplicate supervisor cleanly.\n",
                flags.port, flags.gui_port
            ));
            process::exit(0);
        }

        let run_hidden = flags.headless || !win32::has_console_window();
        let mut cmd = Command::new(&node_path);
        cmd.arg("launcher.mjs")
            .current_dir(&project_root)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if run_hidden {
            cmd.stdin(Stdio::null()).creation_flags(CREATE_NO_WINDOW);
        } else {
            cmd.stdin(Stdio::inherit());
        }

        let started_at = Instant::now();
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                log_line(&format!("[-] Failed to start launcher.mjs: {}\n", e));
                thread::sleep(Duration::from_secs(3));
                continue;
            }
        };

        if let Some(ref jg) = job_guard {
            jg.assign(child.as_raw_handle());
        }

        let child_pid = child.id();
        log_line(&format!(
            "[Supervisor] launcher.mjs started (pid {}, hidden={})\n",
            child_pid, run_hidden
        ));

        let out_thread = child
            .stdout
            .take()
            .map(|p| forward_pipe(p, false, logger.clone()));
        let err_thread = child
            .stderr
            .take()
            .map(|p| forward_pipe(p, true, logger.clone()));

        let exit_code: i32 = loop {
            if win32::ctrl_received() {
                log_line("\n[Supervisor] Received console stop signal. Stopping server cleanly...\n");
                stop_browser.store(true, Ordering::Relaxed);
                let deadline = Instant::now() + Duration::from_secs(3);
                let mut exited = false;
                while Instant::now() < deadline {
                    if let Ok(Some(_)) = child.try_wait() {
                        exited = true;
                        break;
                    }
                    thread::sleep(Duration::from_millis(80));
                }
                if !exited {
                    let _ = Command::new("taskkill")
                        .args(["/PID", &child_pid.to_string(), "/T", "/F"])
                        .creation_flags(CREATE_NO_WINDOW)
                        .status();
                    if let Some(ref jg) = job_guard {
                        jg.terminate(0);
                    }
                    let _ = child.kill();
                }
                process::exit(0);
            }

            match child.try_wait() {
                Ok(Some(status)) => break status.code().unwrap_or(1),
                Ok(None) => thread::sleep(Duration::from_millis(100)),
                Err(_) => break 1,
            }
        };

        stop_browser.store(true, Ordering::Relaxed);
        if let Some(t) = out_thread {
            let _ = t.join();
        }
        if let Some(t) = err_thread {
            let _ = t.join();
        }

        last_exit_code = exit_code;
        let uptime_secs = started_at.elapsed().as_secs();

        if exit_code != 75 {
            let grace = Instant::now() + Duration::from_millis(1200);
            while Instant::now() < grace {
                if win32::ctrl_received() {
                    log_line("\n[Supervisor] Received stop signal after launcher exit. Stopping.\n");
                    process::exit(0);
                }
                thread::sleep(Duration::from_millis(80));
            }
            if is_server_already_running(flags.port, flags.gui_port) {
                log_line(&format!(
                    "\n[Supervisor] Another Computer MCP instance owns :{}/:{} after exit code {}. Exiting duplicate supervisor.\n",
                    flags.port, flags.gui_port, exit_code
                ));
                process::exit(0);
            }
        }

        if exit_code == 75 {
            log_line(&format!(
                "\n[Supervisor] Dashboard requested restart (Code 75) after {}s. Restarting launcher.mjs in place...\n",
                uptime_secs
            ));
            stop_browser = Arc::new(AtomicBool::new(false));
            thread::sleep(Duration::from_millis(400));
            continue;
        }

        if exit_code != 0 {
            log_line(&format!(
                "\n[Supervisor] launcher.mjs exited with code {} after {}s. Auto-recovering in 3s...\n",
                exit_code, uptime_secs
            ));
            stop_browser = Arc::new(AtomicBool::new(false));
            thread::sleep(Duration::from_secs(3));
            continue;
        }

        log_line(&format!(
            "\n[Supervisor] launcher.mjs exited with code 0 after {}s. Restarting in 3s to keep the server online...\n",
            uptime_secs
        ));
        stop_browser = Arc::new(AtomicBool::new(false));
        thread::sleep(Duration::from_secs(3));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_reg_query_output_preserves_spaces() {
        let sample = "\r\nHKEY_CURRENT_USER\\Environment\r\n    WORKSPACE_ROOT    REG_SZ    C:\\Workspace\\Computer MCP\r\n    DSH_HOME    REG_EXPAND_SZ    C:\\Program Files\\Deepseek Harness\r\n";
        assert_eq!(
            parse_reg_query_output(sample, "WORKSPACE_ROOT"),
            r"C:\Workspace\Computer MCP"
        );
        assert_eq!(
            parse_reg_query_output(sample, "DSH_HOME"),
            r"C:\Program Files\Deepseek Harness"
        );
        assert_eq!(
            parse_reg_query_output(sample, "WORKSPACE"),
            "",
            "prefix collision should not match WORKSPACE_ROOT"
        );
    }

    #[test]
    fn test_resolve_effective_dsh_home_finds_hyphen_or_underscore_repo() {
        let tmp = env::temp_dir().join(format!("mcp_runner_test_{}", process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let portable_dir = tmp.join("ComputerMCP-Portable");
        let hyphen_dsh = tmp.join("Deepseek-harness");
        fs::create_dir_all(&portable_dir).unwrap();
        fs::create_dir_all(&hyphen_dsh).unwrap();
        fs::write(hyphen_dsh.join("tsconfig.json"), b"{}").unwrap();

        let cands = vec![hyphen_dsh.clone(), tmp.join("Deepseek_harness")];
        assert_eq!(
            resolve_effective_dsh_home("", &portable_dir, &cands),
            hyphen_dsh
        );
        assert_eq!(
            resolve_effective_dsh_home(&portable_dir.to_string_lossy(), &portable_dir, &[hyphen_dsh.clone()]),
            hyphen_dsh
        );
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_cli_flags_support_single_and_double_dash_and_equals() {
        let f = parse_cli_args(["-status", "--gui-port", "8799", "--open=false", "-port=8798"]).unwrap();
        assert!(f.status);
        assert_eq!(f.gui_port, 8799);
        assert_eq!(f.port, 8798);
        assert!(!f.open);
    }

    #[test]
    fn test_rotating_log_writer_rotates_at_threshold() {
        let tmp = env::temp_dir().join(format!("mcp_runner_log_{}", process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let log_path = tmp.join("runner.log");
        let writer = RotatingLogWriter::open(log_path.clone(), 64).unwrap();
        writer.write_bytes(&[b'a'; 50], 64);
        writer.write_bytes(&[b'b'; 30], 64);
        assert!(tmp.join("runner.log.1").is_file());
        assert_eq!(fs::metadata(&log_path).unwrap().len(), 30);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_win32_csprng_and_timestamp() {
        let k1 = win32::csprng_hex_32();
        let k2 = win32::csprng_hex_32();
        assert_eq!(k1.len(), 64);
        assert_ne!(k1, k2);
        let ts = win32::local_timestamp_prefix();
        assert_eq!(ts.len(), 20);
    }

    #[test]
    fn test_iphlpapi_detects_ipv4_and_ipv6_listeners_instantly() {
        let l4 = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let p4 = l4.local_addr().unwrap().port();
        assert!(win32::is_local_tcp_port_listening(p4));
        drop(l4);

        if let Ok(l6) = std::net::TcpListener::bind("[::1]:0") {
            let p6 = l6.local_addr().unwrap().port();
            assert!(win32::is_local_tcp_port_listening(p6));
        }
    }
}
