import { describe, expect, it, vi } from 'vitest';

import {
  isFeatureTabbable,
  isMarkerTabbable,
  isPolygonInViewport,
  unprojectFromPixel,
} from './mapData.js';
import {
  observeMapResize,
  readMapViewport,
  subscribeMapViewport,
} from './mapViewport.js';

class FakeMap {
  constructor(bounds) {
    this.bounds = bounds;
    this.zoom = 2;
    this.listeners = new Map();
    this.container = {};
  }

  getPixelBounds() {
    const { minX, minY, maxX, maxY } = this.bounds;
    return { min: { x: minX, y: minY }, max: { x: maxX, y: maxY } };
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
}

class FakeResizeObserver {
  static instances = [];

  constructor(callback) {
    this.callback = callback;
    this.disconnected = false;
    FakeResizeObserver.instances.push(this);
  }

  observe() {}

  disconnect() {
    this.disconnected = true;
  }

  trigger() {
    this.callback([]);
  }
}

function pixelMarker(x, y, zoom = 2) {
  return unprojectFromPixel(x, y, zoom);
}

function pixelPolygon(minX, minY, maxX, maxY, zoom = 2) {
  const nw = unprojectFromPixel(minX, minY, zoom);
  const se = unprojectFromPixel(maxX, maxY, zoom);
  return { north: nw.latitude, south: se.latitude, west: nw.longitude, east: se.longitude };
}

describe('map layout transition viewport/inset resync', () => {
  it('resyncs polygon and marker tab order through portrait/landscape rotation', () => {
    // Portrait 390x796 map with a 574px mobile sheet (visible strip 222px).
    const portrait = { minX: 1000, minY: 500, maxX: 1390, maxY: 1296 };
    // Landscape 844x342 map with a 265px sheet (visible strip 77px).
    const landscape = { minX: 1000, minY: 500, maxX: 1844, maxY: 842 };
    const map = new FakeMap(portrait);
    let bottomInset = 574;
    const updates = [];
    const unsubscribe = subscribeMapViewport(map, (view) => updates.push(view));

    const markerRight = pixelMarker(1700, 540);
    const markerLow = pixelMarker(1195, 650);
    const polyRight = pixelPolygon(1650, 520, 1720, 550);
    const polyLow = pixelPolygon(1150, 630, 1250, 680);
    let view = readMapViewport(map);

    const markerTab = (marker, options = {}) =>
      isMarkerTabbable(marker, view.bounds, view.zoom, { bottomInset, ...options });
    const polygonTab = (polygon, options = {}) =>
      isFeatureTabbable({
        inViewport: isPolygonInViewport(polygon, view.bounds, view.zoom, { bottomInset }),
        ...options,
      });

    // Portrait: right-edge features are offscreen, low features fit above the sheet.
    expect(markerTab(markerRight)).toBe(false);
    expect(markerTab(markerLow)).toBe(true);
    expect(polygonTab(polyRight)).toBe(false);
    expect(polygonTab(polyLow)).toBe(true);
    // Offscreen selected unfocused leaves the tab order; focused selected stays.
    expect(markerTab(markerRight, { selected: true, focused: false })).toBe(false);
    expect(markerTab(markerRight, { selected: true, focused: true })).toBe(true);
    expect(polygonTab(polyRight, { selected: true, focused: false })).toBe(false);
    expect(polygonTab(polyRight, { selected: true, focused: true })).toBe(true);

    // Rotate to landscape: map resize event + new sheet inset arrive together.
    map.bounds = landscape;
    map.fire('resize');
    bottomInset = 265;
    view = updates.at(-1);
    expect(view.bounds).toEqual(landscape);

    // Wide landscape reveals the right feature and hides the low one behind the shorter strip.
    expect(markerTab(markerRight)).toBe(true);
    expect(markerTab(markerLow)).toBe(false);
    expect(polygonTab(polyRight)).toBe(true);
    expect(polygonTab(polyLow)).toBe(false);
    expect(markerTab(markerLow, { selected: true, focused: false })).toBe(false);
    expect(markerTab(markerLow, { selected: true, focused: true })).toBe(true);
    expect(polygonTab(polyLow, { selected: true, focused: false })).toBe(false);
    expect(polygonTab(polyLow, { selected: true, focused: true })).toBe(true);

    // Rotate back to portrait.
    map.bounds = portrait;
    map.fire('resize');
    bottomInset = 574;
    view = updates.at(-1);
    expect(markerTab(markerRight)).toBe(false);
    expect(markerTab(markerLow)).toBe(true);
    expect(polygonTab(polyRight)).toBe(false);
    expect(polygonTab(polyLow)).toBe(true);

    unsubscribe();
  });

  it('resyncs tab order when the mobile sheet closes and reopens', () => {
    const portrait = { minX: 1000, minY: 500, maxX: 1390, maxY: 1296 };
    const map = new FakeMap(portrait);
    const view = readMapViewport(map);
    const behindSheetMarker = pixelMarker(1195, 900);
    const behindSheetPolygon = pixelPolygon(1120, 800, 1260, 950);
    const projected = (marker, bottomInset) =>
      isMarkerTabbable(marker, view.bounds, view.zoom, { bottomInset });
    const polygonVisible = (polygon, bottomInset) =>
      isPolygonInViewport(polygon, view.bounds, view.zoom, { bottomInset });

    // Sheet open (inset 574): both leave the tab order when unfocused.
    expect(projected(behindSheetMarker, 574)).toBe(false);
    expect(polygonVisible(behindSheetPolygon, 574)).toBe(false);
    expect(isFeatureTabbable({ inViewport: false, selected: true, focused: false })).toBe(false);

    // Sheet closes (bottomInset 0): behind-sheet features rejoin the tab order.
    expect(projected(behindSheetMarker, 0)).toBe(true);
    expect(polygonVisible(behindSheetPolygon, 0)).toBe(true);

    // Sheet reopens: hidden again, except a focused selected feature stays reachable.
    expect(projected(behindSheetMarker, 574)).toBe(false);
    expect(polygonVisible(behindSheetPolygon, 574)).toBe(false);
    expect(isFeatureTabbable({ inViewport: false, selected: true, focused: true })).toBe(true);
    expect(
      isMarkerTabbable(behindSheetMarker, view.bounds, view.zoom, {
        bottomInset: 574,
        selected: true,
        focused: true,
      }),
    ).toBe(true);
  });

  it('masks non-focused-selected features while a layout transition is pending', () => {
    const portrait = { minX: 1000, minY: 500, maxX: 1390, maxY: 1296 };
    const map = new FakeMap(portrait);
    const view = readMapViewport(map);
    const visibleMarker = pixelMarker(1195, 600);
    const visiblePolygon = pixelPolygon(1150, 580, 1250, 680);

    // In-viewport normal features are masked as soon as layout becomes pending.
    expect(isMarkerTabbable(visibleMarker, view.bounds, view.zoom, { bottomInset: 0 })).toBe(true);
    expect(
      isMarkerTabbable(visibleMarker, view.bounds, view.zoom, {
        bottomInset: 0,
        layoutPending: true,
      }),
    ).toBe(false);
    expect(
      isMarkerTabbable(visibleMarker, view.bounds, view.zoom, {
        bottomInset: 0,
        layoutPending: true,
        selected: true,
        focused: false,
      }),
    ).toBe(false);
    // Only the focused selected feature survives the mask.
    expect(
      isMarkerTabbable(visibleMarker, view.bounds, view.zoom, {
        bottomInset: 0,
        layoutPending: true,
        selected: true,
        focused: true,
      }),
    ).toBe(true);

    const polygonInView = isPolygonInViewport(visiblePolygon, view.bounds, view.zoom);
    expect(isFeatureTabbable({ inViewport: polygonInView })).toBe(true);
    expect(isFeatureTabbable({ inViewport: polygonInView, layoutPending: true })).toBe(false);
    expect(
      isFeatureTabbable({
        inViewport: polygonInView,
        layoutPending: true,
        selected: true,
        focused: true,
      }),
    ).toBe(true);

    // Clearing the pending state re-enables normal tab order.
    expect(isFeatureTabbable({ inViewport: true, layoutPending: false })).toBe(true);
  });

  it('resyncs viewport bounds and tab order on dynamic container resize', () => {
    FakeResizeObserver.instances = [];
    // Desktop detail panel opening shrinks the map width 576 -> 544.
    const before = { minX: 1000, minY: 100, maxX: 1576, maxY: 900 };
    const after = { minX: 1000, minY: 100, maxX: 1544, maxY: 900 };
    const map = new FakeMap(before);
    const edgeMarker = pixelMarker(1560, 400);
    const edgePolygon = pixelPolygon(1550, 200, 1570, 260);
    const updates = [];
    const unsubscribe = subscribeMapViewport(map, (view) => updates.push(view));
    let view = readMapViewport(map);
    expect(isMarkerTabbable(edgeMarker, view.bounds, view.zoom)).toBe(true);
    expect(isPolygonInViewport(edgePolygon, view.bounds, view.zoom)).toBe(true);

    map.invalidateSize = vi.fn(() => {
      map.bounds = after;
      map.fire('moveend');
      map.fire('resize');
    });
    const stopObserving = observeMapResize(map, {
      ResizeObserverImpl: FakeResizeObserver,
    });
    const observer = FakeResizeObserver.instances.at(-1);
    observer.trigger();

    expect(map.invalidateSize).toHaveBeenCalledTimes(1);
    view = updates.at(-1);
    expect(view.bounds.maxX).toBe(1544);
    expect(isMarkerTabbable(edgeMarker, view.bounds, view.zoom)).toBe(false);
    expect(isPolygonInViewport(edgePolygon, view.bounds, view.zoom)).toBe(false);

    // Panel closes: container grows back and the edge features rejoin the tab order.
    map.invalidateSize = vi.fn(() => {
      map.bounds = before;
      map.fire('moveend');
      map.fire('resize');
    });
    observer.trigger();
    view = updates.at(-1);
    expect(view.bounds.maxX).toBe(1576);
    expect(isMarkerTabbable(edgeMarker, view.bounds, view.zoom)).toBe(true);
    expect(isPolygonInViewport(edgePolygon, view.bounds, view.zoom)).toBe(true);

    unsubscribe();
    stopObserving();
    expect(observer.disconnected).toBe(true);
  });
});
