import assert from "node:assert/strict";
import test from "node:test";
import {
  getPublicMapViewportStyle,
  measurePublicMapViewport,
  subscribeToPublicMapViewport,
  type PublicMapViewportWindow,
} from "./usePublicMapVisualViewport.ts";

class EventSource {
  private readonly listeners = new Map<string, Set<EventListener>>();

  addEventListener(type: string, listener: EventListener): void {
    const listeners = this.listeners.get(type) ?? new Set<EventListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener(new Event(type));
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

test("visual viewport measurement falls back to the layout viewport", () => {
  assert.deepEqual(measurePublicMapViewport(900), {
    height: 900,
    offsetTop: 0,
    bottomGap: 0,
    layoutHeight: 900,
  });
  assert.deepEqual(measurePublicMapViewport(900, { height: 0, offsetTop: 0 }), {
    height: 900,
    offsetTop: 0,
    bottomGap: 0,
    layoutHeight: 900,
  });
});

test("visual viewport measurement calculates visible top and browser bottom occlusion", () => {
  const metrics = measurePublicMapViewport(900, { height: 700, offsetTop: 20 });
  assert.deepEqual(metrics, {
    height: 700,
    offsetTop: 20,
    bottomGap: 180,
    layoutHeight: 900,
  });
  assert.deepEqual(getPublicMapViewportStyle(metrics), {
    "--public-map-visible-height": "700px",
    "--public-map-visible-top": "20px",
    "--public-map-visible-bottom-gap": "180px",
    "--public-map-layout-height": "900px",
  });
});

test("viewport subscription observes window resize and visual viewport resize/scroll, then cleans up", () => {
  const windowEvents = new EventSource();
  const visualEvents = new EventSource();
  const source: PublicMapViewportWindow = Object.assign(windowEvents, {
    innerHeight: 900,
    visualViewport: Object.assign(visualEvents, { height: 700, offsetTop: 20 }),
  });
  let updates = 0;
  const listener: EventListener = () => { updates += 1; };
  const unsubscribe = subscribeToPublicMapViewport(source, listener);

  windowEvents.dispatch("resize");
  visualEvents.dispatch("resize");
  visualEvents.dispatch("scroll");
  assert.equal(updates, 3);

  unsubscribe();
  assert.equal(windowEvents.listenerCount("resize"), 0);
  assert.equal(visualEvents.listenerCount("resize"), 0);
  assert.equal(visualEvents.listenerCount("scroll"), 0);
  windowEvents.dispatch("resize");
  visualEvents.dispatch("scroll");
  assert.equal(updates, 3);
});
