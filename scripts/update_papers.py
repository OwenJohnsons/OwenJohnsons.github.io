"""Recent papers deck for the research page, in the spirit of arxiv_on_deck.

Finds Owen A. Johnson's newest arXiv papers, pulls the first figure out of each paper's
LaTeX source (falling back to the first page of the PDF), and writes
_data/recent_papers.json, which _includes/paper_deck.html renders. No API token needed.

Run:  python scripts/update_papers.py            (needs poppler-utils and ghostscript)
"""
from __future__ import annotations

import gzip
import io
import json
import pathlib
import re
import subprocess
import tarfile
import tempfile
import time
import unicodedata
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / "_data" / "recent_papers.json"
IMG_DIR = ROOT / "assets" / "papers"
N_PAPERS = 6

# Who to match: (surname, first initial, middle initial or None). Johnson is a common
# name, so an author with a middle initial only counts when it is the right one
# ("O. A. Johnson" yes, "O. B. Johnson" no); no middle initial is accepted.
AUTHORS = [("Johnson", "O", "A")]
# If an author's first name is spelled out it must be this one ("Olivia Johnson" is not you).
FIRST_NAME = "owen"
# How the name is searched on arXiv: each spelling is tried.
SEARCH_NAMES = ["Owen A. Johnson", "Owen Johnson", "O. A. Johnson", "O. Johnson"]
# Only keep papers in these arXiv archives (cuts out same-name authors in other fields).
CATEGORIES = ("astro-ph",)

ATOM = "{http://www.w3.org/2005/Atom}"
ARXIV = "{http://arxiv.org/schemas/atom}"
UA = {"User-Agent": "radio-transients.space paper deck (github.com/TCD-Radio-Transients-Group)"}


def get(url: str, tries: int = 3) -> bytes:
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return r.read()
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(5 * (i + 1))
    raise RuntimeError("unreachable")


def plain(s: str) -> str:
    return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()


def is_group_author(name: str) -> bool:
    if "," in name:                                   # "Keane, E. F." -> "E. F. Keane"
        last, first = name.split(",", 1)
        name = f"{first} {last}"
    parts = plain(name).replace(".", " ").split()
    if not parts:
        return False
    for surname, initial, middle in AUTHORS:
        if parts[-1] != surname.lower() or parts[0][:1] != initial.lower():
            continue
        if len(parts[0]) > 1 and parts[0] != FIRST_NAME:
            continue
        mids = [p[:1] for p in parts[1:-1]]
        if middle and mids and mids[0] != middle.lower():
            continue
        return True
    return False


def search() -> list[dict]:
    phrases = [f'au:"{n}"' for n in SEARCH_NAMES]
    initials = [f"au:{s}_{i}" for s, i, _ in AUTHORS]
    terms = " OR ".join(phrases + initials)
    q = urllib.parse.urlencode({"search_query": terms, "sortBy": "submittedDate",
                                "sortOrder": "descending", "max_results": 60})
    feed = ET.fromstring(get(f"https://export.arxiv.org/api/query?{q}"))
    papers, seen_titles = [], set()
    for e in feed.findall(f"{ATOM}entry"):
        authors = [a.findtext(f"{ATOM}name", "").strip() for a in e.findall(f"{ATOM}author")]
        cats = [c.get("term", "") for c in e.findall(f"{ATOM}category")]
        if not any(is_group_author(a) for a in authors):
            continue
        if not any(c.startswith(CATEGORIES) for c in cats):
            continue
        title_key = re.sub(r"[^a-z0-9]", "", plain(e.findtext(f"{ATOM}title", "")))
        if title_key in seen_titles:                  # same paper posted twice: keep the newest
            continue
        seen_titles.add(title_key)
        abs_url = e.findtext(f"{ATOM}id", "").strip()
        aid = re.sub(r"v\d+$", "", abs_url.rsplit("/abs/", 1)[-1])
        papers.append({
            "id": aid,
            "url": f"https://arxiv.org/abs/{aid}",
            "title": " ".join(e.findtext(f"{ATOM}title", "").split()),
            "abstract": " ".join(e.findtext(f"{ATOM}summary", "").split()),
            "authors": authors,
            "date": e.findtext(f"{ATOM}published", "")[:10],
            "journal": (e.findtext(f"{ARXIV}journal_ref") or "").strip(),
        })
        if len(papers) == N_PAPERS:
            break
    return papers


# ---------- figures ----------

GRAPHICS = re.compile(r"\\(?:includegraphics\*?(?:\[[^\]]*\])?|plotone|epsscale\{[^}]*\}\s*\\plotone)\s*\{([^}]+)\}")
EXTS = ["", ".pdf", ".png", ".jpg", ".jpeg", ".eps", ".ps"]


def unpack(blob: bytes, dest: pathlib.Path) -> None:
    try:
        with tarfile.open(fileobj=io.BytesIO(blob)) as t:
            for m in t.getmembers():
                if m.isfile() and ".." not in m.name and not m.name.startswith("/"):
                    t.extract(m, dest)
        return
    except tarfile.ReadError:
        pass
    try:
        blob = gzip.decompress(blob)
    except OSError:
        pass
    (dest / "main.tex").write_bytes(blob)


def first_figure(src: pathlib.Path) -> pathlib.Path | None:
    texs = sorted(src.rglob("*.tex"), key=lambda p: (b"\\documentclass" not in p.read_bytes(), len(str(p))))
    files = {p.relative_to(src).as_posix().lower(): p for p in src.rglob("*") if p.is_file()}
    for tex in texs:
        text = tex.read_text(errors="ignore")
        text = re.sub(r"(?<!\\)%.*", "", text)                       # drop comments
        text = text.split("\\begin{document}", 1)[-1]
        for m in GRAPHICS.finditer(text):
            name = m.group(1).strip().strip('"').lstrip("./")
            for ext in EXTS:
                for key in (name + ext, (tex.parent.relative_to(src) / (name + ext)).as_posix()):
                    hit = files.get(key.lower().lstrip("./"))
                    if hit and hit.suffix.lower() in EXTS[1:]:
                        return hit
    return None


def to_jpeg(path: pathlib.Path, out: pathlib.Path) -> bool:
    from PIL import Image
    tmp = out.with_suffix(".tmp.png")
    try:
        ext = path.suffix.lower()
        if ext == ".pdf":
            subprocess.run(["pdftoppm", "-png", "-r", "160", "-f", "1", "-l", "1", "-singlefile",
                            str(path), str(tmp.with_suffix(""))], check=True, timeout=120)
            src = tmp
        elif ext in (".eps", ".ps"):
            subprocess.run(["gs", "-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-dEPSCrop", "-sDEVICE=png16m",
                            "-r160", f"-sOutputFile={tmp}", str(path)], check=True, timeout=120)
            src = tmp
        else:
            src = path
        im = Image.open(src)
        if im.mode in ("RGBA", "LA", "P"):
            im = im.convert("RGBA")
            bg = Image.new("RGB", im.size, (255, 255, 255))
            bg.paste(im, mask=im.split()[-1])
            im = bg
        im = im.convert("RGB")
        im.thumbnail((1200, 900))
        if min(im.size) < 80:
            return False
        im.save(out, "JPEG", quality=82, optimize=True, progressive=True)
        return True
    except Exception as e:
        print(f"  could not convert {path.name}: {e}")
        return False
    finally:
        tmp.unlink(missing_ok=True)


def figure_for(p: dict) -> str | None:
    out = IMG_DIR / f"{p['id'].replace('/', '_')}.jpg"
    if out.exists():
        return out.name
    with tempfile.TemporaryDirectory() as d:
        d = pathlib.Path(d)
        try:
            unpack(get(f"https://arxiv.org/e-print/{p['id']}"), d)
            fig = first_figure(d)
            if fig and to_jpeg(fig, out):
                print(f"  figure from source: {fig.name}")
                return out.name
        except Exception as e:
            print(f"  source unavailable: {e}")
        try:                                                   # fallback: first page of the PDF
            pdf = d / "paper.pdf"
            pdf.write_bytes(get(f"https://arxiv.org/pdf/{p['id']}"))
            if to_jpeg(pdf, out):
                print("  figure: first page of the PDF")
                return out.name
        except Exception as e:
            print(f"  pdf unavailable: {e}")
    return None


# ---------- data ----------

def short_authors(names: list[str]) -> str:
    last = lambda n: n.split()[-1] if n.split() else n
    if len(names) == 1:
        return names[0]
    if len(names) == 2:
        return f"{names[0]} and {names[1]}"
    me = [n for n in names[1:] if is_group_author(n)]
    tail = f", with {me[0]}" if me and not is_group_author(names[0]) else ""
    return f"{last(names[0])} et al.{tail}"


SYMBOLS = {r"\\geq": "≥", r"\\leq": "≤", r"\\gtrsim": "≳", r"\\lesssim": "≲", r"\\sim": "∼", r"\\simeq": "≃", r"\\approx": "≈",
           r"\\times": "×", r"\\pm": "±", r"\\mu": "μ", r"\\alpha": "α", r"\\beta": "β", r"\\sigma": "σ",
           r"\\tau": "τ", r"\\nu": "ν", r"\\odot": "⊙", r"\\%": "%", r"\\&": "&"}


def clean_abstract(s: str) -> str:
    for k, v in SYMBOLS.items():
        s = re.sub(k + r"(?![a-zA-Z])", v, s)
    s = re.sub(r"\\[a-zA-Z]+\{([^}]*)\}", r"\1", s)
    s = re.sub(r"([\^_])\{([^}]*)\}", r"\1\2", s)
    s = s.replace("~", " ").replace("$", "").replace("\\", "")
    return s


def main() -> None:
    IMG_DIR.mkdir(parents=True, exist_ok=True)
    papers = search()
    if not papers:
        raise SystemExit("arXiv returned no matching papers; leaving the page unchanged")
    for p in papers:
        print(f"{p['id']}  {p['title'][:70]}")
        p["image"] = figure_for(p)
        time.sleep(3)                                           # be polite to arXiv
    keep = {p["image"] for p in papers if p.get("image")}
    for old in IMG_DIR.glob("*.jpg"):                           # drop figures no longer shown
        if old.name not in keep:
            old.unlink()
    out = [{
        "id": p["id"], "url": p["url"], "title": p["title"],
        "authors": short_authors(p["authors"]), "first_author": is_group_author(p["authors"][0]),
        "date": p["date"], "date_text": time.strftime("%-d %B %Y", time.strptime(p["date"], "%Y-%m-%d")),
        "venue": p["journal"] or f"arXiv:{p['id']}", "abstract": clean_abstract(p["abstract"]),
        "image": f"/assets/papers/{p['image']}" if p.get("image") else None,
    } for p in papers]
    DATA.write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {len(out)} papers to _data/{DATA.name}")


if __name__ == "__main__":
    main()
