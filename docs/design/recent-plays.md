# 最近播放（R-1）

资料库导航在收藏与歌单之间增加最近播放，复用 settings.navigate/setActiveView、TrackRow 和 TrackColumns；播放时间占用 plays 列及其宽度/隐藏规则。播放时间显示为「今天 HH:mm」「昨天 HH:mm」或日期。`title` 存原视频标题，听到的那一 P 在 `lastPartName`；旧记录里可能存着分 P 名，再次播放时会按取到的原视频标题更正。列表来自听歌记录，按最近播放时间倒序，分今天、昨天、最近 7 天、更早四段显示，忽略 BV 大小写去重，上限200；不改变按 BV 累计次数并移到首位的持久化规则。

## 数据与离线

- `play-history.json` 保持 version 1，新增 serde default 的可选 lastCid、lastPage、lastPartName；旧文件缺省为空。v1.0.0 的原始 item/file 结构没有 deny_unknown_fields，兼容测试用原结构读取新增字段后的实际文件。旧记录按普通视频播放，有 lastCid 的记录使用最近分P。元数据仍仅来自现有快照。
- 开发数据在 `.local-data/`；当前 Windows 发布数据在 `%APPDATA%/bili-music/`。
- Rust `check_audio_cache` 为只读批量命令，仅查询有 lastCid 的条目；与取流前 lookup 共用 inspect_cached_file_at 的音轨选择、7天备忘有效期、enabled、索引项、文件名与文件存在判断。读取失败不显示可离线标记。只读查询不创建目录、不更新访问时间、不清理索引；原 lookup 继续承担这些写入。
- `loadPagesForCurrentVideo` 在线请求失败后依次读取现有 get_cached_video_pages、使用已知分P、保持原提示及单视频行为。每次异步回退后核对原 requestVersion，迟到结果不能覆盖新播放。最近播放将 lastCid 作为现有播放入口的分P提示；不修改队列调度、解析、CDN探测、失败跳过或媒体监听。
- 原链路中分P请求依赖游客身份/WBI/视频详情网络请求，不读取磁盘分P缓存；其失败丢 CID 曾间接使音频缓存必 miss。现由上述回退避免。封面、歌词和响度失败不阻断音频。

## 状态与生命周期

recent 为唯一应用 store 的独立切片；排序、格式化及状态均无 DOM 或平台时钟，当前时间由控制器在进入页面时传入。行投影复用稳定会话和浅比较：进度不刷新列表，当前播放变化仅改变受影响行。recent controller 订阅已有 store，不改变提交与通知策略；仅页面可见时挂载 window online/offline，离页/合集覆盖时移除。进入页面、音质变化、已有设置“缓存已清空”成功状态触发只读标记刷新，不轮询。查询版本隔离迟到结果。

标题后的12px闪电使用 text3，title 为“已缓存,可离线播放”。离线时仅此页未命中行 opacity .45，title 为“需要联网”，点击仍走原播放流程。未增加清空记录按钮。新表头仅进入页面时挂载，沿用列宽分隔线控制器；无新增节点ref或原生显示写入例外。

回归入口见[改功能指南](../where-to-change.md)的最近播放行。
