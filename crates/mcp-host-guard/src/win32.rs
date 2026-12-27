//! Zero-dependency Win32 Process Enumeration (`CreateToolhelp32Snapshot`),
//! `NtQueryInformationProcess` PEB CommandLine & CurrentDirectory extractor,
//! Delta Process/System CPU & RAM telemetry (`GetProcessTimes`, `GetSystemTimes`, `GlobalMemoryStatusEx`),
//! and Priority/Affinity/EmptyWorkingSet/Terminate controller.

use std::collections::HashMap;
use std::ffi::c_void;
use std::fmt::Write as _;
use std::sync::OnceLock;
use std::time::Instant;

use crate::json::{push_json_str, JsonVal};

const INVALID_HANDLE_VALUE: isize = -1;
const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;

const PROCESS_TERMINATE: u32 = 0x0001;
const PROCESS_VM_READ: u32 = 0x0010;
const PROCESS_SET_QUOTA: u32 = 0x0100;
const PROCESS_SET_INFORMATION: u32 = 0x0200;
const PROCESS_QUERY_INFORMATION: u32 = 0x0400;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
const ABOVE_NORMAL_PRIORITY_CLASS: u32 = 0x0000_8000;

const EPOCH_1601_TO_1970_100NS: u64 = 116_444_736_000_000_000;

#[repr(C)]
#[derive(Copy, Clone, Default)]
pub struct FileTime {
    pub low: u32,
    pub high: u32,
}

impl FileTime {
    pub fn to_u64(self) -> u64 {
        ((self.high as u64) << 32) | (self.low as u64)
    }
}

#[repr(C)]
pub struct ProcessEntry32W {
    pub dw_size: u32,
    pub cnt_usage: u32,
    pub th32_process_id: u32,
    pub th32_default_heap_id: usize,
    pub th32_module_id: u32,
    pub cnt_threads: u32,
    pub th32_parent_process_id: u32,
    pub pc_pri_class_base: i32,
    pub dw_flags: u32,
    pub sz_exe_file: [u16; 260],
}

#[repr(C)]
pub struct ProcessMemoryCounters {
    pub cb: u32,
    pub page_fault_count: u32,
    pub peak_working_set_size: usize,
    pub working_set_size: usize,
    pub quota_peak_paged_pool_usage: usize,
    pub quota_paged_pool_usage: usize,
    pub quota_peak_non_paged_pool_usage: usize,
    pub quota_non_paged_pool_usage: usize,
    pub pagefile_usage: usize,
    pub peak_pagefile_usage: usize,
}

#[repr(C)]
struct ProcessBasicInformation {
    exit_status: isize,
    peb_base_address: usize,
    affinity_mask: usize,
    base_priority: isize,
    unique_process_id: usize,
    inherited_from_unique_process_id: usize,
}

#[repr(C)]
struct SystemInfo {
    oem_id: u32,
    page_size: u32,
    min_app_addr: *mut c_void,
    max_app_addr: *mut c_void,
    active_processor_mask: usize,
    number_of_processors: u32,
    processor_type: u32,
    allocation_granularity: u32,
    processor_level: u16,
    processor_revision: u16,
}

#[repr(C)]
struct MemoryStatusEx {
    dw_length: u32,
    dw_memory_load: u32,
    ull_total_phys: u64,
    ull_avail_phys: u64,
    ull_total_page_file: u64,
    ull_avail_page_file: u64,
    ull_total_virtual: u64,
    ull_avail_virtual: u64,
    ull_avail_extended_virtual: u64,
}

#[link(name = "kernel32")]
extern "system" {
    fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> isize;
    fn Process32FirstW(h_snapshot: isize, lppe: *mut ProcessEntry32W) -> i32;
    fn Process32NextW(h_snapshot: isize, lppe: *mut ProcessEntry32W) -> i32;
    fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> isize;
    fn CloseHandle(h_object: isize) -> i32;
    fn GetCurrentProcessId() -> u32;
    fn GetProcessTimes(
        h_process: isize,
        lp_creation_time: *mut FileTime,
        lp_exit_time: *mut FileTime,
        lp_kernel_time: *mut FileTime,
        lp_user_time: *mut FileTime,
    ) -> i32;
    fn K32GetProcessMemoryInfo(
        process: isize,
        ppsmem_counters: *mut ProcessMemoryCounters,
        cb: u32,
    ) -> i32;
    fn K32EmptyWorkingSet(h_process: isize) -> i32;
    fn ReadProcessMemory(
        h_process: isize,
        lp_base_address: *const c_void,
        lp_buffer: *mut c_void,
        n_size: usize,
        lp_number_of_bytes_read: *mut usize,
    ) -> i32;
    fn SetPriorityClass(h_process: isize, dw_priority_class: u32) -> i32;
    fn GetProcessAffinityMask(
        h_process: isize,
        lp_process_affinity_mask: *mut usize,
        lp_system_affinity_mask: *mut usize,
    ) -> i32;
    fn SetProcessAffinityMask(h_process: isize, dw_process_affinity_mask: usize) -> i32;
    fn TerminateProcess(h_process: isize, u_exit_code: u32) -> i32;
    fn GetSystemInfo(lp_system_info: *mut SystemInfo);
    fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
    fn GetSystemTimes(
        lp_idle_time: *mut FileTime,
        lp_kernel_time: *mut FileTime,
        lp_user_time: *mut FileTime,
    ) -> i32;
    pub fn LoadLibraryA(lp_lib_file_name: *const u8) -> *mut c_void;
    pub fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *mut c_void;
    pub fn GetTickCount() -> u32;
}

type NtQueryInformationProcessFn = unsafe extern "system" fn(
    process_handle: isize,
    process_information_class: u32,
    process_information: *mut c_void,
    process_information_length: u32,
    return_length: *mut u32,
) -> i32;

static NT_QUERY_PROC: OnceLock<Option<NtQueryInformationProcessFn>> = OnceLock::new();

fn get_nt_query_proc() -> Option<NtQueryInformationProcessFn> {
    *NT_QUERY_PROC.get_or_init(|| unsafe {
        let h = LoadLibraryA(b"ntdll.dll\0".as_ptr());
        if h.is_null() {
            return None;
        }
        let p = GetProcAddress(h, b"NtQueryInformationProcess\0".as_ptr());
        if p.is_null() {
            None
        } else {
            Some(core::mem::transmute(p))
        }
    })
}

pub fn logical_cpu_count() -> u32 {
    unsafe {
        let mut si: SystemInfo = core::mem::zeroed();
        GetSystemInfo(&mut si);
        si.number_of_processors.max(1)
    }
}

fn is_default_interesting(name_lower: &str) -> bool {
    matches!(
        name_lower,
        "node.exe"
            | "node"
            | "antigravity.exe"
            | "cmd.exe"
            | "language_server.exe"
            | "language_server"
            | "codex.exe"
            | "codex"
            | "computermcp.exe"
    )
}

fn read_cmdline_via_nt(h_proc: isize) -> Option<String> {
    let nt_fn = get_nt_query_proc()?;
    // ProcessCommandLineInformation = 60 (works with PROCESS_QUERY_LIMITED_INFORMATION alone)
    let mut buf = vec![0u8; 8192];
    let mut ret_len: u32 = 0;
    let status = unsafe { nt_fn(h_proc, 60, buf.as_mut_ptr() as *mut c_void, buf.len() as u32, &mut ret_len) };
    if status != 0 {
        if ret_len > (buf.len() as u32) && ret_len <= 65536 {
            buf.resize(ret_len as usize + 16, 0);
            let st2 = unsafe { nt_fn(h_proc, 60, buf.as_mut_ptr() as *mut c_void, buf.len() as u32, &mut ret_len) };
            if st2 != 0 {
                return None;
            }
        } else {
            return None;
        }
    }
    if buf.len() < 16 {
        return None;
    }
    let byte_len = u16::from_ne_bytes([buf[0], buf[1]]) as usize;
    if byte_len == 0 {
        return Some(String::new());
    }
    let str_ptr = usize::from_ne_bytes([
        buf[8], buf[9], buf[10], buf[11], buf[12], buf[13], buf[14], buf[15],
    ]);
    let base_addr = buf.as_ptr() as usize;
    let end_addr = base_addr + buf.len();
    if str_ptr < base_addr || str_ptr.saturating_add(byte_len) > end_addr {
        return None;
    }
    let offset = str_ptr - base_addr;
    let u16_count = (byte_len / 2).min(640);
    let mut words = Vec::with_capacity(u16_count);
    for i in 0..u16_count {
        let lo = buf[offset + i * 2];
        let hi = buf[offset + i * 2 + 1];
        words.push(u16::from_le_bytes([lo, hi]));
    }
    let mut s = String::from_utf16_lossy(&words);
    if s.chars().count() > 320 {
        s = s.chars().take(320).collect();
    }
    Some(s)
}

unsafe fn read_remote_unicode_string(h_proc: isize, ustr_addr: usize, max_chars: usize) -> Option<String> {
    let mut hdr = [0u8; 16];
    let mut nread: usize = 0;
    if ReadProcessMemory(h_proc, ustr_addr as *const c_void, hdr.as_mut_ptr() as *mut c_void, 16, &mut nread) == 0
        || nread < 16
    {
        return None;
    }
    let byte_len = u16::from_le_bytes([hdr[0], hdr[1]]) as usize;
    if byte_len == 0 {
        return Some(String::new());
    }
    let buf_ptr = usize::from_le_bytes([
        hdr[8], hdr[9], hdr[10], hdr[11], hdr[12], hdr[13], hdr[14], hdr[15],
    ]);
    if buf_ptr == 0 {
        return None;
    }
    let char_count = (byte_len / 2).min(max_chars);
    let mut words = vec![0u16; char_count];
    let mut bytes_read: usize = 0;
    if ReadProcessMemory(
        h_proc,
        buf_ptr as *const c_void,
        words.as_mut_ptr() as *mut c_void,
        char_count * 2,
        &mut bytes_read,
    ) == 0
        || bytes_read < 2
    {
        return None;
    }
    words.truncate(bytes_read / 2);
    Some(String::from_utf16_lossy(&words))
}

fn read_peb_cwd_and_cmdline(h_proc: isize) -> (Option<String>, Option<String>) {
    let nt_fn = match get_nt_query_proc() {
        Some(f) => f,
        None => return (None, None),
    };
    unsafe {
        let mut pbi: ProcessBasicInformation = core::mem::zeroed();
        let mut ret_len: u32 = 0;
        let st = nt_fn(
            h_proc,
            0,
            &mut pbi as *mut _ as *mut c_void,
            core::mem::size_of::<ProcessBasicInformation>() as u32,
            &mut ret_len,
        );
        if st != 0 || pbi.peb_base_address == 0 {
            return (None, None);
        }
        // In 64-bit PEB, ProcessParameters pointer is at offset 0x20
        let mut params_ptr: usize = 0;
        let mut nread: usize = 0;
        if ReadProcessMemory(
            h_proc,
            (pbi.peb_base_address + 0x20) as *const c_void,
            &mut params_ptr as *mut _ as *mut c_void,
            core::mem::size_of::<usize>(),
            &mut nread,
        ) == 0
            || params_ptr == 0
        {
            return (None, None);
        }
        // CurrentDirectory.DosPath UNICODE_STRING is at offset 0x38; CommandLine is at offset 0x70
        let mut cwd = read_remote_unicode_string(h_proc, params_ptr + 0x38, 520);
        if let Some(ref mut c) = cwd {
            if c.len() > 3 && (c.ends_with('\\') || c.ends_with('/')) {
                c.pop();
            }
        }
        let cmd = read_remote_unicode_string(h_proc, params_ptr + 0x70, 320);
        (cwd, cmd)
    }
}

fn working_set_mb(h_proc: isize) -> f64 {
    unsafe {
        let mut pmc: ProcessMemoryCounters = core::mem::zeroed();
        pmc.cb = core::mem::size_of::<ProcessMemoryCounters>() as u32;
        if K32GetProcessMemoryInfo(h_proc, &mut pmc, pmc.cb) != 0 {
            ((pmc.working_set_size as f64 / 1_048_576.0) * 10.0).round() / 10.0
        } else {
            0.0
        }
    }
}

pub struct GuardState {
    self_pid: u32,
    prev_proc_cpu: HashMap<(u32, u64), (u64, Instant)>,
    prev_sys_times: Option<(u64, u64, u64)>,
}

impl GuardState {
    pub fn new() -> Self {
        let self_pid = unsafe { GetCurrentProcessId() };
        let mut s = Self {
            self_pid,
            prev_proc_cpu: HashMap::with_capacity(64),
            prev_sys_times: None,
        };
        let _ = s.sample_system_cpu_pct();
        s
    }

    fn sample_system_cpu_pct(&mut self) -> f64 {
        unsafe {
            let (mut idle, mut kern, mut user) = (FileTime::default(), FileTime::default(), FileTime::default());
            if GetSystemTimes(&mut idle, &mut kern, &mut user) == 0 {
                return 0.0;
            }
            let (i, k, u) = (idle.to_u64(), kern.to_u64(), user.to_u64());
            let pct = if let Some((pi, pk, pu)) = self.prev_sys_times {
                let di = i.saturating_sub(pi);
                let dk = k.saturating_sub(pk);
                let du = u.saturating_sub(pu);
                let total = dk.saturating_add(du);
                if total > 0 {
                    let busy = total.saturating_sub(di);
                    (((busy as f64 / total as f64) * 100.0) * 10.0).round() / 10.0
                } else {
                    0.0
                }
            } else {
                0.0
            };
            self.prev_sys_times = Some((i, k, u));
            pct
        }
    }

    pub fn snapshot_json(&mut self, exclude_caller_pid: Option<u32>) -> String {
        let logical_cpus = logical_cpu_count();
        let sys_cpu_pct = self.sample_system_cpu_pct();
        let (mut total_phys_mb, mut avail_phys_mb, mut mem_load_pct) = (0u64, 0u64, 0u32);
        unsafe {
            let mut ms: MemoryStatusEx = core::mem::zeroed();
            ms.dw_length = core::mem::size_of::<MemoryStatusEx>() as u32;
            if GlobalMemoryStatusEx(&mut ms) != 0 {
                total_phys_mb = ms.ull_total_phys / (1024 * 1024);
                avail_phys_mb = ms.ull_avail_phys / (1024 * 1024);
                mem_load_pct = ms.dw_memory_load;
            }
        }

        let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snap == INVALID_HANDLE_VALUE {
            return "{\"ok\":false,\"error\":\"toolhelp_snapshot_failed\"}".to_string();
        }

        let mut next_cpu_cache: HashMap<(u32, u64), (u64, Instant)> = HashMap::with_capacity(64);
        let now_inst = Instant::now();
        let mut procs_json = String::with_capacity(4096);
        procs_json.push('[');
        let mut count = 0usize;

        unsafe {
            let mut entry: ProcessEntry32W = core::mem::zeroed();
            entry.dw_size = core::mem::size_of::<ProcessEntry32W>() as u32;
            if Process32FirstW(snap, &mut entry) != 0 {
                loop {
                    let pid = entry.th32_process_id;
                    let ppid = entry.th32_parent_process_id;
                    if pid != 0 && pid != 4 && pid != self.self_pid && Some(pid) != exclude_caller_pid {
                        let name_len = entry
                            .sz_exe_file
                            .iter()
                            .position(|&c| c == 0)
                            .unwrap_or(entry.sz_exe_file.len());
                        let exe_name = String::from_utf16_lossy(&entry.sz_exe_file[..name_len]);
                        let exe_lower = exe_name.to_ascii_lowercase();
                        if is_default_interesting(&exe_lower) {
                            let mut h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid);
                            let has_vm_read = if h == 0 {
                                h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                                false
                            } else {
                                true
                            };
                            if h != 0 {
                                let (mut c_ft, mut e_ft, mut k_ft, mut u_ft) = (
                                    FileTime::default(),
                                    FileTime::default(),
                                    FileTime::default(),
                                    FileTime::default(),
                                );
                                let mut create_sec = 0.0f64;
                                let mut cpu_pct = 0.0f64;
                                if GetProcessTimes(h, &mut c_ft, &mut e_ft, &mut k_ft, &mut u_ft) != 0 {
                                    let c_raw = c_ft.to_u64();
                                    if c_raw > EPOCH_1601_TO_1970_100NS {
                                        create_sec =
                                            ((c_raw - EPOCH_1601_TO_1970_100NS) as f64 / 10_000_000.0 * 100.0).round()
                                                / 100.0;
                                    }
                                    let proc_100ns = k_ft.to_u64().saturating_add(u_ft.to_u64());
                                    if let Some(&(prev_100ns, prev_t)) = self.prev_proc_cpu.get(&(pid, c_raw)) {
                                        let wall_100ns = (now_inst.saturating_duration_since(prev_t).as_nanos() / 100) as u64;
                                        if wall_100ns >= 50_000 {
                                            let d_proc = proc_100ns.saturating_sub(prev_100ns);
                                            cpu_pct = (((d_proc as f64 / wall_100ns as f64) * 100.0) * 10.0).round()
                                                / 10.0;
                                        }
                                    }
                                    next_cpu_cache.insert((pid, c_raw), (proc_100ns, now_inst));
                                }

                                let rss_mb = working_set_mb(h);
                                let mut cmdline = read_cmdline_via_nt(h).unwrap_or_default();
                                let mut cwd = String::new();
                                if has_vm_read {
                                    let (peb_cwd, peb_cmd) = read_peb_cwd_and_cmdline(h);
                                    if let Some(c) = peb_cwd {
                                        cwd = c;
                                    }
                                    if cmdline.is_empty() {
                                        if let Some(cm) = peb_cmd {
                                            cmdline = cm;
                                        }
                                    }
                                }
                                let _ = CloseHandle(h);

                                if count > 0 {
                                    procs_json.push(',');
                                }
                                count += 1;
                                let _ = write!(procs_json, "{{\"pid\":{},\"ppid\":{},\"name\":", pid, ppid);
                                push_json_str(&mut procs_json, &exe_name);
                                let _ = write!(
                                    procs_json,
                                    ",\"createTimeSec\":{},\"rssMb\":{},\"cpuPct\":{},\"cwd\":",
                                    create_sec, rss_mb, cpu_pct
                                );
                                push_json_str(&mut procs_json, &cwd);
                                procs_json.push_str(",\"cmdline\":");
                                push_json_str(&mut procs_json, &cmdline);
                                procs_json.push('}');
                            }
                        }
                    }
                    if Process32NextW(snap, &mut entry) == 0 {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
        }
        procs_json.push(']');
        self.prev_proc_cpu = next_cpu_cache;

        let mut out = String::with_capacity(procs_json.len() + 220);
        let _ = write!(
            out,
            "{{\"ok\":true,\"logicalCpus\":{},\"system\":{{\"cpuPct\":{},\"totalPhysMb\":{},\"availPhysMb\":{},\"memoryLoadPct\":{}}},\"processes\":{}}}",
            logical_cpus, sys_cpu_pct, total_phys_mb, avail_phys_mb, mem_load_pct, procs_json
        );
        out
    }

    pub fn apply_plan_json(&self, plan: &JsonVal, caller_pid: Option<u32>) -> String {
        let mut throttled_json = String::from("[");
        let mut throttled_count = 0usize;
        let mut boosted_json = String::from("[");
        let mut boosted_count = 0usize;
        let mut reaped_json = String::from("[");
        let mut reaped_count = 0usize;
        let mut trimmed_mb_total = 0.0f64;

        if let Some(laya_arr) = plan.get_arr("layaTargets") {
            for item in laya_arr {
                let pid = match item.get_u64("pid") {
                    Some(p) if p > 4 && (p as u32) != self.self_pid => p as u32,
                    _ => continue,
                };
                let below_normal = item.get_bool("belowNormal").unwrap_or(true);
                let trim_ws = item.get_bool("trimWorkingSet").unwrap_or(false);

                unsafe {
                    let access = PROCESS_SET_INFORMATION
                        | PROCESS_QUERY_LIMITED_INFORMATION
                        | PROCESS_QUERY_INFORMATION
                        | if trim_ws { PROCESS_SET_QUOTA } else { 0 };
                    let mut h = OpenProcess(access, 0, pid);
                    if h == 0 {
                        h = OpenProcess(PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                    }
                    if h == 0 {
                        continue;
                    }
                    if below_normal {
                        let _ = SetPriorityClass(h, BELOW_NORMAL_PRIORITY_CLASS);
                    }

                    let mut req_mask: usize = 0;
                    if let Some(aff_arr) = item.get_arr("affinity") {
                        for v in aff_arr {
                            if let JsonVal::Num(n) = v {
                                let idx = *n as usize;
                                if idx < (core::mem::size_of::<usize>() * 8) {
                                    req_mask |= 1usize << idx;
                                }
                            }
                        }
                    }

                    let (mut cur_proc_mask, mut sys_mask) = (0usize, 0usize);
                    let _ = GetProcessAffinityMask(h, &mut cur_proc_mask, &mut sys_mask);
                    if req_mask != 0 {
                        let eff_mask = if sys_mask != 0 && (req_mask & sys_mask) != 0 {
                            req_mask & sys_mask
                        } else {
                            req_mask
                        };
                        let _ = SetProcessAffinityMask(h, eff_mask);
                    }

                    let mut applied_mask = 0usize;
                    let _ = GetProcessAffinityMask(h, &mut applied_mask, &mut sys_mask);
                    if applied_mask == 0 {
                        applied_mask = if req_mask != 0 { req_mask } else { cur_proc_mask };
                    }

                    if trim_ws {
                        let before_mb = working_set_mb(h);
                        if K32EmptyWorkingSet(h) != 0 {
                            let after_mb = working_set_mb(h);
                            if before_mb > after_mb {
                                trimmed_mb_total += before_mb - after_mb;
                            }
                        }
                    }
                    let _ = CloseHandle(h);

                    if throttled_count > 0 {
                        throttled_json.push(',');
                    }
                    throttled_count += 1;
                    let _ = write!(throttled_json, "{{\"pid\":{},\"affinity\":[", pid);
                    let mut first_bit = true;
                    for bit in 0..(core::mem::size_of::<usize>() * 8) {
                        if (applied_mask & (1usize << bit)) != 0 {
                            if !first_bit {
                                throttled_json.push(',');
                            }
                            first_bit = false;
                            let _ = write!(throttled_json, "{}", bit);
                        }
                    }
                    throttled_json.push_str("]}");
                }
            }
        }
        throttled_json.push(']');

        if let Some(ls_arr) = plan.get_arr("languageServerBoostPids") {
            for v in ls_arr {
                if let JsonVal::Num(n) = v {
                    let pid = *n as u32;
                    if pid <= 4 || pid == self.self_pid {
                        continue;
                    }
                    unsafe {
                        let h = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
                        if h != 0 {
                            if SetPriorityClass(h, ABOVE_NORMAL_PRIORITY_CLASS) != 0 {
                                if boosted_count > 0 {
                                    boosted_json.push(',');
                                }
                                boosted_count += 1;
                                let _ = write!(boosted_json, "{}", pid);
                            }
                            let _ = CloseHandle(h);
                        }
                    }
                }
            }
        }
        boosted_json.push(']');

        if let Some(reap_arr) = plan.get_arr("reapTargets") {
            for item in reap_arr {
                let pid = match item.get_u64("pid") {
                    Some(p) if p > 4 && (p as u32) != self.self_pid && Some(p as u32) != caller_pid => p as u32,
                    _ => continue,
                };
                let reason = item.get_str("reason").unwrap_or("");
                unsafe {
                    let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
                    if h != 0 {
                        if TerminateProcess(h, 1) != 0 {
                            if reaped_count > 0 {
                                reaped_json.push(',');
                            }
                            reaped_count += 1;
                            let _ = write!(reaped_json, "{{\"pid\":{},\"reason\":", pid);
                            push_json_str(&mut reaped_json, reason);
                            reaped_json.push('}');
                        }
                        let _ = CloseHandle(h);
                    }
                }
            }
        }
        reaped_json.push(']');

        let trimmed_rounded = (trimmed_mb_total * 10.0).round() / 10.0;
        format!(
            "{{\"ok\":true,\"throttledLaya\":{},\"boostedLanguageServers\":{},\"reaped\":{},\"trimmedMb\":{}}}",
            throttled_json, boosted_json, reaped_json, trimmed_rounded
        )
    }

    pub fn supervisor_probe_or_recycle_json(&self, recycle_launcher_children: bool) -> String {
        let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
        if snap == INVALID_HANDLE_VALUE {
            return "{\"ok\":false,\"error\":\"toolhelp_snapshot_failed\"}".to_string();
        }
        let mut sup_pids: Vec<u32> = Vec::new();
        let mut node_candidates: Vec<(u32, u32)> = Vec::new();

        unsafe {
            let mut entry: ProcessEntry32W = core::mem::zeroed();
            entry.dw_size = core::mem::size_of::<ProcessEntry32W>() as u32;
            if Process32FirstW(snap, &mut entry) != 0 {
                loop {
                    let pid = entry.th32_process_id;
                    let ppid = entry.th32_parent_process_id;
                    let name_len = entry
                        .sz_exe_file
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(entry.sz_exe_file.len());
                    let exe_name = String::from_utf16_lossy(&entry.sz_exe_file[..name_len]);
                    if exe_name.eq_ignore_ascii_case("ComputerMCP.exe") {
                        sup_pids.push(pid);
                    } else if exe_name.eq_ignore_ascii_case("node.exe") {
                        node_candidates.push((pid, ppid));
                    }
                    if Process32NextW(snap, &mut entry) == 0 {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
        }

        let mut launcher_pids: Vec<u32> = Vec::new();
        let mut recycled_pids: Vec<u32> = Vec::new();

        if !sup_pids.is_empty() {
            for (npid, nppid) in node_candidates {
                if npid == self.self_pid || !sup_pids.contains(&nppid) {
                    continue;
                }
                unsafe {
                    let h = OpenProcess(
                        PROCESS_QUERY_LIMITED_INFORMATION
                            | PROCESS_VM_READ
                            | if recycle_launcher_children { PROCESS_TERMINATE } else { 0 },
                        0,
                        npid,
                    );
                    let h = if h == 0 {
                        OpenProcess(
                            PROCESS_QUERY_LIMITED_INFORMATION
                                | if recycle_launcher_children { PROCESS_TERMINATE } else { 0 },
                            0,
                            npid,
                        )
                    } else {
                        h
                    };
                    if h != 0 {
                        let cmd = read_cmdline_via_nt(h)
                            .or_else(|| read_peb_cwd_and_cmdline(h).1)
                            .unwrap_or_default();
                        if cmd.to_ascii_lowercase().contains("launcher.mjs") {
                            launcher_pids.push(npid);
                            if recycle_launcher_children && TerminateProcess(h, 1) != 0 {
                                recycled_pids.push(npid);
                            }
                        }
                        let _ = CloseHandle(h);
                    }
                }
            }
        }

        let fmt_u32_vec = |v: &[u32]| -> String {
            let mut s = String::from("[");
            for (i, x) in v.iter().enumerate() {
                if i > 0 {
                    s.push(',');
                }
                let _ = write!(s, "{}", x);
            }
            s.push(']');
            s
        };

        format!(
            "{{\"ok\":true,\"supervisorRunning\":{},\"supervisorPids\":{},\"launcherChildPids\":{},\"recycledPids\":{}}}",
            !sup_pids.is_empty(),
            fmt_u32_vec(&sup_pids),
            fmt_u32_vec(&launcher_pids),
            fmt_u32_vec(&recycled_pids)
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_win64_abi_struct_sizes() {
        assert_eq!(core::mem::size_of::<ProcessEntry32W>(), 568);
        assert_eq!(core::mem::size_of::<ProcessMemoryCounters>(), 72);
        assert_eq!(core::mem::size_of::<ProcessBasicInformation>(), 48);
    }

    #[test]
    fn test_live_snapshot_reads_system_telemetry() {
        let mut st = GuardState::new();
        let js = st.snapshot_json(None);
        assert!(js.contains("\"ok\":true"), "Snapshot failed: {}", js);
        assert!(js.contains("\"logicalCpus\":"));
        assert!(js.contains("\"totalPhysMb\":"));
    }
}
