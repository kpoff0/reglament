"""Render NSIS artwork using the supplied Reglatrix icon."""
from pathlib import Path
import sys

from PIL import Image, ImageOps


icon_path = Path(sys.argv[1])
output = Path(sys.argv[2])
with Image.open(icon_path) as source:
    icon = source.convert("RGBA")

for name, size, logo_size, position, colors in (
    ("welcome.bmp", (164, 314), 110, (27, 74), ("#16122a", "#36244d")),
    ("header.bmp", (150, 57), 44, (98, 6), ("#ffffff", "#ffffff")),
):
    gradient = Image.linear_gradient("L").resize(size)
    canvas = ImageOps.colorize(gradient, *colors)
    logo = icon.resize((logo_size, logo_size), Image.Resampling.LANCZOS)
    canvas.paste(logo, position, logo)
    canvas.save(output / name)
