import { TOUCH_NARROW_WIDTH } from "./viewport.ts";

/* 样式表只按电脑的分界写一份。触屏系统启动时在这里换算两件事，之后全靠浏览器自己的媒体查询，转屏不用再算：
   1. 宽度分界。980 是外壳和播放页的分界，760 默认跟它一样，所以触屏没有中间那档；
      列表和首页的样式表在 index.html 里写了 data-touch-narrow，平板竖屏就用上多列。
   2. 悬停。手指没有悬停，点过以后还会一直留着，所以换成按下，正好当作按下的反馈。 */
const touchMedia = (text: string, narrow = TOUCH_NARROW_WIDTH): string => text
  .replaceAll("(max-width: 760px)", `(max-width: ${narrow}px)`)
  .replaceAll("(min-width: 761px)", `(min-width: ${narrow + 1}px)`)
  .replaceAll("(max-width: 980px)", `(max-width: ${TOUCH_NARROW_WIDTH}px)`)
  .replaceAll("(min-width: 981px)", `(min-width: ${TOUCH_NARROW_WIDTH + 1}px)`);
const touchSelector = (text: string): string => text.replaceAll(":hover", ":active");

function adapt(rules: CSSRuleList, narrow: number | undefined): void {
  for (const rule of rules) {
    if (rule instanceof CSSMediaRule) {
      const { mediaText } = rule.media, next = touchMedia(mediaText, narrow);
      if (next !== mediaText) rule.media.mediaText = next;
    } else if (rule instanceof CSSStyleRule && rule.selectorText.includes(":hover")) rule.selectorText = touchSelector(rule.selectorText);
    if ("cssRules" in rule) adapt(rule.cssRules as CSSRuleList, narrow);
  }
}

/** 改 link.media 可能静默换掉已加载的表。直接改表自身的条件，迟到的表在 load 时换算。 */
function adaptTouchStyles(): void {
  for (const link of document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")) {
    const { touchMedia: media, touchNarrow } = link.dataset;
    const apply = () => {
      const sheet = link.sheet;
      if (!sheet) return;
      adapt(sheet.cssRules, touchNarrow ? Number(touchNarrow) : undefined);
      if (media && sheet.media.mediaText !== media) sheet.media.mediaText = media;
    };
    link.addEventListener("load", apply);
    if (link.sheet) apply();
    else if (media) link.media = media;
  }
}

export { adaptTouchStyles, touchMedia, touchSelector };
