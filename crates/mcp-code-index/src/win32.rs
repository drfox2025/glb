//! Win32 FindFirstFileExW (FindExInfoBasic + FIND_FIRST_EX_LARGE_FETCH) source walker
//! and lazy iphlpapi.dll GetTcpTable / GetTcp6Table instant loopback listener probe.

use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::ptr::null_mut;
use std::sync::OnceLock;

#[repr(C)]
#[derive(Copy, Clone)]
struct FileTime {
    low: u32,
    high: u32,
}

#[repr(C)]
struct Win32FindDataW {
    file_attributes: u32,
    creation_time: FileTime,
    last_access_time: FileTime,
    last_write_time: FileTime,
    file_size_high: u32,
    file_size_low: u32,
    reserved0: u32,
    reserved1: u32,
    file_name: [u16; 260],
    alternate_file_name: [u16; 14],
}

const INVALID_HANDLE_VALUE: isize = -1;
const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
const FIND_EX_INFO_BASIC: i32 = 1;
const FIND_EX_SEARCH_NAME_MATCH: i32 = 0;
const FIND_FIRST_EX_LARGE_FETCH: u32 = 2;
const MAX_SOURCE_FILE_BYTES: u64 = 4 * 1024 * 1024;

#[link(name = "kernel32")]
extern "system" {
    fn FindFirstFileExW(
        lp_file_name: *const u16,
        f_info_level_id: i32,
        lp_find_file_data: *mut Win32FindDataW,
        f_search_op: i32,
        lp_search_filter: *mut c_void,
        dw_additional_flags: u32,
    ) -> isize;
    fn FindNextFileW(h_find_file: isize, lp_find_file_data: *mut Win32FindDataW) -> i32;
    fn FindClose(h_find_file: isize) -> i32;
    fn LoadLibraryA(lp_lib_file_name: *const u8) -> *mut c_void;
    fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *mut c_void;
}

#[derive(Clone, Debug)]
pub struct SourceFileStat {
    pub rel_path: String,
    pub abs_path: PathBuf,
    pub ext: String,
    pub size: u64,
    pub mtime_100ns: u64,
}

fn is_ignored_dir(name: &str) -> bool {
    if name.starts_with('.') {
        return true;
    }
    matches!(
        name,
        "node_modules"
            | "dist"
            | "build"
            | "target"
            | "coverage"
            | "__pycache__"
            | "ComputerMCP-Portable"
            | "gemini_cloud_images"
            | "qwen_studio_outputs"
            | "vc_screenshots"
            | "Transfers"
            | "scratch"
            | "_archive"
    )
}

pub fn normalize_source_ext(file_name: &str) -> Option<&'static str> {
    let dot = file_name.rfind('.')?;
    let ext = &file_name[dot..];
    if ext.eq_ignore_ascii_case(".mjs") {
        Some(".mjs")
    } else if ext.eq_ignore_ascii_case(".js") {
        Some(".js")
    } else if ext.eq_ignore_ascii_case(".cjs") {
        Some(".cjs")
    } else if ext.eq_ignore_ascii_case(".ts") {
        Some(".ts")
    } else if ext.eq_ignore_ascii_case(".tsx") {
        Some(".tsx")
    } else if ext.eq_ignore_ascii_case(".jsx") {
        Some(".jsx")
    } else if ext.eq_ignore_ascii_case(".py") {
        Some(".py")
    } else if ext.eq_ignore_ascii_case(".rs") {
        Some(".rs")
    } else if ext.eq_ignore_ascii_case(".go") {
        Some(".go")
    } else if ext.eq_ignore_ascii_case(".java") {
        Some(".java")
    } else if ext.eq_ignore_ascii_case(".c") {
        Some(".c")
    } else if ext.eq_ignore_ascii_case(".cpp") {
        Some(".cpp")
    } else if ext.eq_ignore_ascii_case(".h") {
        Some(".h")
    } else if ext.eq_ignore_ascii_case(".hpp") {
        Some(".hpp")
    } else if ext.eq_ignore_ascii_case(".cs") {
        Some(".cs")
    } else {
        None
    }
}

pub fn walk_workspace_sources(root: &Path, max_files: usize) -> Vec<SourceFileStat> {
    let mut out: Vec<SourceFileStat> = Vec::with_capacity(512);
    let mut stack: Vec<(PathBuf, String)> = Vec::with_capacity(64);
    stack.push((root.to_path_buf(), String::new()));

    while let Some((abs_dir, rel_dir)) = stack.pop() {
        if out.len() >= max_files {
            break;
        }
        let mut pattern: Vec<u16> = abs_dir.as_os_str().encode_wide().collect();
        if !pattern.ends_with(&[b'\\' as u16]) && !pattern.ends_with(&[b'/' as u16]) {
            pattern.push(b'\\' as u16);
        }
        pattern.push(b'*' as u16);
        pattern.push(0);

        let mut data: Win32FindDataW = unsafe { core::mem::zeroed() };
        let handle = unsafe {
            FindFirstFileExW(
                pattern.as_ptr(),
                FIND_EX_INFO_BASIC,
                &mut data,
                FIND_EX_SEARCH_NAME_MATCH,
                null_mut(),
                FIND_FIRST_EX_LARGE_FETCH,
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            continue;
        }

        let mut sub_dirs: Vec<(PathBuf, String)> = Vec::new();
        loop {
            let attr = data.file_attributes;
            if (attr & FILE_ATTRIBUTE_REPARSE_POINT) == 0 {
                let len = data
                    .file_name
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(data.file_name.len());
                if len > 0 {
                    let is_dot = (len == 1 && data.file_name[0] == b'.' as u16)
                        || (len == 2 && data.file_name[0] == b'.' as u16 && data.file_name[1] == b'.' as u16);
                    if !is_dot {
                        let name = String::from_utf16_lossy(&data.file_name[..len]);
                        if (attr & FILE_ATTRIBUTE_DIRECTORY) != 0 {
                            if !is_ignored_dir(&name) {
                                let child_rel = if rel_dir.is_empty() {
                                    name.clone()
                                } else {
                                    format!("{}/{}", rel_dir, name)
                                };
                                sub_dirs.push((abs_dir.join(&name), child_rel));
                            }
                        } else if let Some(ext) = normalize_source_ext(&name) {
                            let size = ((data.file_size_high as u64) << 32) | (data.file_size_low as u64);
                            if size <= MAX_SOURCE_FILE_BYTES && out.len() < max_files {
                                let mtime_100ns = ((data.last_write_time.high as u64) << 32)
                                    | (data.last_write_time.low as u64);
                                let child_rel = if rel_dir.is_empty() {
                                    name.clone()
                                } else {
                                    format!("{}/{}", rel_dir, name)
                                };
                                out.push(SourceFileStat {
                                    rel_path: child_rel,
                                    abs_path: abs_dir.join(&name),
                                    ext: ext.to_string(),
                                    size,
                                    mtime_100ns,
                                });
                            }
                        }
                    }
                }
            }
            if unsafe { FindNextFileW(handle, &mut data) } == 0 {
                break;
            }
        }
        unsafe {
            let _ = FindClose(handle);
        }
        // Push in reverse alphabetical order so LIFO stack visits directories alphabetically
        sub_dirs.sort_unstable_by(|a, b| b.1.cmp(&a.1));
        stack.extend(sub_dirs);
    }

    out.sort_unstable_by(|a, b| a.rel_path.cmp(&b.rel_path));
    out
}

// ---------------------------------------------------------------------------
// Zero-SYN Instant Loopback TCP Listener Probe (iphlpapi.dll)
// ---------------------------------------------------------------------------
type GetTcpTableFn = unsafe extern "system" fn(*mut u8, *mut u32, i32) -> u32;
type GetTcp6TableFn = unsafe extern "system" fn(*mut u8, *mut u32, i32) -> u32;

struct IpHlpApi {
    get_tcp4: GetTcpTableFn,
    get_tcp6: Option<GetTcp6TableFn>,
}

static IPHLP_API: OnceLock<Option<IpHlpApi>> = OnceLock::new();

fn get_iphlp() -> Option<&'static IpHlpApi> {
    IPHLP_API
        .get_or_init(|| unsafe {
            let h = LoadLibraryA(b"iphlpapi.dll\0".as_ptr());
            if h.is_null() {
                return None;
            }
            let p4 = GetProcAddress(h, b"GetTcpTable\0".as_ptr());
            if p4.is_null() {
                return None;
            }
            let p6 = GetProcAddress(h, b"GetTcp6Table\0".as_ptr());
            Some(IpHlpApi {
                get_tcp4: core::mem::transmute(p4),
                get_tcp6: if p6.is_null() {
                    None
                } else {
                    Some(core::mem::transmute(p6))
                },
            })
        })
        .as_ref()
}

pub fn is_local_tcp_port_listening(port: u16) -> bool {
    if port == 0 {
        return false;
    }
    let api = match get_iphlp() {
        Some(a) => a,
        None => return true, // conservative fallback if DLL unavailable
    };
    let port_net = (port.swap_bytes()) as u32;
    const MIB_TCP_STATE_LISTEN: u32 = 2;

    unsafe {
        let mut size: u32 = 0;
        let _ = (api.get_tcp4)(null_mut(), &mut size, 0);
        if size >= 4 {
            let mut buf = vec![0u8; (size as usize) + 256];
            let mut cap = buf.len() as u32;
            if (api.get_tcp4)(buf.as_mut_ptr(), &mut cap, 0) == 0 && cap >= 4 {
                let entries = u32::from_ne_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
                // MIB_TCPROW: dwState(4), dwLocalAddr(4), dwLocalPort(4), dwRemoteAddr(4), dwRemotePort(4) = 20 bytes
                for i in 0..entries {
                    let off = 4 + i * 20;
                    if off + 20 > (cap as usize) {
                        break;
                    }
                    let state = u32::from_ne_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]]);
                    let local_port =
                        u32::from_ne_bytes([buf[off + 8], buf[off + 9], buf[off + 10], buf[off + 11]]) & 0xFFFF;
                    if state == MIB_TCP_STATE_LISTEN && local_port == port_net {
                        return true;
                    }
                }
            }
        }

        if let Some(get6) = api.get_tcp6 {
            let mut size6: u32 = 0;
            let _ = get6(null_mut(), &mut size6, 0);
            if size6 >= 4 {
                let mut buf6 = vec![0u8; (size6 as usize) + 512];
                let mut cap6 = buf6.len() as u32;
                if get6(buf6.as_mut_ptr(), &mut cap6, 0) == 0 && cap6 >= 4 {
                    let entries = u32::from_ne_bytes([buf6[0], buf6[1], buf6[2], buf6[3]]) as usize;
                    // MIB_TCP6ROW: State(4), LocalAddr(16), LocalScopeId(4), LocalPort(4), RemoteAddr(16), RemoteScopeId(4), RemotePort(4) = 52 bytes
                    for i in 0..entries {
                        let off = 4 + i * 52;
                        if off + 52 > (cap6 as usize) {
                            break;
                        }
                        let state =
                            u32::from_ne_bytes([buf6[off], buf6[off + 1], buf6[off + 2], buf6[off + 3]]);
                        let local_port = u32::from_ne_bytes([
                            buf6[off + 24],
                            buf6[off + 25],
                            buf6[off + 26],
                            buf6[off + 27],
                        ]) & 0xFFFF;
                        if state == MIB_TCP_STATE_LISTEN && local_port == port_net {
                            return true;
                        }
                    }
                }
            }
        }
    }
    false
}
