let renderPresentation: (() => void) | undefined;
let watcher: (() => void) | undefined;
function installPresentationRender(render: () => void): void { renderPresentation = render; }
function refreshPresentation(): void { renderPresentation?.(); }
/** 每次根渲染完成后通知；手机端用它维护系统返回键的历史记录。 */
function installPresentationWatcher(watch: () => void): void { watcher = watch; }
function presentationRendered(): void { watcher?.(); }
export { installPresentationRender, installPresentationWatcher, presentationRendered, refreshPresentation };
