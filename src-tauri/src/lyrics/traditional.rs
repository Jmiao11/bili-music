use std::{collections::HashMap, sync::LazyLock};

// OpenCC 的繁简单字映射仅用于身份比较，保留原始标题和歌词。见 OPENCC-LICENSE。
static CHARACTERS: LazyLock<HashMap<char, char>> = LazyLock::new(|| {
    include_str!("TSCharacters.txt")
        .lines()
        .map(|pair| {
            let mut chars = pair.chars();
            (chars.next().unwrap(), chars.next().unwrap())
        })
        .collect()
});

pub(super) fn simplify(text: &str) -> String {
    text.chars()
        .map(|ch| CHARACTERS.get(&ch).copied().unwrap_or(ch))
        .collect()
}

#[test]
fn single_character_mapping_preserves_other_scripts() {
    assert_eq!(simplify("周杰倫 夢中的婚禮 × É"), "周杰伦 梦中的婚礼 × É");
}
