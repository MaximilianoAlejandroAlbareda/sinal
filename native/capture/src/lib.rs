use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi_derive::napi;

use windows::core::{Interface, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, LPARAM, POINT, WPARAM};
use windows::Win32::Graphics::Direct3D11::{
    ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_BIND_RENDER_TARGET,
    D3D11_BIND_SHADER_RESOURCE, D3D11_BOX, D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX,
    D3D11_RESOURCE_MISC_SHARED_NTHANDLE, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT,
};
use windows::Win32::Graphics::Dxgi::Common::{
    DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709, DXGI_COLOR_SPACE_RGB_STUDIO_G22_NONE_P709,
    DXGI_COLOR_SPACE_TYPE, DXGI_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC,
};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIFactory1, IDXGIKeyedMutex, IDXGIOutput6, IDXGIResource1,
};
use windows::Win32::Graphics::Gdi::{
    MonitorFromPoint, MonitorFromWindow, HMONITOR, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL,
};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};

use windows_capture::capture::{Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::{GraphicsCaptureApi, InternalCaptureControl};
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    GraphicsCaptureItemType, MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};
use windows_capture::window::Window;
use windows_capture::GraphicsCaptureItem;

const DXGI_SHARED_RESOURCE_RW: u32 = 0x8000_0001;
const MIN_INTERVAL_MS: u64 = 8;
const ACQUIRE_TIMEOUT_MS: u32 = 16;
const SIZE_TOLERANCE_PX: u32 = 2;
const WIDTH_ALIGN_PX: u32 = 4;
const HDR_FALLBACK_REASON: &str = "HDR ou 10 bits não suportado pela captura nativa";

fn aligned_size(size: (u32, u32)) -> (u32, u32) {
    (size.0.next_multiple_of(WIDTH_ALIGN_PX), size.1 + size.1 % 2)
}

fn needs_new_pool(pool: (u32, u32), frame: (u32, u32)) -> bool {
    frame.0 > pool.0 + SIZE_TOLERANCE_PX
        || pool.0 > frame.0 + SIZE_TOLERANCE_PX + WIDTH_ALIGN_PX - 1
        || pool.1.abs_diff(frame.1) > SIZE_TOLERANCE_PX
}

fn is_sdr_8bit(
    color_space: DXGI_COLOR_SPACE_TYPE,
    bits_per_color: u32,
    format: DXGI_FORMAT,
) -> bool {
    let sdr_space = color_space == DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709
        || color_space == DXGI_COLOR_SPACE_RGB_STUDIO_G22_NONE_P709;
    sdr_space && bits_per_color <= 8 && format == DXGI_FORMAT_B8G8R8A8_UNORM
}

fn hdr_fallback_reason(hmonitor: HMONITOR) -> Option<String> {
    unsafe {
        let factory: IDXGIFactory1 = CreateDXGIFactory1().ok()?;
        let mut adapter_index = 0u32;
        loop {
            let adapter = match factory.EnumAdapters1(adapter_index) {
                Ok(adapter) => adapter,
                Err(_) => break,
            };
            adapter_index += 1;
            let mut output_index = 0u32;
            loop {
                let output = match adapter.EnumOutputs(output_index) {
                    Ok(output) => output,
                    Err(_) => break,
                };
                output_index += 1;
                let desc = match output.GetDesc() {
                    Ok(desc) => desc,
                    Err(_) => continue,
                };
                if desc.Monitor.0 != hmonitor.0 {
                    continue;
                }
                let output6: IDXGIOutput6 = match output.cast() {
                    Ok(output6) => output6,
                    Err(_) => return None,
                };
                let desc1 = match output6.GetDesc1() {
                    Ok(desc1) => desc1,
                    Err(_) => return None,
                };
                let sdr = is_sdr_8bit(
                    desc1.ColorSpace,
                    desc1.BitsPerColor,
                    DXGI_FORMAT_B8G8R8A8_UNORM,
                );
                return if sdr {
                    None
                } else {
                    Some(HDR_FALLBACK_REASON.to_string())
                };
            }
        }
    }
    None
}

struct SharedHandle(HANDLE);

unsafe impl Send for SharedHandle {}

impl Drop for SharedHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

type SharedHandles = Arc<Mutex<Vec<(u32, Vec<SharedHandle>)>>>;

struct Slot {
    texture: ID3D11Texture2D,
    keyed: IDXGIKeyedMutex,
}

struct Pool {
    slots: Vec<Slot>,
    next: usize,
    width: u32,
    height: u32,
    _device: ID3D11Device,
    _context: ID3D11DeviceContext,
}

fn create_pool(
    device: &ID3D11Device,
    context: &ID3D11DeviceContext,
    width: u32,
    height: u32,
    count: usize,
) -> std::result::Result<(Pool, Vec<SharedHandle>), String> {
    let desc = D3D11_TEXTURE2D_DESC {
        Width: width,
        Height: height,
        MipLevels: 1,
        ArraySize: 1,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
        Usage: D3D11_USAGE_DEFAULT,
        BindFlags: (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_RENDER_TARGET.0) as u32,
        CPUAccessFlags: 0,
        MiscFlags: (D3D11_RESOURCE_MISC_SHARED_NTHANDLE.0
            | D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX.0) as u32,
    };
    let mut slots = Vec::with_capacity(count);
    let mut handles = Vec::with_capacity(count);
    for i in 0..count {
        let mut tex: Option<ID3D11Texture2D> = None;
        unsafe { device.CreateTexture2D(&desc, None, Some(&mut tex)) }
            .map_err(|e| format!("CreateTexture2D slot {i}: {e}"))?;
        let texture = tex.ok_or_else(|| "CreateTexture2D: textura nula".to_string())?;
        let keyed: IDXGIKeyedMutex = texture
            .cast()
            .map_err(|e| format!("cast IDXGIKeyedMutex: {e}"))?;
        let resource: IDXGIResource1 = texture
            .cast()
            .map_err(|e| format!("cast IDXGIResource1: {e}"))?;
        let handle = unsafe { resource.CreateSharedHandle(None, DXGI_SHARED_RESOURCE_RW, PCWSTR::null()) }
            .map_err(|e| format!("CreateSharedHandle: {e}"))?;
        handles.push(SharedHandle(handle));
        slots.push(Slot { texture, keyed });
    }
    let pool = Pool {
        slots,
        next: 0,
        width,
        height,
        _device: device.clone(),
        _context: context.clone(),
    };
    Ok((pool, handles))
}

fn handle_bytes(handles: &[SharedHandle]) -> Vec<u8> {
    let mut out = Vec::with_capacity(handles.len() * 8);
    for handle in handles {
        let value = handle.0 .0 as isize as i64;
        out.extend_from_slice(&value.to_le_bytes());
    }
    out
}

impl Pool {
    unsafe fn copy_into(
        &mut self,
        src: &ID3D11Texture2D,
        frame: (u32, u32),
        context: &ID3D11DeviceContext,
    ) -> std::result::Result<(u32, u64), String> {
        let (pool_width, pool_height) = (self.width, self.height);
        let width = frame.0.min(pool_width);
        let height = frame.1.min(pool_height);
        let idx = self.next;
        self.next = (self.next + 1) % self.slots.len();
        let slot = &self.slots[idx];
        slot.keyed
            .AcquireSync(0, ACQUIRE_TIMEOUT_MS)
            .map_err(|_| "textura ocupada pelo leitor".to_string())?;
        let copy = |x: u32, y: u32, left: u32, top: u32, right: u32, bottom: u32| {
            let region = D3D11_BOX { left, top, front: 0, right, bottom, back: 1 };
            context.CopySubresourceRegion(&slot.texture, 0, x, y, 0, src, 0, Some(&region));
        };
        copy(0, 0, 0, 0, width, height);
        for y in height..pool_height {
            copy(0, y, 0, height - 1, width, height);
        }
        for x in width..pool_width {
            copy(x, 0, width - 1, 0, width, height);
            for y in height..pool_height {
                copy(x, y, width - 1, height - 1, width, height);
            }
        }
        context.Flush();
        slot.keyed
            .ReleaseSync(0)
            .map_err(|e| format!("ReleaseSync: {e}"))?;
        Ok((idx as u32, 0))
    }
}

struct Stats {
    frames: AtomicU64,
    emitted: AtomicU64,
    errors: AtomicU64,
    busy: AtomicU64,
    repeated: AtomicU64,
    copy_ns: AtomicU64,
    copy_max_ns: AtomicU64,
}

impl Stats {
    fn new() -> Self {
        Self {
            frames: AtomicU64::new(0),
            emitted: AtomicU64::new(0),
            errors: AtomicU64::new(0),
            busy: AtomicU64::new(0),
            repeated: AtomicU64::new(0),
            copy_ns: AtomicU64::new(0),
            copy_max_ns: AtomicU64::new(0),
        }
    }

    fn record(
        &self,
        slot: u32,
        timestamp: f64,
        generation: u32,
        copy_ns: u64,
        cb: &ThreadsafeFunction<FrameInfo, ()>,
    ) {
        self.emitted.fetch_add(1, Ordering::Relaxed);
        let _ = cb.call(
            Ok(FrameInfo {
                slot,
                timestamp,
                generation,
            }),
            ThreadsafeFunctionCallMode::NonBlocking,
        );
        self.frames.fetch_add(1, Ordering::Relaxed);
        self.copy_ns.fetch_add(copy_ns, Ordering::Relaxed);
        let mut prev = self.copy_max_ns.load(Ordering::Relaxed);
        while copy_ns > prev {
            match self.copy_max_ns.compare_exchange_weak(
                prev,
                copy_ns,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(_) => break,
                Err(p) => prev = p,
            }
        }
    }

    fn error(&self) {
        self.errors.fetch_add(1, Ordering::Relaxed);
    }
}

struct WgcFlags {
    stats: Arc<Stats>,
    armed: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    unsupported: Arc<AtomicBool>,
    pending: Arc<Mutex<Option<(u32, u64, u32)>>>,
    thread_id: Arc<AtomicU32>,
    width: Arc<AtomicU32>,
    height: Arc<AtomicU32>,
    on_frame: Arc<ThreadsafeFunction<FrameInfo, ()>>,
    on_textures: Arc<ThreadsafeFunction<CaptureInfo, ()>>,
    on_ended: Arc<ThreadsafeFunction<String, ()>>,
    handles: SharedHandles,
    cursor_label: String,
    pool_size: usize,
}

struct WgcCapture {
    flags: WgcFlags,
    pool: Option<Pool>,
    generation: u32,
    last_ts: u64,
}

unsafe impl Send for WgcCapture {}

impl GraphicsCaptureApiHandler for WgcCapture {
    type Flags = WgcFlags;
    type Error = String;

    fn new(ctx: Context<Self::Flags>) -> std::result::Result<Self, Self::Error> {
        unsafe {
            ctx.flags
                .thread_id
                .store(GetCurrentThreadId(), Ordering::SeqCst);
        }
        Ok(Self {
            flags: ctx.flags,
            pool: None,
            generation: 0,
            last_ts: 0,
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        capture_control: InternalCaptureControl,
    ) -> std::result::Result<(), Self::Error> {
        if self.flags.stop.load(Ordering::Relaxed) {
            capture_control.stop();
            return Ok(());
        }
        let mut frame_desc = D3D11_TEXTURE2D_DESC::default();
        unsafe { frame.as_raw_texture().GetDesc(&mut frame_desc) };
        if !is_sdr_8bit(
            DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709,
            8,
            frame_desc.Format,
        ) {
            if !self.flags.unsupported.swap(true, Ordering::SeqCst) {
                let _ = self.flags.on_ended.call(
                    Ok(HDR_FALLBACK_REASON.to_string()),
                    ThreadsafeFunctionCallMode::NonBlocking,
                );
            }
            capture_control.stop();
            return Ok(());
        }
        let width = frame.width();
        let height = frame.height();
        if width == 0 || height == 0 {
            self.flags.stats.error();
            return Ok(());
        }
        let resized = match &self.pool {
            Some(pool) => needs_new_pool((pool.width, pool.height), (width, height)),
            None => true,
        };
        if resized {
            let (pool_width, pool_height) = aligned_size((width, height));
            let (pool, handles) = create_pool(
                frame.device(),
                frame.device_context(),
                pool_width,
                pool_height,
                self.flags.pool_size,
            )?;
            self.generation = self.generation.wrapping_add(1).max(1);
            self.last_ts = 0;
            let info = CaptureInfo {
                generation: self.generation,
                handles: Buffer::from(handle_bytes(&handles)),
                width: pool_width,
                height: pool_height,
                slots: pool.slots.len() as u32,
                cursor: self.flags.cursor_label.clone(),
            };
            self.flags
                .handles
                .lock()
                .unwrap()
                .push((self.generation, handles));
            self.pool = Some(pool);
            self.flags.width.store(pool_width, Ordering::Relaxed);
            self.flags.height.store(pool_height, Ordering::Relaxed);
            let _ = self
                .flags
                .on_textures
                .call(Ok(info), ThreadsafeFunctionCallMode::NonBlocking);
        }
        let raw_ts = match frame.timestamp() {
            Ok(t) if t.Duration > 0 => t.Duration as u64 / 10,
            _ => {
                self.flags.stats.error();
                self.last_ts + 1
            }
        };
        let ts_us = if raw_ts <= self.last_ts {
            self.flags.stats.repeated.fetch_add(1, Ordering::Relaxed);
            self.last_ts + 1
        } else {
            raw_ts
        };
        self.last_ts = ts_us;
        let generation = self.generation;
        let pool = self.pool.as_mut().unwrap();
        let started = std::time::Instant::now();
        let copied = unsafe {
            pool.copy_into(frame.as_raw_texture(), (width, height), frame.device_context())
        };
        let elapsed_ns = started.elapsed().as_nanos() as u64;
        match copied {
            Ok((slot, _)) => {
                if self.flags.armed.load(Ordering::Relaxed) {
                    self.flags.stats.record(
                        slot,
                        ts_us as f64,
                        generation,
                        elapsed_ns,
                        &self.flags.on_frame,
                    );
                } else {
                    *self.flags.pending.lock().unwrap() = Some((slot, ts_us, generation));
                    if self.flags.armed.load(Ordering::Relaxed) {
                        let pending = self.flags.pending.lock().unwrap().take();
                        if let Some((pending_slot, pending_ts, pending_generation)) = pending {
                            self.flags.stats.record(
                                pending_slot,
                                pending_ts as f64,
                                pending_generation,
                                elapsed_ns,
                                &self.flags.on_frame,
                            );
                        }
                    }
                }
            }
            Err(_) => {
                self.flags.stats.busy.fetch_add(1, Ordering::Relaxed);
                self.flags.stats.error();
            }
        }
        Ok(())
    }
}

fn resolve_monitor(opts: &CreateOptions) -> std::result::Result<Monitor, String> {
    let (Some(x), Some(y)) = (opts.monitor_x, opts.monitor_y) else {
        return Err("monitor sem posição válida".to_string());
    };
    let hmonitor = unsafe { MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONULL) };
    if hmonitor.is_invalid() {
        return Err(format!("monitor não encontrado em {x},{y}"));
    }
    Ok(Monitor::from_raw_hmonitor(hmonitor.0))
}

fn resolve_window(opts: &CreateOptions) -> std::result::Result<Window, String> {
    let hwnd = opts
        .hwnd
        .filter(|v| v.is_finite() && *v > 0.0)
        .ok_or_else(|| "janela sem identificador válido".to_string())?;
    let raw = hwnd as i64 as usize as *mut c_void;
    let window = Window::from_raw_hwnd(raw);
    if !window.is_valid() {
        return Err("a janela não está mais disponível".to_string());
    }
    Ok(window)
}

struct CaptureSupport {
    cursor: bool,
    border: bool,
    secondary_windows: bool,
    min_interval: bool,
}

fn capture_support() -> &'static CaptureSupport {
    static SUPPORT: OnceLock<CaptureSupport> = OnceLock::new();
    SUPPORT.get_or_init(|| CaptureSupport {
        cursor: GraphicsCaptureApi::is_cursor_settings_supported().unwrap_or(false),
        border: GraphicsCaptureApi::is_border_settings_supported().unwrap_or(false),
        secondary_windows: GraphicsCaptureApi::is_secondary_windows_supported().unwrap_or(false),
        min_interval: GraphicsCaptureApi::is_minimum_update_interval_supported().unwrap_or(false),
    })
}

static KEPT_ITEM: Mutex<Option<(Monitor, GraphicsCaptureItem)>> = Mutex::new(None);

fn keep_primary_item() {
    let Ok(monitor) = Monitor::primary() else {
        return;
    };
    let mut kept = KEPT_ITEM.lock().unwrap();
    if matches!(&*kept, Some((current, _)) if *current == monitor) {
        return;
    }
    let item: windows::core::Result<GraphicsCaptureItemType> = monitor.try_into();
    if let Ok(GraphicsCaptureItemType::Monitor((item, monitor))) = item {
        *kept = Some((monitor, item));
    }
}

#[allow(clippy::too_many_arguments)]
enum CaptureSource {
    Window(Window),
    Monitor(Monitor),
}

fn run_wgc(
    opts: CreateOptions,
    stats: Arc<Stats>,
    armed: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    thread_id: Arc<AtomicU32>,
    width: Arc<AtomicU32>,
    height: Arc<AtomicU32>,
    on_frame: Arc<ThreadsafeFunction<FrameInfo, ()>>,
    on_textures: Arc<ThreadsafeFunction<CaptureInfo, ()>>,
    on_ended: Arc<ThreadsafeFunction<String, ()>>,
    pending: Arc<Mutex<Option<(u32, u64, u32)>>>,
    handles: SharedHandles,
    cursor_label: String,
    pool_size: usize,
) {
    keep_primary_item();
    let support = capture_support();
    let cursor = if !opts.cursor {
        CursorCaptureSettings::WithoutCursor
    } else if support.cursor {
        CursorCaptureSettings::WithCursor
    } else {
        CursorCaptureSettings::Default
    };
    let border = if support.border {
        DrawBorderSettings::WithoutBorder
    } else {
        DrawBorderSettings::Default
    };
    let secondary = if support.secondary_windows {
        SecondaryWindowSettings::Exclude
    } else {
        SecondaryWindowSettings::Default
    };
    let min_settings = if support.min_interval {
        MinimumUpdateIntervalSettings::Custom(Duration::from_millis(MIN_INTERVAL_MS))
    } else {
        MinimumUpdateIntervalSettings::Default
    };
    let unsupported = Arc::new(AtomicBool::new(false));
    let source = if opts.source == "window" {
        resolve_window(&opts).map(CaptureSource::Window)
    } else {
        resolve_monitor(&opts).map(CaptureSource::Monitor)
    };
    let source = match source {
        Ok(source) => source,
        Err(err) => {
            if !stop.load(Ordering::Relaxed) {
                let _ = on_ended.call(Ok(err), ThreadsafeFunctionCallMode::NonBlocking);
            }
            return;
        }
    };
    let hmonitor = match &source {
        CaptureSource::Window(window) => unsafe {
            MonitorFromWindow(
                windows::Win32::Foundation::HWND(window.as_raw_hwnd()),
                MONITOR_DEFAULTTONEAREST,
            )
        },
        CaptureSource::Monitor(monitor) => HMONITOR(monitor.as_raw_hmonitor()),
    };
    if let Some(reason) = hdr_fallback_reason(hmonitor) {
        if !stop.load(Ordering::Relaxed) {
            let _ = on_ended.call(Ok(reason), ThreadsafeFunctionCallMode::NonBlocking);
        }
        return;
    }
    let flags = WgcFlags {
        stats,
        armed,
        stop: stop.clone(),
        unsupported: unsupported.clone(),
        pending,
        thread_id,
        width,
        height,
        on_frame,
        on_textures,
        on_ended: on_ended.clone(),
        handles,
        cursor_label,
        pool_size,
    };
    let item: windows::core::Result<GraphicsCaptureItemType> = match source {
        CaptureSource::Window(window) => window.try_into(),
        CaptureSource::Monitor(monitor) => monitor.try_into(),
    };
    let item = match item {
        Ok(item) => item,
        Err(err) => {
            if !stop.load(Ordering::Relaxed) {
                let _ = on_ended.call(
                    Ok(format!("falha na captura: {err}")),
                    ThreadsafeFunctionCallMode::NonBlocking,
                );
            }
            return;
        }
    };
    let started = WgcCapture::start(Settings::new(
        item,
        cursor,
        border,
        secondary,
        min_settings,
        DirtyRegionSettings::Default,
        ColorFormat::Bgra8,
        flags,
    ))
    .map_err(|e| format!("{e:?}"));
    if stop.load(Ordering::Relaxed) || unsupported.load(Ordering::Relaxed) {
        return;
    }
    let message = match started {
        Ok(()) => "captura encerrada pelo Windows".to_string(),
        Err(err) => format!("falha na captura: {err}"),
    };
    let _ = on_ended.call(Ok(message), ThreadsafeFunctionCallMode::NonBlocking);
}

#[napi(object)]
pub struct CreateOptions {
    pub source: String,
    pub cursor: bool,
    pub hwnd: Option<f64>,
    pub monitor_x: Option<i32>,
    pub monitor_y: Option<i32>,
    pub pool: Option<u32>,
}

#[napi(object)]
pub struct CaptureInfo {
    pub generation: u32,
    pub handles: Buffer,
    pub width: u32,
    pub height: u32,
    pub slots: u32,
    pub cursor: String,
}

#[napi(object)]
pub struct FrameInfo {
    pub slot: u32,
    pub timestamp: f64,
    pub generation: u32,
}

#[napi(object)]
pub struct StopStats {
    pub frames: u32,
    pub emitted: u32,
    pub errors: u32,
    pub busy: u32,
    pub repeated: u32,
    pub copy_avg_ms: f64,
    pub copy_max_ms: f64,
    pub width: u32,
    pub height: u32,
    pub cursor: String,
}

struct Session {
    stop: Arc<AtomicBool>,
    armed: Arc<AtomicBool>,
    stats: Arc<Stats>,
    pending: Arc<Mutex<Option<(u32, u64, u32)>>>,
    on_frame: Arc<ThreadsafeFunction<FrameInfo, ()>>,
    handles: SharedHandles,
    join: Option<JoinHandle<()>>,
    thread_id: Arc<AtomicU32>,
    width: Arc<AtomicU32>,
    height: Arc<AtomicU32>,
    cursor: String,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

fn stop_thread(join: JoinHandle<()>, thread_id: &Arc<AtomicU32>) {
    let tid = thread_id.load(Ordering::SeqCst);
    if tid != 0 {
        unsafe {
            let _ = PostThreadMessageW(tid, WM_QUIT, WPARAM::default(), LPARAM::default());
        }
    }
    let _ = join.join();
}

#[napi]
pub fn create_capture(
    options: CreateOptions,
    on_frame: Arc<ThreadsafeFunction<FrameInfo, ()>>,
    on_textures: Arc<ThreadsafeFunction<CaptureInfo, ()>>,
    on_ended: Arc<ThreadsafeFunction<String, ()>>,
) -> Result<()> {
    let mut guard = SESSION.lock().unwrap();
    if guard.is_some() {
        return Err(napi::Error::from_reason("captura já em andamento"));
    }
    if options.source != "window" && options.source != "monitor" {
        return Err(napi::Error::from_reason(format!(
            "fonte não suportada: {}",
            options.source
        )));
    }
    if options.source == "window" {
        resolve_window(&options).map_err(napi::Error::from_reason)?;
    } else {
        resolve_monitor(&options).map_err(napi::Error::from_reason)?;
    }
    let pool_size = options.pool.unwrap_or(3).clamp(1, 8) as usize;
    let cursor_label = if options.cursor {
        "with_cursor"
    } else {
        "without_cursor"
    }
    .to_string();
    let stats = Arc::new(Stats::new());
    let armed = Arc::new(AtomicBool::new(false));
    let stop = Arc::new(AtomicBool::new(false));
    let pending = Arc::new(Mutex::new(None));
    let thread_id = Arc::new(AtomicU32::new(0));
    let width = Arc::new(AtomicU32::new(0));
    let height = Arc::new(AtomicU32::new(0));
    let handles: SharedHandles = Arc::new(Mutex::new(Vec::new()));
    let handles_t = handles.clone();
    let cursor_t = cursor_label.clone();
    let stats_t = stats.clone();
    let armed_t = armed.clone();
    let stop_t = stop.clone();
    let pending_t = pending.clone();
    let on_frame_t = on_frame.clone();
    let tid_t = thread_id.clone();
    let width_t = width.clone();
    let height_t = height.clone();
    let join = thread::Builder::new()
        .name("sinal-wgc".to_string())
        .spawn(move || {
            run_wgc(
                options,
                stats_t,
                armed_t,
                stop_t,
                tid_t,
                width_t,
                height_t,
                on_frame_t,
                on_textures,
                on_ended,
                pending_t,
                handles_t,
                cursor_t,
                pool_size,
            )
        })
        .map_err(|e| napi::Error::from_reason(format!("falha ao iniciar a captura: {e}")))?;
    *guard = Some(Session {
        stop,
        armed,
        stats,
        pending,
        on_frame,
        handles,
        join: Some(join),
        thread_id,
        width,
        height,
        cursor: cursor_label,
    });
    Ok(())
}

#[napi]
pub fn arm_capture() -> Result<()> {
    let guard = SESSION.lock().unwrap();
    let session = guard
        .as_ref()
        .ok_or_else(|| napi::Error::from_reason("nenhuma captura em andamento"))?;
    session.armed.store(true, Ordering::Relaxed);
    let pending = session.pending.lock().unwrap().take();
    if let Some((slot, ts_us, generation)) = pending {
        session.stats.record(slot, ts_us as f64, generation, 0, &session.on_frame);
    }
    Ok(())
}

#[napi]
pub fn release_handles(generation: u32) -> Result<()> {
    let guard = SESSION.lock().unwrap();
    let session = guard
        .as_ref()
        .ok_or_else(|| napi::Error::from_reason("nenhuma captura em andamento"))?;
    session
        .handles
        .lock()
        .unwrap()
        .retain(|(current, _)| *current != generation);
    Ok(())
}

#[napi]
pub fn disarm_capture() -> Result<()> {
    let guard = SESSION.lock().unwrap();
    let session = guard
        .as_ref()
        .ok_or_else(|| napi::Error::from_reason("nenhuma captura em andamento"))?;
    session.armed.store(false, Ordering::Relaxed);
    Ok(())
}

#[napi]
pub fn stop_capture() -> Result<StopStats> {
    let session = SESSION
        .lock()
        .unwrap()
        .take()
        .ok_or_else(|| napi::Error::from_reason("nenhuma captura em andamento"))?;
    session.armed.store(false, Ordering::Relaxed);
    session.stop.store(true, Ordering::Relaxed);
    if let Some(join) = session.join {
        stop_thread(join, &session.thread_id);
    }
    let frames = session.stats.frames.load(Ordering::Relaxed);
    let emitted = session.stats.emitted.load(Ordering::Relaxed);
    let errors = session.stats.errors.load(Ordering::Relaxed);
    let copy_ns = session.stats.copy_ns.load(Ordering::Relaxed);
    let copy_max_ns = session.stats.copy_max_ns.load(Ordering::Relaxed);
    let clamp = |v: u64| v.min(u32::MAX as u64) as u32;
    Ok(StopStats {
        frames: clamp(frames),
        emitted: clamp(emitted),
        errors: clamp(errors),
        busy: clamp(session.stats.busy.load(Ordering::Relaxed)),
        repeated: clamp(session.stats.repeated.load(Ordering::Relaxed)),
        copy_avg_ms: if frames > 0 {
            copy_ns as f64 / frames as f64 / 1_000_000.0
        } else {
            0.0
        },
        copy_max_ms: copy_max_ns as f64 / 1_000_000.0,
        width: session.width.load(Ordering::Relaxed),
        height: session.height.load(Ordering::Relaxed),
        cursor: session.cursor,
    })
}
