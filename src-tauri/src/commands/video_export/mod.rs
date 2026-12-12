mod ffmpeg;
mod io;
mod power;

use ffmpeg::probe_ffmpeg_sync;
#[cfg(desktop)]
use ffmpeg::{
    build_ffmpeg_mux_args, build_ffmpeg_video_args, configure_ffmpeg_command,
    probe_ffmpeg_with_path, read_capped_stderr, select_ffmpeg_encoder, tail_lines,
};
use io::{
    container_extension, expected_raw_frame_bytes, export_temp_root, extract_raw_body, header_str,
    is_safe_session_id, move_picked_destination, next_session_id, validate_export_request,
};
use power::ExportActivityGuard;
use serde::{Deserialize, Serialize};
#[cfg(any(test, desktop))]
use std::collections::BTreeMap;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use tauri::ipc::Request;
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(desktop)]
use std::io::BufWriter;
#[cfg(desktop)]
use std::process::{Child, Stdio};
#[cfg(desktop)]
use std::sync::mpsc::{self, SyncSender};
#[cfg(desktop)]
use std::thread::JoinHandle;

#[cfg(any(test, desktop))]
const MAX_PIPE_QUEUE_BYTES: usize = 256 * 1024 * 1024;
#[cfg(any(test, desktop))]
const MIN_PIPE_QUEUE_CAPACITY: usize = 2;
#[cfg(any(test, desktop))]
const MAX_PIPE_QUEUE_CAPACITY: usize = 12;
#[cfg(any(test, desktop))]
const MAX_PENDING_REORDER_BATCHES: usize = 16;
#[cfg(desktop)]
const WRITER_BUFFER_BYTES: usize = 16 * 1024 * 1024;
#[cfg(desktop)]
const MAX_REPEAT_BATCH_COUNT: u32 = 100_000;

const FINISH_STATE_RUNNING: u8 = 0;
const FINISH_STATE_CANCELLED: u8 = 1;
const FINISH_STATE_COMMITTING: u8 = 2;
const EXPORT_COMMITTING_EVENT: &str = "video-export-committing";

/// Cancel and commit race on one atomic so exactly one of them wins.
#[derive(Default)]
struct FinishCancelState {
    state: AtomicU8,
}

impl FinishCancelState {
    fn request_cancel(&self) -> bool {
        match self.state.compare_exchange(
            FINISH_STATE_RUNNING,
            FINISH_STATE_CANCELLED,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            Ok(_) => true,
            Err(current) => current == FINISH_STATE_CANCELLED,
        }
    }

    fn is_cancelled(&self) -> bool {
        self.state.load(Ordering::Acquire) == FINISH_STATE_CANCELLED
    }

    fn try_enter_commit(&self) -> bool {
        self.state
            .compare_exchange(
                FINISH_STATE_RUNNING,
                FINISH_STATE_COMMITTING,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .is_ok()
    }
}

#[derive(Default)]
pub struct VideoExportSessions {
    inner: Mutex<HashMap<String, ExportSessionEntry>>,
    finishing: Arc<Mutex<HashMap<String, Arc<FinishCancelState>>>>,
}

impl VideoExportSessions {
    pub fn cleanup_all(&self) {
        if let Ok(finishing) = self.finishing.lock() {
            for state in finishing.values() {
                state.request_cancel();
            }
        }
        let entries: Vec<ExportSessionEntry> = {
            let Ok(mut map) = self.inner.lock() else {
                return;
            };
            map.drain().map(|(_, entry)| entry).collect()
        };
        for entry in entries {
            cleanup_session(entry);
        }
    }
}

const STALE_EXPORT_DIR_MIN_AGE: Duration = Duration::from_secs(60);
const SESSION_LOCK_FILE: &str = ".session.lock";

fn acquire_session_dir_lock(session_dir: &Path) -> Result<File, String> {
    let lock_path = session_dir.join(SESSION_LOCK_FILE);
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&lock_path)
        .map_err(|error| format!("创建视频导出会话锁文件失败: {error}"))?;
    file.try_lock()
        .map_err(|error| format!("锁定视频导出会话目录失败: {error}"))?;
    Ok(file)
}

fn is_session_dir_locked_by_another_process(session_dir: &Path) -> bool {
    let lock_path = session_dir.join(SESSION_LOCK_FILE);
    if !lock_path.exists() {
        return false;
    }
    let Ok(file) = OpenOptions::new().read(true).write(true).open(&lock_path) else {
        // If we cannot open the lock file (e.g., Windows sharing violation), assume it is in use.
        return true;
    };
    match file.try_lock() {
        Ok(()) => {
            let _ = file.unlock();
            false
        }
        Err(TryLockError::WouldBlock) => true,
        Err(TryLockError::Error(_)) => true,
    }
}

fn cleanup_stale_export_dirs_in(root: &Path, active_ids: &HashSet<String>, min_age: Duration) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("vexp-") || active_ids.contains(name) {
            continue;
        }
        // Cross-process ownership check: skip directories locked by another live app instance.
        if is_session_dir_locked_by_another_process(&path) {
            continue;
        }
        // Secondary guard: avoid racing with a freshly created dir before its lock file exists.
        if !min_age.is_zero() {
            if let Ok(modified) = entry.metadata().and_then(|m| m.modified()) {
                if now
                    .duration_since(modified)
                    .map(|age| age < min_age)
                    .unwrap_or(true)
                {
                    continue;
                }
            }
        }
        let _ = fs::remove_dir_all(&path);
    }
}

pub fn cleanup_stale_export_dirs(app: &AppHandle) {
    let Ok(root) = export_temp_root(app) else {
        return;
    };
    let active_ids: HashSet<String> = app
        .try_state::<VideoExportSessions>()
        .and_then(|sessions| sessions.inner.lock().ok().map(|map| map.keys().cloned().collect()))
        .unwrap_or_default();
    cleanup_stale_export_dirs_in(&root, &active_ids, STALE_EXPORT_DIR_MIN_AGE);
}

struct TempDirGuard {
    path: Option<PathBuf>,
    lock_file: Option<File>,
}

impl TempDirGuard {
    fn new(path: PathBuf) -> Self {
        Self {
            path: Some(path),
            lock_file: None,
        }
    }

    fn with_lock(path: PathBuf, lock_file: Option<File>) -> Self {
        Self {
            path: Some(path),
            lock_file,
        }
    }

    fn disarm(&mut self) {
        self.path = None;
        self.lock_file = None;
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        // Release the lock file handle before removing the directory (required on Windows).
        drop(self.lock_file.take());
        if let Some(path) = self.path.take() {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

#[cfg(any(test, desktop))]
struct OrderedBatchQueue {
    next_seq: u64,
    pending: BTreeMap<u64, (Arc<Vec<u8>>, u64)>,
    max_pending: usize,
}

#[cfg(any(test, desktop))]
impl OrderedBatchQueue {
    fn new(max_pending: usize) -> Self {
        Self {
            next_seq: 0,
            pending: BTreeMap::new(),
            max_pending,
        }
    }

    fn push(
        &mut self,
        seq: Option<u64>,
        chunk: Arc<Vec<u8>>,
        frames: u64,
    ) -> Result<Vec<(Arc<Vec<u8>>, u64)>, String> {
        let assigned_seq = seq.unwrap_or(self.next_seq);
        if assigned_seq < self.next_seq || self.pending.contains_key(&assigned_seq) {
            return Err(format!(
                "Duplicate or stale video batch sequence: seq={assigned_seq}, expected>={}",
                self.next_seq
            ));
        }
        if assigned_seq > self.next_seq && self.pending.len() >= self.max_pending {
            return Err(format!(
                "Too many out-of-order video batches queued (limit={})",
                self.max_pending
            ));
        }

        self.pending.insert(assigned_seq, (chunk, frames));
        let mut ready = Vec::new();
        while let Some(item) = self.pending.remove(&self.next_seq) {
            self.next_seq = self.next_seq.saturating_add(1);
            ready.push(item);
        }
        Ok(ready)
    }

    fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }
}

#[cfg(any(test, desktop))]
fn compute_pipe_queue_capacity(expected_frame_bytes: usize) -> usize {
    let estimated_batch_bytes = expected_frame_bytes.saturating_mul(4).max(1);
    (MAX_PIPE_QUEUE_BYTES / estimated_batch_bytes)
        .clamp(MIN_PIPE_QUEUE_CAPACITY, MAX_PIPE_QUEUE_CAPACITY)
}

enum ExportSessionEntry {
    WebCodecs(Arc<Mutex<WebCodecsSession>>),
    #[cfg(desktop)]
    Ffmpeg(Arc<Mutex<FfmpegSession>>),
}

struct WebCodecsSession {
    session_dir: PathBuf,
    output_path: PathBuf,
    file: Option<File>,
    lock_file: Option<File>,
    bytes_written: u64,
    _activity_guard: ExportActivityGuard,
}

#[cfg(desktop)]
struct FfmpegSession {
    session_dir: PathBuf,
    lock_file: Option<File>,
    video_only_path: PathBuf,
    wav_path: PathBuf,
    final_path: PathBuf,
    ffmpeg_path: PathBuf,
    container: String,
    audio_codec: String,
    frame_tx: Option<SyncSender<Arc<Vec<u8>>>>,
    send_gate: Arc<Mutex<()>>,
    batch_queue: OrderedBatchQueue,
    writer_handle: Option<JoinHandle<Result<(), String>>>,
    stderr_handle: Option<JoinHandle<String>>,
    child: Option<Child>,
    expected_frame_bytes: usize,
    frames_written: u64,
    /// 最近一批已按序提交到管道的原始字节，供重复帧复用。
    last_batch: Option<Arc<Vec<u8>>>,
    /// last_batch 中包含的帧数，用于重复写入时正确累加 frames_written。
    last_batch_frames: u64,
    _activity_guard: ExportActivityGuard,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FfmpegCapabilities {
    pub available: bool,
    pub executable_path: Option<String>,
    pub version: Option<String>,
    pub custom_path_invalid: bool,
    pub hardware_encoders: Vec<String>,
    pub software_encoders: Vec<String>,
    #[serde(default = "default_true")]
    pub supports_nv16_input: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct StartExportRequest {
    pub mode: String,
    pub container: String,
    pub video_codec: String,
    pub audio_codec: String,
    pub pixel_format: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub bitrate_kbps: Option<u32>,
    pub crf: Option<u8>,
    pub hardware_accel: bool,
    #[serde(default)]
    pub transparent_alpha: bool,
    pub ffmpeg_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartExportResponse {
    pub session_id: String,
    pub selected_encoder: Option<String>,
    pub expected_frame_bytes: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishExportResponse {
    pub output_path: String,
    pub file_size_bytes: u64,
}

#[tauri::command]
pub async fn probe_ffmpeg_capabilities(
    custom_path: Option<String>,
) -> Result<FfmpegCapabilities, String> {
    tauri::async_runtime::spawn_blocking(move || probe_ffmpeg_sync(custom_path.as_deref()))
        .await
        .map_err(|error| format!("FFmpeg probe task failed: {error}"))
}

#[tauri::command]
pub async fn export_start_session(
    app: AppHandle,
    sessions: State<'_, VideoExportSessions>,
    request: StartExportRequest,
) -> Result<StartExportResponse, String> {
    validate_export_request(&request)?;

    let session_id = next_session_id();
    let session_dir = export_temp_root(&app)?.join(&session_id);
    let container_ext = container_extension(&request.container)?;
    let expected_frame_bytes = if request.mode == "webcodecs" {
        0
    } else {
        expected_raw_frame_bytes(request.width, request.height, &request.pixel_format)?
    };

    #[cfg(desktop)]
    let session_id_for_spawn = session_id.clone();
    let created = tauri::async_runtime::spawn_blocking(move || {
        fs::create_dir_all(&session_dir)
            .map_err(|error| format!("创建视频导出缓存目录失败: {error}"))?;
        let mut temp_guard = TempDirGuard::new(session_dir.clone());
        let lock_file = acquire_session_dir_lock(&session_dir)?;

        match request.mode.as_str() {
            "webcodecs" => {
                let output_path = session_dir.join(format!("output.{container_ext}"));
                let file = OpenOptions::new()
                    .create(true)
                    .truncate(true)
                    .read(true)
                    .write(true)
                    .open(&output_path)
                    .map_err(|error| format!("创建导出临时文件失败: {error}"))?;

                let entry = ExportSessionEntry::WebCodecs(Arc::new(Mutex::new(WebCodecsSession {
                    session_dir: session_dir.clone(),
                    output_path,
                    file: Some(file),
                    lock_file: Some(lock_file),
                    bytes_written: 0,
                    _activity_guard: ExportActivityGuard::acquire("Video export (WebCodecs)"),
                })));
                temp_guard.disarm();
                Ok((entry, None))
            }
            "ffmpeg" => {
                #[cfg(not(desktop))]
                {
                    drop(lock_file);
                    Err("移动平台暂不支持 FFmpeg 后端，请使用 WebCodecs 引擎。".into())
                }

                #[cfg(desktop)]
                {
                    let (caps, executable_path) =
                        probe_ffmpeg_with_path(request.ffmpeg_path.as_deref());
                    if caps.custom_path_invalid {
                        return Err("设置中指定的 FFmpeg 路径无效或不可执行。".into());
                    }
                    let executable_path = match executable_path {
                        Some(path) => path,
                        None => {
                            return Err(
                                "未检测到可用的 FFmpeg 可执行文件，请在设置中配置路径。".into()
                            );
                        }
                    };
                    let selected_encoder = select_ffmpeg_encoder(
                        &request.video_codec,
                        request.hardware_accel,
                        request.transparent_alpha,
                        request.crf.is_some(),
                        &caps.hardware_encoders,
                        &caps.software_encoders,
                    )
                    .ok_or_else(|| {
                        if request.crf.is_some() {
                            format!(
                                "当前 FFmpeg 未包含支持 CRF 质量模式的 {} 编码器，请改用码率模式或开启硬件加速。",
                                request.video_codec
                            )
                        } else {
                            format!("当前 FFmpeg 未包含可用的 {} 编码器。", request.video_codec)
                        }
                    })?;

                    let video_only_path = session_dir.join(format!("video_only.{container_ext}"));
                    let wav_path = session_dir.join("audio.wav");
                    let final_path = session_dir.join(format!("final.{container_ext}"));
                    let args =
                        build_ffmpeg_video_args(&request, &selected_encoder, &video_only_path)?;

                    let mut command = configure_ffmpeg_command(&executable_path);
                    command
                        .args(&args)
                        .stdin(Stdio::piped())
                        .stdout(Stdio::null())
                        .stderr(Stdio::piped());

                    let mut child = command
                        .spawn()
                        .map_err(|error| format!("启动 FFmpeg 失败: {error}"))?;

                    let stdin = child.stdin.take().ok_or_else(|| {
                        let _ = child.kill();
                        let _ = child.wait();
                        "无法打开 FFmpeg 标准输入管道".to_string()
                    })?;
                    let stderr = child.stderr.take();

                    let queue_capacity = compute_pipe_queue_capacity(expected_frame_bytes);
                    let (tx, rx) = mpsc::sync_channel::<Arc<Vec<u8>>>(queue_capacity);
                    let writer_handle = std::thread::Builder::new()
                        .name(format!("ffmpeg-pipe-{session_id_for_spawn}"))
                        .spawn(move || {
                            let mut writer = BufWriter::with_capacity(WRITER_BUFFER_BYTES, stdin);
                            for chunk in rx {
                                writer
                                    .write_all(&chunk[..])
                                    .map_err(|error| format!("写入 FFmpeg 视频管道失败: {error}"))?;
                            }
                            writer
                                .flush()
                                .map_err(|error| format!("刷新 FFmpeg 视频管道失败: {error}"))?;
                            Ok(())
                        })
                        .map_err(|error| {
                            let _ = child.kill();
                            let _ = child.wait();
                            format!("创建 FFmpeg 写入线程失败: {error}")
                        })?;

                    let stderr_handle = stderr.and_then(|mut pipe| {
                        std::thread::Builder::new()
                            .name(format!("ffmpeg-err-{session_id_for_spawn}"))
                            .spawn(move || read_capped_stderr(&mut pipe))
                            .ok()
                    });

                    let entry = ExportSessionEntry::Ffmpeg(Arc::new(Mutex::new(FfmpegSession {
                        session_dir,
                        lock_file: Some(lock_file),
                        video_only_path,
                        wav_path,
                        final_path,
                        ffmpeg_path: executable_path,
                        container: request.container.clone(),
                        audio_codec: request.audio_codec.clone(),
                        frame_tx: Some(tx),
                        send_gate: Arc::new(Mutex::new(())),
                        batch_queue: OrderedBatchQueue::new(MAX_PENDING_REORDER_BATCHES),
                        writer_handle: Some(writer_handle),
                        stderr_handle,
                        child: Some(child),
                        expected_frame_bytes,
                        frames_written: 0,
                        last_batch: None,
                        last_batch_frames: 0,
                        _activity_guard: ExportActivityGuard::acquire("Video export (FFmpeg)"),
                    })));
                    temp_guard.disarm();
                    Ok((entry, Some(selected_encoder)))
                }
            }
            other => Err(format!("不支持的视频导出模式: {other}")),
        }
    })
    .await
    .map_err(|error| format!("启动视频导出会话任务失败: {error}"))??;

    {
        let mut map = sessions
            .inner
            .lock()
            .map_err(|_| "视频导出会话锁已损坏".to_string())?;
        map.insert(session_id.clone(), created.0);
    }

    Ok(StartExportResponse {
        session_id,
        selected_encoder: created.1,
        expected_frame_bytes,
    })
}

#[tauri::command]
pub async fn export_write_chunk(
    sessions: State<'_, VideoExportSessions>,
    request: Request<'_>,
) -> Result<(), String> {
    let session_id = header_str(&request, "x-export-id")?;
    let offset_header = request
        .headers()
        .get("x-offset")
        .and_then(|value| value.to_str().ok())
        .map(|value| value.parse::<u64>())
        .transpose()
        .map_err(|_| "无效的 x-offset 偏移值".to_string())?;

    let bytes: Vec<u8> = extract_raw_body(&request)?;

    let session_arc = {
        let map = sessions
            .inner
            .lock()
            .map_err(|_| "视频导出会话锁已损坏".to_string())?;
        match map.get(&session_id) {
            Some(ExportSessionEntry::WebCodecs(arc)) => Arc::clone(arc),
            #[cfg(desktop)]
            Some(ExportSessionEntry::Ffmpeg(_)) => {
                return Err("FFmpeg 会话不接受容器分块写入".into());
            }
            None => return Err("视频导出会话不存在或已取消".into()),
        }
    };

    tauri::async_runtime::spawn_blocking(move || {
        let mut session = session_arc
            .lock()
            .map_err(|_| "WebCodecs 导出会话锁已损坏".to_string())?;
        let file = session
            .file
            .as_mut()
            .ok_or_else(|| "导出临时文件句柄已关闭".to_string())?;
        if let Some(offset) = offset_header {
            file.seek(SeekFrom::Start(offset))
                .map_err(|error| format!("定位输出文件偏移失败: {error}"))?;
        } else {
            file.seek(SeekFrom::End(0))
                .map_err(|error| format!("定位输出文件末尾失败: {error}"))?;
        }
        file.write_all(&bytes)
            .map_err(|error| format!("写入导出视频块失败: {error}"))?;
        let end_pos = offset_header
            .map(|offset| offset.saturating_add(bytes.len() as u64))
            .unwrap_or_else(|| session.bytes_written.saturating_add(bytes.len() as u64));
        if end_pos > session.bytes_written {
            session.bytes_written = end_pos;
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("写入分块任务失败: {error}"))?
}

#[tauri::command]
pub async fn export_push_video_batch(
    sessions: State<'_, VideoExportSessions>,
    request: Request<'_>,
) -> Result<(), String> {
    #[cfg(not(desktop))]
    {
        let _ = (sessions, request);
        Err("移动平台暂不支持 FFmpeg 后端，请使用 WebCodecs 引擎。".into())
    }

    #[cfg(desktop)]
    {
        let session_id = header_str(&request, "x-export-id")?;
        let batch_seq = request
            .headers()
            .get("x-batch-seq")
            .and_then(|value| value.to_str().ok())
            .map(|value| value.trim().parse::<u64>())
            .transpose()
            .map_err(|_| "无效的 x-batch-seq 批次序号".to_string())?;
        let bytes: Vec<u8> = extract_raw_body(&request)?;
        if bytes.is_empty() {
            return Ok(());
        }

        let (session_arc, send_gate) = {
            let map = sessions
                .inner
                .lock()
                .map_err(|_| "视频导出会话锁已损坏".to_string())?;
            let session_arc = match map.get(&session_id) {
                Some(ExportSessionEntry::Ffmpeg(arc)) => Arc::clone(arc),
                Some(ExportSessionEntry::WebCodecs(_)) => {
                    return Err("WebCodecs 会话不接受原始视频帧批次".into());
                }
                None => return Err("视频导出会话不存在或已取消".into()),
            };
            let send_gate = {
                let session = session_arc
                    .lock()
                    .map_err(|_| "FFmpeg 导出会话锁已损坏".to_string())?;
                if session.expected_frame_bytes == 0
                    || bytes.len() % session.expected_frame_bytes != 0
                {
                    return Err(format!(
                        "视频帧字节数与分辨率不匹配: bytes={}, expected_frame={}",
                        bytes.len(),
                        session.expected_frame_bytes
                    ));
                }
                Arc::clone(&session.send_gate)
            };
            (session_arc, send_gate)
        };

        tauri::async_runtime::spawn_blocking(move || {
            let _gate = send_gate
                .lock()
                .map_err(|_| "FFmpeg 发送顺序锁已损坏".to_string())?;
            let (tx, ready_chunks) = {
                let mut session = session_arc
                    .lock()
                    .map_err(|_| "FFmpeg 导出会话锁已损坏".to_string())?;
                let batch_frames = (bytes.len() / session.expected_frame_bytes) as u64;
                let tx = session
                    .frame_tx
                    .as_ref()
                    .cloned()
                    .ok_or_else(|| "FFmpeg 视频输入通道已关闭".to_string())?;
                let shared: Arc<Vec<u8>> = Arc::new(bytes);
                let ready = session.batch_queue.push(batch_seq, shared, batch_frames)?;
                let mut ready_chunks = Vec::with_capacity(ready.len());
                for (chunk, frames) in ready {
                    session.frames_written = session.frames_written.saturating_add(frames);
                    session.last_batch = Some(Arc::clone(&chunk));
                    session.last_batch_frames = frames;
                    ready_chunks.push(chunk);
                }
                (tx, ready_chunks)
            };

            for chunk in ready_chunks {
                tx.send(chunk)
                    .map_err(|_| "FFmpeg 写入通道已断开（编码器可能已异常退出）".to_string())?;
            }
            Ok::<(), String>(())
        })
        .await
        .map_err(|error| format!("推送视频批次任务失败: {error}"))?
    }
}

/// 重复写入上一批帧数据，供前端在检测到「与上一批逐字节相同」时复用，
/// 避免重复帧再走一次 IPC 传输。repeat_count 表示额外再写几遍。
#[tauri::command]
pub async fn export_repeat_video_batch(
    sessions: State<'_, VideoExportSessions>,
    session_id: String,
    repeat_count: u32,
) -> Result<(), String> {
    #[cfg(not(desktop))]
    {
        let _ = (sessions, session_id, repeat_count);
        Err("移动平台暂不支持 FFmpeg 后端，请使用 WebCodecs 引擎。".into())
    }

    #[cfg(desktop)]
    {
        if repeat_count == 0 {
            return Ok(());
        }
        if repeat_count > MAX_REPEAT_BATCH_COUNT {
            return Err(format!(
                "重复帧数超出上限 ({MAX_REPEAT_BATCH_COUNT}): {repeat_count}"
            ));
        }

        let (session_arc, send_gate) = {
            let map = sessions
                .inner
                .lock()
                .map_err(|_| "视频导出会话锁已损坏".to_string())?;
            let session_arc = match map.get(&session_id) {
                Some(ExportSessionEntry::Ffmpeg(arc)) => Arc::clone(arc),
                Some(ExportSessionEntry::WebCodecs(_)) => {
                    return Err("WebCodecs 会话不接受原始视频帧批次".into());
                }
                None => return Err("视频导出会话不存在或已取消".into()),
            };
            let send_gate = {
                let session = session_arc
                    .lock()
                    .map_err(|_| "FFmpeg 导出会话锁已损坏".to_string())?;
                Arc::clone(&session.send_gate)
            };
            (session_arc, send_gate)
        };

        tauri::async_runtime::spawn_blocking(move || {
            let _gate = send_gate
                .lock()
                .map_err(|_| "FFmpeg 发送顺序锁已损坏".to_string())?;
            let (tx, bytes) = {
                let mut session = session_arc
                    .lock()
                    .map_err(|_| "FFmpeg 导出会话锁已损坏".to_string())?;
                if !session.batch_queue.is_empty() {
                    return Err("存在未按序到达的视频批次，无法执行重复写入".into());
                }
                let Some(bytes) = session.last_batch.as_ref().map(Arc::clone) else {
                    return Err("没有可重复的视频批次（尚未收到任何帧）".into());
                };
                let tx = session
                    .frame_tx
                    .as_ref()
                    .cloned()
                    .ok_or_else(|| "FFmpeg 视频输入通道已关闭".to_string())?;
                let frames = session.last_batch_frames;
                session.frames_written = session
                    .frames_written
                    .saturating_add(frames.saturating_mul(repeat_count as u64));
                (tx, bytes)
            };

            for _ in 0..repeat_count {
                tx.send(Arc::clone(&bytes))
                    .map_err(|_| "FFmpeg 写入通道已断开（编码器可能已异常退出）".to_string())?;
            }
            Ok::<(), String>(())
        })
        .await
        .map_err(|error| format!("重复写入视频批次任务失败: {error}"))?
    }
}

#[tauri::command]
pub async fn export_upload_wav(
    sessions: State<'_, VideoExportSessions>,
    request: Request<'_>,
) -> Result<(), String> {
    #[cfg(not(desktop))]
    {
        let _ = (sessions, request);
        Err("仅 FFmpeg 会话支持 WAV 音频上传".into())
    }

    #[cfg(desktop)]
    {
        let session_id = header_str(&request, "x-export-id")?;
        let bytes: Vec<u8> = extract_raw_body(&request)?;

        let wav_path = {
            let map = sessions
                .inner
                .lock()
                .map_err(|_| "视频导出会话锁已损坏".to_string())?;
            let session_arc = match map.get(&session_id) {
                Some(ExportSessionEntry::Ffmpeg(arc)) => Arc::clone(arc),
                _ => return Err("仅 FFmpeg 会话支持 WAV 音频上传".into()),
            };
            let session = session_arc
                .lock()
                .map_err(|_| "FFmpeg 导出会话锁已损坏".to_string())?;
            session.wav_path.clone()
        };

        tauri::async_runtime::spawn_blocking(move || {
            fs::write(&wav_path, &bytes)
                .map_err(|error| format!("写入临时音频 WAV 失败: {error}"))
        })
        .await
        .map_err(|error| format!("保存临时音频任务失败: {error}"))?
    }
}

#[tauri::command]
pub async fn export_finish_session(
    app: AppHandle,
    sessions: State<'_, VideoExportSessions>,
    session_id: String,
    destination_path: String,
    has_audio: bool,
) -> Result<FinishExportResponse, String> {
    #[cfg(not(desktop))]
    let _ = has_audio;

    if !is_safe_session_id(&session_id) {
        return Err("无效的导出会话 ID".into());
    }
    if destination_path.trim().is_empty() {
        return Err("导出路径不能为空".into());
    }

    let finish_cancel = Arc::new(FinishCancelState::default());
    // Register in `finishing` while still holding the session map lock so an abort never
    // finds the session in neither table.
    let entry = {
        let mut map = sessions
            .inner
            .lock()
            .map_err(|_| "视频导出会话锁已损坏".to_string())?;
        let entry = map
            .remove(&session_id)
            .ok_or_else(|| "视频导出会话不存在或已被取消".to_string())?;
        if let Ok(mut finishing) = sessions.finishing.lock() {
            finishing.insert(session_id.clone(), Arc::clone(&finish_cancel));
        }
        entry
    };
    let finishing_registry = Arc::clone(&sessions.finishing);
    let session_id_for_cleanup = session_id.clone();
    let session_id_for_event = session_id.clone();

    struct FinishingGuard {
        registry: Arc<Mutex<HashMap<String, Arc<FinishCancelState>>>>,
        session_id: String,
    }
    impl Drop for FinishingGuard {
        fn drop(&mut self) {
            if let Ok(mut map) = self.registry.lock() {
                map.remove(&self.session_id);
            }
        }
    }

    tauri::async_runtime::spawn_blocking(move || {
        let _finishing_guard = FinishingGuard {
            registry: finishing_registry,
            session_id: session_id_for_cleanup,
        };
        match entry {
            ExportSessionEntry::WebCodecs(arc) => {
                let (session_dir, output_path, bytes_written, lock_file) = {
                    let mut session = arc
                        .lock()
                        .map_err(|_| "WebCodecs 导出会话锁已损坏".to_string())?;
                    let dir = session.session_dir.clone();
                    let out = session.output_path.clone();
                    let lock = session.lock_file.take();
                    // Close the file handle before renaming/deleting on Windows (avoids ERROR_SHARING_VIOLATION).
                    if let Some(file) = session.file.take() {
                        if let Err(error) = file.sync_all() {
                            drop(file);
                            drop(lock);
                            let _ = fs::remove_dir_all(&dir);
                            return Err(format!("刷新导出缓存文件失败: {error}"));
                        }
                        drop(file);
                    }
                    (dir, out, session.bytes_written, lock)
                };
                let _temp_guard = TempDirGuard::with_lock(session_dir, lock_file);
                let size = fs::metadata(&output_path)
                    .map(|m| m.len())
                    .unwrap_or(bytes_written);
                if size == 0 {
                    return Err("导出的视频文件为空".into());
                }
                if !finish_cancel.try_enter_commit() {
                    return Err("视频导出已取消".into());
                }
                let _ = app.emit(EXPORT_COMMITTING_EVENT, &session_id_for_event);
                move_picked_destination(&app, &destination_path, &output_path)?;
                Ok(FinishExportResponse {
                    output_path: destination_path,
                    file_size_bytes: size,
                })
            }
            #[cfg(desktop)]
            ExportSessionEntry::Ffmpeg(arc) => {
                let mut session = arc
                    .lock()
                    .map_err(|_| "FFmpeg 导出会话锁已损坏".to_string())?;
                let _temp_guard =
                    TempDirGuard::with_lock(session.session_dir.clone(), session.lock_file.take());
                session.frame_tx.take();

                if !session.batch_queue.is_empty() {
                    if let Some(mut child) = session.child.take() {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                    if let Some(handle) = session.writer_handle.take() {
                        let _ = handle.join();
                    }
                    if let Some(handle) = session.stderr_handle.take() {
                        let _ = handle.join();
                    }
                    return Err("视频帧批次缺失，导出已中止".into());
                }

                let writer_result = if let Some(handle) = session.writer_handle.take() {
                    match handle.join() {
                        Ok(res) => res,
                        Err(_) => {
                            if let Some(mut child) = session.child.take() {
                                let _ = child.kill();
                                let _ = child.wait();
                            }
                            if let Some(err_handle) = session.stderr_handle.take() {
                                let _ = err_handle.join();
                            }
                            return Err("FFmpeg 管道写入线程崩溃".into());
                        }
                    }
                } else {
                    Ok(())
                };

                if let Some(mut child) = session.child.take() {
                    let status = loop {
                        if finish_cancel.is_cancelled() {
                            let _ = child.kill();
                            let _ = child.wait();
                            if let Some(handle) = session.stderr_handle.take() {
                                let _ = handle.join();
                            }
                            return Err("视频导出已取消".into());
                        }
                        match child.try_wait() {
                            Ok(Some(status)) => break status,
                            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                            Err(error) => {
                                let _ = child.kill();
                                let _ = child.wait();
                                if let Some(handle) = session.stderr_handle.take() {
                                    let _ = handle.join();
                                }
                                return Err(format!("等待 FFmpeg 完成失败: {error}"));
                            }
                        }
                    };
                    let stderr_text = if let Some(handle) = session.stderr_handle.take() {
                        handle.join().unwrap_or_default()
                    } else {
                        String::new()
                    };
                    if !status.success() {
                        let tail = tail_lines(&stderr_text, 12);
                        return Err(format!("FFmpeg 视频编码失败 ({status}): {tail}"));
                    }
                } else if let Some(handle) = session.stderr_handle.take() {
                    let _ = handle.join();
                }

                writer_result?;

                if finish_cancel.is_cancelled() {
                    return Err("视频导出已取消".into());
                }

                let source_file =
                    if has_audio && session.audio_codec != "none" && session.wav_path.is_file() {
                        let mux_args = build_ffmpeg_mux_args(
                            &session.video_only_path,
                            &session.wav_path,
                            &session.final_path,
                            &session.container,
                            &session.audio_codec,
                        )?;
                        let mut mux_cmd = configure_ffmpeg_command(&session.ffmpeg_path);
                        let mut mux_child = mux_cmd
                            .args(&mux_args)
                            .stdin(Stdio::null())
                            .stdout(Stdio::null())
                            .stderr(Stdio::piped())
                            .spawn()
                            .map_err(|error| format!("启动 FFmpeg 音视频混流失败: {error}"))?;
                        let mux_stderr_handle = mux_child.stderr.take().map(|mut pipe| {
                            std::thread::spawn(move || read_capped_stderr(&mut pipe))
                        });
                        let mux_status = loop {
                            if finish_cancel.is_cancelled() {
                                let _ = mux_child.kill();
                                let _ = mux_child.wait();
                                if let Some(handle) = mux_stderr_handle {
                                    let _ = handle.join();
                                }
                                return Err("视频导出已取消".into());
                            }
                            match mux_child.try_wait() {
                                Ok(Some(status)) => break status,
                                Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                                Err(error) => {
                                    let _ = mux_child.kill();
                                    let _ = mux_child.wait();
                                    if let Some(handle) = mux_stderr_handle {
                                        let _ = handle.join();
                                    }
                                    return Err(format!("等待 FFmpeg 音视频混流失败: {error}"));
                                }
                            }
                        };
                        let mux_stderr = mux_stderr_handle
                            .and_then(|handle| handle.join().ok())
                            .unwrap_or_default();
                        if !mux_status.success() {
                            let stderr_tail = tail_lines(&mux_stderr, 12);
                            return Err(format!(
                                "FFmpeg 音视频混流失败 ({mux_status}): {stderr_tail}"
                            ));
                        }
                        &session.final_path
                    } else {
                        &session.video_only_path
                    };

                let size = fs::metadata(source_file).map(|m| m.len()).unwrap_or(0);
                if size == 0 {
                    return Err("FFmpeg 输出文件为空".into());
                }

                if !finish_cancel.try_enter_commit() {
                    return Err("视频导出已取消".into());
                }
                let _ = app.emit(EXPORT_COMMITTING_EVENT, &session_id_for_event);

                move_picked_destination(&app, &destination_path, source_file)?;

                Ok(FinishExportResponse {
                    output_path: destination_path,
                    file_size_bytes: size,
                })
            }
        }
    })
    .await
    .map_err(|error| format!("完成导出任务失败: {error}"))?
}

#[tauri::command]
pub async fn export_abort_session(
    sessions: State<'_, VideoExportSessions>,
    session_id: String,
) -> Result<(), String> {
    if !is_safe_session_id(&session_id) {
        return Ok(());
    }
    if let Ok(finishing) = sessions.finishing.lock() {
        if let Some(cancel_state) = finishing.get(&session_id) {
            cancel_state.request_cancel();
        }
    }
    let removed = {
        let mut map = sessions
            .inner
            .lock()
            .map_err(|_| "视频导出会话锁已损坏".to_string())?;
        map.remove(&session_id)
    };
    if let Some(entry) = removed {
        let _ = tauri::async_runtime::spawn_blocking(move || cleanup_session(entry)).await;
    }
    Ok(())
}

fn cleanup_session(entry: ExportSessionEntry) {
    match entry {
        ExportSessionEntry::WebCodecs(arc) => {
            if let Ok(mut session) = arc.lock() {
                // Close handles before removing directory so Windows does not fail with sharing violation.
                drop(session.file.take());
                drop(session.lock_file.take());
                let _ = fs::remove_dir_all(&session.session_dir);
            }
        }
        #[cfg(desktop)]
        ExportSessionEntry::Ffmpeg(arc) => {
            if let Ok(mut session) = arc.lock() {
                session.frame_tx.take();
                if let Some(mut child) = session.child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                if let Some(handle) = session.writer_handle.take() {
                    let _ = handle.join();
                }
                if let Some(handle) = session.stderr_handle.take() {
                    let _ = handle.join();
                }
                drop(session.lock_file.take());
                let _ = fs::remove_dir_all(&session.session_dir);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::ffmpeg::{build_ffmpeg_mux_args, build_ffmpeg_video_args, parse_encoder_list, select_ffmpeg_encoder};
    use super::io::{decode_base64, expected_raw_frame_bytes, validate_export_request};
    use super::*;
    use std::path::Path;

    fn sample_request() -> StartExportRequest {
        StartExportRequest {
            mode: "ffmpeg".to_string(),
            container: "mp4".to_string(),
            video_codec: "hevc".to_string(),
            audio_codec: "aac".to_string(),
            pixel_format: "nv12".to_string(),
            width: 3840,
            height: 2160,
            fps: 120.0,
            bitrate_kbps: Some(100_000),
            crf: None,
            hardware_accel: true,
            transparent_alpha: false,
            ffmpeg_path: None,
        }
    }

    #[test]
    fn validates_dimensions_fps_and_frame_bytes() {
        let mut req = sample_request();
        assert!(validate_export_request(&req).is_ok());
        assert_eq!(
            expected_raw_frame_bytes(3840, 2160, "nv12").unwrap(),
            12_441_600
        );
        // 4:2:2 半平面每像素 2 字节，正好是 4:2:0 的 4/3、4:4:4 的一半
        assert_eq!(
            expected_raw_frame_bytes(3840, 2160, "nv16").unwrap(),
            16_588_800
        );
        assert_eq!(
            expected_raw_frame_bytes(3840, 2160, "rgba").unwrap(),
            33_177_600
        );
        // 平面 4:4:4：每像素 3 字节，比 RGBA 少 25%
        assert_eq!(
            expected_raw_frame_bytes(3840, 2160, "yuv444p").unwrap(),
            24_883_200
        );

        req.width = 1921;
        assert!(validate_export_request(&req).is_err());

        req.width = 3840;
        req.fps = 300.0;
        assert!(validate_export_request(&req).is_err());

        let mut webcodecs_req = sample_request();
        webcodecs_req.mode = "webcodecs".to_string();
        webcodecs_req.video_codec = "h264".to_string();
        webcodecs_req.pixel_format = "encoded".to_string();
        assert!(validate_export_request(&webcodecs_req).is_ok());

        webcodecs_req.pixel_format = "nv12".to_string();
        assert!(validate_export_request(&webcodecs_req).is_err());
    }

    #[test]
    fn accepts_nv16_and_maps_prores_to_422() {
        // nv16 是渲染质量档位 "balanced" 的输出格式，必须被校验接受
        let mut req = sample_request();
        req.container = "mov".to_string();
        req.video_codec = "prores".to_string();
        req.audio_codec = "pcm_s16le".to_string();
        req.pixel_format = "nv16".to_string();
        assert!(validate_export_request(&req).is_ok());

        // nv16 输入已经就是 4:2:2，ProRes 应当直接吃 yuv422p10le，不做额外色度转换
        let video_args =
            build_ffmpeg_video_args(&req, "prores_videotoolbox", Path::new("/tmp/v.mov")).unwrap();
        assert!(video_args.windows(2).any(|w| w == ["-profile:v", "2"]));
        assert!(video_args
            .windows(2)
            .any(|w| w == ["-pix_fmt", "yuv422p10le"]));
        assert!(video_args.windows(2).any(|w| w == ["-pixel_format", "nv16"]));

        // 4:2:2 属于有限范围 BT.709 的 YUV 格式，色彩标记必须照常下发
        assert!(video_args
            .windows(2)
            .any(|w| w == ["-color_range", "tv"]));
        assert!(video_args
            .windows(2)
            .any(|w| w == ["-colorspace", "bt709"]));
    }

    #[test]
    fn selects_hardware_hevc_and_builds_bt709_args() {
        let hw = vec![
            "h264_videotoolbox".to_string(),
            "hevc_videotoolbox".to_string(),
        ];
        let sw = vec!["libx264".to_string(), "libx265".to_string()];

        let selected = select_ffmpeg_encoder("hevc", true, false, false, &hw, &sw);
        assert_eq!(selected.as_deref(), Some("hevc_videotoolbox"));

        let sw_selected = select_ffmpeg_encoder("h264", false, false, false, &hw, &sw);
        assert_eq!(sw_selected.as_deref(), Some("libx264"));

        let req = sample_request();
        let args =
            build_ffmpeg_video_args(&req, "hevc_videotoolbox", Path::new("/tmp/v.mp4")).unwrap();
        assert!(args.windows(2).any(|w| w == ["-video_size", "3840x2160"]));
        assert!(args.windows(2).any(|w| w == ["-framerate", "120"]));
        assert!(args.windows(2).any(|w| w == ["-colorspace", "bt709"]));
        assert!(args.windows(2).any(|w| w == ["-pix_fmt", "nv12"]));
        assert!(args.windows(2).any(|w| w == ["-prio_speed", "1"]));
        assert!(args.windows(2).any(|w| w == ["-bf", "0"]));
        assert!(args.windows(2).any(|w| w == ["-tag:v", "hvc1"]));
        assert!(args.windows(2).any(|w| w == ["-b:v", "100000k"]));

        let x264_args =
            build_ffmpeg_video_args(&req, "libx264", Path::new("/tmp/v_x264.mp4")).unwrap();
        assert!(x264_args.windows(2).any(|w| w == ["-preset", "ultrafast"]));
        assert!(x264_args.windows(2).any(|w| w == ["-pix_fmt", "yuv420p"]));

        let mut x264_crf_req = sample_request();
        x264_crf_req.crf = Some(18);
        let x264_qp_args =
            build_ffmpeg_video_args(&x264_crf_req, "libx264", Path::new("/tmp/v_x264_qp.mp4"))
                .unwrap();
        assert!(x264_qp_args.windows(2).any(|w| w == ["-qp", "18"]));
    }

    #[test]
    fn parses_encoder_list_safely() {
        let sample = "\
 V....D libx264              libx264 H.264 / AVC
 V..... hevc_videotoolbox    VideoToolbox H.265 Encoder
 A....D aac                  AAC (Advanced Audio Coding)
";
        let (hw, sw) = parse_encoder_list(sample);
        assert_eq!(hw, vec!["hevc_videotoolbox"]);
        assert_eq!(sw, vec!["libx264", "aac"]);
    }

    #[test]
    fn positional_file_writes_overwrite_reserved_header_bytes() {
        let dir = std::env::temp_dir().join(format!("mss-vexp-test-{}", next_session_id()));
        fs::create_dir_all(&dir).unwrap();
        let file_path = dir.join("out.mp4");
        let mut file = OpenOptions::new()
            .create(true)
            .truncate(true)
            .read(true)
            .write(true)
            .open(&file_path)
            .unwrap();

        file.write_all(b"HEADER0000PAYLOAD").unwrap();
        file.seek(SeekFrom::Start(6)).unwrap();
        file.write_all(b"1234").unwrap();
        file.sync_all().unwrap();

        let contents = fs::read(&file_path).unwrap();
        assert_eq!(&contents, b"HEADER1234PAYLOAD");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn supports_prores_alpha_and_mov_pcm_muxing() {
        let sw = vec!["prores_ks".to_string(), "libvpx-vp9".to_string()];
        let selected = select_ffmpeg_encoder("prores", true, true, false, &[], &sw);
        assert_eq!(selected.as_deref(), Some("prores_ks"));

        let mut req = sample_request();
        req.container = "mov".to_string();
        req.video_codec = "prores".to_string();
        req.audio_codec = "pcm_s16le".to_string();
        req.pixel_format = "rgba".to_string();
        req.transparent_alpha = true;

        let video_args =
            build_ffmpeg_video_args(&req, "prores_ks", Path::new("/tmp/v.mov")).unwrap();
        assert!(video_args.windows(2).any(|w| w == ["-profile:v", "4"]));
        assert!(video_args
            .windows(2)
            .any(|w| w == ["-pix_fmt", "yuva444p10le"]));

        // Non-transparent RGBA fallback (e.g. non-multiple-of-4 width) must not trigger alpha mode.
        let mut opaque_rgba_req = sample_request();
        opaque_rgba_req.width = 1922;
        opaque_rgba_req.height = 1080;
        opaque_rgba_req.video_codec = "h264".to_string();
        opaque_rgba_req.pixel_format = "rgba".to_string();
        opaque_rgba_req.transparent_alpha = false;
        assert!(validate_export_request(&opaque_rgba_req).is_ok());
        assert_eq!(
            select_ffmpeg_encoder(
                "h264",
                false,
                opaque_rgba_req.transparent_alpha,
                false,
                &[],
                &["libx264".to_string()]
            )
            .as_deref(),
            Some("libx264")
        );
        let opaque_prores_args =
            build_ffmpeg_video_args(&opaque_rgba_req, "prores_ks", Path::new("/tmp/v_opaque.mov"))
                .unwrap();
        assert!(opaque_prores_args
            .windows(2)
            .any(|w| w == ["-pix_fmt", "yuv444p10le"]));

        let mux_args = build_ffmpeg_mux_args(
            Path::new("/tmp/v.mov"),
            Path::new("/tmp/a.wav"),
            Path::new("/tmp/out.mov"),
            "mov",
            "pcm_s16le",
        )
        .unwrap();
        assert!(mux_args.windows(2).any(|w| w == ["-c:a", "pcm_s16le"]));
        assert!(!mux_args.iter().any(|arg| arg == "-b:a"));
    }

    #[test]
    fn decodes_base64_chunk_payloads() {
        assert_eq!(decode_base64("").unwrap(), Vec::<u8>::new());
        assert_eq!(decode_base64("SGVsbG8=").unwrap(), b"Hello");
        assert_eq!(decode_base64("TWFu").unwrap(), b"Man");
        assert_eq!(decode_base64("YQ==").unwrap(), b"a");
        assert!(decode_base64("abc").is_err());
        assert!(decode_base64("SGVs$G8=").is_err());
    }

    #[test]
    fn ordered_batch_queue_reorders_out_of_order_batches_and_rejects_duplicates() {
        let mut queue = OrderedBatchQueue::new(8);
        let b0 = Arc::new(vec![0u8; 4]);
        let b1 = Arc::new(vec![1u8; 4]);
        let b2 = Arc::new(vec![2u8; 4]);

        // Batch 2 arrives first -> buffered, nothing emitted yet
        let out = queue.push(Some(2), Arc::clone(&b2), 2).unwrap();
        assert!(out.is_empty());
        assert!(!queue.is_empty());

        // Duplicate seq 2 -> rejected
        assert!(queue.push(Some(2), Arc::clone(&b2), 2).is_err());

        // Batch 0 arrives -> emits batch 0 only
        let out = queue.push(Some(0), Arc::clone(&b0), 2).unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(&*out[0].0, &[0u8; 4]);

        // Stale seq 0 -> rejected
        assert!(queue.push(Some(0), Arc::clone(&b0), 2).is_err());

        // Batch 1 arrives -> emits batch 1 then batch 2 in strict order
        let out = queue.push(Some(1), Arc::clone(&b1), 2).unwrap();
        assert_eq!(out.len(), 2);
        assert_eq!(&*out[0].0, &[1u8; 4]);
        assert_eq!(&*out[1].0, &[2u8; 4]);
        assert!(queue.is_empty());
    }

    #[test]
    fn pipe_queue_capacity_scales_with_frame_size_budget() {
        // 4K yuv444p (~24.9 MB/frame) should stay near minimum capacity to cap RAM
        let uhd_yuv444_frame = expected_raw_frame_bytes(3840, 2160, "yuv444p").unwrap();
        assert_eq!(compute_pipe_queue_capacity(uhd_yuv444_frame), 2);

        // 1080p nv12 (~3.1 MB/frame) can use the maximum capacity
        let fhd_nv12_frame = expected_raw_frame_bytes(1920, 1080, "nv12").unwrap();
        assert_eq!(compute_pipe_queue_capacity(fhd_nv12_frame), 12);
    }

    #[test]
    fn validates_container_and_codec_combinations() {
        let mut req = sample_request();
        req.container = "mp4".to_string();
        req.video_codec = "prores".to_string();
        assert!(validate_export_request(&req).is_err());

        req.container = "webm".to_string();
        req.video_codec = "h264".to_string();
        req.audio_codec = "opus".to_string();
        assert!(validate_export_request(&req).is_err());

        req.video_codec = "vp9".to_string();
        req.audio_codec = "aac".to_string();
        assert!(validate_export_request(&req).is_err());

        req.audio_codec = "opus".to_string();
        assert!(validate_export_request(&req).is_ok());
    }

    #[test]
    fn builds_qsv_vaapi_aom_and_bt709_output_args_correctly() {
        let mut req = sample_request();
        req.pixel_format = "nv16".to_string();
        req.container = "mov".to_string();
        req.video_codec = "prores".to_string();
        let prores_args =
            build_ffmpeg_video_args(&req, "prores_videotoolbox", Path::new("/tmp/v.mov")).unwrap();
        // Both input and output should carry BT.709 color tags for nv16
        let colorspace_count = prores_args
            .windows(2)
            .filter(|w| *w == ["-colorspace", "bt709"])
            .count();
        assert_eq!(colorspace_count, 2);

        let mut vaapi_req = sample_request();
        vaapi_req.video_codec = "hevc".to_string();
        let vaapi_args =
            build_ffmpeg_video_args(&vaapi_req, "hevc_vaapi", Path::new("/tmp/v.mp4")).unwrap();
        assert!(vaapi_args
            .windows(2)
            .any(|w| w == ["-init_hw_device", "vaapi=va:/dev/dri/renderD128"]));
        assert!(vaapi_args
            .windows(2)
            .any(|w| w == ["-vf", "format=nv12,hwupload"]));
        assert!(vaapi_args.windows(2).any(|w| w == ["-tag:v", "hvc1"]));

        let qsv_args =
            build_ffmpeg_video_args(&vaapi_req, "hevc_qsv", Path::new("/tmp/v.mp4")).unwrap();
        assert!(qsv_args.windows(2).any(|w| w == ["-pix_fmt", "nv12"]));
        assert!(qsv_args.windows(2).any(|w| w == ["-tag:v", "hvc1"]));

        let mut aom_req = sample_request();
        aom_req.video_codec = "av1".to_string();
        aom_req.crf = Some(28);
        let aom_args =
            build_ffmpeg_video_args(&aom_req, "libaom-av1", Path::new("/tmp/v.mp4")).unwrap();
        assert!(aom_args.windows(2).any(|w| w == ["-crf", "28"]));
        assert!(aom_args.windows(2).any(|w| w == ["-b:v", "0"]));
    }

    #[test]
    fn alpha_encoder_selection_rejects_av1_alpha() {
        let hw = vec![];
        let sw = vec!["libvpx-vp9".to_string(), "libsvtav1".to_string()];
        assert_eq!(
            select_ffmpeg_encoder("vp9", false, true, false, &hw, &sw).as_deref(),
            Some("libvpx-vp9")
        );
        assert_eq!(
            select_ffmpeg_encoder("av1", false, true, false, &hw, &sw),
            None
        );
    }

    #[test]
    fn crf_mode_does_not_silently_fallback_to_non_crf_hardware_encoders() {
        let hw_qsv = vec!["h264_qsv".to_string()];
        let hw_nvenc = vec!["h264_nvenc".to_string()];
        let no_sw: Vec<String> = Vec::new();

        // Without CRF, QSV hardware fallback is allowed when software encoder is missing.
        assert_eq!(
            select_ffmpeg_encoder("h264", false, false, false, &hw_qsv, &no_sw).as_deref(),
            Some("h264_qsv")
        );
        // With CRF requested, QSV ignores CRF so it must not be silently selected.
        assert_eq!(
            select_ffmpeg_encoder("h264", false, false, true, &hw_qsv, &no_sw),
            None
        );
        // NVENC maps CRF to -cq, so it may still satisfy CRF fallback.
        assert_eq!(
            select_ffmpeg_encoder("h264", false, false, true, &hw_nvenc, &no_sw).as_deref(),
            Some("h264_nvenc")
        );
    }

    #[test]
    fn cleanup_stale_export_dirs_respects_cross_process_lock() {
        let root = std::env::temp_dir().join(format!("mss-lock-test-{}", next_session_id()));
        let locked_dir = root.join("vexp-locked-session");
        let stale_dir = root.join("vexp-stale-session");
        fs::create_dir_all(&locked_dir).unwrap();
        fs::create_dir_all(&stale_dir).unwrap();

        let lock_file = acquire_session_dir_lock(&locked_dir).unwrap();
        // Create an unlocked lock file in stale_dir (simulating a crashed prior process).
        let stale_lock = acquire_session_dir_lock(&stale_dir).unwrap();
        drop(stale_lock);

        let active_ids: HashSet<String> = HashSet::new();
        cleanup_stale_export_dirs_in(&root, &active_ids, Duration::ZERO);

        assert!(locked_dir.exists(), "locked export dir must not be deleted");
        assert!(!stale_dir.exists(), "unlocked stale export dir should be deleted");

        drop(lock_file);
        cleanup_stale_export_dirs_in(&root, &active_ids, Duration::ZERO);
        assert!(!locked_dir.exists(), "dir should be deleted after lock release");

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn detects_nv16_input_support_from_pix_fmts_output() {
        use super::ffmpeg::parse_pix_fmts_supports_nv16_input;

        let ffmpeg6 = "\
Pixel formats:
IO... nv12                   3             12      8-8-8
IO... nv16                   3             16      8-8-8
";
        assert!(parse_pix_fmts_supports_nv16_input(ffmpeg6));

        let ffmpeg5 = "\
Pixel formats:
IO... nv12                   3             12      8-8-8
.O... nv16                   3             16      8-8-8
";
        assert!(!parse_pix_fmts_supports_nv16_input(ffmpeg5));
    }
}
