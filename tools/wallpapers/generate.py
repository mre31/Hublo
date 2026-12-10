#!/usr/bin/env python3
"""Procedurally renders Hublo's extra built-in wallpapers (original artwork, MIT).

Usage: generate.py OUT_DIR [name ...]
Needs numpy and Pillow. Output is deterministic (fixed seeds).
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

W, H = 2558, 1600


def hexrgb(value):
    value = value.lstrip("#")
    return np.array([int(value[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float32) / 255.0


def gradient(stops, t):
    """Piecewise-linear colour ramp. stops = [(pos, '#hex'), ...], t shape (...)."""
    pos = np.array([p for p, _ in stops], dtype=np.float32)
    cols = np.stack([hexrgb(c) for _, c in stops])
    out = np.empty(t.shape + (3,), dtype=np.float32)
    for ch in range(3):
        out[..., ch] = np.interp(t, pos, cols[:, ch])
    return out


def smooth_noise_1d(rng, n, scale):
    pts = rng.random(n // scale + 3).astype(np.float32)
    x = np.arange(n, dtype=np.float32) / scale
    i = x.astype(int)
    f = x - i
    f = f * f * (3 - 2 * f)
    return pts[i] * (1 - f) + pts[i + 1] * f


def ridge(rng, base, amp, rough=0.55, octaves=7, sharp=0.0):
    """Mountain silhouette: y (px from top) per column."""
    total = np.zeros(W, dtype=np.float32)
    a, s, norm = 1.0, 520, 0.0
    for _ in range(octaves):
        n = smooth_noise_1d(rng, W, max(s, 2))
        if sharp:
            n = 1 - np.abs(2 * n - 1) * 1.0
            n = n ** (1 + sharp)
        total += a * n
        norm += a
        a *= rough
        s //= 2
    total /= norm
    return base - amp * total


def noise2d(rng, h, w, scale):
    gh, gw = h // scale + 3, w // scale + 3
    grid = rng.random((gh, gw)).astype(np.float32)
    img = Image.fromarray((grid * 255).astype(np.uint8)).resize((w + scale * 2, h + scale * 2), Image.BICUBIC)
    return np.asarray(img, dtype=np.float32)[:h, :w] / 255.0


def fbm2d(rng, h, w, scale, octaves=5):
    total = np.zeros((h, w), dtype=np.float32)
    a, norm = 1.0, 0.0
    for _ in range(octaves):
        total += a * noise2d(rng, h, w, max(scale, 4))
        norm += a
        a *= 0.5
        scale //= 2
    return total / norm


def finish(img, rng, vignette=0.28, grain=0.012):
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    d = np.sqrt(((xx - W / 2) / (W / 2)) ** 2 + ((yy - H * 0.45) / (H / 2)) ** 2)
    img = img * (1 - vignette * np.clip(d - 0.45, 0, 1) ** 1.6)[..., None]
    img += rng.normal(0, grain, img.shape).astype(np.float32)
    # gentle filmic S-curve
    img = np.clip(img, 0, 1)
    img = img * img * (3 - 2 * img) * 0.35 + img * 0.65
    return Image.fromarray((np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8))


def glow(yy, xx, cx, cy, radius, power=2.0):
    d = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2) / radius
    return np.exp(-(d ** power))


def stars(rng, img, density, ymax, strength=1.0):
    layer = np.zeros((H, W), dtype=np.float32)
    n = int(density)
    ys = (rng.random(n) ** 1.4 * ymax).astype(int)
    xs = rng.integers(0, W, n)
    layer[ys, xs] = rng.random(n) ** 3 * strength + 0.15
    big = Image.fromarray((np.clip(layer, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.9))
    layer = np.asarray(big, dtype=np.float32) / 255.0 * 3.2
    return img + layer[..., None] * np.array([0.9, 0.95, 1.0], dtype=np.float32)


def draw_layers(img, rng, horizon, layers, haze_color, yy, xx):
    """layers: list of dict(base, amp, color, haze, sharp, rough). Back to front."""
    for L in layers:
        top = ridge(rng, L["base"], L["amp"], L.get("rough", 0.55), L.get("octaves", 7), L.get("sharp", 0.0))
        mask = np.clip((yy - top[None, :]) / 1.6, 0, 1)
        # vertical shading: lighter near ridge crest, darker toward base
        depth = np.clip((yy - top[None, :]) / max(L["amp"] * 2.2, 1), 0, 1)
        col = hexrgb(L["color"])[None, None, :] * (1.0 - 0.38 * depth[..., None])
        rim = np.exp(-np.clip(yy - top[None, :], 0, None) / 7.0) * L.get("rim", 0.0)
        col = col + rim[..., None] * hexrgb(L.get("rim_color", "#ffffff"))[None, None, :]
        # valley haze: stronger toward the bottom of each layer
        haze = L["haze"] * (0.35 + 0.65 * depth)
        col = col * (1 - haze[..., None]) + haze_color[None, None, :] * haze[..., None]
        img = img * (1 - mask[..., None]) + col * mask[..., None]
    return img


def reflect(img, rng, waterline, tint, strength=0.78, ripple=2.2):
    """Mirror everything above waterline into the water below it."""
    out = img.copy()
    rows = H - waterline
    src = np.arange(rows)
    src = waterline - 1 - src
    src = np.clip(src, 0, H - 1)
    refl = img[src, :, :]
    wob = (fbm2d(rng, rows, W, 140, 4) - 0.5) * 2
    shifts = (wob[:, :1] * 0 + np.sin(np.arange(rows)[:, None] * 0.35) * ripple * (0.4 + np.arange(rows)[:, None] / rows * 3)).astype(int)
    cols = (np.arange(W)[None, :] + shifts) % W
    refl = np.take_along_axis(refl, cols[..., None].repeat(3, axis=2), axis=1)
    fade = 1 - np.linspace(0, 0.55, rows, dtype=np.float32)[:, None, None]
    refl = refl * strength * fade
    refl = refl * (1 - 0.15) + tint[None, None, :] * 0.15
    out[waterline:] = refl
    return out


# --------------------------------------------------------------------------
def twilight(rng):
    """Magenta dusk over layered ridges and a still lake."""
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    horizon = 880
    t = np.clip(yy / horizon, 0, 1)
    sky = gradient([(0, "#1a1038"), (0.35, "#4b1d6b"), (0.62, "#b2336f"), (0.85, "#f0745f"), (1.0, "#ffc58a")], t)
    sky = sky + glow(yy, xx, W * 0.64, horizon + 40, 640, 1.5)[..., None] * np.array([1.0, 0.62, 0.42], dtype=np.float32) * 0.55
    sky = stars(rng, sky, 900, 380)
    clouds = np.clip(fbm2d(rng, H, W, 300, 5) - 0.45, 0, 1) * 2.2
    cl_mask = np.clip(1 - yy / (horizon * 0.95), 0, 1) ** 0.6 * np.clip(yy / 120, 0, 1)
    sky = sky + (clouds * cl_mask)[..., None] * np.array([0.55, 0.22, 0.38], dtype=np.float32) * 0.9
    haze = hexrgb("#f08a78")
    img = draw_layers(sky, rng, horizon, [
        dict(base=horizon - 40, amp=250, color="#7a2f6d", haze=0.62, sharp=0.5, rim=0.08, rim_color="#ffb59a"),
        dict(base=horizon - 10, amp=200, color="#5a2468", haze=0.5, sharp=0.35),
        dict(base=horizon + 5, amp=150, color="#3d1a55", haze=0.36, sharp=0.2),
        dict(base=horizon + 15, amp=90, color="#241238", haze=0.18, rough=0.5),
    ], haze, yy, xx)
    img[horizon + 18:] = img[horizon + 18:] * 0 + hexrgb("#2a1646")
    img = reflect(img, rng, horizon + 18, hexrgb("#6a2a6c"))
    return finish(img, rng)


def lagoon(rng):
    """Turquoise pre-dawn: moon, soft mist and rock stacks over calm water."""
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    horizon = 960
    t = np.clip(yy / horizon, 0, 1)
    sky = gradient([(0, "#031a2a"), (0.45, "#0a4a5e"), (0.8, "#1e9aa6"), (1.0, "#9be3d4")], t)
    sky = sky + glow(yy, xx, W * 0.3, 440, 220, 2.0)[..., None] * np.array([0.9, 1.0, 1.0], dtype=np.float32) * 0.95
    sky = sky + glow(yy, xx, W * 0.3, 440, 620, 1.3)[..., None] * np.array([0.2, 0.5, 0.55], dtype=np.float32) * 0.45
    sky = stars(rng, sky, 1400, 560)
    # moon disc
    d = np.sqrt((xx - W * 0.3) ** 2 + (yy - 440) ** 2)
    disc = np.clip((82 - d) / 2.5, 0, 1)
    sky = sky * (1 - disc[..., None]) + hexrgb("#f4fffb")[None, None, :] * disc[..., None]
    haze = hexrgb("#6fd0c4")
    img = draw_layers(sky, rng, horizon, [
        dict(base=horizon - 20, amp=170, color="#0f6b73", haze=0.62, sharp=0.2),
        dict(base=horizon, amp=130, color="#0a4d5c", haze=0.45, sharp=0.5, rim=0.05, rim_color="#bff6ea"),
        dict(base=horizon + 6, amp=70, color="#06303f", haze=0.22, rough=0.5),
    ], haze, yy, xx)
    img[horizon + 10:] = hexrgb("#0a3c4c")
    img = reflect(img, rng, horizon + 10, hexrgb("#0e5a66"), strength=0.85)
    rows = H - (horizon + 10)
    ry = horizon + 10 + (horizon + 10 - 440)
    wy = yy[horizon + 10:] - ry
    shim = 0.55 + 0.45 * np.sin(yy[horizon + 10:] * 0.55)
    refl_glow = np.exp(-(((xx[horizon + 10:] - W * 0.3) / (60 + 0.12 * np.abs(wy) + 40)) ** 2 + (wy / 360.0) ** 2)) * shim
    img[horizon + 10:] += refl_glow[..., None] * np.array([0.35, 0.75, 0.75], dtype=np.float32) * 0.9
    # soft mist band
    mist = fbm2d(rng, H, W, 260, 5)
    band = np.exp(-((yy - (horizon - 30)) / 70.0) ** 2)
    img = img + (np.clip(mist - 0.35, 0, 1) * band * 0.75)[..., None] * hexrgb("#bff4e8")[None, None, :]
    return finish(img, rng)


def savanna(rng):
    """Golden-hour rolling hills with a low amber sun."""
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    horizon = 860
    t = np.clip(yy / horizon, 0, 1)
    sky = gradient([(0, "#3b2a5c"), (0.35, "#b46a6f"), (0.7, "#f6a352"), (1.0, "#ffd98a")], t)
    sx, sy = W * 0.72, horizon - 150
    sky = sky + glow(yy, xx, sx, sy, 420, 1.4)[..., None] * np.array([1.0, 0.82, 0.45], dtype=np.float32) * 0.8
    d = np.sqrt((xx - sx) ** 2 + (yy - sy) ** 2)
    disc = np.clip((70 - d) / 3, 0, 1)
    sky = sky * (1 - disc[..., None]) + hexrgb("#fff2c9")[None, None, :] * disc[..., None]
    clouds = np.clip(fbm2d(rng, H, W, 220, 5) - 0.5, 0, 1) * 2.0
    cl_mask = np.clip(1 - yy / horizon, 0, 1) ** 0.5 * np.clip(yy / 100, 0, 1)
    sky = sky + (clouds * cl_mask)[..., None] * np.array([0.5, 0.28, 0.2], dtype=np.float32)
    ang = np.arctan2(yy - sy, xx - sx)
    rays = (np.sin(ang * 14 + 0.4) * 0.5 + 0.5) ** 6 * glow(yy, xx, sx, sy, 1100, 1.0) * np.clip(1 - yy / (H * 0.95), 0, 1) * np.clip(d / 200, 0, 1)
    sky = sky + rays[..., None] * np.array([1.0, 0.75, 0.4], dtype=np.float32) * 0.16
    haze = hexrgb("#ffc27a")
    img = draw_layers(sky, rng, horizon, [
        dict(base=horizon + 10, amp=130, color="#b0604c", haze=0.6, rough=0.45, octaves=5),
        dict(base=horizon + 80, amp=150, color="#8a4a3e", haze=0.5, rough=0.45, octaves=5, rim=0.12, rim_color="#ffd9a0"),
        dict(base=horizon + 190, amp=190, color="#633630", haze=0.38, rough=0.42, octaves=5, rim=0.14, rim_color="#ffd29a"),
        dict(base=horizon + 330, amp=220, color="#3f2326", haze=0.2, rough=0.4, octaves=5, rim=0.16, rim_color="#ffc785"),
        dict(base=horizon + 520, amp=260, color="#241519", haze=0.08, rough=0.4, octaves=5, rim=0.16, rim_color="#ffbb70"),
    ], haze, yy, xx)
    return finish(img, rng, vignette=0.32)


def ember(rng):
    """Volcanic crimson night: jagged ridges lit by a red horizon glow, drifting embers."""
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    horizon = 980
    t = np.clip(yy / horizon, 0, 1)
    sky = gradient([(0, "#0a0610"), (0.45, "#2a0d1c"), (0.75, "#7a1425"), (0.93, "#e2432f"), (1.0, "#ff9a4a")], t)
    sky = sky + glow(yy, xx, W * 0.42, horizon, 900, 1.2)[..., None] * np.array([1.0, 0.3, 0.18], dtype=np.float32) * 0.55
    sky = stars(rng, sky, 500, 420, 0.7)
    smoke = np.clip(fbm2d(rng, H, W, 260, 5) - 0.4, 0, 1) * 1.8
    sky = sky + (smoke * np.clip(1 - yy / horizon, 0, 1) * 0.5)[..., None] * np.array([0.35, 0.08, 0.1], dtype=np.float32)
    haze = hexrgb("#c3352a")
    img = draw_layers(sky, rng, horizon, [
        dict(base=horizon - 20, amp=330, color="#3b0f1a", haze=0.55, sharp=1.2, octaves=8, rim=0.1, rim_color="#ff7a4a"),
        dict(base=horizon + 40, amp=300, color="#240913", haze=0.38, sharp=1.1, octaves=8, rim=0.12, rim_color="#ff6a3a"),
        dict(base=horizon + 150, amp=260, color="#14060c", haze=0.2, sharp=0.9, octaves=8, rim=0.1, rim_color="#ff5a30"),
        dict(base=horizon + 330, amp=200, color="#0a0307", haze=0.08, sharp=0.6, octaves=7),
    ], haze, yy, xx)
    # embers
    layer = np.zeros((H, W), dtype=np.float32)
    n = 700
    ys = (rng.random(n) ** 0.7 * horizon * 1.05).astype(int)
    xs = (W * 0.42 + rng.normal(0, 640, n)).astype(int) % W
    layer[np.clip(ys, 0, H - 1), xs] = rng.random(n) ** 2 + 0.3
    em = np.asarray(Image.fromarray((layer * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.6)), dtype=np.float32) / 255.0 * 9
    img = img + em[..., None] * np.array([1.0, 0.45, 0.15], dtype=np.float32)
    return finish(img, rng, vignette=0.36)


SCENES = {"twilight": twilight, "lagoon": lagoon, "savanna": savanna, "ember": ember}

if __name__ == "__main__":
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    names = sys.argv[2:] or list(SCENES)
    for i, name in enumerate(names):
        rng = np.random.default_rng(1000 + list(SCENES).index(name))
        img = SCENES[name](rng)
        img.save(out / f"{name}.jpg", quality=86, optimize=True, progressive=True)
        print("wrote", name)
