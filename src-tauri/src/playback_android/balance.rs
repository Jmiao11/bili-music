use crate::loudness::{lufs_to_gain, PlaybackMeter};
use bili_playback::engine::{Effect, Engine, LoudnessMode};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Mutex,
    },
    thread,
};

pub(super) enum Packet {
    Pcm(u32, u32, Vec<i16>),
    ReadError(String),
    End(u64, u64),
}

// 音频线程只投递 PCM。换曲或关闭再开启都换代，积压时放弃本次测量，不能漏帧后照常保存。
static METER: Mutex<Option<(u64, mpsc::SyncSender<Packet>)>> = Mutex::new(None);

pub(super) fn submit(id: u64, packet: Packet) -> bool {
    let Ok(mut active) = METER.try_lock() else {
        return false;
    };
    let Some((_, tx)) = active.as_ref().filter(|(current, _)| *current == id) else {
        return false;
    };
    if tx.try_send(packet).is_err() {
        *active = None;
        return false;
    }
    true
}

pub(super) fn stop() {
    METER.lock().unwrap().take();
}

fn analyze(
    mut meter: PlaybackMeter,
    rx: mpsc::Receiver<Packet>,
    estimates: mpsc::Sender<f64>,
) -> Result<Option<(String, f64)>, String> {
    let mut frames = 0;
    let mut next = 5;
    let mut format = None;
    while let Ok(packet) = rx.recv() {
        let (channels, rate, samples) = match packet {
            Packet::Pcm(channels, rate, samples) => (channels, rate, samples),
            Packet::ReadError(error) => return Err(error),
            Packet::End(token, duration) => {
                if !meter.samples.is_empty() {
                    let (channels, rate) = format.unwrap();
                    meter.feed(channels, rate)?;
                }
                return Ok(meter.finish(token, duration));
            }
        };
        if *format.get_or_insert((channels, rate)) != (channels, rate) {
            return Err("音轨中途改变声道数或采样率。".into());
        }
        frames += samples.len() as u64 / u64::from(channels);
        // 只暂存开头，迅速切走时不启动 R128。
        if next == 5 {
            meter.samples.extend(samples);
            if frames < next * u64::from(rate) {
                continue;
            }
        } else {
            meter.samples = samples;
        }
        meter.feed(channels, rate)?;
        meter.samples.clear();
        if frames >= next * u64::from(rate) {
            if let Some((lufs, _)) = meter.estimate() {
                if estimates.send(lufs).is_err() {
                    break;
                }
            }
            next *= 2;
        }
    }
    Ok(None)
}

struct Measurement {
    id: u64,
    complete: bool,
    estimates: mpsc::Receiver<f64>,
    worker: thread::JoinHandle<Option<(String, f64)>>,
}

impl Measurement {
    fn start(token: u64, key: Option<String>, from_start: bool) -> Result<Self, String> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let complete = from_start && key.is_some();
        let (tx, rx) = mpsc::sync_channel(32);
        let (updates, estimates) = mpsc::channel();
        let meter = PlaybackMeter::new(token, key.unwrap_or_default());
        let worker = thread::Builder::new()
            .spawn(move || match analyze(meter, rx, updates) {
                Ok(result) => result,
                Err(error) => {
                    log_failure!("响度测量失败：{error}");
                    None
                }
            })
            .map_err(|error| error.to_string())?;
        *METER.lock().unwrap() = Some((id, tx));
        Ok(Self {
            id,
            complete,
            estimates,
            worker,
        })
    }
}

#[derive(Default)]
pub(super) struct Balance {
    loaded: bool,
    standard: f64,
    measurement: Option<Measurement>,
}

impl Balance {
    pub(super) fn finish(&mut self, token: u64, duration: u64) -> Option<(String, f64)> {
        let measurement = self.measurement.take()?;
        let (_, tx) = METER.lock().unwrap().take()?;
        if !measurement.complete {
            return None;
        }
        tx.try_send(Packet::End(token, duration)).ok()?;
        measurement.worker.join().unwrap()
    }

    fn start(&mut self, root: &Path, engine: &Engine, from_start: bool) -> Result<(), String> {
        self.standard = 1.0;
        self.measurement = None;
        stop();
        if engine.config.loudness == LoudnessMode::Off {
            return Ok(());
        }
        if let Some(lufs) = engine.measured_lufs() {
            self.standard = lufs_to_gain(Some(lufs));
            return Ok(());
        }
        let Some(page) = engine.page() else {
            return Ok(());
        };
        let base = format!("{}:{}", engine.bvid(), page.cid);
        let key = super::loudness_store::measurement_key(&base, engine.audio_id())?;
        if let Some(key) = &key {
            if let Some(lufs) = super::measured_lufs(root, key)? {
                self.standard = lufs_to_gain(Some(lufs));
                return Ok(());
            }
        }
        self.measurement = Some(Measurement::start(engine.token, key, from_start)?);
        Ok(())
    }

    fn effect(&self, mode: LoudnessMode, ramp_ms: u64) -> Effect {
        Effect::Normalize {
            gain: mode.gain(self.standard),
            measure: self.measurement.as_ref().map(|m| m.id),
            ramp_ms,
        }
    }

    fn adjust(&mut self, lufs: f64, mode: LoudnessMode) -> Option<Effect> {
        let gain = lufs_to_gain(Some(lufs));
        // 与桌面一致：临时值只继续调低，整首测完后下次加载再用准确值。
        if 20.0 * (self.standard / gain).log10() < 1.0 {
            return None;
        }
        self.standard = gain;
        Some(self.effect(mode, 2000))
    }

    pub(super) fn update(
        &mut self,
        root: &Path,
        engine: &Engine,
        previous: LoudnessMode,
        tick: bool,
        player: &mut Vec<Effect>,
    ) {
        let mode = engine.config.loudness;
        if player.iter().any(|e| matches!(e, Effect::Unload)) {
            stop();
            self.loaded = false;
            self.measurement = None;
        }
        let load = player.iter().position(|e| matches!(e, Effect::Load { .. }));
        if load.is_some() || (self.loaded && mode != previous) {
            self.loaded = true;
            if load.is_some() || mode == LoudnessMode::Off || previous == LoudnessMode::Off {
                let from_start =
                    load.is_some_and(|i| matches!(player[i], Effect::Load { position_ms: 0, .. }));
                if let Err(error) = self.start(root, engine, from_start) {
                    log_failure!("响度平衡初始化失败：{error}");
                }
            }
            match load {
                Some(i) => player.insert(i, self.effect(mode, 0)),
                None => player.push(self.effect(mode, 250)),
            }
        } else if let Some(m) = &mut self.measurement {
            if player.iter().any(|e| matches!(e, Effect::Seek { .. })) {
                m.complete = false;
            }
            if tick {
                if let Some(lufs) = m.estimates.try_iter().reduce(f64::max) {
                    player.extend(self.adjust(lufs, mode));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bili_playback::{
        engine::{Event, Input, LoudnessMode::*},
        pages::VideoPage,
        queue::Track,
    };

    fn pcm(seconds: usize) -> Vec<i16> {
        (0..8000 * seconds)
            .map(|i| if i % 8 < 4 { 16384 } else { -16384 })
            .collect()
    }

    #[test]
    fn estimates_never_raise_gain_or_move_less_than_one_db() {
        let mut balance = Balance {
            standard: 1.0,
            ..Default::default()
        };
        assert!(balance.adjust(-13.1, Standard).is_none());
        assert!(balance.adjust(-12.0, Standard).is_some());
        assert!(balance.adjust(-11.5, Standard).is_none());
        assert!(balance.adjust(-18.0, Standard).is_none());
        assert_eq!(balance.standard, lufs_to_gain(Some(-12.0)));
    }

    fn normalized(effect: &Effect, ramp: u64) -> (f64, Option<u64>) {
        let json = serde_json::json!(effect);
        assert_eq!(json["kind"], "normalize");
        assert_eq!(json["rampMs"], ramp);
        (json["gain"].as_f64().unwrap(), json["measure"].as_u64())
    }

    #[test]
    fn pcm_read_error_disqualifies_even_an_already_estimated_track() {
        let (tx, rx) = mpsc::channel();
        let (updates, estimates) = mpsc::channel();
        tx.send(Packet::Pcm(1, 8000, pcm(5))).unwrap();
        tx.send(Packet::ReadError("读取中断".into())).unwrap();
        tx.send(Packet::End(1, 5000)).unwrap();
        let result = analyze(PlaybackMeter::new(1, "key".into()), rx, updates);
        assert!(estimates.try_recv().is_ok());
        assert_eq!(result.unwrap_err(), "读取中断");
    }

    #[test]
    fn estimates_follow_decoded_time_and_only_complete_matching_audio_finishes() {
        for (seconds, token, count) in [(4, 1, 0), (5, 1, 1), (19, 1, 2), (20, 2, 3), (20, 1, 3)] {
            let (tx, rx) = mpsc::channel();
            let (updates, estimates) = mpsc::channel();
            for _ in 0..seconds {
                tx.send(Packet::Pcm(1, 8000, pcm(1))).unwrap();
            }
            tx.send(Packet::End(token, 20_000)).unwrap();
            let result = analyze(PlaybackMeter::new(1, "key".into()), rx, updates).unwrap();
            assert_eq!(estimates.try_iter().count(), count);
            assert_eq!(result.is_some(), seconds == 20 && token == 1);
        }
    }

    #[test]
    fn live_gain_survives_mode_and_seek_but_only_an_unbroken_play_is_saved() {
        use std::time::{Duration, Instant};
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let (mut service, _) = super::super::store::Service::open(&root, 1).unwrap();
        let engine = &mut service.engine;
        engine.queue.queue.push(Track {
            bvid: "BV1234567890".into(),
            ..Default::default()
        });
        engine.queue.current_index = 0;
        engine.pages.push(VideoPage {
            page: 1,
            cid: 7,
            ..Default::default()
        });
        let mut balance = Balance::default();
        let load = |engine: &mut Engine, balance: &mut Balance, position, measured_lufs| {
            engine.position = position;
            let mut effects = engine.handle(Input::Player {
                token: engine.token,
                position_ms: None,
                duration_ms: None,
                event: Event::Resolved {
                    url: "合成".into(),
                    measured_lufs,
                    audio_id: Some(30280),
                    available_audio_ids: vec![30280],
                    audio_bitrates: Default::default(),
                },
            });
            balance.update(&root, engine, engine.config.loudness, false, &mut effects);
            let i = effects
                .iter()
                .position(|e| matches!(e, Effect::Load { .. }))
                .unwrap();
            normalized(&effects[i - 1], 0)
        };
        let switch = |engine: &mut Engine, balance: &mut Balance, mode| {
            let previous = std::mem::replace(&mut engine.config.loudness, mode);
            let mut effects = vec![];
            balance.update(&root, engine, previous, false, &mut effects);
            normalized(&effects[0], 250)
        };
        let estimate = |engine: &Engine, balance: &mut Balance, id| {
            assert!(submit(id, Packet::Pcm(1, 8000, pcm(5))));
            let deadline = Instant::now() + Duration::from_secs(3);
            let mut effects = vec![];
            while effects.is_empty() {
                balance.update(&root, engine, engine.config.loudness, true, &mut effects);
                assert!(Instant::now() < deadline);
                thread::sleep(Duration::from_millis(1));
            }
            let (gain, measure) = normalized(&effects[0], 2000);
            assert_eq!(measure, Some(id));
            assert!(gain < 1.0);
            gain
        };

        let (initial, id) = load(engine, &mut balance, 0, None);
        assert_eq!(initial, 1.0);
        let id = id.unwrap();
        let gain = estimate(engine, &mut balance, id);
        let mut seek = vec![Effect::Seek { position_ms: 500 }];
        balance.update(&root, engine, Standard, false, &mut seek);
        assert_eq!(seek.len(), 1);
        assert_eq!(
            switch(engine, &mut balance, Light),
            (Light.gain(gain), Some(id))
        );
        assert_eq!(switch(engine, &mut balance, Standard), (gain, Some(id)));
        assert!(submit(id, Packet::Pcm(1, 8000, pcm(1))));
        assert!(balance.finish(engine.token, 6000).is_none());

        let (_, resumed) = load(engine, &mut balance, 15000, None);
        estimate(engine, &mut balance, resumed.unwrap());
        assert!(balance.finish(engine.token, 5000).is_none());
        let (_, old) = load(engine, &mut balance, 0, None);
        assert_eq!(switch(engine, &mut balance, Off), (1.0, None));
        assert_eq!(load(engine, &mut balance, 0, None), (1.0, None));
        let (light, enabled) = switch(engine, &mut balance, Light);
        assert!((light - 0.562341325).abs() < 1e-8);
        assert!(!submit(old.unwrap(), Packet::Pcm(1, 8000, pcm(1))));
        estimate(engine, &mut balance, enabled.unwrap());
        assert!(balance.finish(engine.token, 5000).is_none());

        let (_, full) = load(engine, &mut balance, 0, None);
        let (tx, _rx) = mpsc::sync_channel(0);
        *METER.lock().unwrap() = Some((full.unwrap(), tx));
        assert!(!submit(full.unwrap(), Packet::Pcm(1, 8000, pcm(1))));
        assert!(METER.lock().unwrap().is_none());
        assert!(balance.finish(engine.token, 1000).is_none());

        let (_, fresh) = load(engine, &mut balance, 0, None);
        assert!(submit(fresh.unwrap(), Packet::Pcm(1, 8000, pcm(5))));
        let (key, lufs) = balance.finish(engine.token, 5000).unwrap();
        assert_eq!(key, "BV1234567890:7:30280");
        assert_eq!(gain, lufs_to_gain(Some(lufs)));
        service.record(super::super::Change::Loudness { key, lufs }, 2);
        service.save(&root).unwrap();
        assert_eq!(
            load(&mut service.engine, &mut balance, 0, None),
            (Light.gain(gain), None)
        );
        assert_eq!(
            load(&mut service.engine, &mut balance, 0, Some(-14.0)),
            (light, None)
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
