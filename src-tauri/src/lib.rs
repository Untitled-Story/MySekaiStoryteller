mod commands;
mod http;
mod protocol;

use commands::{
    diagnostics, extensions, file_open, project, sekai_models, settings, video_export, window,
};
use log::LevelFilter;
#[cfg(desktop)]
use std::path::PathBuf;
use tauri::Manager;
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, WEBVIEW_TARGET};

const LOG_FILE_SIZE_BYTES: u128 = 5 * 1024 * 1024;
const LOG_FILE_COUNT: usize = 5;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let log_level: LevelFilter = if cfg!(debug_assertions) {
        LevelFilter::Debug
    } else {
        LevelFilter::Info
    };
    let mut log_targets: Vec<Target> = vec![
        Target::new(TargetKind::LogDir {
            file_name: Some("backend".into()),
        })
        .filter(|metadata| !metadata.target().starts_with(WEBVIEW_TARGET)),
        Target::new(TargetKind::LogDir {
            file_name: Some("frontend".into()),
        })
        .filter(|metadata| metadata.target().starts_with(WEBVIEW_TARGET)),
    ];
    // On Android the stdout target ends up in logcat, which is the only way to read the frontend log of a
    // release build with `adb logcat`.
    if cfg!(debug_assertions) || cfg!(target_os = "android") {
        log_targets.push(Target::new(TargetKind::Stdout));
    }

    let log_plugin = tauri_plugin_log::Builder::new()
        .level(log_level)
        .max_file_size(LOG_FILE_SIZE_BYTES)
        .rotation_strategy(RotationStrategy::KeepSome(LOG_FILE_COUNT))
        .targets(log_targets)
        .build();

    let mut builder = tauri::Builder::default()
        .plugin(log_plugin)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .manage(file_open::PendingProjectImports::default())
        .manage(video_export::VideoExportSessions::default())
        .manage(extensions::ExtensionHttpRequests::default());

    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
                let paths = file_open::project_paths_from_args(&args, &PathBuf::from(cwd));
                file_open::queue_paths(app, paths);
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }))
            .plugin(tauri_plugin_global_shortcut::Builder::new().build());
    }

    builder = builder
        .setup(|app| {
            log::info!(
                target: "backend::lifecycle",
                "app.setup version={} debug={}",
                app.package_info().version,
                cfg!(debug_assertions)
            );

            let default_panic_hook = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |panic_info| {
                log::error!(target: "backend::panic", "unhandled panic: {panic_info}");
                default_panic_hook(panic_info);
            }));
            let cleanup_handle = app.handle().clone();
            std::thread::spawn(move || {
                video_export::cleanup_stale_export_dirs(&cleanup_handle);
            });
            #[cfg(desktop)]
            {
                let args: Vec<String> = std::env::args().collect();
                let current_dir = std::env::current_dir().unwrap_or_default();
                let paths = file_open::project_paths_from_args(&args, &current_dir);
                file_open::queue_paths(app.handle(), paths);
            }
            #[cfg(all(debug_assertions, target_os = "android"))]
            {
                // Automated AVD/device smoke test:
                // push a marker file to app files dir before launch:
                //   files/debug-run-sest-import
                // optional source path file:
                //   files/debug-sest-source.txt  (absolute path, default /sdcard/Download/Test.sest)
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(1500));
                    if let Err(error) = project::archive::run_android_debug_sest_smoke(&handle) {
                        log::error!(
                            target: "backend::project",
                            "android_debug_sest_smoke failed error={error}"
                        );
                    }
                });
            }
            Ok(())
        })
        .on_page_load(|webview, payload| {
            log::info!(
                target: "backend::webview",
                "page_load window={} event={:?} path={}",
                webview.label(),
                payload.event(),
                payload.url().path()
            );
        })
        .invoke_handler(tauri::generate_handler![
            diagnostics::prepare_diagnostic_bundle,
            diagnostics::export_diagnostic_bundle,
            extensions::inspect_extension_package,
            extensions::inspect_extension_directory,
            extensions::install_extension_package,
            extensions::install_dev_extension,
            extensions::reload_extensions,
            extensions::list_extensions,
            extensions::set_extension_enabled,
            extensions::uninstall_extension,
            extensions::get_extension_storage,
            extensions::set_extension_storage,
            extensions::patch_extension_storage,
            extensions::extension_http_fetch,
            extensions::extension_http_fetch_stream,
            extensions::abort_extension_http_request,
            extensions::import_project_asset_bytes,
            settings::get_settings,
            settings::save_settings,
            file_open::get_pending_project_imports,
            project::paths::get_default_workspace_dir,
            project::paths::get_workspace,
            project::paths::get_data_path,
            project::paths::get_log_path,
            project::paths::get_data_fonts,
            project::model_registry::get_model_registry,
            project::model_registry::inspect_model_archive,
            project::model_registry::import_global_model,
            project::model_registry::rename_global_model,
            project::model_registry::delete_global_model,
            project::model_registry::get_model_references,
            sekai_models::list_sekai_models,
            sekai_models::prepare_sekai_model_preview,
            sekai_models::download_sekai_model,
            sekai_models::get_sekai_model_cache_size,
            sekai_models::clear_sekai_model_cache,
            project::metadata::get_projects,
            project::metadata::get_project_metadata,
            project::metadata::set_project_metadata,
            project::metadata::create_project,
            project::metadata::delete_project,
            project::metadata::rename_project,
            project::metadata::set_project_pinned,
            project::archive::inspect_project_archive,
            project::archive::export_project_archive,
            project::archive::import_project_archive,
            #[cfg(debug_assertions)]
            project::archive::debug_import_sest_from_path,
            #[cfg(debug_assertions)]
            project::archive::debug_export_sest_to_path,
            #[cfg(debug_assertions)]
            project::archive::debug_inspect_sest_from_path,
            project::paths::get_project_path,
            project::assets::get_project_assets,
            project::assets::set_project_assets,
            project::assets::import_project_asset,
            project::assets::register_project_model,
            project::assets::get_project_asset_references,
            project::assets::rename_project_asset,
            project::assets::delete_project_asset,
            project::story::get_project_story,
            project::story::set_project_story,
            video_export::probe_ffmpeg_capabilities,
            video_export::export_start_session,
            video_export::export_write_chunk,
            video_export::export_push_video_batch,
            video_export::export_repeat_video_batch,
            video_export::export_upload_wav,
            video_export::export_finish_session,
            video_export::export_abort_session,
            window::open_editor,
            window::open_player,
        ]);

    builder = protocol::register_story_protocol(builder);

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    app.run(|app, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(sessions) = app.try_state::<video_export::VideoExportSessions>() {
                sessions.cleanup_all();
            }
            return;
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = event {
            let paths = urls
                .into_iter()
                .filter_map(|url| url.to_file_path().ok())
                .collect::<Vec<PathBuf>>();
            file_open::queue_paths(app, paths);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
    });
}
