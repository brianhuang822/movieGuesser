"""Detects puzzles that give away their own film title."""
import re
import unicodedata

# Titles made only of words no plot can avoid.
UNAVOIDABLE = {"Her"}


def _normalize(text):
    text = unicodedata.normalize("NFD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    return " ".join(re.findall(r"[a-z0-9]+", text.lower().replace("’", "'").replace("'", "")))


def leaks_title(title, puzzle):
    """True if the puzzle contains the title, ignoring case, accents,
    punctuation, plurals and a leading article. For "Name: Subtitle"
    titles, either half on its own counts too."""
    if title in UNAVOIDABLE:
        return False
    text = _normalize(puzzle)
    for part in [title, *title.split(":")]:
        core = re.sub(r"^(the|a|an) ", "", _normalize(part))
        if core and re.search(rf"\b{re.escape(core)}s?\b", text):
            return True
    return False
