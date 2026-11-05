/* Page UI: top bar, board and tooltip. */
import {
  RAMP, countryLaunch, zoneLaunch, viewerZone,
  formatTime, formatReleaseDate, formatOffset, formatGap, formatGapShort
} from "./launch.js";

const CONFIG = window.GTA6;

const wrap = document.getElementById("map-wrap");
const tooltip = document.getElementById("tooltip");
const tapHint = document.getElementById("tap-hint");

export function renderHud() {
  const you = zoneLaunch(viewerZone);
  document.getElementById("release-date").textContent = formatReleaseDate();
  document.getElementById("reference-country").textContent = CONFIG.referenceName;
  document.getElementById("your-gap").textContent = formatGap(you.behind);
  document.getElementById("your-gap-label").textContent = `You · ${formatOffset(you.offset)}`;
  document.querySelector(".legend-bar").style.background = `linear-gradient(90deg, ${RAMP.join(", ")})`;
  tapHint.textContent = `${matchMedia("(hover: hover)").matches ? "Hover over" : "Tap"} a country to see its launch time`;
}

export function renderBoard() {
  const rows = CONFIG.boardZones
    .map((zone) => ({ ...zone, launch: zoneLaunch(zone.tz) }))
    .sort((a, b) => a.launch.instant - b.launch.instant);

  const body = document.getElementById("board-rows");
  for (const { tag, city, launch } of rows) {
    const row = body.insertRow();
    const zoneCell = row.insertCell();
    const tagEl = zoneCell.appendChild(document.createElement("strong"));
    tagEl.textContent = tag;
    zoneCell.append(` ${city}`);
    row.insertCell().textContent = formatTime(launch.instant);
    row.insertCell().textContent = launch.behind === 0 ? "First" : `+${formatGapShort(launch.behind)}`;
  }
}

function renderTooltip(launch) {
  const { name, zones } = launch;
  tooltip.replaceChildren();

  const title = tooltip.appendChild(document.createElement("div"));
  title.className = "tt-name";
  title.textContent = name;

  const addRow = (key, value) => {
    const row = tooltip.appendChild(document.createElement("div"));
    row.className = "tt-row";
    row.appendChild(document.createElement("span")).textContent = key;
    row.appendChild(document.createElement("strong")).textContent = value;
  };

  let gapText;
  if (zones.length === 1) {
    const [zone] = zones;
    addRow("Launches", `${formatTime(zone.instant, zone.tz)} (${formatOffset(zone.offset)})`);
    addRow("Your time", formatTime(zone.instant));
    gapText = name === CONFIG.referenceName ? "First to play" : formatGap(zone.behind);
  } else {
    const first = zones[0];
    const last = zones[zones.length - 1];
    addRow("Launches", `${formatTime(first.instant, first.tz)} in each zone`);
    addRow("Zone", "Your time");
    tooltip.lastChild.classList.add("tt-head");
    for (const zone of zones) {
      addRow(`${zone.label} (${formatOffset(zone.offset)})`, formatTime(zone.instant));
    }
    const earliest = formatGapShort(first.behind) + (first.behind < 0 ? " ahead" : "");
    gapText = `${earliest} to ${formatGapShort(last.behind)} behind ${CONFIG.referenceName}`;
  }

  const gap = tooltip.appendChild(document.createElement("div"));
  gap.className = "tt-gap";
  gap.textContent = gapText;
}

let shownCountry = null;
let tipWidth = 0;
let tipHeight = 0;

// Shows a country's tooltip at (x, y), or hides it when name is null.
// Sizes are only measured when the content changes, so following the cursor forces no layout.
export function showCountry(name, x, y) {
  if (!name) {
    if (shownCountry) tooltip.hidden = true;
    shownCountry = null;
    return;
  }
  if (name !== shownCountry) {
    shownCountry = name;
    tapHint.classList.add("done"); // the visitor has found how it works
    renderTooltip(countryLaunch(name));
    tooltip.hidden = false;
    tipWidth = tooltip.offsetWidth;
    tipHeight = tooltip.offsetHeight;
  }
  const margin = 10;
  const left = Math.min(Math.max(x - tipWidth / 2, margin), wrap.clientWidth - tipWidth - margin);
  const top = y - tipHeight - 18 >= margin ? y - tipHeight - 18 : Math.min(y + 22, wrap.clientHeight - tipHeight - margin);
  tooltip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}
