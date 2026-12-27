const MAX_LIVES = 3;
const PLOT_CLUES = 3;
const SUGGESTION_LIMIT = 8;

const $ = (id) => document.getElementById(id);

let films = [];
let filmsById = new Map();
let schedule = null; // { start: "2026-12-27", ids: [...] }
let season = null; // { year, films } while new nominees await a winner
let round = null; // the puzzle on screen
let view = 'solo'; // "group" for a shared screen, "host" for the host's phone

/* ---------- storage ---------- */

function read(key, fallback) {
    try {
        return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
        return fallback;
    }
}

function write(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        /* storage blocked: the game still works, it just forgets */
    }
}

/* ---------- theme ---------- */

function setTheme(theme) {
    document.documentElement.dataset.theme = theme;
    document.querySelectorAll('.theme-btn').forEach((btn) =>
        btn.setAttribute('aria-pressed', btn.dataset.theme === theme));
}

document.querySelectorAll('.theme-btn').forEach((btn) =>
    btn.addEventListener('click', () => {
        setTheme(btn.dataset.theme);
        try {
            localStorage.setItem('theme', btn.dataset.theme);
        } catch { /* storage blocked */ }
    }));

/* ---------- text helpers ---------- */

// Ignores case, accents, punctuation and a leading article, so "les
// miserables", "ma rainey's" and "Good Night and Good Luck" all match.
function normalize(text) {
    return text
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/&/g, ' and ')
        .replace(/['’*.]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .replace(/^(the|a|an) (?=.)/, '');
}

// "Taxi Driver" -> "T___ D_____"
function wordShape(name) {
    return name
        .split(' ')
        .map((word) => [...word]
            .map((ch, i) => (i > 0 && /[\p{L}\p{N}]/u.test(ch) ? '_' : ch))
            .join(''))
        .join(' ');
}

// Splits a puzzle into up to three parts of similar length, only ever
// between sentences. Each part is a list of paragraphs.
function splitPlot(puzzle) {
    const sentences = puzzle.split(/\n+/).flatMap((paragraph, p) =>
        paragraph.trim().split(/(?<=[.!?]["”']?)\s+(?=[“"'A-Z0-9])/)
            .filter(Boolean)
            .map((text) => ({ p, text })));
    const count = Math.min(PLOT_CLUES, sentences.length);
    const total = sentences.reduce((sum, s) => sum + s.text.length, 0);

    const parts = Array.from({ length: count }, () => []);
    let part = 0;
    let used = 0;
    sentences.forEach((sentence, i) => {
        const left = sentences.length - i;
        const partIsFull = used >= (total * (part + 1)) / count;
        const restNeedOneEach = left <= count - 1 - part;
        if (parts[part].length && part < count - 1 && (partIsFull || restNeedOneEach)) part += 1;
        parts[part].push(sentence);
        used += sentence.text.length;
    });

    return parts.map((group) => {
        const paragraphs = new Map();
        for (const { p, text } of group) {
            paragraphs.set(p, paragraphs.has(p) ? `${paragraphs.get(p)} ${text}` : text);
        }
        return [...paragraphs.values()];
    });
}

function cluesFor(film) {
    return [
        ...splitPlot(film.puzzle).map((paragraphs) => ({ paragraphs })),
        { label: 'Year', value: film.year + (film.won ? ', won Best Picture' : '') },
        { label: 'Director', value: film.director.join(', ') },
        { label: 'Starring', value: film.starring.join(', ') },
        { label: 'Title', value: wordShape(film.name), shape: true },
    ];
}

const titleWithYear = (film) => `${film.name} (${film.year})`;

/* ---------- daily puzzle ---------- */

// Whole days since the first puzzle, by the player's own calendar.
function today() {
    const now = new Date();
    const [y, m, d] = schedule.start.split('-').map(Number);
    const days = Math.round(
        (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(y, m - 1, d)) / 86400000);
    return Math.max(0, days);
}

function updateStreak() {
    const streak = read('movieGuesserStreak', { count: 0, best: 0, day: -1 });
    if (round.outcome === 'won') {
        streak.count = streak.day === round.day - 1 ? streak.count + 1 : 1;
        streak.best = Math.max(streak.best, streak.count);
        streak.day = round.day;
    } else {
        streak.count = 0;
    }
    write('movieGuesserStreak', streak);
}

/* ---------- new nominees ---------- */

// Open while the latest year has nominees but no winner, so it starts when
// January's films are added and ends when the winner is marked in March.
function findSeason() {
    const year = String(Math.max(...films.map((film) => Number(film.year))));
    const nominees = films.filter((film) => film.year === year);
    if (nominees.some((film) => film.won)) return null;
    // Ids are arbitrary, so this is a shuffled order that is the same for everyone.
    return { year, films: nominees.sort((a, b) => a.id - b.id) };
}

function seasonProgress() {
    const saved = read('movieGuesserSeason', null);
    return saved?.year === season.year ? saved.films : {};
}

function seasonTally() {
    const progress = seasonProgress();
    const outcomes = season.films.map((film) => progress[film.id]?.outcome ?? null);
    return {
        outcomes,
        solved: outcomes.filter((outcome) => outcome === 'won').length,
        left: outcomes.filter((outcome) => !outcome).length,
        total: outcomes.length,
    };
}

/* ---------- round ---------- */

// Daily and new-nominee rounds survive a reload; random ones start over.
function saveProgress() {
    const { mode, day, film, stage, lives, misses, outcome } = round;
    const progress = { stage, lives, misses: misses.map((miss) => miss.id), outcome };
    if (mode === 'daily') {
        write('movieGuesserDaily', { day, ...progress });
    } else if (mode === 'season') {
        write('movieGuesserSeason', {
            year: season.year,
            films: { ...seasonProgress(), [film.id]: progress },
        });
    }
}

function startRound(film, { mode = 'random', day = null, label = 'Random film', resume = null } = {}) {
    round = {
        film,
        mode,
        day,
        clues: cluesFor(film),
        stage: -1,
        lives: resume ? resume.lives : MAX_LIVES,
        misses: (resume?.misses ?? []).map((id) => filmsById.get(id)).filter(Boolean),
        outcome: null, // "won", "lost" or "revealed" once it's over
    };

    $('message').hidden = true;
    $('round').hidden = false;
    $('dock').hidden = false;
    $('ready').hidden = true;
    $('answer').hidden = true;
    $('source').hidden = true;
    $('fullPlot').open = false;
    $('plot').replaceChildren();
    $('guessInput').value = '';
    closeSuggestions();
    say('');
    setSign('Name this film', { label, note: 'Best Picture nominee' });
    renderMisses();
    renderFacts();
    $('progress').replaceChildren(...round.clues.map(() => document.createElement('span')));

    if (mode === 'group') {
        waitForHost();
        return;
    }
    const stage = resume ? Math.min(resume.stage, round.clues.length - 1) : 0;
    while (round.stage < stage) showNextClue();
    if (resume?.outcome) finish(resume.outcome, { replay: true });
    window.scrollTo(0, 0);
}

// The marquee: a small line, and the big one that ends up spelling the title.
// Each letter is its own element so they can drop in one after another.
function setSign(text, { label, note, drop = false } = {}) {
    if (label !== undefined) $('roundLabel').textContent = label;
    if (note !== undefined) $('signNote').textContent = note;
    let i = 0;
    const words = text.split(' ').map((word) => {
        const span = document.createElement('span');
        span.append(...[...word].map((ch) => {
            const letter = document.createElement('span');
            letter.textContent = ch;
            letter.style.setProperty('--i', i++);
            if (ch === '_') letter.className = 'blank';
            return letter;
        }));
        return span;
    });
    $('sign').replaceChildren(...words.flatMap((word, w) => (w ? [' ', word] : [word])));
    $('sign').setAttribute('aria-label', text);
    $('sign').style.setProperty('--length', text.length);
    $('sign').classList.toggle('drop', drop);
    $('marquee').classList.remove('chase');
}

const paragraph = (text) => {
    const p = document.createElement('p');
    p.textContent = text;
    return p;
};

function showNextClue() {
    round.stage += 1;
    const clue = round.clues[round.stage];

    if (clue.paragraphs) {
        const reel = document.createElement('section');
        const heading = document.createElement('h3');
        heading.textContent = `Reel ${round.stage + 1}`;
        reel.className = 'reel new';
        reel.append(heading, ...clue.paragraphs.map(paragraph));
        $('plot').append(reel);
    } else {
        renderFacts();
        if (clue.shape) setSign(clue.value);
    }
    renderStatus();
    if (round.mode === 'group') {
        fitPlot();
        startTimer();
    }
}

// Clues still to come show their number, so you know what you'd be buying.
function renderFacts() {
    const { clues, stage, outcome } = round;
    $('facts').replaceChildren(...clues.flatMap((clue, i) => {
        if (clue.paragraphs || (outcome && clue.shape)) return [];
        const open = outcome || i <= stage;
        const dt = document.createElement('dt');
        const dd = document.createElement('dd');
        dt.textContent = clue.label;
        dd.textContent = open ? clue.value : `Clue ${i + 1}`;
        const state = [!open && 'locked', i === stage && !outcome && 'new', clue.shape && open && 'shape'];
        dt.className = dd.className = state.filter(Boolean).join(' ');
        return [dt, dd];
    }));
}

function renderStatus() {
    const { clues, stage, lives, outcome } = round;
    $('clueLabel').textContent = `Clue ${stage + 1} of ${clues.length}`;
    $('lives').textContent = '♥'.repeat(lives) + '♡'.repeat(MAX_LIVES - lives);
    $('lives').setAttribute('aria-label', `${lives} of ${MAX_LIVES} hearts left`);
    [...$('progress').children].forEach((cell, i) => {
        cell.className = i > stage ? '' : 'seen';
        if (i === stage && (outcome === 'won' || outcome === 'lost')) cell.className = outcome;
    });
    $('nextClueBtn').disabled = stage >= clues.length - 1;
}

// Where the answer falls next to a wrong guess: "earlier", "later" or "same year".
function yearHint(film) {
    const gap = Number(round.film.year) - Number(film.year);
    if (gap === 0) return 'same year';
    return gap < 0 ? 'earlier' : 'later';
}

function renderMisses() {
    $('misses').replaceChildren(...round.misses.map((film) => {
        const li = document.createElement('li');
        const hint = document.createElement('span');
        const direction = yearHint(film);
        hint.textContent = direction === 'same year' ? 'right year' : `answer is ${direction}`;
        li.append(`${titleWithYear(film)} `, hint);
        return li;
    }));
}

// A clue can land above the fold while you're reading, so bring it into view.
function nextClue() {
    if (!round || round.outcome || round.stage >= round.clues.length - 1) return;
    showNextClue();
    saveProgress();
    const isFact = !round.clues[round.stage].paragraphs;
    $(isFact ? 'facts' : 'plot').querySelector(isFact ? 'dd.new' : '.reel:last-child').scrollIntoView({ block: 'nearest' });
}

function tallyText() {
    if (round.mode === 'season') {
        const { solved, left, total } = seasonTally();
        return left
            ? `${solved} of ${total - left} solved so far, ${left} to go.`
            : `That's every nominee. You solved ${solved} of ${total}.`;
    }
    if (round.mode === 'daily' && round.outcome === 'won') {
        const { count, best } = read('movieGuesserStreak', { count: 0, best: 0 });
        return `Daily streak: ${count}. Best: ${best}. The next puzzle arrives at midnight.`;
    }
    return '';
}

function finish(outcome, { replay = false } = {}) {
    const { film, mode } = round;
    round.outcome = outcome;
    closeSuggestions();
    stopTimer();

    if (!replay) {
        write('movieGuesserPlayed', [...new Set([...read('movieGuesserPlayed', []), film.id])]);
        saveProgress();
        if (mode === 'daily') updateStreak();
    }

    const won = outcome === 'won';
    $('banner').textContent = {
        won: `Correct on clue ${round.stage + 1}!`,
        lost: 'Out of guesses',
        revealed: "Here's the answer",
    }[outcome];
    $('banner').className = `banner ${outcome}`;
    setSign(film.name, { note: `${film.year} ${film.won ? 'winner' : 'nominee'}`, drop: !replay });
    $('marquee').classList.toggle('chase', won && !replay);
    $('tally').textContent = tallyText();
    $('shareBtn').hidden = mode !== 'season' && outcome === 'revealed';
    if (mode === 'group') $('nextFilmBtn').textContent = 'Next film';
    else $('nextFilmBtn').textContent = mode === 'season' && seasonTally().left ? 'Next nominee' : 'Play a random film';

    // The whole puzzle and every credit, now that it's over.
    renderFacts();
    $('misses').replaceChildren();
    $('plot').replaceChildren(...film.puzzle.split(/\n+/).map(paragraph));

    $('wikiLink').textContent = decodeURIComponent(film.wiki.split('/wiki/')[1]).replaceAll('_', ' ');
    $('wikiLink').href = film.wiki;
    $('historyLink').href = `${film.wiki}?action=history`;
    $('fullPlotText').textContent = 'Loading…';
    $('fullPlotText').dataset.file = film.file;

    $('answer').hidden = false;
    $('source').hidden = false;
    $('dock').hidden = true;
    renderStatus();
    if (!replay) {
        window.scrollTo(0, 0);
        $('answer').focus({ preventScroll: true });
    }
}

// The full plots are most of the data, so each one loads only when opened.
$('fullPlot').addEventListener('toggle', async () => {
    const box = $('fullPlotText');
    const file = box.dataset.file;
    if (!$('fullPlot').open || box.dataset.loaded === file) return;
    try {
        const response = await fetch(`movie_data/${encodeURIComponent(file)}`);
        if (!response.ok) throw new Error(response.status);
        const { plot } = await response.json();
        if (box.dataset.file !== file) return; // a new round started meanwhile
        box.replaceChildren(...plot.split(/\n+/).map(paragraph));
        box.dataset.loaded = file;
    } catch {
        box.textContent = "The full plot didn't load. Close this and open it again to retry.";
    }
});

/* ---------- group mode ---------- */

// For playing off a shared screen: the room calls out guesses, so there's no
// guess bar or hearts. Each film waits until the host has looked up the answer.
function waitForHost() {
    setSign(`Film ${round.film.id}`, { label: 'Up next' });
    $('hostAddress').textContent = `${location.host}${location.pathname}?host`;
    $('clueLabel').textContent = '';
    $('ready').hidden = false;
    $('dock').hidden = true;
    window.scrollTo(0, 0);
    $('startBtn').focus({ preventScroll: true }); // so Space or Enter starts it
}

function startGroupRound() {
    $('ready').hidden = true;
    $('dock').hidden = false;
    setSign('Name this film', { label: `Film ${round.film.id}` });
    showNextClue();
}

// The largest text that still fits on the screen, so nobody has to scroll.
function fitPlot() {
    const root = document.documentElement;
    if (view !== 'group' || !round || round.outcome) return;
    for (let size = 44; size >= 17; size -= 1) {
        root.style.setProperty('--plot-size', `${size}px`);
        if (root.scrollHeight <= root.clientHeight) break;
    }
}

window.addEventListener('resize', fitPlot);

let timerId = null;

function stopTimer() {
    clearInterval(timerId);
    $('countdown').textContent = '';
}

function startTimer() {
    stopTimer();
    const seconds = Number($('timer').value);
    if (!seconds || round.stage >= round.clues.length - 1) return;
    const end = Date.now() + seconds * 1000;
    const tick = () => {
        const left = Math.ceil((end - Date.now()) / 1000);
        $('countdown').textContent = left;
        if (left <= 0) nextClue();
    };
    timerId = setInterval(tick, 250);
    tick();
}

$('startBtn').addEventListener('click', startGroupRound);
$('timer').addEventListener('change', () => {
    write('movieGuesserTimer', $('timer').value);
    startTimer();
});
document.addEventListener('keydown', (e) => {
    if (view !== 'group' || !round || round.outcome) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input, select')) return;
    if (e.key === ' ' && e.target.matches('button, a, summary')) return; // already a click
    if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        if (round.stage < 0) startGroupRound();
        else nextClue();
    } else if (e.key.toLowerCase() === 'r' && round.stage >= 0) {
        finish('revealed');
    }
});

function showHostAnswer(number) {
    $('filmNumber').value = number;
    const film = filmsById.get(Number(number));
    if (film) {
        startRound(film, { mode: 'host', label: `Film ${film.id}` });
        finish('revealed', { replay: true });
    } else {
        showMessage('For the host', number ? 'No film has that number.' : 'Enter the number to see the answer. Keep this screen to yourself.');
    }
}

$('hostForm').addEventListener('submit', (e) => {
    e.preventDefault();
    history.replaceState(null, '', `?host=${encodeURIComponent($('filmNumber').value.trim())}`);
    playFromAddress();
    $('filmNumber').blur(); // put the phone's keyboard away
});

/* ---------- guessing ---------- */

function say(text) {
    $('feedback').textContent = text;
}

function shake() {
    const input = $('guessInput');
    input.classList.remove('wrong');
    void input.offsetWidth; // restart the animation
    input.classList.add('wrong');
}

function search(text) {
    const query = normalize(text);
    if (!query) return [];
    const rank = (film) => {
        if (film.key === query) return 0;
        if (film.key.startsWith(query)) return 1;
        return film.key.includes(` ${query}`) ? 2 : 3;
    };
    return films
        .filter((film) => film.key.includes(query))
        .sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key) || a.year - b.year);
}

// A guess has to be a real nominee: an exact title, or text that only one matches.
function resolveGuess(text) {
    const withYear = text.trim().match(/^(.*)\((\d{4})\)$/);
    if (withYear) {
        const key = normalize(withYear[1]);
        return films.filter((film) => film.key === key && film.year === withYear[2]);
    }
    const matches = search(text);
    const exact = matches.filter((film) => film.key === normalize(text));
    return exact.length ? exact : matches;
}

function guess(film) {
    closeSuggestions();
    if (film.id === round.film.id) {
        finish('won');
        return;
    }
    shake();
    if (round.misses.includes(film)) {
        say(`You already tried ${titleWithYear(film)}. No heart lost.`);
        $('guessInput').select();
        return;
    }
    if (film.key === round.film.key) {
        say(`Right title, but not the ${film.year} version. No heart lost.`);
        $('guessInput').select();
        return;
    }
    round.lives -= 1;
    round.misses.push(film);
    if (round.lives === 0) {
        finish('lost');
        return;
    }
    const moreClues = round.stage < round.clues.length - 1;
    const direction = yearHint(film);
    const hint = direction === 'same year' ? "It's the right year, though." : `The answer is ${direction}.`;
    say(`Not ${titleWithYear(film)}. ${hint}`);
    $('guessInput').value = '';
    renderStatus();
    renderMisses();
    if (moreClues) nextClue();
    else saveProgress();
}

function submitGuess() {
    const text = $('guessInput').value;
    if (!round || round.outcome || !text.trim()) return;
    const matches = resolveGuess(text);
    if (matches.length === 1) {
        guess(matches[0]);
    } else if (matches.length === 0) {
        shake();
        say('That title is not in the game. No heart lost.');
    } else {
        renderSuggestions();
        say('More than one film matches. Pick one from the list.');
    }
}

let active = -1;

function closeSuggestions() {
    $('suggestions').hidden = true;
    $('suggestions').replaceChildren();
    $('guessInput').setAttribute('aria-expanded', 'false');
    $('guessInput').removeAttribute('aria-activedescendant');
    active = -1;
}

function renderSuggestions() {
    const matches = search($('guessInput').value).slice(0, SUGGESTION_LIMIT);
    closeSuggestions();
    if (!matches.length) return;
    $('suggestions').replaceChildren(...matches.map((film, i) => {
        const li = document.createElement('li');
        li.id = `suggestion-${i}`;
        li.setAttribute('role', 'option');
        li.textContent = titleWithYear(film);
        li.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the field
        li.addEventListener('click', () => guess(film));
        return li;
    }));
    $('suggestions').hidden = false;
    $('guessInput').setAttribute('aria-expanded', 'true');
}

function moveActive(step) {
    const items = [...$('suggestions').children];
    if (!items.length) return;
    active = active < 0 && step < 0 ? items.length - 1 : (active + step + items.length) % items.length;
    items.forEach((li, i) => li.setAttribute('aria-selected', i === active));
    items[active].scrollIntoView({ block: 'nearest' });
    $('guessInput').setAttribute('aria-activedescendant', items[active].id);
}

$('guessInput').addEventListener('input', () => {
    $('guessInput').classList.remove('wrong');
    say('');
    renderSuggestions();
});
$('guessInput').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        moveActive(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Escape') {
        closeSuggestions();
    } else if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        $('suggestions').children[active].click();
    }
});
$('guessInput').addEventListener('blur', closeSuggestions);
$('guessForm').addEventListener('submit', (e) => {
    e.preventDefault();
    submitGuess();
});
$('nextClueBtn').addEventListener('click', () => {
    say('');
    nextClue();
});
$('revealBtn').addEventListener('click', () => finish('revealed'));

/* ---------- sharing ---------- */

function shareText() {
    const { film, mode, day, clues, stage, lives, outcome } = round;
    const home = location.origin + location.pathname;
    if (mode === 'season') {
        const { outcomes, solved, left, total } = seasonTally();
        const grid = outcomes.map((o) => (o === 'won' ? '🟩' : o ? '🟥' : '⬜')).join('');
        const score = left ? `${solved} of ${total - left} so far` : `${solved} of ${total}`;
        return `Movie Guesser, ${season.year} Best Picture nominees: ${score}\n${grid}\n${home}?nominees`;
    }
    const name = mode === 'daily' ? `Movie Guesser daily #${day + 1}` : 'Movie Guesser';
    const result = outcome === 'won' ? `clue ${stage + 1} of ${clues.length}` : 'stumped';
    const squares = clues.map((_, i) => {
        if (i === stage) return outcome === 'won' ? '🟩' : '🟥';
        return i < stage ? '🟨' : '⬜';
    }).join('');
    const hearts = '❤️'.repeat(lives) + '🖤'.repeat(MAX_LIVES - lives);
    const url = home + (mode === 'daily' ? '' : `?id=${film.id}`);
    return `${name}: ${result}\n${squares} ${hearts}\n${url}`;
}

$('shareBtn').addEventListener('click', async () => {
    const text = shareText();
    try {
        await navigator.clipboard.writeText(text);
        $('shareBtn').textContent = 'Copied';
        setTimeout(() => ($('shareBtn').textContent = 'Share result'), 1500);
    } catch {
        window.prompt('Copy your result:', text);
    }
});

/* ---------- choosing a puzzle ---------- */

function showMessage(sign, text) {
    stopTimer();
    round = null;
    setSign(sign, { label: 'Movie Guesser', note: '' });
    $('round').hidden = true;
    $('message').hidden = false;
    $('message').textContent = text;
}

function playDaily() {
    const day = today();
    const saved = read('movieGuesserDaily', null);
    startRound(filmsById.get(schedule.ids[day % schedule.ids.length]), {
        mode: 'daily',
        day,
        label: `Daily puzzle #${day + 1}`,
        resume: saved?.day === day ? saved : null,
    });
}

function playSeason() {
    if (!season) {
        showMessage('Back in January', 'New nominees are only here between the nominations and the ceremony. Try the daily puzzle or a random film.');
        return;
    }
    const progress = seasonProgress();
    const next = season.films.findIndex((film) => !progress[film.id]?.outcome);
    const index = next < 0 ? season.films.length - 1 : next;
    const film = season.films[index];
    startRound(film, {
        mode: 'season',
        label: `New nominees, film ${index + 1} of ${season.films.length}`,
        resume: progress[film.id] ?? null,
    });
}

// The filter next to the Random film button.
function inPool(film, pool) {
    if (pool === 'winners') return film.won;
    return pool === 'famous' ? film.famous : true;
}

function playRandom() {
    const min = $('minYear').valueAsNumber;
    const max = $('maxYear').valueAsNumber;
    const pool = $('pool').value;
    const inRange = films.filter((film) => film.year >= min && film.year <= max && inPool(film, pool));
    if (!inRange.length) {
        showMessage('No films match', 'Try a wider range of years, or all films.');
        return;
    }
    // No upper limit is saved as null, so next year's films are included too.
    write('movieGuesserYears', [min, max >= Number($('maxYear').max) ? null : max]);
    write('movieGuesserPool', pool);

    // Don't repeat a film until everything in the range has been played.
    let played = new Set(read('movieGuesserPlayed', []));
    if (inRange.every((film) => played.has(film.id))) {
        const ids = new Set(inRange.map((film) => film.id));
        played = new Set([...played].filter((id) => !ids.has(id)));
        write('movieGuesserPlayed', [...played]);
    }
    const daily = schedule.ids[today() % schedule.ids.length];
    const fresh = inRange.filter((film) => !played.has(film.id) && film.id !== round?.film.id);
    const unspoiled = fresh.filter((film) => film.id !== daily); // keep today's puzzle a surprise
    const choices = [unspoiled, fresh, inRange].find((list) => list.length);
    const film = choices[Math.floor(Math.random() * choices.length)];
    // Name the film in the address, so a reload or a shared link brings it back.
    history.replaceState(null, '', view === 'group' ? `?group&id=${film.id}` : `?id=${film.id}`);
    startFilm(film);
}

function startFilm(film) {
    startRound(film, view === 'group' ? { mode: 'group', label: `Film ${film.id}` } : {});
}

// The address decides the puzzle: ?id=1234 is that film, ?random picks one,
// ?nominees is the new nominees, and none of them is the daily. ?group plays
// on a shared screen, and ?host=1234 is the host's answer.
function playFromAddress() {
    const params = new URLSearchParams(location.search);
    const id = params.get('id');
    view = ['group', 'host'].find((name) => params.has(name)) ?? 'solo';
    let mode = view;
    if (view === 'solo') mode = params.has('nominees') ? 'season' : id !== null || params.has('random') ? 'random' : 'daily';

    document.body.dataset.view = view;
    document.body.dataset.mode = mode;
    for (const name of ['daily', 'season', 'random', 'group']) {
        $(`${name}Btn`).setAttribute('aria-current', name === mode);
    }
    stopTimer();

    if (mode === 'host') {
        showHostAnswer(params.get('host'));
    } else if (mode === 'season') {
        playSeason();
    } else if (mode === 'daily') {
        playDaily();
    } else if (id === null) {
        playRandom();
    } else if (filmsById.has(Number(id))) {
        startFilm(filmsById.get(Number(id)));
    } else {
        showMessage('No such film', 'That puzzle does not exist. Try the daily puzzle or a random film.');
    }
}

function go(address, { replace = false } = {}) {
    history[replace ? 'replaceState' : 'pushState'](null, '', address);
    playFromAddress();
}

const anotherFilm = () => (view === 'group' ? '?group' : '?random');

$('dailyBtn').addEventListener('click', () => go(location.pathname));
$('seasonBtn').addEventListener('click', () => go('?nominees'));
$('randomBtn').addEventListener('click', () => go('?random'));
$('groupBtn').addEventListener('click', () => go('?group'));
$('nextFilmBtn').addEventListener('click', () => {
    if (round.mode === 'season' && seasonTally().left) playSeason();
    else go(anotherFilm());
});
for (const id of ['pool', 'minYear', 'maxYear']) {
    $(id).addEventListener('change', () => go(anotherFilm(), { replace: true }));
}
window.addEventListener('popstate', playFromAddress);

async function loadJson(path) {
    const response = await fetch(path, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response.json();
}

async function init() {
    setTheme(document.documentElement.dataset.theme);
    try {
        [films, schedule] = await Promise.all([loadJson('db.json'), loadJson('daily.json')]);
    } catch (error) {
        console.error(error);
        showMessage('Out of order', "The films didn't load. Check your connection and refresh the page.");
        return;
    }
    films.forEach((film) => (film.key = normalize(film.name)));
    filmsById = new Map(films.map((film) => [film.id, film]));

    const years = films.map((film) => Number(film.year));
    const first = Math.min(...years);
    const last = Math.max(...years);
    const [min, max] = read('movieGuesserYears', [2000, null]);
    for (const [input, value] of [[$('minYear'), min], [$('maxYear'), max ?? last]]) {
        input.min = first;
        input.max = last;
        input.value = value;
    }
    $('pool').value = read('movieGuesserPool', 'all');
    $('timer').value = read('movieGuesserTimer', '0');

    season = findSeason();
    $('seasonBtn').hidden = !season;
    playFromAddress();
}

init();
