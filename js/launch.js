/* Launch-time maths. Every value is derived from IANA zones via Intl.
 * No DOM access, so this also runs inside the globe's worker.
 */
const CONFIG = window.GTA6;

export const viewerZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

// Colours run from the first countries to play to the last.
export const RAMP = ["#ffb65c", "#ff8a65", "#ee5f8f", "#8e5aa8"];
const RAMP_SPAN_MINUTES = 20 * 60;

const offsetFormatters = new Map();

// UTC offset in minutes for a zone at a given instant.
function offsetMinutes(tz, instant) {
  if (!offsetFormatters.has(tz)) {
    offsetFormatters.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }));
  }
  const label = offsetFormatters.get(tz)
    .formatToParts(instant)
    .find((p) => p.type === "timeZoneName").value;
  const m = label.match(/GMT([+\-−])(\d{1,2})(?::?(\d{2}))?/);
  if (!m) return 0; // plain "GMT" means UTC+0
  const sign = m[1] === "+" ? 1 : -1;
  return sign * (Number(m[2]) * 60 + Number(m[3] || 0));
}

// The UTC instant when it becomes 00:00 on release day in a zone.
function midnightInstant(tz) {
  const wall = Date.parse(`${CONFIG.releaseDate}T00:00:00Z`);
  const guess = wall - offsetMinutes(tz, wall) * 60000;
  return wall - offsetMinutes(tz, guess) * 60000;
}

const referenceInstant = midnightInstant(CONFIG.referenceZone);

export function zoneLaunch(tz, label) {
  const instant = midnightInstant(tz);
  return {
    label,
    tz,
    instant,
    offset: offsetMinutes(tz, instant),
    behind: (instant - referenceInstant) / 60000 // minutes; negative means ahead
  };
}

const countryCache = new Map();

// Launch data for a map country, or null if it has no zone entry.
export function countryLaunch(name) {
  if (countryCache.has(name)) return countryCache.get(name);
  const entry = CONFIG.countries[name];
  let launch = null;
  if (entry) {
    const pairs = typeof entry === "string" ? [[null, entry]] : entry;
    const zones = pairs.map(([label, tz]) => zoneLaunch(tz, label));
    launch = { name, primary: zones[0], zones: [...zones].sort((a, b) => a.instant - b.instant) };
  }
  countryCache.set(name, launch);
  return launch;
}

// 0 for the first region to play, rising to 1 at the end of the colour ramp.
function launchProgress(launch) {
  return Math.min(Math.max(launch.primary.behind / RAMP_SPAN_MINUTES, 0), 1);
}

export function launchColor(launch) {
  const position = launchProgress(launch) * (RAMP.length - 1);
  const index = Math.min(Math.floor(position), RAMP.length - 2);
  const mix = position - index;
  const channel = (start) => {
    const a = parseInt(RAMP[index].slice(start, start + 2), 16);
    const b = parseInt(RAMP[index + 1].slice(start, start + 2), 16);
    return Math.round(a + (b - a) * mix).toString(16).padStart(2, "0");
  };
  return `#${channel(1)}${channel(3)}${channel(5)}`;
}

const formatters = new Map();

// Date and time of an instant on a zone's clock. No zone means the viewer's clock.
export function formatTime(instant, tz) {
  const key = tz || "viewer";
  if (!formatters.has(key)) {
    formatters.set(key, new Intl.DateTimeFormat(undefined, {
      timeZone: tz,
      weekday: "short", month: "short", day: "numeric",
      hour: "numeric", minute: "2-digit"
    }));
  }
  return formatters.get(key).format(instant);
}

export function formatReleaseDate() {
  return new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC", month: "long", day: "numeric", year: "numeric"
  }).format(Date.parse(`${CONFIG.releaseDate}T00:00:00Z`));
}

export function formatOffset(minutes) {
  const abs = Math.abs(minutes);
  const mins = abs % 60;
  return `UTC${minutes < 0 ? "−" : "+"}${Math.floor(abs / 60)}${mins ? `:${String(mins).padStart(2, "0")}` : ""}`;
}

export function formatGapShort(minutes) {
  const abs = Math.abs(minutes);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  return [hours && `${hours}h`, mins && `${mins}m`].filter(Boolean).join(" ") || "0h";
}

// "18 hours behind New Zealand", "1 hour ahead of New Zealand" and so on.
export function formatGap(minutes) {
  if (minutes === 0) return "Same moment as " + CONFIG.referenceName;
  const abs = Math.abs(minutes);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  const parts = [];
  if (hours) parts.push(`${hours} ${hours === 1 ? "hour" : "hours"}`);
  if (mins) parts.push(`${mins} min`);
  return `${parts.join(" ")} ${minutes < 0 ? "ahead of" : "behind"} ${CONFIG.referenceName}`;
}
