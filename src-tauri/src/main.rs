#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod hud;
mod open;
mod platform;
mod pty;
mod shell;
mod speech;
mod store;
mod ultron;

use serde::Serialize;
use tauri::{path::BaseDirectory, AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Startup {
    ui: serde_json::Value,
    home: String,
    /// xterm.js needs it to follow the Windows console's line wrapping.
    windows_build: Option<u32>,
    self_test: Option<String>,
}

/// Called once, when the page loads.
#[tauri::command]
fn startup(ptys: tauri::State<'_, pty::Ptys>, store: tauri::State<'_, store::Store>) -> Startup {
    // Shells of an earlier page have no window any more.
    ptys.close_all();
    Startup {
        ui: store.ui(),
        home: platform::home(),
        windows_build: cfg!(windows).then(|| sysinfo::System::kernel_version().ok()?.parse().ok()).flatten(),
        self_test: std::env::var("AMI_SELFTEST").ok(),
    }
}

/// The self-test's result: AMI_SELFTEST_REPORT names the file.
#[tauri::command]
fn self_test_done(app: AppHandle, report: serde_json::Value, exit: bool) -> Result<(), String> {
    let path = std::env::var("AMI_SELFTEST_REPORT").map_err(|e| e.to_string())?;
    std::fs::write(path, format!("{report:#}")).map_err(|e| e.to_string())?;
    if exit {
        app.exit(0);
    }
    Ok(())
}

/// The standard quit item ends the app without asking, so quitting closes the window instead.
#[cfg(target_os = "macos")]
fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    let quit = MenuItemBuilder::with_id("quit", "Quit Ami Terminal").accelerator("Cmd+Q").build(app)?;
    let ami = SubmenuBuilder::new(app, "Ami Terminal").about(None).separator().services().separator();
    let ami = ami.hide().hide_others().show_all().separator().item(&quit).build()?;
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().fullscreen().build()?;
    MenuBuilder::new(app).items(&[&ami, &edit, &window]).build()
}

fn self_test() -> bool {
    std::env::var_os("AMI_SELFTEST").is_some()
}

fn open_window(app: &tauri::App) -> tauri::Result<()> {
    let bounds = app.state::<store::Store>().bounds();
    let w = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("Ami Terminal")
        .min_inner_size(480.0, 300.0)
        .inner_size(1120.0, 720.0)
        .background_color(tauri::window::Color(7, 10, 18, 255))
        // A hidden page's timers run once a second. Drawing would then hold back every
        // program that prints, for example a build in a minimized window.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        // The self-test measures drawing, so nothing may cover it, but it doesn't take the keyboard.
        .always_on_top(self_test())
        .focused(!self_test())
        .disable_drag_drop_handler();
    #[cfg(target_os = "macos")]
    let w = w.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    let Some(b) = bounds else { return w.center().build().map(|_| ()) };
    // The screen it was on may be unplugged now.
    let (cx, cy) = (b.x + b.width / 2.0, b.y + 20.0);
    let visible = app.available_monitors()?.iter().any(|m| {
        let (at, size) = (m.position().to_logical::<f64>(m.scale_factor()), m.size().to_logical::<f64>(m.scale_factor()));
        (at.x..at.x + size.width).contains(&cx) && (at.y..at.y + size.height).contains(&cy)
    });
    let w = w.inner_size(b.width, b.height).maximized(b.maximized);
    if visible { w.position(b.x, b.y) } else { w.center() }.build().map(|_| ())
}

fn main() {
    let builder = tauri::Builder::default();
    // macOS itself hands files to the running app.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        open::hand_over(app, args.get(1).map(|a| std::path::Path::new(&cwd).join(a)));
    }));
    let app = builder
        .manage(pty::Ptys::default())
        .manage(hud::HudState::default())
        .manage(ultron::Ultron::default())
        .manage(open::Opened::default())
        .setup(|app| {
            app.manage(shell::ShellDir(app.path().resolve("shell", BaseDirectory::Resource)?));
            app.manage(store::Store::load(app.handle())?);
            #[cfg(target_os = "macos")]
            {
                app.set_menu(menu(app.handle())?)?;
                app.on_menu_event(|app, e| {
                    if let (true, Some(w)) = (e.id() == "quit", app.get_webview_window("main")) {
                        let _ = w.close();
                    }
                });
                if self_test() {
                    app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                }
            }
            open_window(app)?;
            // "Ami Terminal.exe" <folder>
            let here = std::env::current_dir().unwrap_or_default();
            open::hand_over(app.handle(), std::env::args_os().nth(1).map(|a| here.join(a)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            startup,
            self_test_done,
            store::state_save,
            pty::pty_open,
            pty::pty_write,
            pty::pty_ack,
            pty::pty_resize,
            pty::pty_close,
            pty::pty_info,
            shell::path_kind,
            shell::package_scripts,
            shell::git_branches,
            shell::folder_names,
            shell::shell_history,
            shell::open_external,
            open::paths_exist,
            open::open_path,
            open::take_opened,
            hud::hud_stats,
            hud::hud_git,
            hud::hud_servers,
            speech::speak,
            ultron::ultron_status,
            ultron::ultron_start,
            ultron::ultron_setup,
            ultron::ultron_ask,
            ultron::ultron_transcribe,
            ultron::ultron_knows_voice,
            ultron::ultron_learn_voice,
            ultron::ultron_forget_voice,
            ultron::ultron_cancel,
        ])
        .build(tauri::generate_context!())
        .expect("Ami Terminal could not start");
    app.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => open::hand_over(app, urls.iter().filter_map(|u| u.to_file_path().ok())),
        RunEvent::Exit => {
            app.state::<pty::Ptys>().close_all();
            app.state::<ultron::Ultron>().shutdown();
        }
        _ => {}
    });
}
