/**
 * Map viewport synchronization helpers. Leaflet caches the container size and
 * only refreshes it on window resize; panel/layout resizes (for example the
 * desktop detail panel opening and shrinking the map) need an explicit
 * ResizeObserver + invalidateSize() so viewport-derived layers update at once.
 */

/** Snapshot Leaflet's current viewport bounds and zoom. */
export function readMapViewport(map) {
  const pixel = map.getPixelBounds();
  return {
    zoom: map.getZoom(),
    bounds: {
      minX: pixel.min.x,
      minY: pixel.min.y,
      maxX: pixel.max.x,
      maxY: pixel.max.y,
    },
  };
}

/**
 * Subscribe to every Leaflet event that can change the visible map bounds or
 * motion state. Returns an unsubscribe callback.
 */
export function subscribeMapViewport(
  map,
  onChange,
  { onZoomEnd, onMoveStart, onMoveEnd } = {},
) {
  if (!map) return () => {};
  const update = () => onChange(readMapViewport(map));
  const handleZoomEnd = () => {
    update();
    onZoomEnd?.();
  };
  const handleMoveStart = () => onMoveStart?.();
  const handleMoveEnd = () => {
    update();
    onMoveEnd?.();
  };
  map.on('zoomend', handleZoomEnd);
  map.on('moveend', handleMoveEnd);
  map.on('resize', update);
  map.on('movestart', handleMoveStart);
  map.on('zoomstart', handleMoveStart);
  return () => {
    map.off('zoomend', handleZoomEnd);
    map.off('moveend', handleMoveEnd);
    map.off('resize', update);
    map.off('movestart', handleMoveStart);
    map.off('zoomstart', handleMoveStart);
  };
}

/**
 * Observe the map container itself so flex/layout-driven size changes call
 * Leaflet's invalidateSize() immediately (which emits moveend/resize and
 * refreshes the viewport snapshot). Falls back to a no-op when unavailable.
 */
export function observeMapResize(
  map,
  { ResizeObserverImpl = globalThis.ResizeObserver, onResize } = {},
) {
  const container = map?.getContainer?.();
  if (!container || typeof ResizeObserverImpl !== 'function') return () => {};
  const observer = new ResizeObserverImpl(() => {
    onResize?.();
    map.invalidateSize();
  });
  observer.observe(container);
  return () => observer.disconnect();
}

/** True when Leaflet's cached map size matches the live container size. */
export function isMapSizeSynced(container, mapSize) {
  if (!container || !mapSize) return true;
  return (
    Math.abs(container.clientWidth - mapSize.x) < 1 &&
    Math.abs(container.clientHeight - mapSize.y) < 1
  );
}

/** True when the measured mobile sheet height matches the active bottom inset. */
export function isSheetInsetSynced(sheetHeight, bottomInset, sheetOpen) {
  if (!sheetOpen) return true;
  if (!Number.isFinite(sheetHeight)) return true;
  return Math.abs(sheetHeight - bottomInset) <= 1;
}
