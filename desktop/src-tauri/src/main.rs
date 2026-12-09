#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const QUICK_LOOKUP_SHORTCUT: &str = "CommandOrControl+Shift+J";

#[derive(Debug, PartialEq, Eq)]
enum WindowCloseAction {
    ExitApp,
    HideWindow,
    Default,
}

fn window_close_action(label: &str) -> WindowCloseAction {
    match label {
        "main" => WindowCloseAction::ExitApp,
        "quick-lookup" => WindowCloseAction::HideWindow,
        _ => WindowCloseAction::Default,
    }
}

fn toggle_quick_lookup(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("quick-lookup") else {
        return;
    };
    if window.is_visible().unwrap_or(false) {
        let _ = window.hide();
    } else {
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit_to("quick-lookup", "quick-lookup:open", ());
    }
}

fn main() {
    let context = tauri::generate_context!();
    let updater_configured = context.config().plugins.0.contains_key("updater");

    let mut app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_quick_lookup(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_process::init())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                match window_close_action(window.label()) {
                    WindowCloseAction::ExitApp => {
                        window.app_handle().exit(0);
                    }
                    WindowCloseAction::HideWindow => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    WindowCloseAction::Default => {}
                }
            }
        })
        .setup(|app| {
            // Gracefully ignore OS/CI shortcut conflicts so startup and smoke tests never fail.
            if let Err(err) = app.global_shortcut().register(QUICK_LOOKUP_SHORTCUT) {
                eprintln!("quick-lookup shortcut registration skipped: {err}");
            }
            Ok(())
        });

    if updater_configured {
        app = app.plugin(tauri_plugin_updater::Builder::new().build());
    }

    app.run(context).expect("could not run Luyện JLPT N4");
}

#[cfg(test)]
mod tests {
    use super::{window_close_action, WindowCloseAction};

    #[test]
    fn main_window_close_exits_app() {
        assert_eq!(window_close_action("main"), WindowCloseAction::ExitApp);
    }

    #[test]
    fn quick_lookup_close_hides_window() {
        assert_eq!(
            window_close_action("quick-lookup"),
            WindowCloseAction::HideWindow
        );
    }

    #[test]
    fn other_window_close_uses_default() {
        assert_eq!(window_close_action("other"), WindowCloseAction::Default);
    }
}
