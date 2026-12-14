#[cfg(desktop)]
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use tauri::AppHandle;
#[cfg(desktop)]
use tauri::utils::config::BackgroundThrottlingPolicy;
#[cfg(desktop)]
use tauri::{Emitter, Manager, WebviewUrl};

// Must match `app.windows[0].additionalBrowserArgs` in `tauri.conf.json` verbatim:
// WebView2 requires all windows sharing a user data directory to pass identical browser args.
#[cfg(desktop)]
const WINDOWS_ADDITIONAL_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-renderer-backgrounding --disable-background-timer-throttling --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required";

#[tauri::command]
// Keep dynamic window commands async. A synchronous command can deadlock while
// WebView2 waits for COM callbacks on Windows during WebviewWindowBuilder::build.
pub async fn open_editor(app: AppHandle, project_name: String) -> Result<(), String> {
    log::info!(
        target: "backend::window",
        "open_editor requested project={project_name}"
    );

    #[cfg(mobile)]
    {
        let _ = app;
        log::info!(
            target: "backend::window",
            "open_editor ignored on mobile; frontend should navigate in-app"
        );
        return Ok(());
    }

    #[cfg(desktop)]
    {
        open_labeled_window(
            &app,
            "editor",
            "MySekaiStoryteller - Editor",
            "src/windows/editor/index.html",
            &project_name,
            WindowChrome::Editor,
        )
        .await
    }
}

#[tauri::command]
// See open_editor: player window creation has the same WebView2 constraint.
pub async fn open_player(app: AppHandle, project_name: String) -> Result<(), String> {
    log::info!(
        target: "backend::window",
        "open_player requested project={project_name}"
    );

    #[cfg(mobile)]
    {
        let _ = app;
        log::info!(
            target: "backend::window",
            "open_player ignored on mobile; frontend should navigate in-app"
        );
        return Ok(());
    }

    #[cfg(desktop)]
    {
        open_labeled_window(
            &app,
            "player",
            "MySekaiStoryteller - Player",
            "src/windows/player/index.html",
            &project_name,
            WindowChrome::Player,
        )
        .await
    }
}

#[cfg(desktop)]
enum WindowChrome {
    Editor,
    Player,
}

#[cfg(desktop)]
async fn open_labeled_window(
    app: &AppHandle,
    label: &str,
    title: &str,
    html_path: &str,
    project_name: &str,
    chrome: WindowChrome,
) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(label) {
        window.set_focus().map_err(|error| {
            log::error!(target: "backend::window", "{label} focus failed: {error}");
            error.to_string()
        })?;
        window
            .emit("project-changed", &project_name)
            .map_err(|error| {
                log::error!(target: "backend::window", "{label} emit failed: {error}");
                error.to_string()
            })?;
        // The main window can have been brought back (for example by opening a project file
        // from the OS), so hide it again when another project goes into the editor.
        if matches!(chrome, WindowChrome::Editor) {
            hide_main_window(app);
        }
        log::info!(target: "backend::window", "{label} reused existing window");
        return Ok(());
    }

    let url = WebviewUrl::App(project_window_url(html_path, project_name).into());
    let builder = tauri::WebviewWindowBuilder::new(app, label, url)
        .title(title)
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .additional_browser_args(WINDOWS_ADDITIONAL_BROWSER_ARGS);

    let builder = match chrome {
        WindowChrome::Editor => builder.inner_size(1280.0, 720.0),
        WindowChrome::Player => builder
            .inner_size(1280.0, 720.0)
            .resizable(false)
            .decorations(false),
    };

    let window = builder.build().map_err(|error: tauri::Error| {
        log::error!(target: "backend::window", "{label} build failed: {error}");
        error.to_string()
    })?;

    // Edits made in the main window (models, settings) are not synced into a running editor,
    // so the main window stays out of the way until the editor is closed.
    if matches!(chrome, WindowChrome::Editor) {
        hide_main_window(app);
        let app_handle = app.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                show_main_window(&app_handle);
            }
        });
    }

    log::info!(target: "backend::window", "{label} created window");
    Ok(())
}

#[cfg(desktop)]
fn hide_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if let Err(error) = window.hide() {
            log::warn!(target: "backend::window", "main window hide failed: {error}");
        }
    }
}

#[cfg(desktop)]
fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if let Err(error) = window.show().and_then(|()| window.set_focus()) {
            log::warn!(target: "backend::window", "main window show failed: {error}");
        }
    }
}

#[cfg(desktop)]
fn project_window_url(path: &str, project_name: &str) -> String {
    format!(
        "{path}?project={}",
        utf8_percent_encode(project_name, NON_ALPHANUMERIC)
    )
}
