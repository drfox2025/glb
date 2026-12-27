//! Zero-dependency Win32 NTFS directory enumerator (`FindFirstFileExW` + `FindExInfoBasic`
//! + `FIND_FIRST_EX_LARGE_FETCH`) and hardware-accelerated CNG SHA-256 (`bcrypt.dll`)
//! with a pure-Rust FIPS 180-4 SHA-256 fallback.

#![allow(non_snake_case, non_camel_case_types, clippy::upper_case_acronyms)]

use std::ffi::{OsStr, OsString};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::OnceLock;

type HANDLE = *mut core::ffi::c_void;
type HMODULE = *mut core::ffi::c_void;
type FARPROC = *const core::ffi::c_void;
type DWORD = u32;
type BOOL = i32;

const INVALID_HANDLE_VALUE: HANDLE = -1isize as HANDLE;
const INVALID_FILE_ATTRIBUTES: DWORD = 0xFFFF_FFFF;
pub const FILE_ATTRIBUTE_DIRECTORY: DWORD = 0x0000_0010;
pub const FILE_ATTRIBUTE_REPARSE_POINT: DWORD = 0x0000_0400;
const FIND_EX_INFO_BASIC: i32 = 1;
const FIND_EX_SEARCH_NAME_MATCH: i32 = 0;
const FIND_FIRST_EX_LARGE_FETCH: DWORD = 0x0000_0002;
const MOVEFILE_REPLACE_EXISTING: DWORD = 0x0000_0001;

#[repr(C)]
#[derive(Copy, Clone)]
struct FILETIME {
    dwLowDateTime: DWORD,
    dwHighDateTime: DWORD,
}

#[repr(C)]
struct WIN32_FIND_DATAW {
    dwFileAttributes: DWORD,
    ftCreationTime: FILETIME,
    ftLastAccessTime: FILETIME,
    ftLastWriteTime: FILETIME,
    nFileSizeHigh: DWORD,
    nFileSizeLow: DWORD,
    dwReserved0: DWORD,
    dwReserved1: DWORD,
    cFileName: [u16; 260],
    cAlternateFileName: [u16; 14],
}

#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryA(lpLibFileName: *const u8) -> HMODULE;
    fn GetProcAddress(hModule: HMODULE, lpProcName: *const u8) -> FARPROC;
    fn FindFirstFileExW(
        lpFileName: *const u16,
        fInfoLevelId: i32,
        lpFindFileData: *mut WIN32_FIND_DATAW,
        fSearchOp: i32,
        lpSearchFilter: *const core::ffi::c_void,
        dwAdditionalFlags: DWORD,
    ) -> HANDLE;
    fn FindNextFileW(hFindFile: HANDLE, lpFindFileData: *mut WIN32_FIND_DATAW) -> BOOL;
    fn FindClose(hFindFile: HANDLE) -> BOOL;
    fn GetFileAttributesW(lpFileName: *const u16) -> DWORD;
    fn CopyFileW(lpExistingFileName: *const u16, lpNewFileName: *const u16, bFailIfExists: BOOL) -> BOOL;
    fn MoveFileExW(lpExistingFileName: *const u16, lpNewFileName: *const u16, dwFlags: DWORD) -> BOOL;
}

type FnBCryptOpenAlgorithmProvider = unsafe extern "system" fn(
    phAlgorithm: *mut HANDLE,
    pszAlgId: *const u16,
    pszImplementation: *const u16,
    dwFlags: u32,
) -> i32;
type FnBCryptGetProperty = unsafe extern "system" fn(
    hObject: HANDLE,
    pszProperty: *const u16,
    pbOutput: *mut u8,
    cbOutput: u32,
    pcbResult: *mut u32,
    dwFlags: u32,
) -> i32;
type FnBCryptCreateHash = unsafe extern "system" fn(
    hAlgorithm: HANDLE,
    phHash: *mut HANDLE,
    pbHashObject: *mut u8,
    cbHashObject: u32,
    pbSecret: *const u8,
    cbSecret: u32,
    dwFlags: u32,
) -> i32;
type FnBCryptHashData = unsafe extern "system" fn(
    hHash: HANDLE,
    pbInput: *const u8,
    cbInput: u32,
    dwFlags: u32,
) -> i32;
type FnBCryptFinishHash = unsafe extern "system" fn(
    hHash: HANDLE,
    pbOutput: *mut u8,
    cbOutput: u32,
    dwFlags: u32,
) -> i32;
type FnBCryptDestroyHash = unsafe extern "system" fn(hHash: HANDLE) -> i32;

struct CngSha256Api {
    alg_handle: usize,
    object_len: usize,
    create_hash: FnBCryptCreateHash,
    hash_data: FnBCryptHashData,
    finish_hash: FnBCryptFinishHash,
    destroy_hash: FnBCryptDestroyHash,
}

unsafe impl Send for CngSha256Api {}
unsafe impl Sync for CngSha256Api {}

static CNG_API: OnceLock<Option<CngSha256Api>> = OnceLock::new();

fn to_wide_nul(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

pub fn to_extended_wide(p: &Path) -> Vec<u16> {
    let s = p.as_os_str();
    let mut wide: Vec<u16> = s.encode_wide().collect();
    if wide.len() >= 240 && !wide.starts_with(&[b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16]) {
        let mut ext = vec![b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
        ext.extend_from_slice(&wide);
        wide = ext;
    }
    wide.push(0);
    wide
}

pub fn file_exists_fast(p: &Path) -> bool {
    let w = to_extended_wide(p);
    let attr = unsafe { GetFileAttributesW(w.as_ptr()) };
    attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY) == 0
}

pub fn copy_and_atomic_rename(src: &Path, tmp: &Path, dest: &Path) -> bool {
    let w_src = to_extended_wide(src);
    let w_tmp = to_extended_wide(tmp);
    let w_dest = to_extended_wide(dest);
    unsafe {
        if CopyFileW(w_src.as_ptr(), w_tmp.as_ptr(), 0) == 0 {
            return false;
        }
        if MoveFileExW(w_tmp.as_ptr(), w_dest.as_ptr(), MOVEFILE_REPLACE_EXISTING) == 0 {
            let _ = std::fs::remove_file(tmp);
            return file_exists_fast(dest);
        }
        true
    }
}

#[cfg(test)]
pub fn atomic_rename(tmp: &Path, dest: &Path) -> bool {
    let w_tmp = to_extended_wide(tmp);
    let w_dest = to_extended_wide(dest);
    unsafe {
        if MoveFileExW(w_tmp.as_ptr(), w_dest.as_ptr(), MOVEFILE_REPLACE_EXISTING) == 0 {
            let _ = std::fs::remove_file(tmp);
            return file_exists_fast(dest);
        }
        true
    }
}

#[derive(Debug, Clone)]
pub struct RawDirEntry {
    pub name: String,
    pub attributes: u32,
    pub size: u64,
    pub write_ticks_100ns: u64,
}

impl RawDirEntry {
    #[inline]
    pub fn is_dir(&self) -> bool {
        (self.attributes & FILE_ATTRIBUTE_DIRECTORY) != 0
    }

    #[inline]
    pub fn is_reparse_point(&self) -> bool {
        (self.attributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    }

    #[inline]
    pub fn mtime_ms(&self) -> f64 {
        const EPOCH_DIFF_100NS: i128 = 116_444_736_000_000_000;
        let unix_100ns = (self.write_ticks_100ns as i128) - EPOCH_DIFF_100NS;
        (unix_100ns as f64) / 10_000.0
    }
}

/// Enumerates all entries in `dir` in a single buffered NTFS directory sweep
/// without opening per-file handles (`0` `lstat` calls).
pub fn read_dir_ntfs_fast(dir: &Path) -> Vec<RawDirEntry> {
    let mut pattern_os = OsString::from(dir.as_os_str());
    let last_is_sep = dir
        .to_string_lossy()
        .chars()
        .last()
        .map(|c| c == '\\' || c == '/')
        .unwrap_or(false);
    if !last_is_sep {
        pattern_os.push("\\*");
    } else {
        pattern_os.push("*");
    }
    let pattern = to_extended_wide(Path::new(&pattern_os));

    let mut out = Vec::with_capacity(64);
    unsafe {
        let mut data: WIN32_FIND_DATAW = core::mem::zeroed();
        let h = FindFirstFileExW(
            pattern.as_ptr(),
            FIND_EX_INFO_BASIC,
            &mut data,
            FIND_EX_SEARCH_NAME_MATCH,
            null(),
            FIND_FIRST_EX_LARGE_FETCH,
        );
        if h == INVALID_HANDLE_VALUE || h.is_null() {
            return out;
        }
        loop {
            let len = data
                .cFileName
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(data.cFileName.len());
            let slice = &data.cFileName[..len];
            let is_dot = (len == 1 && slice[0] == b'.' as u16)
                || (len == 2 && slice[0] == b'.' as u16 && slice[1] == b'.' as u16);
            if !is_dot && len > 0 {
                let name = OsString::from_wide(slice).to_string_lossy().into_owned();
                let size = ((data.nFileSizeHigh as u64) << 32) | (data.nFileSizeLow as u64);
                let ticks = ((data.ftLastWriteTime.dwHighDateTime as u64) << 32)
                    | (data.ftLastWriteTime.dwLowDateTime as u64);
                out.push(RawDirEntry {
                    name,
                    attributes: data.dwFileAttributes,
                    size,
                    write_ticks_100ns: ticks,
                });
            }
            if FindNextFileW(h, &mut data) == 0 {
                break;
            }
        }
        let _ = FindClose(h);
    }
    out.sort_unstable_by(|a, b| a.name.cmp(&b.name));
    out
}

fn init_cng() -> Option<CngSha256Api> {
    unsafe {
        let h_dll = LoadLibraryA(b"bcrypt.dll\0".as_ptr());
        if h_dll.is_null() {
            return None;
        }
        let p_open = GetProcAddress(h_dll, b"BCryptOpenAlgorithmProvider\0".as_ptr());
        let p_prop = GetProcAddress(h_dll, b"BCryptGetProperty\0".as_ptr());
        let p_create = GetProcAddress(h_dll, b"BCryptCreateHash\0".as_ptr());
        let p_data = GetProcAddress(h_dll, b"BCryptHashData\0".as_ptr());
        let p_finish = GetProcAddress(h_dll, b"BCryptFinishHash\0".as_ptr());
        let p_destroy = GetProcAddress(h_dll, b"BCryptDestroyHash\0".as_ptr());
        if p_open.is_null()
            || p_prop.is_null()
            || p_create.is_null()
            || p_data.is_null()
            || p_finish.is_null()
            || p_destroy.is_null()
        {
            return None;
        }
        let open_alg: FnBCryptOpenAlgorithmProvider = core::mem::transmute(p_open);
        let get_prop: FnBCryptGetProperty = core::mem::transmute(p_prop);

        let mut h_alg: HANDLE = null_mut();
        let alg_name = to_wide_nul(OsStr::new("SHA256"));
        if open_alg(&mut h_alg, alg_name.as_ptr(), null(), 0) != 0 || h_alg.is_null() {
            return None;
        }
        let prop_name = to_wide_nul(OsStr::new("ObjectLength"));
        let mut obj_len_u32: u32 = 0;
        let mut cb_res: u32 = 0;
        if get_prop(
            h_alg,
            prop_name.as_ptr(),
            &mut obj_len_u32 as *mut u32 as *mut u8,
            4,
            &mut cb_res,
            0,
        ) != 0
            || obj_len_u32 == 0
        {
            return None;
        }
        Some(CngSha256Api {
            alg_handle: h_alg as usize,
            object_len: obj_len_u32 as usize,
            create_hash: core::mem::transmute(p_create),
            hash_data: core::mem::transmute(p_data),
            finish_hash: core::mem::transmute(p_finish),
            destroy_hash: core::mem::transmute(p_destroy),
        })
    }
}

/// Reusable per-thread hardware SHA-256 hasher backed by Windows CNG (`bcryptprimitives.dll` SHA-NI/AVX2).
pub struct ThreadSha256Hasher {
    obj_buf: Vec<u8>,
}

impl ThreadSha256Hasher {
    pub fn new() -> Self {
        let len = CNG_API
            .get_or_init(init_cng)
            .as_ref()
            .map(|a| a.object_len)
            .unwrap_or(0);
        Self {
            obj_buf: vec![0u8; len],
        }
    }

    #[cfg(test)]
    pub fn hash_bytes(&mut self, data: &[u8]) -> [u8; 32] {
        if let Some(api) = CNG_API.get_or_init(init_cng).as_ref() {
            unsafe {
                let mut h_hash: HANDLE = null_mut();
                if (api.create_hash)(
                    api.alg_handle as HANDLE,
                    &mut h_hash,
                    self.obj_buf.as_mut_ptr(),
                    self.obj_buf.len() as u32,
                    null(),
                    0,
                    0,
                ) == 0
                {
                    let mut ok = true;
                    for chunk in data.chunks(1 << 24) {
                        if (api.hash_data)(h_hash, chunk.as_ptr(), chunk.len() as u32, 0) != 0 {
                            ok = false;
                            break;
                        }
                    }
                    let mut out = [0u8; 32];
                    if ok && (api.finish_hash)(h_hash, out.as_mut_ptr(), 32, 0) == 0 {
                        let _ = (api.destroy_hash)(h_hash);
                        return out;
                    }
                    let _ = (api.destroy_hash)(h_hash);
                }
            }
        }
        software_sha256(data)
    }

    pub fn hash_reader<R: std::io::Read>(&mut self, mut reader: R, scratch: &mut [u8]) -> std::io::Result<[u8; 32]> {
        if let Some(api) = CNG_API.get_or_init(init_cng).as_ref() {
            unsafe {
                let mut h_hash: HANDLE = null_mut();
                if (api.create_hash)(
                    api.alg_handle as HANDLE,
                    &mut h_hash,
                    self.obj_buf.as_mut_ptr(),
                    self.obj_buf.len() as u32,
                    null(),
                    0,
                    0,
                ) == 0
                {
                    loop {
                        let n = match reader.read(scratch) {
                            Ok(n) => n,
                            Err(e) => {
                                let _ = (api.destroy_hash)(h_hash);
                                return Err(e);
                            }
                        };
                        if n == 0 {
                            break;
                        }
                        if (api.hash_data)(h_hash, scratch.as_ptr(), n as u32, 0) != 0 {
                            let _ = (api.destroy_hash)(h_hash);
                            return Err(std::io::Error::other("BCryptHashData failed"));
                        }
                    }
                    let mut out = [0u8; 32];
                    let rc = (api.finish_hash)(h_hash, out.as_mut_ptr(), 32, 0);
                    let _ = (api.destroy_hash)(h_hash);
                    if rc == 0 {
                        return Ok(out);
                    }
                }
            }
        }
        let mut all = Vec::new();
        reader.read_to_end(&mut all)?;
        Ok(software_sha256(&all))
    }
}

pub fn hex_encode_32(digest: &[u8; 32]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(64);
    for &b in digest {
        s.push(HEX[(b >> 4) as usize] as char);
        s.push(HEX[(b & 0x0f) as usize] as char);
    }
    s
}

/// Pure-Rust FIPS 180-4 SHA-256 fallback & unit-test reference oracle.
pub fn software_sha256(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let bit_len = (data.len() as u64) * 8;
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for block in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) =
            (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}
