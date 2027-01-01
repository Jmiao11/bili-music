import { bundleApplication } from "../../scripts/vue/application-bundle.ts";

type MiniController = {start():Promise<void>;render(state?:Partial<MiniPlayerStatePayload>):void};
// 过渡动画在测试结束后还可能要下一帧，所以不随 restore 撤掉。
(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame ??= (callback: () => void) => setTimeout(callback, 0);
async function loadMiniFactory(document:Document) {
  const load=await bundleApplication<{startMiniPlayerWindow():void;createMiniPlayerController(options:Record<string,unknown>):MiniController}>({entry:'export {createMiniPlayerController,startMiniPlayerWindow} from "./mini/window-controller.ts";'});
  const descriptors=new Map<string,PropertyDescriptor|undefined>();
  const restore=()=>{for(const [name,value]of descriptors){if(value)Object.defineProperty(globalThis,name,value);else Reflect.deleteProperty(globalThis,name);}};
  for(const [name,value]of Object.entries({document,window:document.defaultView,HTMLElement:document.defaultView?.HTMLElement,Element:document.defaultView?.Element,SVGElement:document.defaultView?.SVGElement,Node:document.defaultView?.Node,__VUE__:undefined})){
    descriptors.set(name,Object.getOwnPropertyDescriptor(globalThis,name));Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});
  }
  try {
    const loaded=await load();
    return {create:loaded.createMiniPlayerController,start:loaded.startMiniPlayerWindow,restore};
  } catch(error) {restore();throw error;}
}
export {loadMiniFactory};
