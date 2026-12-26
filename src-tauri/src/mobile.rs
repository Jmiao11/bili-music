//! 手机和电脑的分界。公共业务不进这里，只放系统能力和「还没做完」的说明。

pub(crate) const PLAY_LATER: &str = "手机端由系统播放服务负责播放，暂不支持此操作";
#[cfg(all(mobile, not(target_os = "android")))]
pub(crate) const LOGIN_LATER: &str = "手机版还不能登录，正在开发";
const NO_QR: &str = "手机上请用 B 站登录页登录";
#[cfg(all(mobile, not(target_os = "android")))]
pub(crate) const SYNC_LATER: &str = "手机版还不能云同步，正在开发";
pub(crate) const FILE_LATER: &str = "手机版还不能导入导出文件，正在开发";

/// 手机上还没做完的命令。前端点到时已经先提示，这里兜底，漏掉的入口也不会静默失败。
fn unready(command: &str) -> Option<&'static str> {
    Some(match command {
        #[cfg(all(mobile, not(target_os = "android")))]
        "prepare_video" | "release_video" => PLAY_LATER,
        "prepare_audio" | "cache_track_audio" | "analyze_track_loudness" => PLAY_LATER,
        "account_qr_generate" | "account_qr_poll" => NO_QR,
        #[cfg(all(mobile, not(target_os = "android")))]
        "save_sync_config" | "set_sync_auto_settings" | "test_sync_connection" | "sync_now" => {
            SYNC_LATER
        }
        "export_data" | "import_data" | "export_diagnostics" | "choose_background_image" => {
            FILE_LATER
        }
        "open_mini_player" => "手机上没有小窗",
        _ => return None,
    })
}

pub(crate) fn restrict_unready<R: tauri::Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| match unready(invoke.message.command()) {
        Some(reason) if cfg!(mobile) => {
            invoke.resolver.reject(reason);
            true
        }
        _ => handler(invoke),
    }
}

#[tauri::command]
pub(crate) async fn video_network_metered() -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        #[derive(serde::Deserialize)]
        struct Network {
            metered: bool,
        }
        Ok(android::wait::<Network>("videoNetwork").await?.metered)
    }
    #[cfg(not(target_os = "android"))]
    Ok(false)
}

#[tauri::command]
pub(crate) fn set_stage_fullscreen(full: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return android::call("setStageFullscreen", serde_json::json!({ "full": full }));
    #[cfg(not(target_os = "android"))]
    {
        let _ = full;
        Ok(())
    }
}

/// 去系统里允许后台活动，只有安卓会调用。
#[tauri::command]
pub(crate) async fn open_background_settings() -> Result<(), String> {
    #[cfg(target_os = "android")]
    return android::wait("openBackgroundSettings").await;
    #[cfg(not(target_os = "android"))]
    Ok(())
}

/// 状态栏和手势条的图标跟着界面深浅走，电脑上没有。
#[tauri::command]
pub(crate) fn set_system_bars(light: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return android::call("setBars", serde_json::json!({ "light": light }));
    #[cfg(not(target_os = "android"))]
    {
        let _ = light;
        Ok(())
    }
}

#[cfg(target_os = "android")]
pub(crate) mod android {
    use jni::objects::{JObject, JString};
    use jni::JNIEnv;
    use std::sync::OnceLock;
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::Wry;

    static SYSTEM: OnceLock<PluginHandle<Wry>> = OnceLock::new();

    /// 系统能力都在 Kotlin 的 SystemPlugin 里。
    pub(crate) fn plugin() -> TauriPlugin<Wry> {
        Builder::new("system")
            .setup(|_, api| {
                let _ = SYSTEM.set(api.register_android_plugin("com.bili.music", "SystemPlugin")?);
                Ok(())
            })
            .build()
    }

    /// 不跑任何退出清理，立即结束界面进程；播放服务在另一个进程，不受影响。
    pub(crate) fn quit() -> ! {
        extern "C" {
            fn _exit(code: i32) -> !;
        }
        unsafe { _exit(0) }
    }

    pub(crate) fn call<T: serde::de::DeserializeOwned>(
        command: &str,
        payload: impl serde::Serialize,
    ) -> Result<T, String> {
        SYSTEM
            .get()
            .ok_or("系统组件还没有就绪")?
            .run_mobile_plugin(command, payload)
            .map_err(|error| error.to_string())
    }

    /// 要等用户操作完才返回的能力，不能占着线程。
    pub(crate) async fn wait<T: serde::de::DeserializeOwned>(command: &str) -> Result<T, String> {
        SYSTEM
            .get()
            .ok_or("系统组件还没有就绪")?
            .run_mobile_plugin_async(command, ())
            .await
            .map_err(|error| error.to_string())
    }

    /// MainActivity 在 Tauri 启动前调用，交出应用私有目录。
    #[no_mangle]
    pub extern "system" fn Java_com_bili_music_MainActivity_setDataDir(
        mut env: JNIEnv,
        _activity: JObject,
        path: JString,
    ) {
        if let Ok(path) = env.get_string(&path) {
            bilibili_music_core::set_user_data_base(String::from(path).into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::unready;

    #[test]
    fn android_accepts_video_and_remote_audio_but_not_web_audio() {
        assert!(unready("prepare_audio").is_some());
        for name in [
            "prepare_video",
            "release_video",
            "playback_remote",
            "playback_snapshot",
            "playback_watch",
            "merge_playback_journal",
        ] {
            assert_eq!(unready(name), None);
        }
    }

    #[test]
    fn unfinished_commands_have_a_reason_and_browsing_stays_available() {
        for command in ["prepare_audio", "account_qr_generate", "export_data"] {
            assert!(unready(command).is_some(), "{command}");
        }
        for command in [
            "search_videos",
            "list_favorites",
            "create_playlist",
            "get_sync_status",
            "save_sync_config",
            "set_sync_auto_settings",
            "test_sync_connection",
            "sync_now",
            "clear_sync_credentials",
        ] {
            assert_eq!(unready(command), None, "{command}");
        }
    }
}
