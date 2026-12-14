use super::FfmpegCapabilities;
#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
use super::StartExportRequest;
#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
use std::ffi::OsString;
#[cfg(desktop)]
use std::io::{Read, Write};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
use std::path::Path;
#[cfg(desktop)]
use std::path::PathBuf;
#[cfg(desktop)]
use std::process::{Command, Output, Stdio};
#[cfg(desktop)]
use std::sync::mpsc;
#[cfg(desktop)]
use std::time::{Duration, Instant};

#[cfg(desktop)]
const STDERR_CAPTURE_LIMIT_BYTES: usize = 64 * 1024;
#[cfg(desktop)]
const FFMPEG_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
#[cfg(desktop)]
const FFMPEG_HW_ENCODER_PROBE_TIMEOUT: Duration = Duration::from_secs(3);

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
pub(super) fn probe_ffmpeg_with_path(
    custom_path: Option<&str>,
) -> (FfmpegCapabilities, Option<PathBuf>) {
    let trimmed_custom = custom_path
        .map(|value| value.trim())
        .filter(|value| !value.is_empty());

    let (resolved, custom_path_invalid) = if let Some(custom) = trimmed_custom {
        let path = PathBuf::from(custom);
        match read_ffmpeg_version(&path) {
            Some(version) => (Some((path, version)), false),
            None => (None, true),
        }
    } else {
        (discover_system_ffmpeg(), false)
    };

    let Some((executable, version)) = resolved else {
        return (
            FfmpegCapabilities {
                available: false,
                executable_path: None,
                version: None,
                custom_path_invalid,
                hardware_encoders: Vec::new(),
                software_encoders: Vec::new(),
                supports_nv16_input: false,
            },
            None,
        );
    };

    let (compiled_hw, software_encoders) = read_ffmpeg_encoders(&executable);
    let (hardware_encoders, supports_nv16_input) = std::thread::scope(|scope| {
        let nv16_handle = scope.spawn(|| read_ffmpeg_supports_nv16_input(&executable));
        let hw = filter_usable_hardware_encoders(&executable, compiled_hw);
        let nv16 = nv16_handle.join().unwrap_or(false);
        (hw, nv16)
    });

    let caps = FfmpegCapabilities {
        available: true,
        executable_path: Some(executable.to_string_lossy().into_owned()),
        version: Some(version),
        custom_path_invalid,
        hardware_encoders,
        software_encoders,
        supports_nv16_input,
    };
    (caps, Some(executable))
}

#[cfg(desktop)]
pub(super) fn probe_ffmpeg_sync(custom_path: Option<&str>) -> FfmpegCapabilities {
    probe_ffmpeg_with_path(custom_path).0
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
        supports_nv16_input: false,
    }
}

#[cfg(desktop)]
fn discover_system_ffmpeg() -> Option<(PathBuf, String)> {
    let bin_name = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };

    if let Some(path_env) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_env) {
            let candidate = dir.join(bin_name);
            if let Some(version) = read_ffmpeg_version(&candidate) {
                return Some((candidate, version));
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

    for candidate in well_known {
        if let Some(version) = read_ffmpeg_version(&candidate) {
            return Some((candidate, version));
        }
    }
    None
}

#[cfg(desktop)]
fn run_command_with_timeout(
    command: &mut Command,
    stdin_payload: Option<&[u8]>,
    timeout: Duration,
) -> Option<Output> {
    let mut child = command
        .stdin(if stdin_payload.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    // Start the shared deadline immediately so stdin writes and stdout draining are both bounded.
    let deadline = Instant::now() + timeout;

    let stdin_writer = if let (Some(payload), Some(mut stdin)) = (stdin_payload, child.stdin.take())
    {
        let owned = payload.to_vec();
        Some(std::thread::spawn(move || {
            let _ = stdin.write_all(&owned);
            drop(stdin);
        }))
    } else {
        None
    };

    let stdout_pipe = child.stdout.take();
    let (stdout_tx, stdout_rx) = mpsc::sync_channel::<Vec<u8>>(1);
    let _stdout_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        let _ = stdout_tx.send(buf);
    });

    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    // Do not join stdout/stdin threads unconditionally: a descendant process may
                    // still hold inherited pipe handles open after the direct child exits.
                    drop(stdin_writer);
                    return None;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                drop(stdin_writer);
                return None;
            }
        }
    };

    let remaining = deadline.saturating_duration_since(Instant::now());
    let stdout = stdout_rx.recv_timeout(remaining).ok()?;
    if let Some(handle) = stdin_writer {
        if handle.is_finished() {
            let _ = handle.join();
        }
    }
    Some(Output {
        status,
        stdout,
        stderr: Vec::new(),
    })
}

#[cfg(desktop)]
fn read_ffmpeg_version(path: &Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let mut cmd = configure_ffmpeg_command(path);
    cmd.arg("-version");
    let output = run_command_with_timeout(&mut cmd, None, FFMPEG_PROBE_TIMEOUT)?;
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
    let mut cmd = configure_ffmpeg_command(path);
    cmd.args(["-hide_banner", "-encoders"]);
    let Some(output) = run_command_with_timeout(&mut cmd, None, FFMPEG_PROBE_TIMEOUT) else {
        return (Vec::new(), Vec::new());
    };
    if !output.status.success() {
        return (Vec::new(), Vec::new());
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_encoder_list(&stdout)
}

#[cfg(desktop)]
fn read_ffmpeg_supports_nv16_input(path: &Path) -> bool {
    let mut cmd = configure_ffmpeg_command(path);
    cmd.args(["-hide_banner", "-pix_fmts"]);
    let Some(output) = run_command_with_timeout(&mut cmd, None, FFMPEG_PROBE_TIMEOUT) else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_pix_fmts_supports_nv16_input(&stdout)
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
pub(super) fn parse_pix_fmts_supports_nv16_input(stdout: &str) -> bool {
    for line in stdout.lines() {
        let trimmed = line.trim();
        let mut parts = trimmed.split_whitespace();
        let Some(flags) = parts.next() else {
            continue;
        };
        let Some(name) = parts.next() else {
            continue;
        };
        if name == "nv16" {
            return flags.starts_with('I');
        }
    }
    false
}

#[cfg(desktop)]
fn filter_usable_hardware_encoders(executable: &Path, candidates: Vec<String>) -> Vec<String> {
    if candidates.is_empty() {
        return candidates;
    }
    std::thread::scope(|scope| {
        let handles: Vec<_> = candidates
            .into_iter()
            .map(|encoder| {
                scope.spawn(move || {
                    if probe_hardware_encoder_usable(executable, &encoder) {
                        Some(encoder)
                    } else {
                        None
                    }
                })
            })
            .collect();
        handles
            .into_iter()
            .filter_map(|handle| handle.join().ok().flatten())
            .collect()
    })
}

#[cfg(desktop)]
fn probe_hardware_encoder_usable(executable: &Path, encoder: &str) -> bool {
    const PROBE_WIDTH: usize = 256;
    const PROBE_HEIGHT: usize = 256;
    const NV12_FRAME_BYTES: usize = (PROBE_WIDTH * PROBE_HEIGHT * 3) / 2;

    let mut cmd = configure_ffmpeg_command(executable);
    cmd.args(["-hide_banner", "-loglevel", "error"]);
    if encoder.ends_with("_vaapi") {
        if !Path::new("/dev/dri/renderD128").exists() {
            return false;
        }
        cmd.args([
            "-init_hw_device",
            "vaapi=va:/dev/dri/renderD128",
            "-filter_hw_device",
            "va",
        ]);
    }
    cmd.args([
        "-f",
        "rawvideo",
        "-pixel_format",
        "nv12",
        "-video_size",
        "256x256",
        "-framerate",
        "30",
        "-i",
        "pipe:0",
        "-frames:v",
        "1",
    ]);
    if encoder.ends_with("_vaapi") {
        cmd.args(["-vf", "format=nv12,hwupload"]);
    } else if encoder == "prores_videotoolbox" {
        cmd.args(["-pix_fmt", "yuv422p10le"]);
    } else {
        cmd.args(["-pix_fmt", "nv12"]);
    }
    if encoder == "h264_videotoolbox" || encoder == "hevc_videotoolbox" {
        cmd.args(["-allow_sw", "1"]);
    }
    cmd.args(["-c:v", encoder, "-f", "null", "-"]);
    let frame = vec![0u8; NV12_FRAME_BYTES];
    run_command_with_timeout(&mut cmd, Some(&frame), FFMPEG_HW_ENCODER_PROBE_TIMEOUT)
        .is_some_and(|output| output.status.success())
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
    has_crf: bool,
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
        if requested_codec == "vp9" {
            return if has_sw("libvpx-vp9") {
                Some("libvpx-vp9".to_string())
            } else {
                None
            };
        }
        return None;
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

    // Hardware fallback when software encoder is missing: skip if CRF was requested unless the
    // hardware encoder honors constant quality (`*_nvenc` supports `-cq`), so CRF is never silently ignored.
    if !prefer_hardware {
        for candidate in candidates {
            if has_hw(candidate) && (!has_crf || candidate.ends_with("_nvenc")) {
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
) -> Result<Vec<OsString>, String> {
    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
    ];

    if encoder.ends_with("_vaapi") {
        args.extend([
            "-init_hw_device".to_string(),
            "vaapi=va:/dev/dri/renderD128".to_string(),
            "-filter_hw_device".to_string(),
            "va".to_string(),
        ]);
    }

    args.extend([
        "-f".to_string(),
        "rawvideo".to_string(),
        "-pixel_format".to_string(),
        request.pixel_format.clone(),
        "-video_size".to_string(),
        format!("{}x{}", request.width, request.height),
        "-framerate".to_string(),
        format_fps_arg(request.fps),
    ]);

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
            // 透明导出与像素格式解耦：
            // - transparent_alpha → ProRes 4444 + alpha（yuva444p10le）
            // - yuv444p / rgba（非透明）→ ProRes 4444（yuv444p10le）
            // - nv16 / nv12 → ProRes 422（yuv422p10le）
            if request.transparent_alpha {
                args.extend([
                    "-profile:v".to_string(),
                    "4".to_string(),
                    "-pix_fmt".to_string(),
                    "yuva444p10le".to_string(),
                ]);
            } else if request.pixel_format == "yuv444p" || request.pixel_format == "rgba" {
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
            let output_pix_fmt = if request.transparent_alpha {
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
        "libsvtav1" => {
            args.extend(["-pix_fmt".to_string(), "yuv420p".to_string()]);
            if let Some(crf) = request.crf {
                args.extend(["-crf".to_string(), crf.to_string()]);
            } else {
                args.extend(["-b:v".to_string(), format!("{target_bitrate_kbps}k")]);
            }
        }
        "libaom-av1" => {
            args.extend(["-pix_fmt".to_string(), "yuv420p".to_string()]);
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
        "h264_qsv" | "hevc_qsv" | "av1_qsv" | "h264_amf" | "hevc_amf" | "av1_amf" => {
            args.extend([
                "-pix_fmt".to_string(),
                "nv12".to_string(),
                "-b:v".to_string(),
                format!("{target_bitrate_kbps}k"),
            ]);
            if encoder == "hevc_qsv" || encoder == "hevc_amf" {
                args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
            }
        }
        "h264_vaapi" | "hevc_vaapi" => {
            args.extend([
                "-vf".to_string(),
                "format=nv12,hwupload".to_string(),
                "-b:v".to_string(),
                format!("{target_bitrate_kbps}k"),
            ]);
            if encoder == "hevc_vaapi" {
                args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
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

    let mut os_args: Vec<OsString> = args.into_iter().map(OsString::from).collect();
    os_args.push(output_path.as_os_str().to_os_string());
    Ok(os_args)
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios"))))]
pub(super) fn build_ffmpeg_mux_args(
    video_only_path: &Path,
    wav_path: &Path,
    final_path: &Path,
    container: &str,
    audio_codec: &str,
) -> Result<Vec<OsString>, String> {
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

    let mut args: Vec<OsString> = vec![
        OsString::from("-hide_banner"),
        OsString::from("-loglevel"),
        OsString::from("error"),
        OsString::from("-i"),
        video_only_path.as_os_str().to_os_string(),
        OsString::from("-i"),
        wav_path.as_os_str().to_os_string(),
        OsString::from("-map"),
        OsString::from("0:v:0"),
        OsString::from("-map"),
        OsString::from("1:a:0"),
        OsString::from("-c:v"),
        OsString::from("copy"),
        OsString::from("-c:a"),
        OsString::from(codec_name),
    ];

    if codec_name != "pcm_s16le" {
        args.extend([OsString::from("-b:a"), OsString::from("192k")]);
    }
    args.push(OsString::from("-shortest"));

    if container == "mp4" || container == "mov" {
        args.extend([OsString::from("-movflags"), OsString::from("+faststart")]);
    }

    args.push(final_path.as_os_str().to_os_string());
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

