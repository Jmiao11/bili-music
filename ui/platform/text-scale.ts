/** 系统字号放大了多少倍。WebView 只放大文字，不改别的尺寸，所以量一个字的高度就知道。
    写成 --text-scale，行高和播放条跟着长高，版面固定的地方给放大封顶（见 mobile.css）。 */
function syncTextScale(): void {
  const probe = document.createElement("span");
  Object.assign(probe.style, { position: "fixed", visibility: "hidden", fontSize: "100px", lineHeight: "1" });
  probe.textContent = "字";
  document.body.append(probe);
  const scale = probe.offsetHeight / 100 || 1;
  probe.remove();
  document.documentElement.style.setProperty("--text-scale", scale.toFixed(2));
}

export { syncTextScale };
