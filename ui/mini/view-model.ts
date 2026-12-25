import type { DeepReadonly } from "../store/state-store.ts";
type MiniProgressView = Readonly<{ seq: number; sample: number; start: number; duration: number }>;
type MiniView = Readonly<{progress?:MiniProgressView;snapshot:DeepReadonly<Partial<MiniPlayerStatePayload>>;hasSnapshot:boolean;expanded:boolean;/** 平时收起按钮，指针移入再出现。 */autoHide:boolean;distance:string|null;duration:string|null;scrolling:boolean}>;
type MiniCallbacks = Readonly<{command(action:TauriAppEventMap["mini-player-command"]["action"]):void;restore():void;more():void;noticeKey(event:KeyboardEvent):void;drag(event:PointerEvent):void}>;
export type {MiniView,MiniCallbacks};
