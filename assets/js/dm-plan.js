// Dedispersion planner — browser port of DM-me-maybe.py (O.A. Johnson).
// All times are in seconds internally and shown in ms.

(function () {
  const DM_CONSTANT = 4.148064239e3; // MHz^2 pc^-1 cm^3 s
  const N_DM = 1000;

  // ---------- Physics (mirrors the Python functions) ----------

  function dmdelay(dm, fHigh, fLow) {
    return DM_CONSTANT * dm * (1 / (fLow * fLow) - 1 / (fHigh * fHigh));
  }

  // Largest per-channel f^-2 span across the band (the worst channel).
  function worstChannelSpan(fLow, fHigh, df) {
    let worst = 0;
    const n = Math.ceil((fHigh - fLow) / df);
    for (let i = 0; i < n; i++) {
      const fl = fLow + i * df;
      const fh = Math.min(fl + df, fHigh);
      if (fh <= fl) continue;
      worst = Math.max(worst, fl ** -2 - fh ** -2);
    }
    return worst;
  }

  // tSB_smear: worst subband smear for DM error ΔDM/2.
  function subbandSmear(ddm, fLow, fHigh, nsub) {
    const w = (fHigh - fLow) / nsub;
    let worst = 0;
    for (let i = 0; i < nsub; i++) {
      const fl = fLow + i * w;
      worst = Math.max(worst, dmdelay(0.5 * ddm, fl + w, fl));
    }
    return worst;
  }

  // Bhat et al. (2004) empirical scattering, returned in seconds.
  function scattering(dm, fGHz) {
    const l = Math.log10(dm);
    return 10 ** (-6.46 + 0.154 * l + 1.07 * l * l - 3.86 * Math.log10(fGHz)) * 1e-3;
  }

  // magnitudes(): indices where log10(value) drops by more than `step`.
  function magnitudeIdxs(arr, step) {
    const idxs = [0];
    let cur = Math.log10(arr[0]) - step;
    for (let i = 1; i < arr.length; i++) {
      const lv = Math.log10(arr[i]);
      if (lv <= cur) { idxs.push(i); cur = lv - step; }
    }
    return idxs;
  }

  function plan(p) {
    const { f0, f1, dt, df, dmin, dmax, coherent } = p;
    const nsub = p.nsub || Math.floor((f1 - f0) / df);

    const dms = Array.from({ length: N_DM }, (_, i) => dmin + (dmax - dmin) * i / (N_DM - 1));
    const chanSpan = worstChannelSpan(f0, f1, df);
    const bandSpan = f0 ** -2 - f1 ** -2;

    // optimize_ddm
    const chanSmear = dms.map(dm => DM_CONSTANT * dm * chanSpan);
    const ddms = chanSmear.map(t => (2 * t) / (DM_CONSTANT * bandSpan));
    const ndms = ddms.map(d => 1 / d);

    // Suggested plan
    const idxs = magnitudeIdxs(ndms, 0.5);
    const segments = [];
    for (let i = 0; i < idxs.length - 1; i++) {
      const a = dms[idxs[i]], b = dms[idxs[i + 1]], d = ddms[idxs[i + 1]];
      segments.push({ start: a, stop: b, ddm: d, n: Math.ceil((b - a) / d) });
      if (i === idxs.length - 2 && b < dmax) {
        const dd = ddms[N_DM - 1];
        segments.push({ start: b, stop: dmax, ddm: dd, n: Math.ceil((dmax - b) / dd) });
      }
    }

    // Smearing terms (the script evaluates the DM-step terms at ddms[1])
    const bwSmear = dmdelay(0.5 * ddms[1], f1, f0);
    const sbSmear = subbandSmear(ddms[1], f0, f1, nsub);
    const freqSmear = coherent ? dms.map(() => 0) : chanSmear;
    const dtS = dt * 1e-3;
    const total = freqSmear.map(t => Math.sqrt(dtS ** 2 + t ** 2 + sbSmear ** 2 + bwSmear ** 2));

    const fctr = (f0 + f1) / 2;
    const scatDms = dms.map(dm => (dm === 0 ? 0.1 : dm));
    const scatCtr = scatDms.map(dm => scattering(dm, fctr / 1000));
    const scatLow = scatDms.map(dm => scattering(dm, f0 / 1000));
    const scatHigh = scatDms.map(dm => scattering(dm, f1 / 1000));
    const totalScat = total.map((t, i) => Math.sqrt(t ** 2 + scatCtr[i] ** 2));

    return {
      dms, ddms, ndms, idxs, segments, nsub, fctr,
      freqSmear, bwSmear, sbSmear, total, totalScat, scatCtr, scatLow, scatHigh,
    };
  }

  // ---------- Controls ----------

  // Sliders on a log scale store log10(value).
  const controls = [
    { id: 'f0', label: 'f low', unit: 'MHz', min: 10, max: 3000, step: 1, value: 110 },
    { id: 'f1', label: 'f high', unit: 'MHz', min: 10, max: 3000, step: 1, value: 190 },
    { id: 'dt', label: 'sampling time', unit: 'ms', min: 0.001, max: 100, log: true, value: 16.384 },
    { id: 'df', label: 'channel width', unit: 'MHz', min: 0.001, max: 10, log: true, value: 0.2 },
    { id: 'dmin', label: 'DM min', unit: 'pc cm⁻³', min: 0, max: 1000, step: 1, value: 0 },
    { id: 'dmax', label: 'DM max', unit: 'pc cm⁻³', min: 1, max: 5000, step: 1, value: 600 },
    { id: 'nsub', label: 'subbands', unit: '0 = bw/df', min: 0, max: 4096, step: 1, value: 0 },
  ];

  const form = document.getElementById('dm-controls');
  const state = {};

  controls.forEach(c => {
    state[c.id] = c.value;
    const row = document.createElement('div');
    row.className = 'ctl';
    const sMin = c.log ? Math.log10(c.min) : c.min;
    const sMax = c.log ? Math.log10(c.max) : c.max;
    const sVal = c.log ? Math.log10(c.value) : c.value;
    const sStep = c.log ? 0.001 : c.step;
    row.innerHTML = `
      <label for="s-${c.id}">-${c.id} <span>${c.label}</span></label>
      <input type="range" id="s-${c.id}" min="${sMin}" max="${sMax}" step="${sStep}" value="${sVal}">
      <input type="number" id="n-${c.id}" min="${c.min}" max="${c.max}" step="any" value="${c.value}" aria-label="${c.label}">
      <span class="unit">${c.unit}</span>`;
    form.appendChild(row);

    const slider = row.querySelector('input[type=range]');
    const num = row.querySelector('input[type=number]');
    slider.addEventListener('input', () => {
      const v = c.log ? 10 ** Number(slider.value) : Number(slider.value);
      state[c.id] = c.log ? Number(v.toPrecision(4)) : v;
      num.value = state[c.id];
      update();
    });
    num.addEventListener('change', () => {
      const v = Number(num.value);
      if (!isFinite(v)) return;
      state[c.id] = v;
      slider.value = c.log ? Math.log10(Math.max(v, c.min)) : v;
      update();
    });
  });

  const coherentBox = document.getElementById('coherent');
  coherentBox.addEventListener('change', update);

  // ---------- Charts ----------

  const css = getComputedStyle(document.documentElement);
  const C = name => css.getPropertyValue(name).trim();
  Chart.defaults.color = C('--green-dim');
  Chart.defaults.borderColor = 'rgba(56, 255, 122, .12)';
  Chart.defaults.font.family = C('--mono');
  Chart.defaults.font.size = 11;

  const ms = arr => arr.map(v => v * 1e3);
  const xy = (xs, ys) => xs.map((x, i) => ({ x, y: ys[i] }));
  const line = (label, color, dash) => ({
    label, borderColor: color, backgroundColor: color, borderWidth: 1.6,
    borderDash: dash || [], pointRadius: 0, data: [],
  });

  const logAxis = title => ({
    type: 'logarithmic', title: { display: true, text: title },
    ticks: { callback: v => (Number.isInteger(Math.log10(v)) ? v : '') },
  });
  const dmAxis = () => ({ type: 'linear', title: { display: true, text: 'DM (pc cm⁻³)' } });
  const common = {
    animation: false, responsive: true, maintainAspectRatio: false, parsing: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { position: 'bottom', labels: { boxWidth: 14, boxHeight: 1 } },
      tooltip: {
        callbacks: {
          title: items => `DM ${items[0].parsed.x.toFixed(1)}`,
          label: i => ` ${i.dataset.label}: ${i.parsed.y.toPrecision(3)}`,
        },
      },
    },
  };

  const smearChart = new Chart(document.getElementById('smear-chart'), {
    type: 'line',
    data: {
      datasets: [
        line('Scattering (centre)', '#ffb347'),
        line('Scattering (f low)', '#ffb347', [2, 3]),
        line('Scattering (f high)', '#ffb347', [6, 4]),
        line('Sampling time', '#c58cff', [6, 3, 2, 3]),
        line('Channel smearing', '#5ab0ff'),
        line('DM step smearing', '#b6ff4d'),
        line('Subband smearing', '#38c172'),
        line('Total smearing', '#d8ffe6', [5, 4]),
      ],
    },
    options: { ...common, scales: { x: dmAxis(), y: logAxis('Smearing time (ms)') } },
  });

  const trialsChart = new Chart(document.getElementById('trials-chart'), {
    type: 'line',
    data: {
      datasets: [
        { ...line('Trials per pc cm⁻³', '#ff6b6b'), yAxisID: 'y' },
        { ...line('ΔDM (pc cm⁻³)', '#5ab0ff'), yAxisID: 'y2' },
      ],
    },
    options: {
      ...common,
      scales: {
        x: dmAxis(),
        y: { ...logAxis('Trials per pc cm⁻³'), ticks: { ...logAxis().ticks, color: '#ff6b6b' } },
        y2: { ...logAxis('ΔDM (pc cm⁻³)'), position: 'right', grid: { drawOnChartArea: false }, ticks: { ...logAxis().ticks, color: '#5ab0ff' } },
      },
    },
  });

  // ---------- Output ----------

  const fmt = (v, d) => (isFinite(v) ? v.toFixed(d) : '∞');
  const el = id => document.getElementById(id);

  function table(head, rows) {
    return `<table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }

  function update() {
    const p = { ...state, coherent: coherentBox.checked };
    const err = p.f1 <= p.f0 ? 'f high must be above f low.'
      : p.dmax <= p.dmin ? 'DM max must be above DM min.'
      : p.df <= 0 || p.dt <= 0 ? 'Sampling time and channel width must be positive.'
      : (p.f1 - p.f0) / p.df > 2e6 ? 'Too many channels: increase the channel width.'
      : '';
    el('dm-error').textContent = err;
    if (err) return;

    const r = plan(p);

    el('plan-table').innerHTML = table(
      ['DM start', 'DM stop', 'ΔDM', 'trials'],
      r.segments.map(s => [fmt(s.start, 3), fmt(s.stop, 3), fmt(s.ddm, 3), s.n.toLocaleString()]),
    );

    const step = Math.max(25, Math.ceil(p.dmax / 20 / 25) * 25);
    const rows = [];
    for (let dm = Math.ceil(p.dmin / step) * step; dm <= p.dmax; dm += step) {
      let i = 0;
      r.dms.forEach((d, j) => { if (Math.abs(d - dm) < Math.abs(r.dms[i] - dm)) i = j; });
      rows.push([fmt(r.dms[i], 1), fmt(r.freqSmear[i] * 1e3, 3), fmt(r.bwSmear * 1e3, 3),
        fmt(r.sbSmear * 1e3, 3), fmt(r.total[i] * 1e3, 3), fmt(r.scatLow[i] * 1e3, 3)]);
    }
    el('smear-table').innerHTML = table(
      ['DM', 'channel', 'DM step', 'subband', 'total', `scatter @${Math.round(p.f0)} MHz`], rows,
    );

    const d = r.dms;
    const sets = smearChart.data.datasets;
    sets[0].data = xy(d, ms(r.scatCtr));
    sets[1].data = xy(d, ms(r.scatLow));
    sets[2].data = xy(d, ms(r.scatHigh));
    sets[3].data = xy(d, d.map(() => p.dt));
    sets[4].data = xy(d, ms(r.freqSmear)).filter(pt => pt.y > 0);
    sets[5].data = xy(d, d.map(() => r.bwSmear * 1e3));
    sets[6].data = xy(d, d.map(() => r.sbSmear * 1e3));
    sets[7].data = xy(d, ms(r.totalScat));
    sets[0].label = `Scattering (${Math.round(r.fctr)} MHz)`;
    sets[1].label = `Scattering (${Math.round(p.f0)} MHz)`;
    sets[2].label = `Scattering (${Math.round(p.f1)} MHz)`;
    // Scattering grows steeply at low frequency; cap the axis so the other terms stay readable.
    const instrumental = Math.max(p.dt, r.total[r.total.length - 1] * 1e3);
    smearChart.options.scales.y.max = 10 ** Math.ceil(Math.log10(instrumental * 100));
    smearChart.options.scales.x.min = p.dmin;
    smearChart.options.scales.x.max = p.dmax;
    smearChart.update();

    const pos = (xs, ys) => xy(xs, ys).slice(1).filter(pt => isFinite(pt.y) && pt.y > 0);
    trialsChart.data.datasets[0].data = pos(d, r.ndms);
    trialsChart.data.datasets[1].data = pos(d, r.ddms);
    trialsChart.options.scales.x.min = p.dmin;
    trialsChart.options.scales.x.max = p.dmax;
    trialsChart.update();
  }

  update();
})();
