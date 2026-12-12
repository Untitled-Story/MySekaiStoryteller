use super::FfmpegCapabilities;
#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
use super::StartExportRequest;
#[cfg(desktop)]
use std::io::Read;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
use std::path::Path;
#[cfg(desktop)]
use std::path::PathBuf;
#[cfg(desktop)]
use std::process::{Command, Stdio};

#[cfg(desktop)]
const STDERR_CAPTURE_LIMIT_BYTES: usize = 64 * 1024;

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
const KNOWN_HARDWARE_ENCODERS: &[&str] = &[
    "h264_videotoolbox",
    "hevc_videotoolbox",
    "prores_videotoolbox",
    "h264_nvenc",
    "hevc_nvenc",
    "av1_nvenc",
    "h264_amf",
    "hevc_amf",
    "av1_amf",
    "h264_qsv",
    "hevc_qsv",
    "av1_qsv",
    "h264_vaapi",
    "hevc_vaapi",
];

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
const KNOWN_SOFTWARE_ENCODERS: &[&str] = &[
    "libx264",
    "libx265",
    "libvpx-vp9",
    "libsvtav1",
    "libaom-av1",
    "prores_ks",
    "aac",
    "libopus",
];

#[cfg(desktop)]
pub(super) fn configure_ffmpeg_command(executable: &Path) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(executable);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

#[cfg(desktop)]
pub(super) fn probe_ffmpeg_sync(custom_path: Option<&str>) -> FfmpegCapabilities {
    let trimmed_custom = custom_path
        .map(|value| value.trim())
        .filter(|value| !value.is_empty());

    let (resolved, custom_path_invalid) = if let Some(custom) = trimmed_custom {
        let path = PathBuf::from(custom);
        if is_executable_ffmpeg(&path) {
            (Some(path), false)
        } else {
            (None, true)
        }
    } else {
        (discover_system_ffmpeg(), false)
    };

    let Some(executable) = resolved else {
        return FfmpegCapabilities {
            available: false,
            executable_path: None,
            version: None,
            custom_path_invalid,
            hardware_encoders: Vec::new(),
            software_encoders: Vec::new(),
        };
    };

    let version = read_ffmpeg_version(&executable);
    let (hardware_encoders, software_encoders) = read_ffmpeg_encoders(&executable);

    FfmpegCapabilities {
        available: version.is_some(),
        executable_path: Some(executable.to_string_lossy().into_owned()),
        version,
        custom_path_invalid,
        hardware_encoders,
        software_encoders,
    }
}

#[cfg(not(desktop))]
pub(super) fn probe_ffmpeg_sync(_custom_path: Option<&str>) -> FfmpegCapabilities {
    FfmpegCapabilities {
        available: false,
        executable_path: None,
        version: None,
        custom_path_invalid: false,
        hardware_encoders: Vec::new(),
        software_encoders: Vec::new(),
    }
}

#[cfg(desktop)]
fn discover_system_ffmpeg() -> Option<PathBuf> {
    let bin_name = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };

    if let Some(path_env) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_env) {
            let candidate = dir.join(bin_name);
            if is_executable_ffmpeg(&candidate) {
                return Some(candidate);
            }
        }
    }

    let mut well_known: Vec<PathBuf> = Vec::new();
    #[cfg(target_os = "macos")]
    {
        well_known.push(PathBuf::from("/opt/homebrew/bin/ffmpeg"));
        well_known.push(PathBuf::from("/usr/local/bin/ffmpeg"));
        well_known.push(PathBuf::from("/opt/local/bin/ffmpeg"));
    }
    #[cfg(target_os = "linux")]
    {
        well_known.push(PathBuf::from("/usr/bin/ffmpeg"));
        well_known.push(PathBuf::from("/usr/local/bin/ffmpeg"));
        well_known.push(PathBuf::from("/snap/bin/ffmpeg"));
    }
    #[cfg(windows)]
    {
        well_known.push(PathBuf::from(r"C:\ffmpeg\bin\ffmpeg.exe"));
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            well_known.push(
                PathBuf::from(local_app_data)
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links")
                    .join("ffmpeg.exe"),
            );
        }
        if let Some(user_profile) = std::env::var_os("USERPROFILE") {
            well_known.push(
                PathBuf::from(user_profile)
                    .join("scoop")
                    .join("shims")
                    .join("ffmpeg.exe"),
            );
        }
    }

    well_known
        .into_iter()
        .find(|candidate| is_executable_ffmpeg(candidate))
}

#[cfg(desktop)]
fn is_executable_ffmpeg(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    configure_ffmpeg_command(path)
        .arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

#[cfg(desktop)]
fn read_ffmpeg_version(path: &Path) -> Option<String> {
    let output = configure_ffmpeg_command(path)
        .arg("-version")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout
        .lines()
        .next()
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
}

#[cfg(desktop)]
fn read_ffmpeg_encoders(path: &Path) -> (Vec<String>, Vec<String>) {
    let Ok(output) = configure_ffmpeg_command(path)
        .args(["-hide_banner", "-encoders"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return (Vec::new(), Vec::new());
    };
    if !output.status.success() {
        return (Vec::new(), Vec::new());
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_encoder_list(&stdout)
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
pub(super) fn parse_encoder_list(stdout: &str) -> (Vec<String>, Vec<String>) {
    let mut hardware = Vec::new();
    let mut software = Vec::new();

    for line in stdout.lines() {
        let trimmed = line.trim();
        let Some((_, rest)) = trimmed.split_once(' ') else {
            continue;
        };
        let Some(name) = rest.split_whitespace().next() else {
            continue;
        };
        if KNOWN_HARDWARE_ENCODERS.contains(&name) && !hardware.iter().any(|item| item == name) {
            hardware.push(name.to_string());
        } else if KNOWN_SOFTWARE_ENCODERS.contains(&name)
            && !software.iter().any(|item| item == name)
        {
            software.push(name.to_string());
        }
    }

    (hardware, software)
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
pub(super) fn select_ffmpeg_encoder(
    requested_codec: &str,
    prefer_hardware: bool,
    transparent_alpha: bool,
    hardware_encoders: &[String],
    software_encoders: &[String],
) -> Option<String> {
    let has_hw = |name: &str| hardware_encoders.iter().any(|item| item == name);
    let has_sw = |name: &str| software_encoders.iter().any(|item| item == name);

    if transparent_alpha {
        if requested_codec == "prores" {
            // VideoToolbox 的 ProRes 编码器在 4K 下实测支持 4444 + alpha（约 70 fps），
            // 比软件 prores_ks（约 21 fps）快得多，因此优先硬件。
            if has_hw("prores_videotoolbox") {
                return Some("prores_videotoolbox".to_string());
            }
            return if has_sw("prores_ks") {
                Some("prores_ks".to_string())
            } else {
                None
            };
        }
        return if has_sw("libvpx-vp9") {
            Some("libvpx-vp9".to_string())
        } else {
            None
        };
    }

    let candidates: &[&str] = match requested_codec {
        "hevc" => &[
            "hevc_videotoolbox",
            "hevc_nvenc",
            "hevc_qsv",
            "hevc_amf",
            "hevc_vaapi",
            "libx265",
        ],
        "h264" => &[
            "h264_videotoolbox",
            "h264_nvenc",
            "h264_qsv",
            "h264_amf",
            "h264_vaapi",
            "libx264",
        ],
        "vp9" => &["libvpx-vp9"],
        "av1" => &["av1_nvenc", "av1_qsv", "av1_amf", "libsvtav1", "libaom-av1"],
        "prores" => &["prores_videotoolbox", "prores_ks"],
        _ => &[
            "hevc_videotoolbox",
            "hevc_nvenc",
            "h264_videotoolbox",
            "h264_nvenc",
            "h264_qsv",
            "h264_amf",
            "h264_vaapi",
            "libx264",
            "libx265",
        ],
    };

    if prefer_hardware {
        for candidate in candidates {
            if KNOWN_HARDWARE_ENCODERS.contains(candidate) && has_hw(candidate) {
                return Some((*candidate).to_string());
            }
        }
    }

    for candidate in candidates {
        if has_sw(candidate) {
            return Some((*candidate).to_string());
        }
    }

    // Also try hardware fallback if user disabled hardware preference only as soft preference and SW encoder missing
    if !prefer_hardware {
        for candidate in candidates {
            if has_hw(candidate) {
                return Some((*candidate).to_string());
            }
        }
    }

    None
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
fn format_fps_arg(fps: f64) -> String {
    if (fps.fract()).abs() < 1e-6 {
        format!("{}", fps.round() as u32)
    } else {
        format!("{fps:.6}")
    }
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
pub(super) fn build_ffmpeg_video_args(
    request: &StartExportRequest,
    encoder: &str,
    output_path: &Path,
) -> Result<Vec<String>, String> {
    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-f".to_string(),
        "rawvideo".to_string(),
        "-pixel_format".to_string(),
        request.pixel_format.clone(),
        "-video_size".to_string(),
        format!("{}x{}", request.width, request.height),
        "-framerate".to_string(),
        format_fps_arg(request.fps),
    ];

    if request.pixel_format != "rgba" {
        args.extend([
            "-color_range".to_string(),
            "tv".to_string(),
            "-colorspace".to_string(),
            "bt709".to_string(),
            "-color_primaries".to_string(),
            "bt709".to_string(),
            "-color_trc".to_string(),
            "iec61966-2-1".to_string(),
        ]);
    }

    args.extend([
        "-i".to_string(),
        "pipe:0".to_string(),
        "-an".to_string(),
        "-c:v".to_string(),
        encoder.to_string(),
    ]);

    let target_bitrate_kbps = request.bitrate_kbps.unwrap_or(50_000);
    let total_pixels = request.width.saturating_mul(request.height);
    let high_throughput = total_pixels >= 2560 * 1440 || request.fps >= 90.0;

    match encoder {
        "h264_videotoolbox" | "hevc_videotoolbox" => {
            let output_pix_fmt = if request.pixel_format == "nv12" {
                "nv12"
            } else {
                "yuv420p"
            };
            args.extend([
                "-allow_sw".to_string(),
                "1".to_string(),
                "-b:v".to_string(),
                format!("{target_bitrate_kbps}k"),
                "-pix_fmt".to_string(),
                output_pix_fmt.to_string(),
            ]);
            if high_throughput {
                args.extend([
                    "-prio_speed".to_string(),
                    "1".to_string(),
                    "-bf".to_string(),
                    "0".to_string(),
                ]);
            }
            if encoder == "hevc_videotoolbox" {
                args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
            }
        }
        "prores_videotoolbox" | "prores_ks" => {
            // 上游像素格式决定 ProRes 档位，避免"付了 4:4:4 体积却只传了降采样色度"：
            // - rgba   → ProRes 4444 + alpha（yuva444p10le）
            // - yuv444p → ProRes 4444（yuv444p10le）：输入已是平面 4:4:4，
            //             ffmpeg 只需做位深提升，省掉一次全分辨率 RGBA→YUV 转换
            // - nv16   → ProRes 422，输入本身就是 4:2:2
            // - nv12   → ProRes 422，输入是 4:2:0，由 ffmpeg 上采样到 4:2:2
            if request.pixel_format == "rgba" {
                args.extend([
                    "-profile:v".to_string(),
                    "4".to_string(),
                    "-pix_fmt".to_string(),
                    "yuva444p10le".to_string(),
                ]);
            } else if request.pixel_format == "yuv444p" {
                args.extend([
                    "-profile:v".to_string(),
                    "4".to_string(),
                    "-pix_fmt".to_string(),
                    "yuv444p10le".to_string(),
                ]);
            } else {
                args.extend([
                    "-profile:v".to_string(),
                    "2".to_string(),
                    "-pix_fmt".to_string(),
                    "yuv422p10le".to_string(),
                ]);
            }
        }
        "h264_nvenc" | "hevc_nvenc" | "av1_nvenc" => {
            args.extend([
                "-preset".to_string(),
                "p5".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
            ]);
            if let Some(crf) = request.crf {
                args.extend([
                    "-rc".to_string(),
                    "vbr".to_string(),
                    "-cq".to_string(),
                    crf.to_string(),
                ]);
            } else {
                args.extend(["-b:v".to_string(), format!("{target_bitrate_kbps}k")]);
            }
            if encoder == "hevc_nvenc" {
                args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
            }
        }
        "libx264" | "libx265" => {
            let preset = if encoder == "libx264" {
                if total_pixels >= 3840 * 2160 && request.fps >= 90.0 {
                    "ultrafast"
                } else if high_throughput {
                    "veryfast"
                } else {
                    "medium"
                }
            } else if high_throughput {
                "superfast"
            } else {
                "medium"
            };
            args.extend([
                "-preset".to_string(),
                preset.to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
            ]);
            if let Some(crf) = request.crf {
                let rc_flag = if encoder == "libx264" && preset == "ultrafast" {
                    "-qp"
                } else {
                    "-crf"
                };
                args.extend([rc_flag.to_string(), crf.to_string()]);
            } else {
                args.extend([
                    "-b:v".to_string(),
                    format!("{target_bitrate_kbps}k"),
                    "-maxrate".to_string(),
                    format!("{}k", target_bitrate_kbps.saturating_mul(3) / 2),
                    "-bufsize".to_string(),
                    format!("{}k", target_bitrate_kbps.saturating_mul(2)),
                ]);
            }
            if encoder == "libx265" {
                args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
            }
        }
        "libvpx-vp9" => {
            let output_pix_fmt = if request.pixel_format == "rgba" {
                "yuva420p"
            } else {
                "yuv420p"
            };
            args.extend([
                "-pix_fmt".to_string(),
                output_pix_fmt.to_string(),
                "-deadline".to_string(),
                "good".to_string(),
                "-cpu-used".to_string(),
                "4".to_string(),
                "-row-mt".to_string(),
                "1".to_string(),
            ]);
            if let Some(crf) = request.crf {
                args.extend([
                    "-crf".to_string(),
                    crf.to_string(),
                    "-b:v".to_string(),
                    "0".to_string(),
                ]);
            } else {
                args.extend(["-b:v".to_string(), format!("{target_bitrate_kbps}k")]);
            }
        }
        "libsvtav1" | "libaom-av1" => {
            args.extend(["-pix_fmt".to_string(), "yuv420p".to_string()]);
            if let Some(crf) = request.crf {
                args.extend(["-crf".to_string(), crf.to_string()]);
            } else {
                args.extend(["-b:v".to_string(), format!("{target_bitrate_kbps}k")]);
            }
        }
        _ => {
            args.extend([
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-b:v".to_string(),
                format!("{target_bitrate_kbps}k"),
            ]);
        }
    }

    if request.pixel_format == "nv12" {
        args.extend([
            "-color_range".to_string(),
            "tv".to_string(),
            "-colorspace".to_string(),
            "bt709".to_string(),
            "-color_primaries".to_string(),
            "bt709".to_string(),
            "-color_trc".to_string(),
            "iec61966-2-1".to_string(),
        ]);
    }

    args.push(output_path.to_string_lossy().into_owned());
    Ok(args)
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
pub(super) fn build_ffmpeg_mux_args(
    video_only_path: &Path,
    wav_path: &Path,
    final_path: &Path,
    container: &str,
    audio_codec: &str,
) -> Result<Vec<String>, String> {
    let codec_name = match (container, audio_codec) {
        ("webm", _) => "libopus",
        (_, "opus") => "libopus",
        (_, "aac") => "aac",
        ("mov", "pcm_s16le") => "pcm_s16le",
        _ => {
            return Err(format!(
                "无效的音频混流组合: container={container}, audio={audio_codec}"
            ))
        }
    };

    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-i".to_string(),
        video_only_path.to_string_lossy().into_owned(),
        "-i".to_string(),
        wav_path.to_string_lossy().into_owned(),
        "-map".to_string(),
        "0:v:0".to_string(),
        "-map".to_string(),
        "1:a:0".to_string(),
        "-c:v".to_string(),
        "copy".to_string(),
        "-c:a".to_string(),
        codec_name.to_string(),
    ];

    if codec_name != "pcm_s16le" {
        args.extend(["-b:a".to_string(), "192k".to_string()]);
    }
    args.push("-shortest".to_string());

    if container == "mp4" || container == "mov" {
        args.extend(["-movflags".to_string(), "+faststart".to_string()]);
    }

    args.push(final_path.to_string_lossy().into_owned());
    Ok(args)
}

#[cfg(desktop)]
pub(super) fn read_capped_stderr<R: Read>(reader: &mut R) -> String {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    while let Ok(read) = reader.read(&mut chunk) {
        if read == 0 {
            break;
        }
        if buffer.len() < STDERR_CAPTURE_LIMIT_BYTES {
            let remaining = STDERR_CAPTURE_LIMIT_BYTES - buffer.len();
            buffer.extend_from_slice(&chunk[..read.min(remaining)]);
        }
    }
    String::from_utf8_lossy(&buffer).into_owned()
}

#[cfg(desktop)]
pub(super) fn tail_lines(text: &str, max_lines: usize) -> String {
    let lines: Vec<&str> = text
        .lines()
        .map(|line| line.trim())
        .filter(|line| !line.is_empty())
        .collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join(" | ")
}

