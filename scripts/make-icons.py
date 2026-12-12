"""Genera los iconos PNG de la PWA (ejecutado una vez; los PNG ya están en public/icons)."""
from PIL import Image, ImageDraw
import os
OUT = os.path.join(os.path.dirname(__file__), "..", "public", "icons")
os.makedirs(OUT, exist_ok=True)

def icon(size, rounded, pad=0.0):
    S = size * 4
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    grad = Image.new("RGBA", (S, S))
    gp = grad.load()
    a, b = (59, 130, 246), (20, 184, 166)
    for y in range(S):
        for x in range(S):
            t = (x + y) / (2 * S)
            gp[x, y] = tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3)) + (255,)
    mask = Image.new("L", (S, S), 0)
    md = ImageDraw.Draw(mask)
    if rounded:
        md.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.23), fill=255)
    else:
        md.rectangle([0, 0, S, S], fill=255)
    img.paste(grad, (0, 0), mask)
    d = ImageDraw.Draw(img)
    s = 1 - 2 * pad
    o = S * pad
    def P(x, y):
        return (o + x * S * s, o + y * S * s)
    # Dos bocadillos superpuestos: conversación en dos idiomas
    rr = int(S * s * 0.09)
    d.rounded_rectangle([*P(0.16, 0.22), *P(0.62, 0.56)], radius=rr, fill="white")
    d.polygon([P(0.26, 0.54), P(0.24, 0.68), P(0.38, 0.55)], fill="white")
    d.rounded_rectangle([*P(0.40, 0.44), *P(0.84, 0.76)], radius=rr, fill=(255, 255, 255, 150))
    d.polygon([P(0.74, 0.74), P(0.77, 0.86), P(0.64, 0.75)], fill=(255, 255, 255, 150))
    lw = int(S * s * 0.035)
    for y in (0.33, 0.43):
        d.line([P(0.25, y), P(0.53 if y < 0.4 else 0.45, y)], fill=(59, 130, 246), width=lw)
    return img.resize((size, size), Image.LANCZOS)

icon(180, False).save(os.path.join(OUT, "apple-touch-icon.png"))
icon(192, True).save(os.path.join(OUT, "icon-192.png"))
icon(512, True).save(os.path.join(OUT, "icon-512.png"))
icon(512, False, pad=0.1).save(os.path.join(OUT, "icon-maskable-512.png"))
print("ok")
