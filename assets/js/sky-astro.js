// Sky planner — astronomy helpers (browser port of burst_visibility.py, O.A. Johnson).
// Low-precision but self-contained: alt/az of a J2000 target (with precession),
// the Sun, and barycentric (TDB) -> topocentric UTC burst times via the Roemer delay.
// Checked against astropy: barycentric light-travel time to < 1 s.

(function (root) {
  const D2R = Math.PI / 180;
  const R2D = 180 / Math.PI;
  const DAY = 86400000;
  const AU_LIGHT_S = 499.00478384; // light travel time over 1 AU (s)
  const TT_MINUS_UTC = 69.184;     // s, 37 leap seconds + 32.184 (valid since 2017)

  const sites = {
    LWA:    { label: 'OVRO-LWA', lon: -118.281699, lat: 37.239870, tz: 'America/Los_Angeles' },
    IE613:  { label: 'I-LOFAR (IE613)', lon: 7.9219, lat: 53.0950, tz: 'Europe/Dublin' },
    Parkes: { label: 'Parkes (Murriyang)', lon: 148.263510, lat: -32.998370, tz: 'Australia/Sydney' },
  };

  const jd = (ms) => ms / DAY + 2440587.5;
  const msFromJd = (j) => (j - 2440587.5) * DAY;
  const mod360 = (x) => ((x % 360) + 360) % 360;

  // Greenwich mean sidereal time (deg), UT1 ~ UTC.
  function gmst(j) {
    const d = j - 2451545.0;
    const t = d / 36525;
    return mod360(280.46061837 + 360.98564736629 * d + 0.000387933 * t * t - (t * t * t) / 38710000);
  }

  // Precess J2000 RA/Dec (deg) to the equinox of date (Meeus ch. 21).
  function precess(ra, dec, j) {
    const t = (j - 2451545.0) / 36525;
    const as = D2R / 3600;
    const zeta = (2306.2181 * t + 0.30188 * t * t + 0.017998 * t ** 3) * as;
    const z = (2306.2181 * t + 1.09468 * t * t + 0.018203 * t ** 3) * as;
    const th = (2004.3109 * t - 0.42665 * t * t - 0.041833 * t ** 3) * as;
    const a = ra * D2R, d = dec * D2R;
    const A = Math.cos(d) * Math.sin(a + zeta);
    const B = Math.cos(th) * Math.cos(d) * Math.cos(a + zeta) - Math.sin(th) * Math.sin(d);
    const C = Math.sin(th) * Math.cos(d) * Math.cos(a + zeta) + Math.cos(th) * Math.sin(d);
    return { ra: mod360((Math.atan2(A, B) + z) * R2D), dec: Math.asin(C) * R2D };
  }

  // Alt/az (deg) for an RA/Dec of date at a site and JD (UTC).
  function altaz(raDate, decDate, j, site) {
    const H = (gmst(j) + site.lon - raDate) * D2R;
    const phi = site.lat * D2R, d = decDate * D2R;
    const sinAlt = Math.sin(phi) * Math.sin(d) + Math.cos(phi) * Math.cos(d) * Math.cos(H);
    const alt = Math.asin(sinAlt) * R2D;
    const az = mod360(Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(d) * Math.cos(phi)) * R2D + 180);
    return { alt, az };
  }

  // Geometric Sun (Astronomical Almanac low-precision formulae). lambda/eps in deg, R in AU.
  function sunEcliptic(j) {
    const n = j - 2451545.0;
    const L = mod360(280.460 + 0.9856474 * n);
    const g = mod360(357.528 + 0.9856003 * n) * D2R;
    const lambda = L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g);
    const R = 1.00014 - 0.01671 * Math.cos(g) - 0.00014 * Math.cos(2 * g);
    const eps = 23.439 - 0.0000004 * n;
    return { lambda, R, eps, n };
  }

  function sunRaDec(j) {
    const { lambda, eps } = sunEcliptic(j);
    const l = lambda * D2R, e = eps * D2R;
    return {
      ra: mod360(Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l)) * R2D),
      dec: Math.asin(Math.sin(e) * Math.sin(l)) * R2D,
    };
  }

  // Roemer delay (s): t_bary - t_geo for a J2000 source direction.
  // Earth's barycentric position is taken as minus the geocentric Sun vector, in J2000.
  function roemer(ra, dec, j) {
    const { lambda, R, n } = sunEcliptic(j);
    const l = (lambda - 1.396971 * (n / 36525)) * D2R; // remove general precession -> J2000 ecliptic
    const e = 23.4392911 * D2R;
    // Sun's offset from the solar-system barycentre, from Jupiter and Saturn on mean circular orbits
    // in the J2000 ecliptic (worth ~2-4 s of light time).
    const T = n / 36525;
    const lJ = (34.39644 + 3034.74612775 * T) * D2R, lS = (49.95424 + 1222.49362201 * T) * D2R;
    const bx = -(5.2026 * Math.cos(lJ) / 1048.35 + 9.5549 * Math.cos(lS) / 3499.6);
    const by = -(5.2026 * Math.sin(lJ) / 1048.35 + 9.5549 * Math.sin(lS) / 3499.6);
    // Earth_bary = Sun_bary - Sun_geo; s = -Earth_bary (ecliptic), rotated to equatorial below.
    const ex = R * Math.cos(l) - bx, ey = R * Math.sin(l) - by;
    const sx = ex, sy = Math.cos(e) * ey, sz = Math.sin(e) * ey;
    const a = ra * D2R, d = dec * D2R;
    const nx = Math.cos(d) * Math.cos(a), ny = Math.cos(d) * Math.sin(a), nz = Math.sin(d);
    return -(sx * nx + sy * ny + sz * nz) * AU_LIGHT_S;
  }

  // Barycentric TDB (JD) -> topocentric UTC (ms since epoch).
  function baryToUtcMs(jdTdb, ra, dec) {
    let utcJd = jdTdb - TT_MINUS_UTC / 86400;
    for (let k = 0; k < 2; k++) utcJd = jdTdb - (TT_MINUS_UTC + roemer(ra, dec, utcJd)) / 86400;
    return msFromJd(utcJd);
  }

  // Elevation track sampled every `stepMin` minutes.
  function track(ra, dec, site, startMs, endMs, stepMin = 2) {
    const out = [];
    const mid = jd((startMs + endMs) / 2);
    const p = precess(ra, dec, mid);
    for (let t = startMs; t <= endMs; t += stepMin * 60000) {
      const j = jd(t);
      const s = sunRaDec(j);
      out.push({ t, ...altaz(p.ra, p.dec, j, site), sun: altaz(s.ra, s.dec, j, site).alt });
    }
    return out;
  }

  // Predicted bursts in [startMs, endMs]. eph: { t0 (JD or MJD), frame: 'bary'|'topo', period, periodErr, t0Err } (s).
  function bursts(eph, ra, dec, site, startMs, endMs) {
    let t0 = eph.t0;
    if (t0 < 2400000) t0 += 2400000.5; // MJD -> JD
    const P = eph.period / 86400;
    const toUtc = eph.frame === 'topo' ? (j) => msFromJd(j) : (j) => baryToUtcMs(j, ra, dec);
    const startJd = jd(startMs), endJd = jd(endMs);
    const nLo = Math.ceil((startJd - t0) / P) - 1;
    const nHi = Math.floor((endJd - t0) / P) + 1;
    const p = precess(ra, dec, (startJd + endJd) / 2);
    const out = [];
    for (let n = nLo; n <= nHi; n++) {
      const t = toUtc(t0 + n * P);
      if (t < startMs || t > endMs) continue;
      const pos = altaz(p.ra, p.dec, jd(t), site);
      const sigma = Math.hypot(eph.t0Err || 0, n * (eph.periodErr || 0));
      out.push({ n, t, alt: pos.alt, az: pos.az, sigma });
    }
    return out;
  }


  // J2000 equatorial -> Galactic (deg).
  const EQ2GAL = [
    [-0.0548755604, -0.8734370902, -0.4838350155],
    [0.4941094279, -0.4448296300, 0.7469822445],
    [-0.8676661490, -0.1980763734, 0.4559837762],
  ];
  function eqToGal(ra, dec) {
    const a = ra * D2R, d = dec * D2R;
    const v = [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
    const g = EQ2GAL.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
    return { l: mod360(Math.atan2(g[1], g[0]) * R2D), b: Math.asin(Math.max(-1, Math.min(1, g[2]))) * R2D };
  }

  // Mollweide with l = 0 at the centre and l increasing to the left.
  // Returns normalised coordinates x, y in [-1, 1] (x right, y up).
  function mollweide(l, b) {
    const lam = -(((l + 180) % 360 + 360) % 360 - 180) * D2R;
    const phi = b * D2R;
    let th = phi;
    if (Math.abs(phi) < Math.PI / 2 - 1e-9) {
      for (let k = 0; k < 50; k++) {
        const f = 2 * th + Math.sin(2 * th) - Math.PI * Math.sin(phi);
        const dth = -f / (2 + 2 * Math.cos(2 * th));
        th += dth;
        if (Math.abs(dth) < 1e-10) break;
      }
    }
    return { x: (lam * Math.cos(th)) / Math.PI, y: Math.sin(th) };
  }

  function mollweideInverse(x, y) {
    if (x * x + y * y > 1) return null;
    const th = Math.asin(y);
    const b = Math.asin((2 * th + Math.sin(2 * th)) / Math.PI) * R2D;
    const lam = Math.abs(Math.cos(th)) < 1e-12 ? 0 : (Math.PI * x) / Math.cos(th);
    return { l: mod360(-lam * R2D), b };
  }

  const api = { eqToGal, mollweide, mollweideInverse, sites, jd, msFromJd, gmst, precess, altaz, sunRaDec, roemer, baryToUtcMs, track, bursts };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SkyAstro = api;
})(typeof window !== 'undefined' ? window : globalThis);
