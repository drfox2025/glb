//! Zero-dependency lazy-loaded Win32 Windows Imaging Component (WIC / windowscodecs.dll) decoder.
//! Decodes PNG, JPEG, WebP, BMP, GIF, and TIFF directly to 8-bit non-premultiplied RGBA buffers.

use std::cell::Cell;
use std::ffi::c_void;
use std::fs::File;
use std::io::Read;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::OnceLock;

#[repr(C)]
#[derive(Copy, Clone, PartialEq, Eq, Debug)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

const CLSID_WIC_IMAGING_FACTORY2: Guid = Guid {
    data1: 0x317d06e8,
    data2: 0x5f24,
    data3: 0x433d,
    data4: [0xbd, 0xf7, 0x79, 0xce, 0x68, 0xd8, 0xab, 0xc2],
};

const CLSID_WIC_IMAGING_FACTORY1: Guid = Guid {
    data1: 0xcacaf262,
    data2: 0x9370,
    data3: 0x4615,
    data4: [0xa1, 0x3b, 0x9f, 0x55, 0x39, 0xda, 0x4c, 0x0a],
};

const IID_IWIC_IMAGING_FACTORY: Guid = Guid {
    data1: 0xec5ec8a9,
    data2: 0xc395,
    data3: 0x4314,
    data4: [0x9c, 0x77, 0x54, 0xd7, 0xa9, 0x35, 0xff, 0x70],
};

const GUID_WIC_PIXEL_FORMAT_32BPP_RGBA: Guid = Guid {
    data1: 0xf5c7ad2d,
    data2: 0x6a8d,
    data3: 0x43dd,
    data4: [0xa7, 0xa8, 0xa2, 0x99, 0x35, 0x26, 0x1a, 0xe9],
};

const GUID_WIC_PIXEL_FORMAT_32BPP_BGRA: Guid = Guid {
    data1: 0x6fddc324,
    data2: 0x4e03,
    data3: 0x4bfe,
    data4: [0xb1, 0x85, 0x3d, 0x77, 0x76, 0x8d, 0xc9, 0x0f],
};

const GUID_WIC_PIXEL_FORMAT_32BPP_PRGBA: Guid = Guid {
    data1: 0x3cc4a650,
    data2: 0xa527,
    data3: 0x4d37,
    data4: [0xa9, 0x16, 0x31, 0x42, 0xc7, 0xeb, 0xed, 0xba],
};

const GUID_WIC_PIXEL_FORMAT_32BPP_PBGRA: Guid = Guid {
    data1: 0x6fddc324,
    data2: 0x4e03,
    data3: 0x4bfe,
    data4: [0xb1, 0x85, 0x3d, 0x77, 0x76, 0x8d, 0xc9, 0x10],
};

const GUID_WIC_PIXEL_FORMAT_64BPP_RGBA: Guid = Guid {
    data1: 0x6fddc324,
    data2: 0x4e03,
    data3: 0x4bfe,
    data4: [0xb1, 0x85, 0x3d, 0x77, 0x76, 0x8d, 0xc9, 0x16],
};

const GUID_CONTAINER_PNG: Guid = Guid {
    data1: 0x1b7cfaf4,
    data2: 0x713f,
    data3: 0x473c,
    data4: [0xbb, 0xcd, 0x61, 0x37, 0x42, 0x5f, 0xae, 0xaf],
};

const GUID_CONTAINER_JPEG: Guid = Guid {
    data1: 0x19e4a5aa,
    data2: 0x5662,
    data3: 0x4fc5,
    data4: [0xa0, 0xc0, 0x17, 0x58, 0x02, 0x8e, 0x10, 0x57],
};

const GUID_CONTAINER_WEBP: Guid = Guid {
    data1: 0xe094b0e2,
    data2: 0x67f2,
    data3: 0x45b3,
    data4: [0xb0, 0xea, 0x11, 0x53, 0x37, 0xca, 0x7c, 0xf3],
};

const GUID_CONTAINER_BMP: Guid = Guid {
    data1: 0x0af1d87e,
    data2: 0xfcfe,
    data3: 0x4188,
    data4: [0xbd, 0xeb, 0xa7, 0x90, 0x64, 0x71, 0xcb, 0xe3],
};

const GUID_CONTAINER_GIF: Guid = Guid {
    data1: 0x1f8a5601,
    data2: 0x7d4d,
    data3: 0x4cbd,
    data4: [0x9c, 0x82, 0x1b, 0xc8, 0xd4, 0xee, 0xb9, 0xa5],
};

const GUID_CONTAINER_TIFF: Guid = Guid {
    data1: 0x163bcc30,
    data2: 0xe2e9,
    data3: 0x4f0b,
    data4: [0x96, 0x1d, 0xa3, 0xe9, 0xfd, 0xb7, 0x88, 0xa3],
};

#[link(name = "kernel32")]
extern "system" {
    fn LoadLibraryA(lp_lib_file_name: *const u8) -> *mut c_void;
    fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *mut c_void;
}

type CoInitializeExFn = unsafe extern "system" fn(*mut c_void, u32) -> i32;
type CoCreateInstanceFn = unsafe extern "system" fn(
    *const Guid,
    *mut c_void,
    u32,
    *const Guid,
    *mut *mut c_void,
) -> i32;

struct Ole32Api {
    co_init_ex: CoInitializeExFn,
    co_create: CoCreateInstanceFn,
}

static OLE32_API: OnceLock<Option<Ole32Api>> = OnceLock::new();

fn get_ole32() -> Result<&'static Ole32Api, String> {
    let opt = OLE32_API.get_or_init(|| unsafe {
        let h = LoadLibraryA(b"ole32.dll\0".as_ptr());
        if h.is_null() {
            return None;
        }
        let p_init = GetProcAddress(h, b"CoInitializeEx\0".as_ptr());
        let p_create = GetProcAddress(h, b"CoCreateInstance\0".as_ptr());
        if p_init.is_null() || p_create.is_null() {
            return None;
        }
        Some(Ole32Api {
            co_init_ex: core::mem::transmute(p_init),
            co_create: core::mem::transmute(p_create),
        })
    });
    opt.as_ref().ok_or_else(|| "Failed to load ole32.dll".to_string())
}

#[repr(C)]
struct ComObj {
    vtbl: *const *const c_void,
}

struct ComGuard(*mut ComObj);

impl Drop for ComGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let release: unsafe extern "system" fn(*mut ComObj) -> u32 =
                    core::mem::transmute(*(*self.0).vtbl.add(2));
                release(self.0);
            }
        }
    }
}

thread_local! {
    static TLS_WIC_FACTORY: Cell<*mut ComObj> = const { Cell::new(null_mut()) };
}

fn ensure_thread_wic_factory() -> Result<*mut ComObj, String> {
    let existing = TLS_WIC_FACTORY.with(|c| c.get());
    if !existing.is_null() {
        return Ok(existing);
    }
    let ole = get_ole32()?;
    unsafe {
        // COINIT_MULTITHREADED = 0; RPC_E_CHANGED_MODE (0x80010106) is acceptable if thread already init
        let hr_init = (ole.co_init_ex)(null_mut(), 0);
        if hr_init < 0 && (hr_init as u32) != 0x8001_0106 {
            return Err(format!("CoInitializeEx failed: 0x{:08x}", hr_init as u32));
        }
        let mut raw_factory: *mut c_void = null_mut();
        let mut hr = (ole.co_create)(
            &CLSID_WIC_IMAGING_FACTORY2,
            null_mut(),
            1, // CLSCTX_INPROC_SERVER
            &IID_IWIC_IMAGING_FACTORY,
            &mut raw_factory,
        );
        if hr < 0 || raw_factory.is_null() {
            hr = (ole.co_create)(
                &CLSID_WIC_IMAGING_FACTORY1,
                null_mut(),
                1,
                &IID_IWIC_IMAGING_FACTORY,
                &mut raw_factory,
            );
        }
        if hr < 0 || raw_factory.is_null() {
            return Err(format!("WIC factory creation failed: 0x{:08x}", hr as u32));
        }
        let ptr = raw_factory as *mut ComObj;
        TLS_WIC_FACTORY.with(|c| c.set(ptr));
        Ok(ptr)
    }
}

pub struct DecodedImage {
    pub format: String,
    pub mode: String,
    pub width: usize,
    pub height: usize,
    pub rgba: Vec<u8>,
}

fn sniff_header_mode(path: &Path, container_fmt: &str, src_pf: &Guid) -> String {
    let mut hdr = [0u8; 64];
    let n = File::open(path)
        .and_then(|mut f| f.read(&mut hdr))
        .unwrap_or(0);
    if n >= 26 && &hdr[0..8] == b"\x89PNG\r\n\x1a\n" && &hdr[12..16] == b"IHDR" {
        return match hdr[25] {
            0 => "L".to_string(),
            2 => "RGB".to_string(),
            3 => "P".to_string(),
            4 => "LA".to_string(),
            6 => "RGBA".to_string(),
            _ => "RGBA".to_string(),
        };
    }
    if container_fmt == "JPEG" {
        return "RGB".to_string();
    }
    if n >= 21 && &hdr[0..4] == b"RIFF" && &hdr[8..12] == b"WEBP" && &hdr[12..16] == b"VP8X" {
        if (hdr[20] & 0x10) != 0 {
            return "RGBA".to_string();
        }
        return "RGB".to_string();
    }
    if *src_pf == GUID_WIC_PIXEL_FORMAT_32BPP_RGBA
        || *src_pf == GUID_WIC_PIXEL_FORMAT_32BPP_BGRA
        || *src_pf == GUID_WIC_PIXEL_FORMAT_32BPP_PRGBA
        || *src_pf == GUID_WIC_PIXEL_FORMAT_32BPP_PBGRA
        || *src_pf == GUID_WIC_PIXEL_FORMAT_64BPP_RGBA
    {
        "RGBA".to_string()
    } else {
        "RGB".to_string()
    }
}

pub fn decode_image_wic(path: &Path) -> Result<DecodedImage, String> {
    let factory = ensure_thread_wic_factory()?;
    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    wide.push(0);

    unsafe {
        // IWICImagingFactory::[3] CreateDecoderFromFilename
        type CreateDecoderFn = unsafe extern "system" fn(
            *mut ComObj,
            *const u16,
            *const Guid,
            u32,
            u32,
            *mut *mut ComObj,
        ) -> i32;
        let create_decoder: CreateDecoderFn = core::mem::transmute(*(*factory).vtbl.add(3));
        let mut raw_decoder: *mut ComObj = null_mut();
        let hr = create_decoder(
            factory,
            wide.as_ptr(),
            null(),
            0x8000_0000, // GENERIC_READ
            0,           // WICDecodeMetadataCacheOnDemand
            &mut raw_decoder,
        );
        if hr < 0 || raw_decoder.is_null() {
            return Err(format!("WIC CreateDecoderFromFilename failed: 0x{:08x}", hr as u32));
        }
        let decoder = ComGuard(raw_decoder);

        // IWICBitmapDecoder::[5] GetContainerFormat
        type GetContainerFormatFn = unsafe extern "system" fn(*mut ComObj, *mut Guid) -> i32;
        let get_cf: GetContainerFormatFn = core::mem::transmute(*(*decoder.0).vtbl.add(5));
        let mut cf_guid = GUID_CONTAINER_PNG;
        let _ = get_cf(decoder.0, &mut cf_guid);
        let format = if cf_guid == GUID_CONTAINER_PNG {
            "PNG".to_string()
        } else if cf_guid == GUID_CONTAINER_JPEG {
            "JPEG".to_string()
        } else if cf_guid == GUID_CONTAINER_WEBP {
            "WEBP".to_string()
        } else if cf_guid == GUID_CONTAINER_BMP {
            "BMP".to_string()
        } else if cf_guid == GUID_CONTAINER_GIF {
            "GIF".to_string()
        } else if cf_guid == GUID_CONTAINER_TIFF {
            "TIFF".to_string()
        } else {
            path.extension()
                .and_then(|e| e.to_str())
                .unwrap_or("IMAGE")
                .to_ascii_uppercase()
        };

        // IWICBitmapDecoder::[13] GetFrame(0, &mut frame)
        type GetFrameFn = unsafe extern "system" fn(*mut ComObj, u32, *mut *mut ComObj) -> i32;
        let get_frame: GetFrameFn = core::mem::transmute(*(*decoder.0).vtbl.add(13));
        let mut raw_frame: *mut ComObj = null_mut();
        let hr_f = get_frame(decoder.0, 0, &mut raw_frame);
        if hr_f < 0 || raw_frame.is_null() {
            return Err(format!("WIC GetFrame(0) failed: 0x{:08x}", hr_f as u32));
        }
        let frame = ComGuard(raw_frame);

        // IWICBitmapSource::[3] GetSize
        type GetSizeFn = unsafe extern "system" fn(*mut ComObj, *mut u32, *mut u32) -> i32;
        let get_size: GetSizeFn = core::mem::transmute(*(*frame.0).vtbl.add(3));
        let mut w_u32: u32 = 0;
        let mut h_u32: u32 = 0;
        let hr_sz = get_size(frame.0, &mut w_u32, &mut h_u32);
        if hr_sz < 0 || w_u32 == 0 || h_u32 == 0 {
            return Err("WIC GetSize returned invalid dimensions".to_string());
        }
        let pixels = (w_u32 as u64) * (h_u32 as u64);
        if pixels > 67_108_864 {
            return Err(format!("Image dimensions {}x{} exceed 64MP safety limit", w_u32, h_u32));
        }

        // IWICBitmapSource::[4] GetPixelFormat
        type GetPixelFormatFn = unsafe extern "system" fn(*mut ComObj, *mut Guid) -> i32;
        let get_pf: GetPixelFormatFn = core::mem::transmute(*(*frame.0).vtbl.add(4));
        let mut src_pf = GUID_WIC_PIXEL_FORMAT_32BPP_RGBA;
        let _ = get_pf(frame.0, &mut src_pf);

        let mode = sniff_header_mode(path, &format, &src_pf);
        let width = w_u32 as usize;
        let height = h_u32 as usize;
        let stride = (w_u32 as usize).checked_mul(4).ok_or("Stride overflow")?;
        let total_bytes = stride.checked_mul(height).ok_or("Buffer size overflow")?;
        let mut rgba = vec![0u8; total_bytes];

        type CopyPixelsFn = unsafe extern "system" fn(*mut ComObj, *const c_void, u32, u32, *mut u8) -> i32;

        if src_pf == GUID_WIC_PIXEL_FORMAT_32BPP_RGBA {
            let copy_px: CopyPixelsFn = core::mem::transmute(*(*frame.0).vtbl.add(7));
            let hr_cp = copy_px(frame.0, null(), stride as u32, total_bytes as u32, rgba.as_mut_ptr());
            if hr_cp < 0 {
                return Err(format!("WIC CopyPixels(RGBA) failed: 0x{:08x}", hr_cp as u32));
            }
        } else if src_pf == GUID_WIC_PIXEL_FORMAT_32BPP_BGRA {
            let copy_px: CopyPixelsFn = core::mem::transmute(*(*frame.0).vtbl.add(7));
            let hr_cp = copy_px(frame.0, null(), stride as u32, total_bytes as u32, rgba.as_mut_ptr());
            if hr_cp < 0 {
                return Err(format!("WIC CopyPixels(BGRA) failed: 0x{:08x}", hr_cp as u32));
            }
            for px in rgba.chunks_exact_mut(4) {
                px.swap(0, 2);
            }
        } else {
            // IWICImagingFactory::[10] CreateFormatConverter
            type CreateConverterFn = unsafe extern "system" fn(*mut ComObj, *mut *mut ComObj) -> i32;
            let create_conv: CreateConverterFn = core::mem::transmute(*(*factory).vtbl.add(10));
            let mut raw_conv: *mut ComObj = null_mut();
            let hr_cc = create_conv(factory, &mut raw_conv);
            if hr_cc < 0 || raw_conv.is_null() {
                return Err(format!("WIC CreateFormatConverter failed: 0x{:08x}", hr_cc as u32));
            }
            let conv = ComGuard(raw_conv);

            // IWICFormatConverter::[8] Initialize
            type ConvInitFn = unsafe extern "system" fn(
                *mut ComObj,
                *mut ComObj,
                *const Guid,
                u32,
                *mut c_void,
                f64,
                u32,
            ) -> i32;
            let conv_init: ConvInitFn = core::mem::transmute(*(*conv.0).vtbl.add(8));
            let hr_init = conv_init(
                conv.0,
                frame.0,
                &GUID_WIC_PIXEL_FORMAT_32BPP_RGBA,
                0,
                null_mut(),
                0.0,
                0,
            );
            if hr_init < 0 {
                return Err(format!("WIC FormatConverter::Initialize failed: 0x{:08x}", hr_init as u32));
            }
            let copy_px: CopyPixelsFn = core::mem::transmute(*(*conv.0).vtbl.add(7));
            let hr_cp = copy_px(conv.0, null(), stride as u32, total_bytes as u32, rgba.as_mut_ptr());
            if hr_cp < 0 {
                return Err(format!("WIC FormatConverter::CopyPixels failed: 0x{:08x}", hr_cp as u32));
            }
        }

        Ok(DecodedImage {
            format,
            mode,
            width,
            height,
            rgba,
        })
    }
}
