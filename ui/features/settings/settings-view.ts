import {setModalStage} from "../../app/shell-stages.ts";
import {accentChannels,accentValues,projectImageForeground} from "./settings-state.ts";
import type {SettingsSnapshot} from "./settings-state.ts";
import type {SettingsDom} from "./appearance.ts";
function prepareSettingsPanel(dom:SettingsDom):void { setModalStage("settings",{hidden:false}); }
function renderSettingsSnapshot(state:SettingsSnapshot,previous:SettingsSnapshot|null,dom:SettingsDom):void {
  const before=previous?.view,view=state.view;
  if(view.themeVersion && view.themeVersion !== before?.themeVersion) {
    dom.root.dataset.theme=state.theme??"dark";
    if(state.theme === "dynamic") for(const property of ["--glass-blur","--panel-alpha","--background-dim"]) dom.root.style.removeProperty(property);
  }
  if(view.sliders && view.sliders !== before?.sliders) {
    const kind=view.sliders.kind;
    if(kind === "all" || kind === "blur") dom.root.style.setProperty("--glass-blur",state.glassBlur+"px");
    if(kind === "all" || kind === "dim") dom.root.style.setProperty("--background-dim",String(state.backgroundDim/100));
  }
  if(view.backgroundVersion && view.backgroundVersion !== before?.backgroundVersion) {
    if(state.background) dom.root.style.setProperty("--app-background",'url("'+state.background.dataUrl+'")');
    else dom.root.style.removeProperty("--app-background");
  }
  if (!previous || state.theme !== previous.theme || state.background !== previous.background || state.backgroundDim !== previous.backgroundDim || state.glassBlur !== previous.glassBlur) {
    projectImageForeground(state);
  }
  if (view.accent && (view.accent !== before?.accent || state.theme !== previous?.theme)) {
    const theme = dom.root.dataset.theme;
    const scheme = theme === "image" ? dom.root.dataset.imageScheme : theme;
    const { accent, ink } = accentValues(state.accentColor, scheme);
    dom.root.style.setProperty("--ds-accent", accent);
    // 深色方案的 ink 由令牌按 accent 提亮，只有浅色方案写入预设值。
    dom.root.style.setProperty("--ds-ink", scheme === "light" ? ink : "");
    dom.root.style.setProperty("--ds-ink-light", accentValues(state.accentColor, "light").ink);
    accentChannels(state.accentColor, scheme).forEach((channel, index) =>
      dom.root.style.setProperty("--accent-" + ["r", "g", "b"][index], String(channel)));
  }
  const session = state.session;
  if (session.panelVersion && session.panelVersion !== previous?.session.panelVersion) {
    if (session.panelOpen) {
      setModalStage("settings",{hidden:false,open:true});
    } else {
      if (dom.settingsView?.contains(document.activeElement) || dom.settingsModal?.contains(document.activeElement)) dom.openSettingsButton?.focus({
        preventScroll: true
      });
      setModalStage("settings",{open:false,hidden:true});
    }
  }
}
function finishSettingsPanelTransition(event: TransitionEvent, dom: SettingsDom): void {
  if (dom.settingsModal && event.target === dom.settingsModal && !dom.settingsModal.classList.contains("is-open")) setModalStage("settings",{hidden:true});
}
export { finishSettingsPanelTransition, prepareSettingsPanel, renderSettingsSnapshot };
