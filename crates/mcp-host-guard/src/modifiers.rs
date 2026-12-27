//! Lazy-loaded `user32.dll` Orphaned Win32 Modifier Healer (`GetLastInputInfo`, `GetAsyncKeyState`,
//! `GetKeyState`, `GetGUIThreadInfo`, `SendInput`, `SendMessageTimeoutW`).

use std::fmt::Write as _;
use std::sync::OnceLock;
use std::thread;
use std::time::Duration;

use crate::json::push_json_str;
use crate::win32::{GetProcAddress, GetTickCount, LoadLibraryA};

#[repr(C)]
struct LastInputInfo {
    cb_size: u32,
    dw_time: u32,
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[repr(C)]
pub struct GuiThreadInfo {
    pub cb_size: u32,
    pub flags: u32,
    pub hwnd_active: usize,
    pub hwnd_focus: usize,
    pub hwnd_capture: usize,
    pub hwnd_menu_owner: usize,
    pub hwnd_move_size: usize,
    pub hwnd_caret: usize,
    pub rc_caret: Rect,
}

/// 64-bit Win32 `INPUT` structure (`sizeof(INPUT) == 40` bytes on x86_64 Windows).
#[repr(C)]
#[derive(Copy, Clone)]
pub struct Input64 {
    pub input_type: u32,
    pub _pad0: u32,
    pub w_vk: u16,
    pub w_scan: u16,
    pub dw_flags: u32,
    pub time: u32,
    pub _pad1: u32,
    pub dw_extra_info: usize,
    pub _union_tail_pad: usize,
}

struct User32Api {
    get_last_input_info: unsafe extern "system" fn(*mut LastInputInfo) -> i32,
    get_async_key_state: unsafe extern "system" fn(i32) -> i16,
    get_key_state: unsafe extern "system" fn(i32) -> i16,
    get_gui_thread_info: unsafe extern "system" fn(u32, *mut GuiThreadInfo) -> i32,
    send_input: unsafe extern "system" fn(u32, *const Input64, i32) -> u32,
    send_message_timeout_w:
        unsafe extern "system" fn(usize, u32, usize, isize, u32, u32, *mut usize) -> isize,
}

static USER32_API: OnceLock<Option<User32Api>> = OnceLock::new();

fn get_user32() -> Option<&'static User32Api> {
    USER32_API
        .get_or_init(|| unsafe {
            let h = LoadLibraryA(b"user32.dll\0".as_ptr());
            if h.is_null() {
                return None;
            }
            let p_lii = GetProcAddress(h, b"GetLastInputInfo\0".as_ptr());
            let p_aks = GetProcAddress(h, b"GetAsyncKeyState\0".as_ptr());
            let p_ks = GetProcAddress(h, b"GetKeyState\0".as_ptr());
            let p_gti = GetProcAddress(h, b"GetGUIThreadInfo\0".as_ptr());
            let p_si = GetProcAddress(h, b"SendInput\0".as_ptr());
            let p_smt = GetProcAddress(h, b"SendMessageTimeoutW\0".as_ptr());
            if p_lii.is_null()
                || p_aks.is_null()
                || p_ks.is_null()
                || p_gti.is_null()
                || p_si.is_null()
                || p_smt.is_null()
            {
                return None;
            }
            Some(User32Api {
                get_last_input_info: core::mem::transmute(p_lii),
                get_async_key_state: core::mem::transmute(p_aks),
                get_key_state: core::mem::transmute(p_ks),
                get_gui_thread_info: core::mem::transmute(p_gti),
                send_input: core::mem::transmute(p_si),
                send_message_timeout_w: core::mem::transmute(p_smt),
            })
        })
        .as_ref()
}

struct ModSpec {
    vk: i32,
    scan: u16,
    extended: bool,
    name: &'static str,
}

const MODS: [ModSpec; 11] = [
    ModSpec { vk: 0xA4, scan: 0x38, extended: false, name: "LALT" },
    ModSpec { vk: 0xA5, scan: 0x38, extended: true,  name: "RALT" },
    ModSpec { vk: 0x12, scan: 0x38, extended: false, name: "ALT" },
    ModSpec { vk: 0xA2, scan: 0x1D, extended: false, name: "LCTRL" },
    ModSpec { vk: 0xA3, scan: 0x1D, extended: true,  name: "RCTRL" },
    ModSpec { vk: 0x11, scan: 0x1D, extended: false, name: "CTRL" },
    ModSpec { vk: 0xA0, scan: 0x2A, extended: false, name: "LSHIFT" },
    ModSpec { vk: 0xA1, scan: 0x36, extended: false, name: "RSHIFT" },
    ModSpec { vk: 0x10, scan: 0x2A, extended: false, name: "SHIFT" },
    ModSpec { vk: 0x5B, scan: 0x5B, extended: true,  name: "LWIN" },
    ModSpec { vk: 0x5C, scan: 0x5C, extended: true,  name: "RWIN" },
];

unsafe fn get_last_input(api: &User32Api) -> (u32, u32) {
    let mut lii = LastInputInfo {
        cb_size: core::mem::size_of::<LastInputInfo>() as u32,
        dw_time: 0,
    };
    if (api.get_last_input_info)(&mut lii) == 0 {
        return (0, 0);
    }
    let tick = GetTickCount();
    let idle = tick.wrapping_sub(lii.dw_time);
    (idle, lii.dw_time)
}

unsafe fn mouse_button_down(api: &User32Api) -> bool {
    for mvk in [0x01, 0x02, 0x04] {
        if ((api.get_async_key_state)(mvk) as u16 & 0x8000) != 0 {
            return true;
        }
    }
    false
}

unsafe fn scan_stuck(api: &User32Api) -> Vec<&'static ModSpec> {
    let mut out = Vec::new();
    for m in &MODS {
        let down_async = ((api.get_async_key_state)(m.vk) as u16 & 0x8000) != 0;
        let down_sync = ((api.get_key_state)(m.vk) as u16 & 0x8000) != 0;
        if down_async || down_sync {
            out.push(m);
        }
    }
    out
}

fn format_str_list(names: &[&str]) -> String {
    let mut s = String::from("[");
    for (i, n) in names.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        push_json_str(&mut s, n);
    }
    s.push(']');
    s
}

pub fn check_and_heal_modifiers_json(min_idle_ms: u32, dry_run: bool) -> String {
    let api = match get_user32() {
        Some(a) => a,
        None => return "{\"ok\":false,\"error\":\"user32_unavailable\",\"stuck\":[],\"released\":[]}".to_string(),
    };

    unsafe {
        if mouse_button_down(api) {
            return "{\"ok\":true,\"skipped\":\"mouse_button_down\",\"stuck\":[],\"released\":[]}".to_string();
        }
        let (idle_ms, dw_time0) = get_last_input(api);
        if idle_ms < min_idle_ms {
            return format!(
                "{{\"ok\":true,\"skipped\":\"user_active\",\"idleMs\":{},\"stuck\":[],\"released\":[]}}",
                idle_ms
            );
        }

        let stuck0 = scan_stuck(api);
        if stuck0.is_empty() {
            return format!(
                "{{\"ok\":true,\"idleMs\":{},\"stuck\":[],\"released\":[]}}",
                idle_ms
            );
        }

        thread::sleep(Duration::from_millis(250));
        if mouse_button_down(api) {
            return "{\"ok\":true,\"skipped\":\"mouse_button_down\",\"stuck\":[],\"released\":[]}".to_string();
        }
        let (idle_ms2, dw_time1) = get_last_input(api);
        if dw_time1 != dw_time0 || idle_ms2 < min_idle_ms {
            return format!(
                "{{\"ok\":true,\"skipped\":\"input_changed_during_verify\",\"idleMs\":{},\"stuck\":[],\"released\":[]}}",
                idle_ms2
            );
        }

        let stuck = scan_stuck(api);
        let stuck_names: Vec<&str> = stuck.iter().map(|m| m.name).collect();
        if stuck.is_empty() || dry_run {
            return format!(
                "{{\"ok\":true,\"dryRun\":{},\"idleMs\":{},\"stuck\":{},\"released\":[]}}",
                dry_run,
                idle_ms2,
                format_str_list(&stuck_names)
            );
        }

        let mut gti_before: GuiThreadInfo = core::mem::zeroed();
        gti_before.cb_size = core::mem::size_of::<GuiThreadInfo>() as u32;
        let _ = (api.get_gui_thread_info)(0, &mut gti_before);
        let was_menu = (gti_before.flags & 0x04) != 0;

        let mut inputs: Vec<Input64> = Vec::with_capacity(stuck.len());
        for m in &stuck {
            inputs.push(Input64 {
                input_type: 1, // INPUT_KEYBOARD
                _pad0: 0,
                w_vk: m.vk as u16,
                w_scan: m.scan,
                dw_flags: 0x0002 | if m.extended { 0x0001 } else { 0 },
                time: 0,
                _pad1: 0,
                dw_extra_info: 0,
                _union_tail_pad: 0,
            });
        }

        let sent = (api.send_input)(
            inputs.len() as u32,
            inputs.as_ptr(),
            core::mem::size_of::<Input64>() as i32,
        );
        thread::sleep(Duration::from_millis(30));

        let mut gti_after: GuiThreadInfo = core::mem::zeroed();
        gti_after.cb_size = core::mem::size_of::<GuiThreadInfo>() as u32;
        let _ = (api.get_gui_thread_info)(0, &mut gti_after);
        if !was_menu && ((gti_after.flags & 0x04) != 0) && gti_after.hwnd_active != 0 {
            let mut res_ptr: usize = 0;
            // WM_CANCELMODE = 0x001F, SMTO_ABORTIFHUNG = 0x0002
            let _ = (api.send_message_timeout_w)(gti_after.hwnd_active, 0x001F, 0, 0, 0x0002, 200, &mut res_ptr);
        }

        let still_down: Vec<&str> = scan_stuck(api).into_iter().map(|m| m.name).collect();
        let released: Vec<&str> = stuck_names
            .iter()
            .copied()
            .filter(|n| !still_down.contains(n))
            .collect();

        let mut out = String::with_capacity(256);
        let _ = write!(
            out,
            "{{\"ok\":true,\"idleMs\":{},\"sent\":{},\"stuck\":{},\"released\":{},\"stillDown\":{}}}",
            idle_ms2,
            sent,
            format_str_list(&stuck_names),
            format_str_list(&released),
            format_str_list(&still_down)
        );
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_win64_input_and_gui_struct_sizes() {
        assert_eq!(core::mem::size_of::<LastInputInfo>(), 8);
        assert_eq!(core::mem::size_of::<GuiThreadInfo>(), 72);
        assert_eq!(core::mem::size_of::<Input64>(), 40);
    }

    #[test]
    fn test_dry_run_modifier_check_returns_valid_json() {
        let js = check_and_heal_modifiers_json(1500, true);
        assert!(js.contains("\"ok\":true"), "Unexpected response: {}", js);
        assert!(js.contains("\"stuck\":["));
    }
}
