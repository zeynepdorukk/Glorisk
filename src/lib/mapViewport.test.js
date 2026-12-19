import { describe, expect, it, vi } from 'vitest';

import { isMarkerTabbable, unprojectFromPixel } from './mapData.js';
import {
  isMapSizeSynced,
  isSheetInsetSynced,
  observeMapResize,
  readMapViewport,
  subscribeMapViewport,
} from './mapViewport.js';

class FakeMap {
  constructor() {
    this.bounds = { min: { x: 100, y: 50 }, max: { x: 676, y: 550 } };
    this.zoom = 2;
    this.listeners = new Map();
    this.container = {};
  }

  getPixelBounds() {
    return this.bounds;
  }

  getZoom() {
    return this.zoom;
  }

  getContainer() {
    return this.container;
  }

  on(type, handler) {
    const handlers = this.listeners.get(type) ?? [];
    handlers.push(handler);
    this.listeners.set(type, handlers);
  }

  off(type, handler) {
    const handlers = this.listeners.get(type) ?? [];
    this.listeners.set(type, handlers.filter((entry) => entry !== handler));
  }

  fire(type) {
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler();
  }

  listenerCount(type) {
    return (this.listeners.get(type) ?? []).length;
  }
}

class FakeResizeObserver {
  static instances = [];

  constructor(callback) {
    this.callback = callback;
    this.observed = [];
    this.disconnected = false;
    FakeResizeObserver.instances.push(this);
  }

  observe(target) {
    this.observed.push(target);
  }

  disconnect() {
    this.disconnected = true;
  }

  trigger() {
    this.callback([]);
  }
}

describe('map viewport synchronization', () => {
  it('reads zoom and pixel bounds from Leaflet as a plain snapshot', () => {
    const map = new FakeMap();
    expect(readMapViewport(map)).toEqual({
      zoom: 2,
      bounds: { minX: 100, minY: 50, maxX: 676, maxY: 550 },
    });
  });

  it('updates on moveend, zoomend and resize and cleans up listeners', () => {
    const map = new FakeMap();
    const updates = [];
    const zoomEnds = [];
    const starts = [];
    const ends = [];
    const unsubscribe = subscribeMapViewport(
      map,
      (view) => updates.push(view),
      {
        onZoomEnd: () => zoomEnds.push('zoomend'),
        onMoveStart: () => starts.push('start'),
        onMoveEnd: () => ends.push('end'),
      },
    );

    expect(map.listenerCount('moveend')).toBe(1);
    expect(map.listenerCount('zoomend')).toBe(1);
    expect(map.listenerCount('resize')).toBe(1);
    expect(map.listenerCount('movestart')).toBe(1);
    expect(map.listenerCount('zoomstart')).toBe(1);

    map.bounds = { min: { x: 100, y: 50 }, max: { x: 602, y: 550 } };
    map.fire('resize');
    expect(updates.at(-1).bounds.maxX).toBe(602);
    expect(zoomEnds).toEqual([]);

    map.fire('movestart');
    map.fire('zoomstart');
    expect(starts).toEqual(['start', 'start']);

    map.bounds = { min: { x: 90, y: 50 }, max: { x: 602, y: 550 } };
    map.fire('moveend');
    expect(updates.at(-1).bounds.minX).toBe(90);
    expect(ends).toEqual(['end']);

    map.zoom = 3;
    map.bounds = { min: { x: 90, y: 40 }, max: { x: 580, y: 550 } };
    map.fire('zoomend');
    expect(updates.at(-1).zoom).toBe(3);
    expect(zoomEnds).toEqual(['zoomend']);

    unsubscribe();
    expect(map.listenerCount('moveend')).toBe(0);
    expect(map.listenerCount('zoomend')).toBe(0);
    expect(map.listenerCount('resize')).toBe(0);
    expect(map.listenerCount('movestart')).toBe(0);
    expect(map.listenerCount('zoomstart')).toBe(0);
    const count = updates.length;
    map.fire('resize');
    expect(updates).toHaveLength(count);
  });

  it('observes the container and invalidates Leaflet size on resize', () => {
    FakeResizeObserver.instances = [];
    const map = new FakeMap();
    map.invalidateSize = vi.fn();
    const onResize = vi.fn();
    const cleanup = observeMapResize(map, {
      ResizeObserverImpl: FakeResizeObserver,
      onResize,
    });
    const observer = FakeResizeObserver.instances.at(-1);

    expect(observer.observed).toEqual([map.container]);
    observer.trigger();
    expect(onResize).toHaveBeenCalledTimes(1);
    expect(map.invalidateSize).toHaveBeenCalledTimes(1);
    expect(onResize.mock.invocationCallOrder[0]).toBeLessThan(
      map.invalidateSize.mock.invocationCallOrder[0],
    );
    observer.trigger();
    expect(map.invalidateSize).toHaveBeenCalledTimes(2);

    cleanup();
    expect(observer.disconnected).toBe(true);
  });

  it('checks whether the cached map size matches the live container', () => {
    expect(isMapSizeSynced({ clientWidth: 390, clientHeight: 796 }, { x: 390, y: 796 })).toBe(true);
    expect(isMapSizeSynced({ clientWidth: 844, clientHeight: 342 }, { x: 390, y: 796 })).toBe(false);
    expect(isMapSizeSynced({ clientWidth: 844, clientHeight: 342 }, { x: 844, y: 342 })).toBe(true);
    expect(isMapSizeSynced(null, { x: 844, y: 342 })).toBe(true);
    expect(isMapSizeSynced({ clientWidth: 1, clientHeight: 1 }, null)).toBe(true);
  });

  it('checks whether the measured sheet height matches the active inset', () => {
    expect(isSheetInsetSynced(574, 574, true)).toBe(true);
    expect(isSheetInsetSynced(265, 574, true)).toBe(false);
    expect(isSheetInsetSynced(265.4, 265, true)).toBe(true);
    expect(isSheetInsetSynced(null, 0, true)).toBe(true);
    expect(isSheetInsetSynced(574, 0, false)).toBe(true);
  });

  it('is a safe no-op without a container or ResizeObserver support', () => {
    FakeResizeObserver.instances = [];
    const noContainer = observeMapResize(
      { getContainer: () => null },
      { ResizeObserverImpl: FakeResizeObserver },
    );
    const noObserver = observeMapResize(
      { getContainer: () => ({}), invalidateSize: vi.fn() },
      { ResizeObserverImpl: undefined },
    );
    expect(FakeResizeObserver.instances).toHaveLength(0);
    expect(() => {
      noContainer();
      noObserver();
    }).not.toThrow();
  });

  it('drops right-edge markers from the tab order when the panel shrinks the map', () => {
    const map = new FakeMap();
    map.bounds = { min: { x: 100, y: 100 }, max: { x: 400, y: 500 } };
    const edgeMarker = unprojectFromPixel(395, 200, 2);
    const before = readMapViewport(map);
    expect(isMarkerTabbable(edgeMarker, before.bounds, before.zoom)).toBe(true);

    const updates = [];
    const unsubscribe = subscribeMapViewport(map, (view) => updates.push(view));
    map.invalidateSize = vi.fn(() => {
      // Mimic the desktop detail panel opening: map width shrinks 32 px.
      map.bounds = { min: { x: 100, y: 100 }, max: { x: 390, y: 500 } };
      map.fire('moveend');
      map.fire('resize');
    });
    const stopObserving = observeMapResize(map, {
      ResizeObserverImpl: FakeResizeObserver,
    });
    const observer = FakeResizeObserver.instances.at(-1);
    observer.trigger();

    expect(map.invalidateSize).toHaveBeenCalledTimes(1);
    const after = updates.at(-1);
    expect(after.bounds.maxX).toBe(390);
    expect(isMarkerTabbable(edgeMarker, after.bounds, after.zoom)).toBe(false);

    unsubscribe();
    stopObserving();
  });
});
