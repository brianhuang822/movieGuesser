const MAX_LIVES = 3;
const PLOT_CLUES = 3;
const TOTAL_CLUES = PLOT_CLUES + 4; // then the year, director, stars and title
const SUGGESTION_LIMIT = 8;

// The lists a film can be on, and what the marquee calls one of its films.
const LISTS = {
    oscars: 'Best Picture nominee',
    afi: "One of AFI's 100",
    boxoffice: 'Box office top 50',
    british: "One of the BFI's 100",
};

const $ = (id) => document.getElementById(id);

let films = [];
let filmsById = new Map();
let schedule = null; // { start: "2026-12-27", ids: [...] }
let season = null; // { year, films } while new nominees await a winner
let round = null; // the puzzle on screen
let loading = null; // the puzzle on its way, until something else is chosen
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

// Days are counted from the first puzzle, by the player's own calendar.
function dayOf(date) {
    const [y, m, d] = schedule.start.split('-').map(Number);
    return Math.round(
        (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(y, m - 1, d)) / 86400000);
}

function dateOf(day) {
    const [y, m, d] = schedule.start.split('-').map(Number);
    return new Date(y, m - 1, d + day);
}

const today = () => Math.max(0, dayOf(new Date()));

const filmOfDay = (day) => filmsById.get(schedule.ids[day % schedule.ids.length]);

const formatDate = (date, parts) => date.toLocaleDateString('en-CA', parts);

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

// A tab left open overnight moves on to the new puzzle, unless you're part-way
// through the old one or still have its answer in front of you.
function checkNewDay({ returning = false } = {}) {
    if (round?.mode !== 'daily' || round.day === today()) return;
    const untouched = round.stage === 0 && !round.misses.length && !$('guessInput').value;
    if (round.outcome ? returning : untouched) go('?daily', { replace: true });
    else if (round.outcome) renderNext();
}

document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    checkNewDay({ returning: true });
    if (!$('home').hidden) renderHome();
});
setInterval(checkNewDay, 30000);

/* ---------- new nominees ---------- */

// Open while the latest year has nominees but no winner, so it starts when
// January's films are added and ends when the winner is marked in March.
function findSeason() {
    const oscars = films.filter((film) => film.lists.includes('oscars'));
    const year = String(Math.max(...oscars.map((film) => Number(film.year))));
    const nominees = oscars.filter((film) => film.year === year);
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

// Each puzzle is a small file of its own, so a visit loads only what it plays.
async function loadPuzzle(film) {
    const file = await loadJson(`obfuscated_movie_plot/${encodeURIComponent(film.file)}`);
    film.puzzle = file.obfuscated_plot.trim();
    film.sources = file.sources ?? [];
}

async function startRound(film, options) {
    if (!film.puzzle) {
        showMessage('Name this film', 'Loading the puzzle…');
        const request = {};
        loading = request;
        try {
            await loadPuzzle(film);
        } catch (error) {
            console.error(error);
            if (loading === request) showMessage('Out of order', "The puzzle didn't load. Check your connection and refresh the page.");
            return;
        }
        if (loading !== request) return; // something else was chosen meanwhile
    }
    loading = null;
    showRound(film, options);
}

function showRound(film, { mode = 'random', day = null, label = 'Random film', lists = ['oscars'], resume = null } = {}) {
    round = {
        film,
        lists, // guesses have to be on one of these
        mode,
        day,
        clues: cluesFor(film),
        stage: -1,
        lives: resume ? resume.lives : MAX_LIVES,
        misses: (resume?.misses ?? []).map((id) => filmsById.get(id)).filter(Boolean),
        outcome: null, // "won", "lost" or "revealed" once it's over
        award: null, // in group mode, the team that got it
    };

    $('message').hidden = true;
    $('round').hidden = false;
    $('dock').hidden = false;
    $('ready').hidden = true;
    $('teams').hidden = true;
    $('answer').hidden = true;
    $('source').hidden = true;
    hidePoster();
    $('fullPlot').open = false;
    $('plot').replaceChildren();
    $('guessInput').value = '';
    closeSuggestions();
    say('');
    setSign('Name this film', { label, note: lists.length > 1 ? `From ${lists.length} lists` : LISTS[lists[0]] });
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
        renderTeams();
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
    if (round.mode === 'daily') {
        const { count, best } = read('movieGuesserStreak', { count: 0, best: 0 });
        const streak = round.outcome === 'won' ? `Daily streak: ${count}. Best: ${best}. ` : '';
        return streak + (round.day === today() ? 'The next puzzle arrives at midnight.' : "Today's puzzle is ready.");
    }
    if (round.mode === 'past') return "Past puzzles don't change your streak.";
    return `On ${listNames(round.film.lists)}.`;
}

function nextUp() {
    if (round.mode === 'group') return ['Next film', () => go('?group')];
    if (round.mode === 'season' && seasonTally().left) return ['Next nominee', playSeason];
    if (round.mode === 'daily' && round.day !== today()) return ["Play today's puzzle", () => go('?daily')];
    return ['Play a random film', () => go('?random')];
}

function renderNext() {
    $('tally').textContent = tallyText();
    [$('nextFilmBtn').textContent] = nextUp();
}

function renderBanner() {
    const { outcome, award, stage } = round;
    $('banner').textContent = {
        won: award === null ? `Correct on clue ${stage + 1}!` : `${pointsNow()} to ${teams[award].name}!`,
        lost: 'Out of guesses',
        revealed: "Here's the answer",
    }[outcome];
    $('banner').className = `banner ${outcome}`;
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
    if (view === 'solo') recordResult();

    renderBanner();
    const oscar = film.lists.includes('oscars') ? (film.won ? ' winner' : ' nominee') : '';
    setSign(film.name, { note: film.year + oscar, drop: !replay });
    $('marquee').classList.toggle('chase', outcome === 'won' && !replay);
    renderNext();
    renderTeams();
    $('shareBtn').hidden = mode === 'group' || (mode !== 'season' && outcome === 'revealed');
    $('pastBtn').hidden = !['daily', 'past'].includes(mode) || today() === 0;

    // The whole puzzle and every credit, now that it's over.
    renderFacts();
    $('misses').replaceChildren();
    $('plot').replaceChildren(...film.puzzle.split(/\n+/).map(paragraph));

    $('wikiLink').textContent = decodeURIComponent(film.wiki.split('/wiki/')[1]).replaceAll('_', ' ');
    $('wikiLink').href = film.wiki;
    $('historyLink').href = `${film.wiki}?action=history`;
    $('sources').hidden = !film.sources.length;
    $('sourceLinks').replaceChildren(...film.sources.flatMap(({ name, url }, i) => {
        const link = document.createElement('a');
        link.textContent = name;
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener';
        return i ? [', ', link] : [link];
    }));
    $('fullPlotText').textContent = 'Loading…';
    showPoster(film);

    $('answer').hidden = false;
    $('source').hidden = false;
    $('dock').hidden = true;
    renderStatus();
    if (!replay) {
        window.scrollTo(0, 0);
        $('answer').focus({ preventScroll: true });
    }
}

// The poster and full plot give the film away, so they load only once it's over.
function loadDetails(film) {
    film.details ??= loadJson(`movie_data/${encodeURIComponent(film.file)}`).catch((error) => {
        film.details = null; // so the next try asks again
        throw error;
    });
    return film.details;
}

function hidePoster() {
    $('poster').hidden = true;
    $('poster').replaceChildren();
    $('posterCredit').hidden = true;
}

// Wikipedia serves the image. If it has gone, the answer does without one.
async function showPoster(film) {
    hidePoster();
    const { poster } = await loadDetails(film).catch(() => ({}));
    if (!poster || round?.film !== film || !round.outcome) return; // they've moved on
    const image = new Image(poster.width, poster.height);
    image.alt = `Poster for ${film.name}`;
    image.onerror = () => image.isConnected && hidePoster();
    image.src = poster.url;
    $('poster').replaceChildren(image);
    const page = `https://en.wikipedia.org/wiki/File:${encodeURIComponent(poster.file)}`;
    $('poster').href = page;
    $('posterLink').href = page;
    $('poster').hidden = false;
    $('posterCredit').hidden = false;
}

$('fullPlot').addEventListener('toggle', async () => {
    const film = round?.film;
    const box = $('fullPlotText');
    if (!film || !$('fullPlot').open) return;
    try {
        const { plot } = await loadDetails(film);
        if (round?.film === film) box.replaceChildren(...plot.split(/\n+/).map(paragraph));
    } catch {
        if (round?.film === film) box.textContent = "The full plot didn't load. Close this and open it again to retry.";
    }
});

/* ---------- group mode ---------- */

// For playing off a shared screen: the room calls out guesses, so there's no
// guess bar or hearts. Each film waits until the host has looked up the answer.
function waitForHost() {
    setSign(`Film ${round.film.id}`, { label: 'Up next' });
    $('hostAddress').textContent = `${location.host}${location.pathname}?host`;
    renderTeamSetup();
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
    for (let size = 44; size >= 16; size -= 1) {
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
    if (view !== 'group' || !round || e.repeat) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input, select')) return;
    if (/^[1-6]$/.test(e.key) && teams[e.key - 1] && round.stage >= 0) award(e.key - 1);
    if (round.outcome) return;
    if (e.key === ' ' && e.target.matches('button, a, summary')) return; // already a click
    if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        if (round.stage < 0) startGroupRound();
        else nextClue();
    } else if (e.key.toLowerCase() === 'r' && round.stage >= 0) {
        finish('revealed');
    }
});

/* ---------- team scores ---------- */

let teams = read('movieGuesserTeams', []); // [{ name, score }], empty when not keeping score

const saveTeams = () => write('movieGuesserTeams', teams);

// 7 for getting it on the first clue, down to 1 on the last.
function pointsNow() {
    const points = round.clues.length - round.stage;
    return points === 1 ? '1 point' : `${points} points`;
}

// Tapping the team that already has the points takes them back, and tapping
// another moves them, so a slip is easy to put right.
function award(i) {
    const points = round.clues.length - round.stage;
    const undo = round.award === i;
    if (round.award !== null) teams[round.award].score -= points;
    if (!undo) teams[i].score += points;
    round.award = undo ? null : i;
    saveTeams();
    if (!round.outcome) {
        finish('won');
        return;
    }
    round.outcome = undo ? 'revealed' : 'won';
    renderBanner();
    renderStatus();
    renderTeams();
    $('teamButtons').children[i].focus({ preventScroll: true });
}

function renderTeams() {
    $('teams').hidden = view !== 'group' || !teams.length;
    if ($('teams').hidden) return;
    if (round.award !== null) $('teamHint').textContent = 'Wrong team? Tap the right one, or tap again to undo.';
    else $('teamHint').textContent = `Tap the team that ${round.outcome ? 'got' : 'gets'} it for ${pointsNow()}.`;
    $('teamButtons').replaceChildren(...teams.map(({ name, score }, i) => {
        const button = document.createElement('button');
        const label = document.createElement('span');
        const total = document.createElement('strong');
        label.textContent = name;
        total.textContent = score;
        button.append(label, ' ', total);
        button.setAttribute('aria-pressed', round.award === i);
        button.addEventListener('click', () => award(i));
        return button;
    }));
}

// On the screen before each film, where there's time to change things.
function renderTeamSetup() {
    $('teamCount').value = teams.length;
    $('resetScores').hidden = !teams.some((team) => team.score);
    $('teamNames').replaceChildren(...teams.map((team, i) => {
        const li = document.createElement('li');
        const input = document.createElement('input');
        const total = document.createElement('strong');
        input.value = team.name;
        input.maxLength = 16;
        input.setAttribute('aria-label', `Name of team ${i + 1}`);
        input.addEventListener('change', () => {
            team.name = input.value.trim() || `Team ${i + 1}`;
            input.value = team.name;
            saveTeams();
        });
        total.textContent = team.score;
        li.append(input, total);
        return li;
    }));
}

$('teamCount').addEventListener('change', () => {
    teams = Array.from({ length: Number($('teamCount').value) }, (_, i) =>
        teams[i] ?? { name: `Team ${i + 1}`, score: 0 });
    saveTeams();
    renderTeamSetup();
});
$('resetScores').addEventListener('click', () => {
    for (const team of teams) team.score = 0;
    saveTeams();
    renderTeamSetup();
    $('startBtn').focus();
});

/* ---------- the host's phone ---------- */

function showHostAnswer(number) {
    $('filmNumber').value = number;
    const film = filmsById.get(Number(number));
    if (film) {
        startRound(film, {
            mode: 'host',
            label: `Film ${film.id}`,
            resume: { stage: 0, lives: MAX_LIVES, outcome: 'revealed' },
        });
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
        .filter((film) => inPlay(film) && film.key.includes(query))
        .sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key) || a.year - b.year);
}

const inPlay = (film) => film.lists.some((list) => round.lists.includes(list));

// A guess has to be on the lists in play: an exact title, or text that only one matches.
function resolveGuess(text) {
    const withYear = text.trim().match(/^(.*)\((\d{4})\)$/);
    if (withYear) {
        const key = normalize(withYear[1]);
        return films.filter((film) => inPlay(film) && film.key === key && film.year === withYear[2]);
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
        say(`That title isn't on ${round.lists.length > 1 ? 'these lists' : 'this list'}. No heart lost.`);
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
    const name = day === null ? 'Movie Guesser' : `Movie Guesser daily #${day + 1}`;
    const result = outcome === 'won' ? `clue ${stage + 1} of ${clues.length}` : 'stumped';
    const squares = clues.map((_, i) => {
        if (i === stage) return outcome === 'won' ? '🟩' : '🟥';
        return i < stage ? '🟨' : '⬜';
    }).join('');
    const hearts = '❤️'.repeat(lives) + '🖤'.repeat(MAX_LIVES - lives);
    const url = home + { daily: '?daily', past: `?day=${day + 1}`, random: `?id=${film.id}` }[mode];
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

/* ---------- stats and past puzzles ---------- */

// Only the first result for a film counts, so replays can't change the numbers.
// Daily puzzles are kept by day as well, for the calendar.
function recordResult() {
    const { film, day, stage, lives, outcome } = round;
    const results = read('movieGuesserResults', {});
    results[film.id] ??= { outcome, stage };
    write('movieGuesserResults', results);
    if (day === null) return;
    const days = read('movieGuesserDays', {});
    days[day] ??= { outcome, stage, lives };
    write('movieGuesserDays', days);
}

function renderStats() {
    const results = Object.values(read('movieGuesserResults', {}));
    const solved = results.filter((result) => result.outcome === 'won');
    const streak = read('movieGuesserStreak', { count: 0, best: 0, day: -1 });
    const alive = streak.day >= today() - 1; // it lasts until a whole day is missed

    $('statPlayed').textContent = results.length;
    $('statSolved').textContent = results.length ? `${Math.round((100 * solved.length) / results.length)}%` : '–';
    $('statStreak').textContent = alive ? streak.count : 0;
    $('statBest').textContent = streak.best;

    const average = solved.reduce((sum, result) => sum + result.stage + 1, 0) / solved.length;
    $('usualClue').textContent = solved.length
        ? `On average, you solve on clue ${average.toFixed(1).replace('.0', '')}.`
        : 'Solve a puzzle to see which clue you usually need.';

    const rows = Array.from({ length: TOTAL_CLUES }, (_, i) =>
        [`Clue ${i + 1}`, solved.filter((result) => result.stage === i).length]);
    rows.push(['Not solved', results.length - solved.length]);
    const most = Math.max(1, ...rows.map(([, count]) => count));
    $('clueBars').replaceChildren(...rows.map(([label, count]) => {
        const row = document.createElement('tr');
        const head = document.createElement('th');
        const cell = document.createElement('td');
        const bar = document.createElement('span');
        head.scope = 'row';
        head.textContent = label;
        bar.style.setProperty('--share', count / most);
        cell.append(bar, count);
        row.append(head, cell);
        return row;
    }));
}

// Every daily puzzle so far, a month at a time, with the latest month first.
function renderCalendar() {
    const now = today();
    const results = read('movieGuesserDays', {});
    const months = new Map();
    for (let day = 0; day <= now; day += 1) {
        const date = dateOf(day);
        const title = formatDate(date, { month: 'long', year: 'numeric' });
        const link = document.createElement('a');
        const result = results[day];
        let state = 'not played';
        if (result) {
            const won = result.outcome === 'won';
            state = won ? `solved on clue ${result.stage + 1}` : 'not solved';
            link.className = won ? 'won' : 'lost';
        }
        link.textContent = date.getDate();
        link.href = `?day=${day + 1}`;
        link.setAttribute('aria-label', `${formatDate(date, { month: 'long', day: 'numeric' })}, ${state}`);
        if (day === now) link.setAttribute('aria-current', 'date');
        if (!months.has(title)) {
            months.set(title, []);
            link.style.gridColumnStart = date.getDay() + 1;
        }
        months.get(title).push(link);
    }
    $('calendar').replaceChildren(...[...months].reverse().map(([title, links]) => {
        const section = document.createElement('section');
        const heading = document.createElement('h4');
        const grid = document.createElement('div');
        heading.textContent = title;
        grid.className = 'month';
        grid.append(...[...'SMTWTFS'].map((letter) => {
            const weekday = document.createElement('b');
            weekday.textContent = letter;
            weekday.setAttribute('aria-hidden', true);
            return weekday;
        }), ...links);
        section.append(heading, grid);
        return section;
    }));
}

function openStats() {
    renderStats();
    renderCalendar();
    $('stats').showModal();
    $('stats').scrollTop = 0;
}

$('statsBtn').addEventListener('click', openStats);
$('pastBtn').addEventListener('click', () => {
    openStats();
    $('calendarTitle').scrollIntoView();
});
$('stats').addEventListener('click', (e) => {
    if (e.target === $('stats')) $('stats').close(); // the backdrop
});
$('calendar').addEventListener('click', (e) => {
    const link = e.target.closest('a');
    if (!link || e.ctrlKey || e.metaKey || e.shiftKey) return; // or let it open in a new tab
    e.preventDefault();
    $('stats').close();
    go(link.getAttribute('href'));
});

/* ---------- choosing a puzzle ---------- */

function showMessage(sign, text) {
    stopTimer();
    round = null;
    loading = null;
    setSign(sign, { label: 'Movie Guesser', note: '' });
    $('round').hidden = true;
    $('message').hidden = false;
    $('message').textContent = text;
}

function playDaily() {
    const day = today();
    const saved = read('movieGuesserDaily', null);
    startRound(filmOfDay(day), {
        mode: 'daily',
        day,
        label: `Daily puzzle #${day + 1}`,
        resume: saved?.day === day ? saved : null,
    });
}

// Any daily puzzle by its number. An earlier one never touches the streak.
function playDay(number) {
    const day = Number(number) - 1;
    if (day === today()) {
        playDaily();
    } else if (!/^\d{1,5}$/.test(number) || day < 0) {
        showMessage('No such puzzle', "There's no daily puzzle with that number. Try today's.");
    } else if (day > today()) {
        showMessage('Not yet', `Daily puzzle #${day + 1} arrives on ${formatDate(dateOf(day), { month: 'long', day: 'numeric', year: 'numeric' })}.`);
    } else {
        const saved = read('movieGuesserDaily', null);
        startRound(filmOfDay(day), {
            mode: 'past',
            day,
            label: `Daily puzzle #${day + 1}, ${formatDate(dateOf(day), { month: 'long', day: 'numeric' })}`,
            resume: read('movieGuesserDays', {})[day] ?? (saved?.day === day ? saved : null),
        });
    }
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

const listBoxes = [...document.querySelectorAll('[name="list"]')];
const pickedLists = () => listBoxes.filter((box) => box.checked).map((box) => box.value);

function listNames(lists) {
    const names = listBoxes
        .filter((box) => lists.includes(box.value))
        .map((box) => box.parentElement.querySelector('b').textContent);
    return names.join(', ').replace(/, ([^,]*)$/, ' and $1');
}

// Best Picture is long enough to need its own filters. The other lists are short.
function passesFilters(film) {
    const pool = $('pool').value;
    return film.year >= $('minYear').valueAsNumber && film.year <= $('maxYear').valueAsNumber
        && (pool === 'all' || (pool === 'winners' ? film.won : film.famous));
}

function pickedFilms() {
    const lists = pickedLists();
    return films.filter((film) => film.lists.some((list) =>
        lists.includes(list) && (list !== 'oscars' || passesFilters(film))));
}

function savePicks() {
    const max = $('maxYear').valueAsNumber;
    write('movieGuesserLists', pickedLists());
    write('movieGuesserPool', $('pool').value);
    // No upper limit is saved as null, so next year's films are included too.
    write('movieGuesserYears', [$('minYear').valueAsNumber, max >= Number($('maxYear').max) ? null : max]);
}

function renderPicks() {
    const count = pickedFilms().length;
    $('pickedNames').textContent = `Playing from ${listNames(pickedLists())}.`;
    $('pickedCount').textContent = count ? `${count} ${count === 1 ? 'film' : 'films'} to play from`
        : pickedLists().length ? 'No nominees match. Try a wider range of years.' : 'Pick at least one list.';
    $('playBtn').disabled = $('playGroupBtn').disabled = !count;
    $('pool').closest('.filters').hidden = !pickedLists().includes('oscars');
}

function renderHome() {
    const day = today();
    const saved = read('movieGuesserDaily', null);
    const { outcome, stage = 0 } = saved?.day === day ? saved : {};
    const { count, day: last } = read('movieGuesserStreak', { count: 0, day: -1 });
    const streak = count && last >= day - 1 ? ` Your streak is ${count}.` : '';
    $('todayText').textContent = `#${day + 1}. ${{
        won: `You solved it on clue ${stage + 1}.`,
        lost: "You didn't get this one.",
        revealed: 'You looked at the answer.',
    }[outcome] ?? 'Everyone gets the same Best Picture nominee.'}${streak}`;
    $('todayBtn').textContent = outcome ? 'See the answer' : stage ? 'Keep playing' : 'Play';

    const results = read('movieGuesserResults', {});
    for (const box of listBoxes) {
        const onList = films.filter((film) => film.lists.includes(box.value));
        const solved = onList.filter((film) => results[film.id]?.outcome === 'won').length;
        box.parentElement.querySelector('.solved').textContent = `${solved} of ${onList.length} solved`;
    }
    renderPicks();
}

function showHome() {
    round = null;
    loading = null;
    renderHome();
    $('round').hidden = true;
    $('message').hidden = true;
    $('home').hidden = false;
    setSign("What's playing?", { label: 'Movie Guesser', note: `${films.length} films` });
    window.scrollTo(0, 0);
}

function playRandom() {
    const inRange = pickedFilms();
    if (!inRange.length) {
        showMessage('No films match', 'Go to the home page and pick another list or a wider range of years.');
        return;
    }

    // Don't repeat a film until everything in the range has been played.
    let played = new Set(read('movieGuesserPlayed', []));
    if (inRange.every((film) => played.has(film.id))) {
        const ids = new Set(inRange.map((film) => film.id));
        played = new Set([...played].filter((id) => !ids.has(id)));
        write('movieGuesserPlayed', [...played]);
    }
    const daily = filmOfDay(today()).id;
    const fresh = inRange.filter((film) => !played.has(film.id) && film.id !== round?.film.id);
    const unspoiled = fresh.filter((film) => film.id !== daily); // keep today's puzzle a surprise
    const choices = [unspoiled, fresh, inRange].find((list) => list.length);
    const film = choices[Math.floor(Math.random() * choices.length)];
    // Name the film in the address, so a reload or a shared link brings it back.
    history.replaceState(null, '', view === 'group' ? `?group&id=${film.id}` : `?id=${film.id}`);
    startFilm(film);
}

// A shared link can be to a film that isn't on the lists you've picked.
function startFilm(film) {
    const picked = pickedLists();
    const lists = film.lists.some((list) => picked.includes(list)) ? picked : film.lists;
    startRound(film, view === 'group' ? { mode: 'group', label: `Film ${film.id}`, lists } : { lists });
}

// The address decides the puzzle: ?daily is today's, ?day=12 is that daily puzzle,
// ?id=1234 is that film, ?random picks one, ?nominees is the new nominees, and none
// of them is the home page. ?group plays on a shared screen, and ?host=1234 is the
// host's answer.
function playFromAddress() {
    const params = new URLSearchParams(location.search);
    const id = params.get('id');
    view = ['group', 'host'].find((name) => params.has(name)) ?? 'solo';
    let mode = view;
    if (view === 'solo') {
        if (params.has('nominees')) mode = 'season';
        else if (params.has('id') || params.has('random')) mode = 'random';
        else mode = params.has('daily') || params.has('day') ? 'daily' : 'home';
    }

    document.body.dataset.view = view;
    document.body.dataset.mode = mode;
    for (const name of ['daily', 'season', 'random', 'group']) {
        $(`${name}Btn`).setAttribute('aria-current', name === mode);
    }
    stopTimer();
    $('home').hidden = true;

    if (mode === 'home') {
        showHome();
    } else if (mode === 'host') {
        showHostAnswer(params.get('host'));
    } else if (mode === 'season') {
        playSeason();
    } else if (mode === 'daily') {
        if (params.has('day')) playDay(params.get('day'));
        else playDaily();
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

for (const id of ['dailyBtn', 'todayBtn']) $(id).addEventListener('click', () => go('?daily'));
$('seasonBtn').addEventListener('click', () => go('?nominees'));
$('randomBtn').addEventListener('click', () => go('?random'));
for (const id of ['groupBtn', 'playGroupBtn']) $(id).addEventListener('click', () => go('?group'));
$('nextFilmBtn').addEventListener('click', () => {
    const [, play] = nextUp();
    play();
});
$('listForm').addEventListener('input', () => {
    savePicks();
    renderPicks();
});
$('listForm').addEventListener('submit', (e) => {
    e.preventDefault();
    go('?random');
});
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

    const years = films.filter((film) => film.lists.includes('oscars')).map((film) => Number(film.year));
    const first = Math.min(...years);
    const last = Math.max(...years);
    const [min, max] = read('movieGuesserYears', [2000, null]);
    for (const [input, value] of [[$('minYear'), min], [$('maxYear'), max ?? last]]) {
        input.min = first;
        input.max = last;
        input.value = value;
    }
    $('pool').value = read('movieGuesserPool', 'all');
    const lists = read('movieGuesserLists', ['oscars']);
    listBoxes.forEach((box) => (box.checked = lists.includes(box.value)));
    renderPicks();
    $('timer').value = read('movieGuesserTimer', '0');

    season = findSeason();
    $('seasonBtn').hidden = !season;
    playFromAddress();
}

init();
