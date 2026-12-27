use super::{
    build_taste_profile, filter_known_bvids, generate_search_intents, order_videos_by_bvids,
    read_ai_config, rerank_candidates, AiConfig, SearchIntent,
};
use crate::home_feed::OwnedSongs;
use crate::search::{
    is_search_restricted_error, SearchClient, SearchRequest, SearchSource, SearchVideo,
};
use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tokio::time::{timeout_at, Instant};

#[derive(Clone, Copy)]
struct Budget {
    intents: Duration,
    search: Duration,
    rerank: Duration,
    total: Duration,
}

const BUDGET: Budget = Budget {
    intents: Duration::from_secs(20),
    search: Duration::from_secs(30),
    rerank: Duration::from_secs(20),
    total: Duration::from_secs(75),
};
const INTENT_TIMEOUT: &str = "推荐关键词生成超时，请稍后重试。";

#[derive(Default)]
struct Preferences {
    owned: OwnedSongs,
    recent: Vec<String>,
    explicit: bool,
}

// 五个关键词各一页，进程内只保留最近的 BV 号。
static RECENT: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn recent_bvids() -> Result<Vec<String>, String> {
    let saved: Vec<_> = super::get_saved_recommendations()?
        .items
        .into_iter()
        .map(|v| v.bvid)
        .collect();
    let mut recent = RECENT.lock().expect("recommendation history poisoned");
    // 重启或导入备份后，以新快照为准。
    if saved.is_empty() || !recent.ends_with(&saved) {
        *recent = saved;
    }
    Ok(recent.clone())
}

pub(super) fn remember(items: &[SearchVideo]) {
    let mut recent = RECENT.lock().expect("recommendation history poisoned");
    recent.retain(|old| !items.iter().any(|item| *old == item.bvid));
    recent.extend(items.iter().map(|item| item.bvid.clone()));
    let excess = recent.len().saturating_sub(100);
    recent.drain(..excess);
}

// 只替代外部调用，测试和生产共用预算、候选收集、校验与降级流程。
trait Dependencies: Sync {
    fn intents(
        &self,
        profile: &str,
    ) -> impl Future<Output = Result<Vec<SearchIntent>, String>> + Send;
    fn search(
        &self,
        keyword: &str,
    ) -> impl Future<Output = Result<Vec<SearchVideo>, String>> + Send;
    fn rerank(
        &self,
        profile: &str,
        candidates: &[SearchVideo],
    ) -> impl Future<Output = Result<Vec<String>, String>> + Send;
}

struct RealDependencies<'a> {
    search: &'a SearchClient,
    config: AiConfig,
    searched: AtomicBool,
}

impl Dependencies for RealDependencies<'_> {
    async fn intents(&self, profile: &str) -> Result<Vec<SearchIntent>, String> {
        generate_search_intents(&self.config, profile).await
    }

    async fn search(&self, keyword: &str) -> Result<Vec<SearchVideo>, String> {
        // 只有首个关键词算用户主动发起，之后一旦受限便停止本批。
        let manual = !self.searched.swap(true, Ordering::Relaxed);
        self.search
            .search_page(SearchRequest {
                source: SearchSource::Recommendation,
                manual,
                ..SearchRequest::new(keyword)
            })
            .await
    }

    async fn rerank(
        &self,
        profile: &str,
        candidates: &[SearchVideo],
    ) -> Result<Vec<String>, String> {
        rerank_candidates(&self.config, profile, candidates).await
    }
}

pub(super) async fn generate(
    search: &SearchClient,
    user_hint: Option<String>,
) -> Result<Vec<SearchVideo>, String> {
    let started = Instant::now();
    let deadline = started + BUDGET.total;
    let hint = user_hint
        .as_deref()
        .map(str::trim)
        .filter(|hint| !hint.is_empty());
    let (profile, owned) = build_taste_profile(hint)?;
    let preferences = Preferences {
        owned,
        recent: recent_bvids()?,
        explicit: hint.is_some(),
    };
    if profile.is_empty() {
        let page = crate::home_feed::starter_songs()?;
        let (mut items, _) = candidates(vec![(0, page.into_iter())], preferences);
        items.truncate(12);
        return Ok(items);
    }
    // 同一任务使用一个配置快照，避免两次 AI 调用中途切换服务商。
    let config = read_ai_config(&crate::storage::lock_storage()?)?;
    let result = generate_with_dependencies(
        &profile,
        preferences,
        &RealDependencies {
            search,
            config,
            searched: AtomicBool::new(false),
        },
        deadline,
        BUDGET,
    )
    .await;
    eprintln!(
        "[recommendation] stage=total outcome={} elapsed_ms={} candidates={}",
        if result.is_ok() { "ok" } else { "error" },
        started.elapsed().as_millis(),
        result.as_ref().map_or(0, Vec::len)
    );
    result
}

fn candidates(
    mut pages: Vec<(usize, std::vec::IntoIter<SearchVideo>)>,
    mut preferences: Preferences,
) -> (Vec<SearchVideo>, HashMap<String, usize>) {
    let rounds = pages.iter().map(|(_, page)| page.len()).max().unwrap_or(0);
    let mut sources = HashMap::new();
    let mut repeats = Vec::new();
    let mut baseline = Vec::new();
    'rounds: for _ in 0..rounds {
        for (index, page) in &mut pages {
            let Some(video) = page.next() else { continue };
            if !preferences
                .owned
                .insert(&video.bvid, &video.title, &video.uploader)
            {
                continue;
            }
            if !preferences.explicit && *index >= 3 {
                sources.insert(video.bvid.clone(), *index);
            }
            if preferences.recent.contains(&video.bvid) {
                repeats.push(video);
                continue;
            }
            baseline.push(video);
            if baseline.len() == 30 {
                break 'rounds;
            }
        }
    }
    if baseline.is_empty() {
        repeats.sort_by_key(|video| preferences.recent.iter().position(|id| *id == video.bvid));
        repeats.truncate(12);
        baseline = repeats;
    }
    (baseline, sources)
}

async fn generate_with_dependencies(
    profile: &str,
    preferences: Preferences,
    dependencies: &impl Dependencies,
    deadline: Instant,
    budget: Budget,
) -> Result<Vec<SearchVideo>, String> {
    let started = Instant::now();
    if started >= deadline {
        return Err(INTENT_TIMEOUT.to_owned());
    }
    let intents = timeout_at(
        deadline.min(started + budget.intents),
        dependencies.intents(profile),
    )
    .await
    .map_err(|_| INTENT_TIMEOUT.to_owned())??;
    eprintln!(
        "[recommendation] stage=intents outcome=ok elapsed_ms={}",
        started.elapsed().as_millis()
    );
    if intents.is_empty() {
        return Err("AI 未返回有效的推荐关键词，请稍后重试。".to_owned());
    }

    let search_started = Instant::now();
    let search_deadline = deadline.min(search_started + budget.search);
    let mut pages = Vec::new();
    let mut restriction = None;
    for (index, intent) in intents.into_iter().take(5).enumerate() {
        if Instant::now() >= search_deadline {
            break;
        }
        // 所有关键词共享同一个检索截止时间，不能按每个关键词重新领取预算。
        let videos = match timeout_at(search_deadline, dependencies.search(&intent.keyword)).await {
            Ok(Ok(videos)) => videos,
            Ok(Err(error)) if is_search_restricted_error(&error) => {
                restriction = Some(error);
                break;
            }
            Ok(Err(_)) => continue,
            Err(_) => break,
        };
        pages.push((index, videos.into_iter()));
    }
    let explicit = preferences.explicit;
    let (mut baseline, sources) = candidates(pages, preferences);
    eprintln!(
        "[recommendation] stage=search elapsed_ms={} candidates={}",
        search_started.elapsed().as_millis(),
        baseline.len()
    );
    if baseline.is_empty() {
        return Err(restriction.unwrap_or_else(|| "未能获取推荐候选，请稍后重试。".to_owned()));
    }
    let rerank_started = Instant::now();
    if rerank_started >= deadline {
        eprintln!(
            "[recommendation] stage=rerank outcome=budget_fallback candidates={}",
            baseline.len()
        );
        return Ok(baseline);
    }
    let (ordered, outcome) = match timeout_at(
        deadline.min(rerank_started + budget.rerank),
        dependencies.rerank(profile, &baseline),
    )
    .await
    {
        Ok(Ok(bvids)) => (
            filter_known_bvids(bvids, baseline.iter().map(|video| video.bvid.as_str())),
            "ok",
        ),
        Ok(Err(_)) => (Vec::new(), "error_fallback"),
        Err(_) => (Vec::new(), "timeout_fallback"),
    };
    eprintln!(
        "[recommendation] stage=rerank outcome={} elapsed_ms={} candidates={}",
        if ordered.is_empty() && outcome == "ok" {
            "invalid_order_fallback"
        } else {
            outcome
        },
        rerank_started.elapsed().as_millis(),
        baseline.len()
    );
    order_videos_by_bvids(&mut baseline, &ordered);
    let count = if ordered.is_empty() {
        baseline.len()
    } else if explicit {
        ordered.len()
    } else {
        ordered.len().max(12).min(baseline.len())
    };
    if !sources.is_empty() {
        // 每六首为第 4、5 个关键词各留一席，各来源内部保持模型排序。
        let slots = [0, 0, 3, 0, 0, 4];
        for i in 0..count {
            let target = slots[i % slots.len()];
            if let Some(offset) = baseline[i..]
                .iter()
                .position(|v| sources.get(&v.bvid).copied().unwrap_or(0) == target)
            {
                baseline[i..=i + offset].rotate_right(1);
            }
        }
    }
    baseline.truncate(count);
    Ok(baseline)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    };

    enum Step<T> {
        Ready(Result<T, String>),
        Pending,
    }
    struct PendingDrop<'a>(&'a AtomicUsize);
    impl Drop for PendingDrop<'_> {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }
    async fn answer<T>(step: Step<T>, dropped: &AtomicUsize) -> Result<T, String> {
        match step {
            Step::Ready(value) => value,
            Step::Pending => {
                let _guard = PendingDrop(dropped);
                std::future::pending().await
            }
        }
    }
    struct Fake {
        intent: Mutex<Option<Step<Vec<SearchIntent>>>>,
        searches: Mutex<VecDeque<Step<Vec<SearchVideo>>>>,
        order: Mutex<Option<Step<Vec<String>>>>,
        dropped: AtomicUsize,
        search_calls: AtomicUsize,
        rerank_calls: AtomicUsize,
    }
    impl Dependencies for Fake {
        async fn intents(&self, _profile: &str) -> Result<Vec<SearchIntent>, String> {
            let step = self.intent.lock().unwrap().take().unwrap();
            answer(step, &self.dropped).await
        }
        async fn search(&self, _keyword: &str) -> Result<Vec<SearchVideo>, String> {
            self.search_calls.fetch_add(1, Ordering::SeqCst);
            let step = self.searches.lock().unwrap().pop_front().unwrap();
            answer(step, &self.dropped).await
        }
        async fn rerank(
            &self,
            _profile: &str,
            _candidates: &[SearchVideo],
        ) -> Result<Vec<String>, String> {
            self.rerank_calls.fetch_add(1, Ordering::SeqCst);
            let step = self.order.lock().unwrap().take().unwrap();
            answer(step, &self.dropped).await
        }
    }
    fn video(id: &str, plays: u64) -> SearchVideo {
        SearchVideo {
            bvid: id.to_owned(),
            title: id.to_owned(),
            uploader: "测试作者".to_owned(),
            thumbnail_url: String::new(),
            duration_seconds: 60,
            play_count: Some(plays),
            pubdate: None,
            skip_channel: false,
            collection_rank: None,
        }
    }
    fn fake(searches: Vec<Step<Vec<SearchVideo>>>, order: Step<Vec<String>>) -> Fake {
        Fake {
            intent: Mutex::new(Some(Step::Ready(Ok((0..searches.len())
                .map(|index| SearchIntent {
                    keyword: format!("测试{index}"),
                    reason: None,
                })
                .collect())))),
            searches: Mutex::new(searches.into()),
            order: Mutex::new(Some(order)),
            dropped: AtomicUsize::new(0),
            search_calls: AtomicUsize::new(0),
            rerank_calls: AtomicUsize::new(0),
        }
    }
    fn budget() -> Budget {
        Budget {
            intents: Duration::from_millis(10),
            search: Duration::from_millis(10),
            rerank: Duration::from_millis(10),
            total: Duration::from_secs(2),
        }
    }
    fn run(fake: &Fake, budget: Budget) -> Result<Vec<SearchVideo>, String> {
        run_with(fake, budget, Preferences::default())
    }
    fn run_with(
        fake: &Fake,
        budget: Budget,
        prefs: Preferences,
    ) -> Result<Vec<SearchVideo>, String> {
        tauri::async_runtime::block_on(async {
            generate_with_dependencies(
                "合成口味",
                prefs,
                fake,
                Instant::now() + budget.total,
                budget,
            )
            .await
        })
    }

    #[test]
    fn candidate_search_keeps_the_default_first_page_contract() {
        // 离线锁定生产适配器与搜索客户端的委托参数，无需游客身份或外部服务。
        let adapter = include_str!("recommendation.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(adapter.contains("..SearchRequest::new(keyword)"));
        let client = include_str!("../search.rs");
        assert!(client.contains("params.insert(\"tids\".to_owned(), key.tids.to_string())"));
        let request = SearchRequest::new("词");
        assert_eq!(
            (request.page, request.tids, request.rerank),
            (1, None, true)
        );
        assert!(request.order.is_none() && request.sort_mode.is_none());
    }

    #[test]
    fn first_keyword_restriction_returns_the_error_without_more_searches() {
        let error = "SEARCH_TEMPORARILY_RESTRICTED:53";
        let fake = fake(
            vec![
                Step::Ready(Err(error.into())),
                Step::Pending,
                Step::Pending,
                Step::Pending,
                Step::Pending,
            ],
            Step::Pending,
        );

        assert_eq!(run(&fake, BUDGET).unwrap_err(), error);
        assert_eq!(fake.search_calls.load(Ordering::SeqCst), 1);
        assert_eq!(fake.rerank_calls.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn later_keyword_restriction_reranks_the_candidates_already_found() {
        let fake = fake(
            vec![
                Step::Ready(Ok(vec![video("top", 10), video("first", 1)])),
                Step::Ready(Err("SEARCH_TEMPORARILY_RESTRICTED:300".into())),
                Step::Pending,
                Step::Pending,
                Step::Pending,
            ],
            Step::Ready(Ok(vec!["first".into(), "top".into()])),
        );

        let results = run(&fake, BUDGET).unwrap();
        assert_eq!(
            results
                .iter()
                .map(|video| video.bvid.as_str())
                .collect::<Vec<_>>(),
            ["first", "top"]
        );
        assert_eq!(fake.search_calls.load(Ordering::SeqCst), 2);
        assert_eq!(fake.rerank_calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn one_keyword_cannot_monopolize_candidates() {
        let tied = |id: &str| SearchVideo {
            title: format!("歌曲{id}"),
            ..video(id, 1)
        };
        let mut first: Vec<_> = (0..35).map(|i| tied(&format!("a{i}"))).collect();
        first[1].uploader = "后出现的重复条目".into();
        let fake = fake(
            vec![
                Step::Ready(Ok(first)),
                Step::Ready(Err("搜索失败".into())),
                Step::Ready(Ok(vec![tied("a1"), tied("b1"), tied("b2")])),
            ],
            Step::Ready(Ok(Vec::new())),
        );
        let results = run(&fake, BUDGET).unwrap();
        let mut expected = vec![
            "a0".to_owned(),
            "a1".into(),
            "b1".into(),
            "a2".into(),
            "b2".into(),
        ];
        expected.extend((3..28).map(|i| format!("a{i}")));
        assert_eq!(
            results.iter().map(|v| &v.bvid).collect::<Vec<_>>(),
            expected.iter().collect::<Vec<_>>()
        );
        assert_eq!(results[1].uploader, "测试作者");
        assert_eq!(fake.search_calls.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn partial_ai_order_fills_from_interleaved_relevance() {
        let page = (0..15).map(|n| video(&format!("a{n}"), n)).collect();
        let fake = fake(
            vec![Step::Ready(Ok(page)), Step::Ready(Ok(vec![video("b", 0)]))],
            Step::Ready(Ok(vec!["a7".into(), "unknown".into(), "a7".into()])),
        );
        let results = run(&fake, BUDGET).unwrap();
        assert_eq!(
            results.iter().map(|v| v.bvid.as_str()).collect::<Vec<_>>(),
            ["a7", "a0", "b", "a1", "a2", "a3", "a4", "a5", "a6", "a8", "a9", "a10"]
        );
    }

    #[test]
    fn exploration_survives_reranking_except_for_explicit_requests() {
        for explicit in [false, true] {
            let pages = (0..5)
                .map(|source| {
                    Step::Ready(Ok((0..8)
                        .map(|n| video(&format!("{source}x{n}"), n))
                        .collect()))
                })
                .collect();
            let ordered = (0..if explicit { 1 } else { 4 })
                .flat_map(|n| (0..3).map(move |s| format!("{s}x{n}")))
                .collect();
            let fake = fake(pages, Step::Ready(Ok(ordered)));
            let mut owned = OwnedSongs::default();
            owned.insert("3x0", "收藏", "歌手");
            let prefs = Preferences {
                owned,
                recent: vec!["4x0".into()],
                explicit,
            };
            let results = run_with(&fake, BUDGET, prefs).unwrap();
            assert_eq!(results.len(), if explicit { 3 } else { 12 });
            for source in ['3', '4'] {
                let count = results
                    .iter()
                    .filter(|v| v.bvid.starts_with(source))
                    .count();
                assert_eq!(count, if explicit { 0 } else { 2 });
            }
            assert!(results
                .iter()
                .all(|v| !matches!(v.bvid.as_str(), "3x0" | "4x0")));
            assert_eq!(fake.search_calls.load(Ordering::SeqCst), 5);
        }
    }

    #[test]
    fn stalled_rerank_returns_real_baseline_and_drops_work() {
        let fake = fake(
            vec![Step::Ready(Ok(vec![video("low", 1), video("high", 100)]))],
            Step::Pending,
        );
        let result = run(&fake, budget()).unwrap();
        assert_eq!(
            result.iter().map(|v| v.bvid.as_str()).collect::<Vec<_>>(),
            ["low", "high"]
        );
        assert_eq!(fake.dropped.load(Ordering::SeqCst), 1);
        assert_eq!(fake.rerank_calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn partial_search_timeout_keeps_candidates_and_can_still_rerank() {
        let fake = fake(
            vec![
                Step::Ready(Ok(vec![video("low", 1), video("high", 100)])),
                Step::Pending,
            ],
            Step::Ready(Ok(vec!["low".to_owned()])),
        );
        let result = run(&fake, budget()).unwrap();
        assert_eq!(
            result.iter().map(|v| v.bvid.as_str()).collect::<Vec<_>>(),
            ["low", "high"]
        );
        assert_eq!(fake.dropped.load(Ordering::SeqCst), 1);
        assert_eq!(fake.search_calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn total_budget_exhausted_during_search_skips_rerank() {
        let fake = fake(
            vec![Step::Ready(Ok(vec![video("candidate", 1)])), Step::Pending],
            Step::Pending,
        );
        let budget = Budget {
            intents: Duration::from_secs(2),
            search: Duration::from_secs(2),
            rerank: Duration::from_secs(2),
            total: Duration::from_millis(30),
        };
        let started = std::time::Instant::now();
        assert_eq!(run(&fake, budget).unwrap()[0].bvid, "candidate");
        assert!(started.elapsed() < Duration::from_secs(1));
        assert_eq!(fake.rerank_calls.load(Ordering::SeqCst), 0);
        assert_eq!(fake.dropped.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn rerank_is_bounded_by_the_remaining_total_budget() {
        let fake = fake(
            vec![Step::Ready(Ok(vec![video("candidate", 1)]))],
            Step::Pending,
        );
        let budget = Budget {
            intents: Duration::from_secs(2),
            search: Duration::from_secs(2),
            rerank: Duration::from_secs(2),
            total: Duration::from_millis(30),
        };
        let started = std::time::Instant::now();
        assert_eq!(run(&fake, budget).unwrap()[0].bvid, "candidate");
        assert!(started.elapsed() < Duration::from_secs(1));
        assert_eq!(fake.rerank_calls.load(Ordering::SeqCst), 1);
        assert_eq!(fake.dropped.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn no_candidates_and_intent_timeout_are_errors_and_do_not_start_rerank() {
        let no_candidates = fake(vec![Step::Pending], Step::Pending);
        assert!(run(&no_candidates, budget())
            .unwrap_err()
            .contains("推荐候选"));
        assert_eq!(no_candidates.rerank_calls.load(Ordering::SeqCst), 0);
        let intent_timeout = fake(vec![Step::Ready(Ok(Vec::new()))], Step::Pending);
        *intent_timeout.intent.lock().unwrap() = Some(Step::Pending);
        assert_eq!(run(&intent_timeout, budget()).unwrap_err(), INTENT_TIMEOUT);
        assert_eq!(intent_timeout.search_calls.load(Ordering::SeqCst), 0);
        assert_eq!(intent_timeout.dropped.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn rejected_or_unknown_rerank_uses_baseline_and_invalid_intents_fail() {
        for order in [
            Step::Ready(Err("HTTP 400".to_owned())),
            Step::Ready(Ok(vec!["unknown".to_owned()])),
            Step::Ready(Ok(Vec::new())),
        ] {
            let fake = fake(vec![Step::Ready(Ok(vec![video("candidate", 1)]))], order);
            assert_eq!(run(&fake, budget()).unwrap()[0].bvid, "candidate");
        }
        let fake = fake(Vec::new(), Step::Pending);
        assert!(run(&fake, budget()).unwrap_err().contains("关键词"));
        assert_eq!(fake.rerank_calls.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn an_already_expired_total_deadline_does_not_start_external_work() {
        let fake = fake(
            vec![Step::Ready(Ok(vec![video("candidate", 1)]))],
            Step::Pending,
        );
        let result = tauri::async_runtime::block_on(async {
            generate_with_dependencies(
                "合成口味",
                Preferences::default(),
                &fake,
                Instant::now(),
                budget(),
            )
            .await
        });
        assert_eq!(result.unwrap_err(), INTENT_TIMEOUT);
        assert!(fake.intent.lock().unwrap().is_some());
        assert_eq!(fake.search_calls.load(Ordering::SeqCst), 0);
    }
}
