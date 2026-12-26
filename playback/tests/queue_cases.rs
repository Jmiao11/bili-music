use bili_playback::pages::{
    find_enabled_page_index, normalize_shuffle_collection_prefs, pick_random_enabled_page_index,
    VideoPage,
};
use bili_playback::queue::{library_queue_entries, PlaybackQueue};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
struct Case {
    name: String,
    initial: Value,
    steps: Vec<Step>,
}

#[derive(Deserialize)]
struct Step {
    action: String,
    args: Value,
    random: Vec<f64>,
    result: Value,
    state: Value,
}

fn read<T: DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap()
}

fn apply(q: &mut PlaybackQueue, action: &str, a: &Value, rng: &mut dyn FnMut() -> f64) -> Value {
    match action {
        "activeTrack" => return json!(q.active_track()),
        "persistedQueue" => return json!(q.persisted_queue()),
        "persistedTraversal" => return json!(q.persisted_traversal()),
        "sameQueue" => return json!(q.same_queue(&read(&a[0]))),
        "replaceLibrary" => {
            q.replace_queue(library_queue_entries(read(&a[0])), "favorites", None, None)
        }
        "replaceQueue" => q.replace_queue(
            read(&a[0]),
            a[1].as_str().unwrap_or("direct"),
            read(&a[2]),
            read(&a[3]),
        ),
        "restoreSelection" => q.restore_selection(read(&a[0])),
        "restoreQueue" => q.restore_queue(read(&a[0])),
        "restoreTraversal" => q.restore_traversal(read(&a[0])),
        "clearQueue" => q.clear_queue(),
        "insertNextVideo" => return json!(q.insert_next_video(read(&a[0]))),
        "appendVideos" => return json!(q.append_videos(read(&a[0]), rng)),
        "appendSearchQueue" => {
            return json!(q.append_search_queue(
                read(&a[0]),
                read(&a[1]),
                rng,
                a[2].as_str().unwrap_or("search")
            ))
        }
        "moveParent" => return json!(q.move_parent(read(&a[0]), read(&a[1]))),
        "removeNonCurrentEntry" => {
            // 与指令边界一致，负数和小数不能作为数组下标。
            return json!(serde_json::from_value::<usize>(a[0].clone())
                .is_ok_and(|i| q.remove_non_current_entry(i)));
        }
        "removeCurrentEntry" => q.remove_current_entry(rng),
        "reinsert" => q.reinsert(&read(&a[0]), &read::<Vec<_>>(&a[1])),
        "setDisplayTrack" => q.set_display_track(read(&a[0])),
        "fillTrackMetadata" => q.fill_track_metadata(read(&a[0]), read(&a[1])),
        "selectIndex" => q.select_index(
            read(&a[0]),
            read(&a[1]),
            read(&a[2]),
            a[3].as_bool().unwrap_or(true),
        ),
        "resetRandom" => q.reset_random(rng),
        "changeShuffle" => q.change_shuffle(read(&a[0]), rng),
        "cycleLoop" => {
            let ids: Vec<_> = a[0]
                .as_array()
                .unwrap()
                .iter()
                .map(|m| m["id"].as_str().unwrap())
                .collect();
            q.cycle_loop(&ids);
        }
        "markPlayed" => q.mark_played(read(&a[0])),
        "takeRandomNext" => return json!(q.take_random_next(rng)),
        "nextNavigation" => return json!(q.next_navigation(read(&a[0]), read(&a[1]), rng)),
        "previousNavigation" => return json!(q.previous_navigation(&read::<Vec<_>>(&a[0]))),
        "selectPage" => q.select_page(read(&a[0])),
        "resetPage" => q.reset_page(),
        "retreatPage" => return json!(q.retreat_page(&read::<Vec<_>>(&a[0]), &read(&a[1]))),
        "advancePage" => {
            return json!(q.advance_page(
                &read::<Vec<_>>(&a[0]),
                &read(&a[1]),
                rng,
                &read(&a[2]),
                a[3].as_bool().unwrap_or(true)
            ))
        }
        "freezeCollection" => q.freeze_collection(read(&a[0]), a[1].as_str().unwrap(), rng),
        "selectCollectionPage" => q.select_collection_page(read(&a[0]), read(&a[1]), read(&a[2])),
        "settleCollectionUnit" => q.settle_collection_unit(read(&a[0])),
        "advanceCollection" => {
            return json!(q.advance_collection(
                &read::<Vec<_>>(&a[0]),
                &read(&a[1]),
                rng,
                &read(&a[2]),
                read(&a[3]),
                read(&a[4])
            ))
        }
        "normalizePrefs" => {
            return json!(normalize_shuffle_collection_prefs(
                a[0].as_str(),
                a[1].as_str()
            ))
        }
        "findPage" | "pickPage" => {
            let pages: Vec<VideoPage> = read(&a[0]);
            let ids: Vec<u64> = read(a.as_array().unwrap().last().unwrap());
            let disabled = |page: &VideoPage| ids.contains(&page.cid);
            let index = if action == "findPage" {
                find_enabled_page_index(&pages, read(&a[1]), read(&a[2]), disabled)
            } else {
                pick_random_enabled_page_index(&pages, disabled, rng)
            };
            return json!(index.map_or(-1, |i| i as isize));
        }
        _ => panic!("未登记的操作 {action}"),
    }
    Value::Null
}

#[test]
fn matches_desktop_queue() {
    let cases: Vec<Case> = serde_json::from_str(include_str!(
        "../../tests/fixtures/playback-queue-cases.json"
    ))
    .unwrap();
    assert!(!cases.is_empty());
    for case in cases {
        let mut queue: PlaybackQueue = read(&case.initial);
        assert_eq!(json!(PlaybackQueue::default()), case.initial);
        for (i, step) in case.steps.into_iter().enumerate() {
            let label = format!("{} 第 {} 步 {}", case.name, i + 1, step.action);
            let mut draws = step.random.into_iter();
            let result = apply(&mut queue, &step.action, &step.args, &mut || {
                draws
                    .next()
                    .unwrap_or_else(|| panic!("{label} 多抽了随机数"))
            });
            assert_eq!(draws.len(), 0, "{label} 少抽了随机数");
            assert_eq!(result, step.result, "{label} 返回值");
            assert_eq!(json!(queue), step.state, "{label} 队列状态");
            assert_eq!(
                queue,
                read::<PlaybackQueue>(&step.state),
                "{label} 恢复快照"
            );
        }
    }
}
