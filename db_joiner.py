"""Builds db.json, the list of films the site loads, from movie_data/ and
obfuscated_movie_plot/, and tops up the daily puzzle schedule in daily.json."""
import json
import random
from datetime import date
from pathlib import Path

from title_leak import leaks_title

DAILY_FILE = Path("daily.json")
NOMINEES = "oscars"        # the list that isn't a file in lists/
FAMOUS_LANGUAGES = 40      # Wikipedia editions that cover a well-known film
DAILY_MIN_PUZZLE = 800     # characters; shorter ones are too vague
DAILY_DAYS_AHEAD = 60


def load_lists():
    """The other lists each film is on, by its Wikipedia article."""
    lists = {}
    for list_file in sorted(Path("lists").glob("*.json")):
        for film in json.loads(list_file.read_text(encoding="utf-8"))["films"]:
            lists.setdefault(film["wiki"], []).append(list_file.stem)
    return lists


def load_films():
    films, problems = [], []
    lists = load_lists()
    for movie_file in sorted(Path("movie_data").glob("*.json")):
        movie = json.loads(movie_file.read_text(encoding="utf-8"))
        on_lists = lists.pop(movie["wiki"], [])
        if movie.get("nominee", True):
            on_lists = [NOMINEES, *on_lists]
        puzzle_file = Path("obfuscated_movie_plot") / movie_file.name
        if not puzzle_file.exists():
            problems.append(f"{movie_file.name}: no puzzle yet, run obfuscate_plots.py")
            continue
        puzzle = json.loads(puzzle_file.read_text(encoding="utf-8"))["obfuscated_plot"].strip()
        if leaks_title(movie["name"], puzzle):
            problems.append(f"{movie_file.name}: the puzzle contains the title")
            continue
        films.append({
            "id": movie["id"],
            "year": movie["year"],
            "name": movie["name"],
            "won": movie["won"],
            "director": movie["director"],
            "starring": movie["starring"],
            "puzzle": puzzle,
            "wiki": movie["wiki"],
            # The puzzles and full plots are nearly all of the data, so the
            # page loads each one from its own file, only when it's needed.
            "file": movie_file.name,
            "lists": on_lists,
            "languages": movie["languages"],
        })
    problems += [f"{wiki}: on a list but not in movie_data/, run scrapper.py" for wiki in lists]
    return films, problems


def mark_famous(films):
    # New nominees have few translations at first, so the latest year always counts.
    latest = max(film["year"] for film in films if NOMINEES in film["lists"])
    for film in films:
        film["famous"] = film.pop("languages") >= FAMOUS_LANGUAGES or film["year"] == latest


def update_daily(films, today):
    """One nominee's id per day. Past days never change; new films are shuffled
    into the days ahead, and nothing repeats until every film has been used."""
    pool = {
        film["id"] for film in films
        if NOMINEES in film["lists"] and film["famous"] and len(film["puzzle"]) >= DAILY_MIN_PUZZLE
    }

    if DAILY_FILE.exists():
        daily = json.loads(DAILY_FILE.read_text(encoding="utf-8"))
    else:
        daily = {"start": today.isoformat(), "ids": []}

    # Tomorrow is fixed too: it has already begun in some time zones.
    fixed = max(0, (today - date.fromisoformat(daily["start"])).days) + 2
    past, ahead = daily["ids"][:fixed], [i for i in daily["ids"][fixed:] if i in pool]
    new = sorted(pool - set(past) - set(ahead))
    if new:
        ahead += new
        random.shuffle(ahead)
    while len(past) + len(ahead) < fixed + DAILY_DAYS_AHEAD:
        ahead += random.sample(sorted(pool), len(pool))

    daily["ids"] = past + ahead
    DAILY_FILE.write_text(json.dumps(daily) + "\n", encoding="utf-8")


def main():
    films, problems = load_films()
    mark_famous(films)
    update_daily(films, date.today())

    # One film per line keeps the file small and its diffs readable.
    for film in films:
        del film["puzzle"]
    lines = ",\n".join(json.dumps(film, ensure_ascii=False) for film in films)
    Path("db.json").write_text(f"[\n{lines}\n]\n", encoding="utf-8")
    print(f"Wrote db.json with {len(films)} films")

    if problems:
        print(f"\nLeft out {len(problems)} films:")
        for problem in problems:
            print(f"  - {problem}")
        raise SystemExit(1)


if __name__ == "__main__":
    main()
