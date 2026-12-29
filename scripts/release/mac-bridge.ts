import { readApplicationStore } from "../../ui/store/application-store.ts";
import { ensurePlaybackStateSaved } from "../../ui/features/playback/playback-core.ts";

Object.assign(window, { updateTest: { store: readApplicationStore(), save: ensurePlaybackStateSaved } });
