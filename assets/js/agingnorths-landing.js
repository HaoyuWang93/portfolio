"use strict";

(() => {
  function start() {
    // ----------------------------------------
    // Settings
    // ----------------------------------------

    const SETTINGS = {
      photoCatalogue: "images/norths/data/landing-photos.json",
      remixCatalogue: "images/norths/data/landing-remixes.json",

      stripItems: 16,
      finlandSpeed: 30,
      japanSpeed: 35,

      slideshowHoldMs: 4000,
      slideshowFadeMs: 1200,

      imageTimeoutMs: 15000,
      stripConcurrency: 4
    };

    const section = document.getElementById("norths-visual");

    if (!section) return;

    const finlandTrack = document.getElementById(
      "norths-finland-track"
    );

    const japanTrack = document.getElementById(
      "norths-japan-track"
    );

    const slides = [
      document.getElementById("norths-slide-a"),
      document.getElementById("norths-slide-b")
    ];

    if (
      !finlandTrack ||
      !japanTrack ||
      slides.some(image => !image)
    ) {
      console.error("Norths landing: required elements are missing.");
      return;
    }

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    const fadeMs = reducedMotion
      ? 0
      : SETTINGS.slideshowFadeMs;

    section.style.setProperty(
      "--norths-slide-fade",
      `${fadeMs}ms`
    );

    const belts = [];

    // ----------------------------------------
    // Utilities
    // ----------------------------------------

    function wait(ms) {
      return new Promise(resolve => setTimeout(resolve, ms));
    }

    function shuffle(items) {
      const result = [...items];

      for (let index = result.length - 1; index > 0; index--) {
        const other = Math.floor(Math.random() * (index + 1));

        [result[index], result[other]] = [
          result[other],
          result[index]
        ];
      }

      return result;
    }

    async function readJSON(path) {
      const response = await fetch(path);

      if (!response.ok) {
        throw new Error(
          `Could not load ${path}: HTTP ${response.status}`
        );
      }

      const data = await response.json();

      if (!Array.isArray(data)) {
        throw new Error(`${path} must contain a JSON array.`);
      }

      return data;
    }

    function loadImage(url, priority = "auto") {
      return new Promise((resolve, reject) => {
        const image = new Image();

        image.decoding = "async";
        image.fetchPriority = priority;

        let finished = false;
        let timer;

        function finish(error) {
          if (finished) return;
          finished = true;

          clearTimeout(timer);
          image.onload = null;
          image.onerror = null;

          if (error) {
            image.removeAttribute("src");
            reject(error);
          } else {
            resolve(url);
          }
        }

        image.onload = async () => {
          try {
            await image.decode();
          } catch {
            // Keep a successfully loaded image usable.
          }

          finish();
        };

        image.onerror = () => {
          finish(new Error(`Could not load image: ${url}`));
        };

        timer = setTimeout(() => {
          finish(new Error(`Image loading timed out: ${url}`));
        }, SETTINGS.imageTimeoutMs);

        image.src = url;
      });
    }

    function waitUntilVisible() {
      if (!document.hidden) {
        return Promise.resolve();
      }

      return new Promise(resolve => {
        function onVisibilityChange() {
          if (!document.hidden) {
            document.removeEventListener(
              "visibilitychange",
              onVisibilityChange
            );

            resolve();
          }
        }

        document.addEventListener(
          "visibilitychange",
          onVisibilityChange
        );
      });
    }

    // ----------------------------------------
    // Photo strips
    // ----------------------------------------

    function requiredStripItems(track) {
      const belt = track.parentElement;
      const tileSize = belt.clientHeight;

      const gap = parseFloat(
        getComputedStyle(section)
          .getPropertyValue("--norths-strip-gap")
      ) || 0;

      const minimum = Math.ceil(
        belt.clientWidth / Math.max(1, tileSize + gap)
      ) + 2;

      return Math.max(SETTINGS.stripItems, minimum);
    }

    function createStripImage(url) {
      const image = document.createElement("img");

      image.className = "norths-strip-image";
      image.alt = "";
      image.decoding = "async";
      image.fetchPriority = "low";
      image.draggable = false;
      image.src = url;

      return image;
    }

    function updateBeltSpeed(belt) {
      const width = belt.firstGroup.getBoundingClientRect().width;

      if (width > 0) {
        belt.track.style.setProperty(
          "--norths-belt-duration",
          `${width / belt.speed}s`
        );
      }
    }

    function renderBelt(belt) {
      const count = requiredStripItems(belt.track);

      const firstGroup = document.createElement("div");
      firstGroup.className = "norths-track-group";

      /*
       * Repeat loaded thumbnails when necessary to ensure
       * the sequence remains wider than the viewport.
       */
      for (let index = 0; index < count; index++) {
        const url = belt.urls[index % belt.urls.length];
        firstGroup.appendChild(createStripImage(url));
      }

      const secondGroup = firstGroup.cloneNode(true);

      belt.track.replaceChildren(firstGroup, secondGroup);

      belt.firstGroup = firstGroup;
      belt.renderedCount = count;

      updateBeltSpeed(belt);
      belt.track.classList.add("is-ready");
    }

    async function buildBelt(track, photographs, speed) {
      if (!photographs.length) {
        console.warn("No photographs available for:", track.id);
        return;
      }

      track.classList.remove("is-ready");

      const count = Math.min(
        photographs.length,
        requiredStripItems(track)
      );

      const selected = shuffle(photographs).slice(0, count);
      const loaded = new Array(selected.length);

      let cursor = 0;

      async function worker() {
        while (cursor < selected.length && section.isConnected) {
          const index = cursor++;
          const photo = selected[index];
          const url = photo.thumbnail || photo.image;

          try {
            loaded[index] = await loadImage(url, "low");
          } catch (error) {
            console.warn(error.message);
          }
        }
      }

      const workerCount = Math.min(
        SETTINGS.stripConcurrency,
        selected.length
      );

      await Promise.all(
        Array.from({ length: workerCount }, () => worker())
      );

      if (!section.isConnected) return;

      const urls = loaded.filter(Boolean);

      if (!urls.length) {
        console.warn("No strip images could load for:", track.id);
        return;
      }

      const belt = {
        track,
        speed,
        urls,
        firstGroup: null,
        renderedCount: 0
      };

      belts.push(belt);
      renderBelt(belt);
    }

    function updateBeltSizes() {
      for (const belt of belts) {
        const needed = requiredStripItems(belt.track);

        if (needed !== belt.renderedCount) {
          renderBelt(belt);
        } else {
          updateBeltSpeed(belt);
        }
      }
    }

    // ----------------------------------------
    // AI slideshow
    // ----------------------------------------

    async function startSlideshow(images) {
      if (!images.length) {
        console.warn("No AI images available.");
        return;
      }

      let queue = shuffle(images);
      let cursor = 0;
      let front = 0;
      let previousId = null;

      // Avoid retrying known failed files throughout the same visit.
      const failedIds = new Set();

      async function nextLoadedImage() {
        const available = images.filter(image =>
          !failedIds.has(image.id)
        );

        if (!available.length) {
          throw new Error("No usable slideshow images remain.");
        }

        const attempts = Math.min(available.length, 8);

        let attempted = 0;
        let checked = 0;

        while (
          attempted < attempts &&
          checked < images.length * 2
        ) {
          if (cursor >= queue.length) {
            queue = shuffle(images);
            cursor = 0;
          }

          const item = queue[cursor++];
          checked++;

          if (failedIds.has(item.id)) continue;

          // Avoid immediately repeating the same image.
          if (
            item.id === previousId &&
            available.length > 1
          ) {
            continue;
          }

          attempted++;

          try {
            const url = await loadImage(item.image);
            return { item, url };

          } catch (error) {
            failedIds.add(item.id);
            console.warn(error.message);
          }
        }

        throw new Error(
          "Could not load the next slideshow image. Check its paths."
        );
      }

      /*
       * If HTML already supplies an opening image,
       * it stays visible while this first random image loads.
       */
      const first = await nextLoadedImage();

      slides[front].src = first.url;
      slides[front].style.opacity = "1";
      slides[1 - front].style.opacity = "0";

      previousId = first.item.id;

      // Respect reduced-motion preferences with a static random image.
      if (reducedMotion) return;

      while (section.isConnected) {
        await waitUntilVisible();

        // Preload during the current image's display period.
        const pending = nextLoadedImage().then(
          value => ({ value }),
          error => ({ error })
        );

        await wait(SETTINGS.slideshowHoldMs);
        await waitUntilVisible();

        const result = await pending;

        if (!section.isConnected) return;

        if (result.error) {
          console.warn(result.error.message);

          const usable = images.some(image =>
            !failedIds.has(image.id)
          );

          if (!usable) return;

          continue;
        }

        const next = 1 - front;

        slides[next].src = result.value.url;

        await wait(30);

        slides[next].style.opacity = "1";
        slides[front].style.opacity = "0";

        await wait(fadeMs);

        front = next;
        previousId = result.value.item.id;
      }
    }

    // ----------------------------------------
    // Visibility and responsive sizing
    // ----------------------------------------

    function updateVisibility() {
      section.classList.toggle(
        "is-paused",
        document.hidden
      );
    }

    document.addEventListener(
      "visibilitychange",
      updateVisibility
    );

    let resizeTimer;

    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);

      resizeTimer = setTimeout(
        updateBeltSizes,
        100
      );
    });

    // ----------------------------------------
    // Independent startup tasks
    // ----------------------------------------

    updateVisibility();

    readJSON(SETTINGS.photoCatalogue)
      .then(async photos => {
        const usable = photos.filter(photo =>
          typeof photo.image === "string" &&
          photo.image
        );

        await Promise.all([
          buildBelt(
            finlandTrack,
            usable.filter(photo => photo.country === "FI"),
            SETTINGS.finlandSpeed
          ),

          buildBelt(
            japanTrack,
            usable.filter(photo => photo.country === "JP"),
            SETTINGS.japanSpeed
          )
        ]);
      })
      .catch(error => {
        console.error("Photo strips:", error);
      });

    readJSON(SETTINGS.remixCatalogue)
      .then(remixes => {
        const usable = remixes.filter(image =>
          typeof image.image === "string" &&
          image.image
        );

        return startSlideshow(usable);
      })
      .catch(error => {
        console.error("AI slideshow:", error);
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();