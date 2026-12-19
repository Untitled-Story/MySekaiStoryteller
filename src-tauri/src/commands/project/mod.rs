pub mod archive;
pub mod assets;
pub mod metadata;
pub mod model_registry;
pub mod msfx;
pub mod paths;
pub mod story;

use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::str::FromStr;
use tauri::{AppHandle, Manager};
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

use super::settings::get_settings;

const STORY_FILE: &str = "story.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetsSummary {
    pub models: u64,
    pub backgrounds: u64,
    pub voices: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectExtensionRequirement {
    pub id: String,
    pub range: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMetadata {
    pub title: String,
    pub last_modified: u64,
    #[serde(default)]
    pub pinned: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assets_summary: Option<AssetsSummary>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub requires: Vec<ProjectExtensionRequirement>,
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let settings = get_settings(app.clone());
    if let Some(dir) = settings
        .and_then(|s| s.workspace_dir)
        .filter(|value| !value.trim().is_empty())
    {
        return Ok(PathBuf::from(dir));
    }

    // Mobile / first-run after clear-data: settings may not have workspaceDir yet while the
    // frontend is still auto-confirming the default app data directory. Fall back so import
    // and other project commands remain usable.
    let fallback = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("数据保存路径未设置，且无法获取默认目录: {error}"))?;
    log::warn!(
        target: "backend::project",
        "workspace_dir missing; falling back to app_data_dir={}",
        fallback.display()
    );
    fs::create_dir_all(&fallback).map_err(|error| format!("创建默认数据目录失败: {error}"))?;
    Ok(fallback)
}

fn projects_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = data_dir(app)?.join("projects");
    fs::create_dir_all(&dir).map_err(|error| format!("创建项目目录失败: {error}"))?;
    Ok(dir)
}

fn validate_project_name(name: &str) -> Result<(), String> {
    validate_project_reference(name)?;
    if name.ends_with('.') || name.ends_with(' ') {
        return Err("项目名称不能以点或空格结尾".into());
    }
    if is_windows_reserved_name(name) {
        return Err("项目名称不能使用 Windows 保留设备名".into());
    }
    Ok(())
}

fn validate_project_reference(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("项目名称不能为空".into());
    }
    if name.contains(|c: char| "<>:\"/\\|?*".contains(c)) {
        return Err("项目名称不能包含特殊字符: < > : \" / \\ | ? *".into());
    }
    if name.len() > 255 {
        return Err("项目名称过长(最多255个字符)".into());
    }
    if !is_single_normal_component(name) {
        return Err("项目名称不能是 . 或 .. 等路径别名".into());
    }
    if name
        .trim_end_matches(|c: char| c == '.' || c == ' ')
        .is_empty()
    {
        return Err("项目名称不能是 . 或 .. 等路径别名".into());
    }
    Ok(())
}

fn is_single_normal_component(name: &str) -> bool {
    let mut components = Path::new(name).components();
    match components.next() {
        Some(Component::Normal(_)) => components.next().is_none(),
        _ => false,
    }
}

fn is_windows_reserved_name(name: &str) -> bool {
    let base = name.split('.').next().unwrap_or(name);
    matches!(
        base.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "COM¹"
            | "COM²"
            | "COM³"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
            | "LPT¹"
            | "LPT²"
            | "LPT³"
    )
}

fn read_metadata(project_path: &Path) -> Option<ProjectMetadata> {
    let meta_path = project_path.join("metadata.json");
    let raw = fs::read_to_string(&meta_path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub(super) fn validate_project_requires(
    requires: &[ProjectExtensionRequirement],
) -> Result<(), String> {
    for req in requires {
        super::extensions::validate_extension_id(&req.id)?;
        if req.range.trim().is_empty() || req.range.len() > 128 {
            return Err(format!("项目扩展依赖版本范围无效: {}", req.id));
        }
    }
    Ok(())
}

fn write_metadata(project_path: &Path, metadata: &ProjectMetadata) -> Result<(), String> {
    let meta_path = project_path.join("metadata.json");
    let json = serde_json::to_string_pretty(metadata).map_err(|e| e.to_string())?;
    self::metadata::write_metadata_atomically(&meta_path, json.as_bytes())
}

fn write_default_project_files(project_path: &Path) -> Result<(), String> {
    write_project_json(project_path, "assets.json", &default_assets_json())?;
    write_project_json(project_path, STORY_FILE, &default_story_json())
}

fn default_assets_json() -> serde_json::Value {
    serde_json::json!({
        "models": {},
        "backgrounds": {},
        "voices": {},
        "effects": {}
    })
}

fn default_story_json() -> serde_json::Value {
    serde_json::json!({
        "version": 1,
        "snippets": []
    })
}

fn write_project_json(
    project_path: &Path,
    relative_path: &str,
    value: &serde_json::Value,
) -> Result<(), String> {
    let file_path = resolve_project_file(project_path, relative_path)?;
    if let Some(parent) = file_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    fs::write(&file_path, json).map_err(|e| e.to_string())
}

fn write_project_json_with_backup(
    project_path: &Path,
    relative_path: &str,
    backup_relative_path: &str,
    value: &serde_json::Value,
) -> Result<(), String> {
    let file_path = resolve_project_file(project_path, relative_path)?;
    let backup_path = resolve_project_file(project_path, backup_relative_path)?;
    let parent = file_path
        .parent()
        .ok_or_else(|| "项目文件缺少父目录".to_string())?;
    if backup_path.parent() != Some(parent) {
        return Err("项目文件与备份文件必须位于同一目录".into());
    }
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;

    let file_name = file_path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "项目文件名无效".to_string())?;
    let temporary_path = parent.join(format!(".{file_name}.{}.tmp", unique_write_suffix()));
    let serialized = serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?;
    let mut temporary_file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary_path)
        .map_err(|error| format!("创建项目临时文件失败: {error}"))?;
    if let Err(error) = temporary_file
        .write_all(&serialized)
        .and_then(|_| temporary_file.sync_all())
    {
        let _ = fs::remove_file(&temporary_path);
        return Err(format!("写入项目临时文件失败: {error}"));
    }
    drop(temporary_file);

    if file_path.exists() {
        if backup_path.exists() {
            if let Err(error) = fs::remove_file(&backup_path) {
                let _ = fs::remove_file(&temporary_path);
                return Err(format!("清理旧项目备份失败: {error}"));
            }
        }
        if let Err(error) = fs::rename(&file_path, &backup_path) {
            let _ = fs::remove_file(&temporary_path);
            return Err(format!("创建项目备份失败: {error}"));
        }
    }

    if let Err(error) = fs::rename(&temporary_path, &file_path) {
        let restore_error = if backup_path.exists() {
            fs::rename(&backup_path, &file_path).err()
        } else {
            None
        };
        let _ = fs::remove_file(&temporary_path);
        return match restore_error {
            Some(restore_error) => Err(format!(
                "替换项目文件失败: {error}; 恢复备份也失败: {restore_error}"
            )),
            None => Err(format!("替换项目文件失败: {error}")),
        };
    }

    Ok(())
}

fn unique_write_suffix() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
}

fn read_project_json_or_default(
    project_path: &Path,
    relative_path: &str,
    default_value: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let file_path = resolve_project_file(project_path, relative_path)?;
    if !file_path.exists() {
        return Ok(default_value);
    }

    read_json_file(&file_path)
}

fn read_project_json_or_backup(
    project_path: &Path,
    relative_path: &str,
    backup_relative_path: &str,
    default_value: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let file_path = resolve_project_file(project_path, relative_path)?;
    let backup_path = resolve_project_file(project_path, backup_relative_path)?;

    if file_path.exists() {
        match read_json_file(&file_path) {
            Ok(value) => return Ok(value),
            Err(primary_error) if backup_path.exists() => {
                return read_json_file(&backup_path).map_err(|backup_error| {
                    format!("主项目文件与备份均无法读取: {primary_error}; 备份错误: {backup_error}")
                });
            }
            Err(error) => return Err(error),
        }
    }

    if backup_path.exists() {
        return read_json_file(&backup_path);
    }

    Ok(default_value)
}

fn read_json_file(file_path: &Path) -> Result<serde_json::Value, String> {
    let raw = fs::read_to_string(file_path)
        .map_err(|e| format!("读取文件失败 {}: {e}", file_path.display()))?;
    serde_json::from_str(&raw).map_err(|e| format!("JSON 解析失败 {}: {e}", file_path.display()))
}

fn resolve_project_file(project_path: &Path, relative_path: &str) -> Result<PathBuf, String> {
    let path = Path::new(relative_path);
    if path.is_absolute() {
        return Err("项目文件路径不能是绝对路径".into());
    }

    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => normalized.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("项目文件路径不能越过项目目录".into());
            }
        }
    }

    if normalized.as_os_str().is_empty() {
        return Err("项目文件路径不能为空".into());
    }

    Ok(project_path.join(normalized))
}

fn project_path(app: &AppHandle, project_name: &str) -> Result<PathBuf, String> {
    validate_project_reference(project_name)?;
    let dir = projects_dir(app)?;
    let path = dir.join(project_name);
    if !path.exists() {
        return Err("项目不存在".into());
    }
    Ok(path)
}

fn touch_metadata(project_path: &Path) -> Result<(), String> {
    if let Some(mut metadata) = read_metadata(project_path) {
        metadata.last_modified = now_millis();
        write_metadata(project_path, &metadata)?;
    }
    Ok(())
}

fn count_json_object_keys(value: &serde_json::Value, key: &str) -> u64 {
    value
        .get(key)
        .and_then(|v| v.as_object())
        .map(|v| v.len() as u64)
        .unwrap_or(0)
}

fn update_assets_summary(project_path: &Path, assets: &serde_json::Value) -> Result<(), String> {
    if let Some(mut metadata) = read_metadata(project_path) {
        metadata.last_modified = now_millis();
        metadata.assets_summary = Some(AssetsSummary {
            models: count_json_object_keys(assets, "models"),
            backgrounds: count_json_object_keys(assets, "backgrounds"),
            voices: count_json_object_keys(assets, "voices"),
        });
        write_metadata(project_path, &metadata)?;
    }
    Ok(())
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

/// Resolve a picker path that may be a local file path or an Android `content://` URI.
/// When the source is a content URI (or otherwise not a regular local file), copy it into
/// the app cache so subsequent filesystem APIs can open it as a normal path.
pub(crate) struct MaterializedPickedFile {
    pub path: PathBuf,
    pub copied: bool,
}

pub(crate) fn materialize_picked_file(
    app: &AppHandle,
    source_path: &str,
    preferred_extension: Option<&str>,
) -> Result<MaterializedPickedFile, String> {
    let trimmed = source_path.trim();
    if trimmed.is_empty() {
        return Err("选择的文件路径为空".into());
    }

    log::info!(
        target: "backend::fs",
        "materialize_picked_file begin source={}",
        trimmed
    );

    // Prefer a direct local path only when this process can actually open it.
    // On Android 10+, /sdcard paths may exist (is_file=true) but still return EACCES.
    let local = PathBuf::from(trimmed);
    if local.is_file() {
        match fs::File::open(&local) {
            Ok(_) => {
                return Ok(MaterializedPickedFile {
                    path: local,
                    copied: false,
                })
            }
            Err(error) => {
                log::warn!(
                    target: "backend::fs",
                    "materialize_picked_file local path unreadable path={} error={}; trying alternate open",
                    local.display(),
                    error
                );
            }
        }
    }

    // Android Downloads often returns:
    // content://.../document/raw%3A%2Fstorage%2Femulated%2F0%2FDownload%2FTest.sest
    // Decode that embedded absolute path and try it first.
    if let Some(decoded_local) = decode_android_raw_content_path(trimmed) {
        if decoded_local.is_file() {
            // On Android 11+, apps often cannot open /storage/... even when the path
            // string is known. Only short-circuit when the process can actually read it.
            match fs::File::open(&decoded_local) {
                Ok(_) => {
                    log::info!(
                        target: "backend::fs",
                        "materialize_picked_file using decoded local path={}",
                        decoded_local.display()
                    );
                    return Ok(MaterializedPickedFile {
                        path: decoded_local,
                        copied: false,
                    });
                }
                Err(error) => {
                    log::warn!(
                        target: "backend::fs",
                        "materialize_picked_file decoded local path unreadable path={} error={}",
                        decoded_local.display(),
                        error
                    );
                }
            }
        } else {
            log::warn!(
                target: "backend::fs",
                "materialize_picked_file decoded local path missing path={}",
                decoded_local.display()
            );
        }
    }

    let cache_root = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("获取缓存目录失败: {error}"))?
        .join("picked-files");
    fs::create_dir_all(&cache_root).map_err(|error| format!("创建缓存目录失败: {error}"))?;

    let file_name = guessed_picked_file_name(trimmed, preferred_extension);
    let destination = cache_root.join(format!("{}-{}", now_millis(), file_name));

    // Prefer bulk read via the FS plugin (handles content:// descriptors reliably),
    // then fall back to streaming copy if needed.
    let copied_len = match app.fs().read(
        FilePath::from_str(trimmed).map_err(|error| format!("解析选择的文件路径失败: {error}"))?,
    ) {
        Ok(bytes) => {
            fs::write(&destination, &bytes)
                .map_err(|error| format!("写入临时文件失败: {error}"))?;
            bytes.len() as u64
        }
        Err(read_error) => {
            log::warn!(
                target: "backend::fs",
                "materialize_picked_file fs.read failed source={} error={}; fallback to stream copy",
                trimmed,
                read_error
            );
            let mut open_options = OpenOptions::new();
            open_options.read(true);
            let mut source =
                open_picked_path(app, trimmed, open_options, PickedPathAccess::Read)
                    .map_err(|error| picked_file_read_error(&error, &read_error, trimmed))?;
            let mut target = fs::File::create(&destination)
                .map_err(|error| format!("创建临时文件失败: {error}"))?;
            let written = std::io::copy(&mut source, &mut target)
                .map_err(|error| format!("复制选择的文件失败: {error}"))?;
            target
                .sync_all()
                .map_err(|error| format!("刷新临时文件失败: {error}"))?;
            written
        }
    };

    // Reject empty materializations early. Android SAVE_DOCUMENT creates a 0-byte
    // content URI; re-importing that empty placeholder must fail with a clear error.
    if copied_len == 0 {
        let _ = fs::remove_file(&destination);
        return Err(format!(
            "选择的文件为空或无法读取，请重新导出后再导入 (source={trimmed})"
        ));
    }

    log::info!(
        target: "backend::fs",
        "materialized picked file source={} destination={} bytes={}",
        trimmed,
        destination.display(),
        copied_len
    );
    Ok(MaterializedPickedFile {
        path: destination,
        copied: true,
    })
}

/// Write bytes to a save-dialog destination that may be a local path or content URI.
pub(crate) fn write_picked_destination(
    app: &AppHandle,
    destination_path: &str,
    source_file: &Path,
) -> Result<(), String> {
    let trimmed = destination_path.trim();
    if trimmed.is_empty() {
        return Err("导出路径不能为空".into());
    }
    if !source_file.is_file() {
        return Err("导出临时文件不存在".into());
    }

    let local = PathBuf::from(trimmed);
    if !is_uri_like_path(trimmed) {
        atomic_copy_to_local_destination(source_file, &local)?;
        log::info!(
            target: "backend::fs",
            "wrote export destination path={} bytes={}",
            local.display(),
            fs::metadata(&local).map(|m| m.len()).unwrap_or(0)
        );
        return Ok(());
    }

    let mut open_options = OpenOptions::new();
    open_options.write(true).truncate(true).create(true);
    let mut target = open_picked_path(app, trimmed, open_options, PickedPathAccess::Write)?;
    let mut source =
        fs::File::open(source_file).map_err(|error| format!("打开导出临时文件失败: {error}"))?;
    let written = std::io::copy(&mut source, &mut target)
        .map_err(|error| format!("写入导出文件失败: {error}"))?;
    target
        .sync_all()
        .map_err(|error| format!("刷新导出文件失败: {error}"))?;
    if written == 0 {
        return Err("导出文件写入为空".into());
    }
    log::info!(
        target: "backend::fs",
        "wrote export destination uri={} bytes={}",
        trimmed,
        written
    );
    Ok(())
}

/// Copy `source_file` into `destination` via a sibling temporary file in the destination
/// directory so an existing target is never partially overwritten on cross-filesystem I/O errors.
fn atomic_copy_to_local_destination(source_file: &Path, destination: &Path) -> Result<(), String> {
    if destination.is_dir() {
        return Err("导出目标路径是目录，无法覆盖写入".into());
    }
    let parent = destination
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent).map_err(|error| format!("创建导出目录失败: {error}"))?;

    let pid = std::process::id();
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);

    let mut temp_path: Option<PathBuf> = None;
    let mut temp_file: Option<fs::File> = None;
    for attempt in 0u32..32 {
        // Use a fixed short prefix so long target filenames never exceed filesystem NAME_MAX.
        let candidate = parent.join(format!(".mss-tmp-{pid}-{nonce:x}-{attempt}"));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => {
                temp_path = Some(candidate);
                temp_file = Some(file);
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("创建导出临时文件失败: {error}")),
        }
    }
    let (temp_path, mut temp_file) = match (temp_path, temp_file) {
        (Some(path), Some(file)) => (path, file),
        _ => return Err("无法在目标目录创建唯一临时文件".into()),
    };

    let copy_result: Result<(), String> = (|| {
        let mut source = fs::File::open(source_file)
            .map_err(|error| format!("打开导出临时文件失败: {error}"))?;
        std::io::copy(&mut source, &mut temp_file)
            .map_err(|error| format!("写入导出文件失败: {error}"))?;
        temp_file
            .sync_all()
            .map_err(|error| format!("刷新导出文件失败: {error}"))?;
        Ok(())
    })();
    drop(temp_file);

    if let Err(error) = copy_result {
        let _ = fs::remove_file(&temp_path);
        return Err(error);
    }

    if destination.is_dir() {
        let _ = fs::remove_file(&temp_path);
        return Err("导出目标路径是目录，无法覆盖写入".into());
    }

    match fs::rename(&temp_path, destination) {
        Ok(()) => Ok(()),
        Err(primary_error) => {
            // Windows rejects renaming onto an existing file; rotate via a sibling backup so
            // the original file is restored if replacement fails. Never rotate a directory.
            if !destination.is_file() {
                let _ = fs::remove_file(&temp_path);
                return Err(format!("写入导出文件失败: {primary_error}"));
            }
            let backup_path = parent.join(format!(".mss-bak-{pid}-{nonce:x}"));
            if let Err(backup_error) = fs::rename(destination, &backup_path) {
                let _ = fs::remove_file(&temp_path);
                return Err(format!("写入导出文件失败: {backup_error}"));
            }
            if let Err(replace_error) = fs::rename(&temp_path, destination) {
                let _ = fs::remove_file(&temp_path);
                let _ = fs::rename(&backup_path, destination);
                return Err(format!("写入导出文件失败: {replace_error}"));
            }
            let _ = fs::remove_file(&backup_path);
            Ok(())
        }
    }
}

#[derive(Clone, Copy)]
enum PickedPathAccess {
    Read,
    Write,
}

fn picked_file_read_error(open_error: &str, read_error: &std::io::Error, source: &str) -> String {
    format!("无法打开选择的文件 ({open_error}; read_error={read_error}; source={source})")
}

fn open_picked_path(
    app: &AppHandle,
    path: &str,
    options: OpenOptions,
    access: PickedPathAccess,
) -> Result<fs::File, String> {
    let file_path =
        FilePath::from_str(path).map_err(|error| format!("解析文件路径失败: {error}"))?;
    match app.fs().open(file_path.clone(), options.clone()) {
        Ok(file) => Ok(file),
        Err(primary_error) => {
            // Android providers are picky about mode strings ("r", "w", "wt", "rw" ...).
            let attempts: Vec<OpenOptions> = match access {
                PickedPathAccess::Read => {
                    let mut read_only = OpenOptions::new();
                    read_only.read(true);
                    vec![read_only]
                }
                PickedPathAccess::Write => {
                    let mut write_only = OpenOptions::new();
                    write_only.write(true).truncate(true);
                    let mut read_write = OpenOptions::new();
                    read_write.read(true).write(true).truncate(true);
                    vec![write_only, read_write]
                }
            };
            for attempt in attempts {
                if let Ok(file) = app.fs().open(file_path.clone(), attempt) {
                    return Ok(file);
                }
            }
            Err(format!("打开文件失败: {primary_error}"))
        }
    }
}

fn is_uri_like_path(path: &str) -> bool {
    let lowered = path.to_ascii_lowercase();
    lowered.starts_with("content://")
        || lowered.starts_with("file://")
        || (lowered.contains("://") && !Path::new(path).exists())
}

fn decode_android_raw_content_path(source_path: &str) -> Option<PathBuf> {
    let lowered = source_path.to_ascii_lowercase();
    if !lowered.starts_with("content://") {
        return None;
    }
    // Common patterns:
    // .../document/raw%3A%2Fstorage%2F...
    // .../document/raw:/storage/...
    let marker = if source_path.contains("raw%3A") {
        "raw%3A"
    } else if source_path.contains("raw:") {
        "raw:"
    } else {
        return None;
    };
    let encoded = source_path.split(marker).nth(1)?;
    let encoded = encoded
        .split('&')
        .next()?
        .split('#')
        .next()?
        .trim_matches('/');
    let decoded = percent_encoding::percent_decode_str(encoded)
        .decode_utf8()
        .ok()?
        .into_owned();
    let decoded = decoded.trim_start_matches("raw:");
    let path = PathBuf::from(decoded);
    if path.is_absolute() {
        Some(path)
    } else {
        None
    }
}

fn guessed_picked_file_name(source_path: &str, preferred_extension: Option<&str>) -> String {
    let fallback = preferred_extension
        .map(|extension| format!("picked.{extension}"))
        .unwrap_or_else(|| "picked.bin".to_string());

    let candidate = source_path
        .rsplit(['/', '\\', ':'])
        .find(|segment| !segment.is_empty())
        .unwrap_or(fallback.as_str());

    let sanitized: String = candidate
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                ch
            } else {
                '_'
            }
        })
        .collect();

    if sanitized.is_empty() || sanitized == "." || sanitized == ".." {
        return fallback;
    }

    if let Some(extension) = preferred_extension {
        let has_extension = Path::new(&sanitized)
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| value.eq_ignore_ascii_case(extension));
        if !has_extension {
            return format!("{sanitized}.{extension}");
        }
    }

    sanitized
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn story_write_replaces_target_and_keeps_previous_backup() {
        let project_path =
            std::env::temp_dir().join(format!("mss-story-write-{}", unique_write_suffix()));
        fs::create_dir_all(&project_path).unwrap();
        let original = serde_json::json!({ "version": 1, "snippets": ["old"] });
        let updated = serde_json::json!({ "version": 1, "snippets": ["new"] });
        fs::write(
            project_path.join(STORY_FILE),
            serde_json::to_vec_pretty(&original).unwrap(),
        )
        .unwrap();

        write_project_json_with_backup(&project_path, STORY_FILE, "story.json.bak", &updated)
            .unwrap();

        assert_eq!(
            read_json_file(&project_path.join(STORY_FILE)).unwrap(),
            updated
        );
        assert_eq!(
            read_json_file(&project_path.join("story.json.bak")).unwrap(),
            original
        );
        assert!(!fs::read_dir(&project_path).unwrap().any(|entry| {
            entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .ends_with(".tmp")
        }));

        fs::remove_file(project_path.join(STORY_FILE)).unwrap();
        assert_eq!(
            read_project_json_or_backup(
                &project_path,
                STORY_FILE,
                "story.json.bak",
                default_story_json(),
            )
            .unwrap(),
            original
        );

        fs::remove_dir_all(project_path).unwrap();
    }

    #[test]
    fn validate_project_name_accepts_regular_names() {
        for name in ["My Story", "我的故事", "v1.2", ".hidden", "notes_draft-2"] {
            validate_project_name(name).unwrap();
        }
    }

    #[test]
    fn validate_project_name_rejects_path_aliases_and_windows_unsafe_names() {
        let rejected = [
            ".",
            "..",
            "foo.",
            "foo ",
            "CON",
            "con.txt",
            "NUL",
            "COM1",
            "LPT9",
            "a/b",
            "a\\b",
            "COM¹",
            "COM²",
            "COM³",
            "LPT¹",
            "LPT²",
            "LPT³",
            "COM¹.txt",
            "COM².txt",
            "COM³.txt",
            "LPT¹.txt",
            "LPT².txt",
            "LPT³.txt",
        ];
        for name in rejected {
            assert!(
                validate_project_name(name).is_err(),
                "project name {name:?} should be rejected"
            );
        }
    }

    #[test]
    fn validate_project_reference_keeps_legacy_names_addressable() {
        for name in ["foo.", "foo ", "CON"] {
            validate_project_reference(name).unwrap();
        }
        for name in [".", ".."] {
            assert!(
                validate_project_reference(name).is_err(),
                "path alias {name:?} must stay rejected"
            );
        }
    }

    #[test]
    fn validate_project_reference_rejects_windows_dot_space_aliases() {
        let rejected = [
            ". ", ".. ", " .", ". .", ".. .", ".  .", "...", "... ", "  ..",
        ];
        for name in rejected {
            assert!(
                validate_project_reference(name).is_err(),
                "dot/space alias {name:?} must be rejected"
            );
        }
    }

    #[test]
    fn atomic_copy_replaces_existing_file_and_preserves_target_on_error() {
        let dir = std::env::temp_dir().join(format!(
            "mss-atomic-copy-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("source.mp4");
        let dst = dir.join("target.mp4");
        fs::write(&src, b"new-video-bytes").unwrap();
        fs::write(&dst, b"original-video-bytes").unwrap();

        // Failing copy must leave original destination intact and clean up temp files.
        let missing = dir.join("does-not-exist.mp4");
        assert!(atomic_copy_to_local_destination(&missing, &dst).is_err());
        assert_eq!(fs::read(&dst).unwrap(), b"original-video-bytes");

        // Successful copy replaces destination completely.
        atomic_copy_to_local_destination(&src, &dst).unwrap();
        assert_eq!(fs::read(&dst).unwrap(), b"new-video-bytes");

        // Directory target must be rejected without touching its contents.
        let dir_target = dir.join("existing-dir.mp4");
        fs::create_dir_all(&dir_target).unwrap();
        let inner_file = dir_target.join("keep.txt");
        fs::write(&inner_file, b"keep-me").unwrap();
        assert!(atomic_copy_to_local_destination(&src, &dir_target).is_err());
        assert_eq!(fs::read(&inner_file).unwrap(), b"keep-me");

        // Long target filenames (near 255-byte NAME_MAX) must not fail temp file creation.
        let long_name = format!("{}.mp4", "a".repeat(230));
        let long_dst = dir.join(long_name);
        atomic_copy_to_local_destination(&src, &long_dst).unwrap();
        assert_eq!(fs::read(&long_dst).unwrap(), b"new-video-bytes");

        // No temporary sibling files remain.
        let remaining: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        assert!(!remaining.iter().any(|name| name.contains(".mss-tmp-")));
        assert!(!remaining.iter().any(|name| name.contains(".mss-bak-")));

        fs::remove_dir_all(&dir).unwrap();
    }
}
