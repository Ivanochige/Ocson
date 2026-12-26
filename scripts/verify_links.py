"""Verify local HTML asset references resolve."""
import re
from pathlib import Path

root = Path(__file__).resolve().parent.parent
missing = []
for html in sorted(root.glob("*.html")):
    for attr in re.findall(r'(?:src|href)="(\./[^"]+)"', html.read_text(encoding="utf-8")):
        target = root / attr[2:]
        if not target.exists():
            missing.append((html.name, attr))
if missing:
    for page, ref in missing:
        print(f"MISSING: {page} -> {ref}")
    raise SystemExit(1)
print("All local HTML references resolve.")
