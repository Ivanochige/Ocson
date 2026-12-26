"""Basic structure sanity check for Firebase rules files."""
from pathlib import Path

root = Path(__file__).resolve().parent.parent
for name in ("firestore.rules", "storage.rules"):
    text = (root / name).read_text(encoding="utf-8")
    # Remove string literals and comments before checking delimiters.
    import re
    clean = re.sub(r"//.*", "", text)
    clean = re.sub(r'"(?:\\.|[^"\\])*"', '""', clean)
    for opener, closer in (("{", "}"), ("(", ")")):
        if clean.count(opener) != clean.count(closer):
            raise SystemExit(f"{name}: unbalanced {opener}{closer}")
    if "service cloud.firestore" not in text and "service firebase.storage" not in text:
        raise SystemExit(f"{name}: missing service declaration")
    print(f"{name}: structure OK")
