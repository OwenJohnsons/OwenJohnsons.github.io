#!/usr/bin/env python3
"""Render the all-sky panels for /tools/ovro-lwa-obs/.

* Haslam 408 MHz brightness temperature (destriped, desourced) from pygdsm.
* NE2025 Galactic DM (integrated to 30 kpc, i.e. the full Milky Way column) from pygedm.

Both are drawn in Galactic coordinates on a Mollweide projection (l = 0 at the
centre, l increasing to the left), matching the projection the page uses to
overlay the target and telescope declination limits. A coarse 2-degree lookup
grid of each map is written alongside so the page can show values on hover.

    python3 scripts/make_sky_maps.py          # needs pygdsm, pygedm, healpy, matplotlib
"""
import json
import os
import warnings
from multiprocessing import Pool
from pathlib import Path

import healpy as hp
import matplotlib
import numpy as np
import pygedm
from matplotlib import colormaps
from matplotlib.colors import LinearSegmentedColormap, LogNorm
from pygdsm import HaslamSkyModel

matplotlib.use('Agg')
OUT = Path(__file__).resolve().parent.parent / 'assets' / 'data' / 'skymaps'
W, H = 960, 480
BG = (5, 8, 6)  # --bg on the site
GRID_STEP = 2.0
CRT = LinearSegmentedColormap.from_list('crt', ['#050806', '#0b3d1f', '#1f8f4a', '#38ff7a', '#ffd86b', '#fff6d8'])


def _ne2025_dm(lb):
    warnings.filterwarnings('ignore')
    dm, _ = pygedm.dist_to_dm(lb[0], lb[1], 30000, method='ne2025')
    return float(dm.value)


def ne2025_map(nside):
    """All-sky NE2025 DM map (Galactic, RING); one line of sight per pixel, in parallel."""
    l, b = hp.pix2ang(nside, np.arange(hp.nside2npix(nside)), lonlat=True)
    with Pool(os.cpu_count()) as pool:
        return np.array(pool.map(_ne2025_dm, list(zip(l, b)), chunksize=256))


def mollweide_lb(w, h):
    """Galactic (l, b) in degrees for every pixel of a w x h Mollweide image; NaN outside."""
    xs = (np.arange(w) + 0.5) / w * 2 - 1           # -1..1, left to right
    ys = 1 - (np.arange(h) + 0.5) / h * 2           # 1..-1, top to bottom
    X, Y = np.meshgrid(xs * 2 * np.sqrt(2), ys * np.sqrt(2))
    inside = (X / (2 * np.sqrt(2))) ** 2 + (Y / np.sqrt(2)) ** 2 <= 1
    theta = np.arcsin(np.clip(Y / np.sqrt(2), -1, 1))
    b = np.degrees(np.arcsin(np.clip((2 * theta + np.sin(2 * theta)) / np.pi, -1, 1)))
    lam = np.pi * X / (2 * np.sqrt(2) * np.cos(theta))
    l = (-np.degrees(lam)) % 360                    # l increases to the left
    l[~inside] = np.nan
    b[~inside] = np.nan
    return l, b, inside


def render(hmap, cmap, norm, name):
    l, b, inside = mollweide_lb(W, H)
    vals = np.full(l.shape, np.nan)
    vals[inside] = hp.get_interp_val(hmap, l[inside], b[inside], lonlat=True)
    rgb = (cmap(norm(np.where(inside, vals, norm.vmin)))[..., :3] * 255).astype(np.uint8)
    rgb[~inside] = BG
    matplotlib.pyplot.imsave(OUT / f'{name}.jpg', rgb, pil_kwargs={'quality': 88})
    return vals


def grid(hmap, digits):
    ls = np.arange(0, 360, GRID_STEP)
    bs = np.arange(-90, 90 + GRID_STEP / 2, GRID_STEP)
    L, B = np.meshgrid(ls, bs)
    v = hp.get_interp_val(hmap, L.ravel(), B.ravel(), lonlat=True)
    return [round(float(x), digits) for x in v]


def stops(cmap, norm, ticks):
    lo, hi = np.log10(norm.vmin), np.log10(norm.vmax)
    cols = [matplotlib.colors.to_hex(cmap(f)) for f in np.linspace(0, 1, 9)]
    return {'colors': cols, 'vmin': norm.vmin, 'vmax': norm.vmax,
            'ticks': [{'v': t, 'f': (np.log10(t) - lo) / (hi - lo)} for t in ticks]}


def main():
    OUT.mkdir(parents=True, exist_ok=True)

    haslam = HaslamSkyModel(freq_unit='MHz').generate(408)          # K, Galactic RING, nside 512
    haslam = hp.ud_grade(haslam, 256)
    hnorm = LogNorm(vmin=10, vmax=300, clip=True)
    render(haslam, colormaps['magma'], hnorm, 'haslam408')

    dm = ne2025_map(64)  # pc cm^-3, Galactic
    dnorm = LogNorm(vmin=20, vmax=2000, clip=True)
    render(dm, CRT, dnorm, 'dm_ne2025')

    meta = {
        'width': W, 'height': H, 'step': GRID_STEP,
        'nl': int(360 / GRID_STEP), 'nb': int(180 / GRID_STEP) + 1,
        'haslam': {'img': 'haslam408.jpg', 'unit': 'K', 'freq': 408, 'beta': -2.55,
                   'scale': stops(colormaps['magma'], hnorm, [10, 30, 100, 300]), 'grid': grid(haslam, 1)},
        'dm': {'img': 'dm_ne2025.jpg', 'unit': 'pc cm⁻³', 'model': 'NE2025',
               'scale': stops(CRT, dnorm, [20, 50, 200, 500, 2000]), 'grid': grid(dm, 0)},
    }
    (OUT / 'sky-lookup.json').write_text(json.dumps(meta, separators=(',', ':'), ensure_ascii=False))
    for f in sorted(OUT.iterdir()):
        print(f'{f.name:20s} {f.stat().st_size / 1024:7.1f} kB')


if __name__ == '__main__':
    main()
