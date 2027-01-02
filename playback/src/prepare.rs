use crate::{
    engine::{Command, Effect, Engine, Event, Input, Phase},
    source::{Allowed, AudioQuality, Candidates, Failure, Source},
};
use std::sync::atomic::{AtomicU64, Ordering};

const TTL: u64 = 600_000;

#[derive(Clone, PartialEq)]
pub enum Request {
    Resolve {
        collection_id: Option<u64>,
        bvid: String,
        cid: Option<u64>,
        quality: AudioQuality,
        allowed: Allowed,
        switching: bool,
        online_only: bool,
        requested_cid: Option<u64>,
    },
    RefreshPages {
        bvid: String,
    },
    TryNext,
}

impl Request {
    fn from_effect(effect: &Effect, engine: &Engine) -> Option<Self> {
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
                quality: engine.request_quality(),
                allowed: engine.allowed(engine.request_quality()),
                switching: engine.switching,
                online_only: engine.online_only,
                requested_cid: if cid.is_none() {
                    engine.requested_page().and_then(|p| p.cid)
                } else {
                    None
                },
            }),
            Effect::TryNext => Some(Self::TryNext),
            _ => None,
        }
    }

    pub fn needs_account(&self) -> bool {
        matches!(
            self,
            Self::Resolve {
                cid: Some(_),
                quality,
                allowed,
                ..
            } if quality.wants_premium() && *allowed != Allowed::default()
        )
    }

    pub async fn fetch(
        self,
        source: &mut Source,
        alternatives: Candidates,
        cookie: Option<&str>,
    ) -> Result<(Event, Candidates), Failure> {
        let resolved = |url, choices: &Candidates| Event::Resolved {
            url,
            measured_lufs: choices.measured_lufs,
            audio_id: choices.audio_id,
            available_audio_ids: choices.available_audio_ids.clone(),
            audio_bitrates: choices.audio_bitrates.clone(),
        };
        source.alternatives = alternatives;
        let event = match self {
            Self::RefreshPages { bvid } => source
                .pages(&bvid)
                .await
                .map(|(pages, _)| Event::PagesUpdated { pages }),
            Self::TryNext => source
                .next_candidate()
                .await
                .map(|url| resolved(url, &source.alternatives)),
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
                quality,
                allowed,
                ..
            } => source
                .audio(&bvid, cid, quality, cookie, allowed)
                .await
                .map(|url| resolved(url, &source.alternatives)),
            Self::Resolve { bvid, .. } => {
                source
                    .pages(&bvid)
                    .await
                    .map(|(pages, metadata)| Event::Pages {
                        pages,
                        metadata,
                        cached: false,
                    })
            }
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
            if matches!(pending.request, Request::RefreshPages { .. }) {
                return match event {
                    Event::Error { class } if class != Failure::Restricted => None,
                    _ => Some(player(token, event)),
                };
            }
            if matches!(
                pending.request,
                Request::Resolve {
                    switching: true,
                    ..
                }
            ) {
                if let Event::Error { class } = event {
                    if class != Failure::Restricted {
                        return Some(player(token, Event::SwitchFailed));
                    }
                }
            }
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

    fn preview(&self, engine: &Engine) -> (Option<Request>, Option<String>) {
        let mut preview = engine.clone();
        let mut event = Event::Ended;
        let mut used = Vec::new();
        loop {
            let input = player(preview.token, event);
            let effects = preview.handle(input);
            let Some(key) = effects
                .iter()
                .find_map(|effect| Request::from_effect(effect, &preview))
            else {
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

    pub fn handle(&mut self, engine: &mut Engine, input: Option<Input>, at: u64) -> Vec<Effect> {
        let mut out = Vec::new();
        engine.update_clock(at, &mut out);
        let mut save = false;
        let mut publish = !out.is_empty();
        if self.cache.iter().any(|e| at - e.at >= TTL) {
            self.cache.retain(|e| at - e.at < TTL);
            self.planned = false;
        }
        if matches!(&input, Some(Input::Command(cmd)) if !matches!(cmd, Command::Play | Command::Pause | Command::Toggle))
        {
            self.planned = false;
        }
        if matches!(input, Some(Input::Command(Command::AccountChanged)))
            || matches!(&input, Some(Input::Command(Command::Configure(c))) if c.account_expired != engine.config.account_expired)
        {
            self.cache.clear();
            self.alternatives = Candidates::default();
            if self.pending.as_ref().is_some_and(|p| {
                p.token.is_none()
                    || matches!(
                        p.request,
                        Request::Resolve { cid: Some(_), .. } | Request::TryNext
                    )
            }) {
                self.pending = None;
            }
        }
        let mut next = input;
        while let Some(input) = next.take() {
            // 正式读流断网也要记入候选结果，否则余下地址全是 HTTP 错误时会误跳下一首。
            if matches!(input, Input::Player { token, event: Event::Error { class: Failure::Network }, .. } if token == engine.token)
            {
                self.alternatives.probe_error = Failure::Network;
            }
            let had_played = engine.played;
            let effects = engine.handle(input);
            if !had_played && engine.played && engine.phase == Phase::Playing {
                self.cache.clear();
                self.network_failed = false;
                self.planned = false;
            }
            for effect in effects {
                if let Some(request) = Request::from_effect(&effect, engine) {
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
        // 首次出声后才刷新已有的多 P 列表，仍用同一条可取消的工作队列。
        if engine.phase == Phase::Playing
            && !engine.pages_checked
            && engine.pages.len() > 1
            && self.pending.is_none()
            && !self.restricted
        {
            engine.pages_checked = true;
            self.start(
                Request::RefreshPages {
                    bvid: engine.bvid().into(),
                },
                Some(engine.token),
                &mut out,
            );
        }
        // 暂停、短暂失焦和拖动后的缓冲不打断正在取的，也不拆掉已经缓冲好的第二项，否则恢复时会重复请求。
        let keep = self.planned
            && (self.preload.is_some() || self.pending.as_ref().is_some_and(|p| p.token.is_none()))
            && matches!(
                engine.phase,
                Phase::Paused | Phase::Buffering | Phase::Interrupted
            )
            && !out.iter().any(|e| matches!(e, Effect::Unload));
        let eligible = !engine.switching
            && !self
                .pending
                .as_ref()
                .is_some_and(|p| matches!(p.request, Request::RefreshPages { .. }))
            && (engine.phase == Phase::Playing || keep)
            && engine.played
            && engine.duration > 0
            && engine.duration.saturating_sub(engine.position) <= 30_000;
        if !eligible || !self.planned {
            self.planned = eligible;
            let (request, url) = if eligible && !self.restricted && !self.network_failed {
                self.preview(engine)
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
            cached: false,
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
        Event::Resolved {
            url: url.into(),
            measured_lufs: None,
            audio_id: Some(30280),
            available_audio_ids: vec![30280],
            audio_bitrates: Default::default(),
        }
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
            self.p.handle(&mut self.e, Some(input), self.at)
        }
        fn command(&mut self, command: Command) -> Vec<Effect> {
            self.p
                .handle(&mut self.e, Some(Input::Command(command)), self.at)
        }
        fn finish(&mut self, event: Event) -> Vec<Effect> {
            let input = self.p.finish(event, Candidates::default(), self.at);
            self.p.handle(&mut self.e, input, self.at)
        }
        fn expect(&self, index: usize, cid: Option<u64>) {
            assert!(matches!(&self.p.pending.as_ref().unwrap().request,
                Request::Resolve { bvid, cid: c, .. } if bvid == &format!("BV000000000{index}") && *c == cid));
        }
    }
    fn waiting() -> Run {
        let mut r = Run::new(1);
        r.at = 42_000;
        r.command(Command::Next);
        r.finish(Event::Error {
            class: Failure::Network,
        });
        assert_eq!(
            (r.e.phase, r.e.wanted, r.e.queue.current_index),
            (Phase::Offline, true, 1)
        );
        r
    }

    #[test]
    fn offline_backoff_is_silent_and_resumes_the_latest_position() {
        let mut r = waiting();
        let notice = r.e.notice.clone();
        assert_eq!(notice.as_ref().unwrap()["kind"], "error");
        assert_eq!(
            notice.as_ref().unwrap()["text"],
            "网络断开，恢复后会自动接着放。"
        );
        r.command(Command::Seek {
            position_ms: 12_345,
        });
        for delay in [5, 15, 30, 60, 60] {
            r.at += delay * 1000 - 1;
            no_fetch(&r.event(Event::Position));
            r.at += 1;
            r.event(Event::Position);
            r.expect(1, None);
            no_fetch(&r.event(Event::Position));
            r.finish(Event::Error {
                class: Failure::Network,
            });
            assert_eq!(r.e.phase, Phase::Offline);
            assert_eq!(r.e.notice, notice);
        }
        r.command(Command::Play);
        r.finish(pages(1));
        assert_eq!(r.e.phase, Phase::Offline);
        loaded(&r.finish(resolved("新地址")), "新地址", 12345);
        assert_eq!(r.e.phase, Phase::Buffering);
        r.event(Event::Playing);
        r.at += 300_000;
        r.event(Event::Position);
        assert_eq!(r.e.phase, Phase::Playing);
        assert!(r.e.notice.is_none());
    }

    #[test]
    fn offline_callback_throttles_and_stops_on_restriction() {
        let mut r = waiting();
        r.at += 3000;
        r.event(Event::NetworkAvailable);
        r.expect(1, None);
        no_fetch(&r.event(Event::NetworkAvailable));
        r.finish(Event::Error {
            class: Failure::Network,
        });
        r.at += 500;
        no_fetch(&r.event(Event::NetworkAvailable));
        r.at += 3000;
        r.event(Event::NetworkAvailable);
        r.finish(Event::Error {
            class: Failure::Restricted,
        });
        assert_eq!((r.e.phase, r.e.wanted), (Phase::Restricted, false));
        r.at += 60_000;
        no_fetch(&r.event(Event::NetworkAvailable));
        no_fetch(&r.event(Event::Position));
    }

    #[test]
    fn offline_cancel_rejects_late_results_and_callbacks() {
        for reason in [
            "pause",
            "stop",
            "unplug",
            "focusLoss",
            "otherAudio",
            "dismiss",
            "clear",
        ] {
            let mut r = waiting();
            r.command(Command::Play);
            let token = r.e.token;
            r.at += 3000;
            match reason {
                "pause" | "stop" => r.command(Command::Pause),
                "unplug" | "focusLoss" => r.event(Event::Paused),
                "otherAudio" => {
                    for _ in 0..5 {
                        no_fetch(&r.event(Event::OtherAudio));
                        assert!(r.e.wanted);
                        r.at += 1000;
                    }
                    r.event(Event::OtherAudio)
                }
                "dismiss" => r.command(Command::Dismiss),
                "clear" => r.command(Command::Clear),
                _ => unreachable!(),
            };
            assert!(!r.e.wanted, "{reason}");
            assert!(r.e.notice.is_none(), "{reason}");
            assert_eq!(r.p.pending_id(), 0);
            assert!(r.e.handle(player(token, resolved("过期"))).is_empty());
            r.at += 60_000;
            no_fetch(&r.event(Event::NetworkAvailable));
            no_fetch(&r.event(Event::Position));
            assert!(!r.e.wanted);
        }
    }

    #[test]
    fn offline_deadline_precedes_late_success_and_is_not_a_freeze() {
        let mut r = waiting();
        r.e.heartbeat(r.at);
        r.command(Command::Seek {
            position_ms: 41_000,
        });
        r.command(Command::Play);
        r.finish(pages(1));
        r.at += 300_000;
        assert!(!r.e.check_freeze(r.at, None, 99));
        let effects = r.finish(resolved("迟到"));
        assert!(!effects.iter().any(|e| matches!(e, Effect::Load { .. })));
        assert_eq!(
            (r.e.wanted, r.e.phase, r.e.position),
            (false, Phase::Offline, 41_000)
        );
        assert_eq!(
            r.e.notice.as_ref().unwrap()["text"],
            "音频源暂时连不上，已保留播放进度，点击播放重试。"
        );
        assert!(r.e.notice.as_ref().unwrap()["text"]
            .as_str()
            .unwrap()
            .contains("点击播放重试"));
        no_fetch(&r.event(Event::NetworkAvailable));
        r.command(Command::Play);
        r.expect(1, Some(1));
    }

    #[test]
    fn offline_call_cancels_the_request_and_only_resumes_before_deadline() {
        for expired in [false, true] {
            let mut r = waiting();
            r.event(Event::OtherAudio);
            assert!(r.e.wanted);
            r.command(Command::Play);
            r.event(Event::Suppressed);
            assert_eq!(r.e.phase, Phase::Interrupted);
            assert_eq!(r.p.pending_id(), 0);
            r.at += if expired { 300_000 } else { 1000 };
            no_fetch(&r.event(Event::NetworkAvailable));
            r.event(Event::Gain);
            assert_eq!(r.e.wanted, !expired);
            assert_eq!(r.p.pending_id() != 0, !expired);
            assert_eq!(r.e.phase, Phase::Offline);
        }
    }

    #[test]
    fn offline_next_replaces_the_wait_and_new_song_can_wait_again() {
        let mut r = waiting();
        r.at += 290_000;
        r.command(Command::Next);
        r.expect(2, None);
        assert_eq!(r.e.phase, Phase::Loading);
        r.finish(Event::Error {
            class: Failure::Network,
        });
        r.at += 12_000;
        r.event(Event::Position);
        r.expect(2, None);
        assert!(r.e.wanted);
    }

    #[test]
    fn offline_after_playing_preserves_progress_and_expires_during_buffering() {
        let mut r = Run::new(1);
        r.at = 1000;
        r.event(Event::Error {
            class: Failure::Network,
        });
        for _ in 0..2 {
            assert_eq!(r.e.phase, Phase::Loading);
            r.event(Event::Retry);
            r.finish(Event::Error {
                class: Failure::Network,
            });
        }
        assert_eq!(
            (r.e.phase, r.e.wanted, r.e.position),
            (Phase::Offline, true, 70_000)
        );
        let saved: Engine = serde_json::from_value(serde_json::to_value(&r.e).unwrap()).unwrap();
        assert!(!saved.wanted && saved.wait_deadline().is_none());
        r.at += 5000;
        r.event(Event::Position);
        loaded(&r.finish(resolved("恢复")), "恢复", 70_000);
        r.at += 295_000;
        let effects = r.event(Event::Playing);
        assert!(effects.iter().any(|e| matches!(e, Effect::Unload)));
        assert_eq!(
            (r.e.phase, r.e.wanted, r.e.position),
            (Phase::Offline, false, 70_000)
        );
    }

    #[test]
    fn offline_validation_retries_after_dns_race_even_at_max_backoff() {
        for validated_early in [false, true] {
            let mut r = waiting();
            for delay in [5000, 15000, 30000] {
                r.at += delay;
                r.event(Event::Position);
                r.finish(Event::Error {
                    class: Failure::Network,
                });
            }
            r.at += 3000;
            r.event(Event::NetworkAvailable);
            r.expect(1, None);
            r.at += 500;
            if validated_early {
                no_fetch(&r.event(Event::NetworkAvailable));
            }
            r.finish(Event::Error {
                class: Failure::Network,
            });
            r.at += if validated_early { 1500 } else { 4500 };
            r.event(Event::Position);
            r.expect(1, None);
            r.finish(pages(1));
            loaded(&r.finish(resolved("重连")), "重连", 0);
            r.event(Event::Playing);
            assert_eq!(r.e.phase, Phase::Playing);
        }
    }

    #[test]
    fn offline_first_read_tries_backups_before_waiting_again() {
        let mut r = waiting();
        r.command(Command::Play);
        r.finish(pages(1));
        r.finish(resolved("首选"));
        r.event(Event::Error {
            class: Failure::Network,
        });
        assert_eq!(r.e.phase, Phase::Offline);
        assert!(matches!(
            r.p.pending.as_ref().map(|p| &p.request),
            Some(Request::TryNext)
        ));
        loaded(&r.finish(resolved("备选")), "备选", 0);
        r.event(Event::Error {
            class: Failure::Network,
        });
        r.finish(Event::Error {
            class: Failure::Network,
        });
        assert_eq!(
            (r.e.phase, r.e.wanted, r.p.pending_id()),
            (Phase::Offline, true, 0)
        );
    }

    #[test]
    fn offline_manual_play_restarts_the_deadline_and_backoff() {
        let mut r = waiting();
        r.at += 290_000;
        r.command(Command::Play);
        no_fetch(&r.command(Command::Play));
        r.finish(Event::Error {
            class: Failure::Network,
        });
        assert_eq!(r.e.wait_deadline(), Some(r.at + 300_000));
        r.at += 5000;
        r.event(Event::Position);
        r.expect(1, None);
    }

    #[test]
    fn offline_short_sound_rejects_the_url_without_cancelling_wait() {
        let mut r = waiting();
        r.command(Command::Play);
        r.finish(pages(1));
        r.event(Event::OtherAudio);
        let out = r.finish(resolved("提示音期间"));
        assert!(!out.iter().any(|e| matches!(e, Effect::Load { .. })));
        assert_eq!((r.e.phase, r.e.wanted), (Phase::Offline, true));
        r.at += 5000;
        r.event(Event::Position);
        r.expect(1, Some(1));
        loaded(&r.finish(resolved("提示音结束")), "提示音结束", 0);
    }

    #[test]
    fn review_gain_accepts_the_new_stream_after_a_short_sound() {
        let mut r = waiting();
        for delay in [5000, 15000, 30000] {
            r.at += delay;
            r.event(Event::Position);
            r.finish(Event::Error {
                class: Failure::Network,
            });
        }
        r.event(Event::OtherAudio);
        r.event(Event::Suppressed);
        r.at = r.e.wait_deadline().unwrap() - 10_000;
        r.event(Event::Gain);
        r.finish(pages(1));
        loaded(&r.finish(resolved("恢复")), "恢复", 0);
        r.event(Event::Playing);
        assert_eq!(r.e.phase, Phase::Playing);
    }

    #[test]
    fn review_bad_cache_during_quality_switch_restores_previous_without_network() {
        let mut r = Run::new(1);
        r.command(Command::Next);
        r.finish(pages(1));
        let old = "file:///cache/old.m4a";
        r.finish(resolved(old));
        r.event(Event::Playing);
        r.e.position = 20_000;
        r.command(Command::Configure(crate::engine::Config {
            quality: AudioQuality::Aac64,
            ..Default::default()
        }));
        r.finish(Event::Resolved {
            url: "file:///cache/broken.m4a".into(),
            measured_lufs: None,
            audio_id: Some(30216),
            available_audio_ids: vec![30280, 30216],
            audio_bitrates: Default::default(),
        });
        let out = r.event(Event::Error {
            class: Failure::CacheFile,
        });
        let discarded: Vec<_> = out
            .iter()
            .filter_map(|fx| match fx {
                Effect::DiscardCache { cid, audio_id, .. } => Some((*cid, *audio_id)),
                _ => None,
            })
            .collect();
        assert_eq!(discarded, [(1, 30216)]);
        loaded(&out, old, 20_000);
        assert_eq!(r.e.audio_id(), Some(30280));
        assert_eq!(
            r.e.notice.as_ref().unwrap()["text"],
            "切换音质失败，已恢复原音质"
        );
    }

    #[test]
    fn cached_hires_without_a_decoder_retries_aac_and_keeps_the_file() {
        let mut r = Run::new(1);
        r.command(Command::Next);
        r.finish(pages(1));
        r.finish(Event::Resolved {
            url: "file:///cache/hires.m4a".into(),
            measured_lufs: None,
            audio_id: Some(30251),
            available_audio_ids: vec![30251, 30280],
            audio_bitrates: Default::default(),
        });
        let out = r.event(Event::Error {
            class: Failure::Decode,
        });
        assert!(!out
            .iter()
            .any(|fx| matches!(fx, Effect::DiscardCache { .. })));
        assert!(matches!(
            r.p.pending.as_ref().unwrap().request,
            Request::Resolve {
                allowed: Allowed { hires: false, .. },
                online_only: false,
                ..
            }
        ));
        loaded(&r.finish(resolved("AAC")), "AAC", 0);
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
    fn switching_uses_last_choice_position_and_intent_and_rolls_back_once() {
        let mut r = Run::new(1);
        r.e.position = 20_000;
        let initial = r.e.token;
        r.command(configure(AudioQuality::HiRes));
        let superseded = r.p.pending_id();
        assert!(r.p.job(superseded).unwrap().0.needs_account());
        r.command(configure(AudioQuality::Aac64));
        assert!(r.p.job(superseded).is_none());
        assert!(!r.p.job(r.p.pending_id()).unwrap().0.needs_account());
        assert_eq!(r.e.token, initial);
        r.command(Command::Seek {
            position_ms: 33_000,
        });
        r.command(Command::Pause);
        let out = r.finish(Event::Resolved {
            url: "新地址".into(),
            measured_lufs: None,
            audio_id: Some(30216),
            available_audio_ids: vec![30280, 30216],
            audio_bitrates: Default::default(),
        });
        assert!(out.iter().any(|e| matches!(
            e,
            Effect::Load {
                position_ms: 33_000,
                play: false,
                ..
            }
        )));
        assert_eq!(r.e.state(0)["audioId"], 30216);
        assert!(!serde_json::to_string(&r.e).unwrap().contains("新地址"));
        let out = r.event(Event::Error {
            class: Failure::Decode,
        });
        assert!(out.iter().any(
            |e| matches!(e,Effect::Load {url,position_ms:33_000,play:false,..} if url=="当前")
        ));
        assert_eq!(r.e.state(0)["audioId"], 30280);
        r.event(Event::Ready);
        r.command(configure(AudioQuality::Aac132));
        let before = r.e.token;
        r.finish(Event::Error {
            class: Failure::Network,
        });
        assert_eq!(r.e.token, before);
        assert_eq!(r.e.phase, Phase::Paused);
        r.command(configure(AudioQuality::HiRes));
        let old = r.p.pending_id();
        r.command(Command::AccountChanged);
        assert!(r.p.job(old).is_none());
        let mut config = r.e.config.clone();
        config.account_expired = true;
        r.command(Command::Configure(config.clone()));
        assert!(!r.p.job(r.p.pending_id()).unwrap().0.needs_account());
        config.account_expired = false;
        r.command(Command::Configure(config));
        assert!(r.p.job(r.p.pending_id()).unwrap().0.needs_account());
        r.finish(Event::Error {
            class: Failure::Restricted,
        });
        assert_eq!(r.e.phase, Phase::Restricted);
        assert_eq!(r.p.pending_id(), 0);
    }

    fn configure(quality: AudioQuality) -> Command {
        Command::Configure(crate::engine::Config {
            quality,
            ..Default::default()
        })
    }

    fn track(id: i64, available: Vec<i64>) -> Event {
        Event::Resolved {
            url: format!("音轨{id}"),
            measured_lufs: None,
            audio_id: Some(id),
            available_audio_ids: available,
            audio_bitrates: Default::default(),
        }
    }

    fn hires() -> Event {
        Event::Resolved {
            url: "无损".into(),
            measured_lufs: None,
            audio_id: Some(30251),
            available_audio_ids: vec![30251, 30280, 30216],
            audio_bitrates: [(30251, 1857)].into(),
        }
    }

    #[test]
    fn premium_decode_during_switch_restores_local_once_and_remembers_failure() {
        let mut r = Run::new(1);
        r.command(Command::Next);
        r.finish(pages(1));
        let local = "file:///cache/old.m4a";
        r.finish(resolved(local));
        r.event(Event::Playing);
        r.command(configure(AudioQuality::HiRes));
        r.finish(hires());
        r.command(Command::Seek {
            position_ms: 22_000,
        });
        r.command(Command::Pause);
        let out = r.event(Event::Error {
            class: Failure::Decode,
        });
        no_fetch(&out);
        assert!(out.iter().any(|e| matches!(e, Effect::Load { url, position_ms: 22_000, play: false, .. } if url == local)));
        assert!(!allowed(&r).hires);
        assert_eq!(r.e.state(0)["availableAudioIds"], json!([30251, 30280]));
        let out = r.event(Event::Error {
            class: Failure::Decode,
        });
        assert!(!out.iter().any(|e| matches!(e, Effect::Load { .. })));
    }

    #[test]
    fn last_quality_choice_waits_for_handoff_and_keeps_intent() {
        for paused in [false, true] {
            let mut r = Run::new(1);
            r.e.position = 20_000;
            r.command(configure(AudioQuality::HiRes));
            r.finish(hires());
            no_fetch(&r.command(configure(AudioQuality::Aac132)));
            no_fetch(&r.command(configure(AudioQuality::Aac64)));
            r.command(Command::Seek {
                position_ms: 33_000,
            });
            if paused {
                r.command(Command::Pause);
                r.event(Event::Ready);
            } else {
                r.event(Event::Playing);
            }
            assert!(matches!(
                r.p.pending.as_ref().map(|p| &p.request),
                Some(Request::Resolve {
                    quality: AudioQuality::Aac64,
                    switching: true,
                    ..
                })
            ));
            let out = r.finish(track(30216, vec![30280, 30216]));
            assert!(out.iter().any(
                |e| matches!(e, Effect::Load { position_ms: 33_000, play, .. } if *play != paused)
            ));
            no_fetch(&r.event(Event::Ready));
        }
    }

    #[test]
    fn handoff_does_not_replay_a_choice_after_track_or_account_changes() {
        for change in [Command::Next, Command::AccountChanged, Command::Dismiss] {
            let mut r = Run::new(1);
            r.e.position = 20_000;
            r.command(configure(AudioQuality::HiRes));
            r.finish(hires());
            r.command(configure(AudioQuality::Aac64));
            let token = r.e.token;
            r.command(change);
            no_fetch(&r.p.handle(&mut r.e, Some(player(token, Event::Ready)), r.at));
            if r.e.phase == Phase::Loading {
                r.finish(pages(1));
                r.finish(resolved("下一首"));
            } else if !r.e.wanted {
                r.command(Command::Play);
                r.finish(resolved("重新播放"));
            }
            no_fetch(&r.event(Event::Playing));
        }
    }

    #[test]
    fn guest_fallback_keeps_only_the_failed_track_until_identity_changes() {
        for change in [
            Command::AccountChanged,
            Command::Configure(crate::engine::Config {
                account_expired: true,
                ..Default::default()
            }),
        ] {
            let mut r = Run::new(1);
            r.command(Command::Next);
            r.finish(pages(1));
            r.finish(hires());
            r.event(Event::Error {
                class: Failure::Decode,
            });
            assert!(!r.p.job(r.p.pending_id()).unwrap().0.needs_account());
            loaded(&r.finish(resolved("AAC")), "AAC", 0);
            r.event(Event::Playing);
            assert_eq!(r.e.state(0)["availableAudioIds"], json!([30251, 30280]));
            assert_eq!(r.e.state(0)["audioBitrates"]["30251"], 1857);
            r.command(configure(AudioQuality::Aac192));
            r.finish(resolved("同一条 AAC"));
            assert_eq!(r.e.state(0)["availableAudioIds"], json!([30251, 30280]));
            r.command(change);
            assert_eq!(r.e.state(0)["availableAudioIds"], json!([30280]));
            assert_eq!(r.e.state(0)["audioBitrates"], json!({}));
            no_fetch(&r.command(Command::RetryQuality));
        }
    }

    #[test]
    fn rollback_keeps_the_new_bitrate_for_an_existing_menu_item() {
        let mut r = Run::new(1);
        r.command(Command::Next);
        r.finish(pages(1));
        r.finish(track(30280, vec![30251, 30280]));
        r.event(Event::Playing);
        r.command(configure(AudioQuality::HiRes));
        r.finish(hires());
        loaded(
            &r.event(Event::Error {
                class: Failure::Decode,
            }),
            "音轨30280",
            0,
        );
        assert_eq!(r.e.state(0)["availableAudioIds"], json!([30251, 30280]));
        assert_eq!(r.e.state(0)["audioBitrates"]["30251"], 1857);
    }

    fn leave_account(expired: bool) -> Command {
        if expired {
            Command::Configure(crate::engine::Config {
                account_expired: true,
                ..Default::default()
            })
        } else {
            Command::AccountChanged
        }
    }

    fn cached(id: i64) -> Event {
        Event::Resolved {
            url: "file:///cache/private.m4a".into(),
            measured_lufs: None,
            audio_id: Some(id),
            available_audio_ids: vec![id, 30280, 30216],
            audio_bitrates: Default::default(),
        }
    }

    #[test]
    fn changed_account_cannot_restore_a_private_stream() {
        for expired in [false, true] {
            for private in [hires(), cached(30251)] {
                let mut r = Run::new(1);
                r.command(Command::Next);
                r.finish(pages(1));
                r.finish(private);
                r.event(Event::Playing);
                r.command(leave_account(expired));
                assert_eq!(r.e.state(0)["availableAudioIds"], json!([30280, 30216]));
                r.command(Command::Configure(crate::engine::Config {
                    quality: AudioQuality::Aac192,
                    ..r.e.config.clone()
                }));
                loaded(&r.finish(resolved("游客")), "游客", 0);
                let out = r.event(Event::Error {
                    class: Failure::Decode,
                });
                assert!(!out.iter().any(|e| matches!(e, Effect::Load { .. })));
            }
        }
    }

    #[test]
    fn private_cache_deleted_with_the_account_refetches_in_place() {
        for expired in [false, true] {
            for id in [30251, 30250] {
                for paused in [false, true] {
                    let mut r = Run::new(1);
                    r.command(Command::Next);
                    r.finish(pages(1));
                    r.finish(cached(id));
                    r.event(Event::Playing);
                    r.e.position = 20_000;
                    if paused {
                        r.command(Command::Pause);
                    }
                    no_fetch(&r.command(leave_account(expired)));
                    r.event(Event::Error {
                        class: Failure::CacheFile,
                    });
                    assert!(r.e.notice.is_none());
                    assert!(matches!(
                        r.p.pending.as_ref().unwrap().request,
                        Request::Resolve {
                            cid: Some(1),
                            online_only: true,
                            ..
                        }
                    ));
                    let out = r.finish(resolved("重新取流"));
                    assert!(out.iter().any(|e| matches!(e, Effect::Load { url, position_ms: 20_000, play, .. } if url == "重新取流" && *play != paused)));
                    assert_eq!(r.e.wanted, !paused);
                }
            }
        }
    }

    #[test]
    fn automatic_retries_lossless_before_dolby_only_if_offered() {
        use crate::engine::DolbySupport;
        let mut r = Run::new(1);
        r.command(Command::Dolby {
            support: DolbySupport::Atmos,
        });
        r.command(Command::Next);
        r.finish(pages(1));
        premium(&mut r, 30251);
        r.event(Event::Error {
            class: Failure::Decode,
        });
        premium(&mut r, 30250);
        assert!(!allowed(&r).hires);
        r.command(Command::RetryQuality);
        assert!(r.e.switching && allowed(&r).hires);
        r.finish(track(30250, vec![30250, 30280]));
        no_fetch(&r.command(Command::RetryQuality));
        r.command(Command::Dolby {
            support: DolbySupport::Decode,
        });
        r.event(Event::Error {
            class: Failure::Decode,
        });
        r.finish(track(30280, vec![30250, 30280]));
        r.event(Event::Playing);
        no_fetch(&r.command(Command::RetryQuality));
    }

    #[test]
    fn account_change_discards_preload_and_decode_failure_skips_only_that_track() {
        let mut r = Run::new(1);
        r.event(Event::Position);
        r.finish(pages(1));
        r.finish(resolved("旧账号的预加载"));
        let out = r.command(Command::AccountChanged);
        assert!(out
            .iter()
            .any(|e| matches!(e, Effect::Preload { url: None })));
        assert!(r.p.cache.is_empty());
        r.e.position = 20_000;
        r.command(Command::Configure(crate::engine::Config {
            quality: AudioQuality::HiRes,
            ..Default::default()
        }));
        r.finish(Event::Resolved {
            url: "无损".into(),
            measured_lufs: None,
            audio_id: Some(30251),
            available_audio_ids: vec![30251, 30280],
            audio_bitrates: Default::default(),
        });
        r.event(Event::Playing);
        r.event(Event::Error {
            class: Failure::Decode,
        });
        assert!(!r.p.job(r.p.pending_id()).unwrap().0.needs_account());
        loaded(&r.finish(resolved("降级")), "降级", 20_000);
        assert_eq!(r.e.queue.current_index, 0);
        assert_eq!(r.e.state(0)["audioId"], 30280);
        r.event(Event::Playing);
        r.event(Event::Ended);
        r.finish(pages(1));
        assert!(r.p.job(r.p.pending_id()).unwrap().0.needs_account());
    }

    fn premium(r: &mut Run, id: i64) {
        r.finish(track(id, vec![30251, 30250, 30280]));
        r.event(Event::Playing);
    }
    fn allowed(r: &Run) -> Allowed {
        r.e.allowed(r.e.config.quality)
    }

    #[test]
    fn premium_failures_stop_after_three_tracks_in_a_row_and_recover() {
        let mut r = Run::new(1);
        r.command(Command::Append {
            entries: (0..3)
                .map(|i| QueueInput {
                    bvid: format!("BV100000000{i}"),
                    ..Default::default()
                })
                .collect(),
        });
        let fail = |r: &mut Run| {
            r.command(Command::Next);
            r.finish(pages(1));
            premium(r, 30251);
            r.event(Event::Error {
                class: Failure::Decode,
            });
            assert!(!allowed(r).hires, "同一首不重复尝试");
            r.finish(resolved("AAC"));
            r.event(Event::Playing);
        };
        fail(&mut r);
        fail(&mut r);
        // 中间有一首稳定播放过，之前的失败不再累计。
        r.command(Command::Next);
        r.finish(pages(1));
        assert!(allowed(&r).hires);
        premium(&mut r, 30251);
        for _ in 0..30 {
            r.event(Event::Position);
        }
        for _ in 0..3 {
            fail(&mut r);
        }
        r.command(Command::Next);
        r.finish(pages(1));
        assert!(!allowed(&r).hires);
        r.finish(resolved("AAC"));
        r.event(Event::Playing);
        // 停用期间也能在菜单里看到，主动再选一次就重新试。
        let aac = |r: &mut Run| {
            r.finish(Event::Resolved {
                url: "AAC".into(),
                measured_lufs: None,
                audio_id: Some(30280),
                available_audio_ids: vec![30251, 30280],
                audio_bitrates: [(30280, 192)].into(),
            });
        };
        r.command(Command::Configure(crate::engine::Config {
            quality: AudioQuality::HiRes,
            ..Default::default()
        }));
        assert!(allowed(&r).hires);
        aac(&mut r);
        r.event(Event::Playing);
        assert_eq!(
            r.e.state(0)["availableAudioIds"],
            serde_json::json!([30251, 30280])
        );
        // 偏好没变，再点同一档也要重试；取回同一条音轨时不打断，只更新码率。
        r.command(Command::RetryQuality);
        assert!(r.e.switching);
        r.finish(Event::Resolved {
            url: "AAC 2".into(),
            measured_lufs: None,
            audio_id: Some(30280),
            available_audio_ids: vec![30280],
            audio_bitrates: [(30280, 320)].into(),
        });
        assert_eq!(r.e.phase, Phase::Playing);
        assert_eq!(r.e.state(0)["audioBitrates"]["30280"], 320);
        assert_eq!(
            r.e.state(0)["availableAudioIds"],
            serde_json::json!([30280])
        );
        r.command(Command::RetryQuality);
        assert!(!r.e.switching, "新响应只有 AAC，重选同档不再取流");
        r.command(Command::Next);
        r.finish(pages(1));
        premium(&mut r, 30251);
        r.command(Command::RetryQuality);
        assert!(!r.e.switching, "已经在播这一档，不重复取流");
    }

    #[test]
    fn a_disabled_premium_kind_is_tried_again_after_a_rest() {
        let mut r = Run::new(1);
        r.command(Command::Append {
            entries: (0..6)
                .map(|i| QueueInput {
                    bvid: format!("BV200000000{i}"),
                    ..Default::default()
                })
                .collect(),
        });
        let next = |r: &mut Run| {
            r.command(Command::Next);
            r.finish(pages(1));
            allowed(r).hires
        };
        let fail = |r: &mut Run| {
            premium(r, 30251);
            r.event(Event::Error {
                class: Failure::Decode,
            });
            r.finish(resolved("AAC"));
            r.event(Event::Playing);
        };
        for _ in 0..3 {
            assert!(next(&mut r));
            fail(&mut r);
        }
        assert!(!next(&mut r));
        r.finish(resolved("AAC"));
        r.event(Event::Playing);
        r.at += 10 * 60_000;
        assert!(next(&mut r), "歇够以后自动再试");
        fail(&mut r);
        r.at += 10 * 60_000;
        assert!(!next(&mut r), "又失败时歇得更久");
        r.at += 10 * 60_000;
        r.p.handle(&mut r.e, None, r.at);
        assert!(allowed(&r).hires);
    }

    #[test]
    fn dolby_needs_a_capable_device_and_is_automatic_only_with_atmos() {
        use crate::engine::DolbySupport::{self, *};
        let mut r = Run::new(1);
        for (support, quality, expected) in [
            (DolbySupport::None, AudioQuality::Dolby, false),
            (Decode, AudioQuality::Highest, false),
            (Decode, AudioQuality::Dolby, true),
            (Atmos, AudioQuality::Highest, true),
        ] {
            r.command(Command::Dolby { support });
            assert_eq!(r.e.allowed(quality).dolby, expected);
        }
        let config = |quality| {
            Command::Configure(crate::engine::Config {
                quality,
                ..Default::default()
            })
        };
        r.command(config(AudioQuality::Dolby));
        premium(&mut r, 30250);
        assert_eq!(r.e.state(0)["audioId"], 30250);
        r.event(Event::Error {
            class: Failure::Decode,
        });
        // 换了输出设备就重新判断，之前的失败不作数。
        let mut moved = r.e.clone();
        moved.handle(Input::Command(Command::Dolby { support: Atmos }));
        assert!(moved.allowed(AudioQuality::Dolby).dolby);
        // 杜比放不了时先试无损，再回到 AAC。
        assert_eq!(
            allowed(&r),
            Allowed {
                hires: true,
                dolby: false
            }
        );
        assert!(r.p.job(r.p.pending_id()).unwrap().0.needs_account());
    }

    #[test]
    fn cached_multipart_plays_before_refresh_and_keeps_the_playing_cid() {
        let mut r = Run::new(1);
        r.command(Command::PlayIndex { index: 2 });
        let mut cached = pages(3);
        if let Event::Pages { cached, .. } = &mut cached {
            *cached = true;
        }
        r.finish(cached);
        r.expect(2, Some(1));
        loaded(&r.finish(resolved("file:///cached")), "file:///cached", 0);
        r.event(Event::Playing);
        assert!(matches!(
            r.p.job(r.p.pending_id()).unwrap().0,
            Request::RefreshPages { .. }
        ));
        let token = r.e.token;
        r.e.position = 12_345;
        r.e.queue.random_page_round = Some(crate::queue::RandomPageRound {
            bvid: r.e.bvid().into(),
            played_count: 2,
            remaining: vec![2],
        });
        let refreshed = [3, 2, 1, 4]
            .into_iter()
            .enumerate()
            .map(|(i, cid)| VideoPage {
                cid,
                page: i as u32 + 1,
                ..Default::default()
            })
            .collect();
        let effects = r.finish(Event::PagesUpdated { pages: refreshed });
        assert!(matches!(
            effects.as_slice(),
            [Effect::Save, Effect::Publish]
        ));
        assert_eq!(
            (
                r.e.token,
                r.e.position,
                r.e.page().unwrap().cid,
                r.e.queue.current_page_index
            ),
            (token, 12_345, 1, 2)
        );
        assert_eq!(
            r.e.queue.random_page_round.as_ref().unwrap().remaining,
            vec![0]
        );
        r.command(Command::Next);
        r.expect(2, Some(4));
        r.finish(resolved("file:///next"));
        no_fetch(&r.event(Event::Playing));
    }

    #[test]
    fn page_refresh_does_not_retry_on_restriction_or_interrupt_cached_audio_on_disconnect() {
        for class in [Failure::Network, Failure::Restricted] {
            let mut r = Run::new(2);
            r.e.pages_checked = false;
            r.e.position = 2_000;
            r.event(Event::Position);
            assert!(matches!(
                r.p.job(r.p.pending_id()).unwrap().0,
                Request::RefreshPages { .. }
            ));
            no_fetch(&r.finish(Event::Error { class }));
            assert_eq!(
                r.e.phase,
                if class == Failure::Restricted {
                    Phase::Restricted
                } else {
                    Phase::Playing
                }
            );
        }
        let mut r = Run::new(2);
        r.e.pages_checked = false;
        r.event(Event::Position);
        let old = r.p.pending_id();
        r.command(Command::Next);
        assert!(r.p.job(old).is_none());
        r.expect(0, Some(2));
    }

    #[test]
    fn cached_pages_start_from_zero_without_extra_requests_or_side_effects() {
        let mut r = Run::new(1);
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
        r.expect(1, Some(1));
        assert!(matches!(
            r.finish(resolved("下一首")).as_slice(),
            [Effect::Preload { url: Some(_) }]
        ));
        assert_eq!((r.e.snapshot(0), r.e.seed, r.e.token), before);
        loaded(&r.event(Event::Ended), "下一首", 0);
        assert!(r.p.cache.is_empty());
        assert_eq!(r.e.page().unwrap().cid, 1);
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
    fn network_failure_before_first_sound_tries_backups_without_skipping_on_exhaustion() {
        let mut r = Run::new(1);
        r.command(Command::PlayIndex { index: 1 });
        r.finish(pages(1));
        r.finish(resolved("首选"));
        r.p.alternatives
            .candidates
            .push_back("http://127.0.0.1/backup".parse().unwrap());
        r.event(Event::Error {
            class: Failure::Network,
        });
        let (request, alternatives) = r.p.job(r.p.pending_id()).unwrap();
        assert!(matches!(request, Request::TryNext));
        assert_eq!(alternatives.candidates[0].path(), "/backup");
        assert_eq!(alternatives.probe_error, Failure::Network);
        r.finish(Event::Error {
            class: alternatives.probe_error,
        });
        assert_eq!((r.e.phase, r.e.queue.current_index), (Phase::Offline, 1));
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
            ..Default::default()
        };
        let input = r.p.finish(resolved("下一首"), alternatives, r.at);
        r.p.handle(&mut r.e, input, r.at);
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
