use super::*;

// Estimate the slope of the residuals before the fixed-offset buckets can discard either end.
pub(super) fn detect(
    all: &[Anchor],
    left: &[Line],
    range: std::ops::RangeInclusive<f64>,
) -> Option<Alignment> {
    let points = ordered(all.to_vec());
    let duration = span(&points);
    if points.len() < 3 || duration <= 0. {
        return None;
    }
    let mut slopes = vec![];
    for (i, a) in points.iter().enumerate() {
        for b in &points[i + 1..] {
            let dt = b.lyric.time - a.lyric.time;
            if dt >= duration * 0.25 {
                slopes.push((b.offset - a.offset) / dt)
            }
        }
    }
    let slope = median(slopes.into_iter());
    let intercept = median(points.iter().map(|p| p.offset - slope * p.lyric.time));
    let error = |p: &Anchor| (p.offset - slope * p.lyric.time - intercept).abs();
    let mad = median(points.iter().map(error));
    let change = slope.abs() * duration;
    let reject = |reason: &str| Some(measure(&points, left.len(), 1., 0., Some(reason)));
    let third =
        |p: &Anchor| (((p.lyric.time - points[0].lyric.time) * 3. / duration) as usize).min(2);
    let offsets = |n| {
        points
            .iter()
            .filter(move |p| third(p) == n)
            .map(|p| p.offset)
    };
    let shifted = |n| {
        offsets(n).count() >= 2
            && offsets(0).count() >= 2
            && (median(offsets(n)) - median(offsets(0))).abs() > 900.
    };
    // A jump or a change of tempo may leave a very strong constant section.
    if change < 40_f64.max(4. * mad) {
        let centre = median(points.iter().map(|p| p.offset));
        if points.windows(2).any(|pair| {
            pair.iter()
                .all(|p| p.similarity >= 0.85 && (p.offset - centre).abs() > TOLERANCE)
                && (pair[0].offset - pair[1].offset).abs() < 500.
        }) {
            return reject("nonlinear");
        }
        if shifted(1) || shifted(2) {
            return reject("nonlinear");
        }
        return None;
    }
    if points.len() < 8
        || duration < 60_000.
        || !supported(&points, left)
        || distinct(&points) < 5
        || duration < (left.last().unwrap().time - left[0].time) * 0.7
    {
        return reject("drift");
    }
    let cutoff = (mad * 3.5).clamp(180., 550.);
    let inliers: Chain = points
        .iter()
        .copied()
        .filter(|p| error(p) <= cutoff)
        .collect();
    if inliers.len() * 10 < points.len() * 9
        || !supported(&inliers, left)
        || points
            .windows(2)
            .any(|w| w.iter().all(|p| error(p) > cutoff))
        || span(&inliers) < duration * 0.9
    {
        return reject("nonlinear");
    }

    let n = inliers.len() as f64;
    let x = inliers.iter().map(|p| p.lyric.time).sum::<f64>() / n;
    let y = inliers.iter().map(|p| p.offset).sum::<f64>() / n;
    let delta = inliers
        .iter()
        .map(|p| (p.lyric.time - x) * (p.offset - y))
        .sum::<f64>()
        / inliers
            .iter()
            .map(|p| (p.lyric.time - x).powi(2))
            .sum::<f64>();
    let scale = 1. + delta;
    let bias = rounded(y - delta * x);
    if !range.contains(&scale) {
        return reject("range");
    }
    for part in 0..3 {
        let group: Vec<_> = inliers.iter().filter(|p| third(p) == part).collect();
        if group.len() < 2 {
            return reject("drift");
        }
        let before = median(group.iter().map(|p| p.offset.abs()));
        let residual = |p: &&Anchor| p.offset - delta * p.lyric.time - bias;
        let after = median(group.iter().map(|p| residual(p).abs()));
        if after > 250.
            || median(group.iter().map(residual)).abs() > 160.
            || after + 80. > before * 0.7
        {
            return reject("nonlinear");
        }
    }
    // Check competing clocks on the corrected axis, including repeated performances.
    let adjusted: Chain = all
        .iter()
        .map(|p| Anchor {
            offset: p.offset - delta * p.lyric.time,
            ..*p
        })
        .collect();
    let alternative = ordered(
        adjusted
            .iter()
            .copied()
            .filter(|a| (a.offset - bias).abs() > 2400.)
            .collect(),
    );
    if score(&alternative) >= score(&inliers) * 0.78 && supported(&alternative, left) {
        return reject("ambiguous");
    }
    if modes(&adjusted)
        .iter()
        .any(|(off, other)| (off - bias).abs() > 2400. && score(other) >= score(&inliers) * 0.78)
    {
        return reject("ambiguous");
    }
    if conflicts(&adjusted, &inliers, bias) {
        return reject("nonlinear");
    }
    Some(measure(&inliers, left.len(), scale, bias, None))
}
