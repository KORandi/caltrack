/* caltrack — minimal local-first weight tracker.
 *
 * No framework, no bundler. Single file split into:
 *   1. Storage          — localStorage CRUD
 *   2. Stats            — moving average, regression, deltas
 *   3. Chart            — vanilla SVG renderer (raw, smoothed, prediction)
 *   4. Render           — dashboard, list, form
 *   5. Import/Export    — JSON, CSV
 *   6. Init             — wire DOM events, register service worker
 *
 * Data shape:
 *   { id: number, ts: ISO-string, weight: number, note: string }
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'caltrack:entries:v1';
  const DAY_MS = 86400000;

  // ──────────────────────────────────────────────────────────────────────────
  // 1. Storage
  // ──────────────────────────────────────────────────────────────────────────

  function loadEntries() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function saveEntries(entries) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  }

  function addEntry(partial) {
    const entries = loadEntries();
    const entry = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      ts: partial.ts || new Date().toISOString(),
      weight: Number(partial.weight),
      note: partial.note || ''
    };
    entries.push(entry);
    entries.sort((a, b) => new Date(a.ts) - new Date(b.ts));
    saveEntries(entries);
    return entry;
  }

  function deleteEntry(id) {
    saveEntries(loadEntries().filter(e => e.id !== id));
  }

  function wipeAll() {
    localStorage.removeItem(STORAGE_KEY);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // 2. Stats
  // ──────────────────────────────────────────────────────────────────────────

  /* 7-day moving average, computed by *time window* rather than by index.
   * For each entry, we look back 7 calendar days and average every weight in
   * that window. This is more honest than an N-sample window because daily
   * cadence varies (some days have 0 entries, some have multiple).
   * If multiple entries fall on the same day, all of them count.
   */
  function movingAverage(entries, windowDays = 7) {
    return entries.map((e, i) => {
      const end = new Date(e.ts).getTime();
      const start = end - windowDays * DAY_MS;
      let sum = 0, n = 0;
      // Walk backwards from i; entries are sorted ascending by ts.
      for (let j = i; j >= 0; j--) {
        const t = new Date(entries[j].ts).getTime();
        if (t < start) break;
        sum += entries[j].weight;
        n++;
      }
      return n ? sum / n : e.weight;
    });
  }

  /* Ordinary least-squares linear regression on (x, y).
   * Returns { slope, intercept } such that y ≈ slope*x + intercept.
   * x is in days since the first entry to keep the slope unit-meaningful
   * (kg per day). Returns null when there are <2 points or x is constant.
   */
  function linearRegression(points) {
    const n = points.length;
    if (n < 2) return null;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [x, y] of points) {
      sx += x; sy += y; sxx += x * x; sxy += x * y;
    }
    const denom = n * sxx - sx * sx;
    if (denom === 0) return null;
    const slope = (n * sxy - sx * sy) / denom;
    const intercept = (sy - slope * sx) / n;
    return { slope, intercept };
  }

  /* Find the latest entry on or before a given timestamp. Used for "delta
   * vs 7 days ago" — we don't require an exact entry on that date, just the
   * most recent measurement before the cutoff. */
  function entryAtOrBefore(entries, targetTs) {
    let found = null;
    for (const e of entries) {
      if (new Date(e.ts).getTime() <= targetTs) found = e;
      else break;
    }
    return found;
  }

  function computeDashboard(entries) {
    if (entries.length === 0) return null;
    const last = entries[entries.length - 1];
    const lastTs = new Date(last.ts).getTime();

    const weekStart = lastTs - 7 * DAY_MS;
    const inWeek = entries.filter(e => new Date(e.ts).getTime() >= weekStart);
    const weekAvg = inWeek.reduce((s, e) => s + e.weight, 0) / inWeek.length;

    const weekAgo = entryAtOrBefore(entries, lastTs - 7 * DAY_MS);
    const delta = weekAgo ? last.weight - weekAgo.weight : null;

    // Trend: regress last 7 calendar days; sign of slope decides direction.
    const recent = inWeek.map(e => [
      (new Date(e.ts).getTime() - weekStart) / DAY_MS,
      e.weight
    ]);
    const reg = linearRegression(recent);
    let trend = 'flat';
    if (reg) {
      if (reg.slope > 0.02) trend = 'up';
      else if (reg.slope < -0.02) trend = 'down';
    }

    return {
      current: last.weight,
      currentDate: last.ts,
      weekAvg,
      delta,
      trend,
      slopePerDay: reg ? reg.slope : 0
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // 3. Chart (vanilla SVG)
  // ──────────────────────────────────────────────────────────────────────────

  const NS = 'http://www.w3.org/2000/svg';
  function el(tag, attrs = {}) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  }

  function renderChart(container, entries, opts) {
    container.innerHTML = '';
    if (entries.length === 0) return;

    const W = container.clientWidth || 320;
    const H = container.clientHeight || 220;
    const PAD_L = 36, PAD_R = 12, PAD_T = 12, PAD_B = 22;
    const innerW = W - PAD_L - PAD_R;
    const innerH = H - PAD_T - PAD_B;

    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });

    const xs = entries.map(e => new Date(e.ts).getTime());
    const ys = entries.map(e => e.weight);
    const smoothed = movingAverage(entries, 7);

    // Optional 14-day forward projection from last 30 days of data.
    let predLine = null;
    if (opts.showPrediction) {
      const cutoff = xs[xs.length - 1] - 30 * DAY_MS;
      const recent = entries
        .filter(e => new Date(e.ts).getTime() >= cutoff)
        .map(e => [(new Date(e.ts).getTime() - xs[0]) / DAY_MS, e.weight]);
      const reg = linearRegression(recent);
      if (reg) {
        const x0 = (xs[0] - xs[0]) / DAY_MS;
        const x1 = (xs[xs.length - 1] - xs[0]) / DAY_MS + 14;
        predLine = [
          [xs[0], reg.slope * x0 + reg.intercept],
          [xs[0] + x1 * DAY_MS, reg.slope * x1 + reg.intercept]
        ];
      }
    }

    // Domain calculation — include prediction endpoints if shown.
    const xMin = xs[0];
    const xMax = predLine ? Math.max(xs[xs.length - 1], predLine[1][0]) : xs[xs.length - 1];
    const xRange = Math.max(xMax - xMin, DAY_MS); // never zero

    const yPool = [...ys, ...smoothed];
    if (predLine) yPool.push(predLine[0][1], predLine[1][1]);
    let yMin = Math.min(...yPool);
    let yMax = Math.max(...yPool);
    const yPad = Math.max((yMax - yMin) * 0.1, 0.5);
    yMin -= yPad; yMax += yPad;
    const yRange = yMax - yMin || 1;

    const sx = t => PAD_L + ((t - xMin) / xRange) * innerW;
    const sy = w => PAD_T + (1 - (w - yMin) / yRange) * innerH;

    // Y-axis gridlines (4 ticks)
    for (let i = 0; i <= 4; i++) {
      const v = yMin + (yRange * i) / 4;
      const y = sy(v);
      svg.appendChild(el('line', {
        x1: PAD_L, x2: W - PAD_R, y1: y, y2: y,
        stroke: '#262b33', 'stroke-width': 1
      }));
      const t = el('text', {
        x: PAD_L - 6, y: y + 4,
        'text-anchor': 'end', 'font-size': 10, fill: '#8a93a0'
      });
      t.textContent = v.toFixed(1);
      svg.appendChild(t);
    }

    // X-axis labels: first, middle, last
    const labelTimes = [xs[0], xs[Math.floor(xs.length / 2)], xs[xs.length - 1]];
    for (const t of labelTimes) {
      const lbl = el('text', {
        x: sx(t), y: H - 6,
        'text-anchor': 'middle', 'font-size': 10, fill: '#8a93a0'
      });
      lbl.textContent = formatShortDate(new Date(t));
      svg.appendChild(lbl);
    }

    function pathFrom(points) {
      return points
        .map((p, i) => (i === 0 ? 'M' : 'L') + sx(p[0]) + ',' + sy(p[1]))
        .join(' ');
    }

    // Smoothed line — drawn first so the raw points sit on top.
    if (opts.showSmoothed) {
      const pts = entries.map((e, i) => [new Date(e.ts).getTime(), smoothed[i]]);
      svg.appendChild(el('path', {
        d: pathFrom(pts),
        fill: 'none', stroke: '#5ab1d1', 'stroke-width': 2.5,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round'
      }));
    }

    // Raw line + dots
    if (opts.showRaw) {
      const pts = entries.map((e, i) => [xs[i], ys[i]]);
      svg.appendChild(el('path', {
        d: pathFrom(pts),
        fill: 'none', stroke: '#5ad17e', 'stroke-width': 1.5,
        'stroke-opacity': 0.7
      }));
      for (const [x, y] of pts) {
        svg.appendChild(el('circle', {
          cx: sx(x), cy: sy(y), r: 2.5, fill: '#5ad17e'
        }));
      }
    }

    // Prediction line — dashed
    if (predLine) {
      svg.appendChild(el('path', {
        d: pathFrom(predLine),
        fill: 'none', stroke: '#d18f5a', 'stroke-width': 1.5,
        'stroke-dasharray': '4 4'
      }));
    }

    container.appendChild(svg);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // 4. Render
  // ──────────────────────────────────────────────────────────────────────────

  const $ = sel => document.querySelector(sel);

  const ui = {
    statCurrent:     $('#stat-current'),
    statCurrentDate: $('#stat-current-date'),
    statAvg:         $('#stat-avg'),
    statTrend:       $('#stat-trend'),
    statTrendSub:    $('#stat-trend-sub'),
    statDelta:       $('#stat-delta'),
    chart:           $('#chart'),
    chartEmpty:      $('#chart-empty'),
    list:            $('#entry-list'),
    count:           $('#entry-count'),
    toggleSmooth:    $('#toggle-smooth'),
    toggleRaw:       $('#toggle-raw'),
    togglePred:      $('#toggle-pred'),
    form:            $('#entry-form'),
    fWeight:         $('#f-weight'),
    fDate:           $('#f-date'),
    fNote:           $('#f-note')
  };

  function formatNumber(n, digits = 1) {
    return Number.isFinite(n) ? n.toFixed(digits) : '—';
  }

  function formatShortDate(d) {
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  function formatDateTime(iso) {
    const d = new Date(iso);
    const today = new Date();
    const sameDay = d.toDateString() === today.toDateString();
    const time = d.toTimeString().slice(0, 5);
    return sameDay ? `Today ${time}` : `${d.toLocaleDateString()} ${time}`;
  }

  function trendArrow(trend) {
    if (trend === 'up') return '↑';
    if (trend === 'down') return '↓';
    return '→';
  }

  function renderDashboard(entries) {
    const stats = computeDashboard(entries);
    if (!stats) {
      ui.statCurrent.textContent = '—';
      ui.statCurrentDate.textContent = '';
      ui.statAvg.textContent = '—';
      ui.statTrend.textContent = '—';
      ui.statTrendSub.textContent = '7-day';
      ui.statDelta.textContent = '—';
      ui.statDelta.className = 'card-value';
      return;
    }

    ui.statCurrent.textContent = formatNumber(stats.current);
    ui.statCurrentDate.textContent = formatDateTime(stats.currentDate);
    ui.statAvg.textContent = formatNumber(stats.weekAvg);

    ui.statTrend.textContent = trendArrow(stats.trend);
    ui.statTrend.className = 'card-value ' + stats.trend;
    ui.statTrendSub.textContent = `${(stats.slopePerDay * 7).toFixed(2)} kg/wk`;

    if (stats.delta == null) {
      ui.statDelta.textContent = '—';
      ui.statDelta.className = 'card-value';
    } else {
      const sign = stats.delta > 0 ? '+' : '';
      ui.statDelta.textContent = sign + formatNumber(stats.delta);
      ui.statDelta.className = 'card-value ' + (stats.delta > 0.05 ? 'up' : stats.delta < -0.05 ? 'down' : 'flat');
    }
  }

  function renderList(entries) {
    ui.list.innerHTML = '';
    ui.count.textContent = `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`;

    // Show newest first, capped to 30 in the UI to keep it light.
    const recent = entries.slice().reverse().slice(0, 30);
    for (const e of recent) {
      const li = document.createElement('li');

      const date = document.createElement('span');
      date.className = 'date';
      date.textContent = formatDateTime(e.ts);

      const w = document.createElement('span');
      w.className = 'weight';
      w.textContent = `${formatNumber(e.weight)} kg`;

      const del = document.createElement('button');
      del.className = 'del';
      del.title = 'Delete';
      del.textContent = '×';
      del.addEventListener('click', () => {
        deleteEntry(e.id);
        rerender();
      });

      li.appendChild(date);
      li.appendChild(w);
      li.appendChild(del);
      if (e.note) {
        const n = document.createElement('span');
        n.className = 'note';
        n.textContent = e.note;
        li.appendChild(n);
      }
      ui.list.appendChild(li);
    }
  }

  function renderAll(entries) {
    renderDashboard(entries);
    renderList(entries);

    if (entries.length === 0) {
      ui.chart.classList.add('hidden');
      ui.chartEmpty.classList.add('show');
      ui.chart.innerHTML = '';
    } else {
      ui.chart.classList.remove('hidden');
      ui.chartEmpty.classList.remove('show');
      renderChart(ui.chart, entries, {
        showRaw: ui.toggleRaw.checked,
        showSmoothed: ui.toggleSmooth.checked,
        showPrediction: ui.togglePred.checked
      });
    }
  }

  function rerender() {
    renderAll(loadEntries());
  }

  // ──────────────────────────────────────────────────────────────────────────
  // 5. Import / Export
  // ──────────────────────────────────────────────────────────────────────────

  function download(name, mime, content) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportCSV() {
    const entries = loadEntries();
    const header = 'date,weight_kg,note';
    const escape = v => {
      if (v == null) return '';
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = entries.map(e =>
      [e.ts, e.weight, e.note || ''].map(escape).join(',')
    );
    download(`caltrack-${todayStamp()}.csv`, 'text/csv', [header, ...rows].join('\n'));
  }

  function exportJSON() {
    const payload = {
      app: 'caltrack',
      version: 1,
      exportedAt: new Date().toISOString(),
      entries: loadEntries()
    };
    download(`caltrack-${todayStamp()}.json`, 'application/json', JSON.stringify(payload, null, 2));
  }

  function importJSON(text) {
    let data;
    try { data = JSON.parse(text); }
    catch { alert('Invalid JSON file.'); return; }

    const incoming = Array.isArray(data) ? data : data.entries;
    if (!Array.isArray(incoming)) { alert('No entries found in file.'); return; }

    const choice = confirm(
      `Found ${incoming.length} entries.\n` +
      `OK = MERGE with existing.\nCancel = REPLACE all existing.`
    );

    const cleaned = incoming
      .filter(e => e && Number.isFinite(Number(e.weight)) && e.ts)
      .map(e => ({
        id: e.id || (Date.now() + Math.floor(Math.random() * 1e6)),
        ts: e.ts,
        weight: Number(e.weight),
        note: e.note || ''
      }));

    let merged;
    if (choice) {
      const existing = loadEntries();
      const seen = new Set(existing.map(e => e.id));
      merged = existing.concat(cleaned.filter(e => !seen.has(e.id)));
    } else {
      merged = cleaned;
    }
    merged.sort((a, b) => new Date(a.ts) - new Date(b.ts));
    saveEntries(merged);
    rerender();
  }

  function todayStamp() {
    const d = new Date();
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  }

  // ──────────────────────────────────────────────────────────────────────────
  // 6. Init
  // ──────────────────────────────────────────────────────────────────────────

  function localISOForInput(date = new Date()) {
    // <input type="datetime-local"> wants `YYYY-MM-DDTHH:MM` in local time.
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
      `T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function setupForm() {
    ui.fDate.value = localISOForInput();
    ui.form.addEventListener('submit', ev => {
      ev.preventDefault();
      const w = parseFloat(ui.fWeight.value);
      if (!Number.isFinite(w) || w <= 0) {
        ui.fWeight.focus();
        return;
      }
      const ts = ui.fDate.value
        ? new Date(ui.fDate.value).toISOString()
        : new Date().toISOString();

      addEntry({
        ts,
        weight: w,
        note: ui.fNote.value.trim()
      });

      ui.form.reset();
      ui.fDate.value = localISOForInput();
      ui.fWeight.focus();
      rerender();
    });
  }

  function setupChartToggles() {
    [ui.toggleSmooth, ui.toggleRaw, ui.togglePred].forEach(t =>
      t.addEventListener('change', rerender)
    );
    // Re-render on resize so SVG width matches container.
    let resizeTimer;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(rerender, 150);
    });
  }

  function setupActions() {
    $('#btn-export-csv').addEventListener('click', exportCSV);
    $('#btn-export-json').addEventListener('click', exportJSON);

    const fileInput = $('#file-input');
    $('#btn-import').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      const f = fileInput.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => importJSON(reader.result);
      reader.readAsText(f);
      fileInput.value = '';
    });

    $('#btn-wipe').addEventListener('click', () => {
      if (loadEntries().length === 0) return;
      if (confirm('Erase ALL entries? This cannot be undone.')) {
        wipeAll();
        rerender();
      }
    });
  }

  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    // file:// has no SW support — silently skip in that case.
    if (location.protocol === 'file:') return;
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('service-worker.js')
        .catch(err => console.warn('SW registration failed', err));
    });
  }

  function init() {
    setupForm();
    setupChartToggles();
    setupActions();
    rerender();
    registerSW();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
