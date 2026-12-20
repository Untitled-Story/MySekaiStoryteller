use serde_json::{Map, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;
use tauri::AppHandle;

static TEMP_FILE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn sibling_temp_path(path: &Path, suffix: &str) -> Result<PathBuf, String> {
    let file_name = path
        .file_name()
        .ok_or_else(|| "项目元数据路径无效".to_string())?
        .to_string_lossy();
    let sequence = TEMP_FILE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    Ok(path.with_file_name(format!(
        ".{file_name}.{}.{}{suffix}",
        std::process::id(),
        sequence
    )))
}

fn replace_metadata_file(temp_path: &Path, metadata_path: &Path) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        fs::rename(temp_path, metadata_path).map_err(|error| error.to_string())
    }

    #[cfg(windows)]
    {
        if !metadata_path.exists() {
            return fs::rename(temp_path, metadata_path).map_err(|error| error.to_string());
        }
        if !metadata_path.is_file() {
            return Err("项目元数据目标不是文件".into());
        }

        use std::os::windows::ffi::OsStrExt;

        let backup_path = sibling_temp_path(metadata_path, ".bak")?;

        let metadata_path_wide: Vec<u16> = metadata_path
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        let temp_path_wide: Vec<u16> = temp_path.as_os_str().encode_wide().chain(Some(0)).collect();
        let backup_path_wide: Vec<u16> = backup_path
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        let replaced = unsafe {
            windows_sys::Win32::Storage::FileSystem::ReplaceFileW(
                metadata_path_wide.as_ptr(),
                temp_path_wide.as_ptr(),
                backup_path_wide.as_ptr(),
                0,
                std::ptr::null(),
                std::ptr::null(),
            )
        };
        if replaced == 0 {
            let error = std::io::Error::last_os_error().to_string();
            if !metadata_path.exists() && backup_path.exists() {
                if let Err(restore_error) = fs::rename(&backup_path, metadata_path) {
                    return Err(format!(
                        "{error}; 恢复项目元数据失败，备份保留于 {}: {restore_error}",
                        backup_path.display()
                    ));
                }
            }
            return Err(error);
        }
        let _ = fs::remove_file(backup_path);
        Ok(())
    }
}

pub(super) fn write_metadata_atomically(
    metadata_path: &Path,
    contents: &[u8],
) -> Result<(), String> {
    let temp_path = sibling_temp_path(metadata_path, ".tmp")?;
    let result = (|| -> Result<(), String> {
        let mut temp_file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(|error| error.to_string())?;
        temp_file
            .write_all(contents)
            .map_err(|error| error.to_string())?;
        temp_file.sync_all().map_err(|error| error.to_string())?;
        drop(temp_file);
        replace_metadata_file(&temp_path, metadata_path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    result
}

use super::{
    now_millis, project_path, projects_dir, read_metadata, validate_project_name,
    validate_project_reference, validate_project_requires, write_default_project_files,
    write_metadata, AssetsSummary, ProjectMetadata,
};

#[tauri::command]
pub fn get_projects(app: AppHandle) -> Result<Vec<String>, String> {
    let started_at = Instant::now();
    let dir = projects_dir(&app)?;
    if !dir.exists() {
        log::info!(target: "backend::project", "projects.load completed count=0");
        return Ok(vec![]);
    }

    let entries = fs::read_dir(&dir).map_err(|error| {
        log::error!(target: "backend::project", "projects.load read_dir_failed error={error}");
        error.to_string()
    })?;
    let projects: Vec<String> = entries
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().map(|ft| ft.is_dir()).unwrap_or(false))
        .filter(|e| e.path().join("metadata.json").exists())
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();

    log::info!(
        target: "backend::project",
        "projects.load completed count={} duration_ms={}",
        projects.len(),
        started_at.elapsed().as_millis()
    );
    Ok(projects)
}

#[tauri::command]
pub fn get_project_metadata(
    app: AppHandle,
    project_name: String,
) -> Result<Option<ProjectMetadata>, String> {
    let project_path = project_path(&app, &project_name)?;
    Ok(read_metadata(&project_path))
}

#[tauri::command]
pub fn set_project_metadata(
    app: AppHandle,
    project_name: String,
    metadata: ProjectMetadata,
) -> Result<(), String> {
    validate_project_requires(&metadata.requires)?;
    let project_path = project_path(&app, &project_name)?;
    write_metadata(&project_path, &metadata)
}

#[tauri::command]
pub fn set_project_pinned(
    app: AppHandle,
    project_name: String,
    pinned: bool,
) -> Result<(), String> {
    let project_path = project_path(&app, &project_name)?;
    let mut metadata = read_metadata(&project_path).ok_or("项目不存在")?;
    metadata.pinned = pinned;
    write_metadata(&project_path, &metadata)
}

fn apply_extension_metadata_patch(
    metadata: &mut Value,
    patch: Map<String, Value>,
) -> Result<(), String> {
    let object = metadata
        .as_object_mut()
        .ok_or_else(|| "项目元数据必须是对象".to_string())?;

    for (key, value) in patch {
        match key.as_str() {
            "title" => {
                let title = value
                    .as_str()
                    .filter(|title| !title.trim().is_empty())
                    .ok_or_else(|| "项目标题不能为空且必须是字符串".to_string())?;
                super::validate_project_name(title)?;
                object.insert(key, Value::String(title.to_string()));
            }
            "pinned" => {
                if !value.is_boolean() {
                    return Err("pinned 必须是布尔值".into());
                }
                object.insert(key, value);
            }
            "requires" => {
                if value.is_null() {
                    object.remove(&key);
                    continue;
                }
                let requires: Vec<super::ProjectExtensionRequirement> =
                    serde_json::from_value(value.clone())
                        .map_err(|error| format!("项目扩展依赖格式无效: {error}"))?;
                super::validate_project_requires(&requires)?;
                object.insert(key, value);
            }
            _ => return Err(format!("扩展不能修改项目元数据字段: {key}")),
        }
    }
    Ok(())
}

/// Apply only extension-safe metadata fields while retaining unknown fields from newer app
/// versions. Extensions cannot overwrite generated fields such as `lastModified` or
/// `assetsSummary`.
#[tauri::command]
pub fn patch_project_metadata(
    app: AppHandle,
    project_name: String,
    patch: Map<String, Value>,
) -> Result<Value, String> {
    let project_path = project_path(&app, &project_name)?;
    let metadata_path = project_path.join("metadata.json");
    let contents = fs::read_to_string(&metadata_path)
        .map_err(|error| format!("读取项目元数据失败: {error}"))?;
    let mut metadata: Value =
        serde_json::from_str(&contents).map_err(|error| format!("项目元数据格式无效: {error}"))?;
    apply_extension_metadata_patch(&mut metadata, patch)?;

    let serialized = serde_json::to_vec_pretty(&metadata).map_err(|error| error.to_string())?;
    write_metadata_atomically(&metadata_path, &serialized)
        .map_err(|error| format!("保存项目元数据失败: {error}"))?;
    Ok(metadata)
}

#[cfg(test)]
mod tests {
    use super::{
        apply_extension_metadata_patch, replace_metadata_file, write_metadata_atomically,
        TEMP_FILE_SEQUENCE,
    };
    use serde_json::{json, Map, Value};
    use std::fs;
    use std::path::PathBuf;

    fn test_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "mss-metadata-{name}-{}-{}",
            std::process::id(),
            TEMP_FILE_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ))
    }

    #[test]
    fn metadata_patch_preserves_unknown_fields_and_rejects_generated_fields() {
        let mut metadata = json!({
            "title": "Project",
            "lastModified": 10,
            "pinned": false,
            "futureField": { "kept": true }
        });
        let patch = Map::from_iter([("title".to_string(), Value::String("Updated".into()))]);

        apply_extension_metadata_patch(&mut metadata, patch).unwrap();

        assert_eq!(metadata["title"], "Updated");
        assert_eq!(metadata["lastModified"], 10);
        assert_eq!(metadata["futureField"]["kept"], true);

        let forbidden = Map::from_iter([("lastModified".to_string(), json!(20))]);
        assert!(apply_extension_metadata_patch(&mut metadata, forbidden).is_err());
        assert_eq!(metadata["lastModified"], 10);
    }

    #[test]
    fn metadata_patch_can_clear_extension_requirements() {
        let mut metadata =
            json!({ "title": "Project", "requires": [{ "id": "acme.demo", "range": "^1.0.0" }] });
        let patch = Map::from_iter([("requires".to_string(), Value::Null)]);

        apply_extension_metadata_patch(&mut metadata, patch).unwrap();

        assert!(metadata.get("requires").is_none());
    }

    #[test]
    fn metadata_patch_rejects_titles_that_cannot_be_used_as_archive_project_names() {
        for title in ["A:B", "name/other", "CON", "trailing."] {
            let mut metadata = json!({ "title": "Project" });
            let patch = Map::from_iter([("title".to_string(), Value::String(title.into()))]);
            assert!(
                apply_extension_metadata_patch(&mut metadata, patch).is_err(),
                "invalid archive title {title:?} should be rejected"
            );
        }
    }

    #[test]
    fn metadata_write_replaces_file_contents() {
        let path = test_path("write");
        fs::write(&path, b"old metadata").unwrap();

        write_metadata_atomically(&path, b"new metadata").unwrap();

        assert_eq!(fs::read(&path).unwrap(), b"new metadata");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn metadata_replace_failure_preserves_existing_file() {
        let path = test_path("failure");
        let invalid_source = test_path("source-dir");
        fs::write(&path, b"valid original metadata").unwrap();
        fs::create_dir(&invalid_source).unwrap();

        assert!(replace_metadata_file(&invalid_source, &path).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"valid original metadata");

        fs::remove_file(path).unwrap();
        fs::remove_dir(invalid_source).unwrap();
    }
}

#[tauri::command]
pub fn create_project(app: AppHandle, project_name: String) -> Result<(), String> {
    let started_at = Instant::now();
    log::info!(
        target: "backend::project",
        "project.create started project={}",
        project_name
    );
    validate_project_name(&project_name)?;
    let dir = projects_dir(&app)?;
    let project_path = dir.join(&project_name);

    if project_path.exists() {
        return Err("该项目名称已存在".into());
    }

    fs::create_dir_all(&project_path).map_err(|e| format!("创建项目失败: {e}"))?;

    let metadata = ProjectMetadata {
        title: project_name.clone(),
        last_modified: now_millis(),
        pinned: false,
        assets_summary: Some(AssetsSummary {
            models: 0,
            backgrounds: 0,
            voices: 0,
        }),
        requires: Vec::new(),
    };
    write_metadata(&project_path, &metadata)?;
    write_default_project_files(&project_path)?;
    log::info!(
        target: "backend::project",
        "project.create completed project={} duration_ms={}",
        project_name,
        started_at.elapsed().as_millis()
    );
    Ok(())
}

#[tauri::command]
pub fn delete_project(app: AppHandle, project_name: String) -> Result<(), String> {
    let started_at = Instant::now();
    log::info!(
        target: "backend::project",
        "project.delete started project={}",
        project_name
    );
    validate_project_reference(&project_name)?;
    let dir = projects_dir(&app)?;
    let project_path = dir.join(&project_name);

    if !project_path.exists() {
        return Err("项目不存在".into());
    }

    fs::remove_dir_all(&project_path).map_err(|e| format!("删除项目失败: {e}"))?;
    log::info!(
        target: "backend::project",
        "project.delete completed project={} duration_ms={}",
        project_name,
        started_at.elapsed().as_millis()
    );
    Ok(())
}

#[tauri::command]
pub fn rename_project(app: AppHandle, old_name: String, new_name: String) -> Result<(), String> {
    let started_at = Instant::now();
    log::info!(
        target: "backend::project",
        "project.rename started old_name={} new_name={}",
        old_name,
        new_name
    );
    validate_project_reference(&old_name)?;
    validate_project_name(&new_name)?;
    let dir = projects_dir(&app)?;
    let old_path = dir.join(&old_name);
    let new_path = dir.join(&new_name);

    if !old_path.exists() {
        return Err("原项目不存在".into());
    }
    if new_path.exists() {
        return Err("该项目名称已存在".into());
    }

    fs::rename(&old_path, &new_path).map_err(|e| format!("重命名项目失败: {e}"))?;

    if let Some(mut metadata) = read_metadata(&new_path) {
        metadata.title = new_name.clone();
        metadata.last_modified = now_millis();
        write_metadata(&new_path, &metadata)?;
    }

    log::info!(
        target: "backend::project",
        "project.rename completed old_name={} new_name={} duration_ms={}",
        old_name,
        new_name,
        started_at.elapsed().as_millis()
    );
    Ok(())
}
