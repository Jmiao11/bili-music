use super::{eval, hide_main, main_window, quit, HideCheck, HIDE_INTERVAL, PHASE};
use objc2::runtime::{AnyObject, Imp, Sel};
use objc2::{ffi, msg_send, sel, MainThreadMarker};
use objc2_app_kit::{
    NSApplication, NSApplicationTerminateReply as Reply, NSWindow,
    NSWindowDidExitFullScreenNotification, NSWindowStyleMask,
};
use objc2_foundation::{
    NSAppleEventDescriptor, NSAppleEventManager, NSNotification, NSNotificationCenter,
};
use std::sync::OnceLock;
use tauri::menu::{
    Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Manager, WebviewWindow, Wry};
use tokio::time::Instant;

static APP: OnceLock<AppHandle> = OnceLock::new();

pub(crate) fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let settings = MenuItemBuilder::with_id("settings", "设置…")
        .accelerator("Cmd+,")
        .build(app)?;
    let exit = MenuItemBuilder::with_id("exit", "退出 Bili Music")
        .accelerator("Cmd+Q")
        .build(app)?;
    let application = SubmenuBuilder::new(app, "Bili Music")
        .about_with_text("关于 Bili Music", None)
        .separator()
        .item(&settings)
        .separator()
        .services_with_text("服务")
        .separator()
        .hide_with_text("隐藏 Bili Music")
        .hide_others_with_text("隐藏其他")
        .show_all_with_text("全部显示")
        .separator()
        .item(&exit)
        .build()?;
    let edit = SubmenuBuilder::new(app, "编辑")
        .undo_with_text("撤销")
        .redo_with_text("重做")
        .separator()
        .cut_with_text("剪切")
        .copy_with_text("拷贝")
        .paste_with_text("粘贴")
        .select_all_with_text("全选")
        .build()?;
    let window = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, "窗口")
        .minimize_with_text("最小化")
        .close_window_with_text("关闭窗口")
        .separator()
        .text("show", "显示主窗口")
        .build()?;
    let help = SubmenuBuilder::with_id(app, HELP_SUBMENU_ID, "帮助")
        .text("shortcuts", "键盘快捷键")
        .build()?;
    MenuBuilder::new(app)
        .items(&[&application, &edit, &window, &help])
        .build()
}

pub(super) fn open_settings(app: &AppHandle, action: &str) {
    crate::main_window::wake(app);
    let script = if action == "shortcuts" {
        "window.desktopShell?.openSettings('shortcuts')"
    } else {
        "window.desktopShell?.openSettings()"
    };
    if let Err(error) = eval(app, script) {
        log_failure!("[menu] 打开设置失败：{error}");
    }
}

fn quit_reason(value: &NSAppleEventDescriptor) -> u32 {
    match value.enumCodeValue() {
        0 => value.typeCodeValue(),
        code => code,
    }
}

extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: &NSApplication) -> Reply {
    let reason = NSAppleEventManager::sharedAppleEventManager()
        .currentAppleEvent()
        .and_then(|event| {
            // SAFETY: kAEQuitReason 是四字节 AEKeyword，返回可空的 NSAppleEventDescriptor。
            let value: Option<objc2::rc::Retained<NSAppleEventDescriptor>> = unsafe {
                msg_send![&event, attributeDescriptorForKeyword: u32::from_be_bytes(*b"why?")]
            };
            value
        })
        .as_deref()
        .map(quit_reason);
    if super::Phase::terminate_now(reason) {
        return Reply::TerminateNow;
    }
    quit(APP.get().unwrap());
    Reply::TerminateCancel
}

extern "C-unwind" fn did_exit_fullscreen(_: &AnyObject, _: Sel, _: &NSNotification) {
    if PHASE.lock().unwrap().take_pending_hide() {
        if let Err(error) = main_window(APP.get().unwrap()).and_then(|main| hide_main(&main)) {
            log_failure!("[desktop] 退出全屏后隐藏主窗口失败：{error}");
        }
    }
}

pub(crate) fn cancel_pending_hide() {
    PHASE.lock().unwrap().take_pending_hide();
}

pub(super) fn schedule_hide_check(main: WebviewWindow, deadline: Instant) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep_until(deadline.min(Instant::now() + HIDE_INTERVAL)).await;
        let app = main.app_handle().clone();
        if let Err(error) = app.run_on_main_thread(move || {
            // tao 在动画开始前就更新了目标状态。通知丢失时，直接查 AppKit 的窗口样式。
            let fullscreen = match main.ns_window() {
                // SAFETY: 在主线程同步读取主窗口的 NSWindow，不保存原生指针。
                Ok(window) => unsafe { &*window.cast::<NSWindow>() }
                    .styleMask()
                    .contains(NSWindowStyleMask::FullScreen),
                Err(error) => {
                    log_failure!("[desktop] 无法确认全屏状态：{error}");
                    true
                }
            };
            let action = PHASE
                .lock()
                .unwrap()
                .check_hide(deadline, Instant::now(), fullscreen);
            match action {
                HideCheck::Retry => schedule_hide_check(main, deadline),
                HideCheck::Hide => {
                    if let Err(error) = hide_main(&main) {
                        log_failure!("[desktop] 退出全屏后隐藏主窗口失败：{error}");
                    }
                }
                HideCheck::Stop => {}
            }
        }) {
            PHASE.lock().unwrap().hide_timeout(deadline, true);
            log_failure!("[desktop] 无法核实全屏退出：{error}");
        }
    });
}

pub(crate) fn install(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let mtm = MainThreadMarker::new().ok_or("必须在主线程安装应用菜单")?;
    let ns_app = NSApplication::sharedApplication(mtm);
    let delegate = ns_app.delegate().ok_or("缺少应用代理")?;
    let object: &AnyObject = (*delegate).as_ref();
    let class = std::ptr::from_ref(object.class()).cast_mut();
    APP.set(app.handle().clone())
        .map_err(|_| "重复安装应用菜单")?;
    // SAFETY: tao 0.35.3 未实现退出询问。仅添加方法，保留原代理；64 位 NSUInteger 编码为 Q。
    unsafe {
        let terminate = std::mem::transmute::<
            extern "C-unwind" fn(&AnyObject, Sel, &NSApplication) -> Reply,
            Imp,
        >(should_terminate);
        if ffi::class_addMethod(
            class,
            sel!(applicationShouldTerminate:),
            terminate,
            c"Q@:@".as_ptr(),
        )
        .as_bool()
        {
            // 重新设置代理，让 AppKit 刷新可选方法缓存。
            ns_app.setDelegate(None);
            ns_app.setDelegate(Some(&delegate));
        } else {
            log_failure!("[desktop] 无法安装 macOS 退出处理");
        }
    }

    let main = main_window(app.handle())?;
    let window = main.ns_window()?;
    // SAFETY: 代理与应用同寿命，通知只来自仍由 main 持有的主窗口。
    unsafe {
        let selector = sel!(biliMainDidExitFullScreen:);
        let handler = std::mem::transmute::<
            extern "C-unwind" fn(&AnyObject, Sel, &NSNotification),
            Imp,
        >(did_exit_fullscreen);
        if !ffi::class_addMethod(class, selector, handler, c"v@:@".as_ptr()).as_bool() {
            return Err("无法安装全屏通知".into());
        }
        NSNotificationCenter::defaultCenter().addObserver_selector_name_object(
            object,
            selector,
            Some(NSWindowDidExitFullScreenNotification),
            Some(&*window.cast::<AnyObject>()),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_quit_accepts_enum_and_type_descriptors() {
        let shutdown = u32::from_be_bytes(*b"shut");
        for descriptor in [
            NSAppleEventDescriptor::descriptorWithEnumCode(shutdown),
            NSAppleEventDescriptor::descriptorWithTypeCode(shutdown),
        ] {
            assert_eq!(quit_reason(&descriptor), shutdown);
        }
    }
}
