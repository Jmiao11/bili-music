// Synthetic scenarios adapted from tests/lyric-alignment.test.mjs, MIT, see ../BILIMUSIC-DESKTOP-LICENSE.
use super::*;

const PHRASES: [&str; 8] = [
    "风吹过树梢轻轻哼着旋律",
    "当熟悉的歌再次响起",
    "把每段旅程写进音符里",
    "沿着星光找到你的方向",
    "愿所有等待都有回响",
    "让远方的灯火照亮归途",
    "我在四季的尽头等你",
    "请把心事交给晚风",
];
fn line(text: &str, ms: f64) -> LyricLine {
    LyricLine {
        time: ms / 1000.,
        text: text.into(),
        translation: None,
        words: None,
    }
}
fn song() -> Vec<LyricLine> {
    PHRASES
        .iter()
        .enumerate()
        .map(|(i, s)| line(s, 10000. + i as f64 * 8000.))
        .collect()
}

#[test]
fn differential_against_typescript() {
    // SHA-256 of semicolon-separated biasMs,matchedLines,spreadMs (or reason), in upstream seed order.
    for (count, mut seed, expected) in [
        (
            100,
            941723u32,
            "37b0dae2eb10a1b1fc818855d8f97c336db05b04060026a979d18d5c58e3e63a",
        ),
        (
            400,
            782451,
            "95a3e207160373fca2660b2c1441a7935dc70a92fbc0bcf82a8941b5e8c1f4a8",
        ),
        (
            1000,
            524198,
            "855439cec39514374487474dd6fbc82e58b1d40d4a0336db9496ba5d09fe3875",
        ),
    ] {
        let mut random = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            seed as f64 / 4294967296.
        };
        let mut results = vec![];
        let mut lyrics = song();
        if count == 400 {
            for l in &mut lyrics {
                l.time += 20.
            }
            lyrics.extend(song().into_iter().map(|mut l| {
                l.time += 120.;
                l
            }));
        }
        for _ in 0..count {
            let (offset, missing, typo, jitter) = match count {
                100 => (rounded(random() * 14000. - 7000.), 0.3, 0.55, 600.),
                400 => (rounded(random() * 24000. - 6000.), 0.2, 0.5, 800.),
                _ => (2000., 0., 0., 2400.),
            };
            let mut captions: Vec<_> = lyrics
                .iter()
                .enumerate()
                .filter(|(i, _)| {
                    count == 1000 || *i == 0 || *i == lyrics.len() - 1 || random() > missing
                })
                .map(|(_, l)| l.clone())
                .collect();
            for l in &mut captions {
                if count != 1000 && random() < typo {
                    let mut chars: Vec<_> = l.text.chars().collect();
                    let index = (random() * chars.len() as f64) as usize;
                    chars[index] = '呀';
                    l.text = chars.into_iter().collect()
                }
                l.time += (offset + rounded((random() - 0.5) * jitter)) / 1000.;
            }
            match count {
                100 => captions.extend([
                    line("我们要走了你准备好了吗", 500.),
                    line("这里是什么地方为什么会来到这里", 41000.),
                ]),
                400 => captions.extend([
                    line("大家好欢迎收看今天的节目", 1000.),
                    line("接下来请大家认真听一听", 100000.),
                ]),
                _ => {}
            }
            let r = align(&lyrics, &captions, 1., 0., None);
            results.push(
                r.reason.unwrap_or_else(|| {
                    format!("{},{},{}", r.bias_ms, r.matched_lines, r.spread_ms)
                }),
            );
        }
        assert_eq!(
            crate::storage::sha256_hex(results.join(";").as_bytes()),
            expected,
            "{count}"
        );
    }
}

#[test]
fn grouped_credits_offsets_and_ambiguity() {
    let lyrics = song();
    let shifted = |offset: f64| {
        lyrics
            .iter()
            .map(|l| line(&l.text, l.time * 1000. + offset))
            .collect::<Vec<_>>()
    };
    for offset in [-7000., 0., 1350., 12000., 40000., 900000.] {
        let r = align(&lyrics, &shifted(offset), 1., 0., Some(SCALE_RANGE));
        assert_eq!(
            (r.reason, r.bias_ms, r.matched_lines, r.spread_ms),
            (None, offset as i64, 8, 0.)
        )
    }
    let mut merged: Vec<_> = lyrics
        .chunks(2)
        .map(|p| {
            line(
                &format!("{}{}", p[0].text, p[1].text),
                p[0].time * 1000. + 3000.,
            )
        })
        .collect();
    merged.insert(0, line("弦乐录音师：测试", 0.));
    let r = align(&lyrics, &merged, 1., 0., None);
    assert_eq!((r.reason, r.bias_ms, r.matched_lines), (None, 3000, 8));
    let twice = [shifted(2000.), shifted(102000.)].concat();
    assert_eq!(
        align(&lyrics, &twice, 1., 0., Some(SCALE_RANGE))
            .reason
            .as_deref(),
        Some("ambiguous")
    );
    assert_eq!(
        align(&lyrics, &shifted(3599900.), 1., 255., None).bias_ms,
        -100
    );
    assert_eq!(
        clean(&[line("風裡聽見遠方的聲音", 1.)], 1.)[0].text,
        "风里听见远方的声音"
    );
    assert!(clean(&[line("作詞OP：某人", 0.), line("lyrics by：某人", 1.)], 1.).is_empty());
}

#[test]
fn subtitle_fallback_requires_reliable_matches_and_sustained_error() {
    let lyrics: Vec<_> = (0..42)
        .map(|i| {
            line(
                &format!("{}第{i}句", PHRASES[i % 8]),
                10000. + i as f64 * 5000.,
            )
        })
        .collect();
    let check = |step, shift| {
        let mut cues: Vec<_> = lyrics.iter().step_by(step).cloned().collect();
        for cue in &mut cues {
            if cue.time >= 115. {
                cue.time += shift;
            }
        }
        align_either(&lyrics, &cues, 1., 230.)
    };
    // 同样返回 nonlinear，只有零星匹配或字幕抖动时不应换源。
    for (step, shift, switch) in [(5, 3., false), (1, 0.3, false), (2, 3., true)] {
        let result = check(step, shift);
        assert_eq!(result.reason.as_deref(), Some("nonlinear"));
        assert_eq!(result.timing_conflict, switch);
    }
}

#[test]
fn drift_before_bucketing_requires_stable_full_song_improvement() {
    let lyrics: Vec<_> = (0..18)
        .map(|i| {
            line(
                &format!("{}第{i}句", PHRASES[i % 8]),
                10000. + i as f64 * 10000.,
            )
        })
        .collect();
    let captions = |f: &dyn Fn(usize, f64) -> f64| {
        lyrics
            .iter()
            .enumerate()
            .map(|(i, l)| line(&l.text, f(i, l.time * 1100.)))
            .collect::<Vec<_>>()
    };
    let check = |c: &[LyricLine]| align(&lyrics, c, 1.1, 0., Some(SCALE_RANGE));
    for scale in [0.95, 0.99, 1.004, 1.03, 1.05] {
        let r = check(&captions(&|i, t| {
            t * scale + 45000. + if i == 8 { 2500. } else { 0. }
        }));
        assert_eq!(r.reason, None, "{scale}");
        assert!((r.scale - scale).abs() < 0.00001 && (r.bias_ms - 45000).abs() < 2);
    }
    // Even a precise trend entirely within a single offset bucket cannot be flattened.
    let slight = check(&captions(&|_, t| t * 1.001 + 2000.));
    assert!(slight.reason.is_none() && (slight.scale - 1.001).abs() < 0.00001);
    // 六处匹配已覆盖三成，但漂移证据只来自开头。
    let partial = check(&captions(&|_, t| t * 1.006 + 5000.)[..6]);
    assert_eq!(partial.reason.as_deref(), Some("drift"));
    assert!(!partial.timing_conflict);
    let fast = captions(&|_, t| t * 1.07 + 5000.);
    let outside = check(&fast);
    assert_eq!(outside.reason.as_deref(), Some("range"));
    assert!(outside.timing_conflict);
    assert!(align(&lyrics, &fast, 1.1, 0., Some(0.90..=1.1))
        .reason
        .is_none());
    for c in [
        captions(&|i, t| t + 5000. + if i >= 9 { 1800. } else { 0. }),
        captions(&|i, t| t + 5000. + if i >= 16 { 3800. } else { 0. }),
        [
            captions(&|_, t| t * 1.03 + 5000.),
            captions(&|_, t| t * 0.99 + 240000.),
        ]
        .concat(),
        captions(&|i, t| t + 5000. + if i >= 14 { 9000. } else { 0. }),
        captions(&|_, t| t + 5000. + (t - 100000.).max(0.) * 0.04),
        captions(&|_, t| t + 5000. + (t - 100000.).powi(2) * 0.0000004),
        captions(&|_, t| t * 1.003 - 310.),
    ] {
        assert!(check(&c).reason.is_some(), "{:?}", check(&c))
    }
}
