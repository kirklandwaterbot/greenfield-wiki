"""Build pages/data/fare-zones.json.
Usage: python3 tools/fare-zones.py <tracker rows .json> <stations .json> <out .json> [largest zone size, blocks]
  tracker rows: the Transitica Station Tracker's Stations!A:G rows ([Area, Station, Other names, Lines, X, Y, Z])
  stations: [[dim, x, z, zone, name], ...] for the overworld stations (what the wiki puts on the track map)
Each tracker Area is one fare zone; an Area wider than the size limit is split at its biggest gaps, and the zones
are then tiled into rectangles with straight cuts so neighbouring zones share a border."""
import json, math, collections, sys
rows = json.load(open(sys.argv[1]))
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
# zone ids that ended up in >1 rect
cnt = collections.Counter(r[4] for r in rects)
print(len(zones), "zones", len(rects), "rects; split zones:", [zones[z]['name'] for z, c in cnt.items() if c > 1], file=sys.stderr)
for z in zones: print(f"{z['name']:28} {z['n']}", file=sys.stderr)
out = {"dim": "overworld", "note": "Fare zones: one per small city, several for big ones. Each rectangle is [x1, z1, x2, z2, zone]. Built by tools/fare-zones.py.",
       "zones": [{"name": z["name"], "area": z["area"]} for z in zones], "rects": rects}
open(sys.argv[3], "w").write(json.dumps(out, ensure_ascii=False).replace("], [", "],\n["))
