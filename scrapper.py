"""Scrapes Best Picture nominees and the films in lists/, with their plots,
clue details and posters, from Wikipedia into movie_data/. Safe to re-run: films already
saved are only topped up."""
import glob
import hashlib
import json
import os
import re
import time
from urllib.parse import unquote, urljoin

import requests
from bs4 import BeautifulSoup

LIST_URL = "https://en.wikipedia.org/wiki/Academy_Award_for_Best_Picture"
API_URL = "https://en.wikipedia.org/w/api.php"
# Wikimedia asks automated clients to say what they are. If you get blocked,
# add a contact address or URL here:
# https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy
HEADERS = {"User-Agent": "MovieGuesserBot/1.0"}
WINNER_ROW_COLOUR = "faeb86"
# Wikimedia only serves certain widths: https://www.mediawiki.org/wiki/Common_thumbnail_sizes
POSTER_WIDTH = 330


def fetch(url, params=None):
    for attempt in range(8):
        response = requests.get(url, params=params, headers=HEADERS, timeout=40)
        if response.status_code != 429:
            break
        time.sleep(int(response.headers.get("Retry-After", 5)) + 10 * attempt)
    response.raise_for_status()
    return response.text


def parse_nominees(html):
    """Every nominee on the Best Picture page, in ceremony order."""
    soup = BeautifulSoup(html, "html.parser")
    movies = []

    for table in soup.find_all("table", class_="wikitable"):
        rows = table.find_all("tr")
        if not rows or not rows[0].get_text(" ", strip=True).startswith("Year of film release"):
            continue  # statistics tables

        year = None
        for row in rows[1:]:
            # The year is a header cell spanning its films ("1927/28 (1st)").
            year_cell = row.find("th")
            if year_cell:
                match = re.match(r"\s*(\d{4})", year_cell.get_text())
                if match:
                    year = match.group(1)

            film_cell = row.find("td")
            link = film_cell and film_cell.find("a", href=re.compile(r"/wiki/"))
            if not link:
                continue
            movies.append({
                "year": year,
                "title": link.get_text(" ", strip=True),
                "url": urljoin("https://en.wikipedia.org", link["href"]),
                "won": WINNER_ROW_COLOUR in row.get("style", "").lower(),
                "nominee": True,
            })

    return movies


def tidy(text):
    """Collapse whitespace, drop footnote marks and stray spaces around punctuation."""
    text = re.sub(r"\[\s*(?:\d+|[a-z]|(?:note|nb) \d+|citation needed)\s*\]", "", text)
    text = re.sub(r"[^\S\n]+", " ", text)
    text = re.sub(r" +([,.;:!?)\]’])", r"\1", text)
    text = re.sub(r" +('s\b)", r"\1", text)
    text = re.sub(r"([(\[]) +", r"\1", text)
    return text.strip()


def parse_plot(soup):
    for wanted in ("plot", "synopsis", "storyline", "scenario"):
        for heading in soup.find_all("h2"):
            if wanted not in heading.get_text().lower():
                continue
            paragraphs = []
            for element in heading.find_all_next(["h2", "p", "li"]):
                if element.name == "h2":
                    break
                if element.find_parent(["table", "blockquote", "figure", "aside", "li"]) or \
                        element.find_parent(class_=re.compile("quotebox")):
                    continue
                for junk in element.select("sup, style"):
                    junk.decompose()
                text = tidy(element.get_text())
                if text:
                    paragraphs.append(text)
            if paragraphs:
                return "\n\n".join(paragraphs)
    return None


def parse_people(soup, label):
    """Names from an infobox row such as "Directed by"."""
    infobox = soup.select_one("table.infobox")
    for header in infobox.find_all("th") if infobox else []:
        if header.get_text(" ", strip=True).replace("\xa0", " ").lower() != label:
            continue
        cell = header.find_next_sibling("td")
        if not cell:
            break
        for junk in cell.select("sup, style"):
            junk.decompose()
        for br in cell.find_all("br"):
            br.replace_with("\n")
        for item in cell.find_all("li"):
            item.append("\n")
        names = (tidy(line) for line in cell.get_text().split("\n"))
        # Skip side credits like "(uncredited)" and group labels like "British:"
        return [name for name in names if name and not name.endswith((")", ":"))]
    return []


def parse_details(html):
    soup = BeautifulSoup(html, "html.parser")
    return {
        "plot": parse_plot(soup),
        "director": parse_people(soup, "directed by"),
        "starring": parse_people(soup, "starring")[:4],
        # How many Wikipedias cover the film: a cheap measure of fame,
        # used to keep the daily puzzle to films people have heard of.
        "languages": len(soup.select("a.interlanguage-link-target")),
    }


def get_movie_filepath(movie_title, movie_year, output_dir="movie_data"):
    safe_title = "".join(c for c in movie_title if c.isalnum() or c in (" ", "-", "_")).strip()
    return os.path.join(output_dir, f"{movie_year}_{safe_title.replace(' ', '_')}.json")


def new_id(filepath, taken):
    """A permanent id for share links. Hashed, so it doesn't hint at the year."""
    digest = hashlib.sha1(os.path.basename(filepath).encode("utf-8")).hexdigest()
    candidate = int(digest, 16) % 9000 + 1000
    while candidate in taken:
        candidate = (candidate - 999) % 9000 + 1000
    taken.add(candidate)
    return candidate


def load(filepath):
    with open(filepath, encoding="utf-8") as f:
        return json.load(f)


def save(filepath, data):
    with open(filepath, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)


def find_posters(titles):
    """The main image of up to 50 articles, which for a film is its poster."""
    query = json.loads(fetch(API_URL, {
        "action": "query", "format": "json", "formatversion": 2, "redirects": 1,
        "prop": "pageimages", "piprop": "name|thumbnail", "pithumbsize": POSTER_WIDTH,
        "pilimit": 50, "pilicense": "any",  # most posters are under copyright
        "titles": "|".join(titles),
    }))["query"]
    asked_for = {title: title for title in titles}
    for change in query.get("normalized", []) + query.get("redirects", []):
        asked_for[change["to"]] = asked_for.get(change["from"], change["from"])
    return {
        asked_for[page["title"]]: {
            "file": page["pageimage"],
            "url": page["thumbnail"]["source"].split("?")[0],
            "width": page["thumbnail"]["width"],
            "height": page["thumbnail"]["height"],
        }
        for page in query["pages"] if "thumbnail" in page
    }


def add_posters():
    """Top up every saved film that has no poster. Returns those still without."""
    paths = {}
    for path in sorted(glob.glob("movie_data/*.json")):
        film = load(path)
        if "poster" not in film:
            paths[film["wiki"].split("/wiki/")[1].replace("_", " ")] = path
    titles = list(paths)
    for start in range(0, len(titles), 50):
        for title, poster in find_posters(titles[start:start + 50]).items():
            path = paths.pop(title)
            save(path, {**load(path), "poster": poster})
        time.sleep(1)
    return list(paths)


def listed_films(nominees):
    """Films from the lists in lists/ that were never nominated."""
    seen = {unquote(movie["url"]) for movie in nominees}
    films = []
    for path in sorted(glob.glob("lists/*.json")):
        for film in load(path)["films"]:
            if film["wiki"] not in seen:
                seen.add(film["wiki"])
                films.append({"year": film["year"], "title": film["title"],
                              "url": film["wiki"], "won": False, "nominee": False})
    return films


def main():
    movies = parse_nominees(fetch(LIST_URL))
    print(f"Found {len(movies)} nominees\n")
    if len(movies) < 621:
        raise SystemExit("Fewer nominees than there were in 2026: the page layout has probably changed.")

    movies += listed_films(movies)

    # A listed film can be nominated later, so look for it by its article.
    os.makedirs("movie_data", exist_ok=True)
    saved_films = {path: load(path) for path in glob.glob("movie_data/*.json")}
    paths = {film["wiki"]: path for path, film in saved_films.items() if "wiki" in film}
    for movie in movies:
        movie["path"] = paths.get(unquote(movie["url"])) or \
            get_movie_filepath(movie["title"], movie["year"])
        movie["saved"] = saved_films.get(movie["path"])
    taken = {film["id"] for film in saved_films.values() if "id" in film}

    added, no_plot = [], []
    for movie in movies:
        saved = movie["saved"]
        data = dict(saved or {"year": movie["year"], "name": movie["title"]})

        if "director" not in data:
            details = parse_details(fetch(movie["url"]))
            time.sleep(0.5)  # be polite to Wikipedia
            plot = data.get("plot") or details["plot"]
            if not plot:
                no_plot.append(movie)
                continue
            data.update(details, plot=tidy(plot))

        data["wiki"] = unquote(movie["url"])
        data["won"] = movie["won"]
        data.pop("nominee", None)
        if not movie["nominee"]:
            data["nominee"] = False
        if "id" not in data:
            data["id"] = new_id(movie["path"], taken)

        if data != saved:
            save(movie["path"], data)
        if not saved:
            added.append(movie)
            print(f"  Added {movie['title']} ({movie['year']})")

    no_poster = add_posters()

    print(f"\nDone: {len(added)} new films.")
    if no_plot:
        print(f"\nNo plot on Wikipedia for {len(no_plot)} films, so they can't be puzzles:")
        for movie in no_plot:
            print(f"  - {movie['title']} ({movie['year']}) {movie['url']}")
    if no_poster:
        print(f"\nNo poster on Wikipedia for {len(no_poster)} films: {', '.join(no_poster)}")


if __name__ == "__main__":
    main()
