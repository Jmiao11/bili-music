use super::*;
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EvaluationFixture {
    legacy_queries: Vec<Query>,
    additional_queries: Vec<Query>,
    verified_types: Vec<VerifiedType>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VerifiedType {
    bvid: String,
    pages_count: usize,
    verified_type: ContentType,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    keyword: String,
    explicit_intent: bool,
    items: Vec<Item>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Item {
    raw_rank: usize,
    bvid: String,
    title: String,
    duration_seconds: u64,
    #[serde(default)]
    label: String,
    relevance: usize,
    content_type: ContentType,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    typeid: Option<String>,
    #[serde(default)]
    typename: Option<String>,
    #[serde(default)]
    description: Option<String>,
}

fn ids(videos: &[SearchVideo]) -> Vec<&str> {
    videos.iter().map(|v| v.bvid.as_str()).collect()
}

#[test]
fn reviewed_offline_search_rankings() {
    let queries = evaluation_fixture().legacy_queries;
    assert_eq!(queries.len(), 45);
    let mut hits = [[0; 2]; 2];
    let mut protected_queries = 0;
    let mut mixed_performance = None;
    let mut unchanged_examples = 0;
    let mut suitable_dropped = 0;
    for query in queries {
        let k = &query.keyword;
        assert_eq!(query.items.len(), 20);
        let mut videos = Vec::new();
        let mut suitable = BTreeMap::new();
        for (i, item) in query.items.iter().enumerate() {
            assert_eq!(item.raw_rank, i + 1);
            assert!(matches!(
                item.label.as_str(),
                "适合听歌" | "不适合" | "存疑"
            ));
            suitable.insert(item.bvid.as_str(), item.label == "适合听歌");
            videos.push(SearchVideo {
                bvid: item.bvid.clone(),
                title: item.title.clone(),
                duration_seconds: item.duration_seconds,
                uploader: String::new(),
                thumbnail_url: String::new(),
                play_count: None,
                pubdate: None,
            });
        }
        let raw = ids(&videos);
        assert_eq!(
            ids(&rerank_search_results(
                k,
                videos.clone(),
                false,
                SortMode::All
            )),
            raw
        );
        let base = score_search_results(k, videos.clone(), true, SortMode::All, false);
        let new = rerank_search_results(k, videos.clone(), true, SortMode::All);
        let old_order = ids(&base);
        let new_order = ids(&new);
        let mut expected = raw;
        expected.sort_unstable();
        for (i, order) in [&old_order, &new_order].into_iter().enumerate() {
            let mut actual = order.clone();
            actual.sort_unstable();
            assert_eq!(actual, expected, "{k}");
            for (j, limit) in [10, 20].into_iter().enumerate() {
                hits[i][j] += order.iter().take(limit).filter(|id| suitable[**id]).count();
            }
        }
        if query.explicit_intent {
            protected_queries += 1;
            assert_eq!(new_order, old_order, "显式意图查询逐条不变：{k}");
        }
        if matches!(
            k.as_str(),
            "学习纯音乐 一小时" | "游戏原声 歌单" | "跳舞的梵谷"
        ) {
            assert_eq!(new_order, old_order, "{k}");
            unchanged_examples += 1;
        }
        if k == "权御天下" {
            let rank =
                |order: &[&str]| order.iter().position(|id| *id == "BV1aiBqYtEPd").unwrap() + 1;
            mixed_performance = Some((rank(&old_order), rank(&new_order)));
        }
        suitable_dropped += old_order[..10]
            .iter()
            .filter(|id| suitable[**id] && !new_order[..10].contains(id))
            .count();
    }
    assert_eq!(
        (protected_queries, unchanged_examples, mixed_performance),
        (4, 3, Some((11, 19)))
    );
    assert_eq!(suitable_dropped, 0);
    assert!(hits[1][0] >= hits[0][0]);
    assert_eq!(hits, [[375, 700], [379, 700]]);
}

#[test]
fn voucher_is_a_terminal_search_error_even_with_results() {
    for result in [
        serde_json::json!([]),
        serde_json::json!([{"bvid":"BV0000000001"}]),
    ] {
        let env:SearchEnvelope=serde_json::from_value(serde_json::json!({"code":0,"message":"ok","data":{"v_voucher":"synthetic","result":result}})).unwrap();
        assert!(
            matches!(env.data.unwrap().check_search_restriction(), Err(SearchAttemptError::Fatal(message)) if message=="SEARCH_TEMPORARILY_RESTRICTED")
        );
    }
    for data in [r#"{}"#, r#"{"v_voucher":null}"#, r#"{"v_voucher":""}"#] {
        assert!(serde_json::from_str::<SearchData>(data)
            .unwrap()
            .check_search_restriction()
            .is_ok());
    }
}

fn evaluation_fixture() -> EvaluationFixture {
    serde_json::from_str(include_str!("../../tests/fixtures/search-evaluation.json")).unwrap()
}

impl Item {
    fn raw(&self) -> RawSearchVideo {
        serde_json::from_value(serde_json::json!({
            "type": "video",
            "bvid": self.bvid,
            "title": self.title,
            "author": "",
            "pic": "",
            "duration": self.duration_seconds.to_string(),
            "description": self.description,
            "tag": self.tag,
            "typeid": self.typeid,
            "typename": self.typename,
        }))
        .unwrap()
    }

    fn prediction(&self) -> ContentType {
        classify_search_content(
            &SearchVideo::from_raw(self.raw()).unwrap(),
            self.description.as_deref().unwrap_or_default(),
            self.tag.as_deref().unwrap_or_default(),
            self.typeid.as_deref().map(|value| value.parse().unwrap()),
            self.typename.as_deref().unwrap_or_default(),
        )
    }

    fn legacy_duration_prediction(&self) -> ContentType {
        // The old modes do not classify. Reconstruct only their maximum-score durations.
        if duration_score(self.duration_seconds, false) == 1.0 {
            ContentType::Single
        } else if collection_duration_score(self.duration_seconds) == 1.0 {
            ContentType::Collection
        } else {
            ContentType::Uncertain
        }
    }
}

const CONTENT_TYPES: [ContentType; 4] = [
    ContentType::Uncertain,
    ContentType::Single,
    ContentType::Collection,
    ContentType::SingleLoop,
];

#[derive(Default)]
struct Counts {
    hits: usize,
    predicted: usize,
    actual: usize,
}

fn classification_counts(
    truth: &BTreeMap<&str, ContentType>,
    items: &BTreeMap<&str, &Item>,
    predict: fn(&Item) -> ContentType,
) -> [Counts; 4] {
    let mut counts: [Counts; 4] = std::array::from_fn(|_| Counts::default());
    for (&bvid, &expected) in truth {
        let actual = predict(items[bvid]);
        counts[expected as usize].actual += 1;
        counts[actual as usize].predicted += 1;
        if actual == expected {
            counts[actual as usize].hits += 1;
        }
    }
    counts
}

fn print_classification(label: &str, counts: &[Counts; 4]) {
    for (kind, count) in CONTENT_TYPES.into_iter().zip(counts) {
        println!(
            "{label}\t{kind:?}\t{}\t{}\t{}",
            count.hits, count.predicted, count.actual
        );
    }
}

#[derive(Default)]
struct ModePurity {
    before_sum: f64,
    after_sum: f64,
    queries: usize,
}

impl ModePurity {
    fn before(&self) -> f64 {
        self.before_sum / self.queries as f64
    }
    fn after(&self) -> f64 {
        self.after_sum / self.queries as f64
    }
}

fn add_mode_purity(
    purity: &mut ModePurity,
    before: &[SearchVideo],
    after: &[SearchVideo],
    truth: &BTreeMap<&str, ContentType>,
    target: ContentType,
) {
    let k = before
        .iter()
        .filter(|item| truth.get(item.bvid.as_str()) == Some(&target))
        .count()
        .min(10);
    if k == 0 {
        return;
    }
    let score = |items: &[SearchVideo]| {
        items
            .iter()
            .filter_map(|item| truth.get(item.bvid.as_str()))
            .take(k)
            .filter(|&&kind| kind == target)
            .count() as f64
            / k as f64
    };
    purity.before_sum += score(before);
    purity.after_sum += score(after);
    purity.queries += 1;
}

#[test]
fn content_modes_meet_offline_acceptance() {
    let fixture = evaluation_fixture();
    assert_eq!(fixture.legacy_queries.len(), 45);
    assert_eq!(fixture.additional_queries.len(), 28);
    assert_eq!(fixture.verified_types.len(), 35);
    let queries: Vec<_> = fixture
        .legacy_queries
        .iter()
        .chain(&fixture.additional_queries)
        .collect();
    let mut items = BTreeMap::new();
    let mut annotated = BTreeMap::new();
    for q in &queries {
        assert_eq!(q.items.len(), 20);
        for (index, row) in q.items.iter().enumerate() {
            assert_eq!(index + 1, row.raw_rank);
            assert!(row.relevance <= 2);
            let id = row.bvid.as_str();
            if let Some(old) = annotated.insert(id, row.content_type) {
                assert_eq!(old, row.content_type, "{id}");
            }
            // Use the richest search response for unique-BV classification, never detail fields.
            let selected: &mut &Item = items.entry(id).or_insert(row);
            if selected.tag.is_none() && row.tag.is_some() {
                *selected = row;
            }
        }
    }
    let independent: BTreeMap<_, _> = fixture
        .verified_types
        .iter()
        .map(|entry| {
            assert!(entry.pages_count > 0);
            (entry.bvid.as_str(), entry.verified_type)
        })
        .collect();
    assert_eq!(independent.len(), 35);
    assert_eq!(annotated.len(), 1_367);
    let prior = classification_counts(&independent, &items, Item::legacy_duration_prediction);
    let fresh = classification_counts(&independent, &items, Item::prediction);
    print_classification("a-before", &prior);
    print_classification("a-after", &fresh);
    print_classification(
        "b-before",
        &classification_counts(&annotated, &items, Item::legacy_duration_prediction),
    );
    print_classification(
        "b-after",
        &classification_counts(&annotated, &items, Item::prediction),
    );
    // Pin the accepted per-class precision, in addition to the duration-only floor.
    let precision_floors = [(7, 9), (1, 1), (1, 1), (1, 1)];
    for ((previous, current), (hits, predicted)) in prior.iter().zip(&fresh).zip(precision_floors) {
        assert!(
            current.hits * predicted >= hits * current.predicted,
            "a: accepted precision regressed"
        );
        assert!(current.predicted > 0);
        assert!(
            current.hits * previous.predicted >= previous.hits * current.predicted,
            "a: precision regressed"
        );
    }
    for entry in &fixture.verified_types {
        let row = items[entry.bvid.as_str()];
        let actual = row.prediction();
        if actual != entry.verified_type {
            println!(
                "a-wrong\t{}\t{}\t{}\t{:?}\t{:?}\t{}",
                entry.bvid,
                entry.pages_count,
                row.duration_seconds,
                entry.verified_type,
                actual,
                row.title
            );
        }
    }
    for q in &queries {
        let baseline = rerank_search_results(
            &q.keyword,
            q.items
                .iter()
                .map(|r| SearchVideo::from_raw(r.raw()).unwrap())
                .collect(),
            true,
            SortMode::All,
        );
        let actual = rank_search_response(
            &q.keyword,
            q.items.iter().map(Item::raw).collect(),
            true,
            SortMode::All,
        );
        assert_eq!(
            ids(&actual),
            ids(&baseline),
            "all-mode order changed for {}",
            q.keyword
        );
    }

    for (mode, target) in [
        (SortMode::Single, ContentType::Single),
        (SortMode::Collection, ContentType::Collection),
    ] {
        let mut a = ModePurity::default();
        let mut b = ModePurity::default();
        for q in &queries {
            let baseline = rerank_search_results(
                &q.keyword,
                q.items
                    .iter()
                    .map(|r| SearchVideo::from_raw(r.raw()).unwrap())
                    .collect(),
                true,
                mode,
            );
            let after = rank_search_response(
                &q.keyword,
                q.items.iter().map(Item::raw).collect(),
                true,
                mode,
            );
            let mut expected = ids(&baseline);
            let mut actual = ids(&after);
            expected.sort_unstable();
            actual.sort_unstable();
            assert_eq!(
                expected, actual,
                "result multiset changed for {} ({mode:?})",
                q.keyword
            );
            add_mode_purity(&mut a, &baseline, &after, &independent, target);
            add_mode_purity(&mut b, &baseline, &after, &annotated, target);
        }
        for (label, stats) in [("a", &a), ("b", &b)] {
            println!(
                "purity\t{label}\t{mode:?}\t{}\t{:.12}\t{:.12}",
                stats.queries,
                stats.before(),
                stats.after()
            );
        }
        // Fixed-point floors preserve the accepted result to ten decimal places.
        let accepted_purity = match mode {
            SortMode::Single => 9_348_861_284,
            SortMode::Collection => 8_105_691_057,
            SortMode::All => unreachable!(),
        };
        assert!(
            (b.after() * 1e10).round() as u64 >= accepted_purity,
            "b: accepted purity regressed for {mode:?}"
        );
        match mode {
            SortMode::Single => assert!(b.after() >= b.before(), "single purity dropped"),
            SortMode::Collection => assert!(
                b.after() >= 0.80,
                "collection purity {:.3} below 80%",
                b.after()
            ),
            SortMode::All => unreachable!(),
        }
    }
}
