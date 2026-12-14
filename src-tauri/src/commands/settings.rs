use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceSettings {
    #[serde(default = "default_follow_system")]
    pub follow_system: bool,
    #[serde(default = "default_manual_theme")]
    pub manual_theme: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackSettings {
    #[serde(default = "default_memory_size_mb")]
    pub memory_size_mb: u32,
    #[serde(default)]
    pub render_precision: RenderPrecision,
    #[serde(default)]
    pub font: PlaybackFontSettings,
    #[serde(default = "default_idle_float")]
    pub idle_float: bool,
    #[serde(default = "default_text_lip_sync")]
    pub text_lip_sync: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutBinding {
    pub key: String,
    #[serde(default)]
    pub primary: bool,
    #[serde(default)]
    pub control: bool,
    #[serde(default)]
    pub meta: bool,
    #[serde(default)]
    pub alt: bool,
    #[serde(default)]
    pub shift: bool,
}

/// The modifier keys held while clicking, for actions that have no key of their own.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClickModifierBinding {
    #[serde(default)]
    pub primary: bool,
    #[serde(default)]
    pub control: bool,
    #[serde(default)]
    pub meta: bool,
    #[serde(default)]
    pub alt: bool,
    #[serde(default)]
    pub shift: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorShortcutSettings {
    #[serde(default = "default_editor_save_shortcut")]
    pub save: ShortcutBinding,
    #[serde(default = "default_editor_undo_shortcut")]
    pub undo: ShortcutBinding,
    #[serde(default = "default_editor_redo_shortcut")]
    pub redo: ShortcutBinding,
    #[serde(default = "default_editor_range_select_modifier")]
    pub range_select: ClickModifierBinding,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerShortcutSettings {
    #[serde(default = "default_player_reload_shortcut")]
    pub reload: ShortcutBinding,
    #[serde(default = "default_player_enter_fullscreen_shortcut")]
    pub enter_fullscreen: ShortcutBinding,
    #[serde(default = "default_player_exit_fullscreen_shortcut")]
    pub exit_fullscreen: ShortcutBinding,
    #[serde(default = "default_player_close_shortcut")]
    pub close: ShortcutBinding,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutSettings {
    #[serde(default)]
    pub editor: EditorShortcutSettings,
    #[serde(default)]
    pub player: PlayerShortcutSettings,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingSettings {
    /// Version of each product tour the user has completed, by tour id. A tour is shown again
    /// when the app's current version of it is higher. Ids this build does not know are kept.
    #[serde(default)]
    pub completed_tours: BTreeMap<String, u32>,
    // Settings written before the tours were versioned stored one flag per tour, and before that a
    // version number. They are read for the migration and never written again.
    #[serde(default, rename = "mainTourCompleted", skip_serializing)]
    legacy_main_tour_completed: bool,
    #[serde(default, rename = "editorTourCompleted", skip_serializing)]
    legacy_editor_tour_completed: bool,
    #[serde(default, rename = "mainTourVersion", skip_serializing)]
    legacy_main_tour_version: u32,
    #[serde(default, rename = "editorTourVersion", skip_serializing)]
    legacy_editor_tour_version: u32,
}

impl OnboardingSettings {
    fn migrate_legacy(&mut self) {
        let legacy_completed = [
            (
                "main",
                self.legacy_main_tour_completed || self.legacy_main_tour_version > 0,
            ),
            (
                "editor",
                self.legacy_editor_tour_completed || self.legacy_editor_tour_version > 0,
            ),
        ];
        for (tour, completed) in legacy_completed {
            if completed {
                self.completed_tours.entry(tour.to_string()).or_insert(1);
            }
        }
    }
}

/// The agreement the user accepted. The app bundles the agreement of its own version, so a new
/// version of the agreement is asked for again after an update.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgreementSettings {
    /// Version of the accepted agreement; absent until one is accepted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accepted_version: Option<String>,
    /// Unix timestamp (ms) of the acceptance.
    #[serde(default)]
    pub accepted_at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InteractionSettings {
    /// Android-only: force immersive system bars off to avoid occlusion.
    #[serde(default)]
    pub fullscreen_mode: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSettings {
    #[serde(default = "default_auto_check")]
    pub auto_check: bool,
    /// Unix timestamp (ms) of the last completed check.
    #[serde(default)]
    pub last_checked_at: u64,
    /// Release tag the user chose not to be reminded about again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped_version: Option<String>,
}

impl Default for UpdateSettings {
    fn default() -> Self {
        Self {
            auto_check: default_auto_check(),
            last_checked_at: 0,
            skipped_version: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum RenderPrecision {
    Number(f64),
    Auto(RenderPrecisionAuto),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum RenderPrecisionAuto {
    Auto,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "source", rename_all = "camelCase")]
pub enum PlaybackFontSettings {
    Default,
    Data { family: String, path: String },
    System { family: String },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExportSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ffmpeg_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default)]
    pub appearance: AppearanceSettings,
    #[serde(default)]
    pub playback: PlaybackSettings,
    #[serde(default)]
    pub shortcuts: ShortcutSettings,
    #[serde(default)]
    pub onboarding: OnboardingSettings,
    #[serde(default)]
    pub agreement: AgreementSettings,
    #[serde(default)]
    pub interaction: InteractionSettings,
    #[serde(default)]
    pub export: ExportSettings,
    #[serde(default)]
    pub updates: UpdateSettings,
    #[serde(default)]
    pub developer_mode: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_dir: Option<String>,
}

impl Default for AppearanceSettings {
    fn default() -> Self {
        Self {
            follow_system: default_follow_system(),
            manual_theme: default_manual_theme(),
        }
    }
}

impl Default for PlaybackSettings {
    fn default() -> Self {
        Self {
            memory_size_mb: default_memory_size_mb(),
            render_precision: RenderPrecision::default(),
            font: PlaybackFontSettings::default(),
            idle_float: default_idle_float(),
            text_lip_sync: default_text_lip_sync(),
        }
    }
}

impl Default for EditorShortcutSettings {
    fn default() -> Self {
        Self {
            save: default_editor_save_shortcut(),
            undo: default_editor_undo_shortcut(),
            redo: default_editor_redo_shortcut(),
            range_select: default_editor_range_select_modifier(),
        }
    }
}

impl Default for PlayerShortcutSettings {
    fn default() -> Self {
        Self {
            reload: default_player_reload_shortcut(),
            enter_fullscreen: default_player_enter_fullscreen_shortcut(),
            exit_fullscreen: default_player_exit_fullscreen_shortcut(),
            close: default_player_close_shortcut(),
        }
    }
}

impl Default for RenderPrecision {
    fn default() -> Self {
        Self::Auto(RenderPrecisionAuto::Auto)
    }
}

impl Default for PlaybackFontSettings {
    fn default() -> Self {
        Self::Default
    }
}

fn default_follow_system() -> bool {
    true
}

fn default_auto_check() -> bool {
    true
}

fn default_language() -> String {
    "system".to_string()
}

fn default_manual_theme() -> String {
    "light".to_string()
}

fn default_memory_size_mb() -> u32 {
    128
}

fn default_idle_float() -> bool {
    false
}

fn default_text_lip_sync() -> bool {
    true
}

fn shortcut(key: &str, primary: bool) -> ShortcutBinding {
    ShortcutBinding {
        key: key.to_string(),
        primary,
        control: false,
        meta: false,
        alt: false,
        shift: false,
    }
}

fn default_editor_save_shortcut() -> ShortcutBinding {
    shortcut("s", true)
}

fn default_editor_undo_shortcut() -> ShortcutBinding {
    shortcut("z", true)
}

fn default_editor_redo_shortcut() -> ShortcutBinding {
    ShortcutBinding {
        shift: true,
        ..shortcut("z", true)
    }
}

fn default_editor_range_select_modifier() -> ClickModifierBinding {
    ClickModifierBinding {
        primary: false,
        control: false,
        meta: false,
        alt: false,
        shift: true,
    }
}

fn default_player_reload_shortcut() -> ShortcutBinding {
    shortcut("r", true)
}

fn default_player_enter_fullscreen_shortcut() -> ShortcutBinding {
    shortcut("F11", false)
}

fn default_player_exit_fullscreen_shortcut() -> ShortcutBinding {
    shortcut("Escape", false)
}

fn default_player_close_shortcut() -> ShortcutBinding {
    shortcut("w", true)
}

fn config_path(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_data_dir()
        .expect("failed to resolve app data dir");
    dir.join("config.json")
}

fn ensure_parent(path: &PathBuf) {
    if let Some(parent) = path.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent).ok();
        }
    }
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Option<AppSettings> {
    let started_at = Instant::now();
    let path = config_path(&app);
    if !path.exists() {
        log::info!(target: "backend::settings", "settings.load not_found");
        return None;
    }
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(error) => {
            log::error!(target: "backend::settings", "settings.load read_failed error={error}");
            return None;
        }
    };
    match serde_json::from_str::<AppSettings>(&raw) {
        Ok(mut settings) => {
            settings.onboarding.migrate_legacy();
            log::debug!(
                target: "backend::settings",
                "settings.load completed duration_ms={}",
                started_at.elapsed().as_millis()
            );
            Some(settings)
        }
        Err(error) => {
            log::error!(target: "backend::settings", "settings.load parse_failed error={error}");
            None
        }
    }
}

#[tauri::command]
pub fn save_settings(app: AppHandle, settings: AppSettings) -> Result<(), String> {
    let started_at = Instant::now();
    let path = config_path(&app);
    ensure_parent(&path);
    let json = serde_json::to_string_pretty(&settings).map_err(|error| {
        log::error!(target: "backend::settings", "settings.save serialize_failed error={error}");
        error.to_string()
    })?;
    fs::write(&path, json).map_err(|error| {
        log::error!(target: "backend::settings", "settings.save write_failed error={error}");
        error.to_string()
    })?;
    if let Err(error) = app.emit("settings-changed", &settings) {
        log::warn!(target: "backend::settings", "settings.save emit_failed error={error}");
    }
    log::debug!(
        target: "backend::settings",
        "settings.save completed duration_ms={}",
        started_at.elapsed().as_millis()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::AppSettings;

    #[test]
    fn legacy_settings_receive_default_shortcuts() {
        let settings: AppSettings = serde_json::from_str("{}").expect("settings should parse");

        assert_eq!(settings.shortcuts.editor.save.key, "s");
        assert!(settings.shortcuts.editor.save.primary);
        assert_eq!(settings.shortcuts.editor.undo.key, "z");
        assert!(settings.shortcuts.editor.undo.primary);
        assert!(!settings.shortcuts.editor.undo.shift);
        assert_eq!(settings.shortcuts.editor.redo.key, "z");
        assert!(settings.shortcuts.editor.redo.primary);
        assert!(settings.shortcuts.editor.redo.shift);
        assert!(settings.shortcuts.editor.range_select.shift);
        assert!(!settings.shortcuts.editor.range_select.primary);
        assert!(!settings.shortcuts.editor.range_select.control);
        assert!(!settings.shortcuts.editor.range_select.meta);
        assert!(!settings.shortcuts.editor.range_select.alt);
        assert_eq!(settings.shortcuts.player.reload.key, "r");
        assert_eq!(settings.shortcuts.player.enter_fullscreen.key, "F11");
        assert_eq!(settings.shortcuts.player.exit_fullscreen.key, "Escape");
        assert_eq!(settings.shortcuts.player.close.key, "w");
        assert_eq!(settings.language, "system");
        assert!(settings.onboarding.completed_tours.is_empty());
        assert!(settings.agreement.accepted_version.is_none());
        assert!(settings.updates.auto_check);
        assert_eq!(settings.updates.last_checked_at, 0);
        assert!(settings.updates.skipped_version.is_none());
    }

    #[test]
    fn accepted_agreement_round_trips() {
        let settings: AppSettings = serde_json::from_str(
            r#"{ "agreement": { "acceptedVersion": "2026.12.11", "acceptedAt": 1790000000000 } }"#,
        )
        .expect("settings should parse");

        assert_eq!(
            settings.agreement.accepted_version.as_deref(),
            Some("2026.12.11")
        );
        assert_eq!(settings.agreement.accepted_at, 1_790_000_000_000);
        let serialized: String =
            serde_json::to_string(&settings).expect("settings should serialize");
        assert!(serialized.contains("\"acceptedVersion\":\"2026.12.11\""));
    }

    #[test]
    fn completed_tour_flags_migrate_to_tour_versions() {
        let mut settings: AppSettings = serde_json::from_str(
            r#"{
                "onboarding": {
                    "mainTourCompleted": true,
                    "editorTourCompleted": false
                }
            }"#,
        )
        .expect("settings should parse");

        settings.onboarding.migrate_legacy();

        assert_eq!(settings.onboarding.completed_tours.get("main"), Some(&1));
        assert_eq!(settings.onboarding.completed_tours.get("editor"), None);
        let serialized: String =
            serde_json::to_string(&settings).expect("settings should serialize");
        assert!(!serialized.contains("mainTourCompleted"));
        assert!(!serialized.contains("editorTourCompleted"));
    }

    #[test]
    fn completed_legacy_tour_versions_migrate_to_tour_versions() {
        let mut settings: AppSettings = serde_json::from_str(
            r#"{
                "onboarding": {
                    "mainTourVersion": 1,
                    "editorTourVersion": 0
                }
            }"#,
        )
        .expect("settings should parse");

        settings.onboarding.migrate_legacy();

        assert_eq!(settings.onboarding.completed_tours.get("main"), Some(&1));
        assert_eq!(settings.onboarding.completed_tours.get("editor"), None);
        let serialized: String =
            serde_json::to_string(&settings).expect("settings should serialize");
        assert!(!serialized.contains("mainTourVersion"));
        assert!(!serialized.contains("editorTourVersion"));
    }

    #[test]
    fn migration_keeps_a_newer_stored_tour_version() {
        let mut settings: AppSettings = serde_json::from_str(
            r#"{
                "onboarding": {
                    "mainTourCompleted": true,
                    "completedTours": { "main": 3, "someFutureTour": 2 }
                }
            }"#,
        )
        .expect("settings should parse");

        settings.onboarding.migrate_legacy();

        assert_eq!(settings.onboarding.completed_tours.get("main"), Some(&3));
        assert_eq!(
            settings.onboarding.completed_tours.get("someFutureTour"),
            Some(&2)
        );
        let serialized: String =
            serde_json::to_string(&settings).expect("settings should serialize");
        assert!(serialized.contains("\"completedTours\""));
        assert!(serialized.contains("someFutureTour"));
    }

    #[test]
    fn partial_shortcut_settings_keep_other_defaults() {
        let settings: AppSettings = serde_json::from_str(
            r#"{
                "shortcuts": {
                    "player": {
                        "reload": {
                            "key": "p",
                            "primary": true,
                            "alt": true,
                            "shift": false
                        }
                    }
                }
            }"#,
        )
        .expect("settings should parse");

        assert_eq!(settings.shortcuts.player.reload.key, "p");
        assert!(settings.shortcuts.player.reload.primary);
        assert!(!settings.shortcuts.player.reload.control);
        assert!(!settings.shortcuts.player.reload.meta);
        assert!(settings.shortcuts.player.reload.alt);
        assert_eq!(settings.shortcuts.player.enter_fullscreen.key, "F11");
        assert_eq!(settings.shortcuts.editor.save.key, "s");
        assert_eq!(settings.export.ffmpeg_path, None);
    }

    #[test]
    fn export_settings_round_trip() {
        let settings: AppSettings = serde_json::from_str(
            r#"{
                "export": {
                    "ffmpegPath": "/opt/homebrew/bin/ffmpeg"
                }
            }"#,
        )
        .expect("settings should parse");

        assert_eq!(
            settings.export.ffmpeg_path.as_deref(),
            Some("/opt/homebrew/bin/ffmpeg")
        );
        let serialized: String =
            serde_json::to_string(&settings).expect("settings should serialize");
        assert!(serialized.contains("\"ffmpegPath\":\"/opt/homebrew/bin/ffmpeg\""));
    }
}
