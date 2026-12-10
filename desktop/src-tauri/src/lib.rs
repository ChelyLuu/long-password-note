use tauri::Manager;

/// 未注册 AUMID 的 Win32 应用发 toast 时，notify-rust 会退回 PowerShell 的 AUMID，
/// 通知标题就变成「Windows PowerShell」。这里统一登记一个属于本应用的 AUMID。
#[cfg(windows)]
const AUMID_FALLBACK: &str = "com.long.passwordnote";

#[cfg(windows)]
mod toast_identity {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    #[link(name = "shell32")]
    extern "system" {
        fn SetCurrentProcessExplicitAppUserModelID(app_id: *const u16) -> i32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn RegSetKeyValueW(
            hkey: isize,
            sub_key: *const u16,
            value_name: *const u16,
            ty: u32,
            data: *const u8,
            cb_data: u32,
        ) -> i32;
    }

    const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as isize;
    const REG_SZ: u32 = 1;

    fn set_string(sub_key: &str, value_name: &str, data: &str) {
        let sub = wide(sub_key);
        let name = wide(value_name);
        let text = wide(data);
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                sub.as_ptr(),
                name.as_ptr(),
                REG_SZ,
                text.as_ptr() as *const u8,
                (text.len() * 2) as u32,
            );
        }
    }

    /// 把 AppUserModelID 的显示名/图标登记到当前用户（HKCU，无需管理员）。
    /// Windows 显示 toast 头部时按这个键解析应用名，未登记则显示原始 ID。
    pub fn register(aumid: &str, display_name: &str, icon: Option<&str>) {
        let id = wide(aumid);
        unsafe { SetCurrentProcessExplicitAppUserModelID(id.as_ptr()) };
        let sub_key = format!(r"Software\Classes\AppUserModelId\{aumid}");
        set_string(&sub_key, "DisplayName", display_name);
        if let Some(path) = icon {
            set_string(&sub_key, "IconUri", path);
        }
    }
}

#[cfg(windows)]
fn hello_check(
    require_verification: bool,
    message: &str,
    hwnd: Option<isize>,
) -> Result<bool, String> {
    use windows::core::HSTRING;
    use windows::Security::Credentials::UI::{
        UserConsentVerifier, UserConsentVerificationResult, UserConsentVerifierAvailability,
    };
    use windows::Win32::System::WinRT::{
        IUserConsentVerifierInterop, RoGetActivationFactory, RoInitialize, RO_INIT_MULTITHREADED,
    };
    use windows_future::IAsyncOperation;
    // 线程池线程默认未初始化 WinRT；用 MTA 可避免 STA 上阻塞 .get() 导致异步回调无法泵出。
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
    }
    let availability = UserConsentVerifier::CheckAvailabilityAsync()
        .map_err(|e| e.to_string())?
        .get()
        .map_err(|e| e.to_string())?;
    if availability != UserConsentVerifierAvailability::Available {
        return Ok(false);
    }
    if !require_verification {
        return Ok(true);
    }
    let hwnd = hwnd.ok_or_else(|| "窗口句柄不可用".to_string())?;
    let hwnd = windows::Win32::Foundation::HWND(hwnd as *mut std::ffi::c_void);
    let message = HSTRING::from(message);
    unsafe {
        let factory = HSTRING::from("Windows.Security.Credentials.UI.UserConsentVerifier");
        let interop: IUserConsentVerifierInterop = RoGetActivationFactory(&factory)
            .map_err(|e| format!("获取 IUserConsentVerifierInterop 失败：{e}"))?;
        // 桌面程序必须把主窗口 HWND 传给 UserConsentVerifier，
        // UWP 风格的 RequestVerificationAsync 在无窗口上下文时会失败。
        let operation: IAsyncOperation<UserConsentVerificationResult> = interop
            .RequestVerificationForWindowAsync(hwnd, &message)
            .map_err(|e| format!("请求 Windows Hello 验证失败：{e}"))?;
        let result: UserConsentVerificationResult = operation.get().map_err(|e| e.to_string())?;
        Ok(result == UserConsentVerificationResult::Verified)
    }
}

/// 设备是否支持并已配置 Windows Hello（指纹 / 人脸 / PIN）。
#[tauri::command]
async fn hello_available() -> Result<bool, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(|| hello_check(false, "", None))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        Ok(false)
    }
}

/// 弹出 Windows Hello 验证，返回用户是否通过验证。
#[tauri::command]
async fn hello_verify(window: tauri::Window, message: String) -> Result<bool, String> {
    #[cfg(windows)]
    {
        // Tauri 使用 windows 0.62，项目直接依赖 windows 0.61；按原始指针值跨线程传递后再重建。
        let raw_hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        tauri::async_runtime::spawn_blocking(move || hello_check(true, &message, Some(raw_hwnd)))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        let _ = message;
        Ok(false)
    }
}

/// 发送系统通知。Windows 侧显式带上本应用的 AppUserModelID：
/// 通知插件的 JS 接口在 exe 位于 target/debug|release 时会跳过 app_id，
/// 最终落到 notify-rust 的默认值（PowerShell 的 AUMID），标题就显示成「Windows PowerShell」。
#[tauri::command]
async fn os_notify(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        let app_id = app.config().identifier.clone();
        tauri::async_runtime::spawn_blocking(move || {
            notify_rust::Notification::new()
                .app_id(&app_id)
                .summary(&title)
                .body(&body)
                // notify-rust 在 Windows 上把未设置 sound_name 转成 .sound(None)，
                // 底层 tauri-winrt-notification 因此生成 <audio silent="true"/>：通知能显示但完全无声。
                // 显式指定 Default 才会写入 <audio src="ms-winsoundevent:Notification.Default"/>。
                .sound_name("Default")
                .show()
                .map(|_| ())
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        use tauri_plugin_notification::NotificationExt;
        app.notification()
            .builder()
            .title(title)
            .body(body)
            .show()
            .map_err(|e| e.to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 单实例插件必须最先注册：重复启动时激活已有窗口并直接退出新进程，避免开出第二个窗口。
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                // 不调用 show()，避免打断首启时「隐藏态恢复尺寸 → 居中 → 显示」的流程。
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![hello_available, hello_verify, os_notify])
        .setup(|app| {
            // 登记通知身份：不登记时 Windows 会把 toast 归到「Windows PowerShell」名下
            #[cfg(windows)]
            {
                let config = app.config();
                let aumid = if config.identifier.is_empty() {
                    AUMID_FALLBACK.to_string()
                } else {
                    config.identifier.clone()
                };
                let display = config
                    .product_name
                    .clone()
                    .unwrap_or_else(|| "龙密记".to_string());
                // 通知头部的图标：首次运行把内置图标落到本地数据目录，之后复用
                let mut icon_path: Option<String> = None;
                if let Ok(dir) = app.path().app_local_data_dir() {
                    let _ = std::fs::create_dir_all(&dir);
                    let icon = dir.join("toast-icon.png");
                    if !icon.exists() {
                        let _ = std::fs::write(&icon, include_bytes!("../icons/icon.png"));
                    }
                    if icon.exists() {
                        icon_path = Some(icon.display().to_string());
                    }
                }
                toast_identity::register(&aumid, &display, icon_path.as_deref());
            }
            // 主窗口以 visible:false 创建，由前端恢复尺寸并居中后显示。
            // 兜底：若前端脚本异常未能显示，2 秒后强制显示，避免窗口永久隐藏。
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(2));
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.show();
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Long Password Note");
}
