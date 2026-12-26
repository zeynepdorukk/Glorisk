import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  MARKER_MIN_GAP,
  escapeHtml,
  hasCoordinates,
  isClientRectInViewport,
  isFeatureTabbable,
  isMarkerInViewport,
  isMarkerTabbable,
  isPolygonInViewport,
  layoutMarkerPositions,
  mapTooltipHtml,
  missingPolygonMarkers,
  projectToPixel,
  unprojectFromPixel,
} from './mapData.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const geometry = JSON.parse(fs.readFileSync(path.join(root, 'public/data/world.geo.json'), 'utf8'));
const countries = JSON.parse(fs.readFileSync(path.join(root, 'public/data/countries.json'), 'utf8')).countries;
const polygonIds = new Set(geometry.features.map((feature) => feature.id));
const markers = missingPolygonMarkers(countries, polygonIds);

function minPixelGap(positions, zoom) {
  const points = positions.map((position) => projectToPixel(position.latitude, position.longitude, zoom));
  let minimum = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      minimum = Math.min(minimum, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y));
    }
  }
  return minimum;
}

describe('mapData', () => {
  it('rejects missing, out-of-range and 0,0 placeholder coordinates', () => {
    expect(hasCoordinates({ latitude: 52.5, longitude: 13.4 })).toBe(true);
    expect(hasCoordinates({ latitude: null, longitude: 13 })).toBe(false);
    expect(hasCoordinates({ latitude: 0, longitude: 0 })).toBe(false);
    expect(hasCoordinates({ latitude: 95, longitude: 10 })).toBe(false);
    expect(hasCoordinates(null)).toBe(false);
  });

  it('keeps only locatable countries without a polygon', () => {
    const sample = [
      { id: 'DEU', score: 30, latitude: 51.1, longitude: 10.4 },
      { id: 'SGP', score: 24.1, latitude: 1.29, longitude: 103.85 },
      { id: 'PSE', score: 63.8, latitude: null, longitude: null },
      { id: 'XKX', score: 59.9, latitude: 42.5, longitude: 20.9 },
      { id: 'NODATA', score: null, latitude: 12.1, longitude: -61.6 },
    ];
    const result = missingPolygonMarkers(sample, new Set(['DEU', 'XKX']));
    expect(result.map((country) => country.id)).toEqual(['SGP', 'NODATA']);
  });

  it('renders a richer escaped tooltip with score, rank and band', () => {
    const html = mapTooltipHtml(
      { name: 'Bosnia & Herzegovina', score: 44.8, rank: 57, band: { id: 'high' } },
      null,
      {
        countryName: (country) => country.name,
        bandLabel: (band) => (band.id === 'high' ? 'High' : band.id),
        noData: 'No data',
      },
    );
    expect(html).toBe('<strong>Bosnia &amp; Herzegovina</strong><span>45/100 · #57 · High</span>');
  });

  it('falls back to feature names and the no-data label', () => {
    const html = mapTooltipHtml(
      { id: 'TWN', score: null },
      { properties: { name: 'Taiwan' } },
      { countryName: () => 'Taiwan', bandLabel: () => '', noData: 'No data' },
    );
    expect(html).toBe('<strong>Taiwan</strong><span>No data</span>');
    expect(escapeHtml('<script>')).toBe('&lt;script&gt;');
  });

  it('keeps only viewport-visible markers inside the keyboard tab-order bounds', () => {
    const bounds = { minX: 100, minY: 100, maxX: 400, maxY: 500 };
    const pixelMarker = (x, y) => unprojectFromPixel(x, y, 2);
    expect(isMarkerInViewport(pixelMarker(250, 200), bounds, 2)).toBe(true);
    expect(isMarkerInViewport(pixelMarker(250, 480), bounds, 2)).toBe(true);
    expect(isMarkerInViewport(pixelMarker(250, 480), bounds, 2, { bottomInset: 200 })).toBe(false);
    expect(isMarkerInViewport(pixelMarker(250, 300), bounds, 2, { bottomInset: 150 })).toBe(true);
    expect(isMarkerInViewport(pixelMarker(50, 200), bounds, 2)).toBe(false);
    expect(isMarkerInViewport(pixelMarker(250, 80), bounds, 2)).toBe(false);
    expect(isMarkerInViewport(pixelMarker(102, 200), bounds, 2)).toBe(false);
    expect(isMarkerInViewport(null, bounds, 2)).toBe(false);
    expect(isMarkerInViewport(pixelMarker(250, 200), null, 2)).toBe(false);
  });

  it('keeps a selected marker tabbable offscreen only while it holds focus', () => {
    const bounds = { minX: 100, minY: 100, maxX: 400, maxY: 500 };
    const pixelMarker = (x, y) => unprojectFromPixel(x, y, 2);
    const inside = pixelMarker(250, 200);
    const outside = pixelMarker(500, 200);
    const behindSheet = pixelMarker(250, 480);
    // Visible markers stay tabbable whether or not selected or focused.
    expect(isMarkerTabbable(inside, bounds, 2)).toBe(true);
    expect(isMarkerTabbable(inside, bounds, 2, { selected: true })).toBe(true);
    // Unfocused selected marker panned out of view / behind the sheet leaves the tab order.
    expect(isMarkerTabbable(outside, bounds, 2, { selected: true, focused: false })).toBe(false);
    expect(isMarkerTabbable(behindSheet, bounds, 2, { bottomInset: 200, selected: true, focused: false })).toBe(false);
    // Focused selected marker keeps focus during the fly-to / sheet transition.
    expect(isMarkerTabbable(outside, bounds, 2, { selected: true, focused: true })).toBe(true);
    expect(isMarkerTabbable(behindSheet, bounds, 2, { bottomInset: 200, selected: true, focused: true })).toBe(true);
    // Focus alone does not exempt an unselected offscreen marker.
    expect(isMarkerTabbable(outside, bounds, 2, { selected: false, focused: true })).toBe(false);
    // While the map moves, only the focused selected marker stays tabbable.
    expect(isMarkerTabbable(inside, bounds, 2, { moving: true })).toBe(false);
    expect(isMarkerTabbable(inside, bounds, 2, { moving: true, selected: true, focused: true })).toBe(true);
    expect(isMarkerTabbable(outside, bounds, 2, { moving: true, selected: true, focused: false })).toBe(false);
  });

  it('checks polygon bounds against the viewport, sheet inset and moving state', () => {
    const bounds = { minX: 100, minY: 100, maxX: 400, maxY: 500 };
    const geoBounds = (westPx, northPy, eastPx, southPy) => {
      const nw = unprojectFromPixel(westPx, northPy, 2);
      const se = unprojectFromPixel(eastPx, southPy, 2);
      return { north: nw.latitude, south: se.latitude, west: nw.longitude, east: se.longitude };
    };
    expect(isPolygonInViewport(geoBounds(150, 150, 250, 200), bounds, 2)).toBe(true);
    // Partially visible polygons still count.
    expect(isPolygonInViewport(geoBounds(350, 150, 450, 200), bounds, 2)).toBe(true);
    expect(isPolygonInViewport(geoBounds(450, 150, 550, 200), bounds, 2)).toBe(false);
    expect(isPolygonInViewport(geoBounds(0, 150, 50, 200), bounds, 2)).toBe(false);
    expect(isPolygonInViewport(geoBounds(150, 0, 250, 50), bounds, 2)).toBe(false);
    // Behind the mobile sheet only when its inset covers the polygon.
    expect(isPolygonInViewport(geoBounds(150, 450, 250, 480), bounds, 2)).toBe(true);
    expect(isPolygonInViewport(geoBounds(150, 450, 250, 480), bounds, 2, { bottomInset: 250 })).toBe(false);
    expect(isPolygonInViewport(geoBounds(150, 250, 250, 350), bounds, 2, { bottomInset: 100 })).toBe(true);
    expect(isPolygonInViewport(null, bounds, 2)).toBe(false);
    expect(isPolygonInViewport(geoBounds(150, 150, 250, 200), null, 2)).toBe(false);

    expect(isFeatureTabbable({ inViewport: true })).toBe(true);
    expect(isFeatureTabbable({ inViewport: false })).toBe(false);
    expect(isFeatureTabbable({ inViewport: true, moving: true })).toBe(false);
    expect(isFeatureTabbable({ inViewport: true, layoutPending: true })).toBe(false);
    expect(isFeatureTabbable({ inViewport: true, layoutPending: true, selected: true, focused: false })).toBe(false);
    expect(isFeatureTabbable({ inViewport: true, layoutPending: true, selected: true, focused: true })).toBe(true);
    expect(isFeatureTabbable({ inViewport: false, selected: true, focused: true })).toBe(true);
    expect(isFeatureTabbable({ inViewport: false, selected: true, focused: true, moving: true })).toBe(true);
    expect(isFeatureTabbable({ inViewport: false, selected: true, focused: false })).toBe(false);

    const viewport = { left: 0, right: 390, top: 48, bottom: 844 };
    const rect = (left, top, width, height) => ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
    });
    expect(isClientRectInViewport(rect(100, 100, 50, 40), viewport)).toBe(true);
    expect(isClientRectInViewport(rect(100, 100, 0, 0), viewport)).toBe(false);
    expect(isClientRectInViewport(rect(400, 100, 50, 40), viewport)).toBe(false);
    expect(isClientRectInViewport(rect(100, 600, 50, 40), viewport, { bottomInset: 300 })).toBe(false);
    expect(isClientRectInViewport(rect(100, 200, 50, 40), viewport, { bottomInset: 300 })).toBe(true);
    expect(isClientRectInViewport(null, viewport)).toBe(false);
    expect(isClientRectInViewport(rect(100, 100, 50, 40), null)).toBe(false);
  });

  it('spreads colliding markers apart at world zoom and keeps true anchors', () => {
    const sample = [
      { id: 'SXM', latitude: 18.0423736, longitude: -63.0549948 },
      { id: 'KNA', latitude: 17.302, longitude: -62.7177 },
      { id: 'CUW', latitude: 12.1176488, longitude: -68.9309263 },
      { id: 'ABW', latitude: 12.5167, longitude: -70.0167 },
      { id: 'CHI', latitude: 49.2123066, longitude: -2.1256 },
    ];
    const layout = layoutMarkerPositions(sample, 2);
    expect(minPixelGap(layout, 2)).toBeGreaterThanOrEqual(MARKER_MIN_GAP - 0.01);
    const sxm = layout.find((position) => position.id === 'SXM');
    expect(sxm.displaced).toBe(true);
    expect(sxm.anchorLatitude).toBeCloseTo(18.0423736, 5);
    expect(sxm.anchorLongitude).toBeCloseTo(-63.0549948, 5);
    expect(sxm.latitude).not.toBeCloseTo(18.0423736, 2);
    expect(layout.find((position) => position.id === 'CHI').displaced).toBe(false);
    // Input order must not change the layout.
    expect(layoutMarkerPositions(sample.slice().reverse(), 2)).toEqual(layout);
    // At street-level zoom the same markers no longer collide.
    const near = layoutMarkerPositions(sample, 7);
    expect(near.every((position) => !position.displaced)).toBe(true);
  });

  it('keeps every real microstate marker individually hoverable at low zoom', () => {
    // The microstate set grows as the World Bank scores more small
    // states (38 in 2025 data, 39 after the next refresh); the
    // invariant is the count floor plus the layout checks below.
    expect(markers.length).toBeGreaterThanOrEqual(38);
    for (const zoom of [2, 3, 4, 5]) {
      const layout = layoutMarkerPositions(markers, zoom);
      expect(layout).toHaveLength(markers.length);
      expect(minPixelGap(layout, zoom)).toBeGreaterThanOrEqual(MARKER_MIN_GAP - 0.01);
    }
    const world = layoutMarkerPositions(markers, 2);
    for (const id of ['SXM', 'KNA', 'CUW', 'ABW', 'CHI']) {
      const position = world.find((entry) => entry.id === id);
      expect(position, `missing marker layout for ${id}`).toBeTruthy();
      if (id !== 'CHI') expect(position.displaced).toBe(true);
    }
    const zoomed = layoutMarkerPositions(markers, 6);
    expect(zoomed.every((position) => !position.displaced)).toBe(true);
  });
});
