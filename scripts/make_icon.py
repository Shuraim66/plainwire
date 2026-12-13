"""Draw the extension icon (original artwork, generated in code).

Concept: a git-style branch (three nodes) whose tip becomes a request arrow,
on a rounded deep-teal tile. Rendered at 4x and downsampled for smooth edges.
Usage: python3 scripts/make_icon.py  -> media/icon.png (128x128)
"""
from PIL import Image, ImageDraw

S = 4
W = 128 * S
img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

d.rounded_rectangle([0, 0, W - 1, W - 1], radius=26 * S, fill=(14, 92, 99, 255))
d.rounded_rectangle([6 * S, 6 * S, W - 6 * S, W - 6 * S], radius=21 * S, outline=(36, 140, 146, 255), width=2 * S)

white = (245, 250, 250, 255)
accent = (255, 196, 61, 255)
lw = 7 * S

# branch: trunk at x=38 from y=30 to y=98, branch curve to (70,64)
d.line([(38 * S, 30 * S), (38 * S, 98 * S)], fill=white, width=lw)
d.arc([38 * S - 32 * S, 30 * S, 38 * S + 32 * S, 94 * S], start=270, end=360, fill=white, width=lw)
# arrow shaft from branch tip to the right
d.line([(70 * S, 62 * S), (98 * S, 62 * S)], fill=accent, width=lw)
d.polygon([(110 * S, 62 * S), (94 * S, 50 * S), (94 * S, 74 * S)], fill=accent)

def node(cx, cy, r, fill):
    d.ellipse([(cx - r) * S, (cy - r) * S, (cx + r) * S, (cy + r) * S], fill=fill)
    d.ellipse([(cx - r + 4) * S, (cy - r + 4) * S, (cx + r - 4) * S, (cy + r - 4) * S], fill=(14, 92, 99, 255))

node(38, 30, 10, white)
node(38, 98, 10, white)
node(70, 62, 10, white)

img.resize((128, 128), Image.LANCZOS).save("media/icon.png")
print("wrote media/icon.png")
