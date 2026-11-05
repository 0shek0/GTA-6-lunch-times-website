# GTA VI Launch Globe

A 3D spherical globe, built for speed, that shows when *Grand Theft Auto VI* unlocks in
each country and how far behind the first players in New Zealand everyone else is.

The game is assumed to unlock at **00:00 local time on November 19, 2026** in every
region, and countries are coloured by launch order.

- **Hover** (or tap on a phone) a country for its launch time, the same moment on your
  clock, and the gap behind New Zealand. Multi-zone countries list every zone.
- **Drag** to spin, and **scroll or pinch** to zoom toward the cursor.
- **Search** (top bar) for a country, and the globe turns to it and shows its launch time.
- **Global launch times** (bottom right) lists PST, EST, GMT, JST and more on your clock.
  Rows are set by `boardZones` in `js/timezones.js`.

## Run it

There is no build step, but it must be served over HTTP because it uses ES modules:

```bash
python -m http.server 4178
```

Then open <http://localhost:4178/>. The libraries and map data load from a CDN, so you
need a network connection. This simple server lets browsers cache scripts, so if an edit
doesn't show up, hard refresh with `Ctrl+F5`.

The logo beside the title loads from `assets/gta6-logo.svg`. If that file is missing, the
logo is simply left out.

## Publish

The site is hosted on Vercel at <https://gta6-launch-globe.vercel.app> and connected to
this GitHub repository, so every push to `main` goes live by itself:

```bash
git add -A
git commit -m "Describe the change"
git push
```

`.vercelignore` keeps this README and `.claude` off the site.

## Project layout

| File | Role |
| --- | --- |
| `js/timezones.js` | **Edit this:** release date, reference region, board rows, country zones |
| `js/launch.js` | Launch-time maths, colours and date formatting (no DOM, also runs in the worker) |
| `js/ui.js` | Top bar, board and tooltip |
| `js/search.js` | Country search bar and its alternative names |
| `css/styles.css` | Styling |
| `index.html`, `js/globe-main.js` | The page and its startup |
| `js/globe.js` | Globe renderer, camera, input and picking |
| `js/globe-worker.js` | Fetches the map and builds the globe's textures off the main thread |

## How the globe stays fast

- **One draw call, no geometry.** A fragment shader calculates the sphere per pixel, so
  there are no triangles to manage and it is perfectly round at any zoom.
- **No 3D library.** It uses WebGL2 directly, which keeps the download small.
- **Startup work runs in a worker.** The globe can be dragged from its first frame while
  countries are drawn in the background, then fade in. A low-resolution texture arrives
  first and a sharper one replaces it during a pause in input.
- **Picking is one array lookup.** A ray-sphere test finds the point under the cursor and
  a country lookup table returns the answer, with no GPU readback.
- **Idle redraws are capped.** The water keeps moving when nothing else is, at 30fps rather
  than the full frame rate. Water pixels add four texture lookups, and land skips them.
- **It adapts to slow devices.** If moving frames run slow, render resolution drops
  rather than the frame rate.
- **No blur behind the panels.** `backdrop-filter` is expensive over a moving canvas.

## Motion and the reduce-motion setting

When a visitor's system asks for reduced motion (on Windows, "Animation effects" being off),
the globe stops ambient movement: rippling water, idle spin and cursor swivel. Motion the
visitor triggers, such as the menu glide, zoom and flicks, still animates. To preview the
moving water, turn that system setting on and reload.

## How the times work

No UTC offsets are stored. Each country maps to one or more IANA zones (such as
`Pacific/Auckland`) and `Intl.DateTimeFormat` supplies the offset for the release date,
so daylight saving is handled automatically. Changing `releaseDate` is enough to move
every time on the site.

## Known limits

- **Multi-zone countries are one colour.** The dataset has country shapes only, so the
  USA is coloured by its primary zone (Eastern). The tooltip still lists every zone.
  Colouring by zone would need time zone boundary polygons.
- **Coastal points can miss.** The map data is at 1:50m scale, so a point right on a coast
  can land in the sea. Zoom stops at 8× because coastlines look stepped beyond that. The
  `countries-10m` dataset is sharper but several times larger.
- **Kiribati is ahead of New Zealand.** Kiritimati (UTC+14) reaches midnight an hour
  earlier, and the tooltip says so, although the top bar names New Zealand as first.
  New Zealand's Chatham Islands (UTC+13:45) are also earlier and are not listed.
- **Kiribati and Micronesia are shown with dots.** Their islands are too small to see or
  hover, so each island group or state has a dot much larger than the real land.
- **Tuvalu is missing.** It isn't in the 1:50m map data, so it can't be shown or searched.
- **Disputed territories** follow the dataset's naming and borders.
- **The midnight rollout is an assumption in the data model.** Check it against
  Rockstar's final announcement, because a simultaneous global unlock would need a
  different model.

## Tuning

| What | Where |
| --- | --- |
| Zoom limits, swivel, idle spin, flick decay, menu glide speed | Constants at the top of `js/globe.js` |
| Water colours, depth lines, caustics and glints | `SHALLOW_WATER`, `MID_WATER`, `DEEP_WATER` and `waterAt` in the shader in `js/globe.js` |
| Search glide speed | `FOCUS_RATE` in `js/globe.js` |
| Search zoom, and dots for very small countries | `FOCUS_*`, `ISLAND_MARKERS` and `MARKER_RADIUS_DEGREES` in `js/globe-worker.js` |
| Ripple detail and shallow-water reach | `RIPPLE_*` and `DEPTH_RANGE_DEGREES` in `js/globe-worker.js` |
| Sunset sky, clouds and glow | `SKY_*`, `CLOUD`, `GLOW` and `skyAt` in the shader in `js/globe.js` |
| Lighting | `LIGHT` and `HALF_VECTOR` in the shader in `js/globe.js` |
| Country colours | `RAMP` in `js/launch.js` |
| Border and grid lines | `drawColors` in `js/globe-worker.js` |
| Page colours | CSS variables in `css/styles.css` |

This is an unofficial fan project, not affiliated with Rockstar Games or Take-Two.
