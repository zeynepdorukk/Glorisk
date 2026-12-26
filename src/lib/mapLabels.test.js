import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  HYDRO_LABELS,
  countryLabelBox,
  labelAnchorsFromGeometry,
  layoutCountryLabels,
  layoutHydroLabels,
  visibleLabelBounds,
} from './mapLabels.js';
import { projectToPixel, unprojectFromPixel } from './mapData.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const geometry = JSON.parse(fs.readFileSync(path.join(root, 'public/data/world.geo.json'), 'utf8'));
const countries = JSON.parse(fs.readFileSync(path.join(root, 'public/data/countries.json'), 'utf8')).countries;
const anchors = labelAnchorsFromGeometry(geometry);

function overlaps(a, b) {
  return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
}

describe('mapLabels', () => {
  it('places every polygon label in its country, not on an overseas territory', () => {
    expect(anchors.size).toBe(new Set(geometry.features.map((feature) => feature.id)).size);
    const turkiye = anchors.get('TUR');
    expect(turkiye.latitude).toBeGreaterThan(38);
    expect(turkiye.latitude).toBeLessThan(41);
    expect(turkiye.longitude).toBeGreaterThan(32);
    expect(turkiye.longitude).toBeLessThan(42);
    const france = anchors.get('FRA');
    expect(france.latitude).toBeGreaterThan(44);
    expect(france.latitude).toBeLessThan(49);
    expect(france.longitude).toBeGreaterThan(-3);
    expect(france.longitude).toBeLessThan(6);
    const usa = anchors.get('USA');
    expect(usa.latitude).toBeGreaterThan(35);
    expect(usa.latitude).toBeLessThan(44);
    expect(usa.longitude).toBeGreaterThan(-108);
    expect(usa.longitude).toBeLessThan(-90);
  });

  it('never lets accepted labels overlap and shows more labels as the map zooms in', () => {
    const entries = [...anchors.entries()].map(([id, anchor]) => ({
      id,
      label: id.repeat(2),
      latitude: anchor.latitude,
      longitude: anchor.longitude,
      area: anchor.area,
    }));
    const counts = [];
    for (const zoom of [2, 3, 4, 5, 6]) {
      const placed = layoutCountryLabels(entries, zoom);
      counts.push(placed.length);
      for (let i = 0; i < placed.length; i += 1) {
        for (let j = i + 1; j < placed.length; j += 1) {
          expect(overlaps(placed[i], placed[j]), `overlap at zoom ${zoom}: ${placed[i].id}/${placed[j].id}`).toBe(false);
        }
      }
      expect(placed.some((entry) => entry.id === 'TUR')).toBe(true);
    }
    expect(counts[0]).toBeGreaterThan(5);
    expect(counts[2]).toBeGreaterThan(counts[0]);
    expect(counts[4]).toBeGreaterThan(counts[2]);
  });

  it('always includes the selected country and keeps microstates back until zoom 5', () => {
    const entries = [
      { id: 'RUS', label: 'Rusya', latitude: 60, longitude: 90, area: 100 },
      { id: 'CUW', label: 'Curaçao', latitude: 12.1, longitude: -68.93, area: 0 },
      { id: 'SXM', label: 'Sint Maarten', latitude: 18.04, longitude: -63.05, area: 0 },
      { id: 'TUR', label: 'Türkiye', latitude: 39, longitude: 35, area: 50 },
    ];
    const world = layoutCountryLabels(entries, 2);
    expect(world.map((entry) => entry.id)).not.toContain('CUW');
    expect(world.some((entry) => entry.id === 'RUS')).toBe(true);
    const selected = layoutCountryLabels(entries, 2, { selectedId: 'CUW' });
    expect(selected[0]).toMatchObject({ id: 'CUW', selected: true });
    expect(selected.map((entry) => entry.id)).toContain('CUW');
    const regional = layoutCountryLabels(entries, 5);
    expect(regional.map((entry) => entry.id)).toEqual(expect.arrayContaining(['CUW', 'SXM', 'TUR']));
  });

  it('drops labels that would be clipped at the viewport edge unless selected', () => {
    const entries = [
      { id: 'USA', label: 'Amerika Birleşik Devletleri', latitude: 39, longitude: -98, area: 100 },
      { id: 'TUR', label: 'Türkiye', latitude: 39, longitude: 35, area: 50 },
    ];
    // Narrow viewport around Turkey in projected pixels at zoom 2 (world 1024).
    const center = projectToPixel(39, 35, 2);
    const bounds = { minX: center.x - 80, minY: center.y - 60, maxX: center.x + 80, maxY: center.y + 60 };
    const placed = layoutCountryLabels(entries, 2, { bounds });
    expect(placed.map((entry) => entry.id)).toEqual(['TUR']);
    expect(layoutCountryLabels(entries, 2, { bounds, selectedId: 'USA' })[0]).toMatchObject({ id: 'USA', selected: true });
  });

  it('documents Turkish seas with plausible open-water coordinates', () => {
    const byId = new Map(HYDRO_LABELS.map((entry) => [entry.id, entry]));
    const required = ['Karadeniz', 'Akdeniz', 'Ege Denizi', 'Hazar Denizi'];
    for (const label of required) {
      expect(HYDRO_LABELS.some((entry) => entry.label === label), `missing ${label}`).toBe(true);
    }
    const inBox = (id, minLat, maxLat, minLon, maxLon) => {
      const entry = byId.get(id);
      expect(entry).toBeTruthy();
      expect(entry.latitude).toBeGreaterThanOrEqual(minLat);
      expect(entry.latitude).toBeLessThanOrEqual(maxLat);
      expect(entry.longitude).toBeGreaterThanOrEqual(minLon);
      expect(entry.longitude).toBeLessThanOrEqual(maxLon);
    };
    inBox('black-sea', 41, 46, 28, 42);
    inBox('mediterranean', 30, 38, 10, 30);
    inBox('aegean', 35.5, 41, 22, 28);
    inBox('caspian', 37, 47, 47, 55);
    for (const entry of HYDRO_LABELS) expect(['ocean', 'sea']).toContain(entry.kind);
  });

  it('places Turkish hydro labels without overlapping each other or occupied country labels', () => {
    for (const zoom of [2, 3, 4, 5]) {
      const placed = layoutHydroLabels(HYDRO_LABELS, zoom);
      expect(placed.length).toBeGreaterThanOrEqual(4);
      for (let i = 0; i < placed.length; i += 1) {
        for (let j = i + 1; j < placed.length; j += 1) {
          expect(overlaps(placed[i], placed[j]), `water overlap ${placed[i].label}/${placed[j].label}`).toBe(false);
        }
      }
    }
    // Zoom 4 has room for the four core Turkish seas.
    const world = layoutHydroLabels(HYDRO_LABELS, 4);
    expect(world.map((entry) => entry.label)).toEqual(
      expect.arrayContaining(['Karadeniz', 'Akdeniz', 'Ege Denizi', 'Hazar Denizi']),
    );
    // An occupied country box blocks any water label that would collide with it.
    const blackSea = layoutHydroLabels(HYDRO_LABELS, 4).find((entry) => entry.id === 'black-sea');
    const blocked = layoutHydroLabels(HYDRO_LABELS, 4, {
      occupied: [{ left: blackSea.left - 1, right: blackSea.right + 1, top: blackSea.top - 1, bottom: blackSea.bottom + 1 }],
    });
    expect(blocked.map((entry) => entry.id)).not.toContain('black-sea');
    for (const entry of blocked) {
      expect(entry.right <= blackSea.left - 1 || entry.left >= blackSea.right + 1 || entry.bottom <= blackSea.top - 1 || entry.top >= blackSea.bottom + 1).toBe(true);
    }
  });

  it('culls hydro labels to the viewport and reveals smaller seas with zoom', () => {
    const center = projectToPixel(39, 35, 4);
    const bounds = { minX: center.x - 350, minY: center.y - 425, maxX: center.x + 350, maxY: center.y + 425 };
    const visible = layoutHydroLabels(HYDRO_LABELS, 4, { bounds });
    const labels = visible.map((entry) => entry.label);
    expect(labels).toEqual(expect.arrayContaining(['Karadeniz', 'Akdeniz', 'Ege Denizi', 'Hazar Denizi']));
    expect(labels).not.toContain('Büyük Okyanus');
    expect(labels).not.toContain('Hint Okyanusu');
    for (const entry of visible) {
      expect(entry.left).toBeGreaterThanOrEqual(bounds.minX + 2);
      expect(entry.right).toBeLessThanOrEqual(bounds.maxX - 2);
    }
    // Marmara is reserved for closer zoom levels.
    expect(layoutHydroLabels(HYDRO_LABELS, 3).map((entry) => entry.id)).not.toContain('sea-of-marmara');
    expect(layoutHydroLabels(HYDRO_LABELS, 4).map((entry) => entry.id)).toContain('sea-of-marmara');
  });

  it('reserves compact Turkish seas on narrow world views before lower-priority countries', () => {
    // 390×796 mobile map centred on [25, 10] at zoom 2.
    const center = projectToPixel(25, 10, 2);
    const bounds = { minX: center.x - 195, minY: center.y - 398, maxX: center.x + 195, maxY: center.y + 398 };
    const core = HYDRO_LABELS.filter((entry) => entry.compactCore);
    const compactCore = layoutHydroLabels(core, 2, { bounds, compact: true });
    expect(compactCore.map((entry) => entry.label)).toEqual(['Karadeniz', 'Akdeniz', 'Ege']);
    for (let i = 0; i < compactCore.length; i += 1) {
      expect(compactCore[i].right).toBeLessThanOrEqual(bounds.maxX - 2);
      expect(compactCore[i].left).toBeGreaterThanOrEqual(bounds.minX + 2);
      for (let j = i + 1; j < compactCore.length; j += 1) {
        expect(overlaps(compactCore[i], compactCore[j]), `${compactCore[i].label}/${compactCore[j].label}`).toBe(false);
      }
    }
    // Non-compact world view keeps Ege Denizi back until zoom 3 and uses the full name there.
    expect(layoutHydroLabels(core, 2, { bounds }).map((entry) => entry.id)).not.toContain('aegean');
    expect(layoutHydroLabels(core, 3, { compact: true }).find((entry) => entry.id === 'aegean')?.label).toBe('Ege Denizi');

    // A selected country is protected: its box is passed as occupied to the
    // hydro pass, and the country layout keeps it while avoiding reserved seas.
    const countries = [
      { id: 'TUR', label: 'Türkiye', latitude: 39, longitude: 35, area: 50 },
      { id: 'RUS', label: 'Rusya', latitude: 60, longitude: 95, area: 100 },
      { id: 'DZA', label: 'Cezayir', latitude: 28, longitude: 2, area: 80 },
    ];
    const selectedBox = countryLabelBox(countries[0], 2);
    const protectedCore = layoutHydroLabels(core, 2, { bounds, compact: true, occupied: [selectedBox] });
    for (const water of protectedCore) expect(overlaps(water, selectedBox)).toBe(false);
    const placedCountries = layoutCountryLabels(countries, 2, {
      bounds,
      occupied: protectedCore,
      selectedId: 'TUR',
    });
    expect(placedCountries[0]).toMatchObject({ id: 'TUR', selected: true });
    for (const country of placedCountries) {
      for (const water of protectedCore) expect(overlaps(country, water)).toBe(false);
    }
    const unselected = layoutCountryLabels(countries, 2, { bounds, occupied: compactCore });
    for (const country of unselected) {
      for (const water of compactCore) expect(overlaps(country, water)).toBe(false);
    }
  });

  it('clamps label bounds above the mobile sheet and drops labels hidden behind it', () => {
    const full = { minX: 0, minY: 0, maxX: 390, maxY: 796 };
    expect(visibleLabelBounds(full, 0)).toBe(full);
    expect(visibleLabelBounds(full, 573)).toEqual({ minX: 0, minY: 0, maxX: 390, maxY: 223 });

    const center = projectToPixel(25, 10, 2);
    const bounds = { minX: center.x - 195, minY: center.y - 398, maxX: center.x + 195, maxY: center.y + 398 };
    const visible = visibleLabelBounds(bounds, 573);
    const north = unprojectFromPixel(center.x, bounds.minY + 80, 2);
    const south = unprojectFromPixel(center.x, bounds.maxY - 80, 2);
    const entries = [
      { id: 'N', label: 'Kuzey', latitude: north.latitude, longitude: north.longitude, area: 10 },
      { id: 'S', label: 'Güney', latitude: south.latitude, longitude: south.longitude, area: 10 },
    ];
    const hidden = layoutCountryLabels(entries, 2, { bounds: visible });
    expect(hidden.map((entry) => entry.id)).toEqual(['N']);
    for (const entry of hidden) expect(entry.bottom).toBeLessThanOrEqual(visible.maxY - 2);
    // Selected country is still kept even when its box would sit behind the sheet.
    const selected = layoutCountryLabels(entries, 2, { bounds: visible, selectedId: 'S' });
    expect(selected[0]).toMatchObject({ id: 'S', selected: true });
    // Water labels obey the same clamped bounds.
    const waters = layoutHydroLabels(
      [{ id: 'north-sea', label: 'Kuzey Denizi', latitude: north.latitude, longitude: north.longitude, kind: 'sea', minZoom: 2 }],
      2,
      { bounds: visible },
    );
    expect(waters).toHaveLength(1);
    expect(waters[0].bottom).toBeLessThanOrEqual(visible.maxY - 2);
  });

  it('falls back cleanly when anchors are missing or malformed', () => {
    expect(labelAnchorsFromGeometry(null).size).toBe(0);
    expect(layoutCountryLabels([{ id: 'X', label: 'X', latitude: null, longitude: 1, area: 1 }], 2)).toEqual([]);
    // Real dataset sanity: every loaded country either anchors to a
    // polygon or falls back to its coordinates. The total grows as
    // the dataset refreshes, so compare against the loaded set.
    const located = countries.filter((country) => anchors.has(country.id) || Number.isFinite(country.latitude));
    expect(located).toHaveLength(countries.length);
  });
});
