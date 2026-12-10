mod commands;
mod file_kind;
mod single_instance;
mod text_codec;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 单实例交接必须在建窗口之前判定：设置里默认「双击文件 → 已运行窗口新开标签」，
    // 此时第二个进程只需把路径递过去就退出，不创建任何窗口（见 single_instance.rs）。
    match single_instance::claim() {
        single_instance::Claim::Forwarded => std::process::exit(0),
        // 主实例：监听线程立刻起来（不等窗口建好），后续双击的文件先入队
        single_instance::Claim::Primary(listener) => single_instance::serve(listener),
        single_instance::Claim::Independent => {}
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::open_file,
            commands::save_file,
            commands::save_unsaved_backup,
            commands::read_image_base64,
            commands::read_file_base64,
            commands::save_file_bytes,
            commands::save_files_bytes,
            commands::get_app_version,
            commands::get_platform,
            commands::open_external_url,
            commands::open_containing_folder,
            commands::list_supported_files,
            commands::list_directory,
            commands::read_config,
            commands::write_config,
            commands::load_signatures,
            commands::save_signatures,
            commands::get_initial_file,
            commands::take_pending_open,
            commands::open_new_instance,
            commands::register_file_associations,
            commands::get_file_association_state,
            commands::open_epub,
            commands::get_epub_chapter,
        ])
        .setup(move |app| {
            // 窗口已就绪：把 AppHandle 交给交接线程，此后收到的双击请求可即时聚焦 + 通知前端
            single_instance::attach(app.handle().clone());
            // 启动窗口：按「屏幕黄金分割」定尺寸并居中，隐藏态一步到位再显示，杜绝闪动，
            // 且窗口显示不再依赖前端 JS（否则 webview 任一初始化异常都会让窗口停在隐藏态，
            // 表现为「双击 exe 打不开」）。窗口在 tauri.conf.json 设为 visible:false。
            if let Some(win) = app.get_webview_window("main") {
                // 取主显示器（Result<Option<Monitor>>）；取不到则退而求其次取窗口所在显示器
                let monitor = app.primary_monitor().ok().flatten()
                    .or_else(|| win.current_monitor().ok().flatten());
                if let Some(monitor) = monitor {
                    let scale = monitor.scale_factor(); // 例如 150% 缩放 → 1.5
                    let screen_w = monitor.size().width as f64 / scale; // 逻辑像素宽
                    let screen_h = monitor.size().height as f64 / scale; // 逻辑像素高
                    let phi = 1.6180339887_f64;
                    // 窗口高 = 屏高黄金分割、窗口宽 = 屏宽黄金分割（逻辑像素）
                    let gw = (screen_w / phi).round().max(200.0) as u32;
                    let gh = (screen_h / phi).round().max(150.0) as u32;
                    let _ = win.set_size(tauri::LogicalSize::new(gw, gh));
                    let _ = win.center();
                }
                // 无论上面是否成功，都必须显示窗口，避免「双击 exe 打不开」
                let _ = win.show();
                let _ = win.set_focus();
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
