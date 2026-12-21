(() => {
  'use strict';
  const root = document.documentElement;
  const theme = document.getElementById('theme');
  const key = 'pn-download-theme';
  const paint = (light) => {
    root.dataset.theme = light ? 'light' : 'dark';
    document.querySelector('meta[name="theme-color"]').content = light ? '#F5F7F9' : '#050507';
    document.querySelector('meta[name="color-scheme"]').content = light ? 'light' : 'dark';
    theme.title = light ? 'Switch to dark mode' : 'Switch to light mode';
    theme.setAttribute('aria-label', theme.title);
  };
  let light = false;
  try { light = localStorage.getItem(key) === 'light'; } catch { /* Session only. */ }
  paint(light);
  theme.hidden = false;
  theme.addEventListener('click', () => {
    light = !light;
    if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // The latest selection wins when a new transition cancels an earlier one.
      document.startViewTransition(() => paint(light)).ready.catch(error => {
        if (error.name !== 'AbortError') throw error;
      });
    } else paint(light);
    try { localStorage.setItem(key, light ? 'light' : 'dark'); } catch { /* Session only. */ }
  });
  window.addEventListener('storage', (event) => {
    if (event.key !== key && event.key !== null) return;
    light = event.newValue === 'light';
    paint(light);
  });

  const copy = document.getElementById('copy');
  const digest = document.getElementById('digest');
  const state = document.getElementById('copy-state');
  const copied = 'ZIP hash copied.';
  const manual = 'Clipboard unavailable. Copy the selected hash manually.';
  const feedback = RFS.reserveLabel(state, copied, manual);
  let lastCopy = 0;
  copy.hidden = false;
  copy.addEventListener('click', async () => {
    const request = ++lastCopy;
    try {
      await navigator.clipboard.writeText(digest.textContent.trim());
      if (request !== lastCopy) return;
      state.removeAttribute('data-failed');
      feedback.textContent = copied;
    } catch {
      if (request !== lastCopy) return;
      state.setAttribute('data-failed', '');
      digest.focus();
      const range = document.createRange();
      range.selectNodeContents(digest);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      feedback.textContent = manual;
    }
  });
})();
