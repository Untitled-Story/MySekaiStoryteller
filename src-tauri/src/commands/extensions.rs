use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{Cursor, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use zip::ZipArchive;

pub const CURRENT_EXTENSION_API_VERSION: u32 = 2;
pub const MINIMUM_EXTENSION_API_VERSION: u32 = 1;
pub const EXTENSIONS_CHANGED_EVENT: &str = "extensions-changed";
pub const EXTENSION_STORAGE_CHANGED_EVENT: &str = "extension-storage-changed";
pub const EXTENSION_HTTP_STREAM_EVENT: &str = "extension-http-stream";

const EXTENSIONS_DIR_NAME: &str = "extensions";
const REGISTRY_FILE_NAME: &str = "registry.json";
const STORAGE_DIR_NAME: &str = "storage";
const MANIFEST_FILE_NAME: &str = "manifest.json";
const DEFAULT_ENTRY_FILE: &str = "main.js";
const MAX_ARCHIVE_ENTRIES: usize = 512;
const MAX_ARCHIVE_FILE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
const MAX_SINGLE_FILE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_TOTAL_UNPACKED_BYTES: u64 = 128 * 1024 * 1024;
const MAX_STORAGE_BYTES: usize = 4 * 1024 * 1024;
const MAX_HTTP_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
const MAX_HTTP_STREAM_BYTES: usize = 64 * 1024 * 1024;

static TEMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(0);
static STORAGE_MUTEX: OnceLock<Mutex<()>> = OnceLock::new();

fn storage_lock() -> &'static Mutex<()> {
    STORAGE_MUTEX.get_or_init(|| Mutex::new(()))
}

fn next_temp_suffix() -> String {
    let seq = TEMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}-{seq}", std::process::id(), now_millis())
}

fn replace_file_atomically(temp: &Path, dest: &Path) -> Result<(), String> {
    match fs::rename(temp, dest) {
        Ok(()) => Ok(()),
        Err(first_error) => {
            #[cfg(windows)]
            {
                if dest.exists() {
                    let _ = fs::remove_file(dest);
                    if fs::rename(temp, dest).is_ok() {
                        return Ok(());
                    }
                }
            }
            let _ = fs::remove_file(temp);
            Err(first_error.to_string())
        }
    }
}

#[derive(Default)]
pub struct ExtensionHttpRequests {
    next_token: AtomicU64,
    in_flight: Mutex<HashMap<String, (u64, tauri::async_runtime::JoinHandle<()>)>>,
}

impl ExtensionHttpRequests {
    fn insert(&self, id: String, handle: tauri::async_runtime::JoinHandle<()>) -> u64 {
        let token = self.next_token.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut guard) = self.in_flight.lock() {
            if let Some((_, previous)) = guard.insert(id, (token, handle)) {
                previous.abort();
            }
        }
        token
    }

    fn remove(&self, id: &str, token: u64) {
        if let Ok(mut guard) = self.in_flight.lock() {
            if guard.get(id).is_some_and(|(stored, _)| *stored == token) {
                guard.remove(id);
            }
        }
    }

    fn abort(&self, id: &str) -> bool {
        if let Ok(mut guard) = self.in_flight.lock() {
            if let Some((_, handle)) = guard.remove(id) {
                handle.abort();
                return true;
            }
        }
        false
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ExtensionWindowTarget {
    Main,
    Editor,
    Player,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ExtensionRunAt {
    Boot,
    Ready,
    Idle,
}

fn default_match_targets() -> Vec<ExtensionWindowTarget> {
    vec![
        ExtensionWindowTarget::Main,
        ExtensionWindowTarget::Editor,
        ExtensionWindowTarget::Player,
    ]
}

fn default_run_at() -> ExtensionRunAt {
    ExtensionRunAt::Ready
}

fn default_entry() -> String {
    DEFAULT_ENTRY_FILE.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionManifest {
    pub id: String,
    pub version: String,
    pub api_version: u32,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub homepage: Option<String>,
    #[serde(rename = "match", default = "default_match_targets")]
    pub match_targets: Vec<ExtensionWindowTarget>,
    #[serde(default = "default_run_at")]
    pub run_at: ExtensionRunAt,
    #[serde(default)]
    pub require: Vec<String>,
    #[serde(default = "default_entry")]
    pub entry: String,
    #[serde(default)]
    pub files: BTreeMap<String, String>,
    #[serde(default)]
    pub contributes: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtensionRegistryRecord {
    id: String,
    enabled: bool,
    installed_at: u64,
    updated_at: u64,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    sha256: Option<String>,
    #[serde(default)]
    dev_path: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtensionRegistryFile {
    #[serde(default = "default_registry_version")]
    version: u32,
    #[serde(default)]
    extensions: BTreeMap<String, ExtensionRegistryRecord>,
}

fn default_registry_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledExtension {
    pub manifest: ExtensionManifest,
    pub enabled: bool,
    pub root_path: String,
    pub entry_path: String,
    pub installed_at: u64,
    pub updated_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    #[serde(default)]
    pub is_dev: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedExtensionPackage {
    pub manifest: ExtensionManifest,
    pub sha256: String,
    pub source: String,
    pub already_installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed_version: Option<String>,
    #[serde(default)]
    pub is_dev: bool,
}

struct ValidatedPackage {
    manifest: ExtensionManifest,
    package_sha256: String,
    files: Vec<(String, Vec<u8>)>,
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn extensions_root_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("无法获取应用数据目录: {error}"))?;
    let dir = base.join(EXTENSIONS_DIR_NAME);
    fs::create_dir_all(&dir).map_err(|error| format!("创建扩展目录失败: {error}"))?;
    Ok(dir)
}

fn registry_path(root: &Path) -> PathBuf {
    root.join(REGISTRY_FILE_NAME)
}

fn read_registry(root: &Path) -> Result<ExtensionRegistryFile, String> {
    let path = registry_path(root);
    if !path.exists() {
        return Ok(ExtensionRegistryFile {
            version: default_registry_version(),
            extensions: BTreeMap::new(),
        });
    }
    let raw = fs::read_to_string(&path).map_err(|error| format!("读取扩展注册表失败: {error}"))?;
    serde_json::from_str(&raw).map_err(|error| format!("解析扩展注册表失败: {error}"))
}

fn write_registry(root: &Path, registry: &ExtensionRegistryFile) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|error| format!("创建扩展目录失败: {error}"))?;
    let path = registry_path(root);
    let temp = root.join(format!("{REGISTRY_FILE_NAME}.{}.tmp", next_temp_suffix()));
    let content =
        serde_json::to_string_pretty(registry).map_err(|error| format!("序列化注册表失败: {error}"))?;
    fs::write(&temp, content).map_err(|error| format!("写入扩展注册表失败: {error}"))?;
    replace_file_atomically(&temp, &path)
        .map_err(|error| format!("替换扩展注册表失败: {error}"))
}

pub fn validate_extension_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 128 {
        return Err("扩展 ID 长度必须在 1 到 128 个字符之间".into());
    }
    let segments: Vec<&str> = id.split('.').collect();
    if segments.len() < 2 {
        return Err("扩展 ID 必须包含命名空间前缀，例如 acme.cool-ext".into());
    }
    for segment in segments {
        if segment.is_empty() {
            return Err(format!("扩展 ID 包含空段: {id}"));
        }
        let bytes = segment.as_bytes();
        if !bytes[0].is_ascii_lowercase() && !bytes[0].is_ascii_digit() {
            return Err(format!("扩展 ID 段必须以小写字母或数字开头: {id}"));
        }
        if !segment
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return Err(format!("扩展 ID 只能包含小写字母、数字、连字符和点: {id}"));
        }
    }
    Ok(())
}

fn validate_semver(version: &str) -> Result<(), String> {
    let core = version.split('+').next().unwrap_or(version);
    let core = core.split('-').next().unwrap_or(core);
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 || parts.iter().any(|part| part.is_empty() || part.parse::<u64>().is_err()) {
        return Err(format!("扩展版本号不是有效的 SemVer: {version}"));
    }
    Ok(())
}

fn normalize_relative_archive_path(raw: &str) -> Result<String, String> {
    let trimmed = raw.replace('\\', "/");
    if trimmed.is_empty() || trimmed.starts_with('/') {
        return Err(format!("扩展包包含非法路径: {raw}"));
    }
    let mut parts: Vec<String> = Vec::new();
    for component in Path::new(&trimmed).components() {
        match component {
            Component::Normal(segment) => {
                let text = segment
                    .to_str()
                    .ok_or_else(|| format!("扩展包路径包含非 UTF-8 字符: {raw}"))?;
                if text.is_empty() || text.contains(':') {
                    return Err(format!("扩展包包含非法路径段: {raw}"));
                }
                parts.push(text.to_string());
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("扩展包包含不安全的路径: {raw}"));
            }
        }
    }
    if parts.is_empty() {
        return Err(format!("扩展包包含空路径: {raw}"));
    }
    Ok(parts.join("/"))
}

fn validate_storage_scope(project_name: &str) -> Result<String, String> {
    if project_name.trim().is_empty() || project_name.len() > 255 {
        return Err("无效的项目名称".into());
    }
    if project_name.contains('/') || project_name.contains('\\') {
        return Err("项目名称包含非法路径字符".into());
    }
    let hash = format!("{:x}", Sha256::digest(project_name.as_bytes()));
    Ok(format!("project-{hash}.json"))
}

fn validate_manifest(manifest: &ExtensionManifest) -> Result<(), String> {
    validate_extension_id(&manifest.id)?;
    validate_semver(&manifest.version)?;
    if !(MINIMUM_EXTENSION_API_VERSION..=CURRENT_EXTENSION_API_VERSION).contains(&manifest.api_version) {
        return Err(format!(
            "扩展 {} 需要 apiVersion {}，当前宿主支持 {} 到 {}",
            manifest.id,
            manifest.api_version,
            MINIMUM_EXTENSION_API_VERSION,
            CURRENT_EXTENSION_API_VERSION
        ));
    }
    if manifest.match_targets.is_empty() {
        return Err("扩展 manifest.match 至少需要包含一个窗口目标".into());
    }
    normalize_relative_archive_path(&manifest.entry)?;
    for req in &manifest.require {
        let Some((dep_id, range)) = req.split_once('@') else {
            return Err(format!("无效的扩展依赖声明 (需为 id@range): {req}"));
        };
        validate_extension_id(dep_id)?;
        if range.trim().is_empty() {
            return Err(format!("扩展依赖缺少版本范围: {req}"));
        }
    }
    for (file_path, expected_hash) in &manifest.files {
        normalize_relative_archive_path(file_path)?;
        if expected_hash.len() != 64 || !expected_hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(format!("manifest.files 中 {file_path} 的 sha256 格式无效"));
        }
    }
    Ok(())
}

fn validate_mssx_package(path: &Path) -> Result<ValidatedPackage, String> {
    let file = File::open(path).map_err(|error| format!("打开扩展包失败: {error}"))?;
    let metadata = file
        .metadata()
        .map_err(|error| format!("读取扩展包元数据失败: {error}"))?;
    if metadata.len() > MAX_ARCHIVE_FILE_BYTES {
        return Err("扩展包文件大小超过上限".into());
    }
    let mut raw_archive_bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_ARCHIVE_FILE_BYTES + 1)
        .read_to_end(&mut raw_archive_bytes)
        .map_err(|error| format!("读取扩展包失败: {error}"))?;
    if raw_archive_bytes.len() as u64 > MAX_ARCHIVE_FILE_BYTES {
        return Err("扩展包文件大小超过上限".into());
    }
    let package_sha256 = format!("{:x}", Sha256::digest(&raw_archive_bytes));

    let mut archive = ZipArchive::new(Cursor::new(&raw_archive_bytes))
        .map_err(|_| "所选文件不是有效的 .mssx 压缩包".to_string())?;
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err("扩展包包含的文件过多".into());
    }

    let mut files: Vec<(String, Vec<u8>)> = Vec::new();
    let mut file_map: HashMap<String, usize> = HashMap::new();
    let mut total_bytes: u64 = 0;

    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|error| format!("读取扩展包条目失败: {error}"))?;
        if entry.is_dir() {
            continue;
        }
        let normalized = normalize_relative_archive_path(entry.name())?;
        let limit = if normalized == MANIFEST_FILE_NAME {
            MAX_MANIFEST_BYTES
        } else {
            MAX_SINGLE_FILE_BYTES
        };
        if entry.size() > limit {
            return Err(format!("扩展包中的 {normalized} 超过大小上限"));
        }
        let mut bytes = Vec::new();
        entry
            .take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("读取 {normalized} 失败: {error}"))?;
        if bytes.len() as u64 > limit {
            return Err(format!("扩展包中的 {normalized} 超过大小上限"));
        }
        total_bytes = total_bytes.saturating_add(bytes.len() as u64);
        if total_bytes > MAX_TOTAL_UNPACKED_BYTES {
            return Err("扩展包解压后总大小超过上限".into());
        }
        if file_map.contains_key(&normalized) {
            return Err(format!("扩展包包含重复文件: {normalized}"));
        }
        file_map.insert(normalized.clone(), files.len());
        files.push((normalized, bytes));
    }

    let manifest_index = file_map
        .get(MANIFEST_FILE_NAME)
        .copied()
        .ok_or_else(|| "扩展包缺少 manifest.json".to_string())?;
    let manifest: ExtensionManifest = serde_json::from_slice(&files[manifest_index].1)
        .map_err(|error| format!("扩展 manifest.json 无效: {error}"))?;
    validate_manifest(&manifest)?;

    let normalized_entry = normalize_relative_archive_path(&manifest.entry)?;
    if !file_map.contains_key(&normalized_entry) {
        return Err(format!("扩展包缺少入口文件: {normalized_entry}"));
    }

    for (declared_path, expected_hash) in &manifest.files {
        let normalized = normalize_relative_archive_path(declared_path)?;
        let Some(&idx) = file_map.get(&normalized) else {
            return Err(format!("manifest.files 声明的文件缺失: {normalized}"));
        };
        let actual_hash = format!("{:x}", Sha256::digest(&files[idx].1));
        if !actual_hash.eq_ignore_ascii_case(expected_hash) {
            return Err(format!("扩展文件 {normalized} 的 SHA-256 校验失败"));
        }
    }

    Ok(ValidatedPackage {
        manifest,
        package_sha256,
        files,
    })
}

fn read_installed_manifest(ext_dir: &Path) -> Result<ExtensionManifest, String> {
    let manifest_path = ext_dir.join(MANIFEST_FILE_NAME);
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|error| format!("读取已安装扩展 manifest 失败: {error}"))?;
    let manifest: ExtensionManifest =
        serde_json::from_str(&raw).map_err(|error| format!("解析已安装扩展 manifest 失败: {error}"))?;
    validate_manifest(&manifest)?;
    Ok(manifest)
}

fn resolve_extension_dir(root: &Path, record: &ExtensionRegistryRecord) -> PathBuf {
    match &record.dev_path {
        Some(dev_path) => PathBuf::from(dev_path),
        None => root.join(&record.id),
    }
}

fn validate_dev_directory(dir: &Path) -> Result<ExtensionManifest, String> {
    if !dir.is_dir() {
        return Err("所选路径不是有效的文件夹".into());
    }
    let manifest = read_installed_manifest(dir)?;
    let entry_rel = normalize_relative_archive_path(&manifest.entry)?;
    if !dir.join(&entry_rel).is_file() {
        return Err(format!("扩展目录缺少入口文件: {entry_rel}"));
    }
    Ok(manifest)
}

fn build_installed_extension(
    root: &Path,
    record: &ExtensionRegistryRecord,
) -> Result<InstalledExtension, String> {
    let ext_dir = resolve_extension_dir(root, record);
    let manifest = read_installed_manifest(&ext_dir)?;
    let entry_rel = normalize_relative_archive_path(&manifest.entry)?;
    let entry_path = ext_dir.join(&entry_rel);
    Ok(InstalledExtension {
        manifest,
        enabled: record.enabled,
        root_path: ext_dir.to_string_lossy().to_string(),
        entry_path: entry_path.to_string_lossy().to_string(),
        installed_at: record.installed_at,
        updated_at: record.updated_at,
        source: record.source.clone(),
        sha256: record.sha256.clone(),
        is_dev: record.dev_path.is_some(),
    })
}

fn install_package_into_root(
    root: &Path,
    source_path: &Path,
    expected_sha256: Option<&str>,
) -> Result<InstalledExtension, String> {
    let validated = validate_mssx_package(source_path)?;
    if let Some(expected) = expected_sha256.map(str::trim).filter(|s| !s.is_empty()) {
        if !validated.package_sha256.eq_ignore_ascii_case(expected) {
            return Err("扩展包内容在校验后发生变化，请重新选择安装包".into());
        }
    }
    let id = validated.manifest.id.clone();

    let staging_dir = root.join(format!(".staging-{}-{}", id, next_temp_suffix()));
    fs::create_dir_all(&staging_dir).map_err(|error| format!("创建临时安装目录失败: {error}"))?;

    let write_result: Result<(), String> = (|| {
        for (rel_path, bytes) in &validated.files {
            let dest = staging_dir.join(rel_path);
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)
                    .map_err(|error| format!("创建扩展子目录失败: {error}"))?;
            }
            fs::write(&dest, bytes)
                .map_err(|error| format!("写入扩展文件 {rel_path} 失败: {error}"))?;
        }
        Ok(())
    })();

    if let Err(error) = write_result {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(error);
    }

    let final_dir = root.join(&id);
    let backup_dir = root.join(format!(".backup-{}-{}", id, next_temp_suffix()));
    let had_existing = final_dir.exists();
    if had_existing {
        if let Err(error) = fs::rename(&final_dir, &backup_dir) {
            let _ = fs::remove_dir_all(&staging_dir);
            return Err(format!("备份旧版扩展失败: {error}"));
        }
    }

    if let Err(error) = fs::rename(&staging_dir, &final_dir) {
        let _ = fs::remove_dir_all(&staging_dir);
        if had_existing {
            let _ = fs::rename(&backup_dir, &final_dir);
        }
        return Err(format!("安装扩展目录失败: {error}"));
    }

    let registry_result: Result<ExtensionRegistryRecord, String> = (|| {
        let mut registry = read_registry(root)?;
        let now = now_millis();
        let existing = registry.extensions.get(&id).cloned();
        let record = ExtensionRegistryRecord {
            id: id.clone(),
            enabled: existing.as_ref().map(|r| r.enabled).unwrap_or(true),
            installed_at: existing.as_ref().map(|r| r.installed_at).unwrap_or(now),
            updated_at: now,
            source: Some(source_path.to_string_lossy().to_string()),
            sha256: Some(validated.package_sha256),
            dev_path: None,
        };
        registry.extensions.insert(id.clone(), record.clone());
        write_registry(root, &registry)?;
        Ok(record)
    })();

    let record = match registry_result {
        Ok(record) => {
            if had_existing {
                let _ = fs::remove_dir_all(&backup_dir);
            }
            record
        }
        Err(error) => {
            let _ = fs::remove_dir_all(&final_dir);
            if had_existing {
                let _ = fs::rename(&backup_dir, &final_dir);
            }
            return Err(error);
        }
    };

    build_installed_extension(root, &record)
}

fn install_dev_dir_into_root(root: &Path, folder_path: &Path) -> Result<InstalledExtension, String> {
    let canonical = fs::canonicalize(folder_path)
        .map_err(|error| format!("无法解析扩展文件夹路径: {error}"))?;
    let manifest = validate_dev_directory(&canonical)?;
    let id = manifest.id.clone();

    let mut registry = read_registry(root)?;
    let now = now_millis();
    let existing = registry.extensions.get(&id).cloned();
    let path_string = canonical.to_string_lossy().to_string();
    let record = ExtensionRegistryRecord {
        id: id.clone(),
        enabled: existing.as_ref().map(|r| r.enabled).unwrap_or(true),
        installed_at: existing.as_ref().map(|r| r.installed_at).unwrap_or(now),
        updated_at: now,
        source: Some(path_string.clone()),
        sha256: None,
        dev_path: Some(path_string),
    };
    registry.extensions.insert(id, record.clone());
    write_registry(root, &registry)?;

    build_installed_extension(root, &record)
}

fn list_extensions_from_root(root: &Path) -> Result<Vec<InstalledExtension>, String> {
    let registry = read_registry(root)?;
    let mut items = Vec::new();
    for record in registry.extensions.values() {
        match build_installed_extension(root, record) {
            Ok(item) => items.push(item),
            Err(error) => {
                log::warn!(
                    target: "backend::extensions",
                    "skip broken extension id={} error={error}",
                    record.id
                );
            }
        }
    }
    Ok(items)
}

fn set_enabled_in_root(
    root: &Path,
    extension_id: &str,
    enabled: bool,
) -> Result<Option<InstalledExtension>, String> {
    validate_extension_id(extension_id)?;
    let mut registry = read_registry(root)?;
    let record = registry
        .extensions
        .get_mut(extension_id)
        .ok_or_else(|| format!("扩展未安装: {extension_id}"))?;
    record.enabled = enabled;
    record.updated_at = now_millis();
    let updated = record.clone();

    if enabled {
        // Validate manifest and entry file before persisting enabled = true.
        let installed = build_installed_extension(root, &updated)?;
        if !Path::new(&installed.entry_path).is_file() {
            return Err(format!("扩展缺少入口文件: {}", installed.manifest.entry));
        }
        write_registry(root, &registry)?;
        return Ok(Some(installed));
    }

    write_registry(root, &registry)?;
    match build_installed_extension(root, &updated) {
        Ok(installed) => Ok(Some(installed)),
        Err(error) => {
            log::warn!(
                target: "backend::extensions",
                "disabled extension with unreadable manifest id={} error={error}",
                extension_id
            );
            Ok(None)
        }
    }
}

fn uninstall_from_root(root: &Path, extension_id: &str) -> Result<(), String> {
    validate_extension_id(extension_id)?;
    let mut registry = read_registry(root)?;
    let Some(removed) = registry.extensions.remove(extension_id) else {
        return Err(format!("扩展未安装: {extension_id}"));
    };
    write_registry(root, &registry)?;
    // Never delete a developer's external source directory when uninstalling a dev extension.
    if removed.dev_path.is_none() {
        let ext_dir = root.join(extension_id);
        if ext_dir.exists() {
            fs::remove_dir_all(&ext_dir).map_err(|error| format!("删除扩展目录失败: {error}"))?;
        }
    }
    Ok(())
}

fn storage_file_path(
    root: &Path,
    extension_id: &str,
    project_name: Option<&str>,
) -> Result<PathBuf, String> {
    validate_extension_id(extension_id)?;
    let dir = root.join(STORAGE_DIR_NAME).join(extension_id);
    fs::create_dir_all(&dir).map_err(|error| format!("创建扩展存储目录失败: {error}"))?;
    let file_name = match project_name {
        Some(project) => validate_storage_scope(project)?,
        None => "global.json".to_string(),
    };
    Ok(dir.join(file_name))
}

fn read_storage_unlocked(
    root: &Path,
    extension_id: &str,
    project_name: Option<&str>,
) -> Result<Map<String, Value>, String> {
    let path = storage_file_path(root, extension_id, project_name)?;
    if !path.exists() {
        return Ok(Map::new());
    }
    let raw = fs::read_to_string(&path).map_err(|error| format!("读取扩展存储失败: {error}"))?;
    let value: Value =
        serde_json::from_str(&raw).map_err(|error| format!("解析扩展存储失败: {error}"))?;
    Ok(value.as_object().cloned().unwrap_or_default())
}

fn write_storage_unlocked(
    root: &Path,
    extension_id: &str,
    data: &Map<String, Value>,
    project_name: Option<&str>,
) -> Result<(), String> {
    let serialized =
        serde_json::to_string_pretty(data).map_err(|error| format!("序列化扩展存储失败: {error}"))?;
    if serialized.len() > MAX_STORAGE_BYTES {
        return Err("扩展存储数据超过 4MB 上限".into());
    }
    let path = storage_file_path(root, extension_id, project_name)?;
    let temp = path.with_extension(format!("json.{}.tmp", next_temp_suffix()));
    fs::write(&temp, serialized).map_err(|error| format!("写入扩展存储失败: {error}"))?;
    replace_file_atomically(&temp, &path)
        .map_err(|error| format!("替换扩展存储失败: {error}"))
}

fn read_storage_from_root(
    root: &Path,
    extension_id: &str,
    project_name: Option<&str>,
) -> Result<Map<String, Value>, String> {
    let _guard = storage_lock()
        .lock()
        .map_err(|_| "获取扩展存储锁失败".to_string())?;
    read_storage_unlocked(root, extension_id, project_name)
}

fn write_storage_in_root(
    root: &Path,
    extension_id: &str,
    data: &Map<String, Value>,
    project_name: Option<&str>,
) -> Result<(), String> {
    let _guard = storage_lock()
        .lock()
        .map_err(|_| "获取扩展存储锁失败".to_string())?;
    write_storage_unlocked(root, extension_id, data, project_name)
}

fn patch_storage_in_root(
    root: &Path,
    extension_id: &str,
    updates: &Map<String, Value>,
    deletes: &[String],
    project_name: Option<&str>,
) -> Result<Map<String, Value>, String> {
    let _guard = storage_lock()
        .lock()
        .map_err(|_| "获取扩展存储锁失败".to_string())?;
    let mut data = read_storage_unlocked(root, extension_id, project_name)?;
    for key in deletes {
        data.remove(key);
    }
    for (key, value) in updates {
        data.insert(key.clone(), value.clone());
    }
    write_storage_unlocked(root, extension_id, &data, project_name)?;
    Ok(data)
}

#[tauri::command]
pub fn inspect_extension_package(
    app: AppHandle,
    source_path: String,
) -> Result<InspectedExtensionPackage, String> {
    let root = extensions_root_dir(&app)?;
    let source = PathBuf::from(&source_path);
    let validated = validate_mssx_package(&source)?;
    let registry = read_registry(&root)?;
    let existing = registry.extensions.get(&validated.manifest.id);
    let installed_version = existing.and_then(|record| {
        read_installed_manifest(&resolve_extension_dir(&root, record))
            .ok()
            .map(|manifest| manifest.version)
    });

    Ok(InspectedExtensionPackage {
        manifest: validated.manifest,
        sha256: validated.package_sha256,
        source: source_path,
        already_installed: existing.is_some(),
        installed_version,
        is_dev: false,
    })
}

#[tauri::command]
pub fn inspect_extension_directory(
    app: AppHandle,
    folder_path: String,
) -> Result<InspectedExtensionPackage, String> {
    let root = extensions_root_dir(&app)?;
    let canonical = fs::canonicalize(&folder_path)
        .map_err(|error| format!("无法解析扩展文件夹路径: {error}"))?;
    let manifest = validate_dev_directory(&canonical)?;
    let registry = read_registry(&root)?;
    let existing = registry.extensions.get(&manifest.id);
    let installed_version = existing.and_then(|record| {
        read_installed_manifest(&resolve_extension_dir(&root, record))
            .ok()
            .map(|m| m.version)
    });

    Ok(InspectedExtensionPackage {
        manifest,
        sha256: String::new(),
        source: canonical.to_string_lossy().to_string(),
        already_installed: existing.is_some(),
        installed_version,
        is_dev: true,
    })
}

#[tauri::command]
pub fn install_dev_extension(
    app: AppHandle,
    folder_path: String,
) -> Result<InstalledExtension, String> {
    let root = extensions_root_dir(&app)?;
    let installed = install_dev_dir_into_root(&root, Path::new(&folder_path))?;
    let _ = app.emit(EXTENSIONS_CHANGED_EVENT, ());
    log::info!(
        target: "backend::extensions",
        "extension.dev_installed id={} path={}",
        installed.manifest.id,
        installed.root_path
    );
    Ok(installed)
}

#[tauri::command]
pub fn reload_extensions(app: AppHandle) -> Result<(), String> {
    let root = extensions_root_dir(&app)?;
    let mut registry = read_registry(&root)?;
    let now = now_millis();
    let mut touched = false;
    for record in registry.extensions.values_mut() {
        if record.dev_path.is_some() {
            record.updated_at = now;
            touched = true;
        }
    }
    if touched {
        write_registry(&root, &registry)?;
    }
    let _ = app.emit(EXTENSIONS_CHANGED_EVENT, ());
    Ok(())
}

#[tauri::command]
pub fn install_extension_package(
    app: AppHandle,
    source_path: String,
    expected_sha256: Option<String>,
) -> Result<InstalledExtension, String> {
    let root = extensions_root_dir(&app)?;
    let installed =
        install_package_into_root(&root, Path::new(&source_path), expected_sha256.as_deref())?;
    let _ = app.emit(EXTENSIONS_CHANGED_EVENT, ());
    log::info!(
        target: "backend::extensions",
        "extension.installed id={} version={}",
        installed.manifest.id,
        installed.manifest.version
    );
    Ok(installed)
}

#[tauri::command]
pub fn list_extensions(app: AppHandle) -> Result<Vec<InstalledExtension>, String> {
    let root = extensions_root_dir(&app)?;
    list_extensions_from_root(&root)
}

#[tauri::command]
pub fn set_extension_enabled(
    app: AppHandle,
    extension_id: String,
    enabled: bool,
) -> Result<Option<InstalledExtension>, String> {
    let root = extensions_root_dir(&app)?;
    let updated = set_enabled_in_root(&root, &extension_id, enabled)?;
    let _ = app.emit(EXTENSIONS_CHANGED_EVENT, ());
    log::info!(
        target: "backend::extensions",
        "extension.toggled id={} enabled={}",
        extension_id,
        enabled
    );
    Ok(updated)
}

#[tauri::command]
pub fn uninstall_extension(app: AppHandle, extension_id: String) -> Result<(), String> {
    let root = extensions_root_dir(&app)?;
    uninstall_from_root(&root, &extension_id)?;
    let _ = app.emit(EXTENSIONS_CHANGED_EVENT, ());
    log::info!(
        target: "backend::extensions",
        "extension.uninstalled id={}",
        extension_id
    );
    Ok(())
}

#[tauri::command]
pub fn get_extension_storage(
    app: AppHandle,
    extension_id: String,
    project_name: Option<String>,
) -> Result<Map<String, Value>, String> {
    let root = extensions_root_dir(&app)?;
    read_storage_from_root(&root, &extension_id, project_name.as_deref())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExtensionStorageChangedPayload {
    extension_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    project_name: Option<String>,
}

#[tauri::command]
pub fn set_extension_storage(
    app: AppHandle,
    extension_id: String,
    data: Map<String, Value>,
    project_name: Option<String>,
) -> Result<(), String> {
    let root = extensions_root_dir(&app)?;
    write_storage_in_root(&root, &extension_id, &data, project_name.as_deref())?;
    let _ = app.emit(
        EXTENSION_STORAGE_CHANGED_EVENT,
        ExtensionStorageChangedPayload {
            extension_id,
            project_name,
        },
    );
    Ok(())
}

#[tauri::command]
pub fn patch_extension_storage(
    app: AppHandle,
    extension_id: String,
    updates: Map<String, Value>,
    deletes: Vec<String>,
    project_name: Option<String>,
) -> Result<Map<String, Value>, String> {
    let root = extensions_root_dir(&app)?;
    let updated =
        patch_storage_in_root(&root, &extension_id, &updates, &deletes, project_name.as_deref())?;
    let _ = app.emit(
        EXTENSION_STORAGE_CHANGED_EVENT,
        ExtensionStorageChangedPayload {
            extension_id,
            project_name,
        },
    );
    Ok(updated)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionHttpRequest {
    pub url: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub body_base64: Option<String>,
    #[serde(default)]
    pub response_type: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub request_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionHttpResponse {
    pub status: u16,
    pub ok: bool,
    pub headers: HashMap<String, String>,
    pub body: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body_base64: Option<String>,
}

const DEFAULT_HTTP_TIMEOUT_MS: u64 = 120_000;
const MAX_HTTP_TIMEOUT_MS: u64 = 300_000;

fn decode_utf8_stream_chunk(pending: &mut Vec<u8>, incoming: &[u8]) -> String {
    pending.extend_from_slice(incoming);
    let mut output = String::new();
    loop {
        match std::str::from_utf8(pending) {
            Ok(valid) => {
                output.push_str(valid);
                pending.clear();
                break;
            }
            Err(error) => {
                let valid_up_to = error.valid_up_to();
                if valid_up_to > 0 {
                    if let Ok(prefix) = std::str::from_utf8(&pending[..valid_up_to]) {
                        output.push_str(prefix);
                    }
                }
                if let Some(invalid_len) = error.error_len() {
                    output.push('\u{FFFD}');
                    pending.drain(..valid_up_to + invalid_len);
                } else {
                    pending.drain(..valid_up_to);
                    break;
                }
            }
        }
    }
    output
}

#[tauri::command]
pub fn abort_extension_http_request(
    state: tauri::State<'_, ExtensionHttpRequests>,
    request_id: String,
) -> Result<(), String> {
    let trimmed = request_id.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err("无效的 requestId".into());
    }
    state.abort(trimmed);
    Ok(())
}

#[tauri::command]
pub async fn extension_http_fetch(
    state: tauri::State<'_, ExtensionHttpRequests>,
    request: ExtensionHttpRequest,
) -> Result<ExtensionHttpResponse, String> {
    let url = request.url.trim().to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("仅支持 http:// 或 https:// 请求地址".into());
    }
    if request
        .response_type
        .as_deref()
        .is_some_and(|value| value != "text" && value != "bytes")
    {
        return Err("responseType 仅支持 text 或 bytes".into());
    }
    if request.body.is_some() && request.body_base64.is_some() {
        return Err("body 与 bodyBase64 不能同时提供".into());
    }

    let method_str = request
        .method
        .as_deref()
        .unwrap_or("GET")
        .trim()
        .to_ascii_uppercase();
    let method = reqwest::Method::from_bytes(method_str.as_bytes())
        .map_err(|_| format!("不支持的 HTTP 方法: {method_str}"))?;

    let timeout_ms = request
        .timeout_ms
        .unwrap_or(DEFAULT_HTTP_TIMEOUT_MS)
        .clamp(1_000, MAX_HTTP_TIMEOUT_MS);

    let request_id = match request.request_id {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed.len() > 128 {
                return Err("无效的 requestId".into());
            }
            Some(trimmed.to_string())
        }
        None => None,
    };
    let headers_map = request.headers;
    let body_opt = request.body;
    let body_base64 = request.body_base64;
    let response_type = request.response_type;

    let (tx, mut rx) = tauri::async_runtime::channel::<Result<ExtensionHttpResponse, String>>(1);
    let handle = tauri::async_runtime::spawn(async move {
        let result = async move {
            let client = crate::http::client_builder()
                .timeout(Duration::from_millis(timeout_ms))
                .build()
                .map_err(|error| format!("初始化 HTTP 客户端失败: {error}"))?;

            let mut builder = client.request(method, &url);
            for (key, value) in &headers_map {
                builder = builder.header(key.as_str(), value.as_str());
            }
            if let Some(encoded) = body_base64 {
                use base64::Engine;
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(encoded)
                    .map_err(|_| "无效的 Base64 请求正文".to_string())?;
                builder = builder.body(bytes);
            } else if let Some(body) = body_opt {
                builder = builder.body(body);
            }

            let mut response = builder
                .send()
                .await
                .map_err(|error| format!("网络请求失败: {error}"))?;

            let status = response.status().as_u16();
            let ok = response.status().is_success();
            let mut headers = HashMap::new();
            for (key, value) in response.headers() {
                if let Ok(text) = value.to_str() {
                    headers.insert(key.as_str().to_ascii_lowercase(), text.to_string());
                }
            }

            let mut bytes = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|error| format!("读取响应正文失败: {error}"))?
            {
                if bytes.len().saturating_add(chunk.len()) > MAX_HTTP_RESPONSE_BYTES {
                    return Err("响应正文超过 16MB 上限".into());
                }
                bytes.extend_from_slice(&chunk);
            }
            let body = String::from_utf8_lossy(&bytes).into_owned();

            Ok(ExtensionHttpResponse {
                status,
                ok,
                headers,
                body,
                body_base64: if response_type.as_deref() == Some("bytes") {
                    use base64::Engine;
                    Some(base64::engine::general_purpose::STANDARD.encode(bytes))
                } else {
                    None
                },
            })
        }
        .await;
        let _ = tx.send(result).await;
    });

    let request_token = request_id
        .as_ref()
        .map(|id| state.insert(id.clone(), handle));

    let result = match rx.recv().await {
        Some(res) => res,
        None => Err("请求已取消".into()),
    };

    if let (Some(id), Some(token)) = (request_id.as_deref(), request_token) {
        state.remove(id, token);
    }

    result
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExtensionHttpStreamEventPayload {
    stream_id: String,
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ok: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    headers: Option<HashMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    chunk: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    chunk_base64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[tauri::command]
pub async fn extension_http_fetch_stream(
    app: AppHandle,
    state: tauri::State<'_, ExtensionHttpRequests>,
    stream_id: String,
    request: ExtensionHttpRequest,
) -> Result<(), String> {
    let url = request.url.trim().to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("仅支持 http:// 或 https:// 请求地址".into());
    }
    if stream_id.trim().is_empty() || stream_id.len() > 128 {
        return Err("无效的 streamId".into());
    }
    if request
        .response_type
        .as_deref()
        .is_some_and(|value| value != "text" && value != "bytes")
    {
        return Err("responseType 仅支持 text 或 bytes".into());
    }
    if request.body.is_some() && request.body_base64.is_some() {
        return Err("body 与 bodyBase64 不能同时提供".into());
    }

    let method_str = request
        .method
        .as_deref()
        .unwrap_or("GET")
        .trim()
        .to_ascii_uppercase();
    let method = reqwest::Method::from_bytes(method_str.as_bytes())
        .map_err(|_| format!("不支持的 HTTP 方法: {method_str}"))?;

    let timeout_ms = request
        .timeout_ms
        .unwrap_or(DEFAULT_HTTP_TIMEOUT_MS)
        .clamp(1_000, MAX_HTTP_TIMEOUT_MS);

    let headers_map = request.headers;
    let body_opt = request.body;
    let body_base64 = request.body_base64;
    let response_type = request.response_type;
    let stream_id_for_task = stream_id.clone();
    let app_for_task = app.clone();

    let (tx, mut rx) = tauri::async_runtime::channel::<Result<(), String>>(1);
    let handle = tauri::async_runtime::spawn(async move {
        let result = async move {
            let client = crate::http::client_builder()
                .timeout(Duration::from_millis(timeout_ms))
                .build()
                .map_err(|error| format!("初始化 HTTP 客户端失败: {error}"))?;

            let mut builder = client.request(method, &url);
            for (key, value) in &headers_map {
                builder = builder.header(key.as_str(), value.as_str());
            }
            if let Some(encoded) = body_base64 {
                use base64::Engine;
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(encoded)
                    .map_err(|_| "无效的 Base64 请求正文".to_string())?;
                builder = builder.body(bytes);
            } else if let Some(body) = body_opt {
                builder = builder.body(body);
            }

            let mut response = builder
                .send()
                .await
                .map_err(|error| format!("网络请求失败: {error}"))?;

            let status = response.status().as_u16();
            let ok = response.status().is_success();
            let mut headers = HashMap::new();
            for (key, value) in response.headers() {
                if let Ok(text) = value.to_str() {
                    headers.insert(key.as_str().to_ascii_lowercase(), text.to_string());
                }
            }

            let _ = app_for_task.emit(
                EXTENSION_HTTP_STREAM_EVENT,
                ExtensionHttpStreamEventPayload {
                    stream_id: stream_id_for_task.clone(),
                    kind: "headers",
                    status: Some(status),
                    ok: Some(ok),
                    headers: Some(headers),
                    chunk: None,
                    chunk_base64: None,
                    error: None,
                },
            );

            let mut pending_utf8: Vec<u8> = Vec::new();
            let mut total_bytes: usize = 0;
            loop {
                match response.chunk().await {
                    Ok(Some(bytes)) => {
                        total_bytes = total_bytes.saturating_add(bytes.len());
                        if total_bytes > MAX_HTTP_STREAM_BYTES {
                            let message = "流式响应超过 64MB 上限".to_string();
                            let _ = app_for_task.emit(EXTENSION_HTTP_STREAM_EVENT, ExtensionHttpStreamEventPayload {
                                stream_id: stream_id_for_task.clone(), kind: "error", status: None, ok: None,
                                headers: None, chunk: None, chunk_base64: None, error: Some(message.clone()),
                            });
                            return Err(message);
                        }
                        if response_type.as_deref() == Some("bytes") {
                            use base64::Engine;
                            let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
                            let _ = app_for_task.emit(EXTENSION_HTTP_STREAM_EVENT, ExtensionHttpStreamEventPayload {
                                stream_id: stream_id_for_task.clone(), kind: "chunk", status: None, ok: None,
                                headers: None, chunk: None, chunk_base64: Some(encoded), error: None,
                            });
                            continue;
                        }
                        let text = decode_utf8_stream_chunk(&mut pending_utf8, &bytes);
                        if !text.is_empty() {
                            let _ = app_for_task.emit(
                                EXTENSION_HTTP_STREAM_EVENT,
                                ExtensionHttpStreamEventPayload {
                                    stream_id: stream_id_for_task.clone(),
                                    kind: "chunk",
                                    status: None,
                                    ok: None,
                                    headers: None,
                                    chunk: Some(text),
                                    chunk_base64: None,
                                    error: None,
                                },
                            );
                        }
                    }
                    Ok(None) => {
                        if !pending_utf8.is_empty() {
                            let trailing = String::from_utf8_lossy(&pending_utf8).into_owned();
                            pending_utf8.clear();
                            if !trailing.is_empty() {
                                let _ = app_for_task.emit(
                                    EXTENSION_HTTP_STREAM_EVENT,
                                    ExtensionHttpStreamEventPayload {
                                        stream_id: stream_id_for_task.clone(),
                                        kind: "chunk",
                                        status: None,
                                        ok: None,
                                        headers: None,
                                        chunk: Some(trailing),
                                        chunk_base64: None,
                                        error: None,
                                    },
                                );
                            }
                        }
                        let _ = app_for_task.emit(
                            EXTENSION_HTTP_STREAM_EVENT,
                            ExtensionHttpStreamEventPayload {
                                stream_id: stream_id_for_task,
                                kind: "done",
                                status: None,
                                ok: None,
                                headers: None,
                                chunk: None,
                                chunk_base64: None,
                                error: None,
                            },
                        );
                        return Ok(());
                    }
                    Err(error) => {
                        let message = format!("流式读取响应失败: {error}");
                        let _ = app_for_task.emit(
                            EXTENSION_HTTP_STREAM_EVENT,
                            ExtensionHttpStreamEventPayload {
                                stream_id: stream_id_for_task,
                                kind: "error",
                                status: None,
                                ok: None,
                                headers: None,
                                chunk: None,
                                chunk_base64: None,
                                error: Some(message.clone()),
                            },
                        );
                        return Err(message);
                    }
                }
            }
        }
        .await;
        let _ = tx.send(result).await;
    });

    let stream_token = state.insert(stream_id.clone(), handle);
    let result = match rx.recv().await {
        Some(res) => res,
        None => Err("请求已取消".into()),
    };
    state.remove(&stream_id, stream_token);
    result
}

const MAX_IMPORT_BYTES: usize = 64 * 1024 * 1024;

#[tauri::command]
pub fn import_project_asset_bytes(
    app: AppHandle,
    project_name: String,
    asset_kind: crate::commands::project::assets::ProjectAssetKind,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<crate::commands::project::assets::ProjectAssetMutationResult, String> {
    if bytes.is_empty() {
        return Err("导入的资源内容为空".into());
    }
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err("导入的资源大小超过 64MB 上限".into());
    }
    let normalized = normalize_relative_archive_path(&file_name)?;
    if normalized.contains('/') {
        return Err("文件名不能包含目录分隔符".into());
    }

    let temp_dir = std::env::temp_dir().join(format!(
        "mss-ext-import-{}-{}",
        std::process::id(),
        now_millis()
    ));
    fs::create_dir_all(&temp_dir).map_err(|error| format!("创建临时目录失败: {error}"))?;
    let temp_file = temp_dir.join(&normalized);
    if let Err(error) = fs::write(&temp_file, &bytes) {
        let _ = fs::remove_dir_all(&temp_dir);
        return Err(format!("写入临时资源文件失败: {error}"));
    }

    let result = crate::commands::project::assets::import_project_asset(
        app,
        project_name,
        asset_kind,
        temp_file.to_string_lossy().to_string(),
    );
    let _ = fs::remove_dir_all(&temp_dir);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    fn make_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mss-ext-test-{}-{}-{}",
            label,
            std::process::id(),
            now_millis()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn write_mssx(path: &Path, entries: &[(&str, &[u8])]) {
        let mut writer = ZipWriter::new(File::create(path).expect("create mssx"));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        for (name, bytes) in entries {
            writer.start_file(*name, options).expect("start entry");
            writer.write_all(bytes).expect("write entry");
        }
        writer.finish().expect("finish mssx");
    }

    fn sample_manifest(version: &str, api_version: u32, main_js: &[u8]) -> String {
        let hash = format!("{:x}", Sha256::digest(main_js));
        format!(
            r#"{{
              "id": "acme.demo",
              "version": "{version}",
              "apiVersion": {api_version},
              "name": "Demo Extension",
              "author": "Acme",
              "match": ["editor", "player"],
              "runAt": "ready",
              "entry": "main.js",
              "files": {{ "main.js": "{hash}" }}
            }}"#
        )
    }

    #[test]
    fn install_toggle_update_and_uninstall_lifecycle() {
        let dir = make_temp_dir("lifecycle");
        let root = dir.join("extensions");
        fs::create_dir_all(&root).expect("create root");

        let pkg_v1 = dir.join("demo-v1.mssx");
        let main_v1 = b"export default function activate() {}";
        write_mssx(
            &pkg_v1,
            &[
                ("manifest.json", sample_manifest("1.0.0", 1, main_v1).as_bytes()),
                ("main.js", main_v1),
            ],
        );

        let installed = install_package_into_root(&root, &pkg_v1, None).expect("install v1");
        assert_eq!(installed.manifest.id, "acme.demo");
        assert_eq!(installed.manifest.version, "1.0.0");
        assert!(installed.enabled);

        let disabled = set_enabled_in_root(&root, "acme.demo", false)
            .expect("disable")
            .expect("disabled extension");
        assert!(!disabled.enabled);

        let pkg_v2 = dir.join("demo-v2.mssx");
        let main_v2 = b"export default function activate() { return () => {} }";
        write_mssx(
            &pkg_v2,
            &[
                ("manifest.json", sample_manifest("1.1.0", 1, main_v2).as_bytes()),
                ("main.js", main_v2),
            ],
        );
        // Rejects mismatched expected_sha256
        assert!(install_package_into_root(&root, &pkg_v2, Some("0".repeat(64).as_str())).is_err());

        let updated = install_package_into_root(&root, &pkg_v2, None).expect("update v2");
        assert_eq!(updated.manifest.version, "1.1.0");
        // Preserves disabled state across update.
        assert!(!updated.enabled);

        let listed = list_extensions_from_root(&root).expect("list");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].manifest.version, "1.1.0");

        uninstall_from_root(&root, "acme.demo").expect("uninstall");
        assert!(list_extensions_from_root(&root).expect("list empty").is_empty());
        assert!(!root.join("acme.demo").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_invalid_packages() {
        let dir = make_temp_dir("invalid");

        // API v1 remains compatible, while v2 is accepted for new extensions.
        let main_js = b"export default () => {}";
        for api_version in [1, 2] {
            let path = dir.join(format!("api-{api_version}.mssx"));
            write_mssx(
                &path,
                &[
                    ("manifest.json", sample_manifest("1.0.0", api_version, main_js).as_bytes()),
                    ("main.js", main_js),
                ],
            );
            assert!(validate_mssx_package(&path).is_ok());
        }

        // Unsupported apiVersion
        let bad_api = dir.join("bad-api.mssx");
        let main_js = b"export default () => {}";
        write_mssx(
            &bad_api,
            &[
                ("manifest.json", sample_manifest("1.0.0", 99, main_js).as_bytes()),
                ("main.js", main_js),
            ],
        );
        assert!(validate_mssx_package(&bad_api).is_err());

        // Tampered sha256
        let tampered = dir.join("tampered.mssx");
        write_mssx(
            &tampered,
            &[
                ("manifest.json", sample_manifest("1.0.0", 1, b"original").as_bytes()),
                ("main.js", b"tampered"),
            ],
        );
        assert!(validate_mssx_package(&tampered).is_err());

        // Path traversal inside zip
        let traversal = dir.join("traversal.mssx");
        write_mssx(
            &traversal,
            &[
                ("manifest.json", sample_manifest("1.0.0", 1, main_js).as_bytes()),
                ("../escape.js", main_js),
            ],
        );
        assert!(validate_mssx_package(&traversal).is_err());

        // Missing entry
        let missing_entry = dir.join("missing-entry.mssx");
        write_mssx(
            &missing_entry,
            &[(
                "manifest.json",
                br#"{"id":"acme.no-entry","version":"1.0.0","apiVersion":1,"entry":"main.js"}"#,
            )],
        );
        assert!(validate_mssx_package(&missing_entry).is_err());

        // Bad extension ID
        assert!(validate_extension_id("../bad").is_err());
        assert!(validate_extension_id("singleword").is_err());
        assert!(validate_extension_id("acme.valid-ext").is_ok());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn storage_roundtrip_global_and_project_scoped() {
        let dir = make_temp_dir("storage");
        let root = dir.join("extensions");
        fs::create_dir_all(&root).expect("create root");

        let mut global_data = Map::new();
        global_data.insert("theme".into(), Value::String("neon".into()));
        write_storage_in_root(&root, "acme.demo", &global_data, None).expect("write global");

        let mut project_data = Map::new();
        project_data.insert("count".into(), Value::from(42));
        write_storage_in_root(&root, "acme.demo", &project_data, Some("Story 1"))
            .expect("write project");

        let loaded_global = read_storage_from_root(&root, "acme.demo", None).expect("read global");
        let loaded_project =
            read_storage_from_root(&root, "acme.demo", Some("Story 1")).expect("read project");
        assert_eq!(loaded_global.get("theme"), Some(&Value::String("neon".into())));
        assert_eq!(loaded_project.get("count"), Some(&Value::from(42)));

        let mut patch = Map::new();
        patch.insert("lang".into(), Value::String("zh-CN".into()));
        let merged =
            patch_storage_in_root(&root, "acme.demo", &patch, &[], None).expect("patch add");
        assert_eq!(merged.get("theme"), Some(&Value::String("neon".into())));
        assert_eq!(merged.get("lang"), Some(&Value::String("zh-CN".into())));

        let after_delete = patch_storage_in_root(
            &root,
            "acme.demo",
            &Map::new(),
            &["theme".to_string()],
            None,
        )
        .expect("patch delete");
        assert!(!after_delete.contains_key("theme"));
        assert_eq!(after_delete.get("lang"), Some(&Value::String("zh-CN".into())));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn decodes_multibyte_utf8_split_across_chunks() {
        let original = "你好世界！🚀测试SSE流式输出";
        let bytes = original.as_bytes();
        let mut pending = Vec::new();
        let mut reconstructed = String::new();
        // Feed 2 bytes at a time to split 3-byte CJK and 4-byte emoji sequences.
        for chunk in bytes.chunks(2) {
            reconstructed.push_str(&decode_utf8_stream_chunk(&mut pending, chunk));
        }
        assert!(pending.is_empty());
        assert_eq!(reconstructed, original);
    }

    #[test]
    fn disable_succeeds_even_when_manifest_is_unreadable() {
        let dir = make_temp_dir("disable-broken");
        let root = dir.join("extensions");
        fs::create_dir_all(&root).expect("create root");

        let pkg = dir.join("demo.mssx");
        let main_js = b"export default () => {}";
        write_mssx(
            &pkg,
            &[
                ("manifest.json", sample_manifest("1.0.0", 1, main_js).as_bytes()),
                ("main.js", main_js),
            ],
        );
        install_package_into_root(&root, &pkg, None).expect("install");
        fs::remove_file(root.join("acme.demo").join("manifest.json")).expect("break manifest");

        let disabled = set_enabled_in_root(&root, "acme.demo", false).expect("disable broken");
        assert!(disabled.is_none());
        let reg = read_registry(&root).expect("read registry");
        assert!(!reg.extensions.get("acme.demo").expect("record").enabled);

        // Re-enabling a broken extension must fail without flipping enabled back to true.
        assert!(set_enabled_in_root(&root, "acme.demo", true).is_err());
        let reg_after = read_registry(&root).expect("read registry after");
        assert!(!reg_after.extensions.get("acme.demo").expect("record").enabled);

        let _ = fs::remove_dir_all(&dir);
    }
}
