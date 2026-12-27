const MAX_LIVES = 3;
const PLOT_CLUES = 3;
const SUGGESTION_LIMIT = 8;

const $ = (id) => document.getElementById(id);

let films = [];
let filmsById = new Map();
let schedule = null; // { start: "2026-12-27", ids: [...] }
let round = null; // the puzzle on screen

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
        return [...paragraphs].map(([p, text]) => ({ p, text }));
    });
}

function cluesFor(film) {
    return [
        ...splitPlot(film.puzzle).map((paragraphs) => ({ paragraphs })),
        { label: 'Year', value: `${film.year}, ${film.won ? 'won' : 'nominated for'} Best Picture` },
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

function saveDaily() {
    write('movieGuesserDaily', {
        day: round.day,
        stage: round.stage,
        lives: round.lives,
        outcome: round.outcome,
    });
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

/* ---------- round ---------- */

function startRound(film, day = null) {
    const saved = day === null ? null : read('movieGuesserDaily', null);
    const resume = saved && saved.day === day ? saved : null;

    round = {
        film,
        day,
        clues: cluesFor(film),
        stage: -1,
        lives: resume ? resume.lives : MAX_LIVES,
        outcome: null, // "won", "lost" or "revealed" once it's over
    };

    $('message').hidden = true;
    $('round').hidden = false;
    $('dock').hidden = false;
    $('answer').hidden = true;
    $('source').hidden = true;
    $('fullPlot').open = false;
    $('facts').replaceChildren();
    $('plot').replaceChildren();
    $('guessInput').value = '';
    closeSuggestions();
    say('');

    $('roundLabel').textContent = day === null ? 'Random film' : `Daily puzzle #${day + 1}`;
    $('dailyBtn').setAttribute('aria-current', day !== null);
    $('randomBtn').setAttribute('aria-current', day === null);
    $('progress').replaceChildren(...round.clues.map(() => document.createElement('span')));

    const stage = resume ? Math.min(resume.stage, round.clues.length - 1) : 0;
    while (round.stage < stage) showNextClue();
    if (resume?.outcome) finish(resume.outcome, { replay: true });
    window.scrollTo(0, 0);
}

function showNextClue() {
    round.stage += 1;
    const clue = round.clues[round.stage];

    if (clue.paragraphs) {
        for (const { p, text } of clue.paragraphs) {
            // A part can start mid-paragraph; carry on in the same one.
            const last = $('plot').lastElementChild;
            const span = document.createElement('span');
            span.className = 'new';
            if (last && last.dataset.p === String(p)) {
                span.textContent = ` ${text}`;
                last.append(span);
            } else {
                const paragraph = document.createElement('p');
                paragraph.dataset.p = p;
                span.textContent = text;
                paragraph.append(span);
                $('plot').append(paragraph);
            }
        }
    } else {
        const dt = document.createElement('dt');
        const dd = document.createElement('dd');
        dt.textContent = clue.label;
        dd.textContent = clue.value;
        dt.className = 'new';
        dd.className = clue.shape ? 'new shape' : 'new';
        $('facts').append(dt, dd);
    }
    renderStatus();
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

// A clue can land above the fold while you're reading, so bring it into view.
function nextClue() {
    if (!round || round.outcome || round.stage >= round.clues.length - 1) return;
    showNextClue();
    if (round.day !== null) saveDaily();
    const isFact = !round.clues[round.stage].paragraphs;
    const added = isFact ? $('facts').lastElementChild : [...$('plot').querySelectorAll('.new')].at(-1);
    added.scrollIntoView({ block: 'nearest' });
}

function finish(outcome, { replay = false } = {}) {
    const { film, day } = round;
    round.outcome = outcome;
    closeSuggestions();

    if (!replay) {
        write('movieGuesserPlayed', [...new Set([...read('movieGuesserPlayed', []), film.id])]);
        if (day !== null) {
            saveDaily();
            updateStreak();
        }
    }

    $('banner').textContent = {
        won: `Correct on clue ${round.stage + 1}!`,
        lost: 'Out of guesses. It was:',
        revealed: 'The answer:',
    }[outcome];
    $('banner').className = `banner ${outcome}`;
    $('answerTitle').textContent = film.name;
    $('answerMeta').textContent = [
        `${film.year}, ${film.won ? 'won Best Picture' : 'nominated for Best Picture'}`,
        `directed by ${film.director.join(', ')}`,
        `starring ${film.starring.join(', ')}`,
    ].join(' · ');

    const streak = read('movieGuesserStreak', { count: 0, best: 0 });
    $('streak').textContent = day !== null && outcome === 'won'
        ? `Daily streak: ${streak.count}. Best: ${streak.best}. The next puzzle arrives at midnight.`
        : '';
    $('shareBtn').hidden = outcome === 'revealed';

    // Show the whole puzzle once it's over; the answer covers the other clues.
    $('facts').replaceChildren();
    $('plot').replaceChildren(...film.puzzle.split(/\n+/).map((text) => {
        const paragraph = document.createElement('p');
        paragraph.textContent = text;
        return paragraph;
    }));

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
        box.replaceChildren(...plot.split(/\n+/).map((text) => {
            const paragraph = document.createElement('p');
            paragraph.textContent = text;
            return paragraph;
        }));
        box.dataset.loaded = file;
    } catch {
        box.textContent = "The full plot didn't load. Close this and open it again to retry.";
    }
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
    if (film.key === round.film.key) {
        say(`Right title, but not the ${film.year} version. No heart lost.`);
        $('guessInput').select();
        return;
    }
    round.lives -= 1;
    if (round.lives === 0) {
        finish('lost');
        return;
    }
    const moreClues = round.stage < round.clues.length - 1;
    say(`Not ${titleWithYear(film)}.${moreClues ? " Here's another clue." : ''}`);
    $('guessInput').value = '';
    renderStatus();
    if (moreClues) nextClue();
    else if (round.day !== null) saveDaily();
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
    const { film, day, clues, stage, lives, outcome } = round;
    const name = day === null ? 'Movie Guesser' : `Movie Guesser daily #${day + 1}`;
    const result = outcome === 'won' ? `clue ${stage + 1} of ${clues.length}` : 'stumped';
    const squares = clues.map((_, i) => {
        if (i === stage) return outcome === 'won' ? '🟩' : '🟥';
        return i < stage ? '🟨' : '⬜';
    }).join('');
    const hearts = '❤️'.repeat(lives) + '🖤'.repeat(MAX_LIVES - lives);
    const url = location.origin + location.pathname + (day === null ? `?id=${film.id}` : '');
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

function showMessage(text) {
    round = null;
    $('round').hidden = true;
    $('dock').hidden = true;
    $('message').hidden = false;
    $('message').textContent = text;
}

function playDaily() {
    const day = today();
    startRound(filmsById.get(schedule.ids[day % schedule.ids.length]), day);
}

function playRandom() {
    const min = $('minYear').valueAsNumber;
    const max = $('maxYear').valueAsNumber;
    const inRange = films.filter((film) => film.year >= min && film.year <= max);
    if (!inRange.length) {
        showMessage('No films in those years. Try a wider range.');
        return;
    }
    write('movieGuesserYears', [min, max]);

    // Don't repeat a film until everything in the range has been played.
    let played = new Set(read('movieGuesserPlayed', []));
    if (inRange.every((film) => played.has(film.id))) {
        const ids = new Set(inRange.map((film) => film.id));
        played = new Set([...played].filter((id) => !ids.has(id)));
        write('movieGuesserPlayed', [...played]);
    }
    const daily = schedule.ids[today() % schedule.ids.length];
    const fresh = inRange.filter((film) => !played.has(film.id) && film.id !== round?.film.id);
    const pool = fresh.filter((film) => film.id !== daily); // don't spoil today's puzzle
    const choices = pool.length ? pool : fresh.length ? fresh : inRange;
    const film = choices[Math.floor(Math.random() * choices.length)];
    history.pushState(null, '', `?id=${film.id}`);
    startRound(film);
}

// The address decides the puzzle: ?id=1234 is that film, no id is the daily.
function playFromAddress() {
    const id = new URLSearchParams(location.search).get('id');
    if (id === null) {
        playDaily();
    } else if (filmsById.has(Number(id))) {
        startRound(filmsById.get(Number(id)));
    } else {
        showMessage('That puzzle does not exist. Try the daily puzzle or a random film.');
    }
}

$('dailyBtn').addEventListener('click', () => {
    history.pushState(null, '', location.pathname);
    playDaily();
});
$('randomBtn').addEventListener('click', playRandom);
$('nextFilmBtn').addEventListener('click', playRandom);
window.addEventListener('popstate', playFromAddress);

async function loadJson(path) {
    const response = await fetch(path, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response.json();
}

async function init() {
    setTheme(document.documentElement.dataset.theme || 'light');
    try {
        [films, schedule] = await Promise.all([loadJson('db.json'), loadJson('daily.json')]);
    } catch (error) {
        console.error(error);
        showMessage("The films didn't load. Check your connection and refresh the page.");
        return;
    }
    films.forEach((film) => (film.key = normalize(film.name)));
    filmsById = new Map(films.map((film) => [film.id, film]));

    const years = films.map((film) => Number(film.year));
    const first = Math.min(...years);
    const last = Math.max(...years);
    const [min, max] = read('movieGuesserYears', [2000, last]);
    for (const [input, value] of [[$('minYear'), min], [$('maxYear'), max]]) {
        input.min = first;
        input.max = last;
        input.value = value;
    }
    playFromAddress();
}

init();
