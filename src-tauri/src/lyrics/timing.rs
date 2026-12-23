use super::{
    alignment::{self, Alignment},
    lines::LyricLine,
    *,
};
use crate::{
    account::ApiError,
    storage::{self, StorageGuard},
    AppState,
};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Mode {
    Manual,
    Original,
    Auto,
}

impl LyricsOffsetsFile {
    pub(super) fn mode(&self, key: &str) -> Mode {
        self.modes.get(key).copied().unwrap_or_else(|| {
            if self.offsets.get(key).is_some_and(|v| *v != 0) {
                Mode::Manual
            } else {
                Mode::Auto
            }
        })
    }
}

pub(super) fn save(bvid: &str, cid: i64, mode: Mode, offset: i64) -> Result<(), String> {
    if bvid.trim().is_empty() || cid <= 0 {
        return Err("无效的视频或分 P".into());
    }
    let guard = storage::lock_storage()?;
    let path = offsets_path()?;
    let mut file = crate::library::read_json_or_default::<LyricsOffsetsFile>(&guard, &path)?;
    for (key, value) in &file.offsets {
        if *value != 0 {
            file.modes.entry(key.clone()).or_insert(Mode::Manual);
        }
    }
    let key = offset_key(bvid, cid);
    if mode == Mode::Auto {
        file.modes.remove(&key);
    } else {
        file.modes.insert(key.clone(), mode);
    }
    if offset == 0 {
        file.offsets.remove(&key);
    } else {
        file.offsets.insert(key, offset);
    }
    crate::library::write_json_atomic(&guard, &path, &file)
}

#[tauri::command]
pub(crate) async fn restore_lyrics_timing(
    bvid: String,
    cid: i64,
    automatic: bool,
) -> Result<(), String> {
    save(
        &bvid,
        cid,
        if automatic {
            Mode::Auto
        } else {
            Mode::Original
        },
        0,
    )
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Target {
    bvid: String,
    cid: i64,
    song_id: String,
    source: String,
    #[serde(deserialize_with = "deserialize_scale")]
    version_scale: f64,
    duration: f64,
    language: String,
    ai: bool,
    lyrics: Vec<LyricLine>,
}

impl Target {
    fn cache_path(&self, guard: &StorageGuard, uid: Option<u64>) -> Result<PathBuf, String> {
        let key = offset_key(&self.bvid, self.cid);
        let bindings =
            crate::library::read_json_or_default::<LyricsBindingsFile>(guard, &bindings_path()?)?;
        let file =
            crate::library::read_json_or_default::<LyricsOffsetsFile>(guard, &offsets_path()?)?;
        if file.mode(&key) != Mode::Auto
            || bindings
                .bindings
                .get(&key)
                .is_none_or(|b| b.song_id != self.song_id)
        {
            return Err("歌词绑定或校准已变化".into());
        }
        let bytes = serde_json::to_vec(&(self, bindings.revisions.get(&key), uid))
            .map_err(|_| "歌词缓存键无效")?;
        Ok(lyrics_cache_dir()?.join(format!("alignment-{}.json", storage::sha256_hex(&bytes))))
    }
}

fn read_alignment(
    guard: &StorageGuard,
    path: &std::path::Path,
) -> Result<Option<Alignment>, String> {
    if !path.try_exists().map_err(|_| "无法检查校准缓存")? {
        return Ok(None);
    }
    let bytes = storage::read(guard, path).map_err(|_| "无法读取校准缓存")?;
    // 校准结果可以重新计算，坏文件或超出现行范围的旧结果按未命中处理。
    Ok(serde_json::from_slice::<Alignment>(&bytes)
        .ok()
        .filter(|cached| cached.reason.is_none() && alignment::SCALE_RANGE.contains(&cached.scale)))
}

#[tauri::command]
pub(crate) async fn align_lyrics(
    state: tauri::State<'_, AppState>,
    generation: u64,
    logged_in: bool,
    target: Target,
    captions: Option<Vec<LyricLine>>,
    force: bool,
) -> Result<Option<Alignment>, String> {
    let account = &state.account;
    let user = account
        .viewer(generation, logged_in)
        .await
        .map_err(ApiError::message)?;
    let uid = user.map(|u| u.uid);
    let path = {
        let guard = storage::lock_storage()?;
        let path = target.cache_path(&guard, uid)?;
        if !force {
            if let Some(cached) = read_alignment(&guard, &path)? {
                return Ok(Some(cached));
            }
        }
        path
    };
    let Some(captions) = captions else {
        return Ok(None);
    };
    let (target, result) = tauri::async_runtime::spawn_blocking(move || {
        let mut result = alignment::align(
            &target.lyrics,
            &captions,
            target.version_scale,
            target.duration,
            Some(alignment::SCALE_RANGE),
        );
        if result.reason.as_deref() == Some("insufficient") {
            let translated: Vec<_> = target
                .lyrics
                .iter()
                .filter_map(|l| {
                    let text = l
                        .translation
                        .as_ref()
                        .filter(|s| !s.is_empty() && *s != &l.text)?;
                    Some(LyricLine {
                        time: l.time,
                        text: text.clone(),
                        translation: None,
                        words: None,
                    })
                })
                .collect();
            if translated.len() >= 3 {
                let alternate = alignment::align(
                    &translated,
                    &captions,
                    target.version_scale,
                    target.duration,
                    Some(alignment::SCALE_RANGE),
                );
                if alternate.reason.as_deref() != Some("insufficient") {
                    result = alternate;
                }
            }
        }
        (target, result)
    })
    .await
    .map_err(|_| "校准任务失败")?;
    let _account = if let Some(session) = user {
        account
            .authenticated(session)
            .await
            .map_err(ApiError::message)?
    } else {
        account
            .lock_generation(generation)
            .await
            .ok_or("账号已变化")?
    };
    let guard = storage::lock_storage()?;
    if target.cache_path(&guard, uid)? != path {
        return Err("歌词绑定或校准已变化".into());
    }
    if result.reason.is_none() {
        crate::library::write_json_atomic(&guard, &path, &result)?;
    } else if force && path.try_exists().map_err(|_| "无法检查校准缓存")? {
        storage::remove_file(&guard, &path).map_err(|_| "无法更新校准缓存")?;
    }
    Ok(Some(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn legacy_offsets_explicit_zero_restore_and_rebinding() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        storage::set_test_root(root.clone());
        fs::create_dir_all(&root).unwrap();
        let path = offsets_path().unwrap();
        fs::write(
            &path,
            r#"{"version":1,"offsets":{"BV1234567890:1":-350,"BV1234567890:2":0}}"#,
        )
        .unwrap();
        let read = || {
            crate::library::read_json_or_default::<LyricsOffsetsFile>(
                &storage::lock_storage().unwrap(),
                &path,
            )
            .unwrap()
        };
        let bv = "BV1234567890";
        assert_eq!(read().mode(&offset_key(bv, 1)), Mode::Manual);
        assert_eq!(read().mode(&offset_key(bv, 2)), Mode::Auto);
        let bind =
            || set_lyrics_binding(bv.into(), 2, "22".into(), "合成歌曲".into(), "歌手".into());
        bind().await.unwrap();
        let mut target = Target {
            bvid: bv.into(),
            cid: 2,
            song_id: "22".into(),
            source: "vkeys".into(),
            version_scale: 1.,
            duration: 123.,
            language: "zh".into(),
            ai: false,
            lyrics: vec![],
        };
        let cache = |t: &Target| t.cache_path(&storage::lock_storage().unwrap(), None);
        let original = cache(&target).unwrap();
        set_lyrics_offset(bv.into(), 2, 0).await.unwrap();
        assert_eq!(read().modes[&offset_key(bv, 1)], Mode::Manual);
        assert_eq!(read().mode(&offset_key(bv, 2)), Mode::Manual);
        assert!(cache(&target).is_err());
        restore_lyrics_timing(bv.into(), 2, false).await.unwrap();
        assert_eq!(read().mode(&offset_key(bv, 2)), Mode::Original);
        assert!(cache(&target).is_err());
        restore_lyrics_timing(bv.into(), 2, true).await.unwrap();
        assert_eq!(original, cache(&target).unwrap());
        bind().await.unwrap();
        let rebound = cache(&target).unwrap();
        assert_ne!(original, rebound);
        target.source = "import".into();
        assert_ne!(cache(&target).unwrap(), rebound);
        target.source = "vkeys".into();
        target.lyrics = Lyrics::parse("[00:02]新内容".into(), String::new(), "").lines;
        assert_ne!(cache(&target).unwrap(), rebound);
        // 校准结果只是缓存：损坏或超出范围时重新计算，不能一直报错。
        let read_cached = || read_alignment(&storage::lock_storage().unwrap(), &rebound);
        let valid = serde_json::json!({
            "reason":null,"biasMs":120,"scale":1.0,"matchedLines":9,"coverage":0.9,
            "spanMs":60000.0,"spreadMs":30.0,"beforeMs":200.0,"afterMs":20.0
        });
        let mut stretched = valid.clone();
        stretched["scale"] = 2.0.into();
        assert!(read_cached().unwrap().is_none());
        for broken in ["broken".to_string(), stretched.to_string()] {
            fs::write(&rebound, broken).unwrap();
            assert!(read_cached().unwrap().is_none());
        }
        fs::write(&rebound, valid.to_string()).unwrap();
        assert_eq!(read_cached().unwrap().unwrap().bias_ms, 120);
        fs::write(&path, "broken").unwrap();
        assert!(restore_lyrics_timing(bv.into(), 1, true).await.is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "broken");
        fs::remove_dir_all(root).unwrap();
    }
}
