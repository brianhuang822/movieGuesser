# Roadmap

Delete items as they ship.

## Dates

- **January 21, 2027:** nominations. Add the new nominees by following [the README](README.md#adding-new-nominees).
- **March 14, 2027:** ceremony. Run `scrapper.py` and `db_joiner.py` again to mark the winner.

## Ideas, best first

1. **"Earlier" or "later" after a wrong guess.** Say whether the answer came out before or after the guessed film, so a miss still teaches you something. Small change in `guess()` in `index.js`. Aim to have it before January 21.
2. **Famous films or winners only.** Many 1930s nominees are close to unguessable. `won` is already in `db.json`. For fame, `movie_data/` has `languages` (how many Wikipedia editions cover the film), which `db_joiner.py` uses to pick daily puzzles but leaves out of `db.json`. Aim to have it before January 21.
3. **Oscar season mode.** Only the new nominees, from nominations to the ceremony.
4. **Group mode.** A host page shows the answer while everyone else guesses.
5. **Preview image for shared links.** They currently show only text.
6. **More categories,** such as Best Animated Feature or Best International Feature. Each one needs hundreds of new puzzles, so do this last.
