//! 只在播放进程写入。Media3 读到的连续完整响应才可提交。
use super::*;
use bili_playback::{
    engine::Event,
    pages::VideoPage,
    prepare::Request,
    source::{Candidates, Failure, Source},
};
use std::{
    collections::VecDeque,
    sync::{LazyLock, Mutex},
};

#[derive(Default)]
struct Transfers {
    account: Option<u64>,
    pending: VecDeque<(String, String, Option<f64>)>,
    active: BTreeMap<PathBuf, (String, u64, Option<f64>)>,
}
impl Transfers {
    fn register(&mut self, url: &str, key: String, measured_lufs: Option<f64>) {
        // 保留当前曲、预加载和换源回退所需的少量地址，绝不写入磁盘。
        if self.pending.len() >= 8 {
            self.pending.pop_front();
        }
        self.pending.push_back((url.into(), key, measured_lufs));
    }
}
static TRANSFERS: LazyLock<Mutex<Transfers>> = LazyLock::new(Default::default);

fn report<T>(result: Result<T, String>) -> Option<T> {
    result.map_err(|e| log_failure!("[audio-cache] {e}")).ok()
}

pub(crate) fn account_changed(uid: Option<u64>) {
    let mut transfers = TRANSFERS.lock().unwrap();
    transfers.account = uid;
    transfers.pending.retain(|(_, key, _)| !is_private_key(key));
    transfers.active.retain(|path, (key, _, _)| {
        if !is_private_key(key) {
            return true;
        }
        report(remove_part_file(path));
        false
    });
    report((|| {
        let dir = cache_dir()?;
        let index = read_index_at(&dir.join(INDEX_FILE))?;
        if index.account_memo_uid != uid
            && (index.account_memo_uid.is_some()
                || index.items.iter().any(AudioCacheItem::is_private))
        {
            clear_account_cache()?;
        }
        // 改名和写索引之间被杀会留下不受容量限制的文件。仅清理本应用的缓存名。
        let indexed: BTreeSet<_> = index.items.iter().map(|i| i.file_name.as_str()).collect();
        let has_index = dir.join(INDEX_FILE).is_file();
        for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
            let path = entry.map_err(|e| e.to_string())?.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let orphan = has_index
                && name.strip_suffix(".m4a").is_some_and(|hash| {
                    hash.len() == 16 && hash.bytes().all(|b| b.is_ascii_hexdigit())
                })
                && !indexed.contains(name);
            if orphan || (name.ends_with(".part") && !transfers.active.contains_key(&path)) {
                remove_part_file(&path)?;
            }
        }
        Ok(())
    })());
}

fn cached_cids(
    dir: &Path,
    index: &AudioCacheIndex,
    bvid: &str,
    uid: Option<u64>,
) -> Result<BTreeSet<u64>, String> {
    let mut cids = BTreeSet::new();
    for item in &index.items {
        let mut parts = item.key.split(':');
        if parts.next() != Some(bvid)
            || (item.is_private() && (uid.is_none() || uid != index.account_memo_uid))
        {
            continue;
        }
        let Some(cid) = parts
            .next()
            .and_then(|s| s.parse::<u64>().ok())
            .filter(|&n| n > 0)
        else {
            continue;
        };
        validate_cache_file_name(&item.file_name)?;
        if is_complete_file(&dir.join(&item.file_name), item.bytes) {
            cids.insert(cid);
        }
    }
    Ok(cids)
}

fn cached_pages(bvid: &str, uid: Option<u64>) -> Result<Option<Vec<VideoPage>>, String> {
    let dir = cache_dir()?;
    let index = read_index_at(&dir.join(INDEX_FILE))?;
    if !index.enabled {
        return Ok(None);
    }
    let cids = cached_cids(&dir, &index, bvid, uid)?;
    if cids.is_empty() {
        return Ok(None);
    }
    if let Some(pages) = index
        .pages
        .get(bvid)
        .filter(|pages| pages.iter().any(|p| cids.contains(&p.cid)))
    {
        return Ok(Some(pages.clone()));
    }
    // 旧索引没有分 P 表时仍能从缓存键恢复单 P 的 CID。
    Ok(Some(
        cids.into_iter()
            .enumerate()
            .map(|(i, cid)| VideoPage {
                page: i as u32 + 1,
                cid,
                ..Default::default()
            })
            .collect(),
    ))
}

fn save_pages(bvid: &str, pages: &mut Vec<VideoPage>) -> Result<(), String> {
    let _lock = AUDIO_CACHE_INDEX_LOCK.lock().unwrap();
    let dir = cache_dir()?;
    let path = dir.join(INDEX_FILE);
    let mut index = read_index_at(&path)?;
    if !index.enabled || index.pages.get(bvid) == Some(pages) {
        return Ok(());
    }
    // 保留仍有完整离线音频的旧分 P，不能让重排覆盖离线身份。
    let mut cached = cached_cids(&dir, &index, bvid, index.account_memo_uid)?;
    for page in pages.iter() {
        cached.remove(&page.cid);
    }
    let used: BTreeSet<_> = pages.iter().map(|page| page.page).collect();
    let mut free = (1..=u32::MAX).filter(|number| !used.contains(number));
    if let Some(previous) = index.pages.get(bvid) {
        for page in previous {
            if cached.remove(&page.cid) {
                pages.push(VideoPage {
                    page: free.next().unwrap(),
                    ..page.clone()
                });
            }
        }
        if previous == pages {
            return Ok(());
        }
    }
    for cid in cached {
        pages.push(VideoPage {
            page: free.next().unwrap(),
            cid,
            ..Default::default()
        });
    }
    let saved: BTreeSet<_> = index
        .items
        .iter()
        .filter_map(|item| item.key.split(':').next())
        .collect();
    index.pages.retain(|bv, _| saved.contains(bv.as_str()));
    index.pages.insert(bvid.into(), pages.to_vec());
    write_index_at(&path, &index)
}

pub(crate) fn discard(bvid: &str, cid: u64, audio_id: i64) -> Result<(), String> {
    let key = audio_cache_key(bvid, Some(cid), Some(audio_id)).ok_or("无效的音频缓存键")?;
    let _lock = AUDIO_CACHE_INDEX_LOCK.lock().unwrap();
    let dir = cache_dir()?;
    let path = dir.join(INDEX_FILE);
    let mut index = read_index_at(&path)?;
    if let Some(item) = index.items.iter().find(|item| item.key == key).cloned() {
        if item.file_name != cache_file_name(&key) {
            return Err("音频缓存文件名与缓存键不符".into());
        }
        delete_items_at(&dir, &mut index, vec![item])?;
        write_index_at(&path, &index)?;
    }
    Ok(())
}

fn local(
    bvid: &str,
    cid: u64,
    quality: AudioQuality,
    id: Option<i64>,
    scope: CacheScope,
) -> Option<(Event, Candidates)> {
    let file = report(lookup_cached_file(bvid, Some(cid), quality, id, scope))??;
    if file.path.file_name()? != cache_file_name(&file.key).as_str() {
        return None;
    }
    let url = reqwest::Url::from_file_path(file.path).ok()?.into();
    Some((
        Event::Resolved {
            url,
            measured_lufs: file.metadata.measured_lufs,
            audio_id: Some(file.audio_id),
            available_audio_ids: file.available_audio_ids,
            audio_bitrates: file.audio_bitrates,
        },
        Candidates::default(),
    ))
}

pub(crate) async fn fetch(
    job: Request,
    source: &mut Source,
    alternatives: Candidates,
    cookie: Option<&str>,
    uid: Option<u64>,
) -> Result<(Event, Candidates), Failure> {
    if let Request::RefreshPages { ref bvid } = job {
        let mut result = job.clone().fetch(source, alternatives, None).await?;
        if let Event::PagesUpdated { pages } = &mut result.0 {
            report(save_pages(bvid, pages));
        }
        return Ok(result);
    }
    if job == Request::TryNext {
        let result = job.fetch(source, alternatives, cookie).await?;
        if let (Event::Resolved { url, .. }, Some(key)) = (&result.0, &result.1.cache_key) {
            TRANSFERS
                .lock()
                .unwrap()
                .register(url, key.clone(), result.1.measured_lufs);
        }
        return Ok(result);
    }
    let Request::Resolve {
        collection_id: None,
        ref bvid,
        cid,
        quality,
        allowed,
        online_only,
        requested_cid,
        ..
    } = job
    else {
        return job.fetch(source, alternatives, cookie).await;
    };
    let scope = CacheScope {
        auth_uid: uid.filter(|_| !source.expired),
        allowed,
    };
    let Some(cid) = cid else {
        if let Some(pages) = report(cached_pages(
            bvid,
            TRANSFERS
                .lock()
                .unwrap()
                .account
                .filter(|_| !source.expired),
        ))
        .flatten()
        .filter(|pages| requested_cid.is_none_or(|id| pages.iter().any(|p| p.cid == id)))
        {
            return Ok((
                Event::Pages {
                    cached: true,
                    pages,
                    metadata: Default::default(),
                },
                Candidates::default(),
            ));
        }
        let mut result = job.clone().fetch(source, alternatives, None).await?;
        if let Event::Pages { pages, .. } = &mut result.0 {
            report(save_pages(bvid, pages));
        }
        return Ok(result);
    };
    if !online_only {
        if let Some(hit) = local(bvid, cid, quality, None, scope) {
            return Ok(hit);
        }
    }
    let mut result = match job.clone().fetch(source, alternatives, cookie).await {
        Err(Failure::Network) if !online_only => {
            let scope = if source.expired {
                CacheScope::default()
            } else {
                scope
            };
            return quality
                .candidates_for(scope.allowed())
                .into_iter()
                .find_map(|id| local(bvid, cid, quality, Some(id), scope))
                .ok_or(Failure::Network);
        }
        other => other?,
    };
    if let Event::Resolved {
        url,
        audio_id: Some(id),
        available_audio_ids,
        audio_bitrates,
        ..
    } = &result.0
    {
        let mut transfers = TRANSFERS.lock().unwrap();
        if uid.is_some() && uid != transfers.account {
            return Err(Failure::Other);
        }
        let account = uid.filter(|_| !source.expired && cookie.is_some());
        if let Some(key) = audio_cache_key(bvid, Some(cid), Some(*id)) {
            let status = report(cache_status(&key, result.1.measured_lufs));
            // 已有完整文件时也刷新备忘，否则备忘过期后每次都要重新取流。
            if matches!(
                status,
                Some(CachePreflight::Download { .. } | CachePreflight::AlreadyCached)
            ) {
                if report(remember_audio_quality(
                    bvid,
                    Some(cid),
                    quality,
                    *id,
                    available_audio_ids,
                    audio_bitrates,
                    account,
                ))
                .is_none()
                {
                    return Ok(result);
                }
                if status == Some(CachePreflight::AlreadyCached) {
                    return Ok(result);
                }
                result.1.cache_key = Some(key.clone());
                transfers.register(url, key, result.1.measured_lufs);
            }
        }
    }
    Ok(result)
}

fn begin(url: &str, bytes: u64) -> Result<Option<PathBuf>, String> {
    let mut transfers = TRANSFERS.lock().unwrap();
    let Some((_, key, measured_lufs)) = transfers.pending.iter().rev().find(|(u, _, _)| u == url)
    else {
        return Ok(None);
    };
    let CachePreflight::Download { max_bytes } = cache_status(key, *measured_lufs)? else {
        return Ok(None);
    };
    if bytes == 0 || !should_cache_length(Some(bytes), max_bytes) {
        return Ok(None);
    }
    let path = cache_dir()?.join(format!("{}.part", uuid::Uuid::new_v4()));
    let transfer = (key.clone(), bytes, *measured_lufs);
    transfers.active.insert(path.clone(), transfer);
    Ok(Some(path))
}

fn finish(path: &Path, complete: bool) -> Result<bool, String> {
    let mut transfers = TRANSFERS.lock().unwrap();
    let Some((key, bytes, measured_lufs)) = transfers.active.remove(path) else {
        return Ok(false);
    };
    let result = (|| {
        if complete && is_complete_file(path, bytes) {
            if let CachePreflight::Download { max_bytes } = cache_status(&key, measured_lufs)? {
                if should_cache_length(Some(bytes), max_bytes) {
                    finish_download_at(
                        &cache_dir()?,
                        path,
                        &key,
                        AudioCacheMetadata {
                            measured_lufs,
                            ..Default::default()
                        },
                        bytes,
                    )?;
                    return Ok(true);
                }
            }
        }
        Ok(false)
    })();
    remove_part_file(path)?;
    result
}

fn configure(data: &str) -> Result<serde_json::Value, String> {
    let mut transfers = TRANSFERS.lock().unwrap();
    let _lock = AUDIO_CACHE_INDEX_LOCK.lock().unwrap();
    let dir = cache_dir()?;
    let args: serde_json::Value = serde_json::from_str(data).map_err(|_| "缓存参数无效")?;
    if args["clear"] == true {
        let removed = clear_cache_at(&dir)?;
        transfers.pending.clear();
        transfers.active.clear();
        Ok(serde_json::json!({"removed":removed}))
    } else {
        let settings: AudioCacheSettings =
            serde_json::from_value(args).map_err(|_| "缓存参数无效")?;
        Ok(serde_json::json!(set_settings_at(
            &dir,
            settings.enabled,
            settings.max_bytes
        )?))
    }
}

#[cfg(target_os = "android")]
mod jni_api {
    use super::*;
    use jni::{
        objects::{JObject, JString},
        sys::{jboolean, jstring},
        JNIEnv,
    };
    #[no_mangle]
    pub extern "system" fn Java_com_bili_music_PlaybackCore_cacheBegin(
        mut env: JNIEnv,
        _: JObject,
        url: JString,
        bytes: i64,
    ) -> jstring {
        let url = String::from(env.get_string(&url).unwrap());
        let Some(path) = report(begin(&url, bytes as u64)).flatten() else {
            return std::ptr::null_mut();
        };
        env.new_string(path.to_string_lossy()).unwrap().into_raw()
    }

    #[no_mangle]
    pub extern "system" fn Java_com_bili_music_PlaybackCore_cacheFinish(
        mut env: JNIEnv,
        _: JObject,
        path: JString,
        complete: jboolean,
    ) -> jboolean {
        let path = String::from(env.get_string(&path).unwrap());
        report(finish(Path::new(&path), complete != 0)).unwrap_or(false) as jboolean
    }

    #[no_mangle]
    pub extern "system" fn Java_com_bili_music_PlaybackCore_cache(
        mut env: JNIEnv,
        _: JObject,
        data: JString,
    ) -> jstring {
        let data = String::from(env.get_string(&data).unwrap());
        let result = configure(&data).unwrap_or_else(|error| serde_json::json!({"error":error}));
        env.new_string(result.to_string()).unwrap().into_raw()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: bili_playback::source::Allowed = bili_playback::source::Allowed {
        hires: true,
        dolby: true,
    };
    #[tokio::test]
    async fn refresh_keeps_removed_audio_and_rejects_a_partial_list() {
        use std::{
            io::{Read, Write},
            net::TcpListener,
        };
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        crate::storage::set_test_root(root.clone());
        let dir = cache_dir().unwrap();
        let bvid = "BV1234567890";
        let key = audio_cache_key(bvid, Some(7), Some(30280)).unwrap();
        let name = cache_file_name(&key);
        fs::write(dir.join(&name), b"audio").unwrap();
        let mut index = AudioCacheIndex {
            enabled: true,
            ..Default::default()
        };
        record_item(&mut index, &key, &name, 5, 1, Default::default());
        index.pages.insert(
            bvid.into(),
            vec![
                VideoPage {
                    page: 1,
                    cid: 7,
                    part: "保留".into(),
                    ..Default::default()
                },
                VideoPage {
                    page: 2,
                    cid: 8,
                    ..Default::default()
                },
            ],
        );
        write_index_at(&dir.join(INDEX_FILE), &index).unwrap();

        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut source = Source::new(crate::http::client_builder().no_proxy().build().unwrap());
        source.loopback(server.local_addr().unwrap().port());
        let task = std::thread::spawn(move || {
            for body in [
                r#"{"code":0,"data":{"wbi_img":{"img_url":"0123456789abcdef0123456789abcdef.png","sub_url":"0123456789abcdef0123456789abcdef.png"}}}"#,
                r#"{"code":0,"data":{"videos":2,"pages":[{"cid":8,"page":1},{"cid":9,"page":2}]}}"#,
                r#"{"code":0,"data":{"videos":2,"pages":[{"cid":8,"page":1}]}}"#,
            ] {
                let (mut socket, _) = server.accept().unwrap();
                let mut buf = [0; 4096];
                let n = socket.read(&mut buf).unwrap();
                assert!(!String::from_utf8_lossy(&buf[..n])
                    .to_lowercase()
                    .contains("cookie:"));
                write!(
                    socket,
                    "HTTP/1.1 200 OK
Content-Length: {}
Connection: close

{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        let job = Request::RefreshPages { bvid: bvid.into() };
        let (Event::PagesUpdated { pages }, _) =
            fetch(job.clone(), &mut source, Candidates::default(), None, None)
                .await
                .unwrap()
        else {
            panic!()
        };
        assert_eq!(
            pages.iter().map(|p| (p.cid, p.page)).collect::<Vec<_>>(),
            vec![(8, 1), (9, 2), (7, 3)]
        );
        assert_eq!(pages[2].part, "保留");
        assert!(matches!(
            fetch(job, &mut source, Candidates::default(), None, None).await,
            Err(Failure::Other)
        ));
        task.join().unwrap();
        assert_eq!(cached_pages(bvid, None).unwrap(), Some(pages));
        let mut sparse = vec![
            VideoPage {
                cid: 8,
                page: 1,
                ..Default::default()
            },
            VideoPage {
                cid: 9,
                page: 3,
                ..Default::default()
            },
        ];
        save_pages(bvid, &mut sparse).unwrap();
        assert_eq!(sparse.iter().map(|p| p.page).collect::<Vec<_>>(), [1, 3, 2]);
        assert_eq!(fs::read(dir.join(name)).unwrap(), b"audio");
        fs::remove_dir_all(root).unwrap();
    }

    // TRANSFERS 是进程级表，不能让另一个测试在下载时清空它。
    static CACHE_TEST: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[tokio::test]
    async fn android_playurl_gain_survives_cache_and_restart() {
        use crate::loudness::lufs_to_gain;
        use axum::{routing::get, Json, Router};
        use serde_json::json;
        let _guard = CACHE_TEST.lock().await;
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        crate::storage::set_test_root(root.clone());
        configure(r#"{"enabled":true,"maxBytes":536870912}"#).unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let key = "0123456789abcdef0123456789abcdef.png";
        let api = Router::new()
            .route(
                "/x/web-interface/nav",
                get(move || async move {
                    Json(json!({"code":0, "data":{"wbi_img":{"img_url":key,"sub_url":key}}}))
                }),
            )
            .route(
                "/x/player/wbi/playurl",
                get(move || async move {
                    Json(
                        json!({"code":0,"data":{"volume":{"measured_i":-8.5},"dash":{"audio":[
                            {"id":30280,"baseUrl":format!("http://127.0.0.1:{port}/sample")}
                        ]}}}),
                    )
                }),
            )
            .route("/sample", get(|| async { "audio" }));
        let server = tokio::spawn(async move { axum::serve(listener, api).await.unwrap() });
        let job = Request::Resolve {
            bvid: "BV1234567890".into(),
            cid: Some(7),
            collection_id: None,
            quality: AudioQuality::Highest,
            allowed: Default::default(),
            switching: false,
            online_only: false,
            requested_cid: None,
        };
        let new_source = || Source::new(reqwest::Client::builder().no_proxy().build().unwrap());
        let mut source = new_source();
        source.loopback(port);
        let (
            Event::Resolved {
                url, measured_lufs, ..
            },
            _,
        ) = fetch(job.clone(), &mut source, Candidates::default(), None, None)
            .await
            .unwrap()
        else {
            panic!()
        };
        server.abort();
        let gain = lufs_to_gain(measured_lufs);
        assert!(gain < 1.0);
        let part = begin(&url, 5).unwrap().unwrap();
        fs::write(&part, b"audio").unwrap();
        assert!(finish(&part, true).unwrap());
        for mut player in [source, new_source()] {
            player.loopback(0);
            let (
                Event::Resolved {
                    url, measured_lufs, ..
                },
                _,
            ) = fetch(job.clone(), &mut player, Candidates::default(), None, None)
                .await
                .unwrap()
            else {
                panic!()
            };
            assert!(url.starts_with("file:"));
            assert_eq!(lufs_to_gain(measured_lufs), gain);
            *TRANSFERS.lock().unwrap() = Transfers::default();
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn offline_pages_complete_files_and_logout() {
        let _guard = CACHE_TEST.lock().await;
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        crate::storage::set_test_root(root.clone());
        configure(r#"{"enabled":true,"maxBytes":536870912}"#).unwrap();
        let bvid = "BV1234567890";
        let file = |cid, id| {
            let key = audio_cache_key(bvid, Some(cid), Some(id)).unwrap();
            TRANSFERS.lock().unwrap().register("test", key, None);
            let path = begin("test", 5).unwrap().unwrap();
            fs::write(&path, b"audio").unwrap();
            path
        };
        let part = file(7, 30280);
        assert!(!finish(&part, false).unwrap());
        assert!(cached_pages(bvid, None).unwrap().is_none());
        let part = file(7, 30280);
        fs::write(&part, b"bad").unwrap();
        assert!(!finish(&part, true).unwrap());
        assert!(finish(&file(7, 30280), true).unwrap());
        assert_eq!(cached_pages(bvid, None).unwrap().unwrap()[0].cid, 7);
        let mut pages = vec![
            VideoPage {
                page: 1,
                cid: 6,
                ..Default::default()
            },
            VideoPage {
                page: 2,
                cid: 7,
                ..Default::default()
            },
        ];
        save_pages(bvid, &mut pages).unwrap();
        let mut source = Source::new(reqwest::Client::new());
        source.loopback(0);
        let job = |cid| Request::Resolve {
            collection_id: None,
            bvid: bvid.into(),
            cid,
            quality: AudioQuality::Highest,
            allowed: ALL,
            switching: false,
            online_only: false,
            requested_cid: None,
        };
        assert!(
            matches!(fetch(job(None),&mut source, Candidates::default(),None,None).await.unwrap().0, Event::Pages{pages:found,..} if found==pages)
        );
        assert!(
            matches!(fetch(job(Some(7)),&mut source,Candidates::default(),None,None).await.unwrap().0,Event::Resolved{url,..} if url.starts_with("file:"))
        );
        let dir = cache_dir().unwrap();
        assert!(finish(&file(7, 30216), true).unwrap());
        discard(bvid, 7, 30216).unwrap();
        let bad = audio_cache_key(bvid, Some(7), Some(30216)).unwrap();
        assert!(!dir.join(cache_file_name(&bad)).exists());
        let index = read_index_at(&dir.join(INDEX_FILE)).unwrap();
        assert_eq!(index.items.len(), 1);
        assert_eq!(
            index.items[0].key,
            audio_cache_key(bvid, Some(7), Some(30280)).unwrap()
        );
        let orphan = dir.join(cache_file_name("interrupted"));
        let unrelated = dir.join("unknown.m4a");
        fs::write(&orphan, b"audio").unwrap();
        fs::write(&unrelated, b"other").unwrap();
        account_changed(Some(42));
        assert!(!orphan.exists());
        assert!(unrelated.exists());
        fs::remove_file(unrelated).unwrap();
        remember_audio_quality(
            bvid,
            Some(6),
            AudioQuality::Highest,
            30251,
            &[30251],
            &[(30251, 1857)].into(),
            Some(42),
        )
        .unwrap();
        assert!(finish(&file(6, 30251), true).unwrap());
        let pending = file(7, 30251);
        account_changed(None);
        assert!(!finish(&pending, true).unwrap());
        assert!(!pending.exists());
        assert_eq!(usage_at(&cache_dir().unwrap()).unwrap().items, 1);
        assert!(local(bvid, 7, AudioQuality::Highest, None, CacheScope::default()).is_some());
        assert_eq!(configure(r#"{"clear":true}"#).unwrap()["removed"], 1);
        assert!(cached_pages(bvid, None).unwrap().is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
