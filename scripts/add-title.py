#!/usr/bin/env python3
"""Add films / TV to data/screen.json, with poster and credits from Wikipedia.

    python3 scripts/add-title.py "Parasite"
    python3 scripts/add-title.py "Severance" --tv --rating 4.5 --watched 2026-10
    python3 scripts/add-title.py "Heat" --year 1995 --rating 4 --liked
    python3 scripts/add-title.py --batch my-list.json      # [{title, year, rating, liked, watched}, ...]

For each title it finds the Wikipedia page that looks right, then saves:
title, year, type, poster (the infobox image), director(s), the top N billed
cast (default 4, see --cast), runtime in minutes, country and language.
It prints what it matched so you can check it; pass --year to disambiguate.
Rating, watched date, tags and review are yours to edit in data/screen.json.
Posters are Wikipedia's non-free infobox images, hotlinked from Wikimedia.
--dry-run prints without saving; --data writes somewhere else.
"""
import argparse
import datetime
import json
import pathlib
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://en.wikipedia.org/w/api.php"
DATA = pathlib.Path(__file__).resolve().parent.parent / "data" / "screen.json"
UA = {"User-Agent": "navoditte.github.io add-title script (personal site)"}
CAST_N = 4


def api(**params):
    params.update(format="json", formatversion="2")
    url = API + "?" + urllib.parse.urlencode(params)
    for attempt in range(6):
        try:
            time.sleep(0.45)
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=25) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            wait = int(e.headers.get("Retry-After", 0) or 0) if e.code == 429 else 0
            time.sleep(max(wait, 5 * (attempt + 1)) if e.code == 429 else 1.5 * (attempt + 1))
        except Exception:
            time.sleep(1.5 * (attempt + 1))
    print("  ! request failed:", params.get("action"), params.get("titles") or params.get("page") or params.get("srsearch"), file=sys.stderr)
    return {}


# ---- finding the page --------------------------------------------------------

def candidates(title, year, tv):
    kind = "TV series" if tv else "film"
    queries = [f"{title} {year} {kind}" if year else f"{title} {kind}", f"{title} ({kind})", title]
    seen, out = set(), []
    for q in queries:
        q = re.sub(r"[:!?\"]", " ", q)
        data = api(action="query", list="search", srsearch=q, srlimit=6, srnamespace=0)
        for hit in data.get("query", {}).get("search", []):
            if hit["title"] not in seen:
                seen.add(hit["title"])
                out.append(hit["title"])
        if len(out) >= 8:
            break
    return out[:10]


def details(titles):
    if not titles:
        return []
    data = api(action="query", prop="pageimages|description", piprop="thumbnail", pithumbsize=500,
               titles="|".join(titles), redirects=1)
    pages = {p["title"]: p for p in data.get("query", {}).get("pages", []) if "missing" not in p}
    return [pages[t] for t in titles if t in pages] + [p for t, p in pages.items() if t not in titles]


def norm(s):
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def pick(pages, title, year, tv):
    want = norm(title)
    best, best_score = None, -1
    for p in pages:
        desc = (p.get("description") or "").lower()
        name = norm(re.sub(r"\s*\(.*?\)\s*$", "", p["title"]))
        score = 0
        if re.search(r"soundtrack|film score|album|song|single|novel|video game|disambiguation|episode|comics?|book|play\b", desc + " " + p["title"].lower()):
            score -= 12
        if p["title"].lower().endswith("(film)") or p["title"].lower().endswith("(tv series)"):
            score += 1
        if "thumbnail" in p:
            score += 2
        if name == want:
            score += 4
        if tv and ("television" in desc or "tv series" in desc or "miniseries" in desc):
            score += 4
        if not tv and "film" in desc:
            score += 4
        if year and str(year) in desc:
            score += 3
        if score > best_score:
            best, best_score = p, score
    return best, best_score


# ---- reading the infobox -------------------------------------------------------

def find_infobox(text):
    m = re.search(r"\{\{\s*infobox (film|television)", text, re.I)
    if not m:
        return ""
    i, depth = m.start(), 0
    while i < len(text) - 1:
        two = text[i:i + 2]
        if two == "{{":
            depth += 1; i += 2; continue
        if two == "}}":
            depth -= 1; i += 2
            if depth == 0:
                return text[m.start():i]
            continue
        i += 1
    return text[m.start():]


def split_params(box):
    inner = box[2:-2] if box.endswith("}}") else box[2:]
    parts, cur, depth_t, depth_l, i = [], [], 0, 0, 0
    while i < len(inner):
        two = inner[i:i + 2]
        if two == "{{": depth_t += 1; cur.append(two); i += 2; continue
        if two == "}}": depth_t -= 1; cur.append(two); i += 2; continue
        if two == "[[": depth_l += 1; cur.append(two); i += 2; continue
        if two == "]]": depth_l -= 1; cur.append(two); i += 2; continue
        if inner[i] == "|" and depth_t == 0 and depth_l == 0:
            parts.append("".join(cur)); cur = []
        else:
            cur.append(inner[i])
        i += 1
    parts.append("".join(cur))
    fields = {}
    for p in parts[1:]:
        if "=" in p:
            k, v = p.split("=", 1)
            fields[k.strip().lower()] = v.strip()
    return fields


LIST_TEMPLATES = {"plainlist", "plain list", "ubl", "unbulleted list", "unbulleted", "flatlist", "flat list",
                  "hlist", "bulleted list", "collapsible list"}
PASS_TEMPLATES = {"nowrap", "nobr", "small", "smaller", "abbr", "lang", "transliteration"}


def expand(text):
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    text = re.sub(r"<ref[^>]*?/>", "", text)
    text = re.sub(r"<ref[^>]*>.*?</ref>", "", text, flags=re.S)
    for _ in range(8):
        def tpl(m):
            body = m.group(1)
            parts = [p.strip() for p in body.split("|")]
            name = parts[0].lower()
            args = [a for a in parts[1:] if "=" not in a.split("\n")[0][:12] or a.startswith("*")]
            if name in LIST_TEMPLATES:
                return "\n".join(a.lstrip("* ").strip() for a in "|".join(parts[1:]).replace("\n*", "\n").split("\n") if a.strip()) if name in ("plainlist", "plain list") else "\n".join(args)
            if name in PASS_TEMPLATES:
                return args[0] if args else ""
            return ""
        new = re.sub(r"\{\{([^{}]*)\}\}", tpl, text)
        if new == text:
            break
        text = new
    text = re.sub(r"\[\[(?:[^\]|]+\|)?([^\]]+)\]\]", r"\1", text)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = text.replace("&nbsp;", " ").replace("''", "")
    return text


def items(raw, limit=None):
    out = []
    for line in expand(raw).replace(" · ", "\n").split("\n"):
        line = line.strip().lstrip("*").strip()
        if line and line.lower() not in out and not line.startswith("{"):
            out.append(line)
    return out[:limit] if limit else out


def runtime(raw):
    if not raw:
        return 0
    m = re.search(r"\{\{\s*(?:duration|runtime)([^}]*)\}\}", raw, re.I)
    if m:
        h = re.search(r"h(?:ours)?\s*=\s*(\d+)", m.group(1))
        mi = re.search(r"m(?:in(?:utes)?)?\s*=\s*(\d+)", m.group(1))
        total = (int(h.group(1)) * 60 if h else 0) + (int(mi.group(1)) if mi else 0)
        if total:
            return total
    text = expand(raw)
    m = re.search(r"(\d+)\s*hours?(?:\s*(?:and)?\s*(\d+)\s*min)?", text)
    if m:
        return int(m.group(1)) * 60 + int(m.group(2) or 0)
    m = re.search(r"(\d{2,3})", text)
    return int(m.group(1)) if m else 0


def file_url(name, width=500):
    """Resolve a File: name to a thumbnail URL on Wikimedia."""
    name = re.sub(r"^(?:file|image):", "", name.strip(), flags=re.I).strip()
    if not name:
        return ""
    data = api(action="query", titles="File:" + name, prop="imageinfo", iiprop="url", iiurlwidth=width)
    for p in data.get("query", {}).get("pages", []):
        info = (p.get("imageinfo") or [{}])[0]
        return (info.get("thumburl") or info.get("url") or "").split("?")[0]
    return ""


def credits(page_title, tv, cast_n):
    data = api(action="parse", page=page_title, prop="wikitext", redirects=1)
    text = (data.get("parse") or {}).get("wikitext") or ""
    box = find_infobox(text)
    if not box:
        return {}
    f = split_params(box)
    out = {}
    img = expand(f.get("image", "")).split("\n")[0].split("|")[0].strip()
    if img:
        out["poster_file"] = img
    people = items(f.get("creator" if tv else "director", ""))
    if people:
        out["creator" if tv else "director"] = people
    cast = items(f.get("starring", ""), cast_n)
    if cast:
        out["cast"] = cast
    rt = runtime(f.get("runtime", "") or f.get("length", ""))
    if rt and not tv:
        out["runtime"] = rt
    for key, src in (("country", "country"), ("language", "language")):
        v = items(f.get(src, ""))
        if v:
            out[key] = v
    if tv:
        for key in ("num_seasons", "num_episodes"):
            m = re.search(r"\d+", expand(f.get(key, "")))
            if m:
                out[key.replace("num_", "")] = int(m.group(0))
    return out


# ---- putting it together ---------------------------------------------------

def build(title, year=None, tv=False, cast_n=CAST_N):
    pages = details(candidates(title, year, tv))
    match, score = pick(pages, title, year, tv)
    entry = {"title": title, "type": "tv" if tv else "film"}
    note = ""
    if match:
        desc = match.get("description") or ""
        m = re.search(r"\b(1[89]\d\d|20\d\d)\b", desc)
        if year:
            entry["year"] = year
        elif m:
            entry["year"] = int(m.group(1))
        entry["wiki"] = match["title"]
        if "thumbnail" in match:
            entry["poster"] = match["thumbnail"]["source"]
        entry.update(credits(match["title"], tv, cast_n))
        poster_file = entry.pop("poster_file", "")
        if poster_file and not entry.get("poster"):
            entry["poster"] = file_url(poster_file)
        elif poster_file:
            entry["poster"] = file_url(poster_file) or entry["poster"]
        note = f"{match['title']}  [{desc}]  score {score}" + ("" if entry.get("poster") else "  (no poster)")
        if score < 8:
            note += "  LOW CONFIDENCE"
    else:
        if year:
            entry["year"] = year
        note = "no Wikipedia match"
    return entry, note


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("title", nargs="?")
    ap.add_argument("--batch", type=pathlib.Path, help="JSON list of {title, year, rating, liked, watched, tv}")
    ap.add_argument("--tv", action="store_true", help="a TV series rather than a film")
    ap.add_argument("--year", type=int, help="release year, to disambiguate")
    ap.add_argument("--rating", type=float, help="0.5-5, half stars allowed")
    ap.add_argument("--liked", action="store_true", help="mark as liked (a heart)")
    ap.add_argument("--watched", help="YYYY-MM or YYYY-MM-DD (default: this month)")
    ap.add_argument("--tags", default="", help="comma separated")
    ap.add_argument("--cast", type=int, default=CAST_N, help="how many top-billed actors to keep")
    ap.add_argument("--data", type=pathlib.Path, default=DATA)
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    jobs = json.loads(a.batch.read_text()) if a.batch else [
        {"title": a.title, "year": a.year, "tv": a.tv, "rating": a.rating, "liked": a.liked,
         "watched": a.watched, "tags": a.tags}
    ]
    if not jobs or not jobs[0].get("title"):
        ap.error("give a title or --batch")

    existing = json.loads(a.data.read_text()) if a.data.exists() else []
    have = {(e["title"].lower(), e.get("year")) for e in existing}
    added = []
    for n, job in enumerate(jobs, 1):
        title, year, tv = job["title"], job.get("year"), bool(job.get("tv"))
        entry, note = build(title, year, tv, a.cast)
        tags = job.get("tags") or []
        if isinstance(tags, str):
            tags = [t.strip().lower() for t in tags.split(",") if t.strip()]
        entry["rating"] = job.get("rating") or 0
        if job.get("liked"):
            entry["liked"] = True
        entry["watched"] = job.get("watched") or datetime.date.today().strftime("%Y-%m")
        entry["tags"] = tags
        entry["review"] = []
        print(f"[{n}/{len(jobs)}] {title} ({year or '?'}) -> {note}", flush=True)
        if (entry["title"].lower(), entry.get("year")) in have:
            print("    already in the data file; skipping")
            continue
        added.append(entry)
        if a.batch and not a.dry_run:
            a.data.parent.mkdir(parents=True, exist_ok=True)
            a.data.write_text(json.dumps(existing + added, indent=2, ensure_ascii=False) + "\n")
    if not a.batch:
        print(json.dumps(added[-1] if added else {}, indent=2, ensure_ascii=False))
    if a.dry_run:
        return
    if added:
        a.data.parent.mkdir(parents=True, exist_ok=True)
        a.data.write_text(json.dumps(existing + added, indent=2, ensure_ascii=False) + "\n")
    print(f"Added {len(added)} to {a.data} ({len(existing) + len(added)} titles). Edit tags/review there.")


if __name__ == "__main__":
    sys.exit(main())
