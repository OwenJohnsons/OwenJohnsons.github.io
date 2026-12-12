// OVRO-LWA obs UI — elevation track, burst / superior-conjunction windows, EPN profile pane,
// live observation sliders and the lwaobserving command builder.
// Astronomy lives in sky-astro.js (window.SkyAstro).

(function () {
  const A = window.SkyAstro;
  const $ = (id) => document.getElementById(id);
  const HOUR = 3600000;
  const PROFILES_URL = '/assets/data/epn-profiles.json';
  const SKY_DIR = '/assets/data/skymaps/';

  const css = getComputedStyle(document.documentElement);
  const C = (name) => css.getPropertyValue(name).trim();
  const GREEN = C('--green'), DIM = C('--green-dim'), YELLOW = C('--yellow'), BRIGHT = C('--bright');
  const RED = '#ff6b6b', GREY = 'rgba(216, 255, 230, .35)';
  Chart.defaults.color = DIM;
  Chart.defaults.borderColor = 'rgba(56, 255, 122, .12)';
  Chart.defaults.font.family = C('--mono');
  Chart.defaults.font.size = 11;

  const FIELDS = ['name', 'ra', 'dec', 'site', 'start', 'days', 'minalt', 't0', 'frame', 'period', 'perr', 't0err'];
  let pulsars = [];
  let state = null;        // last computed { track, bursts, site, ... }
  let obsStartMs = null;   // selected LWA observation start

  // ---------- small helpers ----------

  const pad = (n) => String(n).padStart(2, '0');
  const utcInput = (ms) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
  const utcInputSec = (ms) => `${utcInput(ms)}:${pad(new Date(ms).getUTCSeconds())}`;
  const parseUtc = (s) => { const t = Date.parse(s.length === 16 ? `${s}:00Z` : `${s}Z`); return Number.isFinite(t) ? t : null; };
  const isoSec = (ms) => new Date(Math.round(ms / 1000) * 1000).toISOString().slice(0, 19);
  const hm = (ms) => isoSec(ms).slice(11, 16);
  const fmtLocal = (ms, tz, opts) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour12: false, ...opts }).format(new Date(ms));
  const num = (id) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : null; };

  function sdfTag(name) {
    const s = name.trim().toLowerCase();
    const m = s.match(/^[a-z]+\d{4}/);
    return (m ? m[0] : s.replace(/[^a-z0-9]+/g, '')) || 'target';
  }

  // ---------- inputs ----------

  function fillSelects() {
    const sel = $('site');
    for (const [k, s] of Object.entries(A.sites)) sel.add(new Option(s.label, k));
    const pre = $('preset');
    for (const p of pulsars) pre.add(new Option(`${p.bname} (${p.jname})`, p.jname));
    pre.add(new Option('custom', 'custom'));
  }

  function applyPreset(jname) {
    const p = pulsars.find((x) => x.jname === jname);
    if (!p) return;
    $('name').value = p.bname === 'Crab' ? 'Crab' : p.jname;
    $('ra').value = p.ra;
    $('dec').value = p.dec;
    for (const id of ['t0', 'period']) $(id).value = '';
  }

  function matchPreset() {
    const ra = num('ra'), dec = num('dec');
    const p = pulsars.find((x) => ra !== null && dec !== null && Math.abs(x.ra - ra) < 1e-3 && Math.abs(x.dec - dec) < 1e-3);
    $('preset').value = p ? p.jname : 'custom';
    return p || null;
  }

  function readState() {
    const q = new URLSearchParams(location.search);
    const today = new Date(); today.setUTCHours(0, 0, 0, 0);
    $('site').value = 'LWA';
    $('start').value = utcInput(today.getTime());
    applyPreset(pulsars[2] ? pulsars[2].jname : pulsars[0].jname); // B1919+21 by default
    for (const f of FIELDS) if (q.has(f)) $(f).value = q.get(f);
    if (q.has('t0') || q.has('period')) $('eph').open = true;
    if (q.has('obs')) obsStartMs = parseUtc(q.get('obs'));
    if (q.has('dur')) $('obs-dur').value = $('obs-dur-range').value = q.get('dur');
    if (q.has('int')) $('int-time').value = $('int-range').value = q.get('int');
    if (q.has('cal')) $('do-cal').checked = q.get('cal') !== '0';
  }

  function writeState() {
    const q = new URLSearchParams();
    for (const f of FIELDS) { const v = $(f).value; if (v !== '') q.set(f, v); }
    if (!$('t0').value || !$('period').value) { q.delete('t0'); q.delete('period'); q.delete('frame'); q.delete('perr'); q.delete('t0err'); }
    if (obsStartMs !== null) q.set('obs', utcInputSec(obsStartMs));
    q.set('dur', $('obs-dur').value);
    q.set('int', $('int-time').value);
    if (!$('do-cal').checked) q.set('cal', '0');
    history.replaceState(null, '', `${location.pathname}?${q}`);
  }

  // ---------- elevation chart ----------

  const shadePlugin = {
    id: 'skyShade',
    beforeDatasetsDraw(chart) {
      if (!state) return;
      const { ctx, chartArea: a, scales: { x, y } } = chart;
      ctx.save();
      ctx.beginPath(); ctx.rect(a.left, a.top, a.width, a.height); ctx.clip();
      // time above the elevation limit
      ctx.fillStyle = 'rgba(56, 255, 122, .08)';
      let from = null;
      state.track.forEach((p, i) => {
        const up = p.alt > state.minAlt;
        if (up && from === null) from = p.t;
        if ((!up || i === state.track.length - 1) && from !== null) {
          ctx.fillRect(x.getPixelForValue(from), a.top, x.getPixelForValue(p.t) - x.getPixelForValue(from), a.height);
          from = null;
        }
      });
      // burst ±1σ windows, when σ is meaningfully shorter than the period
      for (const b of state.bursts) {
        if (!(b.sigma > 0) || b.sigma * 1000 > state.periodMs / 2) continue;
        const l = x.getPixelForValue(b.t - b.sigma * 1000), r = x.getPixelForValue(b.t + b.sigma * 1000);
        ctx.fillStyle = 'rgba(255, 216, 107, .12)';
        ctx.fillRect(l, a.top, Math.max(r - l, 1), a.height);
      }
      // selected LWA observation
      if (obsStartMs !== null) {
        const dur = (num('obs-dur') || 0) * 60000;
        const l = x.getPixelForValue(obsStartMs), r = x.getPixelForValue(obsStartMs + dur);
        ctx.fillStyle = 'rgba(255, 216, 107, .16)';
        ctx.fillRect(l, a.top, r - l, a.height);
        ctx.strokeStyle = YELLOW; ctx.lineWidth = 1; ctx.setLineDash([]);
        ctx.strokeRect(l + 0.5, a.top + 0.5, Math.max(r - l - 1, 1), a.height - 1);
        // label: start, duration and integration time
        const label = `${hm(obsStartMs)} · ${$('obs-dur').value} min · ${$('int-time').value} s`;
        ctx.font = `11px ${C('--mono')}`;
        const w = ctx.measureText(label).width + 10;
        const lx = Math.min(Math.max((l + r) / 2 - w / 2, a.left + 2), a.right - w - 2);
        ctx.fillStyle = 'rgba(5, 8, 6, .85)';
        ctx.fillRect(lx, a.top + 4, w, 16);
        ctx.fillStyle = YELLOW; ctx.textBaseline = 'middle';
        ctx.fillText(label, lx + 5, a.top + 12);
      }
      // burst markers
      ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
      for (const b of state.bursts) {
        const px = x.getPixelForValue(b.t);
        ctx.strokeStyle = b.alt > state.minAlt ? DIM : GREY;
        ctx.beginPath(); ctx.moveTo(px, a.top); ctx.lineTo(px, a.bottom); ctx.stroke();
      }
      ctx.restore();
    },
  };

  function timeAxis(position, fmt) {
    return {
      type: 'linear', position, offset: false,
      grid: { display: position === 'bottom' },
      ticks: { autoSkip: false, maxRotation: 0, callback: (v) => fmt(v) },
      afterBuildTicks: (axis) => { axis.ticks = tickValues(axis.min, axis.max, axis.width).map((value) => ({ value })); },
    };
  }

  // Hour-aligned ticks at least ~48 px apart.
  function tickValues(min, max, width) {
    const span = (max - min) / HOUR;
    const fit = Math.max(2, Math.floor((width || 800) / 48));
    const step = [1, 2, 3, 4, 6, 12, 24, 48].find((h) => span / h <= fit) || 48;
    const first = Math.ceil(min / (step * HOUR)) * step * HOUR;
    const out = [];
    for (let t = first; t <= max + 1; t += step * HOUR) out.push(t);
    return out;
  }

  const altChart = new Chart($('alt-chart'), {
    type: 'line',
    data: {
      datasets: [
        { label: 'target', borderColor: GREEN, backgroundColor: GREEN, borderWidth: 1.8, pointRadius: 0, data: [] },
        { label: 'sun', borderColor: YELLOW, backgroundColor: YELLOW, borderWidth: 1.2, borderDash: [5, 3], pointRadius: 0, data: [] },
        { label: 'limit', borderColor: RED, backgroundColor: RED, borderWidth: 1, borderDash: [6, 4], pointRadius: 0, data: [] },
        { label: 'bursts / conj.', type: 'scatter', pointRadius: 4, pointHoverRadius: 6, pointBorderColor: BRIGHT, data: [] },
      ],
    },
    options: {
      animation: false, responsive: true, maintainAspectRatio: false, parsing: false,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      scales: {
        x: { ...timeAxis('bottom', (v) => { const s = isoSec(v); return s.slice(11, 13) === '00' ? [s.slice(5, 10), s.slice(11, 16)] : s.slice(11, 16); }),
          title: { display: true, text: 'UTC' } },
        x2: { ...timeAxis('top', (v) => fmtLocal(v, state ? state.site.tz : 'UTC', { hour: '2-digit', minute: '2-digit' })),
          title: { display: true, text: 'local' } },
        y: { min: 0, max: 90, ticks: { stepSize: 15 }, title: { display: true, text: 'elevation (deg)' } },
      },
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 14, boxHeight: 1, filter: (l) => l.text !== 'bursts / conj.' || (state && state.bursts.length) } },
        tooltip: {
          filter: (i) => i.datasetIndex !== 2,
          callbacks: {
            title: (items) => {
              if (!items.length) return '';
              const t = items[0].parsed.x;
              return `${isoSec(t).replace('T', ' ')} UTC · ${fmtLocal(t, state.site.tz, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' })} local`;
            },
            label: (i) => i.datasetIndex === 3
              ? ` event #${state.bursts[i.dataIndex].n}: ${i.parsed.y.toFixed(1)}°`
              : ` ${i.dataset.label}: ${i.parsed.y.toFixed(1)}°`,
          },
        },
      },
      onClick: (evt, _els, chart) => {
        if (!state) return;
        const t = chart.scales.x.getValueForPixel(evt.x);
        centreObs(t, 60000);
      },
    },
    plugins: [shadePlugin],
  });

  // ---------- profile pane ----------

  const profChart = new Chart($('prof-chart'), {
    type: 'line',
    data: { datasets: [{ label: 'I', borderColor: GREEN, backgroundColor: 'rgba(56, 255, 122, .10)', fill: 'origin', borderWidth: 1.4, pointRadius: 0, data: [] }] },
    options: {
      animation: false, responsive: true, maintainAspectRatio: false, parsing: false,
      scales: {
        x: { type: 'linear', min: -0.5, max: 0.5, ticks: { stepSize: 0.25, maxRotation: 0 }, title: { display: true, text: 'phase' } },
        y: { min: -0.1, max: 1.1, title: { display: true, text: 'normalised I' }, ticks: { stepSize: 0.25, callback: (v) => (v > 1 ? '' : v) } },
      },
      plugins: { legend: { display: false }, tooltip: { enabled: false } },
    },
  });

  let currentPsr = null;

  function showProfile(psr) {
    currentPsr = psr;
    const sel = $('prof-select');
    sel.innerHTML = '';
    if (!psr || !psr.profiles.length) {
      $('prof-title').textContent = 'profile';
      $('prof-wrap').hidden = true;
      sel.hidden = true;
      $('prof-meta').textContent = psr ? 'No EPN profile found for this pulsar.'
        : 'No EPN profile bundled for this target. Pick one of the preset pulsars to see one.';
      return;
    }
    psr.profiles.forEach((p, i) => sel.add(new Option(`${p.freq} MHz`, i)));
    sel.hidden = psr.profiles.length < 2;
    drawProfile(0);
  }

  function drawProfile(i) {
    const psr = currentPsr, p = psr.profiles[i];
    // rotate so the peak sits at phase 0
    let k = 0;
    p.flux.forEach((f, j) => { if (f > p.flux[k]) k = j; });
    const pts = p.phase.map((ph, j) => ({ x: ((ph - p.phase[k] + 1.5) % 1) - 0.5, y: p.flux[j] })).sort((a, b) => a.x - b.x);
    profChart.data.datasets[0].data = pts;
    // zoom on the on-pulse region (>10% of peak), padded, at least ±0.1 in phase
    const on = pts.filter((q) => q.y > 0.1).map((q) => Math.abs(q.x));
    const half = Math.min(0.5, Math.max(0.1, 2.5 * Math.max(0, ...on)));
    profChart.options.scales.x.min = -half;
    profChart.options.scales.x.max = half;
    profChart.options.scales.x.ticks.stepSize = half > 0.25 ? 0.25 : 0.05;
    profChart.update();
    $('prof-wrap').hidden = false;
    $('prof-title').textContent = `${psr.bname} @ ${p.freq} MHz`;
    const meta = $('prof-meta');
    meta.innerHTML = '';
    const note = psr.inband ? '' : 'No 30–85 MHz profile in EPNdb; showing the lowest frequency available. ';
    meta.append(`${note}P = ${psr.p0 < 0.1 ? (psr.p0 * 1e3).toFixed(2) + ' ms' : psr.p0.toFixed(4) + ' s'} · ${p.site || '—'} · `);
    const a = document.createElement('a');
    a.href = p.epn; a.textContent = `${p.ref} [${p.refkey}]`;
    meta.append(a);
  }

  // ---------- compute + render ----------

  function compute() {
    const err = $('sky-error');
    err.textContent = '';
    const ra = num('ra'), dec = num('dec'), days = num('days'), minAlt = num('minalt') ?? 30;
    const startMs = parseUtc($('start').value);
    if (ra === null || dec === null || ra < 0 || ra >= 360 || dec < -90 || dec > 90) { err.textContent = 'RA must be 0–360° and Dec −90–90° (decimal degrees).'; return; }
    if (startMs === null) { err.textContent = 'Start time is not valid.'; return; }
    if (!(days > 0 && days <= 7)) { err.textContent = 'Days must be between 0.25 and 7.'; return; }

    const siteKey = $('site').value, site = A.sites[siteKey];
    const endMs = startMs + days * 24 * HOUR;
    const step = days <= 1 ? 1 : days <= 3 ? 2 : 4;
    const track = A.track(ra, dec, site, startMs, endMs, step);

    let bursts = [], periodMs = 0;
    const t0 = num('t0'), period = num('period');
    if (t0 !== null && period > 0) {
      periodMs = period * 1000;
      bursts = A.bursts({ t0, period, frame: $('frame').value, periodErr: num('perr') || 0, t0Err: num('t0err') || 0 },
        ra, dec, site, startMs, endMs);
    }
    const name = $('name').value.trim() || 'target';
    state = { ra, dec, name, site, siteKey, startMs, endMs, minAlt, track, bursts, periodMs };

    const ds = altChart.data.datasets;
    ds[0].label = name;
    ds[0].data = track.map((p) => ({ x: p.t, y: p.alt }));
    ds[1].hidden = !$('showsun').checked;
    ds[1].data = track.map((p) => ({ x: p.t, y: p.sun }));
    ds[2].label = `${minAlt}° limit`;
    ds[2].data = [{ x: startMs, y: minAlt }, { x: endMs, y: minAlt }];
    ds[3].data = bursts.map((b) => ({ x: b.t, y: Math.max(b.alt, 0) }));
    ds[3].pointBackgroundColor = bursts.map((b) => (b.alt > minAlt ? GREEN : GREY));
    const yMin = $('showsun').checked || track.some((p) => p.alt < 0) ? -30 : 0;
    altChart.options.scales.y.min = yMin;
    for (const ax of ['x', 'x2']) Object.assign(altChart.options.scales[ax], { min: startMs, max: endMs });
    altChart.update();

    summarise();
    showProfile(matchPreset());
    renderBursts();
    drawSky();
    defaultObsStart();
    refreshCommands();
    writeState();
  }

  function summarise() {
    const { track, minAlt, name, site } = state;
    let peak = track[0], above = 0;
    for (const p of track) { if (p.alt > peak.alt) peak = p; if (p.alt > minAlt) above++; }
    const stepMs = track.length > 1 ? track[1].t - track[0].t : 0;
    const hrs = (above * stepMs) / HOUR;
    $('track-title').textContent = `${name} from ${site.label}`;
    $('track-summary').textContent = peak.alt > 0
      ? `max ${peak.alt.toFixed(1)}° at ${hm(peak.t)} UTC · ${hrs.toFixed(1)} h above ${minAlt}°`
      : 'never rises';
  }

  function renderBursts() {
    const sec = $('burst-section');
    const { bursts, minAlt, site, periodMs } = state;
    if (!num('t0') || !num('period')) { sec.hidden = true; return; }
    sec.hidden = false;
    const vis = bursts.filter((b) => b.alt > minAlt).length;
    const maxSig = Math.max(0, ...bursts.map((b) => b.sigma));
    $('burst-note').textContent = `${bursts.length} predicted, ${vis} above ${minAlt}°.` +
      (maxSig * 1000 > periodMs / 2 ? ` Timing uncertainty (±${(maxSig / 3600).toFixed(1)} h) exceeds half the period, so the phase is unconstrained.` : '');
    if (!bursts.length) { $('burst-table').innerHTML = ''; return; }
    const lwa = true; // the observe button works for any site
    const rows = bursts.map((b, i) => `<tr${b.alt > minAlt ? '' : ' class="dim"'}>
      <td>${b.n}</td><td>${isoSec(b.t).replace('T', ' ')}</td>
      <td>${fmtLocal(b.t, site.tz, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</td>
      <td>${b.alt.toFixed(1)}</td><td>${b.az.toFixed(1)}</td><td>${b.sigma >= 100 ? b.sigma.toFixed(0) : b.sigma.toFixed(2)}</td>
      <td>${b.alt > minAlt ? 'yes' : 'no'}</td>
      ${lwa ? `<td><button type="button" class="button button--sm" data-burst="${i}">observe</button></td>` : ''}</tr>`).join('');
    $('burst-table').innerHTML = `<table><thead><tr><th>cycle</th><th>UTC</th><th>local</th><th>alt</th><th>az</th><th>±σ (s)</th><th>vis</th>${lwa ? '<th></th>' : ''}</tr></thead><tbody>${rows}</tbody></table>`;
  }

  // ---------- LWA command builder ----------

  const durMs = () => (num('obs-dur') || 60) * 60000;

  function defaultObsStart() {
    if (obsStartMs !== null && obsStartMs >= state.startMs && obsStartMs < state.endMs) { setObsStart(obsStartMs, true); return; }
    const vis = state.bursts.find((b) => b.alt > state.minAlt);
    let centre;
    if (vis) centre = vis.t;
    else { let peak = state.track[0]; for (const p of state.track) if (p.alt > peak.alt) peak = p; centre = peak.t; }
    centreObs(centre, 60000, true);
  }

  function centreObs(t, roundMs = 1000, quiet = false) {
    setObsStart(Math.round((t - durMs() / 2) / roundMs) * roundMs, quiet);
  }

  // Single place that moves the observation: input box, slider, plot and commands.
  function setObsStart(ms, quiet = false) {
    obsStartMs = ms;
    $('obs-start').value = utcInputSec(ms);
    syncStartSlider();
    if (!quiet) liveUpdate();
  }

  function syncStartSlider() {
    if (!state) return;
    const r = $('obs-start-range');
    r.max = Math.max(1, Math.round((state.endMs - state.startMs - durMs()) / 60000));
    r.value = Math.round((obsStartMs - state.startMs) / 60000);
  }

  // Elevation stats for the selected observation, from the sampled track.
  function obsSummary() {
    const end = obsStartMs + durMs();
    const pts = state.track.filter((p) => p.t >= obsStartMs && p.t <= end);
    const intS = num('int-time');
    const n = intS ? Math.round(durMs() / 1000 / intS) : null;
    let txt = `${isoSec(obsStartMs).replace('T', ' ')} → ${hm(end)} UTC (${fmtLocal(obsStartMs, state.site.tz, { hour: '2-digit', minute: '2-digit' })}–${fmtLocal(end, state.site.tz, { hour: '2-digit', minute: '2-digit' })} local)`;
    if (pts.length) {
      const alts = pts.map((p) => p.alt);
      const lo = Math.min(...alts), hi = Math.max(...alts);
      txt += ` · elevation ${lo.toFixed(0)}–${hi.toFixed(0)}°${lo < state.minAlt ? ` (dips below ${state.minAlt}°)` : ''}`;
    }
    const inObs = state.bursts.filter((b) => b.t >= obsStartMs && b.t <= end).length;
    if (state.bursts.length) txt += ` · ${inObs} burst/conj. inside`;
    if (n) txt += ` · ${n.toLocaleString('en-GB')} integrations`;
    return txt;
  }

  let rafPending = false;
  function liveUpdate() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; refreshCommands(); });
  }

  function sdfCommand({ beam, tiptilt }) {
    const { ra, dec, name } = state;
    const durMsInt = Math.round(durMs());
    const intTime = $('int-time').value || '1';
    const file = `${sdfTag(name)}_beam${beam}_${tiptilt ? 'tiptilt' : 'reg'}.sdf`;
    return [
      `lwaobserving create-sdf ${file} --sess-mode POWER --beam-num ${beam} \\`,
      `    --obs-mode TRK_RADEC --ra ${ra.toFixed(6)} --dec ${dec.toFixed(6)} \\`,
      `    --obs-start ${isoSec(obsStartMs)} --obs-dur ${durMsInt} --int-time ${intTime} \\`,
      `    --obj-name ${name.replace(/\s+/g, '_')}${$('do-cal').checked ? ' --do-cal' : ''}${tiptilt ? ' --tiptilt' : ''}`,
    ].join('\n');
  }

  let lastMode = 'reg';

  function refreshCommands() {
    const lwa = state && state.siteKey === 'LWA';
    $('btn-reg').disabled = $('btn-tt').disabled = !lwa;
    if (!state || obsStartMs === null) return;
    $('cmd-note').textContent = obsSummary() + (lwa ? '' : ' · commands are for OVRO-LWA; switch the site to LWA to build them.');
    if (!lwa) { $('cmd-out').hidden = true; $('btn-copy').hidden = true; altChart.update('none'); return; }
    if (lastMode) showCommands(lastMode);
    altChart.update('none');
    writeState();
  }

  function showCommands(mode) {
    lastMode = mode;
    const out = mode === 'tt'
      ? `# with tip tilt\n${sdfCommand({ beam: 3, tiptilt: true })}\n\n# regular\n${sdfCommand({ beam: 2, tiptilt: false })}`
      : sdfCommand({ beam: 3, tiptilt: false });
    const pre = $('cmd-out');
    pre.textContent = out;
    pre.hidden = false;
    $('btn-copy').hidden = false;
    $('btn-copy').textContent = 'copy';
  }

  // ---------- sky maps (Haslam 408 MHz, NE2025 DM) ----------

  let sky = null; // sky-lookup.json

  // Bilinear lookup in the 2-degree Galactic grid (l wraps).
  function skyValue(map, l, b) {
    const { step, nl, nb } = sky;
    const fi = (((l % 360) + 360) % 360) / step, fj = Math.min(Math.max((b + 90) / step, 0), nb - 1);
    const i0 = Math.floor(fi), j0 = Math.min(Math.floor(fj), nb - 2);
    const di = fi - i0, dj = fj - j0, i1 = (i0 + 1) % nl;
    const g = map.grid, at = (i, j) => g[j * nl + i];
    return (at(i0, j0) * (1 - di) + at(i1, j0) * di) * (1 - dj) + (at(i0, j0 + 1) * (1 - di) + at(i1, j0 + 1) * di) * dj;
  }

  const fmtT = (v) => (v >= 100 ? v.toFixed(0) : v.toPrecision(3));
  function readout(key, l, b) {
    const m = sky[key], v = skyValue(m, l, b);
    if (key === 'haslam') {
      const t60 = v * (60 / m.freq) ** m.beta;
      return `T₄₀₈ ${fmtT(v)} K · T₆₀ ≈ ${fmtT(t60)} K`;
    }
    return `DM ${v.toFixed(0)} ${m.unit}`;
  }

  function setupSky() {
    for (const key of ['haslam', 'dm']) {
      const m = sky[key];
      $(`${key}-img`).src = SKY_DIR + m.img;
      $(`${key}-bar`).style.background = `linear-gradient(90deg, ${m.scale.colors.join(', ')})`;
      $(`${key}-ticks`).innerHTML = m.scale.ticks.map((t) => `<span style="left:${(t.f * 100).toFixed(1)}%">${t.v}</span>`).join('');
      const cv = $(`${key}-overlay`);
      cv.addEventListener('mousemove', (e) => {
        const r = cv.getBoundingClientRect();
        const p = A.mollweideInverse(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
        $(`${key}-read`).textContent = p ? `l ${p.l.toFixed(1)}°, b ${p.b.toFixed(1)}° · ${readout(key, p.l, p.b)}` : '';
      });
      cv.addEventListener('mouseleave', () => { $(`${key}-read`).textContent = ''; });
    }
    new ResizeObserver(() => drawSky()).observe($('haslam-overlay'));
  }

  // Declination limits for the current site: horizon and elevation limit.
  function decLimits() {
    const lat = state.site.lat;
    const sgn = lat >= 0 ? -1 : 1; // the never-visible cap is on the far side of the equator
    return [
      { dec: lat + sgn * 90, dash: [] },
      { dec: lat + sgn * (90 - state.minAlt), dash: [6, 3, 1.5, 3] },
    ].filter((d) => Math.abs(d.dec) < 90);
  }

  function drawSky() {
    if (!sky || !state) return;
    const g = A.eqToGal(state.ra, state.dec);
    for (const key of ['haslam', 'dm']) {
      const cv = $(`${key}-overlay`);
      const dpr = window.devicePixelRatio || 1;
      const w = cv.clientWidth, h = cv.clientHeight;
      if (!w || !h) continue;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      const ctx = cv.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const px = (p) => [((p.x + 1) / 2) * w, ((1 - p.y) / 2) * h];

      // site declination limits
      ctx.strokeStyle = 'rgba(255, 216, 107, .75)'; ctx.lineWidth = 1.2;
      for (const lim of decLimits()) {
        ctx.setLineDash(lim.dash);
        ctx.beginPath();
        let prev = null;
        for (let ra = 0; ra <= 360; ra += 0.5) {
          const q = A.eqToGal(ra, lim.dec), [x, y] = px(A.mollweide(q.l, q.b));
          if (prev && Math.abs(x - prev[0]) < w / 3) ctx.lineTo(x, y); else ctx.moveTo(x, y);
          prev = [x, y];
        }
        ctx.stroke();
      }

      // target
      const [tx, ty] = px(A.mollweide(g.l, g.b));
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(5, 8, 6, .9)'; ctx.lineWidth = 4;
      const cross = () => { ctx.beginPath(); ctx.arc(tx, ty, 7, 0, 2 * Math.PI); ctx.moveTo(tx - 13, ty); ctx.lineTo(tx - 4, ty); ctx.moveTo(tx + 4, ty); ctx.lineTo(tx + 13, ty); ctx.moveTo(tx, ty - 13); ctx.lineTo(tx, ty - 4); ctx.moveTo(tx, ty + 4); ctx.lineTo(tx, ty + 13); ctx.stroke(); };
      cross();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5;
      cross();
      ctx.font = `11px ${C('--mono')}`; ctx.textBaseline = 'middle';
      const label = state.name, lw = ctx.measureText(label).width;
      const lx = tx + 16 + lw > w ? tx - 16 - lw : tx + 16;
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(5, 8, 6, .9)'; ctx.strokeText(label, lx, ty);
      ctx.fillStyle = '#ffffff'; ctx.fillText(label, lx, ty);

      $(`${key}-cap`).textContent = `${state.name} (l ${g.l.toFixed(2)}°, b ${g.b.toFixed(2)}°): ${readout(key, g.l, g.b)}` +
        (key === 'haslam' ? ` (β = ${sky.haslam.beta})` : ` through the Galaxy (${sky.dm.model})`);
    }
  }

  // ---------- wiring ----------

  function wire() {
    $('preset').addEventListener('change', (e) => { if (e.target.value !== 'custom') { applyPreset(e.target.value); obsStartMs = null; compute(); } });
    for (const id of ['name', 'ra', 'dec', 'site', 'start', 'days', 'minalt', 't0', 'frame', 'period', 'perr', 't0err', 'showsun']) {
      $(id).addEventListener('change', () => { if (['ra', 'dec', 'start', 'days', 't0', 'period'].includes(id)) obsStartMs = null; compute(); });
    }
    $('obs-start').addEventListener('change', () => { const t = parseUtc($('obs-start').value); if (t !== null) setObsStart(t); });
    $('obs-start-range').addEventListener('input', (e) => setObsStart(state.startMs + +e.target.value * 60000));
    // sliders and number boxes mirror each other; both update the plot live
    const pair = (rangeId, boxId, after) => {
      $(rangeId).addEventListener('input', (e) => { $(boxId).value = e.target.value; after(); });
      $(boxId).addEventListener('input', (e) => { if (num(boxId)) { $(rangeId).value = e.target.value; after(); } });
    };
    pair('obs-dur-range', 'obs-dur', () => { syncStartSlider(); liveUpdate(); });
    pair('int-range', 'int-time', liveUpdate);
    $('do-cal').addEventListener('change', liveUpdate);
    $('btn-reg').addEventListener('click', () => { showCommands('reg'); writeState(); });
    $('btn-tt').addEventListener('click', () => { showCommands('tt'); writeState(); });
    $('btn-copy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($('cmd-out').textContent); $('btn-copy').textContent = 'copied'; }
      catch { $('btn-copy').textContent = 'select + copy'; }
    });
    $('prof-select').addEventListener('change', (e) => drawProfile(+e.target.value));
    $('burst-table').addEventListener('click', (e) => {
      const i = e.target.dataset && e.target.dataset.burst;
      if (i === undefined) return;
      centreObs(state.bursts[+i].t);
      $('cmd-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  fetch(SKY_DIR + 'sky-lookup.json')
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((data) => { sky = data; setupSky(); drawSky(); })
    .catch(() => { const sec = $('sky-section'); if (sec) sec.hidden = true; });

  fetch(PROFILES_URL)
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .catch(() => ({ pulsars: [] }))
    .then((data) => {
      pulsars = data.pulsars || [];
      if (!pulsars.length) pulsars = [{ jname: 'J1921+2153', bname: 'B1919+21', ra: 290.43674, dec: 21.883958, p0: 1.337302, profiles: [] }];
      fillSelects();
      readState();
      wire();
      compute();
    });
})();
