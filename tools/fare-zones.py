"""Build pages/data/fare-zones.json.
Usage: python3 tools/fare-zones.py <tracker rows .json> <stations .json> <out .json> <largest zone size, blocks> <track-map.json.gz>
  tracker rows: the Transitica Station Tracker's Stations!A:G rows ([Area, Station, Other names, Lines, X, Y, Z])
  stations: [[dim, x, z, zone, name], ...] for the overworld stations (what the wiki puts on the track map)
Each tracker Area (or Greenfield county, from pages/data/counties.json) is one fare zone; an Area wider than the size limit is split at its biggest gaps, and the zones
are then tiled into rectangles with straight cuts so neighbouring zones share a border. Each zone only covers the
ground near its tracks: the map is cut into cells, a cell is kept if a track in service (or a station) is in or next
to it, and it belongs to the zone whose tile its middle is in. Neighbouring kept cells are merged into rectangles."""
import json, math, collections, sys
rows = json.load(open(sys.argv[1]))
# Greenfield's counties (pages/data/counties.json) stand in for the tracker's Area for their stations
import os
_cpath = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "pages", "data", "counties.json")
if os.path.exists(_cpath):
    _county = {n.strip().lower(): c["name"] for c in json.load(open(_cpath))["counties"] for n in c["stations"]}
    rows = [[_county.get(r[1].strip().lower(), r[0])] + list(r[1:]) for r in rows]
wz = [r for r in json.load(open(sys.argv[2])) if r[0] == 0]
area_by_name = {}
for r in rows: area_by_name.setdefault(r[1].strip(), []).append((int(r[4]), int(r[6]), r[0].strip()))
sheet_pts = [(int(r[4]), int(r[6]), r[0]) for r in rows]
lines_by_name = {r[1].strip(): len([x for x in r[3].split(',') if x.strip()]) for r in rows}
st = []
unmatched = []
for d, x, z, zone, name in wz:
    c = area_by_name.get(name)
    a = None
    if c:
        b = min(c, key=lambda p: (p[0]-x)**2 + (p[1]-z)**2)
        if (b[0]-x)**2 + (b[1]-z)**2 < 400**2: a = b[2]
    if not a:
        a = min(sheet_pts, key=lambda p: (p[0]-x)**2 + (p[1]-z)**2)[2]; unmatched.append((name, a))
    st.append(dict(name=name, x=x, z=z, area=a, w=lines_by_name.get(name, 1)))
print("unmatched", unmatched, file=sys.stderr)

MAX = float(sys.argv[4]) if len(sys.argv) > 4 else 4000
def split(pts):
    xs = [p['x'] for p in pts]; zs = [p['z'] for p in pts]
    if len(pts) < 2 or max(max(xs)-min(xs), max(zs)-min(zs)) <= MAX: return [pts]
    best = None
    for k in ('x', 'z'):
        s = sorted(pts, key=lambda p: p[k])
        span = s[-1][k] - s[0][k]
        for i in range(1, len(s)):
            gap = s[i][k] - s[i-1][k]
            bal = min(i, len(s)-i) / len(s)
            if min(i, len(s)-i) < 3 and gap < 2500: continue
            score = gap * (0.35 + bal) + span * 0.001
            if best is None or score > best[0]: best = (score, s[:i], s[i:])
    if best is None: return [pts]
    return split(best[1]) + split(best[2])

DISPLAY = {"MBTA": "Boston", "MARTA": "Atlanta", "WMATA": "Washington DC", "19CT": "19th Century City", "SKMRC": "Sayama–Matsuhama",
           "TBDC": "TheBuildingDuck City", "ShmarLink": "Shmar City", "NIC": "New Insta City", "Kyokei City": "Kyōkei"}
by_area = collections.defaultdict(list)
for s in st: by_area[s['area']].append(s)
zones = []
for a, pts in by_area.items():
    parts = split(pts)
    hub = max(pts, key=lambda p: p['w'])
    cen = lambda P: (sum(p['x'] for p in P)/len(P), sum(p['z'] for p in P)/len(P))
    parts.sort(key=lambda P: min((p['x']-hub['x'])**2 + (p['z']-hub['z'])**2 for p in P))
    nm = DISPLAY.get(a, a)
    for i, P in enumerate(parts):
        zi = len(zones)
        zones.append(dict(name=nm if len(parts) == 1 else f"{nm} {i+1}", area=a, n=len(P)))
        for p in P: p['zone'] = zi

# guillotine partition into bordering rectangles
X = [s['x'] for s in st]; Z = [s['z'] for s in st]
M = 600
root = (min(X)-M, min(Z)-M, max(X)+M, max(Z)+M)
rects = []
def part(rect, pts):
    zs = {p['zone'] for p in pts}
    if len(zs) <= 1:
        rects.append([*map(round, rect), pts[0]['zone'] if pts else -1]); return
    best = None
    for ax, k in ((0, 'x'), (1, 'z')):
        s = sorted(pts, key=lambda p: p[k])
        # zone extents along axis
        for i in range(1, len(s)):
            if s[i][k] == s[i-1][k]: continue
            L, R = s[:i], s[i:]
            lz = {p['zone'] for p in L}; rz = {p['zone'] for p in R}
            bad = len(lz & rz)
            gap = s[i][k] - s[i-1][k]
            ext = (rect[2]-rect[0], rect[3]-rect[1])
            score = (-bad * 1e9) + gap * (ext[ax] / ext[1-ax]) ** 1.5
            if best is None or score > best[0]: best = (score, ax, (s[i][k] + s[i-1][k]) / 2, L, R)
    _, ax, c, L, R = best
    x1, z1, x2, z2 = rect
    if ax == 0: part((x1, z1, c, z2), L); part((c, z1, x2, z2), R)
    else: part((x1, z1, x2, c), L); part((x1, c, x2, z2), R)
part(root, st)
# keep only the cells near tracks in service and stations
import gzip
CELL = 64
tm = json.load(gzip.open(sys.argv[5]))
dim = next(d for d in tm["dims"] if "overworld" in d["dimension"])
used = set()
def mark(x, z):
    used.add((math.floor(x / CELL), math.floor(z / CELL)))
for flags, y, lines, c, *_ in dim["tracks"]:
    if not lines or flags & 2: continue
    x = z = 0; prev = None
    for i in range(0, len(c), 2):
        x += c[i]; z += c[i + 1]
        X, Z = x / 2, z / 2
        if prev:
            n = max(1, int(math.hypot(X - prev[0], Z - prev[1]) / (CELL / 3)))
            for k in range(n + 1): mark(prev[0] + (X - prev[0]) * k / n, prev[1] + (Z - prev[1]) * k / n)
        else: mark(X, Z)
        prev = (X, Z)
for p in st: mark(p['x'], p['z'])
cells = {(cx + dx, cz + dz) for cx, cz in used for dx in (-1, 0, 1) for dz in (-1, 0, 1)}
def tile_zone(x, z):
    for r in rects:
        if r[0] <= x < r[2] and r[1] <= z < r[3]: return r[4]
    return min(rects, key=lambda r: max(r[0] - x, 0, x - r[2]) ** 2 + max(r[1] - z, 0, z - r[3]) ** 2)[4]
zone_of = {c: tile_zone((c[0] + 0.5) * CELL, (c[1] + 0.5) * CELL) for c in cells}
# runs along each row, then stack identical runs of neighbouring rows
rows = collections.defaultdict(list)
for (cx, cz), zi in zone_of.items(): rows[cz].append((cx, zi))
runs = []
for cz, lst in rows.items():
    lst.sort(); start = prev = lst[0][0]; zi = lst[0][1]
    for cx, zz in lst[1:] + [(None, None)]:
        if cx is not None and cx == prev + 1 and zz == zi: prev = cx; continue
        runs.append([start, prev + 1, cz, zi])
        if cx is not None: start = prev = cx; zi = zz
open_ = {}
merged = []
for x1, x2, cz, zi in sorted(runs, key=lambda r: (r[2], r[0])):
    k = (x1, x2, zi)
    if k in open_ and open_[k][3] == cz:
        open_[k][3] = cz + 1
    else:
        r = [x1, cz, x2, cz + 1, zi]; merged.append(r); open_[k] = r
tiles = rects
rects = [[r[0] * CELL, r[1] * CELL, r[2] * CELL, r[3] * CELL, r[4]] for r in merged]
# where to put each zone's name: the kept cell nearest the middle of its stations
label = {}
for zi in range(len(zones)):
    P = [p for p in st if p['zone'] == zi]
    mx, mz = sum(p['x'] for p in P) / len(P), sum(p['z'] for p in P) / len(P)
    c = min((c for c, z in zone_of.items() if z == zi), key=lambda c: ((c[0] + 0.5) * CELL - mx) ** 2 + ((c[1] + 0.5) * CELL - mz) ** 2)
    label[zi] = [round((c[0] + 0.5) * CELL), round((c[1] + 0.5) * CELL)]
# fare position of each zone (MTR charges 2 + |dZone1| + |dZone2| + |dZone3|): its stations' middle on a hexagonal
# grid of 1,000 blocks, so the fare between zones follows the straight-line distance between them
S3 = math.sqrt(3) / 2
hexes = []
for zi in range(len(zones)):
    P = [p for p in st if p['zone'] == zi]
    mx, mz = sum(p['x'] for p in P) / len(P), sum(p['z'] for p in P) / len(P)
    hexes.append([math.floor(a / 1000) for a in (mx, -mx / 2 + mz * S3, -mx / 2 - mz * S3)])
lo = [min(h[a] for h in hexes) for a in range(3)]
hexes = [[h[a] - lo[a] + 1 for a in range(3)] for h in hexes]
# zone ids that ended up in >1 rect
cnt = collections.Counter(r[4] for r in tiles)
print(len(zones), "zones", len(rects), "rects; split zones:", [zones[z]['name'] for z, c in cnt.items() if c > 1], file=sys.stderr)
for z in zones: print(f"{z['name']:28} {z['n']}", file=sys.stderr)
out = {"dim": "overworld", "cell": CELL, "note": "Fare zones: one per small city, several for big ones. Each rectangle is [x1, z1, x2, z2, zone]; zones cover only the ground near their tracks. Built by tools/fare-zones.py.",
       "zones": [{"name": z["name"], "area": z["area"], "label": label[i], "fare": hexes[i], "stations": z["n"]} for i, z in enumerate(zones)], "rects": rects}
print(len(rects), "rectangles", file=sys.stderr)
open(sys.argv[3], "w").write(json.dumps(out, ensure_ascii=False).replace("], [", "],\n["))
