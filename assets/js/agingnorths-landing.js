"use strict";

(() => {
  // ----------------------------------------
  // Adjustable settings
  // ----------------------------------------

  const SETTINGS = {
  photoCatalogue: "images/norths/data/landing-photos.json",
  remixCatalogue: "images/norths/data/landing-remixes.json",

  stripItems: 24,

  finlandSpeed: 30,
  japanSpeed: 35,

  slideshowHoldMs: 3000,
  slideshowFadeMs: 1200
};


  const section = document.getElementById("norths-visual");

  if (!section) return;

  const finlandTrack = document.getElementById(
    "norths-finland-track"
  );

  const japanTrack = document.getElementById(
    "norths-japan-track"
  );

  const slideshow = document.getElementById(
    "norths-slideshow"
  );

  const slides = [
    document.getElementById("norths-slide-a"),
    document.getElementById("norths-slide-b")
  ];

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

  const beltRecords = [];

  // ----------------------------------------
  // Utilities
  // ----------------------------------------

  function wait(ms) {
    return new Promise(resolve => {
      setTimeout(resolve, ms);
    });
  }

  function shuffle(items) {
    const result = [...items];

    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));

      [result[i], result[j]] = [
        result[j],
        result[i]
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

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();

      image.onload = async () => {
        /*
         * Decode before revealing where supported.
         * A decode error does not necessarily mean
         * the image is unusable.
         */
        try {
          await image.decode();
        } catch {
          // The loaded image can still be displayed.
        }

        resolve(url);
      };

      image.onerror = () => {
        reject(new Error(`Could not load image: ${url}`));
      };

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

  function createStripImage(photo) {
    const image = document.createElement("img");

    image.className = "norths-strip-image";

    /*
     * Use thumbnails if your catalogue has them.
     * Otherwise use the regular display images.
     */
    image.src = photo.thumbnail || photo.image;

    image.alt = "";
    image.decoding = "async";
    image.fetchPriority = "low";
    image.draggable = false;

    return image;
  }

  function waitForStripImage(image) {
  return new Promise(resolve => {
    if (image.complete) {
      resolve();
      return;
    }

    let timer;

    function finish() {
      clearTimeout(timer);
      image.removeEventListener("load", finish);
      image.removeEventListener("error", finish);
      resolve();
    }

    image.addEventListener("load", finish);
    image.addEventListener("error", finish);

    // Do not block the animation indefinitely.
    timer = setTimeout(finish, 6000);
  });
}


  function buildBelt(track, photographs, speed) {
    if (!photographs.length) {
      console.warn("No photographs available for:", track.id);
      return;
    }

    const belt = track.parentElement;

    const tileSize = belt.clientHeight;

    const gap = parseFloat(
      getComputedStyle(section)
        .getPropertyValue("--norths-strip-gap")
    ) || 0;

    /*
     * Ensure the sequence is wider than the viewport,
     * including on large screens.
     */
    const minimumItems = Math.ceil(
      belt.clientWidth / (tileSize + gap)
    ) + 2;

    const requestedItems = Math.max(
      SETTINGS.stripItems,
      minimumItems
    );

    const shuffled = shuffle(photographs);

    const selected = Array.from(
      { length: requestedItems },
      (_, index) => shuffled[index % shuffled.length]
    );

    const firstGroup = document.createElement("div");
    firstGroup.className = "norths-track-group";

    selected.forEach(photo => {
      firstGroup.appendChild(createStripImage(photo));
    });

    // Identical second group creates a seamless loop.
    const secondGroup = firstGroup.cloneNode(true);

    track.replaceChildren(firstGroup, secondGroup);
    track.classList.remove("is-ready");

const images = Array.from(
  firstGroup.querySelectorAll("img")
);

Promise.all(
  images.map(waitForStripImage)
).then(() => {
  track.classList.add("is-ready");
});


    beltRecords.push({
      track,
      firstGroup,
      speed
    });
  }

  function updateBeltSpeeds() {
    beltRecords.forEach(record => {
      const width = record.firstGroup
        .getBoundingClientRect().width;

      const durationSeconds = width / record.speed;

      record.track.style.setProperty(
        "--norths-belt-duration",
        `${durationSeconds}s`
      );
    });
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

    async function nextLoadedImage() {
      /*
       * Skip broken paths, rather than replacing the
       * current image with an empty window.
       */
      const attempts = Math.min(images.length, 8);

      for (let attempt = 0; attempt < attempts; attempt++) {
        if (cursor >= queue.length) {
          queue = shuffle(images);
          cursor = 0;
        }

        const item = queue[cursor++];

        try {
          const url = await loadImage(item.image);
          return { item, url };
        } catch (error) {
          console.warn(error.message);
        }
      }

      throw new Error(
        "Could not load the next AI slideshow image. " +
        "Check the image paths in remixes.json."
      );
    }

    // First image.
    const first = await nextLoadedImage();

    slides[front].src = first.url;
    slides[front].style.opacity = "1";

    /*
     * Reduced-motion visitors receive a static
     * randomly selected AI image.
     */
    if (reducedMotion) return;

    while (section.isConnected) {
      /*
       * Preload the next image while the current
       * image is visible.
       *
       * Convert the promise to a result object so
       * a loading failure is handled explicitly.
       */
      const pending = nextLoadedImage().then(
        value => ({ value }),
        error => ({ error })
      );

      await wait(SETTINGS.slideshowHoldMs);
      await waitUntilVisible();

      const result = await pending;

      if (result.error) {
        console.warn(result.error.message);
        continue;
      }

      if (!section.isConnected) return;

      const next = 1 - front;

      slides[next].src = result.value.url;

      // Let the browser apply the incoming image.
      await wait(30);

      slides[next].style.opacity = "1";
      slides[front].style.opacity = "0";

      await wait(fadeMs);

      front = next;
    }
  }

  // ----------------------------------------
  // Visibility and resizing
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

  window.addEventListener(
    "resize",
    updateBeltSpeeds
  );

  // ----------------------------------------
  // Initialize
  // ----------------------------------------

  async function initialize() {
  updateVisibility();

  // Start the slideshow independently.
  const slideshowTask = readJSON(
    SETTINGS.remixCatalogue
  ).then(remixes => {
    const aiImages = remixes.filter(image =>
      typeof image.image === "string"
    );

    return startSlideshow(aiImages);

  }).catch(error => {
    console.error("AI slideshow:", error);
  });

  // Load the photo strips separately.
  const stripsTask = readJSON(
    SETTINGS.photoCatalogue
  ).then(photos => {
    const finnishPhotos = photos.filter(photo =>
      photo.country === "FI" &&
      typeof photo.image === "string"
    );

    const japanesePhotos = photos.filter(photo =>
      photo.country === "JP" &&
      typeof photo.image === "string"
    );

    buildBelt(
      finlandTrack,
      finnishPhotos,
      SETTINGS.finlandSpeed
    );

    buildBelt(
      japanTrack,
      japanesePhotos,
      SETTINGS.japanSpeed
    );

    updateBeltSpeeds();

  }).catch(error => {
    console.error("Photo strips:", error);
  });

  await Promise.allSettled([
    slideshowTask,
    stripsTask
  ]);
}

  initialize().catch(error => {
    /*
     * No visible text in this testing section.
     * Errors appear in the browser Console.
     */
    console.error("Norths landing section:", error);
  });
})();
