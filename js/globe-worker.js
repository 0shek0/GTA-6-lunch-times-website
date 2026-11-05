/* Does the globe's slow startup work off the main thread, so the page can be
 * dragged from its first frame: fetches the map, draws the colour textures and
 * builds the lookup that turns a point on the globe into a country.
 */
import { geoArea, geoBounds, geoCentroid, geoCircle, geoEquirectangular, geoPath } from "https://cdn.jsdelivr.net/npm/d3-geo@3.1.1/+esm";
import { feature, mesh } from "https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/+esm";

const WORLD_URL = "https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json";
const PREVIEW_WIDTH = 2048;
const ID_WIDTH = 4096;
const DEPTH_WIDTH = 1024;
const DEPTH_RANGE_DEGREES = 14; // distance from a coast at which the sea counts as fully deep
const SMALL_ISLAND_AREA = 0.0012; // steradians, about 50,000 km²
const SMALL_ISLAND_DEGREES = 6;   // small islands only lighten water this deep, avoiding bullseye rings
const RIPPLE_SIZE = 48;
const RIPPLE_WAVES = 32;
const FULL_WIDTH = Number(new URL(self.location.href).searchParams.get("full")) || 4096;

// Dots for countries whose real islands are too small to see or hover, as [longitude, latitude].
const ISLAND_MARKERS = {
  Kiribati: [[173, 1.4], [-171.7, -2.8], [-157.4, 1.9]], // Tarawa, Kanton, Kiritimati
  Micronesia: [[138.1, 9.5], [151.7, 7.4], [158.2, 6.9], [163, 5.3]] // Yap, Chuuk, Pohnpei, Kosrae
};
const MARKER_RADIUS_DEGREES = 0.7;

const FOCUS_FILL = 0.55;     // how much of the globe's radius a searched country spans
const FOCUS_MAX_ZOOM = 6;    // keeps some surroundings in view around small countries

const NO_DATA_COLOR = "#f6efea"; // Antarctica, which has no launch time

// timezones.js and launch.js expect a page's window global.
globalThis.window = globalThis;
await import("./timezones.js");
const { countryLaunch, launchColor } = await import("./launch.js");

function equirectangular(width) {
  return geoEquirectangular().scale(width / (2 * Math.PI)).translate([width / 2, width / 4]);
}

// Draws countries as a transparent-ocean texture.
function drawColors(width, countries, antarctica, borders) {
  const canvas = new OffscreenCanvas(width, width / 2);
  const ctx = canvas.getContext("2d");
  const path = geoPath(equirectangular(width), ctx);
  const texel = width / 4096;

  for (const { geo, color } of countries) {
    ctx.beginPath();
    path(geo);
    ctx.fillStyle = color;
    ctx.fill();
  }
  if (antarctica) {
    ctx.beginPath();
    path(antarctica);
    ctx.fillStyle = NO_DATA_COLOR;
    ctx.fill();
  }

  // Shared borders as one path, which also avoids a false line along the antimeridian.
  ctx.beginPath();
  path(borders);
  ctx.strokeStyle = "rgba(255, 250, 245, 0.85)";
  ctx.lineWidth = texel * 1.1;
  ctx.lineJoin = "round";
  ctx.stroke();

  return canvas.transferToImageBitmap();
}

// Scanline-fills one country into the lookup, with exact ids and no blended edge pixels.
function rasterize(geo, id, ids, width, height, projection) {
  const rings = [];
  let ring = null;
  geoPath(projection, {
    beginPath() {},
    moveTo(x, y) { ring = [[x, y]]; rings.push(ring); },
    lineTo(x, y) { ring.push([x, y]); },
    closePath() {},
    arc() {}
  })(geo);

  const crossings = new Map();
  for (const points of rings) {
    for (let i = 0; i < points.length; i++) {
      const [x0, y0] = points[i];
      const [x1, y1] = points[(i + 1) % points.length];
      if (y0 === y1) continue;
      const firstRow = Math.max(Math.ceil(Math.min(y0, y1) - 0.5), 0);
      const endRow = Math.min(Math.ceil(Math.max(y0, y1) - 0.5), height);
      for (let row = firstRow; row < endRow; row++) {
        const x = x0 + ((row + 0.5 - y0) * (x1 - x0)) / (y1 - y0);
        if (!crossings.has(row)) crossings.set(row, []);
        crossings.get(row).push(x);
      }
    }
  }

  let filled = false;
  for (const [row, xs] of crossings) {
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const start = clampCell(Math.ceil(xs[i] - 0.5), width);
      const end = clampCell(Math.ceil(xs[i + 1] - 0.5), width);
      if (end > start) {
        ids.fill(id, row * width + start, row * width + end);
        filled = true;
      }
    }
  }

  // Microstates smaller than one cell still get a pixel, so they can be found when zoomed in.
  if (!filled && rings.length && rings[0].length) {
    const col = clampCell(Math.floor(rings[0][0][0]), width - 1);
    const row = clampCell(Math.floor(rings[0][0][1]), height - 1);
    ids[row * width + col] = id;
  }
}

function clampCell(value, max) {
  return Math.min(Math.max(value, 0), max);
}

function addIslandMarkers(features) {
  for (const { properties, geometry } of features) {
    for (const center of ISLAND_MARKERS[properties.name] || []) {
      geometry.coordinates.push(geoCircle().center(center).radius(MARKER_RADIUS_DEGREES)().coordinates);
    }
  }
}

// Where the search bar points the camera, and how far it zooms: the main landmass,
// so the USA means the lower 48. Marked countries are framed whole, to show every group.
function focusPlace({ geometry, properties }) {
  let shape = geometry;
  if (geometry.type === "MultiPolygon" && !ISLAND_MARKERS[properties.name]) {
    const polygons = geometry.coordinates.map((coordinates) => ({ type: "Polygon", coordinates }));
    const areas = polygons.map(geoArea);
    shape = polygons[areas.indexOf(Math.max(...areas))];
  }
  const [lon, lat] = geoCentroid(shape);
  const [[west, south], [east, north]] = geoBounds(shape);
  const lonSpan = ((east - west + 360) % 360) * Math.cos((lat * Math.PI) / 180);
  const halfSpan = (Math.max(north - south, lonSpan) / 2) * (Math.PI / 180);
  return {
    lon: (lon * Math.PI) / 180,
    lat: (lat * Math.PI) / 180,
    zoom: Math.min(Math.max(FOCUS_FILL / Math.max(halfSpan, 1e-3), 1), FOCUS_MAX_ZOOM)
  };
}

// A tiling 3D field made of many random waves. RGB holds its slope and A its height.
// Whole-number wave counts make it tile exactly, and lookup tables keep it quick.
function buildRipples(size) {
  const sines = Float32Array.from({ length: size }, (_, i) => Math.sin((2 * Math.PI * i) / size));
  const cosines = Float32Array.from({ length: size }, (_, i) => Math.cos((2 * Math.PI * i) / size));

  const waves = [];
  while (waves.length < RIPPLE_WAVES) {
    const [kx, ky, kz] = [0, 0, 0].map(() => Math.floor(Math.random() * 19) - 9);
    const length = Math.hypot(kx, ky, kz);
    if (length >= 4 && length <= 9) {
      waves.push({ kx, ky, kz, phase: Math.floor(Math.random() * size), amplitude: 1 / length });
    }
  }

  const fields = new Float32Array(size ** 3 * 4);
  let cell = 0;
  for (let z = 0; z < size; z++) {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++, cell += 4) {
        for (const { kx, ky, kz, phase, amplitude } of waves) {
          const index = (((kx * x + ky * y + kz * z + phase) % size) + size) % size;
          const slope = cosines[index] * amplitude;
          fields[cell] += slope * kx;
          fields[cell + 1] += slope * ky;
          fields[cell + 2] += slope * kz;
          fields[cell + 3] += sines[index] * amplitude;
        }
      }
    }
  }

  // Scale slope and height separately to fill the 8-bit range.
  let maxSlope = 0;
  let maxHeight = 0;
  for (let i = 0; i < fields.length; i += 4) {
    maxSlope = Math.max(maxSlope, Math.abs(fields[i]), Math.abs(fields[i + 1]), Math.abs(fields[i + 2]));
    maxHeight = Math.max(maxHeight, Math.abs(fields[i + 3]));
  }
  const values = new Uint8Array(fields.length);
  for (let i = 0; i < fields.length; i++) {
    const max = i % 4 === 3 ? maxHeight : maxSlope;
    values[i] = Math.round((fields[i] / max) * 127.5 + 127.5);
  }
  return values;
}

// Felzenszwalb's distance transform along one line: for each cell, the smallest
// weight * (offset to another cell)^2 + that cell's value.
function distanceAlongLine(input, output, count, weight, sites, bounds) {
  const meet = (a, b) => ((input[a] + weight * a * a) - (input[b] + weight * b * b)) / (2 * weight * (a - b));
  let top = 0;
  sites[0] = 0;
  bounds[0] = -Infinity;
  bounds[1] = Infinity;
  for (let q = 1; q < count; q++) {
    let s = meet(q, sites[top]);
    while (s <= bounds[top]) {
      top--;
      s = meet(q, sites[top]);
    }
    top++;
    sites[top] = q;
    bounds[top] = s;
    bounds[top + 1] = Infinity;
  }
  top = 0;
  for (let q = 0; q < count; q++) {
    while (bounds[top + 1] < q) top++;
    const offset = q - sites[top];
    output[q] = weight * offset * offset + input[sites[top]];
  }
}

// Ocean depth, approximated by true distance to the nearest land, corrected for latitude
// and wrapped across the date line. 0 is at the coast and 255 is fully deep.
function buildDepth(features, width) {
  const height = width / 2;
  const land = new Uint8Array(width * height);
  const projection = equirectangular(width);
  const degreesPerCell = 360 / width;
  const polygons = features.flatMap(({ geometry }) => (geometry.type === "MultiPolygon"
    ? geometry.coordinates.map((coordinates) => ({ type: "Polygon", coordinates }))
    : [geometry]));
  for (const polygon of polygons) {
    const small = geoArea(polygon) < SMALL_ISLAND_AREA;
    rasterize(polygon, small ? 2 : 1, land, width, height, projection);
  }

  const FAR = 1e10;
  const islandStart = (SMALL_ISLAND_DEGREES / degreesPerCell) ** 2;
  const grid = new Float64Array(width * height);
  for (let i = 0; i < grid.length; i++) {
    grid[i] = land[i] === 1 ? 0 : land[i] === 2 ? islandStart : FAR;
  }

  const longest = width * 2;
  const input = new Float64Array(longest);
  const output = new Float64Array(longest);
  const sites = new Int32Array(longest);
  const bounds = new Float64Array(longest + 1);

  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) input[y] = grid[y * width + x];
    distanceAlongLine(input, output, height, 1, sites, bounds);
    for (let y = 0; y < height; y++) grid[y * width + x] = output[y];
  }

  const depth = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const latitude = ((0.5 - (y + 0.5) / height) * Math.PI);
    const squeeze = Math.max(Math.cos(latitude), 0.05);
    // Each row is laid out twice, so distances can reach across the date line.
    for (let i = 0; i < longest; i++) input[i] = grid[y * width + (i % width)];
    distanceAlongLine(input, output, longest, squeeze * squeeze, sites, bounds);
    for (let i = width / 2; i < width * 1.5; i++) {
      const degrees = Math.sqrt(output[i]) * degreesPerCell;
      depth[y * width + (i % width)] = Math.min(255, (degrees / DEPTH_RANGE_DEGREES) * 255);
    }
  }
  return depth;
}

try {
  const world = await (await fetch(WORLD_URL)).json();
  const started = performance.now();
  const features = feature(world, world.objects.countries).features;
  addIslandMarkers(features);
  const borders = mesh(world, world.objects.countries);
  const antarctica = features.find((f) => f.properties.name === "Antarctica");

  const countries = features
    .filter((f) => countryLaunch(f.properties.name))
    .map((geo) => ({ geo, name: geo.properties.name, color: launchColor(countryLaunch(geo.properties.name)) }));

  // Countries come first, because they are what the page is for. Water detail follows.
  const preview = drawColors(PREVIEW_WIDTH, countries, antarctica, borders);
  self.postMessage({ type: "land", bitmap: preview, stage: "preview", ms: performance.now() - started }, [preview]);

  const depth = buildDepth(features, DEPTH_WIDTH);
  const idHeight = ID_WIDTH / 2;
  const ids = new Uint8Array(ID_WIDTH * idHeight);
  const projection = equirectangular(ID_WIDTH);
  countries.forEach(({ geo }, index) => rasterize(geo, index + 1, ids, ID_WIDTH, idHeight, projection));
  self.postMessage(
    {
      type: "ids", ids, width: ID_WIDTH, height: idHeight, names: countries.map((c) => c.name),
      places: countries.map((c) => focusPlace(c.geo)), depth, depthWidth: DEPTH_WIDTH, depthHeight: DEPTH_WIDTH / 2, ms: performance.now() - started
    },
    [ids.buffer, depth.buffer]
  );

  const ripples = buildRipples(RIPPLE_SIZE);
  self.postMessage({ type: "ripples", values: ripples, size: RIPPLE_SIZE, ms: performance.now() - started }, [ripples.buffer]);

  const full = drawColors(FULL_WIDTH, countries, antarctica, borders);
  self.postMessage({ type: "land", bitmap: full, stage: "full", ms: performance.now() - started }, [full]);
} catch (error) {
  console.error(error);
  self.postMessage({ type: "error" });
}
