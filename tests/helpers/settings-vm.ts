import {attachSettingsControlPorts} from "./settings-controls-fixture.ts";
import path from "node:path";
import vm from "node:vm";
import { readFileSync } from "./module-syntax.ts";
const settingsUi = path.join(import.meta.dirname, "../../ui");
const settingsVmSource = ["features/pages/page-selection.ts", "features/settings/settings-state.ts", "features/settings/settings-view.ts", "features/settings/settings-adapter.ts"].map(file => readFileSync(path.join(settingsUi, file), "utf8")).join("\n");
function attachSettingsVm(context: vm.Context): void {
  context.setModalStage ??= (_kind:string,fields:{hidden?:boolean;open?:boolean})=>{const modal=context.settingsModal;if(!modal)return;if(fields.hidden !== undefined)modal.hidden=fields.hidden;if(fields.open !== undefined){modal.classList?.toggle("is-open",fields.open);modal.setAttribute?.("aria-hidden",String(!fields.open));}};
  const node = () => ({ value: "", textContent: "", hidden: false, style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, setAttribute() {}, removeAttribute() {}, contains() { return false; }, querySelector() { return null; } });
  for (const name of ["root","navItems","homeView","searchView","favoritesView","playlistsView","settingsModal","openSettingsButton","themeOptions","accentColorOptions","chooseBackgroundButton","backgroundName","appearanceStatus","imageOnlyGroups","glassBlurSlider","glassBlurValue","backgroundDimSlider","backgroundDimValue","streamSourceSelect","streamSourceStatus","audioCacheEnabled","audioCacheCapacity","shuffleCollectionOrder","shuffleCollectionLimit","audioCacheUsage","audioCacheStatus","clearAudioCacheButton","aiApiFormatSelect","aiBaseUrlInput","aiModelInput","aiApiKeyInput","saveAiConfigButton","testAiConnectionButton","aiConfigStatus","shortcutRecordButtons"]) if (!(name in context)) context[name] = ["navItems", "themeOptions", "accentColorOptions", "imageOnlyGroups", "shortcutRecordButtons"].includes(name) ? [] : node();
  const markup=readFileSync(path.join(settingsUi,"features/settings/components/SettingsAppearanceSection.vue"),"utf8");
  for(const [name,id] of [["backgroundDimSlider","background-dim-slider"]]) {
    const min=new RegExp('id="'+id+'"[\\s\\S]*?(?::)?min="([^\"]+)"').exec(markup)?.[1];
    if(!min) throw Error("Missing real settings input min: "+id);
    context[name].min ??= min;
  }
  Object.assign(context, { URL, Blob, atob });
  context.cancelShortcutRecording ??= () => {};
  context.root.style.setProperty ??= () => {};
  context.root.style.removeProperty ??= () => {};
  context.document ??= { documentElement: context.root, activeElement: null };
  context.requestAnimationFrame ??= () => {};
  context.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
  context.getSettingsDomForTest = () => context;
  context.renderSettingsControlsForTest = attachSettingsControlPorts(context, true);
  vm.runInContext(settingsVmSource + `
let settingsForTest = initialSettingsState();
    if (typeof shortcutBindings !== "undefined") settingsForTest.shortcutBindings = { ...settingsForTest.shortcutBindings, ...shortcutBindings };
    const settingsActionsForTest = createSettingsActions(() => settingsForTest, next => { const previous = settingsForTest; settingsForTest = next; renderSettingsControlsForTest(next); renderSettingsSnapshot(next, previous, getSettingsDomForTest()); }, {
      invoke: (...args) => invokeAppearance(...args), report() {}, settings: {
        backgroundUrl,
        getItem: key => localStorage.getItem(key),
        setItem: (key, value) => localStorage.setItem(key === "bilibili-music.theme" && typeof THEME_KEY !== "undefined" ? THEME_KEY : key, value),
        removeItem: key => localStorage.removeItem(key),
        cancelCacheNotice: () => { if (typeof audioCacheStatusTimer !== "undefined") { if (audioCacheStatusTimer !== null) clearTimeout(audioCacheStatusTimer); audioCacheStatusTimer = null; } },
        scheduleCacheNotice: callback => setTimeout(callback, 3000),
      }
    });
    function getSettingsActions() { return settingsActionsForTest; }
    function getSettingsSnapshot() { return settingsForTest; }
    function settingsDom() { return getSettingsDomForTest(); }
  `, context);
}
export { attachSettingsVm };
