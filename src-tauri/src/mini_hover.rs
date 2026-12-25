//! macOS：小窗不在最前面时，网页收不到指针移入移出，由原生跟踪区补上。
//! 事件没送到时，小窗的按钮一直显示。

use std::cell::OnceCell;

use objc2::rc::Retained;
use objc2::{define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSEvent, NSTrackingArea, NSTrackingAreaOptions, NSView};
use objc2_foundation::{NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::mini_player::MINI_WINDOW_LABEL;

define_class!(
    // SAFETY: NSObject 没有额外的子类化要求，HoverOwner 也没有实现 Drop。
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = AppHandle]
    struct HoverOwner;

    unsafe impl NSObjectProtocol for HoverOwner {}

    impl HoverOwner {
        #[unsafe(method(mouseEntered:))]
        fn mouse_entered(&self, _event: &NSEvent) {
            self.report(true);
        }

        #[unsafe(method(mouseExited:))]
        fn mouse_exited(&self, _event: &NSEvent) {
            self.report(false);
        }
    }
);

impl HoverOwner {
    fn new(mtm: MainThreadMarker, app: AppHandle) -> Retained<Self> {
        let owner = Self::alloc(mtm).set_ivars(app);
        // SAFETY: NSObject 的 init 没有参数，总能成功。
        unsafe { msg_send![super(owner), init] }
    }

    fn report(&self, inside: bool) {
        let _ = self
            .ivars()
            .emit_to(MINI_WINDOW_LABEL, "mini-player-hover", inside);
    }
}

thread_local! {
    // 跟踪区不持有接收者。整个应用只用这一个，不随小窗开关释放，不会留下悬空指针。
    static OWNER: OnceCell<Retained<HoverOwner>> = const { OnceCell::new() };
}

/// 给刚建好的小窗装上跟踪区。它随窗口的视图一起释放，视图变大变小也自动跟着。
pub fn watch(window: &WebviewWindow) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        let (Some(mtm), Ok(view)) = (MainThreadMarker::new(), target.ns_view()) else {
            return;
        };
        // SAFETY: 现在在主线程上，窗口还在，指针就是它的内容视图。
        let Some(view) = (unsafe { view.cast::<NSView>().as_ref() }) else {
            return;
        };
        OWNER.with(|owner| {
            let owner = owner.get_or_init(|| HoverOwner::new(mtm, target.app_handle().clone()));
            // SAFETY: 接收者实现了 mouseEntered: 和 mouseExited:，并且一直存活；没有附带 userInfo。
            let area = unsafe {
                NSTrackingArea::initWithRect_options_owner_userInfo(
                    NSTrackingArea::alloc(),
                    NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(0.0, 0.0)),
                    NSTrackingAreaOptions::MouseEnteredAndExited
                        | NSTrackingAreaOptions::ActiveAlways
                        | NSTrackingAreaOptions::InVisibleRect,
                    Some(owner),
                    None,
                )
            };
            view.addTrackingArea(&area);
        });
    });
}
