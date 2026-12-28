use std::cmp::Ordering;

/// 位置键长度超过此阈值时触发本地重平衡。
pub const MAX_POS_LEN: usize = 32;

const ALPHABET: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE: u32 = 62;
const INITIAL_WIDTH: usize = 4;
const MID_HEAD: u32 = 31 * 62 * 62 * 62;

fn char_digit(byte: u8) -> Option<u32> {
    match byte {
        b'0'..=b'9' => Some((byte - b'0') as u32),
        b'A'..=b'Z' => Some((byte - b'A') as u32 + 10),
        b'a'..=b'z' => Some((byte - b'a') as u32 + 36),
        _ => None,
    }
}

pub(crate) fn valid_positions(
    mut positions: std::collections::BTreeMap<String, String>,
) -> std::collections::BTreeMap<String, String> {
    positions.retain(|_, p| {
        p.bytes().all(|b| b.is_ascii_alphanumeric()) && p.bytes().any(|b| b != b'0')
    });
    positions
}

fn encode_fixed_4(val: u32) -> String {
    let mut buf = [b'0'; INITIAL_WIDTH];
    let mut v = val;
    for i in (0..INITIAL_WIDTH).rev() {
        buf[i] = ALPHABET[(v % BASE) as usize];
        v /= BASE;
    }
    String::from_utf8(buf.to_vec()).expect("ALPHABET is valid ASCII")
}

fn decode_prefix_4(pos: &str) -> Option<u32> {
    let bytes = pos.as_bytes();
    if bytes.len() < INITIAL_WIDTH {
        return None;
    }
    let mut acc = 0u32;
    for &b in &bytes[..INITIAL_WIDTH] {
        acc = acc * BASE + char_digit(b)?;
    }
    Some(acc)
}

/// 为指定长度生成确定性递增位置键（任何设备上对同样数组生成完全相同的结果）。
pub fn generate_initial_positions(count: usize) -> Vec<String> {
    (0..count)
        .map(|i| encode_fixed_4(MID_HEAD + i as u32))
        .collect()
}

pub fn needs_rebalance(pos: &str) -> bool {
    pos.len() > MAX_POS_LEN
}

/// 生成严格大于当前最大 pos 的新位置键。
pub fn pos_after(max_pos: Option<&str>) -> String {
    let Some(max_pos) = max_pos else {
        return encode_fixed_4(MID_HEAD);
    };
    if let Some(val) = decode_prefix_4(max_pos) {
        let next = val.saturating_add(1);
        if next < BASE.pow(INITIAL_WIDTH as u32) {
            let candidate = encode_fixed_4(next);
            if candidate.as_str() > max_pos {
                return candidate;
            }
        }
    }
    pos_between(Some(max_pos), None).expect("unbounded upper midpoint always succeeds")
}

/// 生成严格小于当前最小 pos 的新位置键。
pub fn pos_before(min_pos: Option<&str>) -> String {
    let Some(min_pos) = min_pos else {
        return encode_fixed_4(MID_HEAD);
    };
    if min_pos.len() == INITIAL_WIDTH {
        if let Some(val) = decode_prefix_4(min_pos) {
            if val > 1 {
                return encode_fixed_4(val - 1);
            }
        }
    }
    pos_between(None, Some(min_pos)).expect("unbounded lower midpoint always succeeds")
}

/// 生成严格满足 `before < mid < after` 的分数索引字符串。
pub fn pos_between(before: Option<&str>, after: Option<&str>) -> Result<String, String> {
    if let (Some(a), Some(b)) = (before, after) {
        if a >= b {
            return Err("分数索引区间无效：before 必须严格小于 after。".to_owned());
        }
    }
    let a_bytes = before.unwrap_or("").as_bytes();
    let b_bytes = after.unwrap_or("").as_bytes();

    let mut out = Vec::new();
    let mut i = 0usize;
    loop {
        let da = if i < a_bytes.len() {
            char_digit(a_bytes[i]).ok_or_else(|| "pos 包含非法字符。".to_owned())?
        } else {
            0
        };
        let db = if after.is_none() {
            if i == 0 && before.is_some() {
                BASE
            } else {
                BASE
            }
        } else if i < b_bytes.len() {
            char_digit(b_bytes[i]).ok_or_else(|| "pos 包含非法字符。".to_owned())?
        } else {
            BASE
        };

        match da.cmp(&db) {
            Ordering::Equal => {
                out.push(ALPHABET[da as usize]);
                i += 1;
            }
            Ordering::Less => {
                if db - da > 1 {
                    let mid = da + (db - da) / 2;
                    out.push(ALPHABET[mid as usize]);
                    break;
                }
                // 相邻数字：若 a 在此处已结束且 b 的剩余部分 > "0..."，只追加更细一位。
                if i >= a_bytes.len() && after.is_some() && i + 1 < b_bytes.len() {
                    let next_b = char_digit(b_bytes[i + 1])
                        .ok_or_else(|| "pos 包含非法字符。".to_owned())?;
                    if next_b > 0 {
                        out.push(ALPHABET[da as usize]);
                        if next_b > 1 {
                            out.push(ALPHABET[(next_b / 2) as usize]);
                            break;
                        }
                        i += 1;
                        continue;
                    }
                }
                out.push(ALPHABET[da as usize]);
                i += 1;
            }
            Ordering::Greater => {
                return Err("分数索引区间顺序异常。".to_owned());
            }
        }
    }
    let result = String::from_utf8(out).map_err(|_| "pos 编码失败。".to_owned())?;
    if let Some(a) = before {
        if result.as_str() <= a {
            return Err("生成的分数索引未严格大于前驱。".to_owned());
        }
    }
    if let Some(b) = after {
        if result.as_str() >= b {
            return Err("生成的分数索引未严格小于后继。".to_owned());
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_positions_are_deterministic_and_strictly_increasing() {
        let p1 = generate_initial_positions(10);
        let p2 = generate_initial_positions(10);
        assert_eq!(p1, p2);
        for pair in p1.windows(2) {
            assert!(pair[0] < pair[1]);
        }
    }

    #[test]
    fn pos_after_and_pos_before_maintain_strict_order() {
        let mut list = vec![pos_after(None)];
        for _ in 0..20 {
            let next = pos_after(list.last().map(String::as_str));
            assert!(next > *list.last().unwrap());
            list.push(next);
        }
        for _ in 0..20 {
            let prev = pos_before(list.first().map(String::as_str));
            assert!(prev < *list.first().unwrap());
            list.insert(0, prev);
        }
        for pair in list.windows(2) {
            assert!(pair[0] < pair[1]);
        }
    }

    #[test]
    fn pos_between_supports_repeated_bisection_and_detects_rebalance_threshold() {
        let left = "V000".to_owned();
        let mut right = "V001".to_owned();
        let mut saw_rebalance = false;
        for _ in 0..220 {
            let mid = pos_between(Some(&left), Some(&right)).unwrap();
            assert!(
                left < mid && mid < right,
                "failed: {left} < {mid} < {right}"
            );
            if needs_rebalance(&mid) {
                saw_rebalance = true;
            }
            right = mid;
        }
        assert!(saw_rebalance);
    }
}
