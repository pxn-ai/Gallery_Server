/**
 * Two-tier IntersectionObserver viewport-priority image scheduler.
 * Keeps visible viewport thumbnails at highest priority (?p=high, LIFO)
 * and preempts off-screen prefetches when scrolling quickly.
 */
const PROFILES = {
  conservative: { rootMargin: '200px 0px', maxConcurrency: 4 },
  balanced: { rootMargin: '450px 0px', maxConcurrency: 8 },
  aggressive: { rootMargin: '900px 0px', maxConcurrency: 8 },
};

let activeProfile = 'balanced';
let maxConcurrency = PROFILES.balanced.maxConcurrency;

const activeImageLoads = new Set();
const highImageQueue = [];
const nearImageQueue = [];
const trackedImages = new Set();

function removeFromQueue(queue, img) {
  const idx = queue.indexOf(img);
  if (idx !== -1) queue.splice(idx, 1);
}

function scheduleImageLoad(img, isHigh) {
  if (!img || img._loaded || !img._baseSrc) return;
  if (img._loading) return;

  if (isHigh) {
    removeFromQueue(nearImageQueue, img);
    if (!highImageQueue.includes(img)) highImageQueue.push(img);
  } else if (!highImageQueue.includes(img) && !nearImageQueue.includes(img)) {
    nearImageQueue.push(img);
  }
  pumpImageQueue();
}

function cancelOffscreenImage(img) {
  img._aborted = true;
  img._loading = false;
  if (img._loadTimer) {
    clearTimeout(img._loadTimer);
    img._loadTimer = null;
  }
  activeImageLoads.delete(img);
  img.onload = null;
  img.onerror = null;
  img.removeAttribute('src');
  img.dataset.src = img._baseSrc;
  if (img._nearView && !nearImageQueue.includes(img)) {
    nearImageQueue.push(img);
  }
}

function startImageLoad(img, isHigh) {
  img._aborted = false;
  img._loading = true;
  delete img.dataset.src;
  activeImageLoads.add(img);

  const finalize = (ok) => {
    if (img._aborted) return;
    img._loading = false;
    if (img._loadTimer) {
      clearTimeout(img._loadTimer);
      img._loadTimer = null;
    }
    activeImageLoads.delete(img);
    if (ok) {
      img._loaded = true;
      trackedImages.delete(img);
      img.classList.add('loaded');
      if (img.parentElement) img.parentElement.classList.remove('skeleton');
    } else if (img.parentElement) {
      img.parentElement.classList.remove('skeleton');
      img.parentElement.style.background = 'var(--bg-elevated)';
    }
    pumpImageQueue();
  };

  img.onload = () => finalize(true);
  img.onerror = () => finalize(false);
  img._loadTimer = setTimeout(() => finalize(false), 25000);

  try {
    img.fetchPriority = isHigh ? 'high' : 'low';
  } catch (_) {}

  const base = img._baseSrc;
  img.src = isHigh ? `${base}${base.includes('?') ? '&' : '?'}p=high` : base;
}

function pruneQueues() {
  for (let i = highImageQueue.length - 1; i >= 0; i--) {
    const img = highImageQueue[i];
    if (!img.isConnected || img._loaded || !img._inView) {
      highImageQueue.splice(i, 1);
      if (img.isConnected && !img._loaded && img._nearView && !nearImageQueue.includes(img)) {
        nearImageQueue.push(img);
      }
    }
    if (!img.isConnected) trackedImages.delete(img);
  }
  for (let i = nearImageQueue.length - 1; i >= 0; i--) {
    const img = nearImageQueue[i];
    if (!img.isConnected || img._loaded || !img._nearView) {
      nearImageQueue.splice(i, 1);
    }
    if (!img.isConnected) trackedImages.delete(img);
  }
}

function pumpImageQueue() {
  pruneQueues();

  if (highImageQueue.length > 0 && activeImageLoads.size >= maxConcurrency) {
    for (const activeImg of activeImageLoads) {
      if (!activeImg._inView) {
        cancelOffscreenImage(activeImg);
        if (activeImageLoads.size < maxConcurrency) break;
      }
    }
  }

  while (activeImageLoads.size < maxConcurrency) {
    if (highImageQueue.length > 0) {
      const img = highImageQueue.pop();
      startImageLoad(img, true);
    } else if (nearImageQueue.length > 0) {
      const img = nearImageQueue.shift();
      startImageLoad(img, false);
    } else {
      break;
    }
  }
}

const visibleImageObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      const img = entry.target;
      img._inView = entry.isIntersecting;
      if (entry.isIntersecting && !img._loaded) {
        scheduleImageLoad(img, true);
      }
    }
  },
  { rootMargin: '50px 0px' }
);

function createNearObserver(rootMargin) {
  return new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const img = entry.target;
        img._nearView = entry.isIntersecting;
        if (entry.isIntersecting && !img._loaded && !img._inView) {
          scheduleImageLoad(img, false);
        }
      }
    },
    { rootMargin }
  );
}

let nearImageObserver = createNearObserver(PROFILES.balanced.rootMargin);

export function configurePrefetchProfile(profileName) {
  const key = PROFILES[profileName] ? profileName : 'balanced';
  const cfg = PROFILES[key];
  maxConcurrency = Math.min(8, cfg.maxConcurrency);
  if (key === activeProfile) return;

  activeProfile = key;
  nearImageObserver.disconnect();
  nearImageObserver = createNearObserver(cfg.rootMargin);

  for (const img of trackedImages) {
    if (!img.isConnected || img._loaded) {
      trackedImages.delete(img);
      continue;
    }
    nearImageObserver.observe(img);
  }
  pumpImageQueue();
}

export function observeImages(container) {
  const imgs = (container || document).querySelectorAll('img[data-src]');
  imgs.forEach((img) => {
    if (!img._observed) {
      img._observed = true;
      img._baseSrc = img.dataset.src;
      trackedImages.add(img);
      visibleImageObserver.observe(img);
      nearImageObserver.observe(img);
    }
  });
}
