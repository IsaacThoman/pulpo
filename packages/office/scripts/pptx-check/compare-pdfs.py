"""Compares PowerPoint's PDF of each original with PowerPoint's PDF of our export, slide by slide.

usage: python -I compare-pdfs.py <orig-pdf-dir> <export-pdf-dir> <out-dir>
Score: mean absolute difference (0-255) after downscaling to 25% with a blur (as the slides spike's compare.py).
"""
import subprocess, sys, json
from pathlib import Path
from PIL import Image, ImageChops, ImageFilter, ImageStat

orig, exp, out = map(Path, sys.argv[1:4])
out.mkdir(parents=True, exist_ok=True)

def pages(pdf, prefix):
    subprocess.run(['pdftoppm', '-r', '48', '-png', str(pdf), str(out / prefix)], check=True)
    return sorted(out.glob(prefix + '-*.png'))

def score(a, b):
    w, h = a.size
    small = (max(1, w // 4), max(1, h // 4))
    a2 = a.convert('L').resize(small, Image.BILINEAR).filter(ImageFilter.GaussianBlur(1))
    b2 = b.convert('L').resize(small, Image.BILINEAR).filter(ImageFilter.GaussianBlur(1))
    return ImageStat.Stat(ImageChops.difference(a2, b2)).mean[0]

results = {}
for pdf in sorted(orig.glob('orig-*.pdf')):
    name = pdf.stem[5:]
    other = exp / f'{name}.pdf'
    if not other.exists():
        results[name] = 'missing export'
        continue
    a = pages(pdf, f'o-{name}')
    b = pages(other, f'e-{name}')
    if len(a) != len(b):
        results[name] = f'page count {len(a)} vs {len(b)}'
        continue
    scores = []
    for pa, pb in zip(a, b):
        ia, ib = Image.open(pa).convert('RGB'), Image.open(pb).convert('RGB')
        if ia.size != ib.size: ib = ib.resize(ia.size)
        scores.append(round(score(ia, ib), 2))
        sheet = Image.new('RGB', (ia.width * 2 + 8, ia.height), 'white')
        sheet.paste(ia, (0, 0)); sheet.paste(ib, (ia.width + 8, 0))
        sheet.save(out / f'cmp-{pa.stem[2:]}.png')
    results[name] = scores
print(json.dumps(results, indent=1))
