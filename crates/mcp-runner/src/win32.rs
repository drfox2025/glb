//! Minimal, zero-dependency Win32 bindings linking ONLY `kernel32.dll` at PE load time
//! and resolving `user32`, `advapi32`, `bcrypt`, and `iphlpapi` lazily via `LoadLibraryA` /
//! `GetProcAddress` (matching Go's `NewLazyDLL` so CLI invocations avoid loading GDI/Registry/Crypto DLLs).

#![allow(non_snake_case, non_camel_case_types, clippy::upper_case_acronyms)]

use std::ffi::OsStr;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::io::RawHandle;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};

type HANDLE = *mut core::ffi::c_void;
type HMODULE = *mut core::ffi::c_void;
type FARPROC = *const core::ffi::c_void;
type HKEY = isize;
type HWND = isize;
type BOOL = i32;
type DWORD = u32;
type WORD = u16;
type LSTATUS = i32;

const HKEY_CURRENT_USER: HKEY = 0x8000_0001u32 as i32 as isize;
const KEY_READ: DWORD = 0x20019;
const KEY_SET_VALUE: DWORD = 0x0002;
const REG_SZ: DWORD = 1;
const REG_EXPAND_SZ: DWORD = 2;
const ERROR_SUCCESS: LSTATUS = 0;
const SW_HIDE: i32 = 0;
const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;

const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: i32 = 9;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: DWORD = 0x0000_2000;
const JOB_OBJECT_LIMIT_BREAKAWAY_OK: DWORD = 0x0000_0800;
const MIB_TCP_STATE_LISTEN: u32 = 2;
const ERROR_INSUFFICIENT_BUFFER: DWORD = 122;

#[repr(C)]
struct SYSTEMTIME {
    wYear: WORD,
    wMonth: WORD,
    wDayOfWeek: WORD,
    wDay: WORD,
    wHour: WORD,
    wMinute: WORD,
    wSecond: WORD,
    wMilliseconds: WORD,
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
struct IO_COUNTERS {
    ReadOperationCount: u64,
    WriteOperationCount: u64,
    OtherOperationCount: u64,
    ReadTransferCount: u64,
    WriteTransferCount: u64,
    OtherTransferCount: u64,
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    PerProcessUserTimeLimit: i64,
    PerJobUserTimeLimit: i64,
    LimitFlags: DWORD,
    MinimumWorkingSetSize: usize,
    MaximumWorkingSetSize: usize,
    ActiveProcessLimit: DWORD,
    Affinity: usize,
    PriorityClass: DWORD,
    SchedulingClass: DWORD,
}

#[repr(C)]
#[derive(Copy, Clone, Default)]
struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION,
    IoInfo: IO_COUNTERS,
    ProcessMemoryLimit: usize,
    JobMemoryLimit: usize,
    PeakProcessMemoryUsed: usize,
    PeakJobMemoryUsed: usize,
}

type ConsoleCtrlHandler = unsafe extern "system" fn(ctrl_type: DWORD) -> BOOL;
type FnShowWindow = unsafe extern "system" fn(hWnd: HWND, nCmdShow: i32) -> BOOL;
type FnRegOpenKeyExW = unsafe extern "system" fn(
    hKey: HKEY,
    lpSubKey: *const u16,
    ulOptions: DWORD,
    samDesired: DWORD,
    phkResult: *mut HKEY,
) -> LSTATUS;
type FnRegQueryValueExW = unsafe extern "system" fn(
    hKey: HKEY,
    lpValueName: *const u16,
    lpReserved: *const DWORD,
    lpType: *mut DWORD,
    lpData: *mut u8,
    lpcbData: *mut DWORD,
) -> LSTATUS;
type FnRegSetValueExW = unsafe extern "system" fn(
    hKey: HKEY,
    lpValueName: *const u16,
    Reserved: DWORD,
    dwType: DWORD,
    lpData: *const u8,
    cbData: DWORD,
) -> LSTATUS;
type FnRegCloseKey = unsafe extern "system" fn(hKey: HKEY) -> LSTATUS;
type FnBCryptGenRandom = unsafe extern "system" fn(
    hAlgorithm: HANDLE,
    pbBuffer: *mut u8,
    cbBuffer: u32,
    dwFlags: u32,
) -> i32;
type FnGetTcpTable = unsafe extern "system" fn(pTcpTable: *mut u8, pdwSize: *mut DWORD, bOrder: BOOL) -> DWORD;
type FnGetTcp6Table = unsafe extern "system" fn(TcpTable: *mut u8, SizePointer: *mut DWORD, Order: BOOL) -> DWORD;

#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryA(lpLibFileName: *const u8) -> HMODULE;
    fn GetProcAddress(hModule: HMODULE, lpProcName: *const u8) -> FARPROC;
    fn GetConsoleWindow() -> HWND;
    fn GetLocalTime(lpSystemTime: *mut SYSTEMTIME);
    fn ExpandEnvironmentStringsW(lpSrc: *const u16, lpDst: *mut u16, nSize: DWORD) -> DWORD;
    fn SetConsoleCtrlHandler(HandlerRoutine: Option<ConsoleCtrlHandler>, Add: BOOL) -> BOOL;
    fn CreateJobObjectW(lpJobAttributes: *const core::ffi::c_void, lpName: *const u16) -> HANDLE;
    fn SetInformationJobObject(
        hJob: HANDLE,
        JobObjectInformationClass: i32,
        lpJobObjectInformation: *const core::ffi::c_void,
        cbJobObjectInformationLength: DWORD,
    ) -> BOOL;
    fn AssignProcessToJobObject(hJob: HANDLE, hProcess: HANDLE) -> BOOL;
    fn TerminateJobObject(hJob: HANDLE, uExitCode: u32) -> BOOL;
    fn CloseHandle(hObject: HANDLE) -> BOOL;
}

unsafe fn lazy_proc(dll_nul: &[u8], sym_nul: &[u8]) -> Option<FARPROC> {
    let h = LoadLibraryA(dll_nul.as_ptr());
    if h.is_null() {
        return None;
    }
    let p = GetProcAddress(h, sym_nul.as_ptr());
    if p.is_null() {
        None
    } else {
        Some(p)
    }
}

static CTRL_RECEIVED: AtomicBool = AtomicBool::new(false);

unsafe extern "system" fn console_ctrl_handler(_ctrl_type: DWORD) -> BOOL {
    CTRL_RECEIVED.store(true, Ordering::SeqCst);
    1
}

pub fn install_ctrl_handler() {
    unsafe {
        let _ = SetConsoleCtrlHandler(Some(console_ctrl_handler), 1);
    }
}

pub fn ctrl_received() -> bool {
    CTRL_RECEIVED.load(Ordering::SeqCst)
}

fn to_wide_nul(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

pub fn query_user_reg(name: &str) -> String {
    unsafe {
        let Some(p_open) = lazy_proc(b"advapi32.dll\0", b"RegOpenKeyExW\0") else {
            return String::new();
        };
        let Some(p_query) = lazy_proc(b"advapi32.dll\0", b"RegQueryValueExW\0") else {
            return String::new();
        };
        let Some(p_close) = lazy_proc(b"advapi32.dll\0", b"RegCloseKey\0") else {
            return String::new();
        };
        let reg_open: FnRegOpenKeyExW = core::mem::transmute(p_open);
        let reg_query: FnRegQueryValueExW = core::mem::transmute(p_query);
        let reg_close: FnRegCloseKey = core::mem::transmute(p_close);

        let subkey = to_wide_nul("Environment");
        let val_name = to_wide_nul(name);
        let mut hkey: HKEY = 0;
        if reg_open(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_READ, &mut hkey) != ERROR_SUCCESS {
            return String::new();
        }
        let mut reg_type: DWORD = 0;
        let mut cb_data: DWORD = 0;
        let st1 = reg_query(
            hkey,
            val_name.as_ptr(),
            null(),
            &mut reg_type,
            null_mut(),
            &mut cb_data,
        );
        if st1 != ERROR_SUCCESS || cb_data == 0 || (reg_type != REG_SZ && reg_type != REG_EXPAND_SZ) {
            let _ = reg_close(hkey);
            return String::new();
        }
        let word_len = ((cb_data as usize) + 1) / 2;
        let mut buf: Vec<u16> = vec![0u16; word_len + 1];
        let mut actual_cb = (word_len * 2) as DWORD;
        let st2 = reg_query(
            hkey,
            val_name.as_ptr(),
            null(),
            &mut reg_type,
            buf.as_mut_ptr() as *mut u8,
            &mut actual_cb,
        );
        let _ = reg_close(hkey);
        if st2 != ERROR_SUCCESS {
            return String::new();
        }

        if reg_type == REG_EXPAND_SZ {
            let needed = ExpandEnvironmentStringsW(buf.as_ptr(), null_mut(), 0);
            if needed > 0 {
                let mut exp: Vec<u16> = vec![0u16; needed as usize];
                let written = ExpandEnvironmentStringsW(buf.as_ptr(), exp.as_mut_ptr(), needed);
                if written > 0 {
                    buf = exp;
                }
            }
        }

        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        std::ffi::OsString::from_wide(&buf[..end])
            .to_string_lossy()
            .trim()
            .to_string()
    }
}

pub fn set_user_reg(name: &str, value: &str) {
    unsafe {
        let (Some(p_open), Some(p_set), Some(p_close)) = (
            lazy_proc(b"advapi32.dll\0", b"RegOpenKeyExW\0"),
            lazy_proc(b"advapi32.dll\0", b"RegSetValueExW\0"),
            lazy_proc(b"advapi32.dll\0", b"RegCloseKey\0"),
        ) else {
            return;
        };
        let reg_open: FnRegOpenKeyExW = core::mem::transmute(p_open);
        let reg_set: FnRegSetValueExW = core::mem::transmute(p_set);
        let reg_close: FnRegCloseKey = core::mem::transmute(p_close);

        let subkey = to_wide_nul("Environment");
        let val_name = to_wide_nul(name);
        let wide_val = to_wide_nul(value);
        let mut hkey: HKEY = 0;
        if reg_open(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_SET_VALUE, &mut hkey) == ERROR_SUCCESS {
            let _ = reg_set(
                hkey,
                val_name.as_ptr(),
                0,
                REG_SZ,
                wide_val.as_ptr() as *const u8,
                (wide_val.len() * 2) as DWORD,
            );
            let _ = reg_close(hkey);
        }
    }
}

pub fn csprng_hex_32() -> String {
    let mut bytes = [0u8; 32];
    let status = unsafe {
        match lazy_proc(b"bcrypt.dll\0", b"BCryptGenRandom\0") {
            Some(p) => {
                let gen_fn: FnBCryptGenRandom = core::mem::transmute(p);
                gen_fn(
                    null_mut(),
                    bytes.as_mut_ptr(),
                    bytes.len() as u32,
                    BCRYPT_USE_SYSTEM_PREFERRED_RNG,
                )
            }
            None => -1,
        }
    };
    if status != 0 {
        let seed = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0x9e37_79b9_7f4a_7c15)
            ^ (std::process::id() as u64);
        let mut x = seed;
        for b in &mut bytes {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            *b = (x & 0xff) as u8;
        }
    }
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(64);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn has_console_window() -> bool {
    unsafe { GetConsoleWindow() != 0 }
}

pub fn hide_console_window() {
    unsafe {
        let hwnd = GetConsoleWindow();
        if hwnd != 0 {
            if let Some(p) = lazy_proc(b"user32.dll\0", b"ShowWindow\0") {
                let show_win: FnShowWindow = core::mem::transmute(p);
                let _ = show_win(hwnd, SW_HIDE);
            }
        }
    }
}

pub fn local_timestamp_prefix() -> String {
    unsafe {
        let mut st = SYSTEMTIME {
            wYear: 0,
            wMonth: 0,
            wDayOfWeek: 0,
            wDay: 0,
            wHour: 0,
            wMinute: 0,
            wSecond: 0,
            wMilliseconds: 0,
        };
        GetLocalTime(&mut st);
        format!(
            "{:04}-{:02}-{:02} {:02}:{:02}:{:02} ",
            st.wYear, st.wMonth, st.wDay, st.wHour, st.wMinute, st.wSecond
        )
    }
}

pub fn listening_local_tcp_ports() -> Vec<u16> {
    let mut ports = Vec::with_capacity(64);
    unsafe {
        if let Some(p4) = lazy_proc(b"iphlpapi.dll\0", b"GetTcpTable\0") {
            let get_tcp4: FnGetTcpTable = core::mem::transmute(p4);
            let mut size4: DWORD = 0;
            let rc1 = get_tcp4(null_mut(), &mut size4, 0);
            if (rc1 == ERROR_INSUFFICIENT_BUFFER || rc1 == 0) && size4 >= 4 {
                let mut buf = vec![0u8; (size4 as usize) + 256];
                let mut actual = buf.len() as DWORD;
                if get_tcp4(buf.as_mut_ptr(), &mut actual, 0) == 0 && (actual as usize) >= 4 {
                    let count = u32::from_ne_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
                    for i in 0..count {
                        let off = 4 + i * 20;
                        if off + 20 > buf.len() {
                            break;
                        }
                        let state = u32::from_ne_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]]);
                        if state == MIB_TCP_STATE_LISTEN {
                            let raw_port = u32::from_ne_bytes([
                                buf[off + 8],
                                buf[off + 9],
                                buf[off + 10],
                                buf[off + 11],
                            ]);
                            let port = u16::from_be((raw_port & 0xFFFF) as u16);
                            if !ports.contains(&port) {
                                ports.push(port);
                            }
                        }
                    }
                }
            }
        }

        if let Some(p6) = lazy_proc(b"iphlpapi.dll\0", b"GetTcp6Table\0") {
            let get_tcp6: FnGetTcp6Table = core::mem::transmute(p6);
            let mut size6: DWORD = 0;
            let rc6 = get_tcp6(null_mut(), &mut size6, 0);
            if (rc6 == ERROR_INSUFFICIENT_BUFFER || rc6 == 0) && size6 >= 4 {
                let mut buf6 = vec![0u8; (size6 as usize) + 512];
                let mut actual6 = buf6.len() as DWORD;
                if get_tcp6(buf6.as_mut_ptr(), &mut actual6, 0) == 0 && (actual6 as usize) >= 4 {
                    let count6 = u32::from_ne_bytes([buf6[0], buf6[1], buf6[2], buf6[3]]) as usize;
                    for i in 0..count6 {
                        let off = 4 + i * 52;
                        if off + 52 > buf6.len() {
                            break;
                        }
                        let state = u32::from_ne_bytes([buf6[off], buf6[off + 1], buf6[off + 2], buf6[off + 3]]);
                        if state == MIB_TCP_STATE_LISTEN {
                            let raw_port = u32::from_ne_bytes([
                                buf6[off + 24],
                                buf6[off + 25],
                                buf6[off + 26],
                                buf6[off + 27],
                            ]);
                            let port = u16::from_be((raw_port & 0xFFFF) as u16);
                            if !ports.contains(&port) {
                                ports.push(port);
                            }
                        }
                    }
                }
            }
        }
    }
    ports
}

#[cfg(test)]
pub fn is_local_tcp_port_listening(port: u16) -> bool {
    listening_local_tcp_ports().contains(&port)
}

pub struct JobGuard {
    handle: HANDLE,
}

impl JobGuard {
    pub fn new() -> Option<Self> {
        unsafe {
            let h = CreateJobObjectW(null(), null());
            if h.is_null() {
                return None;
            }
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags =
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            let ok = SetInformationJobObject(
                h,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                &info as *const _ as *const core::ffi::c_void,
                core::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as DWORD,
            );
            if ok == 0 {
                let _ = CloseHandle(h);
                return None;
            }
            Some(Self { handle: h })
        }
    }

    pub fn assign(&self, proc_handle: RawHandle) {
        unsafe {
            let _ = AssignProcessToJobObject(self.handle, proc_handle as HANDLE);
        }
    }

    pub fn terminate(&self, exit_code: u32) {
        unsafe {
            let _ = TerminateJobObject(self.handle, exit_code);
        }
    }
}

impl Drop for JobGuard {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                let _ = CloseHandle(self.handle);
            }
        }
    }
}
