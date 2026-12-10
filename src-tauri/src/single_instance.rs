//! 单实例交接：双击关联文件时，把路径交给已在运行的窗口，由它新开一个标签。
//!
//! 只用标准库（loopback TCP）实现，不引入额外 crate：
//! - 首个进程：绑定 127.0.0.1:<按 exe 目录散列的端口>，作为「主实例」；
//! - 后续进程：连上去把路径发过去，收到 OK 应答即认为交接成功、直接退出，
//!   连窗口都不建（既快，也避免两个 WebView2 进程抢同一 user data 目录）；
//! - 用户把设置改成「打开到新窗口」，或端口被别的程序占着且握手失败 → 走独立启动，
//!   行为与早期版本一致（一个进程一个窗口）。
//!
//! 端口按 exe 所在目录散列：安装版与便携版各自成组，互不抢锁；同一份 exe 每次算出同一端口。

use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

/// 端口基址；实际端口 = 基址 + (exe 目录散列 % 150)。
const PORT_BASE: u16 = 47800;

/// 主实例已收下、但前端还没取走的待打开路径。
/// 第二个进程可能在前端注册 listen 之前就完成交接（例如连点两个文件），
/// 光靠事件会丢，这里先兜住，由 `take_pending_open` 在启动时取走。
static PENDING: OnceLock<Mutex<Vec<String>>> = OnceLock::new();

fn pending() -> &'static Mutex<Vec<String>> {
    PENDING.get_or_init(|| Mutex::new(Vec::new()))
}

/// 启动阶段的身份判定结果。
pub enum Claim {
    /// 自己是主实例，交出监听器（随即由 `serve` 起线程服务，不等窗口建好）。
    Primary(TcpListener),
    /// 已把请求交给主实例，本进程应立刻退出。
    Forwarded,
    /// 独立启动：用户选择了「新窗口」，或无法与主实例握手。
    Independent,
}

fn exe_dir() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    Some(exe.parent()?.to_path_buf())
}

/// exe 目录 → 固定端口（FNV-1a，小写后散列，避免盘符大小写不同算出两个端口）。
fn port_for(dir: &Path) -> u16 {
    let mut hash: u32 = 0x811c_9dc5;
    for b in dir.to_string_lossy().to_lowercase().bytes() {
        hash ^= b as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    PORT_BASE + (hash % 150) as u16
}

/// 设置里「双击文件时」是否落在已有窗口：配置键 openInExisting（默认 true）。
/// 配置文件与前端同源：exe 同目录 mojian.config.json。读不到 / 解析失败一律按默认 true。
fn prefers_existing_window(dir: &Path) -> bool {
    let path = dir.join("mojian.config.json");
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(_) => return true,
    };
    match serde_json::from_str::<serde_json::Value>(&text) {
        Ok(v) => v.get("openInExisting").and_then(|x| x.as_bool()).unwrap_or(true),
        Err(_) => true,
    }
}

/// 启动时判定身份：能绑端口 = 主实例；绑不上再看用户偏好决定「交接」还是「自己开」。
pub fn claim() -> Claim {
    let dir = match exe_dir() {
        Some(d) => d,
        None => return Claim::Independent,
    };
    let addr = format!("127.0.0.1:{}", port_for(&dir));
    match TcpListener::bind(&addr) {
        Ok(listener) => Claim::Primary(listener),
        Err(_) => {
            // 绑不上：可能是主实例在跑（含它刚退出、端口还在 TIME_WAIT），也可能是别的程序占了口。
            if !prefers_existing_window(&dir) {
                return Claim::Independent;
            }
            if forward(&addr, crate::commands::initial_file()) {
                Claim::Forwarded
            } else {
                Claim::Independent
            }
        }
    }
}

/// 把本次启动的文件路径（没有则为「聚焦窗口」请求）发给主实例，等一句 OK。
/// 任何一步失败都返回 false —— 调用方据此退回独立启动，绝不吞掉用户要打开的文件。
fn forward(addr: &str, path: Option<String>) -> bool {
    let mut stream = match TcpStream::connect(addr) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
    let line = match &path {
        Some(p) => format!("OPEN {}\n", p),
        None => String::from("FOCUS\n"),
    };
    if stream.write_all(line.as_bytes()).is_err() {
        return false;
    }
    let _ = stream.flush();
    let mut reply = String::new();
    match BufReader::new(stream).read_line(&mut reply) {
        Ok(n) => n > 0 && reply.trim() == "OK",
        Err(_) => false,
    }
}

/// 主实例侧：常驻线程接收交接请求 → 加进待办队列 → 通知前端 → 把窗口提上来。
/// 注意：线程在建窗口之前就起来，因此即使窗口还在初始化（WebView 首次创建较慢），
/// 也能立刻应答 OK 并把路径存进队列，不会让第二个进程干等超时后另开一个窗口。
pub fn serve(listener: TcpListener) {
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            handle(stream);
        }
    });
}

/// 前端窗口就绪后把 AppHandle 挂上：之后再来的请求才能顺手聚焦 / 发事件。
pub fn attach(app: tauri::AppHandle) {
    if let Ok(mut slot) = app_slot().lock() {
        *slot = Some(app);
    }
}

fn app_slot() -> &'static Mutex<Option<tauri::AppHandle>> {
    static SLOT: OnceLock<Mutex<Option<tauri::AppHandle>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

fn handle(stream: TcpStream) {
    use tauri::Emitter;
    if stream.set_read_timeout(Some(Duration::from_secs(3))).is_err() {
        return;
    }
    let mut writer = match stream.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    };
    let mut line = String::new();
    if BufReader::new(stream).read_line(&mut line).is_err() {
        return;
    }
    let path = parse_line(&line);
    if let Some(p) = &path {
        // 先入队再应答：保证「主实例说 OK」时路径一定不会丢（前端可能还没开始监听事件）
        if let Ok(mut q) = pending().lock() {
            q.push(p.clone());
        }
    }
    let _ = writer.write_all(b"OK\n");
    let _ = writer.flush();
    // 窗口可能还没建好：取不到 AppHandle 就到此为止，路径已在队列里，前端启动时会取走
    let app = match app_slot().lock() {
        Ok(slot) => slot.clone(),
        Err(_) => None,
    };
    if let Some(app) = app {
        focus_window(&app);
        let _ = app.emit(
            "mojian://external-open",
            serde_json::json!({ "path": path }),
        );
    }
}

/// 把用户当前正在用的窗口提到前台（多窗口场景优先聚焦已激活的那个，否则回到主窗口）。
fn focus_window(app: &tauri::AppHandle) {
    use tauri::Manager;
    let windows = app.webview_windows();
    let mut target = windows.values().find(|w| w.is_focused().unwrap_or(false)).cloned();
    if target.is_none() {
        target = app.get_webview_window("main").or_else(|| windows.values().next().cloned());
    }
    if let Some(w) = target {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 解析一行请求：`OPEN <path>` → Some(路径)；`FOCUS` / 空行 / 其它 → None（仅请求聚焦）。
/// 单独拆出来是为了可单测：协议错一位就会让「双击文件」静默变成「只把窗口提上来」。
fn parse_line(line: &str) -> Option<String> {
    let line = line.trim_end_matches(['\r', '\n']);
    line.strip_prefix("OPEN ")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// 取走待打开队列（前端启动时调用一次；之后靠 mojian://external-open 事件）。
pub fn take_pending() -> Vec<String> {
    match pending().lock() {
        Ok(mut q) => std::mem::take(&mut *q),
        Err(_) => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_open_and_focus() {
        assert_eq!(parse_line("OPEN C:\\a\\b.md\n"), Some("C:\\a\\b.md".to_string()));
        assert_eq!(parse_line("OPEN D:\\文档\\甲.md\r\n"), Some("D:\\文档\\甲.md".to_string()));
        assert_eq!(parse_line("FOCUS\n"), None);
        assert_eq!(parse_line("OPEN \n"), None);
    }

    #[test]
    fn forward_handshake_roundtrip() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut got = String::new();
            BufReader::new(s.try_clone().unwrap()).read_line(&mut got).unwrap();
            s.write_all(b"OK\n").unwrap();
            got
        });
        assert!(forward(&addr, Some("C:\\tmp\\x.md".to_string())));
        assert_eq!(parse_line(&server.join().unwrap()), Some("C:\\tmp\\x.md".to_string()));
    }

    #[test]
    fn forward_fails_when_no_peer() {
        // 无人监听的端口 → forward 必须返回 false，调用方据此退回「自己开窗口」，
        // 绝不静默吞掉用户要打开的文件
        let probe = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = probe.local_addr().unwrap().to_string();
        drop(probe);
        assert!(!forward(&addr, Some("C:\\tmp\\x.md".to_string())));
    }

    #[test]
    fn port_stable_and_scoped() {
        let a = port_for(Path::new("D:\\App\\Mojian"));
        let b = port_for(Path::new("d:\\app\\mojian"));   // 大小写不敏感 → 同端口
        let c = port_for(Path::new("C:\\Other\\Mojian"));
        assert_eq!(a, b);
        assert!((PORT_BASE..PORT_BASE + 150).contains(&a));
        assert_ne!(a, c);
    }
}
