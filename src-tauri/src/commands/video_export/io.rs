use super::StartExportRequest;
use crate::commands::project::write_picked_destination;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Manager};

const MAX_WIDTH: u32 = 7680;
const MAX_HEIGHT: u32 = 4320;
const MIN_WIDTH: u32 = 320;
const MIN_HEIGHT: u32 = 240;
const MIN_FPS: f64 = 1.0;
const MAX_FPS: f64 = 240.0;

static NEXT_SESSION_SEQ: AtomicU64 = AtomicU64::new(1);

pub(super) fn move_picked_destination(
    app: &AppHandle,
    destination_path: &str,
    source_file: &Path,
) -> Result<(), String> {
    let trimmed = destination_path.trim();
    if !trimmed.is_empty() && !trimmed.contains("://") && source_file.is_file() {
        let local = PathBuf::from(trimmed);
        if let Some(parent) = local.parent() {
            fs::create_dir_all(parent).map_err(|error| format!("创建导出目录失败: {error}"))?;
        }
        if fs::rename(source_file, &local).is_ok() {
            return Ok(());
        }
    }
    write_picked_destination(app, destination_path, source_file)
}


pub(super) fn export_temp_root(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("video-exports"))
        .map_err(|error| format!("获取应用缓存目录失败: {error}"))
}

pub(super) fn next_session_id() -> String {
    let seq = NEXT_SESSION_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    format!("vexp-{nanos:x}-{seq}")
}

pub(super) fn is_safe_session_id(session_id: &str) -> bool {
    !session_id.is_empty()
        && session_id.len() <= 64
        && session_id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

pub(super) fn header_str(request: &Request<'_>, name: &str) -> Result<String, String> {
    let raw = request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.trim().to_string())
        .ok_or_else(|| format!("缺少请求头: {name}"))?;
    if name == "x-export-id" && !is_safe_session_id(&raw) {
        return Err("无效的导出会话 ID".into());
    }
    Ok(raw)
}

pub(super) fn extract_raw_body(request: &Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        InvokeBody::Json(value) => {
            if let Some(encoded) = value.get("dataBase64").and_then(|v| v.as_str()) {
                return decode_base64(encoded);
            }
            Err("必须使用原始二进制缓冲区 (InvokeBody::Raw) 上传数据".into())
        }
    }
}

pub(super) fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    fn decode_char(byte: u8) -> Result<u8, String> {
        match byte {
            b'A'..=b'Z' => Ok(byte - b'A'),
            b'a'..=b'z' => Ok(byte - b'a' + 26),
            b'0'..=b'9' => Ok(byte - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err(format!("Base64 数据包含非法字符: 0x{byte:02x}")),
        }
    }

    let bytes: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    if bytes.len() % 4 != 0 {
        return Err("Base64 数据长度无效".into());
    }

    let padding = if bytes.ends_with(b"==") {
        2
    } else if bytes.ends_with(b"=") {
        1
    } else {
        0
    };

    let mut out = Vec::with_capacity((bytes.len() / 4) * 3 - padding);
    let last_chunk_start = bytes.len() - 4;

    for (idx, chunk) in bytes.chunks_exact(4).enumerate() {
        let is_last = idx * 4 == last_chunk_start;
        if !is_last && chunk.contains(&b'=') {
            return Err("Base64 填充字符只能出现在末尾".into());
        }

        let a = decode_char(chunk[0])?;
        let b = decode_char(chunk[1])?;
        let c = if chunk[2] == b'=' {
            if chunk[3] != b'=' {
                return Err("Base64 填充格式无效".into());
            }
            0
        } else {
            decode_char(chunk[2])?
        };
        let d = if chunk[3] == b'=' {
            0
        } else {
            decode_char(chunk[3])?
        };

        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            out.push((b << 4) | (c >> 2));
        }
        if chunk[3] != b'=' {
            out.push((c << 6) | d);
        }
    }

    Ok(out)
}

pub(super) fn validate_export_request(request: &StartExportRequest) -> Result<(), String> {
    if request.width < MIN_WIDTH || request.width > MAX_WIDTH {
        return Err(format!("视频宽度必须在 {MIN_WIDTH}..={MAX_WIDTH} 范围内"));
    }
    if request.height < MIN_HEIGHT || request.height > MAX_HEIGHT {
        return Err(format!("视频高度必须在 {MIN_HEIGHT}..={MAX_HEIGHT} 范围内"));
    }
    if request.width % 2 != 0 || request.height % 2 != 0 {
        return Err("视频宽高必须为偶数以确保编码器兼容性".into());
    }
    if !request.fps.is_finite() || request.fps < MIN_FPS || request.fps > MAX_FPS {
        return Err(format!("帧率必须在 {MIN_FPS}..={MAX_FPS} 范围内"));
    }
    let _ = container_extension(&request.container)?;
    if !matches!(request.mode.as_str(), "webcodecs" | "ffmpeg") {
        return Err(format!("不支持的视频导出模式: {}", request.mode));
    }
    if !matches!(
        request.video_codec.as_str(),
        "auto" | "h264" | "hevc" | "vp9" | "av1" | "prores"
    ) {
        return Err(format!("不支持的视频编码格式: {}", request.video_codec));
    }
    if !matches!(
        request.audio_codec.as_str(),
        "aac" | "opus" | "pcm_s16le" | "none"
    ) {
        return Err(format!("不支持的音频编码格式: {}", request.audio_codec));
    }
    let valid_video_for_container = match request.container.as_str() {
        "mp4" => matches!(request.video_codec.as_str(), "auto" | "h264" | "hevc" | "av1"),
        "webm" => matches!(request.video_codec.as_str(), "auto" | "vp9" | "av1"),
        "mov" => matches!(request.video_codec.as_str(), "auto" | "hevc" | "h264" | "prores"),
        _ => false,
    };
    if !valid_video_for_container {
        return Err(format!(
            "封装格式 {} 不支持视频编码 {}",
            request.container, request.video_codec
        ));
    }
    let valid_audio_for_container = match request.container.as_str() {
        "mp4" => matches!(request.audio_codec.as_str(), "aac" | "opus" | "none"),
        "webm" => matches!(request.audio_codec.as_str(), "opus" | "none"),
        "mov" => matches!(request.audio_codec.as_str(), "aac" | "pcm_s16le" | "none"),
        _ => false,
    };
    if !valid_audio_for_container {
        return Err(format!(
            "封装格式 {} 不支持音频编码 {}",
            request.container, request.audio_codec
        ));
    }
    if request.mode == "webcodecs" {
        if request.pixel_format != "encoded" {
            return Err(format!(
                "WebCodecs 模式仅支持 encoded 像素输入: {}",
                request.pixel_format
            ));
        }
    } else if !matches!(
        request.pixel_format.as_str(),
        "nv12" | "nv16" | "yuv444p" | "rgba"
    ) {
        return Err(format!("不支持的像素输入格式: {}", request.pixel_format));
    } else if request.transparent_alpha && request.pixel_format != "rgba" {
        return Err("透明背景导出需要 RGBA 原始像素输入".into());
    }
    if let Some(bitrate_kbps) = request.bitrate_kbps {
        if !(100..=500_000).contains(&bitrate_kbps) {
            return Err("目标码率超出合法范围 (100..=500000 kbps)".into());
        }
    }
    if let Some(crf) = request.crf {
        if crf > 51 {
            return Err("CRF 质量参数必须在 0..=51 范围内".into());
        }
    }
    Ok(())
}

pub(super) fn expected_raw_frame_bytes(width: u32, height: u32, pixel_format: &str) -> Result<usize, String> {
    let w = usize::try_from(width).map_err(|_| "视频宽度溢出".to_string())?;
    let h = usize::try_from(height).map_err(|_| "视频高度溢出".to_string())?;
    let pixels = w.checked_mul(h).ok_or_else(|| "像素数量溢出".to_string())?;
    match pixel_format {
        "nv12" => {
            let half = pixels / 2;
            pixels
                .checked_add(half)
                .ok_or_else(|| "帧字节大小溢出".to_string())
        }
        "rgba" => pixels
            .checked_mul(4)
            .ok_or_else(|| "帧字节大小溢出".to_string()),
        // NV16：Y 全分辨率 + UV 交错、色度水平减半 → 每像素 2 字节
        "nv16" => pixels
            .checked_mul(2)
            .ok_or_else(|| "帧字节大小溢出".to_string()),
        // 平面 4:4:4：Y/U/V 各占全分辨率一个字节
        "yuv444p" => pixels
            .checked_mul(3)
            .ok_or_else(|| "帧字节大小溢出".to_string()),
        _ => Err(format!("不支持的像素格式: {pixel_format}")),
    }
}

pub(super) fn container_extension(container: &str) -> Result<&'static str, String> {
    match container {
        "mp4" => Ok("mp4"),
        "webm" => Ok("webm"),
        "mov" => Ok("mov"),
        _ => Err(format!("不支持的封装格式: {container}")),
    }
}

