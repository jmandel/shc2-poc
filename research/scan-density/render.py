"""Synthesise camera frames of a QR symbol shown on a phone screen.

Usage: python3 -I render.py OUTDIR [symbol-name-filter]
Writes OUTDIR/<symbol>/<id>.png and OUTDIR/manifest.csv (appends).

Model, per image (all intensities linear 0..1, white = 1):
  scene plane in module units: symbol at [0,N)^2 with 4-module quiet zone inside a white phone
  screen (width N+12 modules, height 2.1x width), a near-black bezel, then a textured mid-grey
  background in image space.
  geometry: pinhole camera, focal length f = 0.71*W (about 70 deg horizontal FOV); the plane is
  rotated in-plane by U(-20,20) deg, then tilted by `tilt` deg about a random in-plane axis; the
  distance is set so that the symbol centre gets `ppm` camera pixels per module; random sub-pixel
  offset; symbol centre near frame centre.  Frame is 4:3 landscape with short side H chosen so the
  symbol (without quiet zone) spans 55% of H.
  sampling: every camera pixel is the mean of a jittered SxS grid of point samples of the plane
  (box-filter pixel integration; S=4, 6 for the moire condition).
  levels: screen white 0.90, screen black 0.08.
  artefacts:
    moire   - screen pixel grid: the screen has s = 1080/(N+12) physical pixels per module; each
              screen pixel lights a 0.7x0.7 aperture, the gap between apertures is at 25% of the
              pixel's level.  Moire arises from sampling that grid with the camera.
    banding - rows multiplied by 1 + 0.15*sin(2*pi*y/(H/6) + phase)  (PWM / rolling-shutter bands)
    glare   - reduced contrast: screen black 0.40, white 0.90, plus an additive Gaussian bright spot
              of amplitude 0.25, sigma 0.4*symbol span, centred within the symbol; clipped at 1.
  blur: Gaussian, sigma `blur` camera pixels, applied after the scene/artefacts.
  noise 'mod': additive Gaussian sigma 0.02 plus signal-dependent sigma 0.03*sqrt(v).
  output 8-bit greyscale PNG.
"""
import sys, os, json, math, csv, hashlib
import numpy as np
from scipy.ndimage import gaussian_filter, zoom
from PIL import Image

PPM = [1.5, 2, 2.5, 3, 4, 5, 6]
BLUR = [0, 0.5, 1.0, 1.5]
SEEDS = 3
STRESS = {  # condition name -> dict, all at blur 1.0
    "noise": dict(noise=True),
    "tilt7": dict(tilt=7),
    "tilt15": dict(tilt=15),
    "moire": dict(moire=True),
    "banding": dict(banding=True),
    "glare": dict(glare=True),
    "combo": dict(noise=True, tilt=7, moire=True, glare=True),
}


def conditions():
    for ppm in PPM:
        for blur in BLUR:
            for seed in range(SEEDS):
                yield dict(cond="base", ppm=ppm, blur=blur, seed=seed)
    for name, extra in STRESS.items():
        for ppm in PPM:
            for seed in range(SEEDS):
                yield dict(cond=name, ppm=ppm, blur=1.0, seed=seed, **extra)


REF_PPM = [2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6]
REF_SEEDS = 10


def refine_conditions(symname):
    """Second pass: finer ppm grid, 10 seeds, for base sigma 0.5/1.0 and combo; plus a fill test."""
    for ppm in REF_PPM:
        for seed in range(REF_SEEDS):
            for blur in (0.5, 1.0):
                yield dict(cond="base", ppm=ppm, blur=blur, seed=seed)
            yield dict(cond="combo", ppm=ppm, blur=1.0, seed=seed, **STRESS["combo"])
    if symname in ("shc2_v22L", "shc2_v30L", "shc2_v40L"):
        for fill, nm in ((0.3, "fill30"), (0.85, "fill85")):
            for ppm in (3, 4, 5):
                for seed in range(REF_SEEDS):
                    yield dict(cond=nm, ppm=ppm, blur=0.5, seed=seed, fill=fill)


FRAMES = [(640, 480), (1280, 720), (1920, 1080)]
FILLS = [0.4, 0.55, 0.7, 0.85]


def frame_conditions(symname):
    """Third pass: fixed analysis-frame sizes; symbol (without quiet zone) spans `fill` of the short side."""
    N = None
    for (W, H) in FRAMES:
        for fill in FILLS:
            for blur in (0.5, 1.0):
                for seed in range(REF_SEEDS):
                    yield dict(cond=f"r{H}f{int(fill*100)}", frame=(W, H), fill=fill, blur=blur, seed=seed)


def rot(axis, a):
    c, s = math.cos(a), math.sin(a)
    x, y, z = axis
    return np.array([[c + x*x*(1-c), x*y*(1-c) - z*s, x*z*(1-c) + y*s],
                     [y*x*(1-c) + z*s, c + y*y*(1-c), y*z*(1-c) - x*s],
                     [z*x*(1-c) - y*s, z*y*(1-c) + x*s, c + z*z*(1-c)]])


def render(mod, c, rng):
    N = mod.shape[0]
    if "frame" in c:
        W, H = c["frame"]
        ppm = c["ppm"] = round(c["fill"] * H / N, 3)
    else:
        ppm = c["ppm"]
        H = int(math.ceil(N * ppm / c.get("fill", 0.55))); H += H % 2
        W = int(round(H * 4 / 3))
    f = 0.71 * W
    D = f / ppm
    lim = 20.0
    off = 0.05
    if "frame" in c:
        # keep the whole symbol plus quiet zone inside the frame: shrink the in-plane rotation
        # range and the centre offset as the fill grows (fill = symbol span / short side)
        ext = c["fill"] * (N + 8) / N
        while lim > 0 and ext * (math.cos(math.radians(lim)) + math.sin(math.radians(lim))) > 0.97:
            lim -= 0.5
        ext_r = ext * (math.cos(math.radians(lim)) + math.sin(math.radians(lim)))
        off = max(0.0, min(0.05, (0.98 - ext_r) / 2))
    inplane = math.radians(rng.uniform(-lim, lim))
    R = rot((0, 0, 1), inplane)
    tilt = c.get("tilt", 0)
    if tilt:
        phi = rng.uniform(0, 2 * math.pi)
        R = rot((math.cos(phi), math.sin(phi), 0), math.radians(tilt)) @ R
    cx = W / 2 + rng.uniform(-off, off) * (H if "frame" in c else W) + rng.uniform(0, 1)
    cy = H / 2 + rng.uniform(-off, off) * H + rng.uniform(0, 1)
    # plane (u,v) in modules relative to symbol centre -> image
    K = np.array([[f, 0, cx], [0, f, cy], [0, 0, 1]])
    Hm = K @ np.column_stack([R[:, 0], R[:, 1], np.array([0, 0, D])])
    Hinv = np.linalg.inv(Hm)

    S = 5 if c.get("moire") else 4
    ys, xs = np.mgrid[0:H, 0:W].astype(np.float32)
    acc = np.zeros((H, W), np.float32)
    glare = c.get("glare")
    black, white = (0.40, 0.90) if glare else (0.08, 0.90)
    scr_w = N + 12
    scr_h = 2.1 * scr_w
    s_px = 1080.0 / scr_w  # screen pixels per module
    bez = 0.04 * scr_w
    # background texture in image space
    bg = gaussian_filter(rng.standard_normal((H // 16 + 2, W // 16 + 2)).astype(np.float32), 2)
    bg = zoom(bg, 16, order=1)[:H, :W]
    bg = 0.45 + 0.10 * bg / (bg.std() + 1e-6)
    for i in range(S):
        for j in range(S):
            jx = (j + rng.uniform(0, 1)) / S
            jy = (i + rng.uniform(0, 1)) / S
            X = xs + jx; Y = ys + jy
            w = Hinv[2, 0] * X + Hinv[2, 1] * Y + Hinv[2, 2]
            u = (Hinv[0, 0] * X + Hinv[0, 1] * Y + Hinv[0, 2]) / w + N / 2
            v = (Hinv[1, 0] * X + Hinv[1, 1] * Y + Hinv[1, 2]) / w + N / 2
            ui = np.floor(u).astype(np.int64); vi = np.floor(v).astype(np.int64)
            inside = (ui >= 0) & (ui < N) & (vi >= 0) & (vi < N)
            dark = np.zeros_like(inside)
            dark[inside] = mod[vi[inside], ui[inside]]
            val = np.where(dark, black, white).astype(np.float32)
            # screen rectangle centred horizontally on symbol, symbol at 35% of screen height
            sx0, sx1 = N / 2 - scr_w / 2, N / 2 + scr_w / 2
            sy0 = N / 2 - 0.35 * scr_h; sy1 = sy0 + scr_h
            on_screen = (u >= sx0) & (u < sx1) & (v >= sy0) & (v < sy1)
            on_phone = (u >= sx0 - bez) & (u < sx1 + bez) & (v >= sy0 - bez) & (v < sy1 + bez)
            if c.get("moire"):
                pu = ((u - sx0) * s_px) % 1.0; pv = ((v - sy0) * s_px) % 1.0
                ap = (np.abs(pu - 0.5) < 0.35) & (np.abs(pv - 0.5) < 0.35)
                val = val * np.where(ap, 1.0, 0.25).astype(np.float32) / (0.49 + 0.51 * 0.25)  # keep mean level
            val = np.where(on_screen, val, np.where(on_phone, 0.05, bg))
            acc += val
    img = acc / (S * S)
    if glare:
        span = N * ppm
        gx = cx + rng.uniform(-0.3, 0.3) * span; gy = cy + rng.uniform(-0.3, 0.3) * span
        img = img + 0.25 * np.exp(-((xs - gx) ** 2 + (ys - gy) ** 2) / (2 * (0.4 * span) ** 2))
    if c.get("banding"):
        ph = rng.uniform(0, 2 * math.pi)
        img = img * (1 + 0.15 * np.sin(2 * math.pi * ys / (H / 6) + ph))
    if c["blur"] > 0:
        img = gaussian_filter(img, c["blur"])
    if c.get("noise"):
        img = img + rng.standard_normal(img.shape).astype(np.float32) * (0.02 + 0.03 * np.sqrt(np.clip(img, 0, 1)))
    return (np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8)


def cid(sym, c):
    if "frame" in c:
        return f"{sym}__{c['cond']}__p0__b{c['blur']}__s{c['seed']}"
    return f"{sym}__{c['cond']}__p{c['ppm']}__b{c['blur']}__s{c['seed']}"


def work(args):
    sym, c, outdir = args
    path = os.path.join(outdir, sym["name"], cid(sym["name"], c) + ".png")
    if not os.path.exists(path):
        mod = np.array([[ch == "1" for ch in r] for r in sym["rows"]])
        seed = int(hashlib.sha256(cid(sym["name"], c).encode()).hexdigest()[:8], 16)
        img = render(mod, c, np.random.default_rng(seed))
        Image.fromarray(img).save(path, optimize=False, compress_level=3)
    return path


if __name__ == "__main__":
    from multiprocessing import Pool
    outdir = sys.argv[1]
    filt = sys.argv[2] if len(sys.argv) > 2 else ""
    syms = [s for s in json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "symbols.json"))) if filt in s["name"]]
    if os.environ.get("MODE") == "frames":
        syms = [s for s in syms if s["name"].startswith("shc2_")]
    jobs = []
    for s in syms:
        os.makedirs(os.path.join(outdir, s["name"]), exist_ok=True)
        mode = os.environ.get("MODE")
        for c in (refine_conditions(s["name"]) if mode == "refine" else frame_conditions(s["name"]) if mode == "frames" else conditions()):
            jobs.append((s, c, outdir))
    with Pool(int(os.environ.get("PROCS", "6"))) as p:
        for k, _ in enumerate(p.imap_unordered(work, jobs, chunksize=4)):
            if k % 200 == 0:
                print(f"{k}/{len(jobs)}", flush=True)
    print("done", len(jobs))
