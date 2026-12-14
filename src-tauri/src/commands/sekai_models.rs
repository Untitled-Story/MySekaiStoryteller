//! Downloads Live2D models from the sekai.best asset storage and registers them
//! as global models. The packing layout follows sekai-viewer's model exporter.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{Mutex, Semaphore};

use super::project::model_registry::{
    import_global_model, motion_catalog_from_json, ImportedModelResult,
};

const ASSET_BASE: &str = "https://storage.sekai.best/sekai-live2d-assets/live2d";
const MODEL_LIST_ENDPOINT: &str = "model_list.json";
pub const SEKAI_MODEL_PROGRESS_EVENT: &str = "sekai-model-download-progress";
const CACHE_DIR: &str = "sekai-models";
/// Written once the model files (moc, textures, physics) are cached; partial downloads never carry it.
const CACHE_MARKER: &str = ".base";
/// Written once the motions and facials are cached as well.
const CACHE_MOTIONS_MARKER: &str = ".complete";
const MODEL_LIST_CACHE: &str = "model_list.json";
const MODEL_LIST_MAX_AGE: Duration = Duration::from_secs(60 * 60);
const MAX_CACHE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_CONCURRENCY: usize = 12;
const REQUEST_INTERVAL: Duration = Duration::from_millis(1000 / 12);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_RETRIES: u32 = 4;
const MAX_RETRY_DELAY: Duration = Duration::from_secs(30);
const MAX_NAME_CHARS: usize = 120;
const MAX_BODY_BYTES: u64 = 256 * 1024 * 1024;

static DOWNLOAD_ACTIVE: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SekaiModelItem {
    pub model_name: String,
    pub model_base: String,
    pub model_path: String,
    pub model_file: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    model_path: String,
    completed: usize,
    total: usize,
}

struct DownloadGuard;

impl DownloadGuard {
    fn acquire() -> Result<Self, String> {
        if DOWNLOAD_ACTIVE.swap(true, Ordering::SeqCst) {
            return Err("已有模型正在下载，请等待其完成".into());
        }
        Ok(Self)
    }
}

impl Drop for DownloadGuard {
    fn drop(&mut self) {
        DOWNLOAD_ACTIVE.store(false, Ordering::SeqCst);
    }
}

#[derive(Clone)]
struct Fetcher {
    client: reqwest::Client,
    permits: Arc<Semaphore>,
    /// Earliest instant the next request may start; a rate limit pushes it back for everyone.
    next_start: Arc<Mutex<Instant>>,
}

impl Fetcher {
    fn new() -> Result<Self, String> {
        let client = crate::http::client_builder()
            .timeout(REQUEST_TIMEOUT)
            .user_agent(concat!("MySekaiStoryteller/", env!("CARGO_PKG_VERSION")))
            // Assets are fetched from one fixed host; a redirect elsewhere is an error.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| format!("初始化 HTTP 客户端失败: {error}"))?;
        Ok(Self {
            client,
            permits: Arc::new(Semaphore::new(MAX_CONCURRENCY)),
            next_start: Arc::new(Mutex::new(Instant::now())),
        })
    }

    /// Fetches an asset, retrying with a lowercase path because the storage
    /// keys of older models are lowercase. `Ok(None)` means the asset is missing.
    async fn get(&self, endpoint: &str) -> Result<Option<Vec<u8>>, String> {
        if let Some(bytes) = self.get_exact(endpoint).await? {
            return Ok(Some(bytes));
        }
        let lowercase = endpoint.to_ascii_lowercase();
        if lowercase == endpoint {
            return Ok(None);
        }
        self.get_exact(&lowercase).await
    }

    async fn get_json(&self, endpoint: &str) -> Result<Option<Value>, String> {
        let Some(bytes) = self.get(endpoint).await? else {
            return Ok(None);
        };
        serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|error| format!("解析 {endpoint} 失败: {error}"))
    }

    async fn get_exact(&self, endpoint: &str) -> Result<Option<Vec<u8>>, String> {
        let url = format!("{ASSET_BASE}/{endpoint}");
        for attempt in 0..=MAX_RETRIES {
            let retry_delay = {
                let _permit = self
                    .permits
                    .acquire()
                    .await
                    .map_err(|error| format!("下载调度失败: {error}"))?;
                self.pace().await;
                let response = self
                    .client
                    .get(&url)
                    .send()
                    .await
                    .map_err(|error| format!("请求 {endpoint} 失败: {error}"))?;
                let status = response.status();
                if status.is_success() {
                    if response
                        .content_length()
                        .is_some_and(|length| length > MAX_BODY_BYTES)
                    {
                        return Err(format!("{endpoint} 过大"));
                    }
                    let bytes = response
                        .bytes()
                        .await
                        .map_err(|error| format!("读取 {endpoint} 失败: {error}"))?;
                    if bytes.len() as u64 > MAX_BODY_BYTES {
                        return Err(format!("{endpoint} 过大"));
                    }
                    return Ok(Some(bytes.to_vec()));
                }
                if status == reqwest::StatusCode::NOT_FOUND
                    || status == reqwest::StatusCode::FORBIDDEN
                {
                    return Ok(None);
                }
                if status != reqwest::StatusCode::TOO_MANY_REQUESTS {
                    return Err(format!("请求 {endpoint} 失败: HTTP {status}"));
                }
                if attempt == MAX_RETRIES {
                    return Err(format!("请求 {endpoint} 被限流，请稍后重试"));
                }
                let header = response
                    .headers()
                    .get(reqwest::header::RETRY_AFTER)
                    .and_then(|value| value.to_str().ok());
                retry_delay(attempt, header)
            };
            self.defer_requests(retry_delay).await;
            tokio::time::sleep(retry_delay).await;
        }
        Err(format!("请求 {endpoint} 失败"))
    }

    /// Spaces request starts so a model download stays well below the server's rate limit.
    async fn pace(&self) {
        let mut next_start = self.next_start.lock().await;
        let start = (*next_start).max(Instant::now());
        tokio::time::sleep(start.saturating_duration_since(Instant::now())).await;
        *next_start = start + REQUEST_INTERVAL;
    }

    /// Holds back every request, not only the rate-limited one.
    async fn defer_requests(&self, delay: Duration) {
        let mut next_start = self.next_start.lock().await;
        *next_start = (*next_start).max(Instant::now() + delay);
    }
}

fn retry_delay(attempt: u32, retry_after: Option<&str>) -> Duration {
    if let Some(seconds) = retry_after.and_then(|value| value.trim().parse::<u64>().ok()) {
        return Duration::from_secs(seconds).min(MAX_RETRY_DELAY);
    }
    Duration::from_millis((1000u64 << attempt.min(3)).min(8000))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SekaiModelPreview {
    /// Directory the preview files are served from.
    root: String,
    /// Entry path relative to `root`.
    entry: String,
    motions: Vec<String>,
    facials: Vec<String>,
}

struct CachedModel {
    /// Directory named after the model; this is what gets imported.
    model_dir: PathBuf,
    entry_name: String,
}

/// Returns the model list. A list fetched within the last hour is reused unless
/// `refresh` is set, and a stale copy is the fallback when the network fails.
#[tauri::command]
pub async fn list_sekai_models(
    app: AppHandle,
    refresh: bool,
) -> Result<Vec<SekaiModelItem>, String> {
    let list_path = cache_root(&app)?.join(MODEL_LIST_CACHE);
    if !refresh {
        if let Some(items) = read_cached_list(&list_path, Some(MODEL_LIST_MAX_AGE)) {
            return Ok(items);
        }
    }

    let fetched = run_guarded(async {
        let fetcher = Fetcher::new()?;
        fetcher
            .get_exact(MODEL_LIST_ENDPOINT)
            .await?
            .ok_or_else(|| "模型列表不存在".to_string())
    })
    .await;
    match fetched {
        Ok(bytes) => {
            let items = parse_model_list(&bytes)?;
            let _ = fs::write(&list_path, &bytes);
            Ok(items)
        }
        Err(error) => read_cached_list(&list_path, None).ok_or(error),
    }
}

fn parse_model_list(bytes: &[u8]) -> Result<Vec<SekaiModelItem>, String> {
    let items: Vec<SekaiModelItem> =
        serde_json::from_slice(bytes).map_err(|error| format!("解析模型列表失败: {error}"))?;
    Ok(items
        .into_iter()
        .filter(|item| validate_item(item).is_ok())
        .collect())
}

fn read_cached_list(path: &Path, max_age: Option<Duration>) -> Option<Vec<SekaiModelItem>> {
    if let Some(max_age) = max_age {
        let age = fs::metadata(path)
            .and_then(|metadata| metadata.modified())
            .ok()?
            .elapsed()
            .unwrap_or(Duration::MAX);
        if age > max_age {
            return None;
        }
    }
    parse_model_list(&fs::read(path).ok()?).ok()
}

/// Caches the model files (without motions) so the model can be previewed.
#[tauri::command]
pub async fn prepare_sekai_model_preview(
    app: AppHandle,
    model: SekaiModelItem,
) -> Result<SekaiModelPreview, String> {
    validate_item(&model)?;
    let _guard = DownloadGuard::acquire()?;
    run_guarded(prepare_preview(app, model)).await
}

async fn prepare_preview(
    app: AppHandle,
    model: SekaiModelItem,
) -> Result<SekaiModelPreview, String> {
    let cached = ensure_cached(&app, &model, false).await?;

    let entry: Value = fs::read(cached.model_dir.join(&cached.entry_name))
        .map_err(|error| format!("读取模型入口失败: {error}"))
        .and_then(|bytes| {
            serde_json::from_slice(&bytes).map_err(|error| format!("模型入口 JSON 无效: {error}"))
        })?;
    let (motions, facials) = motion_catalog_from_json(&entry);
    let root = cached
        .model_dir
        .parent()
        .ok_or_else(|| "无法确定模型缓存目录".to_string())?;
    Ok(SekaiModelPreview {
        root: root.to_string_lossy().into_owned(),
        entry: format!("{}/{}", model.model_name, cached.entry_name),
        motions,
        facials,
    })
}

#[tauri::command]
pub async fn download_sekai_model(
    app: AppHandle,
    model: SekaiModelItem,
) -> Result<ImportedModelResult, String> {
    validate_item(&model)?;
    let _guard = DownloadGuard::acquire()?;
    let started_at = Instant::now();
    log::info!(
        target: "backend::model",
        "model.sekai_download started model={}",
        model.model_name
    );

    let (task_app, task_model) = (app.clone(), model.clone());
    let result = run_guarded(async move {
        let (app, model) = (task_app, task_model);
        let cached = ensure_cached(&app, &model, true).await?;
        let (import_app, entry_path, display_name) = (
            app.clone(),
            cached
                .model_dir
                .join(&cached.entry_name)
                .to_string_lossy()
                .into_owned(),
            model.model_name.clone(),
        );
        run_blocking(move || import_global_model(import_app, entry_path, Some(display_name), None))
            .await
    })
    .await;

    match &result {
        Ok(_) => log::info!(
            target: "backend::model",
            "model.sekai_download completed model={} duration_ms={}",
            model.model_name,
            started_at.elapsed().as_millis()
        ),
        Err(error) => log::warn!(
            target: "backend::model",
            "model.sekai_download failed model={} error={}",
            model.model_name,
            error
        ),
    }
    result
}

/// Runs the work as its own task. A panic inside a command leaves the frontend call pending
/// forever, whereas here it comes back as an error.
async fn run_guarded<T: Send + 'static>(
    work: impl std::future::Future<Output = Result<T, String>> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn(work)
        .await
        .map_err(|error| format!("后台任务异常结束: {error}"))?
}

/// Runs blocking file work on the blocking pool; a synchronous command would run on the UI thread.
async fn run_blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("后台任务异常结束: {error}"))?
}

#[tauri::command]
pub async fn get_sekai_model_cache_size(app: AppHandle) -> Result<u64, String> {
    run_blocking(move || Ok(directory_size(&cache_root(&app)?))).await
}

#[tauri::command]
pub async fn clear_sekai_model_cache(app: AppHandle) -> Result<(), String> {
    let _guard = DownloadGuard::acquire()?;
    run_blocking(move || clear_cache_directory(&app)).await
}

fn clear_cache_directory(app: &AppHandle) -> Result<(), String> {
    let root = cache_root(app)?;
    for entry in fs::read_dir(&root).map_err(|error| format!("读取模型缓存失败: {error}"))?
    {
        let path = entry
            .map_err(|error| format!("读取模型缓存失败: {error}"))?
            .path();
        let removed = if path.is_dir() {
            fs::remove_dir_all(&path)
        } else {
            fs::remove_file(&path)
        };
        removed.map_err(|error| format!("清除模型缓存失败: {error}"))?;
    }
    Ok(())
}

/// Makes sure the packed model sits in the cache. Without `with_motions` only the
/// model files are fetched, which is all a preview needs; a later call with
/// `with_motions` reuses them and adds just the motions and facials.
async fn ensure_cached(
    app: &AppHandle,
    model: &SekaiModelItem,
    with_motions: bool,
) -> Result<CachedModel, String> {
    let key_dir = cache_root(app)?.join(cache_key(model));
    let cached = CachedModel {
        model_dir: key_dir.join(&model.model_name),
        entry_name: format!("{}.model3.json", model.model_name),
    };

    let marker = key_dir.join(CACHE_MARKER);
    let motions_marker = key_dir.join(CACHE_MOTIONS_MARKER);
    let has_entry = cached.model_dir.join(&cached.entry_name).is_file();
    let has_files = marker.is_file() && has_entry;
    if has_files && (!with_motions || motions_marker.is_file()) {
        // Rewriting the marker records the use, so pruning drops the least recently used model.
        let _ = fs::write(&marker, b"");
        return Ok(cached);
    }

    // Cached model files are kept when only the motions are missing.
    let upgrading = has_files;
    remove_partial_files(&key_dir);
    if !upgrading {
        let _ = fs::remove_dir_all(&key_dir);
    }
    fs::create_dir_all(&key_dir).map_err(|error| format!("创建模型缓存目录失败: {error}"))?;
    let (progress_app, progress_model) = (app.clone(), model.clone());
    let downloaded =
        download_to_directory(model, &key_dir, with_motions, move |completed, total| {
            emit_progress(&progress_app, &progress_model, completed, total)
        })
        .await;
    if let Err(error) = downloaded {
        if upgrading {
            remove_partial_files(&key_dir);
        } else {
            let _ = fs::remove_dir_all(&key_dir);
        }
        return Err(error);
    }
    let marked = fs::write(&marker, b"").and_then(|()| {
        if with_motions {
            fs::write(&motions_marker, b"")
        } else {
            Ok(())
        }
    });
    if let Err(error) = marked {
        let _ = fs::remove_dir_all(&key_dir);
        return Err(format!("保存模型缓存失败: {error}"));
    }
    let root = cache_root(app)?;
    run_blocking(move || {
        prune_cache(&root, &key_dir);
        Ok(())
    })
    .await?;
    Ok(cached)
}

/// Directory name of a model's cache entry: readable, and unique per remote asset.
fn cache_key(model: &SekaiModelItem) -> String {
    let mut hasher = Sha256::new();
    for part in [&model.model_path, &model.model_name, &model.model_file] {
        hasher.update(part.as_bytes());
        hasher.update([0u8]);
    }
    let digest: String = hasher
        .finalize()
        .iter()
        .take(8)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("{}-{digest}", model.model_name)
}

fn cache_root(app: &AppHandle) -> Result<PathBuf, String> {
    let root = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("获取缓存目录失败: {error}"))?
        .join(CACHE_DIR);
    fs::create_dir_all(&root).map_err(|error| format!("创建模型缓存目录失败: {error}"))?;
    Ok(root)
}

/// Removes files an interrupted download left half written.
fn remove_partial_files(directory: &Path) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            remove_partial_files(&path);
        } else if path
            .extension()
            .is_some_and(|extension| extension == "part")
        {
            let _ = fs::remove_file(&path);
        }
    }
}

/// Removes incomplete downloads and then the least recently used models until
/// the cache fits its size limit. `keep` is never removed.
fn prune_cache(root: &Path, keep: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let mut models: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() || path == keep {
            continue;
        }
        match fs::metadata(path.join(CACHE_MARKER)).and_then(|metadata| metadata.modified()) {
            Ok(used_at) => models.push((used_at, directory_size(&path), path)),
            Err(_) => {
                let _ = fs::remove_dir_all(&path);
            }
        }
    }

    let mut total: u64 = directory_size(keep) + models.iter().map(|(_, size, _)| size).sum::<u64>();
    models.sort_by_key(|(used_at, _, _)| *used_at);
    for (_, size, path) in models {
        if total <= MAX_CACHE_BYTES {
            break;
        }
        if fs::remove_dir_all(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

fn directory_size(path: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => directory_size(&entry.path()),
            Ok(kind) if kind.is_file() => {
                entry.metadata().map(|metadata| metadata.len()).unwrap_or(0)
            }
            _ => 0,
        })
        .sum()
}

/// Downloads every file of the model into `work_dir/<model name>` and writes its
/// `*.model3.json` entry. Returns the entry path.
async fn download_to_directory(
    model: &SekaiModelItem,
    work_dir: &Path,
    with_motions: bool,
    on_progress: impl Fn(usize, usize) + Send + Sync + 'static,
) -> Result<PathBuf, String> {
    let fetcher = Fetcher::new()?;
    let model_dir = work_dir.join(&model.model_name);
    fs::create_dir_all(&model_dir).map_err(|error| format!("创建模型下载目录失败: {error}"))?;

    let plan = build_plan(&fetcher, model, with_motions).await?;
    let total = plan.files.len();
    let completed = Arc::new(AtomicUsize::new(0));
    let on_progress = Arc::new(on_progress);
    on_progress(0, total);

    let mut tasks = Vec::with_capacity(total);
    for file in plan.files.iter().cloned() {
        let fetcher = fetcher.clone();
        let model_dir = model_dir.clone();
        let completed = Arc::clone(&completed);
        let on_progress = Arc::clone(&on_progress);
        tasks.push(tauri::async_runtime::spawn(async move {
            let outcome = download_file(&fetcher, &file, &model_dir).await;
            let done = completed.fetch_add(1, Ordering::SeqCst) + 1;
            on_progress(done, total);
            outcome.map(|saved| (file, saved))
        }));
    }

    let mut skipped_motions: HashSet<String> = HashSet::new();
    let mut failure: Option<String> = None;
    let mut remaining = tasks.into_iter();
    while let Some(task) = remaining.next() {
        let outcome = match task.await {
            Ok(outcome) => outcome,
            Err(error) => Err(format!("下载任务异常结束: {error}")),
        };
        match outcome {
            Ok((_, true)) => {}
            Ok((file, false)) if file.required => {
                failure = Some(format!("缺少必需的模型文件: {}", file.endpoint));
            }
            Ok((file, false)) => {
                if let Some(name) = file.motion_name {
                    skipped_motions.insert(name);
                }
            }
            Err(error) => failure = Some(error),
        }
        if failure.is_some() {
            // Wait for the rest to stop, so none of them writes into a directory
            // the caller is about to remove.
            for task in remaining.by_ref() {
                task.abort();
                let _ = task.await;
            }
            break;
        }
    }
    if let Some(error) = failure {
        return Err(error);
    }

    // Written last and atomically: its presence marks the files as usable.
    let entry_path = model_dir.join(format!("{}.model3.json", model.model_name));
    let serialized = serde_json::to_string_pretty(&build_model3_json(&plan, &skipped_motions))
        .map_err(|error| format!("生成模型入口失败: {error}"))?;
    let partial_entry = entry_path.with_extension("part");
    fs::write(&partial_entry, serialized)
        .and_then(|()| fs::rename(&partial_entry, &entry_path))
        .map_err(|error| format!("写入模型入口失败: {error}"))?;
    Ok(entry_path)
}

fn emit_progress(app: &AppHandle, model: &SekaiModelItem, completed: usize, total: usize) {
    let _ = app.emit(
        SEKAI_MODEL_PROGRESS_EVENT,
        DownloadProgress {
            model_path: model.model_path.clone(),
            completed,
            total,
        },
    );
}

#[derive(Debug, Clone)]
struct PlannedFile {
    endpoint: String,
    /// Path inside the packed model directory.
    destination: String,
    required: bool,
    /// Set for motion and facial files so a failed one can be dropped from the entry.
    motion_name: Option<String>,
}

struct ModelPlan {
    model_name: String,
    files: Vec<PlannedFile>,
    motion_names: Vec<String>,
    texture_paths: Vec<String>,
    has_physics: bool,
}

async fn download_file(
    fetcher: &Fetcher,
    file: &PlannedFile,
    model_dir: &Path,
) -> Result<bool, String> {
    let target = model_dir.join(&file.destination);
    // Files cached by an earlier preview are reused.
    if target.is_file() {
        return Ok(true);
    }
    let bytes = match fetcher.get(&file.endpoint).await {
        Ok(Some(bytes)) => bytes,
        // Only an asset the server does not have is skipped; any other error fails the download.
        Ok(None) => return Ok(false),
        Err(error) => return Err(error),
    };
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("创建模型目录失败: {error}"))?;
    }
    // Write beside the target first so an interrupted download never leaves a truncated file.
    let partial = target.with_extension("part");
    fs::write(&partial, bytes)
        .and_then(|()| fs::rename(&partial, &target))
        .map_err(|error| format!("保存模型文件失败: {error}"))?;
    Ok(true)
}

async fn build_plan(
    fetcher: &Fetcher,
    model: &SekaiModelItem,
    with_motions: bool,
) -> Result<ModelPlan, String> {
    let model_endpoint = format!("model/{}", model.model_path);
    let entry = fetcher
        .get_json(&format!("{model_endpoint}/{}", model.model_file))
        .await?
        .ok_or_else(|| "模型入口文件不存在".to_string())?;
    let references = entry
        .get("FileReferences")
        .ok_or_else(|| "模型入口缺少 FileReferences".to_string())?;

    let moc = reference_path(references, "Moc")?.ok_or_else(|| "模型入口缺少 Moc".to_string())?;
    let physics = reference_path(references, "Physics")?;
    let textures: Vec<String> = references
        .get("Textures")
        .and_then(Value::as_array)
        .ok_or_else(|| "模型入口缺少 Textures".to_string())?
        .iter()
        .map(|value| {
            let path = value.as_str().unwrap_or_default();
            validate_relative_path(path)?;
            Ok(path.to_string())
        })
        .collect::<Result<_, String>>()?;

    let name = &model.model_name;
    let mut files = vec![PlannedFile {
        endpoint: format!("{model_endpoint}/{moc}"),
        destination: format!("{name}.moc3"),
        required: true,
        motion_name: None,
    }];
    if let Some(physics) = &physics {
        files.push(PlannedFile {
            endpoint: format!("{model_endpoint}/{physics}"),
            destination: format!("{name}.physics3.json"),
            required: true,
            motion_name: None,
        });
    }
    let mut texture_paths = Vec::with_capacity(textures.len());
    for (index, texture) in textures.iter().enumerate() {
        let destination = format!("{name}.2048/texture_{index:02}.png");
        files.push(PlannedFile {
            endpoint: format!("{model_endpoint}/{texture}"),
            destination: destination.clone(),
            required: true,
            motion_name: None,
        });
        texture_paths.push(destination);
    }

    let mut motion_names: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut add_motion = |name: String, endpoint: String| {
        if !is_safe_name(&name) || !seen.insert(name.clone()) {
            return;
        }
        files.push(PlannedFile {
            endpoint,
            destination: format!("motions/{name}.motion3.json"),
            required: false,
            motion_name: Some(name.clone()),
        });
        motion_names.push(name);
    };

    // Base motions and facial expressions are shared between costumes of a character.
    if with_motions && !model.model_base.to_ascii_lowercase().starts_with("normal") {
        if let Some((base_name, catalog)) = find_motion_base(fetcher, model).await? {
            for motion in catalog_names(&catalog, "motions") {
                add_motion(
                    motion.clone(),
                    format!("motion/{base_name}/motion/{motion}.motion3.json"),
                );
            }
            for facial in catalog_names(&catalog, "expressions") {
                add_motion(
                    facial.clone(),
                    format!("motion/{base_name}/facial/{facial}.motion3.json"),
                );
            }
        }
    }

    // Costume specific motions ship next to the model files.
    let has_additional = with_motions
        && fetcher
            .get_json(&format!("{model_endpoint}/buildmodeldata.asset"))
            .await?
            .and_then(|data| {
                data.get("AdditionalMotionData")
                    .and_then(Value::as_array)
                    .map(|items| !items.is_empty())
            })
            .unwrap_or(false);
    if has_additional {
        if let Some(catalog) = fetcher
            .get_json(&format!("{model_endpoint}/motions/BuildMotionData.json"))
            .await?
        {
            for motion in catalog_names(&catalog, "motions") {
                add_motion(
                    format!("{motion}-additional"),
                    format!("{model_endpoint}/motions/{motion}.motion3.json"),
                );
            }
        }
    }

    Ok(ModelPlan {
        model_name: name.clone(),
        files,
        motion_names,
        texture_paths,
        has_physics: physics.is_some(),
    })
}

fn reference_path(references: &Value, key: &str) -> Result<Option<String>, String> {
    let Some(path) = references.get(key).and_then(Value::as_str) else {
        return Ok(None);
    };
    validate_relative_path(path)?;
    Ok(Some(path.to_string()))
}

fn catalog_names(catalog: &Value, key: &str) -> Vec<String> {
    catalog
        .get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// Looks for the shared motion catalog of the model, trying progressively
/// shorter base names the way sekai-viewer does.
async fn find_motion_base(
    fetcher: &Fetcher,
    model: &SekaiModelItem,
) -> Result<Option<(String, Value)>, String> {
    let directory = motion_base_directory(&model.model_path);
    let mut base = model.model_base.clone();

    let candidate = |base: &str| format!("{directory}/{base}_motion_base");
    let mut found = fetch_motion_catalog(fetcher, &candidate(&base)).await?;
    if found.is_none() {
        if let Some(alternative) = alternative_motion_base_name(&base) {
            base = alternative;
            found = fetch_motion_catalog(fetcher, &candidate(&base)).await?;
        }
    }
    while found.is_none() {
        let Some((head, _)) = base.rsplit_once('_') else {
            break;
        };
        base = head.to_string();
        found = fetch_motion_catalog(fetcher, &candidate(&base)).await?;
    }
    Ok(found.map(|catalog| (candidate(&base), catalog)))
}

async fn fetch_motion_catalog(fetcher: &Fetcher, base_name: &str) -> Result<Option<Value>, String> {
    fetcher
        .get_json(&format!("motion/{base_name}/BuildMotionData.json"))
        .await
}

fn motion_base_directory(model_path: &str) -> String {
    let mut directory = model_path
        .rsplit_once('/')
        .map(|(parent, _)| parent.to_string())
        .unwrap_or_default();
    let lowercase = directory.to_ascii_lowercase();
    if lowercase.contains("v2/collabo/21_miku") {
        directory = directory.replacen("collabo", "main", 1);
    } else if lowercase.contains("v2/collabo/egg") {
        directory = directory
            .rsplit_once('/')
            .map(|(parent, _)| parent.to_string())
            .unwrap_or_default();
    }
    directory
}

/// Known naming differences between a model base and its motion base.
fn alternative_motion_base_name(name: &str) -> Option<String> {
    // v2_clb01_21miku -> v2_21miku
    for (index, _) in name.match_indices("v2_clb") {
        let rest = &name[index + "v2_clb".len()..];
        let bytes = rest.as_bytes();
        if bytes.len() >= 3
            && bytes[0].is_ascii_digit()
            && bytes[1].is_ascii_digit()
            && bytes[2] == b'_'
        {
            return Some(format!("{}v2_{}", &name[..index], &rest[3..]));
        }
    }
    // v2_20mizuki_culture_back01 -> v2_20mizuki_back
    let without_digits = if ends_with_two_digits(name) {
        &name[..name.len() - 2]
    } else {
        name
    };
    for candidate in [name, without_digits] {
        if let Some(prefix) = candidate.strip_suffix("_back") {
            let head: Vec<&str> = prefix.split('_').take(2).collect();
            return Some(format!("{}_back", head.join("_")));
        }
    }
    // 21miku01 -> 21miku
    if ends_with_two_digits(name) {
        return Some(name[..name.len() - 2].to_string());
    }
    None
}

fn ends_with_two_digits(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() >= 2 && bytes[bytes.len() - 2..].iter().all(u8::is_ascii_digit)
}

fn build_model3_json(plan: &ModelPlan, skipped: &HashSet<String>) -> Value {
    let motions: Map<String, Value> = plan
        .motion_names
        .iter()
        .filter(|name| !skipped.contains(*name))
        .map(|name| {
            (
                name.clone(),
                json!([{
                    "File": format!("motions/{name}.motion3.json"),
                    "FadeInTime": 0.5,
                    "FadeOutTime": 0.5
                }]),
            )
        })
        .collect();

    let mut references = Map::new();
    references.insert("Moc".into(), json!(format!("{}.moc3", plan.model_name)));
    references.insert("Motions".into(), Value::Object(motions));
    if plan.has_physics {
        references.insert(
            "Physics".into(),
            json!(format!("{}.physics3.json", plan.model_name)),
        );
    }
    references.insert("Textures".into(), json!(plan.texture_paths));

    json!({
        "Version": 3,
        "FileReferences": Value::Object(references),
        "Groups": [
            { "Target": "Parameter", "Name": "EyeBlink", "Ids": [] },
            { "Target": "Parameter", "Name": "LipSync", "Ids": [] }
        ]
    })
}

fn validate_item(item: &SekaiModelItem) -> Result<(), String> {
    if !is_safe_name(&item.model_name) {
        return Err("模型名称无效".into());
    }
    validate_relative_path(&item.model_path)?;
    validate_relative_path(&item.model_file)?;
    if !is_safe_name(&item.model_base) {
        return Err("模型基础名称无效".into());
    }
    Ok(())
}

/// Asset paths end up in request URLs, so only plain relative segments are accepted.
fn validate_relative_path(path: &str) -> Result<(), String> {
    let invalid = path.is_empty()
        || path.starts_with('/')
        || path.contains(['\\', '?', '#', ':', '%'])
        || path
            .split('/')
            .any(|segment| matches!(segment, "" | "." | ".."));
    if invalid {
        return Err(format!("资源路径无效: {path}"));
    }
    Ok(())
}

/// Names become file names inside the packed model, so keep them to safe characters.
fn is_safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.chars().count() <= MAX_NAME_CHARS
        && !name.starts_with('.')
        && name
            .chars()
            .all(|value| value.is_alphanumeric() || matches!(value, '_' | '-' | '.'))
}

#[cfg(test)]
mod tests {
    use super::{
        alternative_motion_base_name, build_model3_json, cache_key, directory_size, is_safe_name,
        motion_base_directory, prune_cache, read_cached_list, remove_partial_files, retry_delay,
        validate_item, validate_relative_path, ModelPlan, SekaiModelItem, CACHE_MARKER,
    };
    use std::collections::HashSet;
    use std::fs;
    use std::time::Duration;

    fn item(name: &str, path: &str, file: &str) -> SekaiModelItem {
        SekaiModelItem {
            model_name: name.into(),
            model_base: "sub_arisa02".into(),
            model_path: path.into(),
            model_file: file.into(),
        }
    }

    #[test]
    fn rejects_unsafe_model_items() {
        assert!(validate_item(&item(
            "sub_arisa02_t03",
            "v1/sub/sub_arisa02",
            "a.model3.json"
        ))
        .is_ok());
        assert!(validate_item(&item("../x", "v1/sub/a", "a.model3.json")).is_err());
        assert!(validate_item(&item("ok", "v1/../a", "a.model3.json")).is_err());
        assert!(validate_item(&item("ok", "/v1/a", "a.model3.json")).is_err());
        assert!(validate_item(&item("ok", "v1/a?x=1", "a.model3.json")).is_err());
        assert!(validate_item(&item("ok", "v1/a", "a\\b.model3.json")).is_err());
    }

    #[test]
    fn validates_relative_paths_and_names() {
        assert!(validate_relative_path("sekai_xx.2048/texture_00.png").is_ok());
        assert!(validate_relative_path("a//b").is_err());
        assert!(validate_relative_path("C:/a").is_err());
        assert!(is_safe_name("v2_20mizuki_culture_back01"));
        assert!(!is_safe_name(".hidden"));
        assert!(!is_safe_name("a/b"));
        assert!(!is_safe_name(""));
    }

    #[test]
    fn maps_motion_base_directories() {
        assert_eq!(
            motion_base_directory("v1/collabo/21_miku/clb01_21miku"),
            "v1/collabo/21_miku"
        );
        assert_eq!(
            motion_base_directory("v2/collabo/21_miku/v2_clb01_21miku"),
            "v2/main/21_miku"
        );
        assert_eq!(
            motion_base_directory("v2/collabo/egg/v2_clb02_egg"),
            "v2/collabo"
        );
    }

    #[test]
    fn derives_alternative_motion_base_names() {
        assert_eq!(
            alternative_motion_base_name("v2_clb01_21miku").as_deref(),
            Some("v2_21miku")
        );
        assert_eq!(
            alternative_motion_base_name("v2_20mizuki_culture_back").as_deref(),
            Some("v2_20mizuki_back")
        );
        assert_eq!(
            alternative_motion_base_name("v2_20mizuki_culture_back01").as_deref(),
            Some("v2_20mizuki_back")
        );
        assert_eq!(
            alternative_motion_base_name("21miku01").as_deref(),
            Some("21miku")
        );
        assert_eq!(alternative_motion_base_name("21miku"), None);
    }

    #[test]
    fn computes_retry_delays() {
        assert_eq!(retry_delay(0, Some("3")), Duration::from_secs(3));
        assert_eq!(retry_delay(0, Some("999")), Duration::from_secs(30));
        assert_eq!(retry_delay(0, None), Duration::from_millis(1000));
        assert_eq!(retry_delay(2, None), Duration::from_millis(4000));
        assert_eq!(retry_delay(4, Some("soon")), Duration::from_millis(8000));
    }

    #[test]
    fn builds_a_model3_entry_without_skipped_motions() {
        let plan = ModelPlan {
            model_name: "demo".into(),
            files: Vec::new(),
            motion_names: vec!["w-adult-blushed01".into(), "face_smile_01".into()],
            texture_paths: vec!["demo.2048/texture_00.png".into()],
            has_physics: true,
        };
        let skipped: HashSet<String> = HashSet::from(["w-adult-blushed01".to_string()]);
        let entry = build_model3_json(&plan, &skipped);
        let references = &entry["FileReferences"];
        assert_eq!(references["Moc"], "demo.moc3");
        assert_eq!(references["Physics"], "demo.physics3.json");
        assert_eq!(references["Textures"][0], "demo.2048/texture_00.png");
        let motions = references["Motions"].as_object().unwrap();
        assert_eq!(motions.len(), 1);
        assert_eq!(
            motions["face_smile_01"][0]["File"],
            "motions/face_smile_01.motion3.json"
        );
    }

    #[test]
    fn keys_cache_directories_by_the_whole_remote_asset() {
        let first = item("sub_arisa02_t03", "v1/sub/a", "a.model3.json");
        let key = cache_key(&first);
        assert!(key.starts_with("sub_arisa02_t03-"));
        assert_eq!(key.len(), "sub_arisa02_t03-".len() + 16);
        assert_eq!(key, cache_key(&first));
        assert_ne!(
            key,
            cache_key(&item("sub_arisa02_t03", "v1/sub/b", "a.model3.json"))
        );
        // Paths that only differ in how a separator is spelled must not share a directory.
        assert_ne!(
            cache_key(&item("m", "a/b", "f.model3.json")),
            cache_key(&item("m", "a__b", "f.model3.json"))
        );
    }

    #[test]
    fn rejects_encoded_and_dot_segments() {
        assert!(validate_relative_path("a/%2e%2e/x").is_err());
        assert!(validate_relative_path("a/./x").is_err());
        assert!(validate_relative_path("a/b").is_ok());
        assert!(is_safe_name("05minori_ｍ_sports"));
        assert!(!is_safe_name("a%2fb"));
    }

    #[test]
    fn removes_half_written_files() {
        let root = std::env::temp_dir().join(format!("sekai-part-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("motions")).unwrap();
        fs::write(root.join("motions").join("a.part"), b"x").unwrap();
        fs::write(root.join("motions").join("a.motion3.json"), b"{}").unwrap();
        remove_partial_files(&root);
        assert!(!root.join("motions").join("a.part").exists());
        assert!(root.join("motions").join("a.motion3.json").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prunes_incomplete_and_oldest_models_but_keeps_the_current_one() {
        let root = std::env::temp_dir().join(format!("sekai-prune-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        for name in ["keep", "partial", "old"] {
            fs::create_dir_all(root.join(name)).unwrap();
            fs::write(root.join(name).join("file.bin"), vec![0u8; 1024]).unwrap();
        }
        fs::write(root.join("keep").join(CACHE_MARKER), b"").unwrap();
        fs::write(root.join("old").join(CACHE_MARKER), b"").unwrap();

        prune_cache(&root, &root.join("keep"));

        assert!(root.join("keep").exists());
        assert!(
            root.join("old").exists(),
            "under the size limit nothing complete is removed"
        );
        assert!(
            !root.join("partial").exists(),
            "incomplete downloads are removed"
        );
        assert_eq!(directory_size(&root.join("keep")), 1024);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn ignores_a_stale_or_missing_model_list_cache() {
        let path = std::env::temp_dir().join(format!("sekai-list-{}.json", std::process::id()));
        let _ = fs::remove_file(&path);
        assert!(read_cached_list(&path, None).is_none());
        fs::write(
            &path,
            r#"[{"modelName":"a","modelBase":"b","modelPath":"v1/sub/b","modelFile":"a.model3.json"},
                {"modelName":"../x","modelBase":"b","modelPath":"v1/sub/b","modelFile":"x"}]"#,
        )
        .unwrap();
        assert_eq!(read_cached_list(&path, None).unwrap().len(), 1);
        assert!(read_cached_list(&path, Some(Duration::from_secs(60))).is_some());
        assert!(read_cached_list(&path, Some(Duration::ZERO)).is_none());
        let _ = fs::remove_file(&path);
    }
}
