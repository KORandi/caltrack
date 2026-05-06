# caltrack

A minimal Progressive Web App for personal **weight tracking**. No login, no
backend, no analytics, no clutter. One screen. Designed for daily logging in
under 10 seconds.

> Just your weight, a chart, and a 7-day moving average. That's it.

## Features

- **Daily weight logging** — single number input, big save button.
- **Auto timestamp** (editable in the collapsible date / note panel).
- **Optional note** per entry.
- **7-day moving average** — true time-window average, not a fixed-N window.
- **Raw vs smoothed trend** — toggle either independently.
- **Linear-regression trend line** (optional) — projects 14 days forward.
- **Dashboard**: current weight, weekly average, trend direction, Δ vs 7 days ago.
- **Mobile-first dark UI** — single screen, no navigation.
- **CSV export** and **JSON backup / import** (merge or replace).
- **Fully offline** — service worker caches the entire app shell.
- **Installable PWA** — add to home screen on iOS / Android / desktop.

## Stack

- Vanilla HTML, CSS, JavaScript — no framework, no build step.
- Custom SVG chart — no Chart.js or other dependency.
- `localStorage` for persistence.
- Service worker for offline-first caching.

Total size: under 30 KB uncompressed.

## Project structure

```
caltrack/
├── index.html         # Markup
├── styles.css         # Dark-mode-first styles
├── app.js             # Storage, stats, SVG chart, import/export
├── manifest.json      # PWA manifest
├── service-worker.js  # Offline cache
├── icon.svg           # Vector icon
├── icon-192.png       # PWA icon (small)
└── icon-512.png       # PWA icon (large, maskable)
```

## Run locally

A service worker requires HTTP, not `file://`. The simplest options:

```bash
# Python (built-in)
python3 -m http.server 8080

# Node
npx serve .
```

Then open <http://localhost:8080>.

## Deploy to GitHub Pages

This repo is structured for **direct deployment** — no build step.

1. **Push** the repo to GitHub (the files at the root are what gets served).

2. **Enable Pages**:
   - Repo → **Settings** → **Pages**.
   - **Source**: *Deploy from a branch*.
   - **Branch**: `main` (or your chosen branch) and folder `/ (root)`.
   - Click **Save**.

3. **Wait ~30 seconds** then visit
   `https://<your-username>.github.io/<repo-name>/`.

4. **Install as a PWA**:
   - iOS Safari: Share → *Add to Home Screen*.
   - Android Chrome: ⋮ → *Install app*.
   - Desktop Chrome / Edge: install icon in the address bar.

### Custom domain or non-root path

The app uses **relative paths** everywhere (`./index.html`, `./app.js`, etc.),
so it works whether GitHub Pages serves it at the domain root
(`user.github.io`) or a sub-path (`user.github.io/caltrack/`). No config edits
needed.

### Updating the cached app

`service-worker.js` keys its cache by `CACHE_VERSION`. After deploying changes,
bump the version string (e.g. `caltrack-v1` → `caltrack-v2`) so installed
clients fetch the new assets on next open.

## Data

- All entries live in `localStorage` under the key `caltrack:entries:v1`.
- They never leave your device. There is no server.
- Use **↧** (export JSON) periodically for backup.
- Use **↥** (import JSON) on a new device to restore.
- Use **CSV** for spreadsheet analysis.

### Data shape

```json
{
  "id": 1714900000000,
  "ts": "2026-05-06T07:30:00.000Z",
  "weight": 78.4,
  "note": ""
}
```

## Implementation notes

- **Moving average is time-windowed.** For each entry at time *t*, the average
  is over every weight logged in the prior 7 calendar days. This is more
  honest than a fixed-N sliding window when logging cadence varies.
- **Trend direction** uses ordinary least-squares linear regression on the
  last 7 days. The arrow flips at a slope threshold of ±0.02 kg/day to avoid
  flickering on noise.
- **Prediction** regresses the last 30 days and projects 14 days forward as a
  dashed line. Off by default — turn on with the *Trend line* checkbox.
- **No build step, no dependencies.** Edit a file, refresh, done.

## Why?

Fitness apps are bloated. They want logins, subscriptions, daily streaks,
push notifications, and your social graph. This is a single screen that does
one thing: track your weight and show you the trend.

## License

MIT — see [LICENSE](LICENSE).
