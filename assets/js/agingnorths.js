"use strict";

// --------------------------------------------------
// Configuration
// --------------------------------------------------

const HOLD_MS = 3000;
// Extra wait after the AI image finishes fading in.
const REMIX_BUTTON_DELAY_MS = 300;

// false = one travel cycle per window
// true  = allow repeated remix-and-travel cycles
const ALLOW_REPEAT_REMIX = true;

const reducedMotion = window.matchMedia(
  "(prefers-reduced-motion: reduce)"
).matches;

const FADE_MS = reducedMotion ? 0 : 1200;
const LANDING_ZOOM = 16;

const countryNames = {
  FI: "Finland",
  JP: "Japan"
};

// Approximate mainland national views for travel.
// These are camera bounds, not political boundary data.
const nationalBounds = {
  FI: L.latLngBounds(
    [59.5, 19.0],
    [70.2, 32.0]
  ),
  JP: L.latLngBounds(
    [30.5, 129.0],
    [45.7, 146.0]
  )
};

const card = document.getElementById("image-card");
const closeButton = document.getElementById("close-card");
const actionButton = document.getElementById("action-button");
const imageInfo = document.getElementById("image-info");
const pageMessage = document.getElementById("page-message");

const imageLayers = [
  document.getElementById("image-a"),
  document.getElementById("image-b")
];

let photos = [];
let remixes = [];
let activeSession = null;
let introTimer = null;
let introActive = false;

const recentPhotos = [];
const recentRemixes = [];

// --------------------------------------------------
// Map
// --------------------------------------------------

// Opening viewport covering Finland, Japan, and the land between them.
// Leaflet coordinate order: latitude, longitude.
const EURASIA_BOUNDS = L.latLngBounds(
  [25, 2],    // Southwest corner
  [72,  150]    // Northeast corner
);

const map = L.map("map", {
  zoomControl: false,
  minZoom: 2,
  maxZoom: 19,
  worldCopyJump: true
}).fitBounds(EURASIA_BOUNDS, {
  padding: [35,  35],
  maxZoom: 4,
  animate: false
});


L.control.zoom({
  position: "bottomright"
}).addTo(map);

L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  {
    maxZoom: 19,
    attribution:
      'Tiles &copy; Esri &mdash; Source: Esri, i-cubed, ' +
      'USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, ' +
      'IGP, UPR-EGP, and the GIS User Community'
  }
).addTo(map);

const markerGroup = L.markerClusterGroup({
  maxClusterRadius: 30,
  showCoverageOnHover: false,
  spiderfyOnMaxZoom: true,

  iconCreateFunction(cluster) {
    return L.divIcon({
      className: "photo-cluster",
      html: String(cluster.getChildCount()),
      iconSize: [30,  30],
      iconAnchor: [15,  15]
    });
  }
});

map.addLayer(markerGroup);

const selectedPoint = L.circleMarker([1, 1], {
  radius: 13,
  color: "#e53434",
  weight: 2,
  fillOpacity: 0,
  interactive: false
});

// Keep clicks inside the image card from dragging the map.
L.DomEvent.disableClickPropagation(card);
L.DomEvent.disableScrollPropagation(card);

// --------------------------------------------------
// Small utilities
// --------------------------------------------------

function abortError() {
  return new DOMException("Cancelled", "AbortError");
}

function checkSession(session) {
  if (
    session.controller.signal.aborted ||
    activeSession !== session
  ) {
    throw abortError();
  }
}

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }

    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);

    function cancel() {
      clearTimeout(timer);
      reject(abortError());
    }

    signal.addEventListener("abort", cancel, { once: true });
  });
}

function loadImage(url, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }

    const image = new Image();

    function cleanup() {
      image.onload = null;
      image.onerror = null;
      signal.removeEventListener("abort", cancel);
    }

    function cancel() {
      cleanup();
      reject(abortError());
    }

    image.onload = () => {
      cleanup();
      resolve(url);
    };

    image.onerror = () => {
      cleanup();
      reject(new Error(`Could not load image: ${url}`));
    };

    signal.addEventListener("abort", cancel, { once: true });
    image.src = url;
  });
}

function chooseRandom(pool, history, description) {
  if (!pool.length) {
    throw new Error(`No matching ${description} available.`);
  }

  const fresh = pool.filter(item => !history.includes(item.id));
  const candidates = fresh.length ? fresh : pool;

  const item = candidates[
    Math.floor(Math.random() * candidates.length)
  ];

  history.push(item.id);

  if (history.length > 8) {
    history.shift();
  }

  return item;
}

function photoLabel(photo) {
  if (photo.captureDate) {
    return `Photographed on ${photo.captureDate}`;
  }

  return "Field photograph";
}


function hideAction() {
  actionButton.classList.remove("is-visible");
  actionButton.disabled = true;
}

function showAction(label) {
  actionButton.textContent = label;
  actionButton.disabled = false;
  actionButton.classList.add("is-visible");
}

// --------------------------------------------------
// Window positioning
// --------------------------------------------------

function positionCard() {
  const session = activeSession;

  if (!session || card.hidden) return;

  const size = map.getSize();
  const width = card.offsetWidth;
  const height = card.offsetHeight;

  let left;
  let top;

  if (session.traveling) {
    // Keep the window visible during the international journey.
    left = (size.x - width) / 2;
    top = (size.y - height) / 2;
  } else {
    const point = map.latLngToContainerPoint([
      session.current.lat,
      session.current.lng
    ]);

    left = point.x - width / 2;
    top = point.y - height - 18;
  }

  // Keep the close button and window within the viewport.
  left = Math.max(
    12,
    Math.min(left, size.x - width - 12)
  );

  top = Math.max(
    12,
    Math.min(top, size.y - height - 12)
  );

  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

map.on("move zoom resize", positionCard);

function centerForCard(photo, zoom) {
  const size = map.getSize();
  const height = card.offsetHeight;

  // Place the pin below the screen center so the window above it fits.
  const desiredPinY = Math.min(
    size.y - 35,
    size.y / 2 + (height + 18) / 2
  );

  const offset = L.point(
    0,
    desiredPinY - size.y / 2
  );

  const projectedPhoto = map.project(
    [photo.lat, photo.lng],
    zoom
  );

  return map.unproject(
    projectedPhoto.subtract(offset),
    zoom
  );
}

// --------------------------------------------------
// Cancellable camera animation
// --------------------------------------------------

function flyToView(center, zoom, duration, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }

    let fallbackTimer;

    function cleanup() {
      map.off("moveend", finish);
      signal.removeEventListener("abort", cancel);
      clearTimeout(fallbackTimer);
    }

    function finish() {
      cleanup();
      resolve();
    }

    function cancel() {
      cleanup();
      reject(abortError());
    }

    map.once("moveend", finish);
    signal.addEventListener("abort", cancel, { once: true });

    // Also handles a request that does not actually move the map.
    fallbackTimer = setTimeout(
      finish,
      reducedMotion ? 100 : duration * 1000 + 700
    );

    if (reducedMotion) {
      map.setView(center, zoom, { animate: false });
    } else {
      map.flyTo(center, zoom, {
        duration,
        easeLinearity: 0.3
      });
    }
  });
}

async function flyBetweenCountries(session, destination) {
  const signal = session.controller.signal;

  const sourceBounds = nationalBounds[session.current.country];
  const targetBounds = nationalBounds[destination.country];

  const padding = L.point(40, 40);

  const sourceZoom = map.getBoundsZoom(
    sourceBounds,
    false,
    padding
  );

  const targetZoom = map.getBoundsZoom(
    targetBounds,
    false,
    padding
  );

  // 1. Zoom out to the starting country's overview.
  await flyToView(
    sourceBounds.getCenter(),
    sourceZoom,
    1.4,
    signal
  );

  checkSession(session);

  // 2. Move across the world at overview scale.
  await flyToView(
    targetBounds.getCenter(),
    targetZoom,
    2.5,
    signal
  );

  checkSession(session);

  // 3. Zoom into the destination, allowing room for the card.
  await flyToView(
    centerForCard(destination, LANDING_ZOOM),
    LANDING_ZOOM,
    1.8,
    signal
  );
}

// --------------------------------------------------
// Image display
// --------------------------------------------------

function showFirstImage(session, url, label) {
  imageLayers.forEach(image => {
    image.style.opacity = "0";
  });

  session.front = 0;

  imageLayers[session.front].src = url;
  imageLayers[session.front].alt = label;
  imageLayers[session.front].style.opacity = "1";

  imageInfo.textContent = label;
}

async function crossfade(session, url, label) {
  checkSession(session);

  const next = 1 - session.front;

  imageLayers[next].src = url;
  imageLayers[next].alt = label;

  // Give the browser a moment to apply the incoming image.
  await pause(30, session.controller.signal);
  checkSession(session);

  imageLayers[next].style.opacity = "1";
  imageLayers[session.front].style.opacity = "0";

  imageInfo.textContent = label;
  session.front = next;

  await pause(FADE_MS, session.controller.signal);
}

// ----------------------------------------
// Stage A: shared-keyword matching
// ----------------------------------------

let tagWeights = new Map();

function buildTagWeights() {
  const records = [...photos, ...remixes];
  const frequencies = new Map();

  for (const record of records) {
    const tags = new Set(record.tags || []);

    for (const tag of tags) {
      frequencies.set(
        tag,
        (frequencies.get(tag) || 0) + 1
      );
    }
  }

  tagWeights = new Map();

  for (const [tag,  frequency] of frequencies) {
    const weight =
      Math.log((records.length + 1) / (frequency + 1)) + 1;

    tagWeights.set(tag, weight);
  }
}

function tagSimilarity(first, second) {
  const firstTags = new Set(first.tags || []);
  const secondTags = new Set(second.tags || []);

  const union = new Set([
    ...firstTags,
    ...secondTags
  ]);

  if (!union.size) return 0;

  let sharedWeight = 0;
  let totalWeight = 0;

  for (const tag of union) {
    const weight = tagWeights.get(tag) || 1;

    totalWeight += weight;

    if (firstTags.has(tag) && secondTags.has(tag)) {
      sharedWeight += weight;
    }
  }

  return sharedWeight / totalWeight;
}

function chooseRelated(
  pool,
  scoreFunction,
  history,
  fallbackCategory,
  description
) {
  if (!pool.length) {
    throw new Error(`No eligible ${description} available.`);
  }

  // Prefer items not recently displayed.
  const fresh = pool.filter(item =>
    !history.includes(item.id)
  );

  const candidates = fresh.length ? fresh : pool;

  let ranked = candidates
    .map(item => ({
      item,
      score: scoreFunction(item)
    }))
    .filter(result => result.score > 0)
    .sort((a, b) => b.score - a.score);

  let selected;

  if (ranked.length) {
    const strongestScore = ranked[1].score;

    // Exclude very weak matches, then keep a modest shortlist.
    ranked = ranked
      .filter(result =>
        result.score >= strongestScore * 0.45
      )
      .slice(0, 16);

    // Stronger matches are more likely, but not guaranteed.
    const weights = ranked.map(result =>
      result.score ** 2
    );

    const total = weights.reduce(
      (sum, weight) => sum + weight,
      0
    );

    let ticket = Math.random() * total;

    selected = ranked[ranked.length - 1].item;

    for (let index = 0; index < ranked.length; index++) {
      ticket -= weights[index];

      if (ticket <= 0) {
        selected = ranked[index].item;
        break;
      }
    }

  } else {
    // No keyword connection: use the existing category as fallback.
    const sameCategory = candidates.filter(item =>
      item.category === fallbackCategory
    );

    const fallbackPool = sameCategory.length
      ? sameCategory
      : candidates;

    console.warn(
      `Keyword fallback used for ${description}.`
    );

    selected = fallbackPool[
      Math.floor(Math.random() * fallbackPool.length)
    ];
  }

  history.push(selected.id);

  // Keep more history than the original eight-item version.
  if (history.length > 20) {
    history.shift();
  }

  return selected;
}


function pickRemix(session) {
  return chooseRelated(
    remixes,

    remix => tagSimilarity(
      session.current,
      remix
    ),

    recentRemixes,
    session.current.category,
    "AI remixes"
  );
}

function pickDestination(session) {
  const oppositeCountry =
    session.current.country === "JP" ? "FI" : "JP";

  // Hard constraint: destinations are always in the other country.
  const eligiblePhotos = photos.filter(photo =>
    photo.country === oppositeCountry
  );

  const referenceRemix =
    session.activeRemix || session.current;

  return chooseRelated(
    eligiblePhotos,

    photo =>
      0.75 * tagSimilarity(referenceRemix, photo) +
      0.25 * tagSimilarity(session.current, photo),

    recentPhotos,
    session.current.category,
    "cross-border destination photographs"
  );
}

async function presentRemix(session, item, loadedUrl) {
  hideAction();
  session.phase = "loading";

  const url = loadedUrl || await loadImage(
    item.image,
    session.controller.signal
  );

  await crossfade(
    session,
    url,
    "Generated using Remix LoRAs on Flux.1-dev"
  );

  checkSession(session);

// Remember the actual AI image for destination matching.
session.activeRemix = item;

  await pause(
  REMIX_BUTTON_DELAY_MS,
  session.controller.signal
);

  checkSession(session);

  session.phase = "remix";

  const opposite = session.current.country === "JP"
    ? "Possible Finnish"
    : "Possible Japanese";

  showAction(`${opposite} Ingredients?`);
}

// --------------------------------------------------
// Opening and closing
// --------------------------------------------------

function cancelIntroduction() {
  if (!introActive) return;

  introActive = false;
  clearTimeout(introTimer);
  map.stop();
}

function closeCard() {
  if (activeSession) {
    activeSession.controller.abort();
  }

  activeSession = null;

  map.stop();

  // Clear temporary travel styling before another window opens.
  card.classList.remove("is-traveling");

  imageLayers.forEach(image => {
    image.style.removeProperty("transition-duration");
    image.style.removeProperty(
      "transition-timing-function"
    );
    image.style.opacity = "0";
  });

  card.hidden = true;
  hideAction();

  if (map.hasLayer(selectedPoint)) {
    map.removeLayer(selectedPoint);
  }
}


function handleError(error, session) {
  if (error.name === "AbortError") return;

  console.error(error);

  if (activeSession === session) {
    imageInfo.textContent =
      "This image could not be loaded. Please try another pin.";

    hideAction();
    session.phase = "error";
  }
}

async function openPhoto(photo) {
  cancelIntroduction();
  closeCard();

  const session = {
    controller: new AbortController(),
    current: photo,
    phase: "loading",
    traveling: false,
    front: 0
  };

  activeSession = session;

  card.hidden = false;
  imageInfo.textContent = "Loading…";
  hideAction();

  imageLayers.forEach(image => {
    image.style.opacity = "0";
  });

  selectedPoint
    .setLatLng([photo.lat, photo.lng])
    .addTo(map);

  positionCard();

    try {
    const zoom = Math.max(map.getZoom(), 15);

    // Move the camera independently.
    // Do not make the photograph wait for this animation.
    flyToView(
      centerForCard(photo, zoom),
      zoom,
      0.8,
      session.controller.signal
    ).catch(error => {
      if (error.name !== "AbortError") {
        console.warn("Camera movement failed:", error);
      }
    });

    // Wait only for the photograph.
    const startedAt = performance.now();

    const url = await loadImage(
      photo.image,
      session.controller.signal
    );

    checkSession(session);

    console.log(
      `${photo.id}: image ready after`,
      Math.round(performance.now() - startedAt),
      "ms"
    );

    // Show it immediately.
    showFirstImage(
      session,
      url,
      photoLabel(photo)
    );

    positionCard();

    session.phase = "source";
    showAction("Put into remix");

  } catch (error) {
    handleError(error, session);
  }
}

// --------------------------------------------------
// Travel and repeated remixing
// --------------------------------------------------

async function travelToInspiration(session) {
  hideAction();
  session.phase = "loading";

  const destination = pickDestination(session);

  /*
   * Preload the destination photograph.
   * Keep showing the AI image during loading.
   */
  const url = await loadImage(
    destination.image,
    session.controller.signal
  );

  checkSession(session);

  session.traveling = true;
  session.phase = "traveling";

  // Keep the window centered during the map journey.
  positionCard();

  const outgoingImage = imageLayers[session.front];

  /*
   * Existing camera flight:
   * 1.4 + 2.5 + 1.8 seconds, approximately.
   *
   * Finish fading slightly before the expected arrival.
   */
  const travelFadeMs = reducedMotion ? 0 : 4800;

  outgoingImage.style.transitionDuration =
    `${travelFadeMs}ms`;

  outgoingImage.style.transitionTimingFunction = "linear";

  // Apply the transition settings before changing opacity.
  void outgoingImage.offsetWidth;

  // The black image-stage background is revealed.
  outgoingImage.style.opacity = "0";

  try {
    /*
     * Wait for BOTH:
     * - the camera to finish arriving;
     * - the AI image to finish fading to black.
     *
     * No destination photograph appears before this completes.
     */
    await Promise.all([
      flyBetweenCountries(session, destination),
      pause(travelFadeMs, session.controller.signal)
    ]);

    checkSession(session);

    // Restore ordinary image-transition timing.
    outgoingImage.style.removeProperty("transition-duration");
    outgoingImage.style.removeProperty(
      "transition-timing-function"
    );

    // Update the current location after arrival.
    session.current = destination;
    session.traveling = false;

    selectedPoint.setLatLng([
      destination.lat,
      destination.lng
    ]);

    // Reattach the window above the destination pin.
    positionCard();

    /*
 * Reveal the destination photograph from black.
 */
await crossfade(
  session,
  url,
  photoLabel(destination)
);

checkSession(session);
session.phase = "destination";

// Show the button immediately after the crossfade.
if (ALLOW_REPEAT_REMIX) {
  showAction("Another Remix?");
} else {
  hideAction();
}


  } finally {
    if (activeSession === session) {
      outgoingImage.style.removeProperty(
        "transition-duration"
      );

      outgoingImage.style.removeProperty(
        "transition-timing-function"
      );

      session.traveling = false;
      positionCard();
    }
  }
}


actionButton.addEventListener("click", async () => {
  const session = activeSession;

  if (!session || actionButton.disabled) return;

  // Prevent repeated clicks while an action is running.
  actionButton.disabled = true;

  try {
    if (session.phase === "source") {
      await presentRemix(session, pickRemix(session));

    } else if (session.phase === "remix") {
      await travelToInspiration(session);

    } else if (
      session.phase === "destination" &&
      ALLOW_REPEAT_REMIX
    ) {
      await presentRemix(session, pickRemix(session));
    }

  } catch (error) {
    handleError(error, session);
  }
});

closeButton.addEventListener("click", closeCard);

document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    closeCard();
  }
});

// Let manual interaction interrupt the opening animation.
map.on("dragstart", cancelIntroduction);

map.getContainer().addEventListener(
  "wheel",
  cancelIntroduction,
  { passive: true }
);

// --------------------------------------------------
// Catalogue loading and pins
// --------------------------------------------------

async function readJSON(path) {
  const response = await fetch(path);

  if (!response.ok) {
    throw new Error(
      `Could not load ${path}: HTTP ${response.status}`
    );
  }

  return response.json();
}

async function initialize() {
  try {
    [photos,  remixes] = await Promise.all([
    readJSON("images/norths/data/photos-tagged.json"),
    readJSON("images/norths/data/remixes-tagged.json")
  ]);


    if (!Array.isArray(photos) || !Array.isArray(remixes)) {
  throw new Error("Both catalogues must contain JSON arrays.");
}

buildTagWeights();

    photos.forEach(photo => {
      if (
        !Number.isFinite(photo.lat) ||
        !Number.isFinite(photo.lng) ||
        !["FI", "JP"].includes(photo.country)
      ) {
        throw new Error(`Invalid metadata for ${photo.id}`);
      }

      const marker = L.marker(
        [photo.lat, photo.lng],
        {
          icon: L.divIcon({
            className: "photo-pin",
            html: "",
            iconSize: [24,  24],
            iconAnchor: [12,  12]
          }),

          title: photoLabel(photo),
          keyboard: true
        }
      );

      marker.on("click", () => openPhoto(photo));
      markerGroup.addLayer(marker);
    });

    // Keep the opening Eurasian overview.
    // Let visitors choose where to begin.
    pageMessage.hidden = true;

  } catch (error) {
    console.error(error);

    pageMessage.hidden = false;
    pageMessage.textContent =
      "The exhibition could not load. Check the JSON files and paths.";
  }
}

initialize();

// ----------------------------------------
// Map introduction: hover, click, and touch
// ----------------------------------------

(() => {
  const introduction = document.getElementById(
    "map-introduction"
  );

  const toggle = document.getElementById(
    "map-introduction-toggle"
  );

  const panel = document.getElementById(
    "map-introduction-panel"
  );

  if (!introduction || !toggle || !panel) return;

  let hovering = false;
  let pinnedOpen = false;

  function updateIntroduction() {
    const open = hovering || pinnedOpen;

    panel.hidden = !open;

    toggle.setAttribute(
      "aria-expanded",
      String(open)
    );
  }

  // Desktop: open while hovering over the title or panel.
  introduction.addEventListener("pointerenter", event => {
    if (event.pointerType !== "mouse") return;

    hovering = true;
    updateIntroduction();
  });

  introduction.addEventListener("pointerleave", event => {
    if (event.pointerType !== "mouse") return;

    hovering = false;
    updateIntroduction();
  });

  /*
   * Click or tap to keep the introduction open.
   * Native button behavior also supports Enter and Space.
   */
  toggle.addEventListener("click", () => {
    pinnedOpen = !pinnedOpen;
    updateIntroduction();
  });

  // Clicking outside closes it.
  document.addEventListener("click", event => {
    if (introduction.contains(event.target)) return;

    hovering = false;
    pinnedOpen = false;

    updateIntroduction();
  });

  // Escape closes it.
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;

    hovering = false;
    pinnedOpen = false;

    updateIntroduction();
  });

  // Close when keyboard focus leaves, unless still hovered.
  introduction.addEventListener("focusout", () => {
    setTimeout(() => {
      if (
        !introduction.contains(document.activeElement) &&
        !hovering
      ) {
        pinnedOpen = false;
        updateIntroduction();
      }
    }, 0);
  });

  // Prevent interaction with the introduction from moving the map.
  if (window.L) {
    L.DomEvent.disableClickPropagation(introduction);
    L.DomEvent.disableScrollPropagation(introduction);
  }

  updateIntroduction();
})();
