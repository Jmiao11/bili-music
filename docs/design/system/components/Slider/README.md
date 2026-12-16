# Slider

设置滑块（`.ds-range--setting`，用于背景模糊、背景暗度）。播放进度条和音量条沿用[现行界面规则](../../../../ui-spec.md)。

## 设置滑块 `.ds-range--setting`

- 轨道 4px，已填充部分 `ink`、未填充 `track`；拇指 16px `thumb` 加 `shadow-thumb`，常显，拖动时放大 1.12。
- 左侧固定宽度的名称（13px `text`），右侧 `.ds-range-value` 显示当前值和单位（12px、等宽数字、最小宽 40px），拖动时实时更新。
- 键盘：左右键按步长调整，Home / End 到两端；焦点环 2px `ink`。
- 行为沿用现有逻辑（拖动时实时预览、松手保存）。
