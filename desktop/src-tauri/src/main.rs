#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod taskbar;

use std::{
    fs::{self, OpenOptions},
    io::{self, BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{atomic::{AtomicBool, Ordering}, Mutex},
    thread,
    time::Duration,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::NewWindowResponse,
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};

struct Host(Mutex<Child>);
static READY: AtomicBool = AtomicBool::new(false);
static EXITING: AtomicBool = AtomicBool::new(false);

fn root_dir() -> io::Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let dir = exe.parent().unwrap();
    if dir.join("desktop/host.py").is_file() {
        return Ok(dir.to_owned());
    }
    if cfg!(debug_assertions) {
        return Ok(Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2).unwrap().to_owned());
    }
    Err(io::Error::other("Поместите Genesect.exe рядом с папкой desktop"))
}

fn log(root: &Path, msg: &str) {
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(root.join("logs/desktop.log")) {
        let _ = writeln!(file, "{msg}");
    }
    if cfg!(debug_assertions) { eprintln!("{msg}"); }
}

fn restore(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn request_exit(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if READY.load(Ordering::Acquire) {
            let _ = window.eval("window.closeGenesect?.()");
        } else {
            app.exit(0);
        }
    }
}

// Run on the UI thread so Tao has installed ICON_SMALL before we read it.
fn set_window_icons(window: &tauri::WebviewWindow, icon: tauri::image::Image<'_>) -> Result<(), Box<dyn std::error::Error>> {
    use windows::{
        core::Owned,
        Win32::{
            Foundation::{LPARAM, WPARAM},
            UI::WindowsAndMessaging::{CopyIcon, SendMessageW, HICON, ICON_BIG, ICON_SMALL, WM_GETICON, WM_SETICON},
        },
    };

    // The single main window borrows ICON_BIG until we replace it. Tao owns
    // ICON_SMALL and can free it as soon as the next theme is applied.
    thread_local! {
        static TASKBAR_ICON: std::cell::Cell<Option<Owned<HICON>>> = const { std::cell::Cell::new(None) };
    }
    window.set_icon(icon)?;
    let hwnd = window.hwnd()?;
    // SAFETY: this is our live window. Only the copy belongs to us, and
    // WM_SETICON is synchronous, so the previous copy can be dropped afterwards.
    unsafe {
        let small = SendMessageW(hwnd, WM_GETICON, Some(WPARAM(ICON_SMALL as _)), None);
        let big = Owned::new(CopyIcon(HICON(small.0 as _))?);
        let handle = big.0 as isize;
        SendMessageW(hwnd, WM_SETICON, Some(WPARAM(ICON_BIG as _)), Some(LPARAM(handle)));
        TASKBAR_ICON.set(Some(big));
        if SendMessageW(hwnd, WM_GETICON, Some(WPARAM(ICON_BIG as _)), None).0 != handle {
            return Err(io::Error::other("Windows не обновила значок панели задач").into());
        }
    }
    Ok(())
}

fn start(app: &mut tauri::App, root: &Path, smoke: bool) -> Result<(), Box<dyn std::error::Error>> {
    let dev = cfg!(debug_assertions);
    let mut launch = Command::new(root.join("Backend/python_embeded/python.exe"));
    launch.current_dir(root).args(["-s", "-B", "-u", "-X", "utf8", "desktop/host.py"])
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .stdin(Stdio::piped()).stdout(Stdio::piped());
    if dev { launch.arg("--dev"); }
    if smoke { launch.arg("--smoke-test"); }
    if !dev {
        launch.stderr(OpenOptions::new().create(true).append(true).open(root.join("logs/desktop.log"))?);
    }
    let mut child = launch.spawn()?;
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let first = lines.next().transpose()?.ok_or_else(|| io::Error::other("Python не запустился"))?;
    let port: u16 = first.strip_prefix("PORT ").ok_or_else(|| io::Error::other("Нет адреса редактора"))?.parse()?;
    app.manage(Host(Mutex::new(child)));
    let url = tauri::Url::parse(&format!("http://127.0.0.1:{port}/"))?;
    let origin = url.origin();
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title(if dev { "Genesect · Dev" } else { "Genesect" })
        .inner_size(1400.0, 900.0).min_inner_size(800.0, 540.0)
        .center().maximized(!smoke).visible(!smoke).devtools(dev)
        .disable_drag_drop_handler()
        .on_navigation(move |next| next.origin() == origin)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    let tray_items = if !smoke {
        let show = MenuItem::with_id(app, "show", "Открыть Genesect", true, None::<&str>)?;
        let hide = MenuItem::with_id(app, "hide", "Свернуть в трей", true, None::<&str>)?;
        let exit = MenuItem::with_id(app, "exit", "Выход", true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&show, &hide, &exit])?;
        let tray = TrayIconBuilder::new().icon(app.default_window_icon().unwrap().clone())
            .tooltip("Genesect").menu(&menu).show_menu_on_left_click(false)
            .on_menu_event(|app, event| match event.id.as_ref() {
                "show" => restore(app),
                "hide" => { if let Some(w) = app.get_webview_window("main") { let _ = w.hide(); } }
                "exit" => { restore(app); request_exit(app); }
                _ => {}
            })
            .on_tray_icon_event(|tray, event| {
                if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
                    restore(tray.app_handle());
                }
            }).build(app)?;
        Some((tray, show))
    } else { None };
    let handle = app.handle().clone();
    let base = root.to_path_buf();
    thread::spawn(move || {
        for line in lines.map_while(Result::ok) {
            match line.as_str() {
                "THEME light" | "THEME dark" => {
                    let light = line == "THEME light";
                    let name = if light { "Manaphy" } else { "Genesect" };
                    let icon = if light {
                        tauri::include_image!("icons/manaphy.png")
                    } else {
                        handle.default_window_icon().unwrap().clone()
                    };
                    let title = if dev { format!("{name} · Dev") } else { name.to_owned() };
                    let _ = window.set_title(&title);
                    let target = window.clone();
                    let image = icon.clone().to_owned();
                    let root = base.clone();
                    if let Err(err) = window.run_on_main_thread(move || {
                        if let Err(err) = set_window_icons(&target, image) {
                            log(&root, &format!("Иконка {name}: {err}"));
                        }
                        if let Ok(hwnd) = target.hwnd() {
                            if let Err(err) = taskbar::update(hwnd, name, light) {
                                log(&root, &format!("Панель задач {name}: {err}"));
                            }
                        }
                    }) {
                        log(&base, &format!("Иконка {name}: {err}"));
                    }
                    let _ = window.set_theme(Some(if light { tauri::Theme::Light } else { tauri::Theme::Dark }));
                    if let Some((tray, show)) = &tray_items {
                        let _ = tray.set_icon(Some(icon));
                        let _ = tray.set_tooltip(Some(name));
                        let _ = show.set_text(format!("Открыть {name}"));
                    }
                }
                "LOADED" => {
                    READY.store(true, Ordering::Release);
                    if smoke {
                        log(&base, if dev {"Dev WebView OK"} else {"Release WebView OK"});
                        handle.exit(0);
                        return;
                    }
                }
                "BACKGROUND" => { let _ = window.hide(); }
                "EXIT" => { handle.exit(0); return; }
                #[cfg(debug_assertions)]
                "TOOLS" => {
                    if window.is_devtools_open() { window.close_devtools(); }
                    else { window.open_devtools(); }
                }
                _ => {}
            }
        }
        if !EXITING.load(Ordering::Acquire) {
            log(&base, "Прервано соединение с локальным сервером.");
            handle.exit(1);
        }
    });
    if smoke {
        let timeout = app.handle().clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_secs(30));
            if !READY.load(Ordering::Acquire) { timeout.exit(2); }
        });
    }
    Ok(())
}

fn main() {
    let root = root_dir().expect("Не найдена папка Genesect");
    let _ = fs::create_dir_all(root.join("logs"));
    let smoke = std::env::args().any(|a| a == "--smoke-test");
    let mut builder = tauri::Builder::default();
    if !smoke {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| restore(app)));
    }
    let result = builder.setup(move |app| {
        let result = start(app, &root, smoke);
        if let Err(ref err) = result { log(&root, &err.to_string()); }
        result
    }).on_window_event(|window, event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            request_exit(window.app_handle());
        }
    }).build(tauri::generate_context!()).expect("Не удалось запустить Genesect");
    let status = result.run_return(|app, event| {
        if let RunEvent::ExitRequested { .. } = event {
            if let Some(hwnd) = app.get_webview_window("main").and_then(|w| w.hwnd().ok()) {
                let _ = taskbar::clear(hwnd);
            }
        }
        if let RunEvent::Exit = event {
            EXITING.store(true, Ordering::Release);
            if let Some(host) = app.try_state::<Host>() {
                if let Ok(mut child) = host.0.lock() {
                    drop(child.stdin.take());
                    let _ = child.wait();
                }
            }
        }
    });
    std::process::exit(status);
}
