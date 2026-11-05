/* WebGL2 globe. One fragment shader traces a perfect sphere, so there is no
 * geometry to tessellate and a frame is a single draw call at any zoom.
 * Picking is a ray-sphere test plus one array lookup, with no GPU readback.
 */
const DIST = 4;              // camera distance in globe radii; zoom changes focal length only
const MIN_ZOOM = 0.75;
const MAX_ZOOM = 8;          // past this, the map data's coastlines look stepped
const MAX_LAT = 1.4;         // radians; stops the drag from flipping over a pole
const EASE_RATE = 14;        // zoom and hover easing, higher settles faster
const INERTIA_DECAY = 3.2;   // higher stops a flick sooner
const MAX_FLICK_SPEED = 4;   // radians per second
const SPIN_SPEED = 0.05;     // idle rotation in radians per second, until first interaction
const LAYOUT_RATE = 7;       // how quickly the globe glides when the free space changes
const FOCUS_RATE = 3;        // how quickly the globe turns to a searched country
const WATER_FRAME_MS = 33;   // water redraw interval while otherwise idle; 30fps saves power

// Cursor swivel in radians. Set to 0 for no cursor-follow.
const SWIVEL = 0.05;
const SWIVEL_RATE = 3;

const VERTEX_SHADER = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp usampler2D;
precision highp sampler3D;

uniform vec2 uResolution;
uniform vec2 uCenter;
uniform float uFocal;
uniform mat3 uRotation;
uniform float uLandMix;
uniform sampler2D uColors;
uniform usampler2D uIds;
uniform ivec2 uIdSize;
uniform uvec2 uHoverIds;
uniform vec2 uHoverMix;
uniform sampler3D uRipples;
uniform sampler2D uDepth;
uniform float uTime;
out vec4 fragColor;

const float DIST = ${DIST.toFixed(1)};
const float PI = 3.14159265359;
const vec3 SHALLOW_WATER = vec3(0.42, 0.82, 0.84);
const vec3 MID_WATER = vec3(0.12, 0.58, 0.76);
const vec3 DEEP_WATER = vec3(0.07, 0.36, 0.63);
const vec3 SKY_TOP = vec3(0.45, 0.45, 0.86);
const vec3 SKY_UPPER = vec3(0.76, 0.48, 0.82);
const vec3 SKY_MIDDLE = vec3(0.98, 0.58, 0.66);
const vec3 SKY_LOWER = vec3(1.0, 0.74, 0.55);
const vec3 SKY_HORIZON = vec3(1.0, 0.88, 0.66);
const vec3 CLOUD = vec3(1.0, 0.92, 0.88);
const vec3 GLOW = vec3(1.0, 0.9, 0.72);
const vec3 HALO = vec3(1.0, 0.72, 0.62);
const vec3 LIGHT = vec3(-0.42, 0.56, 0.71);
const vec3 HALF_VECTOR = vec3(-0.25, 0.33, 0.91);

float idAt(ivec2 cell, uint id) {
  cell.x = (cell.x + uIdSize.x) % uIdSize.x;
  cell.y = clamp(cell.y, 0, uIdSize.y - 1);
  return texelFetch(uIds, cell, 0).r == id ? 1.0 : 0.0;
}

// Bilinear coverage of one country, which keeps the highlight edge smooth when zoomed in.
float countryMask(vec2 uv, uint id) {
  vec2 p = uv * vec2(uIdSize) - 0.5;
  ivec2 base = ivec2(floor(p));
  vec2 f = p - floor(p);
  return mix(
    mix(idAt(base, id), idAt(base + ivec2(1, 0), id), f.x),
    mix(idAt(base + ivec2(0, 1), id), idAt(base + ivec2(1, 1), id), f.x),
    f.y);
}

// Sunset sky with soft streaks of cloud, in the logo's colours. Only runs outside the globe.
vec3 skyAt() {
  float y = gl_FragCoord.y / uResolution.y;
  vec3 sky = mix(SKY_HORIZON, SKY_LOWER, smoothstep(0.0, 0.24, y));
  sky = mix(sky, SKY_MIDDLE, smoothstep(0.18, 0.5, y));
  sky = mix(sky, SKY_UPPER, smoothstep(0.44, 0.76, y));
  sky = mix(sky, SKY_TOP, smoothstep(0.7, 1.0, y));

  // Stretched sideways, the ripple field makes long thin clouds. They drift very slowly.
  vec2 p = (gl_FragCoord.xy - 0.5 * uResolution) / uResolution.y;
  float wide = texture(uRipples, vec3(p.x * 0.3 + uTime * 0.0012, p.y * 1.5, 0.37)).a - 0.5;
  float thin = texture(uRipples, vec3(p.x * 0.8 - uTime * 0.0008, p.y * 4.2, 0.71)).a - 0.5;
  float cloud = smoothstep(0.02, 0.34, wide + thin * 0.45);
  return mix(sky, CLOUD, cloud * 0.34 * (1.0 - smoothstep(0.55, 1.0, y) * 0.6));
}

float contour(float depth, float level, float width) {
  return 1.0 - smoothstep(0.0, width, abs(depth - level));
}

// Water colour in rgb, sun glints in a. Depth comes from true distance to the nearest coast.
// Ripples are sampled by position on the sphere, so they have no seam or pole stretching,
// and three sizes mean fresh detail keeps appearing as you zoom in.
vec4 waterAt(vec3 world, vec3 n, vec2 uv) {
  float depth = texture(uDepth, uv).r;
  vec4 broad = texture(uRipples, world * 2.3 + vec3(0.009, 0.004, 0.006) * uTime) - 0.5;
  vec4 mid = texture(uRipples, world * 7.1 - vec3(0.006, 0.014, 0.003) * uTime) - 0.5;
  vec4 fine = texture(uRipples, world * 23.0 + vec3(0.013, -0.008, 0.017) * uTime) - 0.5;

  vec3 color = mix(SHALLOW_WATER, MID_WATER, smoothstep(0.0, 0.2, depth));
  color = mix(color, DEEP_WATER, smoothstep(0.14, 0.8, depth));
  color *= 1.0 + broad.a * 0.1 + mid.a * 0.16 + fine.a * 0.14;

  // Caustics: faint webs of light on the sea bed, only where the water is shallow.
  float web = pow(1.0 - abs(fine.a) * 2.0, 10.0) * smoothstep(0.05, 0.3, length(fine.rgb));
  color += vec3(0.3, 0.38, 0.34) * web * 0.3 * (1.0 - smoothstep(0.01, 0.16, depth));

  // Fine depth lines, as on a modern nautical chart. They fade out before they would crowd.
  float width = fwidth(depth) * 1.5;
  float lines = contour(depth, 0.1, width) + contour(depth, 0.22, width) + contour(depth, 0.38, width);
  color = mix(color, vec3(1.0), min(lines, 1.0) * 0.1 * (1.0 - smoothstep(0.012, 0.05, width)));

  vec3 rippled = normalize(n + (broad.rgb * 0.5 + mid.rgb * 0.8 + fine.rgb * 0.7) * 0.2);
  float glint = pow(max(dot(rippled, HALF_VECTOR), 0.0), 320.0) * 0.3;
  float sheen = pow(max(dot(n, HALF_VECTOR), 0.0), 24.0) * 0.05;
  return vec4(color, glint + sheen);
}

void main() {
  vec3 rd = normalize(vec3((gl_FragCoord.xy - uCenter) / uFocal, -1.0));
  float b = DIST * rd.z;
  float closest = sqrt(max(DIST * DIST - b * b, 0.0)); // ray's nearest approach to the globe centre
  float pixel = sqrt(DIST * DIST - 1.0) / uFocal;
  float coverage = clamp((1.0 - closest) / pixel + 0.5, 0.0, 1.0);

  vec3 color = vec3(0.0);
  if (coverage < 1.0) {
    color = mix(skyAt(), GLOW, exp(-max(closest - 1.0, 0.0) * 7.0) * 0.72);
  }

  // Background pixels skip the sphere work. The margin keeps derivatives valid at the rim.
  if (closest < 1.0 + pixel * 3.0) {
    float t = -b - sqrt(max(b * b - (DIST * DIST - 1.0), 0.0));
    vec3 n = normalize(vec3(0.0, 0.0, DIST) + rd * t);
    vec3 world = uRotation * n;
    vec2 uv = vec2(atan(world.x, world.z) / (2.0 * PI) + 0.5, 0.5 - asin(clamp(world.y, -1.0, 1.0)) / PI);

    // Longitude jumps at the texture seam, so use whichever derivative does not see the jump.
    float wrapped = fract(uv.x + 0.5);
    vec2 dx = dFdx(uv);
    vec2 dy = dFdy(uv);
    if (abs(dFdx(wrapped)) < abs(dx.x)) dx.x = dFdx(wrapped);
    if (abs(dFdy(wrapped)) < abs(dy.x)) dy.x = dFdy(wrapped);

    vec4 land = textureGrad(uColors, uv, dx, dy) * uLandMix; // premultiplied alpha
    float water = 1.0 - land.a;
    vec3 surface = land.rgb;
    float glints = 0.0;
    if (water > 0.002) {
      vec4 sea = waterAt(world, n, uv);
      surface += sea.rgb * water;
      glints = sea.a * water;
    }

    float hover = 0.0;
    if (uHoverMix.x > 0.002) hover = countryMask(uv, uHoverIds.x) * uHoverMix.x;
    if (uHoverMix.y > 0.002) hover = max(hover, countryMask(uv, uHoverIds.y) * uHoverMix.y);
    surface = mix(surface, surface * 1.06 + 0.11, hover);

    surface *= 0.87 + 0.17 * dot(n, LIGHT);
    surface += glints;
    surface = mix(surface, HALO, pow(1.0 - n.z, 3.0) * 0.4);
    color = mix(color, surface, coverage);
  }

  // A little noise stops the soft gradients from banding.
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  fragColor = vec4(color + (noise - 0.5) / 255.0, 1.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
  return shader;
}

function wrapAngle(angle) {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

export function createGlobe({ canvas, startLon = 0, startLat = 0.3, onPointer }) {
  // Opaque, because the shader paints the page background too and needs no blending with the page.
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "high-performance" });
  if (!gl) throw new Error("WebGL2 is not available");

  const program = gl.createProgram();
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());

  const uniforms = {};
  for (const name of ["uResolution", "uCenter", "uFocal", "uRotation", "uLandMix", "uColors", "uIds", "uIdSize", "uHoverIds", "uHoverMix", "uRipples", "uDepth", "uTime"]) {
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  gl.uniform1i(uniforms.uColors, 0);
  gl.uniform1i(uniforms.uIds, 1);
  gl.uniform1i(uniforms.uRipples, 2);
  gl.uniform1i(uniforms.uDepth, 3);

  const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");

  function setColorTexture(source) {
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); // the other textures need this off
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (anisotropy) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    if (colorTexture) gl.deleteTexture(colorTexture);
    colorTexture = texture;
  }

  const rippleTexture = gl.createTexture();
  const depthTexture = gl.createTexture();

  function setRippleTexture(values, size) {
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_3D, rippleTexture);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, size, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, values);
    gl.generateMipmap(gl.TEXTURE_3D);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) {
      gl.texParameteri(gl.TEXTURE_3D, axis, gl.REPEAT);
    }
    if (anisotropy) gl.texParameterf(gl.TEXTURE_3D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, 2);
  }

  function setDepthTexture(values, width, height) {
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, depthTexture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, values);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  function setIdTexture(ids, width, height) {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, width, height, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, ids);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.uniform2i(uniforms.uIdSize, width, height);
  }

  let colorTexture = null;
  setColorTexture(new ImageData(1, 1));
  setIdTexture(new Uint8Array(1), 1, 1);
  // Calm, deep water until the worker delivers the real data.
  setRippleTexture(new Uint8Array([128, 128, 128, 128]), 1);
  setDepthTexture(new Uint8Array([255]), 1, 1);

  /* ---------- View state ---------- */

  const home = { lon: wrapAngle(startLon), lat: startLat };
  const view = { lon: home.lon, lat: home.lat, logZoom: 0, swivelX: 0, swivelY: 0 };
  const target = { ...view };
  const velocity = { lon: 0, lat: 0 };
  const rotation = new Float32Array(9);
  const hover = { idA: 0, idB: 0, mixA: 0, mixB: 0 };
  const pick = { ids: null, width: 0, height: 0 };

  let landMix = 0;
  let landTarget = 0;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let spinning = !reducedMotion;
  const swivelAmount = reducedMotion ? 0 : SWIVEL;

  let cssWidth = 1;
  let cssHeight = 1;
  let centerX = 0;
  let centerY = 0;
  let baseRadius = 1;
  let targetCenterX = 0;
  let targetCenterY = 0;
  let targetRadius = 1;
  let hasDrawn = false;
  let lastDraw = -Infinity;
  let insets = { top: 0, right: 0, bottom: 0, left: 0 };
  let renderScale = Math.min(window.devicePixelRatio || 1, 2);
  let dirty = true;
  let lastInput = -Infinity;
  let pendingTexture = null;
  let focus = null; // the country picked in the search bar, until the next input

  const focalFor = (logZoom) => baseRadius * Math.exp(logZoom) * Math.sqrt(DIST * DIST - 1);
  const radiusPx = () => baseRadius * Math.exp(view.logZoom);

  function layout() {
    cssWidth = canvas.parentElement.clientWidth || 1;
    cssHeight = canvas.parentElement.clientHeight || 1;
    canvas.width = Math.round(cssWidth * renderScale);
    canvas.height = Math.round(cssHeight * renderScale);
    gl.viewport(0, 0, canvas.width, canvas.height);

    const freeWidth = Math.max(cssWidth - insets.left - insets.right, 1);
    const freeHeight = Math.max(cssHeight - insets.top - insets.bottom, 1);
    targetCenterX = insets.left + freeWidth / 2;
    targetCenterY = insets.top + freeHeight / 2;
    targetRadius = (Math.min(freeWidth, freeHeight) / 2) * 0.94;
    // Only later changes glide; the first frame starts in the right place.
    if (!hasDrawn) {
      centerX = targetCenterX;
      centerY = targetCenterY;
      baseRadius = targetRadius;
    }
    dirty = true;
  }

  function updateRotation() {
    const swivel = swivelAmount / Math.exp(view.logZoom);
    const lon = view.lon + view.swivelX * swivel;
    const lat = view.lat + view.swivelY * swivel;
    const so = Math.sin(lon), co = Math.cos(lon), sl = Math.sin(lat), cl = Math.cos(lat);
    // Column order, as WebGL expects: columns of Ry(lon) * Rx(-lat).
    rotation[0] = co;       rotation[1] = 0;  rotation[2] = -so;
    rotation[3] = -so * sl; rotation[4] = cl; rotation[5] = -co * sl;
    rotation[6] = so * cl;  rotation[7] = sl; rotation[8] = co * cl;
  }

  function draw(now) {
    gl.uniform1f(uniforms.uTime, reducedMotion ? 0 : (now / 1000) % 3600);
    gl.uniform2f(uniforms.uResolution, canvas.width, canvas.height);
    gl.uniform2f(uniforms.uCenter, centerX * renderScale, (cssHeight - centerY) * renderScale);
    gl.uniform1f(uniforms.uFocal, focalFor(view.logZoom) * renderScale);
    gl.uniformMatrix3fv(uniforms.uRotation, false, rotation);
    gl.uniform1f(uniforms.uLandMix, landMix);
    gl.uniform2ui(uniforms.uHoverIds, hover.idA, hover.idB);
    gl.uniform2f(uniforms.uHoverMix, hover.mixA, hover.mixB);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /* ---------- Picking ---------- */

  // Globe coordinates under a screen point, or null off the globe.
  function lonLatAt(x, y) {
    const focal = focalFor(view.logZoom);
    let dx = (x - centerX) / focal;
    let dy = (centerY - y) / focal;
    const scale = 1 / Math.hypot(dx, dy, 1);
    dx *= scale;
    dy *= scale;
    const dz = -scale;
    const b = DIST * dz;
    const h = b * b - (DIST * DIST - 1);
    if (h < 0) return null;
    const t = -b - Math.sqrt(h);
    const px = dx * t, py = dy * t, pz = DIST + dz * t;
    const wx = rotation[0] * px + rotation[3] * py + rotation[6] * pz;
    const wy = rotation[1] * px + rotation[4] * py + rotation[7] * pz;
    const wz = rotation[2] * px + rotation[5] * py + rotation[8] * pz;
    return { lon: Math.atan2(wx, wz), lat: Math.asin(clamp(wy, -1, 1)) };
  }

  function idAt(x, y) {
    if (!pick.ids) return 0;
    const point = lonLatAt(x, y);
    if (!point) return 0;
    const col = Math.floor((point.lon / (2 * Math.PI) + 0.5) * pick.width) % pick.width;
    const row = Math.min(Math.floor((0.5 - point.lat / Math.PI) * pick.height), pick.height - 1);
    return pick.ids[row * pick.width + col];
  }

  // Screen position of a place on the globe, or null on the far side.
  function screenPoint(lon, lat) {
    const wx = Math.cos(lat) * Math.sin(lon), wy = Math.sin(lat), wz = Math.cos(lat) * Math.cos(lon);
    const px = rotation[0] * wx + rotation[1] * wy + rotation[2] * wz;
    const py = rotation[3] * wx + rotation[4] * wy + rotation[5] * wz;
    const pz = rotation[6] * wx + rotation[7] * wy + rotation[8] * wz;
    if (pz < 1 / DIST) return null;
    const focal = focalFor(view.logZoom);
    return { x: centerX + (focal * px) / (DIST - pz), y: centerY - (focal * py) / (DIST - pz) };
  }

  function setHover(id) {
    if (id === hover.idA) return;
    if (hover.idA) {
      hover.idB = hover.idA;
      hover.mixB = hover.mixA;
    }
    hover.idA = id;
    hover.mixA = 0;
    dirty = true;
  }

  /* ---------- Input ---------- */

  const pointers = new Map();
  const mouse = { x: 0, y: 0, inside: false, moved: false };
  let dragged = false;
  let pressX = 0;
  let pressY = 0;
  let lastDragTime = 0;

  function clearFocus() {
    if (!focus) return;
    focus = null;
    setHover(0);
    onPointer(0, 0, 0);
  }

  function noteInput() {
    spinning = false;
    lastInput = performance.now();
    clearFocus();
  }

  function zoomAt(factor, x, y) {
    const before = Math.exp(target.logZoom);
    const after = clamp(before * factor, MIN_ZOOM, MAX_ZOOM);
    if (after > before) {
      // Zooming in also turns the globe toward the cursor.
      const point = lonLatAt(x, y);
      if (point) {
        const share = 1 - before / after;
        target.lon = wrapAngle(target.lon + wrapAngle(point.lon - view.lon) * share);
        target.lat = clamp(target.lat + (point.lat - view.lat) * share, -MAX_LAT, MAX_LAT);
      }
    }
    target.logZoom = Math.log(after);
    velocity.lon = 0;
    velocity.lat = 0;
    noteInput();
  }

  function rotateBy(dx, dy) {
    const radius = radiusPx();
    const dLon = -dx / radius;
    const dLat = dy / radius;
    view.lon = target.lon = wrapAngle(target.lon + dLon);
    view.lat = target.lat = clamp(target.lat + dLat, -MAX_LAT, MAX_LAT);
    dirty = true;

    // Blend recent movement into the speed a flick carries away with it.
    const now = performance.now();
    const dt = Math.max((now - lastDragTime) / 1000, 0.004);
    lastDragTime = now;
    velocity.lon += (dLon / dt - velocity.lon) * 0.35;
    velocity.lat += (dLat / dt - velocity.lat) * 0.35;
  }

  function localPoint(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  canvas.addEventListener("pointerdown", (event) => {
    canvas.setPointerCapture(event.pointerId);
    noteInput();
    const point = localPoint(event);
    pointers.set(event.pointerId, point);
    velocity.lon = 0;
    velocity.lat = 0;
    if (pointers.size === 1) {
      dragged = false;
      pressX = point.x;
      pressY = point.y;
      lastDragTime = performance.now();
    } else {
      dragged = true;
      setHover(0);
      onPointer(0, 0, 0);
    }
  });

  canvas.addEventListener("pointermove", (event) => {
    const point = localPoint(event);

    if (!pointers.has(event.pointerId)) {
      if (event.pointerType !== "mouse") return;
      // Browsers also send a still event when a closing menu uncovers the cursor.
      if (event.movementX || event.movementY) clearFocus();
      Object.assign(mouse, { x: point.x, y: point.y, inside: true, moved: true });
      spinning = false;
      target.swivelX = (point.x / cssWidth) * 2 - 1;
      target.swivelY = 1 - (point.y / cssHeight) * 2;
      return;
    }

    noteInput();
    const previous = pointers.get(event.pointerId);
    if (pointers.size === 1) {
      if (!dragged && Math.hypot(point.x - pressX, point.y - pressY) > 4) {
        dragged = true;
        canvas.classList.add("dragging");
        setHover(0);
        onPointer(0, 0, 0);
      }
      if (dragged) rotateBy(point.x - previous.x, point.y - previous.y);
    } else if (pointers.size === 2) {
      const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)[1];
      const before = Math.hypot(previous.x - other.x, previous.y - other.y);
      const after = Math.hypot(point.x - other.x, point.y - other.y);
      if (before > 0) zoomAt(after / before, (point.x + other.x) / 2, (point.y + other.y) / 2);
      rotateBy((point.x - previous.x) / 2, (point.y - previous.y) / 2);
      velocity.lon = 0;
      velocity.lat = 0;
    }
    pointers.set(event.pointerId, point);
  });

  function endPointer(event) {
    const wasOnly = pointers.size === 1;
    pointers.delete(event.pointerId);
    if (!wasOnly) return;
    canvas.classList.remove("dragging");
    // A pause before letting go means no flick.
    if (!dragged || performance.now() - lastDragTime > 60) {
      velocity.lon = 0;
      velocity.lat = 0;
    }
    const speed = Math.hypot(velocity.lon, velocity.lat);
    if (speed > MAX_FLICK_SPEED) {
      velocity.lon *= MAX_FLICK_SPEED / speed;
      velocity.lat *= MAX_FLICK_SPEED / speed;
    }
    if (event.type === "pointerup" && !dragged && event.pointerType !== "mouse") {
      // A tap stands in for hover on touch screens.
      const point = localPoint(event);
      const id = idAt(point.x, point.y);
      setHover(id);
      onPointer(id, point.x, point.y);
    }
    if (event.pointerType === "mouse") mouse.moved = true;
  }
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);

  canvas.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "mouse") return;
    mouse.inside = false;
    target.swivelX = 0;
    target.swivelY = 0;
    if (focus) return;
    setHover(0);
    onPointer(0, 0, 0);
  });

  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    const point = localPoint(event);
    const lines = event.deltaMode === 1 ? 32 : 1;
    // Browsers report trackpad pinches as ctrl+wheel with small deltas.
    const speed = event.ctrlKey ? 0.012 : 0.0016;
    zoomAt(Math.exp(-event.deltaY * lines * speed), point.x, point.y);
  }, { passive: false });

  new ResizeObserver(layout).observe(canvas.parentElement);

  /* ---------- Frame loop ---------- */

  // If moving frames run slow, trade sharpness for speed instead of dropping frames.
  let slowSum = 0;
  let slowCount = 0;

  function watchFrameRate(dt) {
    slowSum += dt;
    if (++slowCount < 30) return;
    if (slowSum / slowCount > 0.024 && renderScale > 0.75) {
      renderScale = Math.max(renderScale * 0.8, 0.75);
      layout();
    }
    slowSum = 0;
    slowCount = 0;
  }

  function ease(from, to, k, epsilon) {
    if (Math.abs(to - from) <= epsilon) return to;
    dirty = true;
    return from + (to - from) * k;
  }

  let lastFrame = performance.now();

  function frame(now) {
    requestAnimationFrame(frame);
    const rawDt = (now - lastFrame) / 1000;
    const dt = Math.min(rawDt, 0.05);
    lastFrame = now;
    const k = 1 - Math.exp(-dt * EASE_RATE);
    const cameraK = focus ? 1 - Math.exp(-dt * FOCUS_RATE) : k;
    const swivelK = 1 - Math.exp(-dt * SWIVEL_RATE);

    if (spinning) {
      view.lon = target.lon = wrapAngle(target.lon + SPIN_SPEED * dt);
      dirty = true;
    }

    if (!pointers.size && (velocity.lon || velocity.lat)) {
      view.lon = target.lon = wrapAngle(target.lon + velocity.lon * dt);
      view.lat = target.lat = clamp(target.lat + velocity.lat * dt, -MAX_LAT, MAX_LAT);
      const decay = Math.exp(-dt * INERTIA_DECAY);
      velocity.lon *= decay;
      velocity.lat *= decay;
      if (Math.hypot(velocity.lon, velocity.lat) < 0.003) {
        velocity.lon = 0;
        velocity.lat = 0;
      }
      dirty = true;
    }

    const lonGap = wrapAngle(target.lon - view.lon);
    if (Math.abs(lonGap) > 1e-5) {
      view.lon = wrapAngle(view.lon + lonGap * cameraK);
      dirty = true;
    }
    view.lat = ease(view.lat, target.lat, cameraK, 1e-5);
    view.logZoom = ease(view.logZoom, target.logZoom, cameraK, 1e-4);
    view.swivelX = ease(view.swivelX, target.swivelX, swivelK, 1e-3);
    view.swivelY = ease(view.swivelY, target.swivelY, swivelK, 1e-3);
    landMix = ease(landMix, landTarget, k, 1e-3);

    // Motion the user triggers always eases. Reduced motion only stops ambient movement.
    const layoutK = 1 - Math.exp(-dt * LAYOUT_RATE);
    centerX = ease(centerX, targetCenterX, layoutK, 0.05);
    centerY = ease(centerY, targetCenterY, layoutK, 0.05);
    baseRadius = ease(baseRadius, targetRadius, layoutK, 0.05);

    hover.mixA = ease(hover.mixA, hover.idA ? 1 : 0, k, 1e-3);
    hover.mixB = ease(hover.mixB, 0, k, 1e-3);

    const moved = dirty;
    if (moved) updateRotation();

    if (focus) {
      if (moved) {
        const point = screenPoint(focus.lon, focus.lat);
        if (point) onPointer(focus.id, point.x, point.y);
        else onPointer(0, 0, 0);
      }
    } else if (mouse.inside && !pointers.size && (mouse.moved || moved)) {
      const id = idAt(mouse.x, mouse.y);
      setHover(id);
      onPointer(id, mouse.x, mouse.y);
      mouse.moved = false;
    }

    // Uploading the sharp texture can take a moment, so wait for a pause in input.
    if (pendingTexture && now - lastInput > 250 && !pointers.size) {
      setColorTexture(pendingTexture);
      pendingTexture.close();
      pendingTexture = null;
      dirty = true;
    }

    // Only real motion counts toward the frame-rate check, not idle water redraws.
    if (dirty && rawDt < 0.25) watchFrameRate(rawDt);
    if (!reducedMotion && now - lastDraw >= WATER_FRAME_MS) dirty = true;

    if (dirty) {
      draw(now);
      lastDraw = now;
      hasDrawn = true;
      dirty = false;
    }
  }

  layout();
  updateRotation();
  requestAnimationFrame(frame);

  return {
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    setInsets(next) {
      insets = next;
      layout();
    },
    setIds(ids, width, height) {
      pick.ids = ids;
      pick.width = width;
      pick.height = height;
      setIdTexture(ids, width, height);
      dirty = true;
    },
    setRipples(values, size) {
      setRippleTexture(values, size);
      dirty = true;
    },
    setDepth(values, width, height) {
      setDepthTexture(values, width, height);
      dirty = true;
    },
    // Applied at once the first time, then only during a pause in input.
    setLandTexture(bitmap) {
      if (landTarget === 0) {
        setColorTexture(bitmap);
        bitmap.close();
        landTarget = 1;
        dirty = true;
      } else {
        if (pendingTexture) pendingTexture.close();
        pendingTexture = bitmap;
      }
    },
    // Turns to a country and keeps it highlighted, with its tooltip, until the next input.
    focusCountry(id, { lon, lat, zoom }) {
      noteInput();
      velocity.lon = 0;
      velocity.lat = 0;
      target.lon = lon;
      target.lat = clamp(lat, -MAX_LAT, MAX_LAT);
      target.logZoom = Math.log(zoom);
      focus = { id, lon, lat };
      setHover(id);
      dirty = true;
    },
    reset() {
      noteInput();
      velocity.lon = 0;
      velocity.lat = 0;
      target.lon = home.lon;
      target.lat = home.lat;
      target.logZoom = 0;
    }
  };
}
