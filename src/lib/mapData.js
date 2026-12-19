/**
 * Pure helpers shared by the map renderer, the ETL verifier and unit tests.
 * Keeping them outside the Leaflet component makes map coverage and marker
 * decluttering checkable without a browser.
 */

/** Minimum centre-to-centre gap in screen pixels between microstate markers. */
export const MARKER_MIN_GAP = 14;

/** True when a country has usable coordinates; World Bank's 0,0 placeholder is not a location. */
export function hasCoordinates(country) {
  if (!country) return false;
  const { latitude, longitude } = country;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  if (latitude === 0 && longitude === 0) return false;
  return latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180;
}

/**
 * True when a marker's centre sits inside the current map pixel bounds minus
 * a small margin. `bottomInset` excludes the strip covered by the mobile
 * detail sheet so hidden markers leave the tab order too.
 */
export function isMarkerInViewport(marker, bounds, zoom, { margin = 4, bottomInset = 0 } = {}) {
  if (!marker || !bounds) return false;
  const { x, y } = projectToPixel(marker.latitude, marker.longitude, zoom);
  const maxY = bounds.maxY - (bottomInset > 0 ? bottomInset : 0);
  return (
    x >= bounds.minX + margin &&
    x <= bounds.maxX - margin &&
    y >= bounds.minY + margin &&
    y <= maxY - margin
  );
}

/** Shared tab-order rule for selectable map features (polygons and markers). */
export function isFeatureTabbable({
  inViewport = false,
  selected = false,
  focused = false,
  moving = false,
  layoutPending = false,
} = {}) {
  if (selected && focused) return true;
  if (moving || layoutPending) return false;
  return Boolean(inViewport);
}

/**
 * True when a geographic feature's bounding box intersects the current map
 * pixel bounds minus an optional margin and the mobile detail sheet inset.
 * Large polygons that only partially enter the viewport still count as visible.
 */
export function isPolygonInViewport(
  geographicBounds,
  bounds,
  zoom,
  { margin = 0, bottomInset = 0 } = {},
) {
  if (!geographicBounds || !bounds) return false;
  const { north, south, west, east } = geographicBounds;
  if (![north, south, west, east].every(Number.isFinite)) return false;
  const nw = projectToPixel(north, west, zoom);
  const se = projectToPixel(south, east, zoom);
  const minX = Math.min(nw.x, se.x);
  const maxX = Math.max(nw.x, se.x);
  const minY = Math.min(nw.y, se.y);
  const maxY = Math.max(nw.y, se.y);
  const viewMaxY = bounds.maxY - (bottomInset > 0 ? bottomInset : 0);
  return (
    maxX >= bounds.minX + margin &&
    minX <= bounds.maxX - margin &&
    maxY >= bounds.minY + margin &&
    minY <= viewMaxY - margin
  );
}

/**
 * Intersection check for rendered SVG path client rects (dimensions + map
 * container rect, optionally above the mobile detail sheet inset). Zero-size
 * paths are treated as not visible.
 */
export function isClientRectInViewport(rect, viewport, { margin = 0, bottomInset = 0 } = {}) {
  if (!rect || !viewport) return false;
  if (!(rect.width > 0) || !(rect.height > 0)) return false;
  const viewBottom = viewport.bottom - (bottomInset > 0 ? bottomInset : 0);
  return (
    rect.right >= viewport.left + margin &&
    rect.left <= viewport.right - margin &&
    rect.bottom >= viewport.top + margin &&
    rect.top <= viewBottom - margin
  );
}

/**
 * Whether a microstate marker belongs in the keyboard tab order. In-viewport
 * markers always do at rest. An offscreen marker only stays tabbable while it
 * is both selected and currently holds keyboard focus, which covers the
 * fly-to and mobile sheet transition without hiding a focused element from
 * assistive tech. While the map is animating or being dragged, other markers
 * are transitional and leave the tab order until the final viewport settles.
 */
export function isMarkerTabbable(
  marker,
  bounds,
  zoom,
  {
    margin = 4,
    bottomInset = 0,
    selected = false,
    focused = false,
    moving = false,
    layoutPending = false,
  } = {},
) {
  return isFeatureTabbable({
    inViewport: isMarkerInViewport(marker, bounds, zoom, { margin, bottomInset }),
    selected,
    focused,
    moving,
    layoutPending,
  });
}

/** Countries not drawn as polygons that can still be placed from coordinates. */
export function missingPolygonMarkers(countries, polygonIds) {
  return countries.filter(
    (country) => country && hasCoordinates(country) && !polygonIds.has(country.id),
  );
}

/** Escapes text inserted into Leaflet's HTML tooltips. */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

/**
 * Web Mercator pixel position at an integer zoom, matching Leaflet's
 * EPSG:3857 world size (256 * 2^zoom). Only relative positions matter for
 * collision layout.
 */
export function projectToPixel(latitude, longitude, zoom) {
  const world = 256 * 2 ** zoom;
  const x = ((longitude + 180) / 360) * world;
  const sin = Math.max(-0.999999, Math.min(0.999999, Math.sin((latitude * Math.PI) / 180)));
  const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world;
  return { x, y };
}

export function unprojectFromPixel(x, y, zoom) {
  const world = 256 * 2 ** zoom;
  const n = Math.PI - (2 * Math.PI * y) / world;
  const latitude = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  const longitude = (x / world) * 360 - 180;
  return { latitude, longitude };
}

/**
 * Collision-aware marker layout. Starts from true projected positions and
 * relaxes any pair closer than `minGap` pixels apart, pushing equally in both
 * directions. Markers that collide at low zoom (Caribbean, European
 * microstates, Hong Kong/Macao) fan out just enough to be individually
 * hoverable and clickable; as the map zooms in they glide back to their exact
 * coordinates. `anchorLatitude`/`anchorLongitude` keep the true location for
 * the leader line, and `latitude`/`longitude` are the display position.
 */
export function layoutMarkerPositions(markers, zoom, { minGap = MARKER_MIN_GAP } = {}) {
  const sorted = markers
    .filter(hasCoordinates)
    .slice()
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));

  const points = sorted.map((country) => {
    const { x, y } = projectToPixel(country.latitude, country.longitude, zoom);
    return { country, x, y, originX: x, originY: y };
  });

  for (let iteration = 0; iteration < 300; iteration += 1) {
    let worst = 0;
    for (let i = 0; i < points.length; i += 1) {
      for (let j = i + 1; j < points.length; j += 1) {
        const dx = points[j].x - points[i].x;
        const dy = points[j].y - points[i].y;
        const distance = Math.hypot(dx, dy);
        if (distance >= minGap) continue;
        let ux;
        let uy;
        if (distance < 1e-6) {
          const angle = (((i * 47 + j * 29) % 360) * Math.PI) / 180;
          ux = Math.cos(angle);
          uy = Math.sin(angle);
        } else {
          ux = dx / distance;
          uy = dy / distance;
        }
        const overlap = minGap - distance;
        const push = overlap * 0.55;
        points[i].x -= ux * push;
        points[i].y -= uy * push;
        points[j].x += ux * push;
        points[j].y += uy * push;
        if (overlap > worst) worst = overlap;
      }
    }
    if (worst < 0.0001) break;
  }

  return points.map(({ country, x, y, originX, originY }) => {
    const anchor = unprojectFromPixel(originX, originY, zoom);
    const display = unprojectFromPixel(x, y, zoom);
    return {
      id: country.id,
      latitude: display.latitude,
      longitude: display.longitude,
      anchorLatitude: anchor.latitude,
      anchorLongitude: anchor.longitude,
      displaced: Math.hypot(x - originX, y - originY) > 0.5,
    };
  });
}

/**
 * Shared tooltip text: country name on the first line, then score, rank and
 * band on the second. Used directly by React tooltips and escaped into
 * Leaflet's HTML tooltips for polygons.
 */
export function mapTooltipText(country, feature, { countryName, bandLabel, noData }) {
  const name = country ? countryName(country) : feature?.properties?.name ?? '';
  if (!country || country.score === null || country.score === undefined) {
    return { name, meta: noData };
  }
  const parts = [`${Math.round(country.score)}/100`];
  if (country.rank) parts.push(`#${country.rank}`);
  if (country.band) parts.push(bandLabel(country.band));
  return { name, meta: parts.join(' · ') };
}

export function mapTooltipHtml(country, feature, options) {
  const { name, meta } = mapTooltipText(country, feature, options);
  return `<strong>${escapeHtml(name)}</strong><span>${escapeHtml(meta)}</span>`;
}
