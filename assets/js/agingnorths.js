"use strict";

(() => {
  function start() {
    // --------------------------------------------------
    // Settings
    // --------------------------------------------------

    const SETTINGS = {
      photoCatalogue: "images/norths/data/photos-tagged.json",
      remixCatalogue: "images/norths/data/remixes-tagged.json",
      visualMatches: "images/norths/data/visual-matches.json",

      useVisualMatching: true,
      allowRepeatRemix: true,

      fadeMs: 1200,
      remixButtonDelayMs: 300,
      travelFadeMs: 4800,
      imageTimeoutMs: 20000,

      landingZoom: 16,
      historyLength: 20,
      shortlistSize: 16,
      scoreCutoff: 0.45,

      visualWeight: 0.85,
      keywordWeight: 0.15
    };

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    const fadeMs = reducedMotion ? 0 : SETTINGS.fadeMs;

    // --------------------------------------------------
    // Elements
    // --------------------------------------------------

    const mapElement = document.getElementById("map");
    const card = document.getElementById("image-card");
    const closeButton = document.getElementById("close-card");
    const actionButton = document.getElementById("action-button");
    const imageInfo = document.getElementById("image-info");
    const pageMessage = document.getElementById("page-message");

    const imageLayers = [
      document.getElementById("image-a"),
      document.getElementById("image-b")
    ];

    if (
      !mapElement ||
      !card ||
      !closeButton ||
      !actionButton ||
      !imageInfo ||
      imageLayers.some(image => !image)
    ) {
      console.error("Aging Norths: required map elements are missing.");
      return;
    }

    if (!window.L || typeof L.markerClusterGroup !== "function") {
      console.error("Aging Norths: Leaflet or marker clustering is unavailable.");

      if (pageMessage) {
        pageMessage.hidden = false;
        pageMessage.textContent =
          "The map libraries could not load. Please refresh the page.";
      }

      return;
    }

    // --------------------------------------------------
    // Exhibition state
    // --------------------------------------------------

    let photos = [];
    let remixes = [];

    let photosById = new Map();
    let remixesById = new Map();
    let tagWeights = new Map();

    let visualMatches = null;
    let activeSession = null;

    const recentPhotos = [];
    const recentRemixes = [];

    // --------------------------------------------------
    // Map
    // --------------------------------------------------

    const eurasiaBounds = L.latLngBounds(
      [25, 3],
      [72,  150]
    );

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

    const map = L.map(mapElement, {
      zoomControl: false,
      minZoom: 2,
      maxZoom: 19,
      worldCopyJump: true
    }).fitBounds(eurasiaBounds, {
      padding: [35,  35],
      maxZoom: 4,
      animate: false
    });

    L.control.zoom({
      position: "bottomright"
    }).addTo(map);

    // ----------------------------------------
// Contact and copyright control
// ----------------------------------------

const CONTACT_EMAIL = "haoyuwang.art@gmail.com";
const CONTACT_NAME = "Haoyu Wang";

const contactControl = L.control({
  position: "bottomleft"
});

contactControl.onAdd = function () {
  const container = L.DomUtil.create(
    "div",
    "norths-contact"
  );

  const emailLink = document.createElement("a");

  emailLink.href = `mailto:${CONTACT_EMAIL}`;
  emailLink.textContent = CONTACT_EMAIL;
  emailLink.setAttribute(
    "aria-label",
    `Contact ${CONTACT_NAME} by email`
  );

  const copyright = document.createElement("span");

  copyright.textContent =
    `© ${new Date().getFullYear()} ${CONTACT_NAME}. ` +
    "All rights reserved.";

  container.append(emailLink, copyright);

  // Keep interaction with the bar from moving the map.
  L.DomEvent.disableClickPropagation(container);
  L.DomEvent.disableScrollPropagation(container);

  return container;
};

contactControl.addTo(map);


    L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      {
        maxZoom: 19,
        attribution:
          "Tiles &copy; Esri &mdash; Source: Esri, i-cubed, " +
          "USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, " +
          "IGP, UPR-EGP, and the GIS User Community"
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
    }).addTo(map);

    const selectedPoint = L.circleMarker([2, 2], {
      radius: 13,
      color: "#e53434",
      weight: 2,
      fillOpacity: 0,
      interactive: false
    });

    L.DomEvent.disableClickPropagation(card);
    L.DomEvent.disableScrollPropagation(card);

    // --------------------------------------------------
    // General utilities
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

    async function readJSON(path) {
      const response = await fetch(path);

      if (!response.ok) {
        throw new Error(
          `Could not load ${path}: HTTP ${response.status}`
        );
      }

      return response.json();
    }

    function loadImage(url, signal) {
      return new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(abortError());
          return;
        }

        const image = new Image();
        image.decoding = "async";

        let finished = false;
        let timer;

        function finish(error) {
          if (finished) return;
          finished = true;

          clearTimeout(timer);
          image.onload = null;
          image.onerror = null;
          signal.removeEventListener("abort", cancel);

          if (error) {
            image.removeAttribute("src");
            reject(error);
          } else {
            resolve(url);
          }
        }

        function cancel() {
          finish(abortError());
        }

        image.onload = async () => {
          try {
            await image.decode();
          } catch {
            // Some browsers can display the image despite decode() failure.
          }

          if (signal.aborted) {
            finish(abortError());
          } else {
            finish();
          }
        };

        image.onerror = () => {
          finish(new Error(`Could not load image: ${url}`));
        };

        signal.addEventListener("abort", cancel, { once: true });

        timer = setTimeout(() => {
          finish(new Error(`Image loading timed out: ${url}`));
        }, SETTINGS.imageTimeoutMs);

        image.src = url;
      });
    }

    function remember(history, id) {
      // Move this ID to the most recent position.
      const existing = history.indexOf(id);

      if (existing !== -1) {
        history.splice(existing, 1);
      }

      history.push(id);

      while (history.length > SETTINGS.historyLength) {
        history.shift();
      }
    }

    function photoLabel(photo) {
      return photo.captureDate
        ? `Photographed on ${photo.captureDate}`
        : "Field photograph";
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

    // Limit positioning work to one update per animation frame.
    let positioningFrame = null;

    function scheduleCardPosition() {
      if (positioningFrame !== null) return;

      positioningFrame = requestAnimationFrame(() => {
        positioningFrame = null;
        positionCard();
      });
    }

    map.on("move zoom resize", scheduleCardPosition);

    function centerForCard(photo, zoom) {
      const size = map.getSize();
      const height = card.offsetHeight;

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
    // Camera movement
    // --------------------------------------------------

    function flyToView(center, zoom, duration, signal) {
      return new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(abortError());
          return;
        }

        const target = L.latLng(center);

        let timer;
        let finished = false;

        function cleanup() {
          map.off("moveend", onMoveEnd);
          signal.removeEventListener("abort", cancel);
          clearTimeout(timer);
        }

        function finish(error) {
          if (finished) return;
          finished = true;

          cleanup();

          if (error) {
            reject(error);
          } else {
            resolve();
          }
        }

        function atDestination() {
          return (
            Math.abs(map.getZoom() - zoom) < 0.01 &&
            map.distance(map.getCenter(), target) < 10
          );
        }

        function onMoveEnd() {
          if (atDestination()) {
            finish();
          }
        }

        function cancel() {
          finish(abortError());
        }

        if (atDestination()) {
          resolve();
          return;
        }

        map.on("moveend", onMoveEnd);
        signal.addEventListener("abort", cancel, { once: true });

        /*
         * If an animation is interrupted or moveend is missed,
         * finish at the requested destination rather than
         * falsely declaring arrival somewhere else.
         */
        timer = setTimeout(() => {
          if (signal.aborted) {
            cancel();
            return;
          }

          map.off("moveend", onMoveEnd);
          map.stop();
          map.setView(target, zoom, { animate: false });
          finish();
        }, reducedMotion ? 150 : duration * 1000 + 800);

        if (reducedMotion) {
          map.setView(target, zoom, { animate: false });
          onMoveEnd();
        } else {
          map.flyTo(target, zoom, {
            duration,
            easeLinearity: 0.3
          });
        }
      });
    }

    async function flyBetweenCountries(session, destination) {
      const signal = session.controller.signal;
      const padding = L.point(40, 40);

      const sourceBounds = nationalBounds[session.current.country];
      const targetBounds = nationalBounds[destination.country];

      await flyToView(
        sourceBounds.getCenter(),
        map.getBoundsZoom(sourceBounds, false, padding),
        1.4,
        signal
      );

      checkSession(session);

      await flyToView(
        targetBounds.getCenter(),
        map.getBoundsZoom(targetBounds, false, padding),
        2.5,
        signal
      );

      checkSession(session);

      // 3. Zoom into the destination, allowing room for the card.
      checkSession(session);

      card.classList.remove("is-travel-compact");

      await flyToView(
        centerForCard(destination, SETTINGS.landingZoom),
        SETTINGS.landingZoom,
        1.8,
        signal
      );
    }

    // --------------------------------------------------
    // Image display
    // --------------------------------------------------

    function resetImageStyles() {
      imageLayers.forEach(image => {
        image.style.removeProperty("transition-duration");
        image.style.removeProperty("transition-timing-function");
        image.style.opacity = "0";
      });
    }

    function showFirstImage(session, url, label) {
      resetImageStyles();

      session.front = 0;

      const image = imageLayers[session.front];

      image.src = url;
      image.alt = label;
      image.style.transitionDuration = `${fadeMs}ms`;
      image.style.opacity = "1";

      imageInfo.textContent = label;
    }

    async function crossfade(session, url, label) {
      checkSession(session);

      const next = 1 - session.front;
      const incoming = imageLayers[next];
      const outgoing = imageLayers[session.front];

      incoming.style.opacity = "0";
      incoming.style.transitionDuration = `${fadeMs}ms`;
      incoming.style.removeProperty("transition-timing-function");

      outgoing.style.transitionDuration = `${fadeMs}ms`;
      outgoing.style.removeProperty("transition-timing-function");

      incoming.src = url;
      incoming.alt = label;

      await pause(30, session.controller.signal);
      checkSession(session);

      incoming.style.opacity = "1";
      outgoing.style.opacity = "0";

      imageInfo.textContent = label;
      session.front = next;

      await pause(fadeMs, session.controller.signal);
      checkSession(session);
    }

    // --------------------------------------------------
    // Stage A: keyword matching
    // --------------------------------------------------

    function buildTagWeights() {
      const records = [...photos, ...remixes];
      const frequencies = new Map();

      for (const record of records) {
        for (const tag of new Set(record.tags || [])) {
          frequencies.set(
            tag,
            (frequencies.get(tag) || 0) + 1
          );
        }
      }

      tagWeights = new Map();

      for (const [tag,  frequency] of frequencies) {
        tagWeights.set(
          tag,
          Math.log((records.length + 1) / (frequency + 1)) + 1
        );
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

      let shared = 0;
      let total = 0;

      for (const tag of union) {
        const weight = tagWeights.get(tag) || 1;

        total += weight;

        if (firstTags.has(tag) && secondTags.has(tag)) {
          shared += weight;
        }
      }

      return shared / total;
    }

    function chooseRelated(pool, scoreFunction, history, category) {
      if (!pool.length) {
        throw new Error("No matching images are available.");
      }

      const fresh = pool.filter(item =>
        !history.includes(item.id)
      );

      const candidates = fresh.length ? fresh : pool;

      let ranked = candidates
        .map(item => ({
          item,
          score: scoreFunction(item)
        }))
        .filter(result =>
          Number.isFinite(result.score) && result.score > 0
        )
        .sort((a, b) => b.score - a.score);

      if (!ranked.length) {
        const sameCategory = candidates.filter(
          item => item.category === category
        );

        const fallback = sameCategory.length
          ? sameCategory
          : candidates;

        return fallback[
          Math.floor(Math.random() * fallback.length)
        ];
      }

      const [bestMatch] = ranked;

      ranked = ranked
        .filter(result =>
          result.score >= bestMatch.score * SETTINGS.scoreCutoff
        )
        .slice(0, SETTINGS.shortlistSize);

      const weights = ranked.map(result => result.score ** 2);

      const total = weights.reduce(
        (sum, weight) => sum + weight,
        0
      );

      let ticket = Math.random() * total;

      for (let index = 0; index < ranked.length; index++) {
        ticket -= weights[index];

        if (ticket <= 0) {
          return ranked[index].item;
        }
      }

      return ranked[ranked.length - 1].item;
    }

    // --------------------------------------------------
    // Stage B: visual candidate matching
    // --------------------------------------------------

    function visualCandidateScores(
      entries,
      recordsById,
      keywordScore,
      isEligible = () => true
    ) {
      const candidates = [];

      for (const entry of entries || []) {
        const record = recordsById.get(entry.id);

        if (
          record &&
          isEligible(record) &&
          Number.isFinite(entry.similarity)
        ) {
          candidates.push({
            record,
            visual: entry.similarity,
            keyword: keywordScore(record)
          });
        }
      }

      if (!candidates.length) {
        return {
          pool: [],
          scores: new Map()
        };
      }

      const visualValues = candidates.map(item => item.visual);
      const keywordValues = candidates.map(item => item.keyword);

      const visualMin = Math.min(...visualValues);
      const visualMax = Math.max(...visualValues);

      const keywordMin = Math.min(...keywordValues);
      const keywordMax = Math.max(...keywordValues);

      function normalize(value, minimum, maximum) {
        const range = maximum - minimum;

        /*
         * Equal values provide no ranking information.
         * Give all candidates a neutral score so a singleton
         * or tied list remains a valid visual match.
         */
        return range < 1e-9
          ? 0.5
          : (value - minimum) / range;
      }

      const scores = new Map();

      for (const candidate of candidates) {
        const visual = normalize(
          candidate.visual,
          visualMin,
          visualMax
        );

        const keyword = normalize(
          candidate.keyword,
          keywordMin,
          keywordMax
        );

        scores.set(
          candidate.record.id,
          SETTINGS.visualWeight * visual +
          SETTINGS.keywordWeight * keyword
        );
      }

      return {
        pool: candidates.map(item => item.record),
        scores
      };
    }

    function pickRemix(session) {
      const entries =
        visualMatches?.photoToRemix?.[session.current.id];

      if (entries?.length) {
        const matched = visualCandidateScores(
          entries,
          remixesById,
          remix => tagSimilarity(session.current, remix)
        );

        if (matched.pool.length) {
          return chooseRelated(
            matched.pool,
            remix => matched.scores.get(remix.id) || 0,
            recentRemixes,
            session.current.category
          );
        }
      }

      return chooseRelated(
        remixes,
        remix => tagSimilarity(session.current, remix),
        recentRemixes,
        session.current.category
      );
    }

    function pickDestination(session) {
      const oppositeCountry =
        session.current.country === "JP" ? "FI" : "JP";

      const referenceRemix =
        session.activeRemix || session.current;

      function keywordContinuity(photo) {
        return (
          0.75 * tagSimilarity(referenceRemix, photo) +
          0.25 * tagSimilarity(session.current, photo)
        );
      }

      const entries =
        visualMatches?.remixToPhoto?.[referenceRemix.id]
          ?.[oppositeCountry];

      if (entries?.length) {
        const matched = visualCandidateScores(
          entries,
          photosById,
          keywordContinuity,

          // Cross-border travel is always compulsory.
          photo => photo.country === oppositeCountry
        );

        if (matched.pool.length) {
          return chooseRelated(
            matched.pool,
            photo => matched.scores.get(photo.id) || 0,
            recentPhotos,
            session.current.category
          );
        }
      }

      return chooseRelated(
        photos.filter(photo =>
          photo.country === oppositeCountry
        ),
        keywordContinuity,
        recentPhotos,
        session.current.category
      );
    }

    // --------------------------------------------------
    // Window lifecycle
    // --------------------------------------------------

    function closeCard() {
      if (activeSession) {
        activeSession.controller.abort();
      }

      activeSession = null;
      map.stop();

      resetImageStyles();
      card.classList.remove("is-traveling");
      card.classList.remove("is-travel-compact");
      card.hidden = true;


      hideAction();

      if (map.hasLayer(selectedPoint)) {
        map.removeLayer(selectedPoint);
      }
    }

    function handleError(error, session) {
      if (error.name === "AbortError") return;

      console.error("Aging Norths:", error);

      if (activeSession !== session) return;

      session.traveling = false;
      session.phase = "error";

      imageInfo.textContent =
        "This scene could not be loaded. Please close it and try another pin.";

      hideAction();
      positionCard();
    }

    async function openPhoto(photo) {
      closeCard();

      const session = {
        controller: new AbortController(),
        current: photo,
        activeRemix: null,
        phase: "loading",
        traveling: false,
        front: 0,
        cameraReady: null
      };

      activeSession = session;

      card.hidden = false;
      imageInfo.textContent = "Loading…";
      hideAction();

      selectedPoint
        .setLatLng([photo.lat, photo.lng])
        .addTo(map);

      positionCard();

      try {
        const zoom = Math.max(map.getZoom(), 15);

        /*
         * Recenter independently: the photograph does not
         * wait for the camera animation before appearing.
         */
        session.cameraReady = flyToView(
          centerForCard(photo, zoom),
          zoom,
          0.8,
          session.controller.signal
        ).catch(error => {
          if (error.name !== "AbortError") {
            console.warn("Camera movement:", error);
          }
        });

        const url = await loadImage(
          photo.image,
          session.controller.signal
        );

        checkSession(session);

        showFirstImage(session, url, photoLabel(photo));
        remember(recentPhotos, photo.id);

        positionCard();

        session.phase = "source";
        showAction("Put into remix");

      } catch (error) {
        handleError(error, session);
      }
    }

    async function presentRemix(session, item) {
      hideAction();
      session.phase = "loading";

      // Keep the current photograph visible while loading.
      const url = await loadImage(
        item.image,
        session.controller.signal
      );

      checkSession(session);

      await crossfade(
        session,
        url,
        "Generated using Remix LoRAs on Flux.1-dev"
      );

      session.activeRemix = item;
      remember(recentRemixes, item.id);

      await pause(
        SETTINGS.remixButtonDelayMs,
        session.controller.signal
      );

      checkSession(session);
      session.phase = "remix";

      const opposite = session.current.country === "JP"
        ? "Possible Finnish"
        : "Possible Japanese";

      showAction(`${opposite} Ingredients?`);
    }

    async function travelToInspiration(session) {
      hideAction();
      session.phase = "loading";

      const destination = pickDestination(session);

      // Preload without replacing the visible AI image.
      const url = await loadImage(
        destination.image,
        session.controller.signal
      );

      checkSession(session);

      /*
       * Prevent an unusually fast click from overlapping
       * international travel with the initial recentering.
       */
      if (session.cameraReady) {
        await session.cameraReady;
        checkSession(session);
      }

      session.traveling = true;
      session.phase = "traveling";
      positionCard();

      // Reveal more of the map during the continental journey.
      card.classList.add("is-travel-compact");


      const outgoingImage = imageLayers[session.front];
      const travelFadeMs = reducedMotion
        ? 0
        : SETTINGS.travelFadeMs;

      outgoingImage.style.transitionDuration =
        `${travelFadeMs}ms`;

      outgoingImage.style.transitionTimingFunction = "linear";

      // Apply the new transition before fading.
      void outgoingImage.offsetWidth;
      outgoingImage.style.opacity = "0";

      try {
        await Promise.all([
          flyBetweenCountries(session, destination),
          pause(travelFadeMs, session.controller.signal)
        ]);

        checkSession(session);

        outgoingImage.style.removeProperty("transition-duration");
        outgoingImage.style.removeProperty(
          "transition-timing-function"
        );

        session.current = destination;
        session.traveling = false;

        selectedPoint.setLatLng([
          destination.lat,
          destination.lng
        ]);

        positionCard();

        // Reveal the destination only after the camera arrives.
        await crossfade(
          session,
          url,
          photoLabel(destination)
        );

        remember(recentPhotos, destination.id);

        session.phase = "destination";

        if (SETTINGS.allowRepeatRemix) {
          showAction("Another Remix?");
        } else {
          hideAction();
        }

      } finally {
  if (activeSession === session) {
    card.classList.remove("is-travel-compact");

    // Keep the rest of your existing cleanup here unchanged.
    outgoingImage.style.removeProperty("transition-duration");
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

      actionButton.disabled = true;

      try {
        if (session.phase === "source") {
          await presentRemix(session, pickRemix(session));

        } else if (session.phase === "remix") {
          await travelToInspiration(session);

        } else if (
          session.phase === "destination" &&
          SETTINGS.allowRepeatRemix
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

    // --------------------------------------------------
    // Map introduction
    // --------------------------------------------------

    function initializeIntroduction() {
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

      function update() {
        const open = hovering || pinnedOpen;

        panel.hidden = !open;
        toggle.setAttribute("aria-expanded", String(open));
      }

      introduction.addEventListener("pointerenter", event => {
        if (event.pointerType !== "mouse") return;

        hovering = true;
        update();
      });

      introduction.addEventListener("pointerleave", event => {
        if (event.pointerType !== "mouse") return;

        hovering = false;
        update();
      });

      toggle.addEventListener("click", () => {
        pinnedOpen = !pinnedOpen;
        update();
      });

      document.addEventListener("click", event => {
        if (introduction.contains(event.target)) return;

        hovering = false;
        pinnedOpen = false;
        update();
      });

      document.addEventListener("keydown", event => {
        if (event.key !== "Escape") return;

        hovering = false;
        pinnedOpen = false;
        update();
      });

      introduction.addEventListener("focusout", () => {
        setTimeout(() => {
          if (
            !introduction.contains(document.activeElement) &&
            !hovering
          ) {
            pinnedOpen = false;
            update();
          }
        }, 0);
      });

      L.DomEvent.disableClickPropagation(introduction);
      L.DomEvent.disableScrollPropagation(introduction);

      update();
    }

    // --------------------------------------------------
    // Catalogue validation and startup
    // --------------------------------------------------

    function validateCatalogue(records, isPhoto) {
      if (!Array.isArray(records) || !records.length) {
        throw new Error("An image catalogue is empty or invalid.");
      }

      const ids = new Set();

      for (const record of records) {
        if (
          typeof record.id !== "string" ||
          typeof record.image !== "string" ||
          !record.image
        ) {
          throw new Error("An image entry has invalid metadata.");
        }

        if (ids.has(record.id)) {
          throw new Error(`Duplicate image ID: ${record.id}`);
        }

        ids.add(record.id);

        if (
          record.tags !== undefined &&
          !Array.isArray(record.tags)
        ) {
          throw new Error(`Invalid tags for ${record.id}`);
        }

        if (
          isPhoto &&
          (
            !Number.isFinite(record.lat) ||
            !Number.isFinite(record.lng) ||
            Math.abs(record.lat) > 90 ||
            Math.abs(record.lng) > 180 ||
            !["FI", "JP"].includes(record.country)
          )
        ) {
          throw new Error(`Invalid coordinates or country: ${record.id}`);
        }
      }
    }

    async function initialize() {
      try {
        [photos,  remixes] = await Promise.all([
          readJSON(SETTINGS.photoCatalogue),
          readJSON(SETTINGS.remixCatalogue)
        ]);

        validateCatalogue(photos, true);
        validateCatalogue(remixes, false);

        buildTagWeights();

        photosById = new Map(
          photos.map(photo => [photo.id, photo])
        );

        remixesById = new Map(
          remixes.map(remix => [remix.id, remix])
        );

        if (SETTINGS.useVisualMatching) {
          try {
            visualMatches = await readJSON(SETTINGS.visualMatches);

            if (
              !visualMatches?.photoToRemix ||
              !visualMatches?.remixToPhoto
            ) {
              throw new Error("Invalid visual matching file.");
            }

          } catch (error) {
            visualMatches = null;

            console.warn(
              "Visual matching unavailable; using keyword matching.",
              error
            );
          }
        }

        const pinIcon = L.divIcon({
          className: "photo-pin",
          html: "",
          iconSize: [24,  24],
          iconAnchor: [12, 12]
        });

        const markers = photos.map(photo => {
          const marker = L.marker(
            [photo.lat, photo.lng],
            {
              icon: pinIcon,
              title: photoLabel(photo),
              keyboard: true
            }
          );

          marker.on("click", () => openPhoto(photo));

          return marker;
        });

        markerGroup.addLayers(markers);

        if (pageMessage) {
          pageMessage.hidden = true;
        }

      } catch (error) {
        console.error("Aging Norths startup:", error);

        if (pageMessage) {
          pageMessage.hidden = false;
          pageMessage.textContent =
            "The exhibition could not load. Check the JSON files and paths.";
        }
      }
    }

    initializeIntroduction();
    initialize();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
