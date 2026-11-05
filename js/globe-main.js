/* Globe page: starts the renderer, then feeds it what the worker builds. */
import { createGlobe } from "./globe.js";
import { createSearch } from "./search.js";
import { renderHud, renderBoard, showCountry } from "./ui.js";

const status = document.getElementById("status");
const board = document.getElementById("board");
const LOAD_ERROR = "The countries could not load. Check your connection and that WebGL2 is enabled, then reload.";
const SIDE_BY_SIDE_WIDTH = 760;  // below this, the open menu sits under the globe rather than beside it
const MENU_CLOSE_MS = 200;       // matches the board-out animation in styles.css

// Space the globe should stay clear of, with the menu open or closed.
function globeInsets(menuOpen) {
  const panel = menuOpen ? board.querySelector(".board-panel") : null;
  const sideBySide = window.innerWidth >= SIDE_BY_SIDE_WIDTH;
  const controlsTop = document.getElementById("controls").getBoundingClientRect().top;
  return {
    top: document.getElementById("hud").offsetHeight,
    left: 0,
    right: panel && sideBySide ? panel.offsetWidth + 32 : 0,
    bottom: window.innerHeight - (panel && !sideBySide ? panel.getBoundingClientRect().top - 8 : controlsTop)
  };
}

function connectMenu(globe) {
  let closeTimer = 0;

  board.querySelector("summary").addEventListener("click", (event) => {
    event.preventDefault();
    clearTimeout(closeTimer);
    const opening = !board.open || board.classList.contains("closing");
    if (opening) {
      board.classList.remove("closing");
      board.open = true;
    } else {
      // Let the panel animate away before the browser removes it.
      board.classList.add("closing");
      closeTimer = setTimeout(() => {
        board.open = false;
        board.classList.remove("closing");
      }, MENU_CLOSE_MS);
    }
    globe.setInsets(globeInsets(opening));
  });

  window.addEventListener("resize", () => {
    globe.setInsets(globeInsets(board.open && !board.classList.contains("closing")));
  });
}

// The sharpest texture is 8192 wide, for desktops with the memory to hold it.
function fullTextureWidth(maxTextureSize) {
  const coarsePointer = matchMedia("(pointer: coarse)").matches;
  const lowMemory = navigator.deviceMemory !== undefined && navigator.deviceMemory < 8;
  return !coarsePointer && !lowMemory && maxTextureSize >= 8192 ? 8192 : 4096;
}

try {
  renderHud();
  renderBoard();

  let names = [];
  let places = [];
  const globe = createGlobe({
    canvas: document.getElementById("map"),
    startLon: (-new Date().getTimezoneOffset() / 60) * 15 * (Math.PI / 180), // start over the viewer's side of the world
    onPointer: (id, x, y) => showCountry(id ? names[id - 1] : null, x, y)
  });

  globe.setInsets(globeInsets(false));
  connectMenu(globe);
  document.getElementById("btn-reset").addEventListener("click", () => globe.reset());
  const search = createSearch((name) => {
    const index = names.indexOf(name);
    globe.focusCountry(index + 1, places[index]);
  });
  performance.mark("globe-ready");

  const worker = new Worker(new URL(`./globe-worker.js?full=${fullTextureWidth(globe.maxTextureSize)}`, import.meta.url), { type: "module" });

  worker.onmessage = ({ data }) => {
    if (data.type === "land") {
      globe.setLandTexture(data.bitmap);
      status.hidden = true;
      performance.mark(`globe-land-${data.stage}`);
    } else if (data.type === "ripples") {
      globe.setRipples(data.values, data.size);
      performance.mark("globe-ripples");
    } else if (data.type === "ids") {
      names = data.names;
      places = data.places;
      search.setCountries(names);
      globe.setIds(data.ids, data.width, data.height);
      globe.setDepth(data.depth, data.depthWidth, data.depthHeight);
      performance.mark("globe-ids");
    } else {
      status.textContent = LOAD_ERROR;
    }
  };
  worker.onerror = () => {
    status.textContent = LOAD_ERROR;
  };
} catch (error) {
  console.error(error);
  status.textContent = "This browser could not start the globe, because WebGL2 is not available.";
}
