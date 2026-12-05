use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use std::path::Path;
use zip::ZipArchive;

pub const MSFX_FORMAT: &str = "msfx/1";
const MANIFEST_NAME: &str = "manifest.json";
const MAX_ENTRIES: usize = 16;
const MAX_MANIFEST_BYTES: u64 = 256 * 1024;
const MAX_NOAP_BYTES: u64 = 64 * 1024 * 1024;

/// Checks the container of an `.msfx` effect package without interpreting its effect data.
///
/// The package must be a flat ZIP holding `manifest.json` and the `.noap` file the manifest names,
/// and the `.noap` bytes must match the SHA-256 recorded there.
pub fn validate_msfx_file(path: &Path) -> Result<(), String> {
    let file = File::open(path).map_err(|error| format!("读取特效包失败: {error}"))?;
    let mut archive =
        ZipArchive::new(file).map_err(|_| "特效包不是有效的 .msfx 压缩包".to_string())?;
    if archive.len() > MAX_ENTRIES {
        return Err("特效包包含的文件过多".into());
    }
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|error| format!("读取特效包失败: {error}"))?;
        let name = entry.name();
        if name.contains('/') || name.contains('\\') || name.contains("..") {
            return Err(format!("特效包包含不受支持的路径: {name}"));
        }
    }

    let manifest: Value = serde_json::from_slice(&read_entry(
        &mut archive,
        MANIFEST_NAME,
        MAX_MANIFEST_BYTES,
    )?)
    .map_err(|error| format!("特效包清单无效: {error}"))?;
    if manifest.get("format").and_then(Value::as_str) != Some(MSFX_FORMAT) {
        return Err(format!("特效包格式不受支持，需要 {MSFX_FORMAT}"));
    }

    let noap = manifest
        .get("noap")
        .and_then(Value::as_object)
        .ok_or_else(|| "特效包清单缺少 noap".to_string())?;
    let noap_file = noap
        .get("file")
        .and_then(Value::as_str)
        .ok_or_else(|| "特效包清单缺少 noap.file".to_string())?;
    let expected_hash = noap
        .get("sha256")
        .and_then(Value::as_str)
        .ok_or_else(|| "特效包清单缺少 noap.sha256".to_string())?;

    let noap_bytes = read_entry(&mut archive, noap_file, MAX_NOAP_BYTES)?;
    let actual_hash = format!("{:x}", Sha256::digest(&noap_bytes));
    if !actual_hash.eq_ignore_ascii_case(expected_hash) {
        return Err("特效包中的 .noap 与清单记录的校验值不一致".into());
    }
    Ok(())
}

fn read_entry(archive: &mut ZipArchive<File>, name: &str, limit: u64) -> Result<Vec<u8>, String> {
    let entry = archive
        .by_name(name)
        .map_err(|_| format!("特效包缺少 {name}"))?;
    if entry.size() > limit {
        return Err(format!("{name} 超过大小上限"));
    }
    let mut bytes = Vec::new();
    entry
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("读取 {name} 失败: {error}"))?;
    if bytes.len() as u64 > limit {
        return Err(format!("{name} 超过大小上限"));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    fn write_package(path: &Path, entries: &[(&str, &[u8])]) {
        let mut writer = ZipWriter::new(File::create(path).expect("create package"));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        for (name, content) in entries {
            writer.start_file(*name, options).expect("start entry");
            writer.write_all(content).expect("write entry");
        }
        writer.finish().expect("finish package");
    }

    fn manifest_for(noap: &[u8]) -> String {
        format!(
            r#"{{"format":"msfx/1","noap":{{"file":"effect.noap","sha256":"{:x}"}}}}"#,
            Sha256::digest(noap)
        )
    }

    fn temp_package(name: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "mss-msfx-test-{}-{}",
            name,
            super::super::unique_write_suffix()
        ));
        std::fs::create_dir_all(&root).expect("create test directory");
        root.join("test.msfx")
    }

    #[test]
    fn accepts_a_matching_package() {
        let path = temp_package("ok");
        let noap = b"noap-bytes";
        write_package(
            &path,
            &[
                (MANIFEST_NAME, manifest_for(noap).as_bytes()),
                ("effect.noap", noap),
            ],
        );
        assert_eq!(validate_msfx_file(&path), Ok(()));
    }

    #[test]
    fn rejects_a_tampered_noap() {
        let path = temp_package("tampered");
        write_package(
            &path,
            &[
                (MANIFEST_NAME, manifest_for(b"original").as_bytes()),
                ("effect.noap", b"modified"),
            ],
        );
        assert!(validate_msfx_file(&path).is_err());
    }

    #[test]
    fn rejects_nested_paths_and_missing_manifest() {
        let nested = temp_package("nested");
        write_package(&nested, &[("dir/effect.noap", b"x")]);
        assert!(validate_msfx_file(&nested).is_err());

        let missing = temp_package("missing");
        write_package(&missing, &[("effect.noap", b"x")]);
        assert!(validate_msfx_file(&missing).is_err());
    }

    #[test]
    fn rejects_a_non_zip_file() {
        let path = temp_package("plain");
        std::fs::write(&path, b"not a zip").expect("write plain file");
        assert!(validate_msfx_file(&path).is_err());
    }
}
