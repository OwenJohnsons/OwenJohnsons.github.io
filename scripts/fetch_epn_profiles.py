#!/usr/bin/env python3
"""Fetch low-frequency pulse profiles from the EPN database for the sky planner.

For each pulsar, take every EPNdb profile between 30 and 85 MHz. If there is none,
take the single lowest-frequency profile above 85 MHz. Writes
assets/data/epn-profiles.json, which /tools/ovro-lwa-obs/ loads in the browser
(EPNdb does not send CORS headers, so the page cannot fetch it live).

    python3 scripts/fetch_epn_profiles.py
"""
import json
import re
import urllib.request
from pathlib import Path

EPN = 'https://psrweb.jb.man.ac.uk/epndb'
BAND = (30.0, 85.0)
OUT = Path(__file__).resolve().parent.parent / 'assets' / 'data' / 'epn-profiles.json'

# J2000 positions in decimal degrees, spin periods in seconds (ATNF catalogue).
PULSARS = [
    {'jname': 'J1509+5531', 'bname': 'B1508+55', 'ra': 227.356790, 'dec': 55.525665, 'p0': 0.739682},
    {'jname': 'J0332+5434', 'bname': 'B0329+54', 'ra': 53.247367, 'dec': 54.578769, 'p0': 0.714520},
    {'jname': 'J1921+2153', 'bname': 'B1919+21', 'ra': 290.436740, 'dec': 21.883958, 'p0': 1.337302},
    {'jname': 'J0534+2200', 'bname': 'Crab',     'ra': 83.633083, 'dec': 22.014500, 'p0': 0.033740},
]


def get(url):
    with urllib.request.urlopen(url, timeout=120) as r:
        return r.read().decode()


def pick(listing, jname):
    block = re.search(r'<li>' + re.escape(jname) + r'.*?</ul></li>', listing).group(0)
    items = [(h, float(f)) for h, f in re.findall(r"href='#([^']+)'>([\d.]+) MHz", block)]
    inband = [it for it in items if BAND[0] <= it[1] <= BAND[1]]
    if inband:
        return sorted(inband, key=lambda it: it[1])
    above = sorted((it for it in items if it[1] > BAND[1]), key=lambda it: it[1])
    return above[:1]


def main():
    listing = get(f'{EPN}/list.php')
    out = []
    for psr in PULSARS:
        profiles = []
        for h, freq in pick(listing, psr['jname']):
            d = json.loads(get(f'{EPN}/json/{h}.json'))
            phase, flux = zip(*d['series']['I'])
            peak = max(flux) or 1.0
            ref = d['hdr']['ref']
            profiles.append({
                'freq': round(freq, 3),
                'site': d['hdr'].get('site', ''),
                'ref': f"{ref['authors']} ({ref['year']})",
                'refkey': ref['shortname'],
                'license': d['hdr'].get('license', ''),
                'epn': f'{EPN}/#{h}',
                'phase': [round(p, 5) for p in phase],
                'flux': [round(f / peak, 4) for f in flux],
            })
            print(f"{psr['bname']:>9}  {freq:8.2f} MHz  {ref['shortname']}")
        out.append({**psr, 'profiles': profiles, 'inband': bool(profiles) and profiles[0]['freq'] <= BAND[1]})
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({'band_mhz': BAND, 'source': EPN, 'pulsars': out}, separators=(',', ':')))
    print(f'wrote {OUT}')


if __name__ == '__main__':
    main()
