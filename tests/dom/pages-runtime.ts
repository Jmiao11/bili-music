import { bundleApplication } from "../../scripts/vue/application-bundle.ts";
import type { Component, h, render } from "vue";
import type { createModalProjection, installModalBindings, pagesCallbacks } from "../../ui/app/root-modals.ts";

type PagesRuntime = { PagesList: Component; h:typeof h; render:typeof render; createModalProjection:typeof createModalProjection; installModalBindings:typeof installModalBindings; pagesCallbacks:typeof pagesCallbacks };
async function compilePagesRuntime(): Promise<PagesRuntime> {
  return (await bundleApplication<PagesRuntime>({ entry: 'export { default as PagesList } from "./features/pages/components/PagesList.vue"; export { h, render } from "vue"; export { createModalProjection, installModalBindings, pagesCallbacks } from "./app/root-modals.ts";' }))();
}

export { compilePagesRuntime };
