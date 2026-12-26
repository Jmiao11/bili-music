use crate::{
    engine::{Command, Effect, Engine, Event, Input, Phase, Remembered},
    source::{Candidates, Failure, Source},
};
use std::sync::atomic::{AtomicU64, Ordering};

const TTL: u64 = 600_000;

#[derive(Clone, PartialEq)]
pub enum Request {
    Resolve {
        collection_id: Option<u64>,
        bvid: String,
        cid: Option<u64>,
    },
    TryNext,
}

impl Request {
    fn from_effect(effect: &Effect) -> Option<Self> {
        match effect {
            Effect::Resolve {
                collection_id,
                bvid,
                cid,
                ..
            } => Some(Self::Resolve {
                collection_id: *collection_id,
                bvid: bvid.clone(),
                cid: *cid,
            }),
            Effect::TryNext => Some(Self::TryNext),
            _ => None,
        }
    }

    pub async fn fetch(
        self,
        source: &mut Source,
        alternatives: Candidates,
    ) -> Result<(Event, Candidates), Failure> {
        source.alternatives = alternatives;
        let event = match self {
            Self::TryNext => source
                .next_candidate()
                .await
                .map(|url| Event::Resolved { url }),
            Self::Resolve {
                collection_id: Some(id),
                bvid,
                ..
            } => match source.collection(&bvid, id).await {
                Ok(data) => Ok(Event::Collection { data: Some(data) }),
                Err(class @ (Failure::Restricted | Failure::Network)) => Err(class),
                Err(_) => Ok(Event::Collection { data: None }),
            },
            Self::Resolve {
                bvid,
                cid: Some(cid),
                ..
            } => source
                .audio(&bvid, cid)
                .await
                .map(|url| Event::Resolved { url }),
            Self::Resolve { bvid, .. } => source
                .pages(&bvid)
                .await
                .map(|(pages, metadata)| Event::Pages { pages, metadata }),
        }?;
        Ok((event, std::mem::take(&mut source.alternatives)))
    }
}

struct Pending {
    id: u64,
    request: Request,
    // 真引擎追上预演时只接管结果，不打断网络请求。
    token: Option<u64>,
}

struct Entry {
    request: Request,
    event: Event,
    alternatives: Candidates,
    at: u64,
}

#[derive(Default)]
pub struct Preparation {
    pending: Option<Pending>,
    cache: Vec<Entry>,
    alternatives: Candidates,
    restricted: bool,
    network_failed: bool,
    planned: bool,
    preload: Option<String>,
}

fn player(token: u64, event: Event) -> Input {
    Input::Player {
        token,
        event,
        position_ms: None,
        duration_ms: None,
    }
}

fn step(
    engine: &mut Engine,
    input: Input,
    remembered: &impl Fn(&str) -> Option<Remembered>,
) -> Vec<Effect> {
    if matches!(
        input,
        Input::Command(_)
            | Input::Player {
                event: Event::Pages { .. } | Event::Ended | Event::Error { .. } | Event::Gain,
                ..
            }
    ) {
        engine.remembered = remembered(engine.bvid());
    }
    engine.handle(input)
}

impl Preparation {
    pub fn pending_id(&self) -> u64 {
        self.pending.as_ref().map_or(0, |p| p.id)
    }

    pub fn job(&mut self, id: u64) -> Option<(Request, Candidates)> {
        let pending = self.pending.as_ref().filter(|p| p.id == id)?;
        let alternatives = if pending.request == Request::TryNext {
            std::mem::take(&mut self.alternatives)
        } else {
            Candidates::default()
        };
        Some((pending.request.clone(), alternatives))
    }

    fn start(&mut self, request: Request, token: Option<u64>, out: &mut Vec<Effect>) {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        if let Some(p) = self
            .pending
            .as_mut()
            .filter(|p| p.token.is_none() && p.request == request)
        {
            p.token = token;
            return;
        }
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        self.pending = Some(Pending { id, request, token });
        out.push(Effect::Fetch { id });
    }

    pub fn finish(&mut self, event: Event, alternatives: Candidates, at: u64) -> Option<Input> {
        let pending = self.pending.take().unwrap();
        if let Some(token) = pending.token {
            self.alternatives = alternatives;
            // 正式刷新合集失败时仍沿用本地快照。
            let event = match (&pending.request, event) {
                (
                    Request::Resolve {
                        collection_id: Some(_),
                        ..
                    },
                    Event::Error {
                        class: Failure::Network,
                    },
                ) => Event::Collection { data: None },
                (_, event) => event,
            };
            return Some(player(token, event));
        }
        self.planned = false;
        match event {
            Event::Error {
                class: Failure::Restricted,
            } => self.restricted = true,
            Event::Error {
                class: Failure::Network,
            } => self.network_failed = true,
            _ => self.cache.push(Entry {
                request: pending.request,
                event,
                alternatives,
                at,
            }),
        }
        None
    }

    fn preview(
        &self,
        engine: &Engine,
        remembered: &impl Fn(&str) -> Option<Remembered>,
    ) -> (Option<Request>, Option<String>) {
        let mut preview = engine.clone();
        let mut event = Event::Ended;
        let mut used = Vec::new();
        loop {
            let input = player(preview.token, event);
            let effects = step(&mut preview, input, remembered);
            let Some(key) = effects.iter().find_map(Request::from_effect) else {
                let url = effects.into_iter().find_map(|e| match e {
                    Effect::Load { url, .. } => Some(url),
                    _ => None,
                });
                return (None, url);
            };
            let Some((i, entry)) = self
                .cache
                .iter()
                .enumerate()
                .find(|(i, e)| !used.contains(i) && e.request == key)
            else {
                return (Some(key), None);
            };
            used.push(i);
            event = entry.event.clone();
        }
    }

    pub fn handle(
        &mut self,
        engine: &mut Engine,
        input: Option<Input>,
        at: u64,
        remembered: impl Fn(&str) -> Option<Remembered>,
    ) -> Vec<Effect> {
        let mut out = Vec::new();
        let mut save = false;
        let mut publish = false;
        if self.cache.iter().any(|e| at - e.at >= TTL) {
            self.cache.retain(|e| at - e.at < TTL);
            self.planned = false;
        }
        if matches!(&input, Some(Input::Command(cmd)) if !matches!(cmd, Command::Play | Command::Pause | Command::Toggle))
        {
            self.planned = false;
        }
        let mut next = input;
        while let Some(input) = next.take() {
            let had_played = engine.played;
            let effects = step(engine, input, &remembered);
            if !had_played && engine.played && engine.phase == Phase::Playing {
                self.cache.clear();
                self.network_failed = false;
                self.planned = false;
            }
            for effect in effects {
                if let Some(request) = Request::from_effect(&effect) {
                    // 恢复播放需要新地址，即使下一首恰好是单曲循环也要保留它的候选。
                    let hit = self
                        .cache
                        .iter()
                        .position(|entry| !engine.played && entry.request == request);
                    if let Some(i) = hit.filter(|&i| {
                        !self.restricted || !matches!(self.cache[i].event, Event::Resolved { .. })
                    }) {
                        let entry = self.cache.remove(i);
                        self.alternatives = entry.alternatives;
                        next = Some(player(engine.token, entry.event));
                    } else if self.restricted {
                        self.restricted = false;
                        next = Some(player(
                            engine.token,
                            Event::Error {
                                class: Failure::Restricted,
                            },
                        ));
                    } else {
                        self.start(request, Some(engine.token), &mut out);
                    }
                } else {
                    match effect {
                        Effect::Save => save = true,
                        Effect::Publish => publish = true,
                        _ => out.push(effect),
                    }
                }
            }
        }
        if self
            .pending
            .as_ref()
            .is_some_and(|p| p.token.is_some_and(|t| t != engine.token))
        {
            self.pending = None;
        }
        // 暂停、短暂失焦和拖动后的缓冲不打断正在取的，也不拆掉已经缓冲好的第二项，否则恢复时会重复请求。
        let keep = self.planned
            && (self.preload.is_some() || self.pending.as_ref().is_some_and(|p| p.token.is_none()))
            && matches!(
                engine.phase,
                Phase::Paused | Phase::Buffering | Phase::Interrupted
            )
            && !out.iter().any(|e| matches!(e, Effect::Unload));
        let eligible = (engine.phase == Phase::Playing || keep)
            && engine.played
            && engine.duration > 0
            && engine.duration.saturating_sub(engine.position) <= 30_000;
        if !eligible || !self.planned {
            self.planned = eligible;
            let (request, url) = if eligible && !self.restricted && !self.network_failed {
                self.preview(engine, &remembered)
            } else {
                (None, None)
            };
            if let Some(request) = request {
                self.start(request, None, &mut out);
            } else if self.pending.as_ref().is_some_and(|p| p.token.is_none()) {
                self.pending = None;
            }
            if self.preload != url {
                self.preload = url.clone();
                out.push(Effect::Preload { url });
            }
        }
        if save {
            out.push(Effect::Save);
        }
        if publish {
            out.push(Effect::Publish);
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        pages::VideoPage,
        queue::{library_queue_entries, LibraryEntry, QueueInput},
        store::Change,
    };
    use serde_json::json;

    fn pages(count: u32) -> Event {
        Event::Pages {
            pages: (1..=count)
                .map(|page| VideoPage {
                    page,
                    cid: page.into(),
                    duration_seconds: 100,
                    ..Default::default()
                })
                .collect(),
            metadata: Default::default(),
        }
    }
    fn resolved(url: &str) -> Event {
        Event::Resolved { url: url.into() }
    }
    fn remembered(bvid: &str) -> Option<Remembered> {
        (bvid == "BV0000000001").then(|| {
            serde_json::from_value(json!({
                "lastPage":2, "lastCid":2, "pages":[{"page":2,"cid":2,"positionSeconds":37}]
            }))
            .unwrap()
        })
    }
    struct Run {
        e: Engine,
        p: Preparation,
        at: u64,
    }
    impl Run {
        fn new(count: u32) -> Self {
            let mut e = Engine::default();
            e.handle(Input::Command(Command::Append {
                entries: (0..6)
                    .map(|i| QueueInput {
                        bvid: format!("BV000000000{i}"),
                        ..Default::default()
                    })
                    .collect(),
            }));
            for event in [pages(count), resolved("当前"), Event::Playing] {
                e.handle(player(e.token, event));
            }
            e.position = 70_000;
            Self {
                e,
                p: Preparation::default(),
                at: 0,
            }
        }
        fn event(&mut self, event: Event) -> Vec<Effect> {
            let input = player(self.e.token, event);
            self.p.handle(&mut self.e, Some(input), self.at, remembered)
        }
        fn command(&mut self, command: Command) -> Vec<Effect> {
            self.p.handle(
                &mut self.e,
                Some(Input::Command(command)),
                self.at,
                remembered,
            )
        }
        fn finish(&mut self, event: Event) -> Vec<Effect> {
            let input = self.p.finish(event, Candidates::default(), self.at);
            self.p.handle(&mut self.e, input, self.at, remembered)
        }
        fn expect(&self, index: usize, cid: Option<u64>) {
            assert!(matches!(&self.p.pending.as_ref().unwrap().request,
                Request::Resolve { bvid, cid: c, .. } if bvid == &format!("BV000000000{index}") && *c == cid));
        }
    }
    fn no_fetch(out: &[Effect]) {
        assert!(!out.iter().any(|e| matches!(
            e,
            Effect::Fetch { .. } | Effect::Resolve { .. } | Effect::TryNext
        )));
    }
    fn loaded(out: &[Effect], expected: &str, position: u64) {
        no_fetch(out);
        assert!(out.iter().any(|e| matches!(e, Effect::Load { url, position_ms, play: true, .. } if url == expected && *position_ms == position)));
    }

    #[test]
    fn cached_pages_use_remembered_progress_without_extra_requests_or_side_effects() {
        let mut r = Run::new(1);
        r.e.config.progress_mode = "all".into();
        r.e.position -= 1;
        no_fetch(&r.event(Event::Position));
        r.e.position += 1;
        r.event(Event::Position);
        r.expect(1, None);
        let before = (r.e.snapshot(0), r.e.seed, r.e.token);
        assert!(matches!(
            r.finish(pages(3)).as_slice(),
            [Effect::Fetch { .. }]
        ));
        r.expect(1, Some(2));
        assert!(matches!(
            r.finish(resolved("下一首")).as_slice(),
            [Effect::Preload { url: Some(_) }]
        ));
        assert_eq!((r.e.snapshot(0), r.e.seed, r.e.token), before);
        loaded(&r.event(Event::Ended), "下一首", 37_000);
        assert!(r.p.cache.is_empty());
        assert_eq!(r.e.page().unwrap().cid, 2);
    }

    #[test]
    fn shuffle_queue_and_loop_replace_only_obsolete_work() {
        let mut r = Run::new(1);
        r.event(Event::Position);
        r.finish(pages(1));
        r.finish(resolved("原来"));
        r.e.seed = 1;
        let out = r.command(Command::SetShuffle { on: true });
        assert!(out
            .iter()
            .any(|e| matches!(e, Effect::Preload { url: None })));
        let index = *r.e.queue.random_remaining.last().unwrap();
        assert_ne!(index, 1);
        r.expect(index, None);
        let old = r.p.pending_id();
        no_fetch(&r.command(Command::SetShuffle { on: false }));
        assert!(r.p.job(old).is_none());
        r.command(Command::Move { from: 2, to: 1 });
        r.expect(2, None);
        let old = r.p.pending_id();
        r.command(Command::SetLoop {
            mode: "single".into(),
        });
        assert!(r.p.job(old).is_none());
        r.expect(0, Some(1));
        r.finish(resolved("循环"));
        loaded(&r.event(Event::Ended), "循环", 0);
        no_fetch(&r.event(Event::Playing));
        assert!(r.p.cache.is_empty());
    }

    #[test]
    fn disabled_page_replans_and_ended_takes_over_matching_request() {
        let mut r = Run::new(3);
        r.event(Event::Position);
        r.expect(0, Some(2));
        let old = r.p.pending_id();
        let mut config = r.e.config.clone();
        config
            .disabled_pages
            .insert("bv0000000000".into(), [2].into());
        r.command(Command::Configure(config));
        r.expect(0, Some(3));
        assert!(r.p.job(old).is_none());
        let id = r.p.pending_id();
        no_fetch(&r.event(Event::Ended));
        assert_eq!(r.p.pending_id(), id);
        loaded(&r.finish(resolved("第三段")), "第三段", 0);
    }

    #[test]
    fn preview_stops_after_five_real_failures_and_only_records_them_at_end() {
        let mut r = Run::new(1);
        r.e.queue.loop_mode = "list".into();
        r.event(Event::Position);
        for index in 1..=5 {
            r.expect(index, None);
            let out = r.finish(Event::Error {
                class: Failure::Unavailable,
            });
            assert!(out.iter().all(|e| matches!(e, Effect::Fetch { .. })));
        }
        assert_eq!(r.p.pending_id(), 0);
        assert_eq!(r.e.phase, Phase::Playing);
        assert!(r.e.notice.is_none());
        let out = r.event(Event::Ended);
        no_fetch(&out);
        assert_eq!(
            out.iter()
                .filter(|e| matches!(
                    e,
                    Effect::Journal {
                        change: Change::Unavailable { .. }
                    }
                ))
                .count(),
            5
        );
        assert_eq!(r.e.phase, Phase::Failed);
        assert_eq!(r.e.notice.unwrap()["text"], "连续五首无法播放，已停止");
    }

    #[test]
    fn restriction_stops_at_transition_but_network_retries_only_on_demand() {
        for class in [Failure::Network, Failure::Restricted] {
            let mut r = Run::new(1);
            r.event(Event::Position);
            r.finish(pages(1));
            no_fetch(&r.finish(Event::Error { class }));
            no_fetch(&r.event(Event::Position));
            no_fetch(&r.command(Command::SetLoop {
                mode: "list".into(),
            }));
            assert_eq!(r.e.phase, Phase::Playing);
            let out = r.event(Event::Ended);
            if class == Failure::Restricted {
                no_fetch(&out);
                assert_eq!(r.e.phase, Phase::Restricted);
            } else {
                r.expect(1, Some(1));
            }
        }
    }

    #[test]
    fn pause_and_focus_changes_keep_the_buffer_until_the_cache_expires() {
        let mut r = Run::new(1);
        r.event(Event::Position);
        r.finish(pages(1));
        r.finish(resolved("缓冲"));
        for out in [
            r.event(Event::Suppressed),
            r.event(Event::Gain),
            r.event(Event::Playing),
            r.command(Command::Pause),
            r.command(Command::Play),
            r.event(Event::Playing),
        ] {
            no_fetch(&out);
            assert!(!out.iter().any(|e| matches!(e, Effect::Preload { .. })));
        }
        r.at = TTL;
        let out = r.event(Event::Position);
        assert!(out
            .iter()
            .any(|e| matches!(e, Effect::Preload { url: None })));
        r.expect(1, None);
    }

    #[test]
    fn buffering_after_a_seek_does_not_restart_the_request_in_flight() {
        let mut r = Run::new(1);
        r.command(Command::Seek {
            position_ms: 80_000,
        });
        r.expect(1, None);
        let id = r.p.pending_id();
        for event in [Event::Buffering, Event::Playing] {
            no_fetch(&r.event(event));
            assert_eq!(r.p.pending_id(), id);
        }
        r.finish(pages(1));
        r.finish(resolved("下一首"));
        loaded(&r.event(Event::Ended), "下一首", 0);
    }

    #[test]
    fn expired_results_are_discarded_even_when_the_first_event_is_ended() {
        let mut r = Run::new(1);
        r.event(Event::Position);
        r.finish(pages(1));
        r.finish(resolved("已过期"));
        r.at = TTL;
        let out = r.event(Event::Ended);
        assert!(out.iter().any(|e| matches!(e, Effect::Fetch { .. })));
        r.expect(1, None);
        assert!(r.p.cache.is_empty());
    }

    #[test]
    fn resuming_the_current_track_preserves_the_next_tracks_own_candidates() {
        let mut r = Run::new(1);
        r.event(Event::Position);
        r.finish(pages(1));
        let alternatives = Candidates {
            candidates: ["http://127.0.0.1/backup".parse().unwrap()].into(),
            muxed: true,
            probe_error: Failure::Network,
        };
        let input = r.p.finish(resolved("下一首"), alternatives, r.at);
        r.p.handle(&mut r.e, input, r.at, remembered);
        r.command(Command::Pause);
        r.command(Command::Play);
        r.event(Event::Error {
            class: Failure::Http,
        });
        r.expect(0, Some(1));
        loaded(&r.finish(resolved("恢复")), "恢复", 70_000);
        no_fetch(&r.event(Event::Playing));
        loaded(&r.event(Event::Ended), "下一首", 0);
        r.event(Event::Error {
            class: Failure::Http,
        });
        let (request, alternatives) = r.p.job(r.p.pending_id()).unwrap();
        assert!(matches!(request, Request::TryNext));
        assert_eq!(alternatives.candidates[0].path(), "/backup");
        assert!(alternatives.muxed);
        assert_eq!(alternatives.probe_error, Failure::Network);
    }

    #[test]
    fn collection_refresh_and_skipping_a_bad_member_use_the_same_preview() {
        let mut r = Run::new(1);
        let entry: LibraryEntry = serde_json::from_value(json!({
            "kind":"collection", "entryId":"group", "collectionId":19,"anchorBvid":"BV0000000001",
            "title":"合集","thumbnailUrl":"","videoCount":2,"addedAt":"1","sourceStatus":"ok",
            "snapshot":{"fetchedAt":"1","items":[
                {"bvid":"BV0000000001","title":"一","uploader":"","thumbnailUrl":"","durationSeconds":100},
                {"bvid":"BV0000000002","title":"二","uploader":"","thumbnailUrl":"","durationSeconds":100}
            ]}
        })).unwrap();
        let entry = library_queue_entries(vec![entry]).pop().unwrap();
        let data = entry.collection.as_ref().unwrap().data.clone();
        r.command(Command::InsertNext { entry });
        assert!(matches!(
            r.p.pending.as_ref().unwrap().request,
            Request::Resolve {
                collection_id: Some(19),
                ..
            }
        ));
        r.finish(Event::Collection { data: Some(data) });
        r.expect(1, None);
        r.finish(Event::Error {
            class: Failure::Unavailable,
        });
        r.expect(2, None);
        r.finish(pages(1));
        r.finish(resolved("第二首"));
        loaded(&r.event(Event::Ended), "第二首", 0);
        assert_eq!(r.e.bvid(), "BV0000000002");
    }
}
