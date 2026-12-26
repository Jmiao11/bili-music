<script lang="ts">
import { defineComponent, h, onBeforeUnmount, withModifiers } from "vue";
import Icon from "../../../app/components/Icon.vue";
import { isMobile, isTouch } from "../../../platform/viewport.ts";
import { setFullSwipe } from "../../../shared/row-gestures.ts";
import { swipeButton } from "../row-swipe.ts";
import type { PropType } from "vue";
import type { TrackRowModel } from "../track-list-model.ts";
import { displayThumbnailUrl, formatDuration, displaySongTitle, songArtist, songTitle } from "../../../shared/track-utils.ts";
import { isCoverLoaded, markCoverLoaded } from "../../library/cover-art.ts";
import { localLibraryArtwork } from "../../library/library-entry.ts";
import { formatLocalDate, formatRelativeDate } from "../../../shared/timestamp.ts";

function collectionDate(timestamp: string): string { return formatLocalDate(timestamp); }

export default defineComponent({
  props: { row: { type: Object as PropType<TrackRowModel>, required: true } },
  setup(props) {
    const touch = isTouch();
    let item: HTMLElement | null = null, button: HTMLButtonElement | null = null;
    const notify = () => { if (item && button) props.row.onNodes(item, button); };
    const itemRef = (value: unknown) => { item = value instanceof HTMLElement ? value : null; notify(); };
    const buttonRef = (value: unknown) => { button = value instanceof HTMLElement ? value as HTMLButtonElement : null; notify(); };
    onBeforeUnmount(() => {
      props.row.onPointerEnd?.();
      props.row.onNodes(null, null);
    });
    return () => {
      const row = props.row, video = row.video;
      const thumbnail = row.thumbnailSrc ?? displayThumbnailUrl(video.thumbnailUrl);
      const showThumbnail = thumbnail && (!row.localArtwork || localLibraryArtwork(thumbnail) || isCoverLoaded(thumbnail));
      const normalizedTitle = displaySongTitle(songTitle(video) || video.bvid);
      const titleNodes = [
        ...(row.titleParts?.map(part => part.match ? h("span", { class: "library-title-match" }, part.text) : part.text) ?? [normalizedTitle]),
        ...(row.collectionHits ? [h("small", { class: "library-match-detail" }, "合集内 " + row.collectionHits + " 首匹配")] : []),
      ];
      const uploaderText = row.collection ? `更新于 ${collectionDate(row.collection.snapshot.fetchedAt)}` : songArtist(video) || video.bvid;
      const uploaderTitle = row.creatorTitle ?? (row.fromPlaylist ? `${uploaderText} · ${row.fromPlaylist}` : uploaderText);
      const seconds = row.collection ? row.collection.snapshot.items.reduce((sum, item) => sum + item.durationSeconds, 0) : video.durationSeconds;
      const durationLabel = row.durationText ?? (seconds ? formatDuration(seconds) : row.collection ? "" : "0:00");
      const inMobileSelect = row.selectionMode === "mobile";
      const showCheck = row.selected && (row.batch || inMobileSelect);

      const indexCell = h("span", { class: "track-index-cell" }, [
        showCheck
          ? h("span", { class: "track-select-indicator is-checked", "aria-hidden": "true" }, [h(Icon, { name: "checked" })])
          : inMobileSelect
            ? h("span", { class: "track-select-indicator", "aria-hidden": "true" })
            : row.active
              ? h("span", { class: "eq" + (row.playing ? "" : " is-paused"), role: "img", "aria-label": "正在播放" }, [h("span"), h("span"), h("span")])
              : h("span", { class: "track-number", "aria-hidden": "true" }, String(row.index + 1)),
        !touch && !inMobileSelect && row.onPlayNow
          ? h("button", { type: "button", class: "track-hover-play-btn", tabindex: -1, "aria-label": `播放 ${normalizedTitle}`, title: "播放", onClick: withModifiers(() => row.onPlayNow?.(), ["stop"]), onDblclick: withModifiers(() => {}, ["stop"]) }, [h(Icon, { name: "play", class: "track-hover-play" })])
          : !touch && !inMobileSelect ? h(Icon, { name: "play", class: "track-hover-play" }) : null,
        ...(!touch && row.draggable && !inMobileSelect ? [h(Icon, { name: "drag", class: "track-drag-handle" })] : []),
      ]);

      const coverCell = h("span", { class: "track-cover" }, [
        showThumbnail
          ? h("img", { src: thumbnail, onLoad: () => markCoverLoaded(thumbnail), alt: "", ".loading": "lazy", ".referrerPolicy": "no-referrer", draggable: row.draggable || row.filterDragDisabled ? false : undefined })
          : h("span", { class: "cover-placeholder" }, [h(Icon, { name: "music" })]),
        ...(row.active ? [h("span", { class: "eq track-cover-eq" + (row.playing ? "" : " is-paused"), "aria-hidden": "true" }, [h("span"), h("span"), h("span")])] : []),
      ]);

      const badges = [
        ...(row.collection ? [h("button", { type: "button", class: "page-count-badge", "data-collection": "true", title: "展开合集", "aria-label": `展开共 ${row.collection.videoCount} 个视频的合集`, onClick: withModifiers(() => row.onBadge(), ["prevent", "stop"]), onDblclick: withModifiers(() => {}, ["stop"]) }, `合集 ${row.collection.videoCount}`)] : row.pageCount > 1 ? [h("button", { ref: (node: unknown) => row.onBadgeNode?.(node as HTMLButtonElement | null), "aria-busy": row.badgePagesVersion === undefined ? undefined : "true", "data-pages-request-version": row.badgePagesVersion, type: "button", class: "page-count-badge", title: "查看分P", "aria-label": `查看 ${row.pageCount} 个分P`, onClick: withModifiers(() => row.onBadge(), ["prevent", "stop"]), onDblclick: withModifiers(() => {}, ["stop"]) }, `${row.pageCount}P`)] : []),
      ];

      const titleCell = h("span", { class: "track-title-cell" }, [
        h("span", { class: "track-title-line" }, [
          h("button", {
            "aria-busy": row.playPagesVersion === undefined ? undefined : "true",
            "data-pages-request-version": row.playPagesVersion,
            type: "button",
            class: "track",
            [row.search ? "data-result-index" : "data-library-index"]: String(row.index),
            "data-bvid": row.collection ? undefined : video.bvid,
            ...(row.active ? { "aria-current": "true" } : {}),
            ref: buttonRef,
          }, [
            h("span", { class: "track-title", title: normalizedTitle }, row.cached
              ? [h("span", { class: "track-title-text" }, titleNodes), h("span", { class: "track-cached", title: "已缓存,可离线播放" }, [h(Icon, { name: "cached" })])]
              : [h("span", { class: "track-title-text" }, titleNodes)]),
          ]),
        ]),
        h("span", { class: "track-sub-line" }, [
          ...(row.unavailableReason ? [h("span", { class: "track-unavailable", title: row.unavailableReason, "aria-label": row.unavailableReason }, "已失效")] : []),
          ...(row.removedFromSource ? [h("small", { class: "source-removed" }, "来源已移除")] : []),
          ...(row.partText ? [h("span", { class: "track-part", title: row.partText }, row.partText)] : []),
          h("span", { class: "track-up-line" + (row.showUploader && !row.collection && !row.fromPlaylist && uploaderText === video.uploader ? " is-uploader" : "") }, [
            h("span", { class: "track-up", title: uploaderTitle }, uploaderText),
            ...(row.fromPlaylist ? [h("small", { class: "library-match-detail track-playlist-origin", title: row.fromPlaylist }, " · " + row.fromPlaylist)] : []),
          ]),
        ]),
      ]);

      const uploaderCell = row.showUploader ? h("span", { class: "track-uploader", title: video.uploader }, video.uploader) : null;
      const addedCell = row.addedAt ? h("span", { class: "track-added", title: formatLocalDate(row.addedAt) }, formatRelativeDate(row.addedAt)) : null;
      const playsCell = row.showPlayCount === false ? null : h("span", { class: "track-play" }, row.playCountText);
      const pubdateCell = row.showPubdate ? h("span", { class: "track-pubdate" }, row.pubdateText) : null;
      const durationCell = h("span", { class: "track-duration" }, durationLabel);

      const controls = [
        !touch ? h("button", { type: "button", class: "track-action ds-ib ds-ib--sm queue-next-button", title: "下一首播放", "aria-label": "下一首播放", disabled: Boolean(row.unavailableReason), onClick: withModifiers(row.onQueueNext, ["stop"]), onDblclick: withModifiers(() => {}, ["stop"]) }, [h(Icon, { name: "queueNext" })]) : null,
        !touch || row.favorited ? h("button", { type: "button", class: "track-action ds-ib ds-ib--sm favorite-button" + (row.favorited ? " is-favorited" : ""), "data-favorite-bvid": row.collection ? undefined : video.bvid, title: row.collection ? row.favorited ? "取消喜欢合集" : "喜欢合集" : row.favorited ? "取消喜欢" : "喜欢", "aria-label": row.collection ? row.favorited ? "取消喜欢合集" : "喜欢合集" : row.favorited ? "取消喜欢" : "喜欢", onDblclick: withModifiers(() => {}, ["stop"]), onClick: withModifiers(() => row.onFavorite(), ["stop"]) }, [h("span", { class: "sr-only", "aria-hidden": "true" }, row.favorited ? "♥" : "♡"), h(Icon, { name: "favorite", active: row.favorited })]) : null,
        !touch ? h("button", { type: "button", class: "track-action ds-ib ds-ib--sm track-playlist-button", title: row.playlistId ? "从歌单移除" : "加入歌单", "aria-label": row.playlistId ? "从歌单移除" : "加入歌单", onDblclick: withModifiers(() => {}, ["stop"]), onClick: withModifiers(() => row.playlistId ? row.onRemove?.() : row.onAdd(), ["stop"]) }, [h("span", { class: "sr-only", "aria-hidden": "true" }, row.playlistId ? "−" : "+"), h(Icon, { name: row.playlistId ? "remove" : "add" })]) : null,
        h("button", { type: "button", class: "track-action ds-ib ds-ib--sm track-more-button", title: "更多操作", "aria-label": "更多操作", "aria-haspopup": "menu", onDblclick: withModifiers(() => {}, ["stop"]), onClick: withModifiers((event: Event) => row.onMore?.(event as MouseEvent), ["stop"]) }, [h(Icon, { name: "more" })]),
      ];

      return h("li", {
        "data-page-count-bvid": row.pageCountBvid,
        "data-group": row.group,
        "aria-selected": row.selected ? "true" : undefined,
        title: row.filterDragDisabled ? "搜索时不可调整顺序" : row.needsNetwork ? "需要联网" : undefined,
        class: "track-row"
          + (row.selected ? " is-selected" : "")
          + (row.selectionMode && row.selectionMode !== "none" ? " is-selecting" : "")
          + (inMobileSelect ? " is-mobile-selecting" : "")
          + (row.needsNetwork ? " needs-network" : "")
          + (row.unavailableReason ? " is-unavailable" : "")
          + (row.dragClass ? " " + row.dragClass : ""),
        draggable: inMobileSelect ? false : row.draggable,
        onClick: row.onClick,
        onClickCapture: row.onCapture,
        onDblclickCapture: row.onCapture,
        onDragstart: row.onDragStart,
        onDragover: row.onDragOver,
        onDragleave: row.onDragLeave,
        onDrop: row.onDrop,
        onDragend: row.onDragEnd,
        onContextmenu: row.onContextMenu ? withModifiers((event: Event) => row.onContextMenu?.(event as MouseEvent), ["prevent", "stop"]) : undefined,
        onPointerdown: row.onPointerDown,
        onPointermove: row.onPointerMove,
        onPointerup: row.onPointerEnd,
        onPointercancel: row.onPointerEnd,
        ref: itemRef,
        onDblclick: row.onDoubleClick,
      }, [
        indexCell,
        coverCell,
        titleCell,
        ...(uploaderCell ? [uploaderCell] : []),
        ...(badges.length ? [h("span", { class: "track-badges" }, badges)] : []),
        ...(addedCell ? [addedCell] : []),
        ...(playsCell ? [playsCell] : []),
        ...(pubdateCell ? [pubdateCell] : []),
        durationCell,
        h("span", { class: "track-actions" }, controls),
        ...(isMobile() ? inMobileSelect
          ? row.draggable ? [h("span", { class: "row-grip", "data-grip": "", "aria-hidden": "true" }, [h(Icon, { name: "drag" })])] : []
          : [h("span", { ref: (node: unknown) => setFullSwipe(node, row.swipe?.full ? () => row.onSwipe?.() : undefined), class: "row-swipe", "data-full": String(Boolean(row.swipe?.full)), "aria-hidden": "true" }, [
            swipeButton("queueNext", "下一首播放", row.onQueueNext, Boolean(row.unavailableReason)),
            ...(row.swipe ? [swipeButton(row.swipe.icon, row.swipe.label, () => row.onSwipe?.())] : []),
          ])] : []),
      ]);
    };
  },
});
</script>
