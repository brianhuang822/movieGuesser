# Movie Guesser

Read the plot of a film with the names taken out, and guess what it is.

Play it at https://brianhuang822.github.io/movieGuesser

- There is one daily puzzle for everyone, always a Best Picture nominee, which changes at midnight. You can go back and play any day you missed, without touching your streak.
- Or pick your lists on the home page and play random films from them: every Best Picture nominee, AFI's 100 Greatest, the BFI's 100 British films and the 50 biggest films at the box office.
- You can narrow the nominees to a range of years, well-known films or winners.
- From the nominations in January to the ceremony in March, **New nominees** takes you through that year's films.
- You get seven clues: the plot in three parts, then the year, director, cast and the shape of the title.
- You have three hearts. A wrong guess costs one, gives you the next clue and tells you whether the answer is earlier or later.
- The chart button in the header shows how many you've solved, which clues you needed and every daily puzzle so far. It's all kept in your browser, so clearing its data starts you over.

## Playing in a group

**Group** is for a TV or shared screen, with everyone calling out guesses.

- Each film waits on a start screen that shows its number. The host can open https://brianhuang822.github.io/movieGuesser/?host on their phone and enter the number to see the answer.
- `→` or `Space` starts the film and gives the next clue, and `R` reveals the answer.
- An optional timer moves to the next clue by itself.
- To keep score, choose up to six teams on the start screen. Tap a team when it gets the film, or press its number: 7 points on the first clue, down to 1 on the last. If you tap the wrong team, tap the right one.
- It uses the lists you've picked on the home page. To play only this year's nominees, pick Best Picture and set both years to the year the films came out.
- Nothing here touches your daily puzzle, streak or stats.

## Running it locally

It's a static site with no build step:

```bash
python -m http.server
```

Then open http://localhost:8000.

## Adding new nominees

Run this after the nominations come out each January:

```bash
pip install requests beautifulsoup4 anthropic
ant auth login              # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart

python scrapper.py          # gets new films and posters from Wikipedia into movie_data/
python obfuscate_plots.py   # writes a puzzle for each one into obfuscated_movie_plot/
python db_joiner.py         # builds db.json and tops up daily.json
```

Run `scrapper.py` and `db_joiner.py` again after the ceremony in March to mark the winner. **New nominees** appears on the site while the latest year has no winner, so this also turns it off.

Every step only does what's missing, so running it twice is safe. `db_joiner.py` leaves out any film whose puzzle gives away its own title and tells you which. Fix the puzzle by hand, or delete its file and run `obfuscate_plots.py` again.

`db.json` is only the list of films. The site loads each puzzle from `obfuscated_movie_plot/` when it's played, so keep that folder and `movie_data/` online.

The posters load from Wikipedia once the answer is out, and a film whose poster has gone just shows without one. To look a poster up again, delete `poster` from the film's file in `movie_data/` and run `scrapper.py`. Its lookup skips very tall, narrow posters, so those need adding by hand.

`daily.json` is the daily puzzle schedule. Don't delete it, or everyone's puzzle numbers and streaks will start over.

## Changing the lists

Every list except Best Picture is a file in `lists/`, with each film's title, year and Wikipedia article. A film can be on several lists and still has only one puzzle.

To change a list, edit its file and run the same three scripts. To add one, you also need a card for it in `index.html` and a line in `LISTS` at the top of `index.js`, both using the file's name. The box office list changes all the time, so its file says when it was copied.

The daily puzzle only uses Best Picture nominees, whatever else is in `lists/`.

## Licence

- The code is under the [MIT licence](LICENSE).
- The plots in `movie_data/` come from Wikipedia and are under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Each file's `wiki` field links to its article, whose history lists the authors.
- The posters aren't in this repo or covered by its licences. Wikipedia hosts them, and most are under copyright and shown there as fair use. Each one links to its page there, which gives its source and copyright.
- The fonts in `fonts/`, League Gothic and Libre Franklin, are under the SIL Open Font License, included next to them.
- The puzzles in `obfuscated_movie_plot/` are shortened rewrites of those plots with the names removed, so they are under CC BY-SA 4.0 too. A few use details from other pages as well, listed in the file's `sources` and credited with the answer.

99% code generated by Claude
