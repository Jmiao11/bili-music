# 最近播放

最近播放复用 `TrackRow` 和 `TrackColumns`，播放时间占用 plays 列及其宽度/隐藏规则。播放时间显示为「今天 HH:mm」「昨天 HH:mm」或日期。`title` 存原视频标题，听到的那一 P 在 `lastPartName`；旧记录里可能存着分 P 名，再次播放时会按取到的原视频标题更正。列表来自听歌记录，按最近播放时间倒序，分今天、昨天、最近 7 天、更早四段显示，忽略 BV 大小写去重，最多显示 200 条。听歌记录按 BV 累计次数，重播后移到首位。

## 数据与离线

- `play-history.json` 保持 version 1，新增 serde default 的可选 lastCid、lastPage、lastPartName；旧文件缺省为空。v1.0.0 的原始 item/file 结构没有 deny_unknown_fields，兼容测试用原结构读取新增字段后的实际文件。旧记录按普通视频播放，有 lastCid 的记录使用最近分P。元数据仍仅来自现有快照。
- 缓存标记用于所有列表：Rust `list_cached_bvids` 只读返回有完整缓存文件的 BV 号，前端存在 `recent.cached`，按 BV 打标记，不区分分 P 和音质。读取失败不显示标记。取流前的 lookup 不变，仍由它更新访问时间和清理索引。
- 行菜单和批量条可以删除播放记录，`delete_play_history` 写同步墓碑，其他设备同步后也会删除，之后又播放过的不受影响。删除后可以撤销；撤销时清除本地墓碑并写入恢复时间，旧客户端的兼容限制见[备份与恢复](sync.md#备份导入与分阶段提交)。
- 电脑端的 `loadPagesForCurrentVideo` 在线请求失败后依次读取现有 get_cached_video_pages、使用已知分P、保持原提示及单视频行为。每次异步回退后核对原 requestVersion，迟到结果不能覆盖新播放。最近播放将 lastCid 作为现有播放入口的分P提示；不修改队列调度、解析、CDN探测、失败跳过或媒体监听。
- 封面、歌词和响度失败不阻断音频。

## 状态与生命周期

recent 为唯一应用 store 的独立切片；排序、格式化及状态均无 DOM 或平台时钟，当前时间由控制器在进入页面时传入。行投影复用稳定会话和浅比较：进度不刷新列表，当前播放变化仅改变受影响行。recent controller 订阅已有 store，不改变提交与通知策略；仅页面可见时挂载 window online/offline，离页/合集覆盖时移除。换页、改缓存设置、清空缓存和新缓存好一首（`bilibili-music-audio-cache-updated`）时重查标记，不轮询。查询版本隔离迟到结果。

标题后的12px闪电使用 text3，title 为“已缓存,可离线播放”。离线时仅此页未命中行 opacity .45，title 为“需要联网”，点击仍走原播放流程。列宽和隐藏条件见[曲目列规则](track-columns.md)。

回归入口见[改功能指南](../where-to-change.md)的最近播放行。
