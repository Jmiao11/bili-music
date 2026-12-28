#[cfg(target_os = "android")]
use crate::audio_cache::android as cache;
use serde_json::Value;

#[cfg(any(target_os = "android", test))]
fn playback_runtime() -> tokio::runtime::Runtime {
    // JNI 返回后仍要处理服务端的断开通知，否则下一首会复用已经关闭的连接。
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .unwrap()
}

#[cfg(not(target_os = "android"))]
const UNSUPPORTED: &str = "只有安卓支持系统播放服务";

#[tauri::command]
pub(crate) async fn playback_remote(command: Value) -> Result<(), String> {
    #[cfg(target_os = "android")]
    return android::call("remote", command).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = command;
        Err(UNSUPPORTED.into())
    }
}

#[tauri::command]
pub(crate) async fn playback_snapshot() -> Result<Value, String> {
    #[cfg(target_os = "android")]
    return android::call("snapshot", serde_json::json!({})).await;
    #[cfg(not(target_os = "android"))]
    Err(UNSUPPORTED.into())
}

#[tauri::command]
pub(crate) async fn playback_watch(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri::{ipc::Channel, Emitter};
        static WATCH: std::sync::OnceLock<Channel<Value>> = std::sync::OnceLock::new();
        let channel = WATCH.get_or_init(|| {
            Channel::new(move |body| app.emit("playback-remote", body.deserialize::<Value>()?))
        });
        android::call("watch", serde_json::json!({"channel":channel})).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Err(UNSUPPORTED.into())
    }
}

#[tauri::command]
pub(crate) async fn merge_playback_journal() -> Result<Value, String> {
    #[cfg(target_os = "android")]
    return merge(&library::library_root()?).map(|merged| serde_json::json!({"merged":merged}));
    #[cfg(not(target_os = "android"))]
    Err(UNSUPPORTED.into())
}

#[cfg(any(target_os = "android", test))]
use crate::{
    library::{
        self, favorites, history, loudness_store,
        playback_progress::{self, ProgressChange, ProgressFile},
        sync::meta,
        unavailable,
    },
    storage,
};
#[cfg(any(target_os = "android", test))]
use bili_playback::store::{self, Change};

#[cfg(any(target_os = "android", test))]
fn update_progress(progress: &mut ProgressFile, change: &Change, at: u64) -> Result<bool, String> {
    let change = match change {
        Change::Progress { change } => {
            serde_json::from_value(change.clone()).map_err(|_| "播放进度记录无效")?
        }
        Change::ClearProgress => ProgressChange::Clear,
        _ => return Ok(false),
    };
    progress.apply(change, at).map_err(str::to_owned)
}

#[cfg(any(target_os = "android", test))]
fn valid_change(change: &Change) -> bool {
    match change {
        Change::Favorite { track, .. } | Change::Played { track, .. } => {
            library::normalize_bvid(&track.bvid).is_ok()
                && serde_json::from_value::<library::TrackSnapshotInput>(serde_json::json!(track))
                    .is_ok()
        }
        Change::Available { bvid } | Change::Unavailable { bvid, .. } => {
            library::normalize_bvid(bvid).is_ok()
        }
        Change::Progress { .. } => update_progress(&mut ProgressFile::default(), change, 0).is_ok(),
        Change::Loudness { key, lufs } => {
            lufs.is_finite()
                && key.matches(':').count() == 2
                && loudness_store::validate_loudness_key(key).is_ok()
        }
        Change::ClearProgress => true,
    }
}

#[cfg(any(target_os = "android", test))]
pub(crate) fn merge(root: &std::path::Path) -> Result<usize, String> {
    let guard = &storage::lock_storage()?;
    #[cfg(target_os = "android")]
    if let Some(warning) = storage::STARTUP_WARNING.lock().unwrap().take() {
        return Err(warning);
    }
    storage::recover_staged_commit(guard, root)?;
    let records = store::unmerged(root, library::now_millis_u64(), valid_change)
        .map_err(|_| "无法读取播放日志")?;
    let Some(last) = records.last() else {
        return Ok(0);
    };
    let mut files = Vec::new();
    let mut history = None;
    let mut favorites: Option<favorites::FavoritesFile> = None;
    let mut clock = None;
    let mut progress = None;
    let mut levels = None;
    let unavailable = root.join("unavailable-tracks.json");
    let scratch = root.join(".playback-unavailable.tmp");
    let mut marks = false;
    let io = |_: std::io::Error| "无法暂存失效视频标记".to_owned();
    for record in &records {
        // 设备校时后，旧日志中的越界时间不能一直阻塞归并。
        let recorded_at = meta::validate_ts_ms(record.at).unwrap_or_else(library::now_millis_u64);
        if matches!(
            record.change,
            Change::Played { .. } | Change::Favorite { .. }
        ) && clock.is_none()
        {
            clock = Some(meta::read_sync_meta_at(
                guard,
                &root.join(library::SYNC_META_FILE),
            )?);
        }
        match &record.change {
            Change::Favorite { track, liked } => {
                if favorites.is_none() {
                    favorites = Some(library::read_json_or_default(
                        guard,
                        &root.join("favorites.json"),
                    )?);
                }
                let file = favorites.as_mut().unwrap();
                if file.items.iter().any(|item| item.is_video(&track.bvid)) != *liked {
                    let input = serde_json::from_value(serde_json::json!(track))
                        .map_err(|_| "无效的收藏记录")?;
                    let clock = clock.as_mut().unwrap();
                    let ts = clock.checked_tick_at(recorded_at)?;
                    favorites::apply_toggle(file, clock, &track.bvid, input, ts)?;
                }
            }
            Change::Played { track, page } => {
                if history.is_none() {
                    history = Some(history::read_play_history_at(
                        guard,
                        &root.join("play-history.json"),
                    )?);
                }
                let history = history.as_mut().unwrap();
                let input = serde_json::from_value(serde_json::json!(track))
                    .map_err(|_| "无效的播放记录")?;
                history::apply_play(
                    history,
                    library::normalize_bvid(&track.bvid)?,
                    input,
                    (Some(page.cid), Some(page.page), Some(page.part.clone())),
                    clock
                        .as_mut()
                        .unwrap()
                        .checked_tick_at(recorded_at)?
                        .to_string(),
                );
            }
            Change::Loudness { key, lufs } => {
                if levels.is_none() {
                    levels = Some(library::read_json_or_default(
                        guard,
                        &root.join(library::LOUDNESS_FILE),
                    )?);
                }
                loudness_store::insert_measurement(
                    levels.as_mut().unwrap(),
                    key,
                    *lufs,
                    record.at.into(),
                );
            }
            Change::Progress { .. } | Change::ClearProgress => {
                if progress.is_none() {
                    progress = Some(playback_progress::read_at(
                        guard,
                        &root.join(store::PROGRESS),
                    )?);
                }
                update_progress(progress.as_mut().unwrap(), &record.change, record.at)?;
            }
            Change::Available { bvid } | Change::Unavailable { bvid, .. } => {
                // 既有函数按路径写入。只改临时副本，和计数、进度、游标一起提交。
                if !marks {
                    if scratch.try_exists().map_err(io)? {
                        storage::remove_file(guard, &scratch).map_err(io)?;
                    }
                    if unavailable.try_exists().map_err(io)? {
                        storage::copy(guard, &unavailable, &scratch).map_err(io)?;
                    }
                    marks = true;
                }
                if let Change::Unavailable { reason, .. } = &record.change {
                    unavailable::mark_track_unavailable_at(
                        guard,
                        &scratch,
                        bvid,
                        reason.clone(),
                        record.at.into(),
                    )?;
                } else {
                    unavailable::clear_track_unavailable_at(guard, &scratch, bvid)?;
                }
            }
        }
    }
    if marks && scratch.try_exists().map_err(io)? {
        files.push((
            "unavailable-tracks.json".into(),
            storage::read(guard, &scratch).map_err(io)?,
        ));
        storage::remove_file(guard, &scratch).map_err(io)?;
    }
    let encode = |error: serde_json::Error| error.to_string();
    if let Some(levels) = levels {
        files.push((
            library::LOUDNESS_FILE.into(),
            serde_json::to_vec(&levels).map_err(encode)?,
        ));
    }
    if let Some(progress) = progress {
        files.push((
            store::PROGRESS.into(),
            serde_json::to_vec(&progress).map_err(encode)?,
        ));
    }
    let dirty = clock.is_some();
    if let Some(favorites) = favorites {
        let bytes = serde_json::to_vec(&favorites).map_err(encode)?;
        library::validate_json_bytes::<favorites::FavoritesFile>("favorites.json", &bytes)?;
        files.push(("favorites.json".into(), bytes));
    }
    if let Some(clock) = clock {
        files.push((
            library::SYNC_META_FILE.into(),
            serde_json::to_vec(&clock).map_err(encode)?,
        ));
    }
    if let Some(history) = history {
        files.push((
            "play-history.json".into(),
            serde_json::to_vec(&history).map_err(encode)?,
        ));
    }
    files.push((
        store::MERGED.into(),
        serde_json::to_vec(&store::Cursor { seq: last.seq }).map_err(encode)?,
    ));
    storage::staged_commit(guard, root, &files)?;
    if dirty {
        meta::notify_library_dirty();
    }
    Ok(records.len())
}

#[cfg(any(target_os = "android", test))]
fn liked(root: &std::path::Path, bvid: &str) -> Result<bool, String> {
    if let Some(value) = store::pending_like(root, bvid).map_err(|_| "无法读取收藏记录")? {
        return Ok(value);
    }
    let guard = storage::lock_storage()?;
    let file: favorites::FavoritesFile =
        library::read_json_or_default(&guard, &root.join("favorites.json"))?;
    Ok(file.items.iter().any(|item| item.is_video(bvid)))
}

#[cfg(any(target_os = "android", test))]
fn measured_lufs(root: &std::path::Path, key: &str) -> Result<Option<f64>, String> {
    if let Some(lufs) = store::pending_change(root, |change| match change {
        Change::Loudness { key: track, lufs } if track == key => Some(lufs),
        _ => None,
    })
    .map_err(|_| "无法读取响度记录")?
    {
        return Ok(Some(lufs));
    }
    loudness_store::get_track_loudness_at(
        &storage::lock_storage()?,
        &root.join(library::LOUDNESS_FILE),
        key,
    )
}

#[cfg(target_os = "android")]
pub(crate) mod android {
    use bili_playback::{
        engine::{Command, Engine, Event, Input},
        prepare::Preparation,
        source::{self, Candidates, Failure, Source},
    };
    use bilibili_music_core::{BILIBILI_REFERER, DESKTOP_USER_AGENT};
    use jni::{
        objects::{JByteArray, JObject, JString},
        sys::jstring,
        JNIEnv,
    };
    use serde_json::{json, Value};
    use std::{
        sync::{LazyLock, Mutex, OnceLock},
        time::{Duration, SystemTime, UNIX_EPOCH},
    };
    use tauri::{
        plugin::{Builder, PluginHandle, TauriPlugin},
        Wry,
    };

    static PLUGIN: OnceLock<PluginHandle<Wry>> = OnceLock::new();

    pub fn plugin() -> TauriPlugin<Wry> {
        Builder::new("playback")
            .setup(|_, api| {
                let _ =
                    PLUGIN.set(api.register_android_plugin("com.bili.music", "PlaybackPlugin")?);
                Ok(())
            })
            .build()
    }

    pub async fn call<T: serde::de::DeserializeOwned>(
        name: &str,
        args: Value,
    ) -> Result<T, String> {
        PLUGIN
            .get()
            .ok_or("播放组件还没有就绪")?
            .run_mobile_plugin_async(name, args)
            .await
            .map_err(|e| e.to_string())
    }

    // 以下入口只在播放进程调用。网络任务不持有引擎锁，暂停和切歌无需等待取流。
    static SERVICE: Mutex<Option<Playback>> = Mutex::new(None);
    static IO: LazyLock<tokio::runtime::Runtime> = LazyLock::new(super::playback_runtime);
    static SOURCE: LazyLock<Mutex<Option<Source>>> = LazyLock::new(Default::default);
    static CANCEL: LazyLock<tokio::sync::watch::Sender<u64>> =
        LazyLock::new(|| tokio::sync::watch::channel(0).0);

    use super::store;
    use crate::loudness::{lufs_to_gain, PlaybackMeter};
    use bili_playback::engine::Effect;
    use std::path::PathBuf;

    // 音频线程只取这一把锁，不等待播放服务的网络请求和存盘。
    static METER: Mutex<Option<PlaybackMeter>> = Mutex::new(None);

    #[no_mangle]
    pub extern "system" fn Java_com_bili_music_PlaybackCore_pcm(
        env: JNIEnv,
        _: JObject,
        token: i64,
        channels: i32,
        rate: i32,
        samples: jni::objects::JShortArray,
        count: i32,
    ) {
        let mut active = METER.lock().unwrap();
        let Some(meter) = active.as_mut().filter(|m| m.token == token as u64) else {
            return;
        };
        meter.samples.resize(count as usize, 0);
        if let Err(error) = env
            .get_short_array_region(samples, 0, &mut meter.samples)
            .map_err(|error| error.to_string())
            .and_then(|_| meter.feed(channels as u32, rate as u32))
        {
            *active = None;
            log_failure!("响度测量失败：{error}");
        }
    }

    struct Playback {
        service: store::Service,
        root: PathBuf,
        preparation: Preparation,
        response: Option<(Event, Candidates)>,
        account: Option<(u64, String)>,
    }
    impl Playback {
        fn open(root: PathBuf) -> Result<Self, String> {
            let (service, _) = store::Service::open_checked(&root, now(), super::valid_change)
                .map_err(|e| e.to_string())?;
            CANCEL.send_replace(0);
            Ok(Self {
                service,
                root,
                preparation: Preparation::default(),
                response: None,
                account: None,
            })
        }

        fn save(&mut self) {
            if self.service.save(&self.root).is_err() {
                self.service
                    .engine
                    .message("无法保存播放队列和记录，请检查存储空间", true);
            }
        }

        fn normalize(&self, from_start: bool) -> Effect {
            let engine = &self.service.engine;
            let lookup = || {
                let Some(page) = engine.page().filter(|_| engine.config.normalization) else {
                    return Ok(None);
                };
                let base = format!("{}:{}", engine.bvid(), page.cid);
                let Some(key) = super::loudness_store::measurement_key(&base, engine.audio_id())?
                else {
                    return Ok(None);
                };
                let lufs = super::measured_lufs(&self.root, &key)?;
                Ok::<_, String>(Some((key, lufs)))
            };
            let mut meter = None;
            let mut gain = 1.0;
            if let Some(lufs) = engine
                .measured_lufs()
                .filter(|_| engine.config.normalization)
            {
                gain = lufs_to_gain(Some(lufs));
            } else {
                match lookup() {
                    Ok(Some((key, None))) if from_start => {
                        meter = Some(PlaybackMeter::new(engine.token, key));
                    }
                    Ok(Some((_, lufs))) => gain = lufs_to_gain(lufs),
                    Ok(None) => {}
                    Err(error) => log_failure!("读取响度记录失败：{error}"),
                }
            }
            let measure = meter.is_some();
            *METER.lock().unwrap() = meter;
            Effect::Normalize { gain, measure }
        }

        fn handle(&mut self, input: Option<Input>, elapsed: u64, frozen: bool) -> String {
            let enabled = self.service.engine.config.normalization;
            if let Some(Input::Player {
                event: Event::Ended,
                token,
                duration_ms,
                ..
            }) = &input
            {
                if enabled && *token == self.service.engine.token {
                    let duration = duration_ms.unwrap_or(self.service.engine.duration);
                    let meter = METER.lock().unwrap().take();
                    if let Some((key, lufs)) = meter.and_then(|m| m.finish(*token, duration)) {
                        self.service
                            .record(store::Change::Loudness { key, lufs }, now());
                    }
                }
            }
            let engine = &mut self.service.engine;
            let effects = self.preparation.handle(engine, input, elapsed);
            engine.heartbeat(elapsed);
            let id = self.preparation.pending_id();
            if *CANCEL.borrow() != id {
                self.response = None;
                CANCEL.send_replace(id);
            }
            let mut save = frozen;
            let mut player = Vec::new();
            for effect in effects {
                match effect {
                    Effect::Journal { change } => self.service.record(change, now()),
                    Effect::DiscardCache {
                        ref bvid,
                        cid,
                        audio_id,
                    } => {
                        if let Err(error) = super::cache::discard(bvid, cid, audio_id) {
                            log_failure!("[audio-cache] {error}");
                        }
                        player.push(effect);
                    }
                    Effect::Save => save = true,
                    other => player.push(other),
                }
            }
            if save {
                self.save();
            }
            let normalized = self.service.engine.config.normalization;
            if enabled || normalized {
                if player
                    .iter()
                    .any(|e| matches!(e, Effect::Unload | Effect::Seek { .. }))
                {
                    *METER.lock().unwrap() = None;
                }
                if let Some(i) = player.iter().position(|e| matches!(e, Effect::Load { .. })) {
                    let from_start = matches!(player[i], Effect::Load { position_ms: 0, .. });
                    player.insert(i, self.normalize(from_start));
                } else if enabled != normalized {
                    player.push(self.normalize(false));
                }
            }
            if frozen && !player.iter().any(|e| matches!(e, Effect::Publish)) {
                player.push(Effect::Publish);
            }
            output(&self.service.engine, json!(player))
        }
    }

    #[cfg(debug_assertions)]
    fn debug_port() -> Result<Option<u16>, Failure> {
        let path = bilibili_music_core::user_data_base()
            .map_err(|_| Failure::Other)?
            .join("playback-port");
        match std::fs::read_to_string(path) {
            Ok(port) => port.trim().parse().map(Some).map_err(|_| Failure::Other),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(Failure::Other),
        }
    }

    fn now() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64
    }

    fn output(engine: &Engine, effects: Value) -> String {
        let track = engine.queue.active_track();
        let title = if engine.pages.len() > 1 {
            engine
                .page()
                .map(|p| p.part.as_str())
                .filter(|s| !s.is_empty())
        } else {
            None
        };
        json!({"token":engine.token,"state":engine.state(now()),"effects":effects,"waitUntil":engine.wait_deadline(),
            "title":title.or_else(||track.map(|t|t.title.as_str())).unwrap_or_default(),
            "artist":track.map(|t|t.uploader.as_str()).unwrap_or_default(),
            "cover":track.map(|t|t.thumbnail_url.as_str()).unwrap_or_default()})
        .to_string()
    }

    #[no_mangle]
    pub extern "system" fn Java_com_bili_music_PlaybackCore_start(
        mut env: JNIEnv,
        _: JObject,
        dir: JString,
    ) -> jstring {
        let dir = String::from(env.get_string(&dir).unwrap());
        crate::diagnostics::PLAYBACK.store(true, std::sync::atomic::Ordering::Relaxed);
        bilibili_music_core::set_user_data_base(dir.into());
        // 和 Media3 初始化并行读取本机证书，首次取流不再串行遍历证书目录。
        IO.spawn_blocking(crate::http::system_roots);
        let mut service = SERVICE.lock().unwrap();
        let mut result = match crate::library::library_root().and_then(Playback::open) {
            Ok(playback) => {
                let state = output(&playback.service.engine, json!([]));
                *service = Some(playback);
                serde_json::from_str::<Value>(&state).unwrap()
            }
            Err(_) => {
                *service = None;
                let mut engine = Engine::default();
                engine.message("无法读取播放记录，已保留原文件，请检查存储空间。", true);
                serde_json::from_str(&output(&engine, json!([]))).unwrap()
            }
        };
        result["userAgent"] = DESKTOP_USER_AGENT.into();
        result["referer"] = BILIBILI_REFERER.into();
        env.new_string(result.to_string()).unwrap().into_raw()
    }

    #[no_mangle]
    pub extern "system" fn Java_com_bili_music_PlaybackCore_dispatch(
        mut env: JNIEnv,
        _: JObject,
        data: JString,
        token: i64,
        position: i64,
        duration: i64,
        elapsed: i64,
    ) -> jstring {
        let data = String::from(env.get_string(&data).unwrap());
        if data == "networkCallbackDenied" {
            log_failure!("[playback] 无法注册网络回调，改用心跳重试");
            return std::ptr::null_mut();
        }
        let mut service = SERVICE.lock().unwrap();
        let Some(playback) = service.as_mut() else {
            return std::ptr::null_mut();
        };
        let elapsed = elapsed as u64;
        let engine = &mut playback.service.engine;
        let frozen = engine.check_freeze(elapsed, position.try_into().ok(), now());
        if token >= 0 && matches!(data.as_str(), "like" | "unlike") {
            let Some(track) = engine
                .queue
                .active_track()
                .filter(|_| engine.token == token as u64)
                .cloned()
            else {
                return std::ptr::null_mut();
            };
            playback.service.record(
                store::Change::Favorite {
                    track,
                    liked: data == "like",
                },
                now(),
            );
            playback.save();
            return env
                .new_string(output(&playback.service.engine, json!([Effect::Publish])))
                .unwrap()
                .into_raw();
        }
        if data == "snapshot" {
            if position >= 0 {
                engine.position = position as u64;
            }
            engine.heartbeat(elapsed);
            if frozen {
                playback.save();
            }
            return env
                .new_string(playback.service.engine.snapshot(now()).to_string())
                .unwrap()
                .into_raw();
        }
        let input = if data == "resolved" && token > 0 {
            if playback.preparation.pending_id() != token as u64 {
                return std::ptr::null_mut();
            }
            let (event, alternatives) = playback.response.take().unwrap();
            if position >= 0 {
                engine.position = position as u64;
            }
            playback.preparation.finish(event, alternatives, elapsed)
        } else if data == "accountChanged" {
            Some(Input::Command(Command::AccountChanged))
        } else if data == "accountUnavailable" {
            engine.message("登录凭据无法读取，已改用游客音质", true);
            return env
                .new_string(output(engine, json!([Effect::Publish])))
                .unwrap()
                .into_raw();
        } else if token < 0 {
            let Some(command) = engine.parse_command(&data) else {
                return std::ptr::null_mut();
            };
            if position >= 0 {
                engine.position = position as u64;
            }
            Some(Input::Command(command))
        } else {
            let Ok(event) = serde_json::from_str(&data) else {
                return std::ptr::null_mut();
            };
            Some(Input::Player {
                token: token as u64,
                event,
                position_ms: position.try_into().ok(),
                duration_ms: duration.try_into().ok(),
            })
        };
        env.new_string(playback.handle(input, elapsed, frozen))
            .unwrap()
            .into_raw()
    }

    #[no_mangle]
    pub extern "system" fn Java_com_bili_music_PlaybackCore_liked(
        _: JNIEnv,
        _: JObject,
        token: i64,
    ) -> i32 {
        let (root, bvid) = {
            let service = SERVICE.lock().unwrap();
            let Some(playback) = service
                .as_ref()
                .filter(|p| p.service.engine.token == token as u64)
            else {
                return -1;
            };
            (
                playback.root.clone(),
                playback.service.engine.bvid().to_owned(),
            )
        };
        match super::liked(&root, &bvid) {
            Ok(value) => i32::from(value),
            Err(_) => -1,
        }
    }

    #[no_mangle]
    pub extern "system" fn Java_com_bili_music_PlaybackCore_http(
        env: JNIEnv,
        _: JObject,
        status: i32,
        body: JByteArray,
    ) -> jstring {
        let class = source::http_failure(status as u16, &env.convert_byte_array(body).unwrap());
        env.new_string(json!(Event::Error { class }).to_string())
            .unwrap()
            .into_raw()
    }

    #[no_mangle]
    pub extern "system" fn Java_com_bili_music_PlaybackCore_account(
        mut env: JNIEnv,
        _: JObject,
        value: JString,
    ) -> jni::sys::jboolean {
        let account = if value.is_null() {
            None
        } else {
            crate::account::playback_credentials(&String::from(env.get_string(&value).unwrap()))
        };
        let uid = account.as_ref().map(|(uid, _)| *uid);
        if let Some(source) = SOURCE.lock().unwrap().as_mut() {
            source.expired = false;
        }
        if let Some(playback) = SERVICE.lock().unwrap().as_mut() {
            playback.account = account;
        }
        super::cache::account_changed(uid);
        (value.is_null() || uid.is_some()).into()
    }

    #[no_mangle]
    pub extern "system" fn Java_com_bili_music_PlaybackCore_resolve(
        _: JNIEnv,
        _: JObject,
        id: i64,
    ) -> jni::sys::jboolean {
        let id = id as u64;
        let mut cancel = CANCEL.subscribe();
        if *cancel.borrow_and_update() != id {
            return 0;
        }
        let Some((job, alternatives, account)) = SERVICE.lock().unwrap().as_mut().and_then(|p| {
            let (job, alternatives) = p.preparation.job(id)?;
            let account = if job.needs_account() {
                p.account.clone()
            } else {
                None
            };
            Some((job, alternatives, account))
        }) else {
            return 0;
        };
        let mut source = SOURCE.lock().unwrap();
        let request = async {
            if source.is_none() {
                let client = crate::http::client_builder()
                    .redirect(reqwest::redirect::Policy::none())
                    .connect_timeout(Duration::from_secs(3))
                    .timeout(Duration::from_secs(12))
                    .build()
                    .map_err(|_| Failure::Other)?;
                let guest = Source::new(client);
                #[cfg(debug_assertions)]
                let guest = {
                    let mut guest = guest;
                    if let Some(port) = debug_port()? {
                        guest.loopback(port);
                    }
                    guest
                };
                *source = Some(guest);
            }
            let source = source.as_mut().unwrap();
            let (account_uid, cookie) = account.filter(|_| !source.expired).unzip();
            super::cache::fetch(job, source, alternatives, cookie.as_deref(), account_uid).await
        };
        let result = IO.block_on(async {
            tokio::select! {
                _=cancel.changed()=>None,
                result=request=>Some(result.unwrap_or_else(|class|(Event::Error{class}, Candidates::default()))),
            }
        });
        let Some(response) = result else { return 0 };
        let mut service = SERVICE.lock().unwrap();
        let Some(playback) = service
            .as_mut()
            .filter(|p| p.preparation.pending_id() == id)
        else {
            return 0;
        };
        playback.response = Some(response);
        1
    }
}

#[cfg(test)]
mod tests {
    use super::{merge, storage, store, Change};
    use bili_playback::{pages::VideoPage, queue::Track};
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
        time::Duration,
    };

    #[cfg(windows)]
    #[test]
    fn failed_cursor_replace_does_not_recount_play() {
        use std::{fs, os::windows::fs::OpenOptionsExt};
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let (mut service, _) = store::Service::open(&root, 123).unwrap();
        service.record(
            Change::Played {
                track: Track {
                    bvid: "BV1234567890".into(),
                    title: "合成".into(),
                    ..Default::default()
                },
                page: VideoPage {
                    page: 1,
                    cid: 2,
                    ..Default::default()
                },
            },
            1_790_000_000_000,
        );
        service.save(&root).unwrap();
        let cursor = root.join(store::MERGED);
        fs::write(&cursor, br#"{"seq":0}"#).unwrap();
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(cursor)
            .unwrap();
        assert!(merge(&root).unwrap_err().contains(store::MERGED));
        drop(held);
        merge(&root).unwrap();
        let history: serde_json::Value =
            serde_json::from_slice(&fs::read(root.join("play-history.json")).unwrap()).unwrap();
        fs::remove_dir_all(root).unwrap();
        assert_eq!(history["items"][0]["count"], 1);
    }

    #[test]
    fn measured_loudness_survives_restart_and_merge_by_exact_audio_id() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let (mut service, _) = store::Service::open(&root, 1).unwrap();
        let key = "BV1234567890:7:30280";
        service.record(
            Change::Loudness {
                key: key.into(),
                lufs: -8.0,
            },
            2,
        );
        service.save(&root).unwrap();
        store::Service::open_checked(&root, 3, super::valid_change).unwrap();
        assert_eq!(super::measured_lufs(&root, key).unwrap(), Some(-8.0));
        assert!(!root.join("loudness.json").exists());
        assert_eq!(merge(&root).unwrap(), 1);
        assert_eq!(merge(&root).unwrap(), 0);
        assert_eq!(super::measured_lufs(&root, key).unwrap(), Some(-8.0));
        assert_eq!(
            super::measured_lufs(&root, "BV1234567890:7:30216").unwrap(),
            None
        );
        assert_eq!(
            super::measured_lufs(&root, "BV1234567890:8:30280").unwrap(),
            None
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn notification_likes_merge_once_with_the_cursor_and_tombstone() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let (mut service, _) = store::Service::open(&root, 1).unwrap();
        let at = 1_790_000_000_000;
        for (offset, liked) in [true, true, false].into_iter().enumerate() {
            service.record(
                Change::Favorite {
                    track: Track {
                        bvid: "BV1234567890".into(),
                        ..Default::default()
                    },
                    liked,
                },
                at + offset as u64,
            );
            service.save(&root).unwrap();
            assert_eq!(super::liked(&root, "BV1234567890").unwrap(), liked);
            assert_eq!(merge(&root).unwrap(), 1);
            assert_eq!(merge(&root).unwrap(), 0);
            assert_eq!(super::liked(&root, "BV1234567890").unwrap(), liked);
            let read = |name: &str| {
                serde_json::from_slice::<serde_json::Value>(
                    &std::fs::read(root.join(name)).unwrap(),
                )
                .unwrap()
            };
            assert_eq!(
                read("favorites.json")["items"].as_array().unwrap().len(),
                usize::from(liked)
            );
            assert_eq!(
                read("sync-meta.json")["tombstones"]
                    .as_array()
                    .unwrap()
                    .len(),
                usize::from(!liked)
            );
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn merge_skips_corrupt_rows_and_never_recounts_after_a_bad_cursor() {
        use std::fs;
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let (mut service, _) = store::Service::open(&root, 1).unwrap();
        let played = || Change::Played {
            track: Track {
                bvid: "BV1234567890".into(),
                ..Default::default()
            },
            page: VideoPage {
                page: 1,
                cid: 1,
                ..Default::default()
            },
        };
        let count = || {
            serde_json::from_slice::<serde_json::Value>(
                &fs::read(root.join("play-history.json")).unwrap(),
            )
            .unwrap()["items"][0]["count"]
                .as_u64()
                .unwrap()
        };
        let at = 1_790_000_000_000;
        service.record(played(), at);
        service.record(
            Change::Progress {
                change: serde_json::json!({"kind":"bad"}),
            },
            at,
        );
        service.record(played(), at);
        service.save(&root).unwrap();
        let journal = root.join("playback-journal.jsonl");
        let bytes = fs::read(&journal).unwrap();
        fs::write(&journal, [b"bad\n".as_slice(), &bytes, &bytes].concat()).unwrap();
        assert_eq!(merge(&root).unwrap(), 2);
        assert_eq!(merge(&root).unwrap(), 0);
        assert_eq!(count(), 2);
        let cursor = root.join(store::MERGED);
        fs::write(&cursor, b"corrupt").unwrap();
        assert_eq!(merge(&root).unwrap(), 0);
        assert!(fs::read_dir(&root).unwrap().flatten().any(|e| e
            .file_name()
            .to_string_lossy()
            .starts_with("playback-journal-merged.json.corrupt-")
            && fs::read(e.path()).unwrap() == b"corrupt"));
        // 重现隔离后、新游标还没落盘时退出。
        fs::remove_file(&cursor).unwrap();
        assert_eq!(merge(&root).unwrap(), 0);
        assert_eq!(count(), 2);
        let (mut service, pending) =
            store::Service::open_checked(&root, 2, super::valid_change).unwrap();
        assert!(pending.is_empty());
        assert!(fs::read(&journal).unwrap().is_empty());
        service.record(played(), at + 1);
        service.save(&root).unwrap();
        assert_eq!(merge(&root).unwrap(), 1);
        assert_eq!(merge(&root).unwrap(), 0);
        assert_eq!(count(), 3);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn interrupted_merge_does_not_lose_or_double_count_plays() {
        use std::fs;
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let (mut service, _) = store::Service::open(&root, 123).unwrap();
        let bvid = "BV1234567890";
        let played = || Change::Played {
            track: Track {
                bvid: bvid.into(),
                title: "合成".into(),
                ..Default::default()
            },
            page: VideoPage {
                page: 1,
                cid: 2,
                ..Default::default()
            },
        };
        let json = |name: &str| {
            serde_json::from_slice::<serde_json::Value>(&fs::read(root.join(name)).unwrap())
                .unwrap()
        };
        let at = 1_790_000_000_000;
        service.record(played(), at);
        service.record(
            Change::Unavailable {
                bvid: bvid.into(),
                reason: "已删除".into(),
            },
            at,
        );
        service.record(Change::Progress{change:serde_json::json!({"kind":"checkpoint","bvid":bvid,"page":{"page":1,"cid":2},"positionSeconds":32,"durationSeconds":100})},at);
        service.save(&root).unwrap();
        // 已有坏文件时不推进游标。用户修复后，重试仍能合并原来这一批。
        let damaged = root.join("play-history.json");
        fs::write(&damaged, b"").unwrap();
        assert!(merge(&root).is_err());
        assert!(!root.join(store::MERGED).exists());
        assert!(fs::read(&damaged).unwrap().is_empty());
        fs::remove_file(damaged).unwrap();
        // 提交前进程退出，日志仍在。提交后进程退出，旧日志仍在但游标已推进。
        assert_eq!(merge(&root).unwrap(), 3);
        assert_eq!(merge(&root).unwrap(), 0);
        assert_eq!(json("play-history.json")["items"][0]["count"], 1);
        assert_eq!(json("unavailable-tracks.json")["items"][0]["bvid"], bvid);
        assert_eq!(
            json(store::PROGRESS)["videos"]["bv1234567890"]["pages"][0]["positionSeconds"],
            32.0
        );
        service.record(played(), at + 1);
        service.record(Change::Available { bvid: bvid.into() }, at + 1);
        service.record(Change::ClearProgress, at + 1);
        service.save(&root).unwrap();
        assert_eq!(merge(&root).unwrap(), 3);
        // 还原计数已替换、游标尚未替换的崩溃现场，启动恢复必须先补齐清单。
        let mut entries = vec![];
        for target in ["play-history.json", store::MERGED] {
            let bytes = fs::read(root.join(target)).unwrap();
            let temp = format!(".stage-{target}");
            if target == store::MERGED {
                fs::rename(root.join(target), root.join(&temp)).unwrap();
                fs::write(root.join(target), br#"{"seq":3}"#).unwrap();
            }
            entries.push(storage::StagedFileEntry {
                target: target.into(),
                temp,
                sha256: storage::sha256_hex(&bytes),
            });
        }
        fs::write(
            root.join(storage::STAGED_MANIFEST_FILE),
            serde_json::to_vec(&storage::StagedManifest {
                version: 1,
                entries,
            })
            .unwrap(),
        )
        .unwrap();
        assert_eq!(merge(&root).unwrap(), 0);
        assert_eq!(json("play-history.json")["items"][0]["count"], 2);
        assert_eq!(json(store::MERGED)["seq"], 6);
        assert_eq!(json(store::PROGRESS)["videos"], serde_json::json!({}));
        assert_eq!(
            json("unavailable-tracks.json")["items"],
            serde_json::json!([])
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn closes_idle_http_connection_between_songs() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = server.local_addr().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let serve = thread::spawn(move || {
            for i in 0..2 {
                let (mut socket, _) = server.accept().unwrap();
                let mut request = [0; 1024];
                assert!(socket.read(&mut request).unwrap() > 0);
                socket
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
                    .unwrap();
                if i == 0 {
                    rx.recv().unwrap();
                }
            }
        });
        let runtime = super::playback_runtime();
        let client = crate::http::client_builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();
        let fetch = || {
            runtime.block_on(async {
                client
                    .get(format!("http://{address}"))
                    .send()
                    .await
                    .unwrap()
                    .text()
                    .await
                    .unwrap()
            })
        };
        assert_eq!(fetch(), "ok");
        // 第一首已经在播，JNI 调用返回后，服务器主动关闭空闲连接。
        tx.send(()).unwrap();
        thread::sleep(Duration::from_millis(200));
        assert_eq!(fetch(), "ok");
        serve.join().unwrap();
    }
}
