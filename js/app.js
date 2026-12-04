/* BitByBit — прототип плеера урока (этап 0).
   Контент урока — в content/lessons/*.json, тексты интерфейса — в i18n/*.json.
   Прогресс и «Мой словарь» пока хранятся на устройстве (localStorage);
   вход, синхронизация и офлайн-режим — этап 1. */
(() => {
  'use strict';

  const LANG = 'ru';

  const $app = document.getElementById('app');
  const $bar = document.getElementById('bar');
  const $sheet = document.getElementById('sheet');
  const $dictCount = document.getElementById('dictCount');

  let T = {};        // тексты интерфейса
  let L = null;      // текущий урок
  let LESSONS = {};  // все готовые уроки курса: id → урок
  let ORDER = [];    // порядок готовых уроков
  let GLOSS = {};    // общий словарик всех уроков (для повторения и словаря нефтяника)
  const gl = (key) => (L && L.glossary[key]) || GLOSS[key];
  let steps = [];
  let idx = 0;
  let testCorrect = 0;
  let run = null;    // текущее занятие: точность, серия верных ответов, очки, ошибки на повтор
  let sayTimer = 0;
  let offlineReady = !!(navigator.serviceWorker && navigator.serviceWorker.controller);  // озвучка ответа после звука «верно / неверно»

  /* ---------- хранилище (может быть недоступно — тогда просто не сохраняем) ---------- */
  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem('bbb.' + key); return v ? JSON.parse(v) : fallback; }
      catch { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem('bbb.' + key, JSON.stringify(value)); } catch { /* нет доступа */ }
    }
  };

  /* ---------- утилиты ---------- */
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /* Русский текст объяснений: каждое английское слово или группа слов берётся в кавычки
     и выделяется — «to be», «I», «am», «he / she / it». **…** — выделение важного. */
  // запятая объединяет только фразу вида «Yes, I am» (дальше заглавная); «am, is, are» — по отдельности
  const EN_RUN = /[A-Za-z][A-Za-z'’]*(?:(?:\s*\/\s*|\s+|,\s+(?=[A-Z]))[A-Za-z][A-Za-z'’]*)*/g;
  const quoteEn = (raw) => {
    let out = '', last = 0;
    raw.replace(EN_RUN, (m, at) => { out += esc(raw.slice(last, at)) + `<b class="qen">«${esc(m)}»</b>`; last = at + m.length; return m; });
    return out + esc(raw.slice(last));
  };
  const rich = (s) => String(s).split('**').map((part, i) => (i % 2 ? `<strong>${quoteEn(part)}</strong>` : quoteEn(part))).join('');
  const bold = rich;
  // для схем: английские слова без кавычек, **…** — оранжевое выделение (окончание -s и т. п.)
  const noteEn = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b class="hl">$1</b>');
  // **слово** в объяснениях → выделенная «плашка», чтобы английское слово не сливалось с русским текстом
  const fmt = rich;
  // 1 экран, 2 экрана, 5 экранов
  const plural = (n, one, few, many) => {
    const m10 = n % 10, m100 = n % 100;
    return `${n} ${m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many}`;
  };
  // картинка: эмодзи или своя иллюстрация "img:имя" (content/img/имя.svg)
  const pic = (p, cls = 'pic') => {
    if (!p) return '';
    if (p.startsWith('img:')) {
      const name = p.slice(4);
      const src = (window.__BBB_DATA && window.__BBB_DATA.img && window.__BBB_DATA.img[name]) || `content/img/${name}.svg`;
      return `<div class="${cls}"><img src="${src}" alt=""></div>`;
    }
    return `<div class="${cls}" aria-hidden="true">${p}</div>`;
  };
  const norm = (s) => String(s).replace(/[‘’ʼ`]/g, "'").toLowerCase().replace(/[^a-z' ]/g, ' ').replace(/\s+/g, ' ').trim();
  const shuffle = (a) => { const b = a.slice(); for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
  const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };

  /* ---------- озвучка: встроенный голос устройства ---------- */
  const tts = {
    voices: [],
    load() {
      if (!('speechSynthesis' in window)) return;
      // Берём самые естественные голоса устройства: сначала улучшенные (Premium / Enhanced /
      // Natural / Google), американские и британские; «игрушечные» голоса macOS отбрасываем.
      const NOVELTY = /albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|ralph|kathy|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley/i;
      const GOOD = /premium|enhanced|natural|neural|siri|google|samantha|ava|allison|susan|zoe|evan|nathan|joelle|daniel|serena|kate|oliver|aria|jenny|guy/i;
      const score = (v) =>
        (/premium|enhanced|natural|neural/i.test(v.name) ? 0 : GOOD.test(v.name) ? 10 : 20) +
        (/en[-_]US/i.test(v.lang) ? 0 : /en[-_]GB/i.test(v.lang) ? 1 : 3) +
        (v.localService ? 0 : 0.5);
      const pick = () => {
        const all = speechSynthesis.getVoices().filter((v) => /^en[-_]/i.test(v.lang) && !NOVELTY.test(v.name));
        tts.voices = all.sort((a, b) => score(a) - score(b));
      };
      pick();
      speechSynthesis.onvoiceschanged = pick;
    },
    get ok() { return 'speechSynthesis' in window; },

    /* Заранее записанная озвучка (tools/tts.py). Ключ: «роль|текст».
       Роль: main — основной голос, A/T — собеседники в диалоге. */
    clips: {},
    base: '',
    current: null,
    queue: [],
    async loadClips(lessonIds) {
      const inline = window.__BBB_DATA && window.__BBB_DATA.audio;
      if (inline) { tts.clips = inline; return; }
      for (const dir of [...lessonIds, 'placement']) {
        try {
          const r = await fetch(`content/audio/${dir}/index.json`);
          if (r.ok) Object.entries(await r.json()).forEach(([k, f]) => { tts.clips[k] = `content/audio/${dir}/${f}`; });
        } catch { /* записей нет — будет голос устройства */ }
      }
    },
    clipFor(text, role) {
      const t = text === 'i' ? 'I' : text;
      const f = tts.clips[`${role}|${t}`] || tts.clips[`main|${t}`];
      return f || null;
    },
    playNext() {
      if (tts.current || !tts.queue.length) return;
      const { src, slow, onend } = tts.queue.shift();
      const a = new Audio(src);
      a.playbackRate = slow ? 0.75 : 1;
      a.preservesPitch = true;
      const done = () => { tts.current = null; if (onend) onend(); tts.playNext(); };
      a.onended = done; a.onerror = done;
      tts.current = a;
      a.play().catch(done);
    },

    say(text, { slow = false, voice = 0, role, onend } = {}) {
      const src = tts.clipFor(text, role || (voice === 1 ? 'T' : 'main'));
      if (src) { tts.queue.push({ src, slow, onend }); tts.playNext(); return; }
      if (!tts.ok) { toast(T.noVoice); return; }
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US';
      // второй собеседник — другой голос (желательно противоположного пола/акцента)
      const v = tts.voices[voice === 1 ? Math.min(1, tts.voices.length - 1) : 0];
      if (v) { u.voice = v; u.lang = v.lang; }
      u.rate = slow ? 0.7 : 0.92;
      // если второй голос недоступен — отличаем собеседника высотой
      if (voice === 1 && tts.voices.length < 2) u.pitch = 0.75;
      if (onend) { u.onend = onend; u.onerror = onend; }
      speechSynthesis.speak(u);
    },
    stop() {
      tts.queue = [];
      if (tts.current) { const a = tts.current; tts.current = null; a.onended = a.onerror = null; a.pause(); }
      if (tts.ok) speechSynthesis.cancel();
    }
  };

  /* ---------- «Мой словарь» ---------- */
  const dict = {
    all() { return store.get('dict', []); },
    has(en) { return dict.all().some((w) => w.en === en); },
    add(w) {
      if (dict.has(w.en)) return;
      const list = dict.all();
      // due — дата первого повтора (интервалы 1, 3, 7, 14 дней — этап 1)
      list.push({ en: w.en, ru: w.ru, ipa: w.ipa || '', lesson: L.id, added: Date.now(), step: 0, due: Date.now() + 864e5 });
      store.set('dict', list);
      updateDictCount();
    }
  };
  const updateDictCount = () => { $dictCount.textContent = dict.all().length; };

  /* ---------- текст с нажатием на слова ---------- */
  // Примеры и переводы показываем без точки в конце: «I am a geologist — Я геолог» (решение Иракли)
  const nd = (t) => String(t ?? '').replace(/\.\s*$/, '');

  function tappable(text) {
    text = nd(text);
    return esc(text).replace(/[A-Za-z']+/g, (word) => {
      const key = word.toLowerCase();
      const g = gl(key);
      if (!g) return word;
      const tip = g.full ? `${g.full} — ${g.ru}` : g.ru;
      return `<span class="w${g.abbr ? ' abbr' : ''}" data-w="${esc(key)}" title="${esc(tip)}" role="button" tabindex="0">${word}</span>`;
    });
  }

  function openWord(key, anchor) {
    const g = gl(key);
    if (!g) return;
    document.querySelectorAll('.w.on').forEach((n) => n.classList.remove('on'));
    if (anchor) anchor.classList.add('on');
    const inDict = dict.has(key);
    openSheet(`
      <div class="big">${esc(g.abbr ? key.toUpperCase() : key)}</div>
      ${g.full ? `<div class="abbr-full">${esc(key.toUpperCase())} = <b>${esc(g.full)}</b></div>` : ''}
      <div class="ipa">[${esc(g.ipa)}]</div>
      <p style="font-size:20px;margin:10px 0 0">${esc(g.ru)}</p>
      <div class="row">
        <button type="button" data-act="say">🔊</button>
        <button type="button" data-act="slow">${T.slow}</button>
        <button type="button" class="primary" data-act="add" ${inDict ? 'disabled' : ''}>${inDict ? T.inDict : T.addToDict}</button>
      </div>`, (act, btn) => {
      if (act === 'say') tts.say(key);
      if (act === 'slow') tts.say(key, { slow: true });
      if (act === 'add') { dict.add({ en: key, ru: g.ru, ipa: g.ipa }); btn.textContent = T.inDict; btn.disabled = true; }
    });
  }

  function openSheet(html, onAction) {
    $sheet.innerHTML = `<div class="panel">${html}</div>`;
    $sheet.hidden = false;
    $sheet.onclick = (e) => {
      if (e.target === $sheet) return closeSheet();
      const b = e.target.closest('[data-act]');
      if (b && onAction) onAction(b.dataset.act, b);
    };
  }
  function closeSheet() {
    $sheet.hidden = true; $sheet.innerHTML = ''; $sheet.onpaste = null; delete $sheet.dataset.kind;
    document.querySelectorAll('.w.on').forEach((n) => n.classList.remove('on'));
  }

  document.addEventListener('click', (e) => {
    const chip = e.target.closest('.say-chip');
    if (chip) { tts.stop(); tts.say(chip.dataset.say); return; }
    const w = e.target.closest('.w');
    if (w) { e.stopPropagation(); openWord(w.dataset.w, w); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSheet();
    const w = e.target.closest && e.target.closest('.w');
    if (w && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openWord(w.dataset.w, w); }
  });

  document.getElementById('dictBtn').onclick = () => {
    const list = dict.all();
    const items = list.length
      ? list.map((w) => `<div class="dict-item"><b>${esc(w.en)}</b> <span class="ipa">[${esc(w.ipa)}]</span><br>${esc(w.ru)}</div>`).join('')
      : '<p class="hint">Пока пусто. Нажми на слово в уроке → «+ В мой словарь».</p>';
    openSheet(`<h2>${T.myDict} · ${list.length} ${T.dictCount}</h2><div style="max-height:55vh;overflow:auto">${items}</div>`);
  };

  /* ---------- «Нашёл ошибку» ---------- */
  function reportButton(where) {
    const b = el(`<button type="button" class="report">⚑ ${T.reportError}</button>`);
    b.onclick = () => {
      openSheet(`
        <label for="reportText" style="font-weight:700">${T.reportPrompt}</label>
        <textarea id="reportText" class="answer" rows="3" style="margin-top:10px;resize:vertical"></textarea>
        <div class="row">
          <button type="button" class="primary" data-act="send">${T.reportSend}</button>
          <button type="button" data-act="cancel">${T.cancel}</button>
        </div>`, (act) => {
        if (act === 'cancel') return closeSheet();
        const msg = document.getElementById('reportText').value.trim();
        if (!msg) return;
        const list = store.get('reports', []);
        list.push({ lesson: L.id, version: L.version, where, msg, at: new Date().toISOString() });
        store.set('reports', list);
        closeSheet();
        toast(T.reportThanks);
      });
      setTimeout(() => { const t = document.getElementById('reportText'); if (t) t.focus(); }, 50);
    };
    return b;
  }

  function toast(text) {
    const t = el(`<div class="toast" role="status">${esc(text)}</div>`);
    document.body.append(t);
    setTimeout(() => t.remove(), 3500);
  }

  /* ---------- звук ответа и вибрация (свои короткие тоны, без чужих файлов) ---------- */
  const buzz = (p) => { try { if (navigator.vibrate) navigator.vibrate(p); } catch { /* нет вибрации */ } };
  const fx = {
    ctx: null,
    on: () => store.get('sound', true),
    tone(notes) {
      if (!fx.on()) return;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        fx.ctx = fx.ctx || new AC();
        if (fx.ctx.state === 'suspended') fx.ctx.resume();
        const t0 = fx.ctx.currentTime + 0.01;
        notes.forEach(([f, at, dur, type = 'sine', vol = 0.16]) => {
          const o = fx.ctx.createOscillator(), g = fx.ctx.createGain();
          o.type = type; o.frequency.value = f;
          g.gain.setValueAtTime(0.0001, t0 + at);
          g.gain.linearRampToValueAtTime(vol, t0 + at + 0.015);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
          o.connect(g); g.connect(fx.ctx.destination);
          o.start(t0 + at); o.stop(t0 + at + dur + 0.05);
        });
      } catch { /* звук недоступен — урок идёт без него */ }
    },
    ok() { fx.tone([[659, 0, 0.16], [880, 0.09, 0.3]]); buzz(12); },
    bad() { fx.tone([[233, 0, 0.22, 'triangle', 0.14], [196, 0.13, 0.32, 'triangle', 0.12]]); buzz([30, 50, 30]); },
    combo() { fx.tone([[659, 0, 0.12], [880, 0.08, 0.12], [1175, 0.16, 0.32]]); buzz([12, 40, 12]); },
    done() { fx.tone([[523, 0, 0.2], [659, 0.12, 0.2], [784, 0.24, 0.2], [1047, 0.36, 0.5]]); }
  };

  /* ---------- очки опыта и серия дней (хранятся на устройстве) ---------- */
  const DAY = 864e5;
  const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const startOfDay = (plusDays = 0) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + plusDays); return d.getTime(); };
  const stats = {
    xp: () => store.get('xp', 0),
    addXp(n) {
      if (!n) return;
      store.set('xp', stats.xp() + n);
      const days = store.get('days', []), t = dayKey(new Date());
      if (!days.includes(t)) { days.push(t); store.set('days', days.slice(-400)); }
      if (run) run.xp += n;
    },
    // сколько дней подряд были занятия; если сегодня ещё не занимались — серия считается до вчера
    streak() {
      const days = new Set(store.get('days', []));
      const d = new Date();
      if (!days.has(dayKey(d))) d.setDate(d.getDate() - 1);
      let n = 0;
      while (days.has(dayKey(d))) { n++; d.setDate(d.getDate() - 1); }
      return n;
    },
    today: () => store.get('days', []).includes(dayKey(new Date()))
  };
  const XP = { first: 10, retry: 5, review: 5, pass: 20 };
  const newRun = (kind) => ({ kind, start: Date.now(), total: 0, right: 0, combo: 0, maxCombo: 0, xp: 0, retry: [], reps: new Map(), bonus: false });
  const daysWord = (n) => plural(n, 'день', 'дня', 'дней').replace(/^\d+\s/, '');
  const whenText = (ts) => {
    const diff = Math.round((ts - startOfDay()) / DAY);
    if (diff <= 0) return T.today;
    if (diff === 1) return T.tomorrow;
    return new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  };

  /* ---------- повторение слов по интервалам: 1, 3, 7, 14, 30 дней ---------- */
  const SRS_DAYS = [1, 3, 7, 14, 30];
  const srs = {
    all: () => store.get('review', {}),
    list: () => Object.values(srs.all()),
    // после урока все его слова и термины встают в очередь: первое повторение — завтра
    addLesson() {
      const r = srs.all();
      [...L.words, ...(L.techWords || [])].forEach((w) => {
        if (r[w.en]) return;
        r[w.en] = { en: w.en, ru: w.ru, full: w.full || '', pic: w.pic || '', lesson: L.id, box: 0, due: startOfDay(SRS_DAYS[0]) };
      });
      store.set('review', r);
      return Object.keys(r).length;
    },
    due: () => srs.list().filter((w) => w.due <= Date.now()).sort((a, b) => a.due - b.due),
    nextDue: () => Math.min(...srs.list().map((w) => w.due)),
    // верно — следующий интервал длиннее; ошибка — снова завтра. Досрочный повтор интервалы не двигает.
    answer(en, correct) {
      const r = srs.all(), w = r[en];
      if (!w || w.due > Date.now()) return;
      w.box = correct ? Math.min(w.box + 1, SRS_DAYS.length - 1) : 0;
      w.due = startOfDay(correct ? SRS_DAYS[w.box] : 1);
      store.set('review', r);
    }
  };

  /* ---------- нижняя панель кнопок ---------- */
  function actions(buttons) {
    const bar = el('<div class="actions"><div class="inner"></div></div>');
    buttons.forEach((b) => bar.firstChild.appendChild(b));
    return bar;
  }
  const btn = (text, onClick, cls = 'btn') => { const b = el(`<button type="button" class="${cls}">${text}</button>`); b.onclick = onClick; return b; };

  /* ---------- шаги урока ---------- */
  // Разминка: из прошлого урока 2 задания, из более ранних — 1. Только «выбери» и «впиши» — быстро.
  function warmupTasks() {
    const i = ORDER.indexOf(L.id);
    if (i < 1) return [];
    const pick = (l, n) => shuffle(l.exercises.filter((t) => ['choice', 'input'].includes(t.type) && t.q && !t.q.startsWith('Что'))).slice(0, n);
    if (i === 1) return pick(LESSONS[ORDER[0]], 3);   // прошлый урок один — берём из него три разных
    const prev = pick(LESSONS[ORDER[i - 1]], 2);
    const older = pick(LESSONS[ORDER[Math.floor(Math.random() * (i - 1))]], 1);
    return [...prev, ...older];
  }

  function buildSteps() {
    steps = [{ kind: 'intro' }];
    // разминка: 3 коротких задания из прошлых уроков (вспомнить, а не выучить заново)
    warmupTasks().forEach((task, i, all) => steps.push({ kind: 'task', section: 'warmup', task, n: i + 1, total: all.length }));
    L.rule.forEach((screen, i) => steps.push({ kind: 'rule', screen, n: i + 1, total: L.rule.length }));
    steps.push({ kind: 'examples' });
    L.exercises.forEach((task, i) => steps.push({ kind: 'task', section: 'exercise', task, n: i + 1, total: L.exercises.length }));
    steps.push({ kind: 'words' });
    if (L.techWords && L.techWords.length) steps.push({ kind: 'tech' });
    steps.push({ kind: 'dialog' });
    L.dialogTasks.forEach((task, i) => steps.push({ kind: 'task', section: 'dialogTask', task, n: i + 1, total: L.dialogTasks.length }));
    if (L.yourTurn) steps.push({ kind: 'yourTurn' });
    L.test.forEach((task, i) => steps.push({ kind: 'task', section: 'test', task, n: i + 1, total: L.test.length }));
    steps.push({ kind: 'result' });
  }

  function go(i) {
    tts.stop(); closeSheet(); clearTimeout(sayTimer); $app.style.paddingBottom = '';
    idx = Math.max(0, Math.min(i, steps.length - 1));
    $bar.style.width = `${Math.round((idx / (steps.length - 1)) * 100)}%`;
    $app.innerHTML = '';
    const s = steps[idx];
    ({ home, intro, rule, examples, task, words, tech, dialog, result, pIntro, pResult, reviewDone, oilDict, yourTurn })[s.kind](s);
    if (DEV) $app.append(devBar());
    window.scrollTo(0, 0);
  }
  const next = () => go(idx + 1);
  const startLesson = (id) => { if (typeof id === 'string') L = LESSONS[id]; buildSteps(); go(0); };
  let updateReady = false;
  const goHome = () => { if (updateReady) { location.reload(); return; } steps = [{ kind: 'home' }]; go(0); };

  /* Режим разработчика: листать урок без ответов. Перед запуском для учеников — DEV = false. */
  const DEV = true;
  function devBar() {
    const bar = el(`<div class="devbar" role="navigation" aria-label="Режим разработчика">
      <button type="button" data-d="prev" aria-label="Предыдущий шаг">◀</button>
      <span>${idx + 1} / ${steps.length}${window.__BBB_DATA && window.__BBB_DATA.build ? `<small class="build">сборка ${esc(window.__BBB_DATA.build)}</small>` : ''}</span>
      <button type="button" data-d="next" aria-label="Следующий шаг">▶</button>
      <button type="button" data-d="note" class="note-btn" aria-label="Замечание к этому экрану">💬<b id="noteCount"></b></button>
    </div>`);
    bar.querySelector('[data-d=prev]').onclick = () => go(idx - 1);
    bar.querySelector('[data-d=next]').onclick = () => go(idx + 1);
    bar.querySelector('[data-d=note]').onclick = () => openNotes();
    setTimeout(updateNoteCount, 0);
    return bar;
  }

  /* ---------- Замечания автора: текст + картинка, сохраняются для Claude ----------
     По ссылке на claude.ai: база (db) + хранилище картинок (assets). Иначе — только в этом браузере. */
  const notes = { db: null, assets: null, list: [] };

  function stepKey(i = idx) {
    const s = steps[i];
    return s.kind === 'rule' ? `rule-${s.n}` : s.kind === 'task' ? `${s.section}-${s.n}` : s.kind;
  }
  function stepName(i = idx) {
    const s = steps[i];
    if (s.kind === 'rule') return `${T.rule} ${s.n}/${s.total} · ${s.screen.title}`;
    if (s.kind === 'task') return `${({ exercise: T.exercise, dialogTask: T.dialogTask, test: T.test, placement: 'Тест на уровень' })[s.section]} ${s.n}/${s.total}`;
    return ({ home: 'Главный экран', pIntro: 'Тест на уровень — начало', pResult: 'Тест на уровень — результат', intro: 'Начало урока', examples: T.examples, words: T.words, tech: 'Технические слова', dialog: T.dialog, result: T.result })[s.kind] || s.kind;
  }

  // Связь с Claude появляется не сразу после загрузки страницы — ждём её до 10 секунд.
  async function claudeApi() {
    for (let i = 0; i < 50; i++) {
      if (window.claude && typeof window.claude.use === 'function') return window.claude;
      await new Promise((r) => setTimeout(r, 200));
    }
    return null;
  }

  async function initNotes() {
    notes.state = 'connecting';
    notes.list = store.get('notes', []);
    const api = await claudeApi();
    const [db, assets] = api ? await Promise.all([api.use('db'), api.use('assets')]) : [null, null];
    notes.db = db; notes.assets = assets;
    notes.state = db ? 'online' : 'local';
    notes.reason = !api ? 'страница открыта не на claude.ai (нет window.claude)' : !db ? 'Claude не дал доступ к базе (use("db") = null)' : '';
    refreshNotesUi();
    if (!db) return;
    await syncLocalNotes();
    db.collection('notes').orderBy('at', 'desc').limit(300).onSnapshot(
      (snap) => { notes.list = snap.docs.map((d) => ({ id: d.id, ...d.data() })); refreshNotesUi(); },
      (e) => { notes.state = 'local'; notes.reason = 'чтение базы: ' + errText(e); refreshNotesUi(); }
    );
  }

  // Замечания, сохранённые раньше только в этом браузере, отправляем Claude, как только есть связь.
  async function syncLocalNotes() {
    const local = store.get('notes', []);
    if (!local.length) return;
    const left = [];
    for (const n of local) {
      try {
        const note = { ...n };
        if (note.imageUrl && note.imageUrl.startsWith('data:image/') && notes.assets) {
          const blob = await (await fetch(note.imageUrl)).blob();
          const up = await notes.assets.upload(blob);
          note.imageId = up.id; note.imageUrl = up.url;
        }
        await notes.db.collection('notes').doc(newNoteId()).set(note);
      } catch { left.push(n); }
    }
    store.set('notes', left);
    if (local.length > left.length) toast(`Отправлено Claude замечаний, сохранённых раньше: ${local.length - left.length}.`);
  }

  function refreshNotesUi() {
    updateNoteCount();
    if (!$sheet.hidden && $sheet.dataset.kind === 'notes') renderNoteList();
    const st = document.getElementById('noteState');
    if (st) st.innerHTML = noteStateHtml();
  }
  const noteStateHtml = () => ({
    online: '<span class="ok-dot"></span> Связь с Claude есть — замечание дойдёт.',
    connecting: '⏳ Подключаюсь к Claude…',
    local: '⚠️ Нет связи с Claude: замечание сохранится только в этом браузере.<br><span class="r-small">Причина: ' + esc(notes.reason || 'неизвестна') + '</span>'
  })[notes.state || 'connecting'];

  const notesHere = () => notes.list.filter((n) => n.lesson === L.id && n.step === stepKey());
  function updateNoteCount() {
    const b = document.getElementById('noteCount');
    if (b) { const n = notesHere().length; b.textContent = n ? ` ${n}` : ''; }
  }

  function renderNoteList() {
    const box = document.getElementById('noteList');
    if (!box) return;
    const list = notesHere();
    box.innerHTML = list.length ? `<div class="r-small" style="margin:14px 0 6px">Уже отправлено к этому экрану:</div>` +
      list.map((n) => `<div class="note-item">
        <div class="note-meta">${esc(new Date(n.at).toLocaleString('ru-RU'))} · ${n.status === 'done' ? '✅ исправлено' : '🕓 ждёт'}</div>
        ${n.text ? `<div>${esc(n.text)}</div>` : ''}
        ${n.imageUrl && /^(https:|\/_blob\/|data:image\/)/.test(n.imageUrl) ? `<img src="${esc(n.imageUrl)}" alt="Картинка к замечанию">` : ''}
      </div>`).join('') : '';
  }

  function openNotes() {
    let image = null; // Blob
    openSheet(`
      <div style="font-weight:800;font-size:20px">💬 Замечание</div>
      <div class="r-small">${esc(stepName())}</div>
      <div class="note-state" id="noteState">${noteStateHtml()}</div>
      <label for="noteText" class="sr">Текст замечания</label>
      <textarea id="noteText" class="answer" rows="3" style="margin-top:10px;resize:vertical" placeholder="Что исправить на этом экране?"></textarea>
      <div class="note-drop" id="noteDrop" tabindex="0">
        <div id="notePreview" class="r-small">Картинка: сделайте скриншот (Cmd+Ctrl+Shift+4) и нажмите Cmd+V здесь — или выберите файл.</div>
        <div class="row" style="margin-top:8px">
          <label class="file-btn">📎 Выбрать картинку<input type="file" id="noteFile" accept="image/*" hidden></label>
          <button type="button" data-act="clearimg" id="noteClear" hidden>Убрать картинку</button>
        </div>
      </div>
      <div class="row">
        <button type="button" class="primary" data-act="send" id="noteSend">Отправить</button>
        <button type="button" data-act="close">Закрыть</button>
      </div>
      <div id="noteError" class="note-error" role="alert" hidden></div>
      <div id="noteList"></div>`, async (act, b) => {
      if (act === 'close') return closeSheet();
      if (act === 'clearimg') return setImage(null);
      if (act === 'send') {
        const text = document.getElementById('noteText').value.trim();
        if (!text && !image) { toast('Напишите текст или добавьте картинку.'); return; }
        b.disabled = true; b.textContent = 'Отправляю…';
        let ok = false;
        try { ok = await saveNote(text, image); } catch (e) { showNoteError(['ошибка — ' + errText(e)]); }
        if (ok) closeSheet(); else { b.disabled = false; b.textContent = 'Отправить ещё раз'; }
      }
    });
    $sheet.dataset.kind = 'notes';
    renderNoteList();

    const preview = document.getElementById('notePreview');
    const clearBtn = document.getElementById('noteClear');
    function setImage(blob) {
      image = blob;
      clearBtn.hidden = !blob;
      if (blob) {
        preview.innerHTML = '';
        const img = document.createElement('img');
        img.alt = 'Картинка к замечанию';
        img.src = URL.createObjectURL(blob);
        preview.append(img);
      } else {
        preview.textContent = 'Картинка: сделайте скриншот (Cmd+Ctrl+Shift+4) и нажмите Cmd+V здесь — или выберите файл.';
      }
    }
    document.getElementById('noteFile').onchange = (e) => { const f = e.target.files[0]; if (f && f.type.startsWith('image/')) setImage(f); };
    $sheet.onpaste = (e) => {
      const item = [...(e.clipboardData ? e.clipboardData.items : [])].find((i) => i.type.startsWith('image/'));
      if (item) { e.preventDefault(); setImage(item.getAsFile()); }
    };
    const drop = document.getElementById('noteDrop');
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f && f.type.startsWith('image/')) setImage(f); };
    setTimeout(() => document.getElementById('noteText').focus(), 50);
  }

  const errText = (e) => [e && e.code, e && e.message].filter(Boolean).join(': ') || String(e);
  const toDataUrl = (blob) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
  const newNoteId = () => `n-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  // Отправка: сначала картинка, потом запись. Любая ошибка — замечание сохраняется в браузере
  // (уйдёт при следующем открытии), а текст ошибки остаётся в окне, чтобы его можно было прислать Claude.
  async function saveNote(text, image) {
    const note = { lesson: L.id, version: L.version, step: stepKey(), stepName: stepName(), text, at: new Date().toISOString(), status: 'new' };
    const problems = [];
    if (notes.db) {
      if (image) {
        try {
          if (!notes.assets) throw new Error('хранилище картинок недоступно');
          const up = await notes.assets.upload(image);
          note.imageId = up.id; note.imageUrl = up.url;
        } catch (e) {
          problems.push('картинка — ' + errText(e));
          note.imageUrl = await toDataUrl(image);
        }
      }
      try {
        const id = newNoteId();
        await notes.db.collection('notes').doc(id).set(note.imageUrl && note.imageUrl.startsWith('data:') ? { ...note, imageUrl: '', imageLost: true } : note);
        if (!problems.length) { toast('Отправлено. Claude увидит замечание.'); return true; }
      } catch (e) {
        problems.push('запись — ' + errText(e));
      }
    } else {
      problems.push('нет связи с Claude');
    }
    if (image && !note.imageUrl) note.imageUrl = await toDataUrl(image);
    const local = store.get('notes', []); local.unshift(note); store.set('notes', local);
    showNoteError(problems);
    return false;
  }

  function showNoteError(problems) {
    const box = document.getElementById('noteError');
    const msg = 'Не дошло до Claude (' + problems.join('; ') + '). Замечание сохранено в этом браузере и отправится при следующем открытии урока.';
    if (box) { box.textContent = msg; box.hidden = false; } else toast(msg);
  }

  function intro() {
    testCorrect = 0;
    run = newRun('lesson');
    const done = store.get('progress', {})[L.id];
    $app.append(el(`<div>
      <p class="label">${esc(L.level)} · ${L.minutes} ${T.minutes}</p>
      <h1>${rich(L.title)}</h1>
      <p class="sub">${rich(L.subtitle)}</p>
      ${L.canDo ? `<div class="can-do"><b>${T.canDoTitle}</b><ul>${L.canDo.map((x) => `<li>${rich(x)}</li>`).join('')}</ul></div>` : ''}
      <div class="card">
        <div>📖 Правило — ${plural(L.rule.length, 'экран', 'экрана', 'экранов')}</div>
        <div>💬 Примеры — ${plural(L.examples.length, 'предложение', 'предложения', 'предложений')}</div>
        <div>✏️ Упражнения — ${plural(L.exercises.length, 'задание', 'задания', 'заданий')}</div>
        <div>🃏 Слова урока — ${plural(L.words.length, 'слово', 'слова', 'слов')}</div>
        ${L.techWords ? `<div>🛠️ Технические слова — ${plural(L.techWords.length, 'термин', 'термина', 'терминов')}</div>` : ''}
        <div>🎧 Диалог — ${plural(L.dialog.lines.length, 'реплика', 'реплики', 'реплик')}</div>
        <div>✅ Мини-тест — ${plural(L.test.length, 'вопрос', 'вопроса', 'вопросов')}</div>
      </div>
      ${done ? `<p class="hint">Последний результат мини-теста: ${done.score}%${done.score >= L.passPercent ? ' ✓ пройден' : ''}</p>` : ''}
    </div>`));
    $app.append(actions([btn(T.start, next)]));
  }

  /* Экран правила собирается из блоков: текст, сравнение, схема форм, формула, вопрос/ответ… */
  const enLine = (s) => tappable(s.replace(/\*\*/g, '')).replace(/>(am|is|are|Am|Is|Are|not|isn't|aren't|I'm|he's|she's|it's|we're|you're|they're)</g, '><b class="hl">$1</b><');
  const RULE_BLOCKS = {
    p: (b) => `<p class="r-p">${bold(b.text)}</p>`,
    note: (b) => `<div class="r-note">💡 ${bold(b.text)}</div>`,
    compare: (b) => `<div class="r-compare">
        <div class="r-lang"><span class="flag">RU</span><div class="r-big">${esc(b.ru).replace('▢', '<span class="gap">?</span>')}</div><div class="r-small">${esc(b.ruNote)}</div></div>
        <div class="r-lang en"><span class="flag">EN</span><div class="r-big">${enLine(b.en)}</div><div class="r-small">${esc(b.enNote)}</div></div>
      </div>`,
    meanings: (b) => `<div class="r-meanings"><div class="r-title">${rich(b.title)}</div>${b.items.map((it) => `
        <div class="r-mean"><div class="r-tag">${esc(it.ru)}</div><div><div class="r-en">${enLine(it.en)}</div><div class="r-small">${esc(nd(it.tr))}</div></div></div>`).join('')}</div>`,
    // Схема замены: местоимение → имя/предмет → форма глагола
    swap: (b) => `<div class="r-swap">${b.title ? `<div class="sw-title">${rich(b.title)}</div>` : ''}${b.rows.map((r) => `
        <div class="sw-row">
          <div class="sw-pron"><b>${esc(r.pron)}</b><small>${esc(r.ru)}</small></div>
          <div class="sw-arrow" aria-hidden="true">→</div>
          <div class="sw-subs"><small class="sw-or">${esc(T.swapOr || '')}</small>${r.subs.map((x) => `<span>${esc(x)}</span>`).join('')}</div>
          <div class="sw-arrow" aria-hidden="true">→</div>
          <div class="sw-verb">${esc(r.verb)}</div>
          ${r.note ? `<div class="sw-note">${noteEn(r.note)}</div>` : ''}
          <button type="button" class="sw-ex say-chip" data-say="${esc(r.ex)}">🔊 ${esc(nd(r.ex))}<small>${esc(nd(r.exRu))}</small></button>
        </div>`).join('')}</div>`,
    // Схема-дерево: «to be» сверху, линия слева, от неё три широкие строки — am / is / are.
    // В каждой строке: форма → кто (англ. = рус.) → то же по-русски → пример со звуком.
    tree: (b) => `<div class="r-tree2">
        <div class="t2-root"><div class="t2-root-word">${esc(b.root || 'to be')}</div><div class="t2-root-ru">${esc(b.rootRu)}</div></div>
        <div class="t2-rows">${b.groups.map((g) => `
          <div class="t2-row">
            <div class="t2-verb">${esc(g.form)}</div>
            <div class="t2-who">
              ${g.who.map(([en, ru]) => `<div class="t2-pair"><b>${esc(en)}</b><span>=</span><i>${esc(ru)}</i></div>`).join('')}
              ${g.hint ? `<div class="t2-hint">${esc(g.hint)}</div>` : ''}
            </div>
            ${g.ruParallel ? `<div class="t2-ru"><small>по-русски</small><div>${esc(g.ruParallel[0])}<b>${esc(g.ruParallel[1])}</b></div></div>` : ''}
            ${g.ex ? `<button type="button" class="t2-ex say-chip" data-say="${esc(g.ex)}">🔊 ${esc(nd(g.ex))} <small>— ${esc(nd(g.exRu))}</small></button>` : ''}
          </div>`).join('')}</div>
        <div class="t2-note">${rich(b.rootNote)}</div>
      </div>`,
    // Три колонки: сверху форма глагола, под ней — с какими словами, внизу пример со звуком
    forms: (b) => `<div class="r-forms">${b.groups.map((g) => `
        <div class="r-form">
          <div class="r-verb">«${esc(g.form)}»</div>
          ${g.hint ? `<div class="r-hint">${rich(g.hint)}</div>` : ''}
          <ul class="r-who">${g.who.map(([en, ru]) => `<li><b>«${esc(en)}»</b><span>${esc(ru)}</span></li>`).join('')}</ul>
          ${g.ex ? `<button type="button" class="r-form-ex say-chip" data-say="${esc(g.ex)}">🔊 ${esc(nd(g.ex))}<span>${esc(nd(g.exRu))}</span></button>` : ''}
        </div>`).join('')}</div>`,
    articles: (b) => `<div class="r-articles">${b.items.map((a) => `
        <div class="r-art"><div class="r-art-word">${esc(a.art)}</div>
          <div class="r-art-body"><div>${rich(a.when)}</div><div class="r-small">${rich(a.rule)}</div>
            <div class="r-art-ex">${a.ex.map((x, i) => `<button type="button" class="say-chip" data-say="${esc(x)}">🔊 ${esc(x)}${a.exRu && a.exRu[i] ? `<small>${esc(a.exRu[i])}</small>` : ''}</button>`).join('')}</div></div></div>`).join('')}</div>`,
    // Схема: каждая часть правила — своя колонка, слова предложения стоят точно под ней
    formula: (b) => {
      const plus = '<td class="plus" aria-hidden="true"></td>';
      const sep = b.plus === false ? '<th class="plus" aria-hidden="true"></th>' : '<th class="plus" aria-hidden="true">+</th>';
      // колонка с глаголом (am / is / are) всегда оранжевая — в вопросе она первая
      const vc = b.verbCol ?? 1;
      const head = b.parts.map((p, i) => `<th><span class="part ${i === vc ? 'pv' : i === b.parts.length - 1 ? 'pl' : 'pn'}">${esc(p)}</span></th>`).join(sep) +
        (b.rowsRu ? '<th class="tr-col"><span class="part tr">Перевод</span></th>' : '');
      const rows = b.rows.map((r, k) => `<tr>${r.map((c, i) => `<td class="${i === vc ? 'cv' : 'c'}">${tappable(c)}</td>`).join(plus)}` +
        (b.rowsRu ? `<td class="tr-col">${esc(nd(b.rowsRu[k]))}</td>` : '') + '</tr>').join('');
      return `<div class="r-formula"><table class="r-grid"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
    },
    // Пример: слева полная форма с переводом, справа (если есть) — как сказать короче
    examples: (b) => `<div class="r-examples">${b.items.map((x) => `<div class="r-ex${x.short ? ' has-short' : ''}">
        <div><div class="r-en">${enLine(x.en)}</div><div class="r-small">${esc(nd(x.ru))}</div></div>
        ${x.short ? `<div class="ex-short"><small>сокращённо</small><button type="button" class="say-chip" data-say="${esc(x.short)}">🔊 ${enLine(x.short)}</button></div>` : ''}
      </div>`).join('')}</div>`,
    transform: (b) => `<div class="r-transform">
        <div class="r-ex"><div class="r-en">${enLine(b.from)}</div><div class="r-small">${esc(nd(b.fromRu))}</div></div>
        <div class="r-down" aria-hidden="true"><span class="arr-h">→</span><span class="arr-v">↓</span> глагол вперёд</div>
        <div class="r-ex"><div class="r-en">${enLine(b.to)}</div><div class="r-small">${esc(nd(b.toRu))}</div></div></div>`,
    answers: (b) => `<div class="r-answers"><table>
        <tr>${(b.cols || ['Вопрос', 'Да', 'Нет']).map((c) => `<th>${esc(c)}</th>`).join('')}</tr>
        ${b.rows.map((r) => `<tr><td>${enLine(r[0])}</td><td class="yes">${enLine(r[1])}</td><td class="no">${enLine(r[2])}</td>${r[3] ? `<td class="no short">${enLine(r[3])}</td>` : ''}</tr>`).join('')}
      </table></div>`,
    // Частая ошибка русскоговорящих: неправильно → правильно, и почему
    mistake: (b) => `<div class="r-mistake"><div class="mk-head">⚠️ ${T.mistakeTitle}</div>
        <div class="mk-row"><s>${esc(b.wrong)}</s> → <b>${esc(b.right)}</b></div>${b.why ? `<div class="mk-why">${rich(b.why)}</div>` : ''}</div>`,
    // Таблица «лицо × число», как в русской школе: окончание видно в одной клетке
    persons: (b) => `<div class="r-persons">${b.cols && b.cols.length ? `<div class="ps-row ps-head"><span></span>${b.cols.map((c) => `<span>${esc(c)}</span>`).join('')}</div>` : ''}${b.rows.map((r) => `
        <div class="ps-row"><span class="ps-lbl">${esc(r.label)}</span>${r.cells.map((c) => `<button type="button" class="say-chip ps-cell${c.hl ? ' hl' : ''}" data-say="${esc(c.say || c.en.replace(/\*\*/g, ''))}"><b>${noteEn(c.en)}</b><small>${esc(c.ru)}</small></button>`).join('')}</div>`).join('')}</div>`,
    // По шагам: порядок работ сверху вниз, каждый шаг — фраза со звуком и переводом
    flow: (b) => `<div class="r-flow">${b.title ? `<div class="sw-title">${rich(b.title)}</div>` : ''}<ol>${b.items.map((x) => `
        <li><button type="button" class="say-chip fl-step" data-say="${esc(x.en)}">🔊 ${esc(nd(x.en))}<small>${esc(nd(x.ru))}</small></button></li>`).join('')}</ol></div>`,
    // Сокращения: полная форма → короткая → пример со звуком
    contractions: (b) => `<div class="r-contr"><div class="sw-title">${rich(b.title)}</div>
        <div class="ct-grid">${b.rows.map((r) => `
          <div class="ct-row">
            <span class="ct-full">${esc(r.full)}</span><span class="ct-arrow" aria-hidden="true">→</span><span class="ct-short">${esc(r.short)}</span>
            <button type="button" class="ct-ex say-chip" data-say="${esc(r.ex)}">🔊 ${esc(nd(r.ex))} <small>— ${esc(nd(r.ru))}</small></button>
          </div>`).join('')}</div>
        ${b.warn ? `<div class="ct-warn">⚠️ ${noteEn(b.warn)}</div>` : ''}
      </div>`
  };

  function rule(s) {
    const scr = s.screen;
    const box = el(`<div><p class="label">${T.rule} · ${s.n} / ${s.total}</p><h2>${rich(scr.title)}</h2></div>`);
    scr.blocks.forEach((b) => box.append(el(`<div class="r-block">${(RULE_BLOCKS[b.type] || (() => ''))(b)}</div>`)));
    $app.append(box);
    $app.append(reportButton(`rule-${s.n}`));
    $app.append(actions([btn(T.back, () => go(idx - 1), 'btn ghost'), btn(T.next, next)]));
  }

  function sentenceCard(en, ru, { voice = 0 } = {}) {
    const c = el(`<div class="card sentence">
      <div class="text">${tappable(en)}<div class="ru" hidden>${esc(nd(ru))}</div>
        <div class="s-tools">
          <button type="button" class="tool" data-k="tr">${T.translateSentence}</button>
          <button type="button" class="tool" data-k="slow">${T.slow}</button>
        </div></div>
      <button type="button" class="speak" aria-label="Слушать">🔊</button>
    </div>`);
    c.querySelector('.speak').onclick = () => { tts.stop(); tts.say(en, { voice }); };
    c.querySelector('[data-k=slow]').onclick = () => { tts.stop(); tts.say(en, { slow: true, voice }); };
    const trBtn = c.querySelector('[data-k=tr]');
    trBtn.onclick = () => {
      const r = c.querySelector('.ru'); r.hidden = !r.hidden;
      trBtn.textContent = r.hidden ? T.translateSentence : T.hideTranslation;
    };
    return c;
  }

  function examples() {
    $app.append(el(`<div><p class="label">${T.examples}</p><h2>${T.examples}</h2><p class="hint">${T.examplesHint}</p></div>`));
    L.examples.forEach((x) => $app.append(sentenceCard(x.en, x.ru)));
    $app.append(reportButton('examples'));
    $app.append(actions([btn(T.back, () => go(idx - 1), 'btn ghost'), btn(T.next, next)]));
  }

  /* Карточка слова: картинка-«чертёж», транскрипция, перевод, пример с переводом, озвучка, «В мой словарь» */
  function termCard(w) {
    const inDict = dict.has(w.en);
    const c = el(`<div class="tw-card">
      ${w.pic ? pic(w.pic, 'tw-pic') : ''}
      <div class="tw-top"><b>${esc(w.en)}</b>${w.full ? '' : `<span class="ipa">[${esc(w.ipa)}]</span>`}
        <button type="button" class="speak" aria-label="Слушать">🔊</button></div>
      ${w.full ? `<div class="tw-full">${esc(w.full)} <span class="ipa">[${esc(w.ipa)}]</span></div>` : ''}
      <div class="tw-ru">${esc(w.ru)}</div>
      ${w.alt ? `<div class="tw-alt">${esc(w.alt)}</div>` : ''}
      <div class="tw-ex">${tappable(w.ex)}${w.exRu ? `<small>${esc(nd(w.exRu))}</small>` : ''}</div>
      <div class="tw-foot"><button type="button" class="mini" ${inDict ? 'disabled' : ''}>${inDict ? T.inDict : T.addToDict}</button>
        ${w.src ? `<span class="tw-src${w.check ? ' warn' : ''}">${w.check ? '⚠️ уточнить' : '✓'} ${esc(w.src)}</span>` : ''}</div>
    </div>`);
    c.querySelector('.speak').onclick = () => { tts.stop(); tts.say(w.en); tts.say(w.ex); };
    const add = c.querySelector('.mini');
    add.onclick = () => { dict.add(w); add.textContent = T.inDict; add.disabled = true; };
    return c;
  }

  // Строка словаря без картинки: 🔊, слово, перевод
  const vocabRow = (v) => `<div class="vrow"><button type="button" class="say-chip vr-say" data-say="${esc(v.en)}" aria-label="Слушать ${esc(v.en)}">🔊</button><b>${esc(v.en)}</b><span>${esc(v.ru)}</span></div>`;

  // Слова урока: все английские слова и фразы урока в одном месте, по группам.
  // Новых слов профессии — не больше 10; они же после урока попадают в словарь нефтяника.
  function words() {
    $app.append(el(`<div><p class="label">${T.words}</p><h2>${T.words}</h2><p class="hint">${T.wordsHint}</p></div>`));
    (L.vocab || [{ id: 'oil', title: '', cards: true, items: [] }]).forEach((grp) => {
      const cards = grp.cards ? L.words.filter((w) => (grp.id === 'oil') === !!w.oil) : [];
      const n = cards.length + grp.items.length;
      const sec = el(`<section class="tw-group v-${esc(grp.id)}"><h3>${esc(grp.title)} <small>${n}</small></h3>
        ${grp.id === 'oil' ? `<p class="hint">🛢 ${T.oilHint}</p>` : ''}</section>`);
      if (cards.length) { const grid = el('<div class="tw-grid"></div>'); cards.forEach((w) => grid.append(termCard(w))); sec.append(grid); }
      if (grp.items.length) sec.append(el(`<div class="vlist${grp.id === 'grammar' ? ' compact' : ''}">${grp.items.map(vocabRow).join('')}</div>`));
      $app.append(sec);
    });
    $app.append(reportButton('words'));
    $app.append(actions([btn(T.back, () => go(idx - 1), 'btn ghost'), btn(T.next, next)]));
  }

  /* ---------- Словарь нефтяника: пополняется терминами пройденных уроков ---------- */
  function oilTerms() {
    const prog = store.get('progress', {});
    return ORDER.map((id) => LESSONS[id]).filter((l) => prog[l.id]).map((l) => ({
      lesson: l,
      terms: [...l.words.filter((w) => w.oil), ...(l.vocab || []).flatMap((g) => g.items.filter((v) => v.oil))]
    }));
  }
  const oilCount = () => oilTerms().reduce((n, x) => n + x.terms.length, 0);
  function oilDict() {
    const groups = oilTerms(), n = oilCount();
    $app.append(el(`<div><p class="label">${T.oilTitle}</p><h2>${T.oilTitle} · ${plural(n, 'термин', 'термина', 'терминов')}</h2>
      <p class="hint">${n ? T.oilAbout : T.oilEmpty}</p></div>`));
    if (n) {
      const search = el(`<input class="answer oil-search" type="search" placeholder="${T.oilSearch}" autocomplete="off" spellcheck="false" aria-label="${T.oilSearch}">`);
      $app.append(search);
      const nothing = el(`<p class="hint" hidden>${T.oilNothing}</p>`);
      groups.forEach(({ lesson, terms }) => {
        const sec = el(`<section class="tw-group"><h3 class="lesson-h">${rich(lesson.title)}</h3><div class="tw-grid"></div></section>`);
        terms.forEach((w) => {
          const node = w.pic ? termCard(w) : el(`<div class="vlist">${vocabRow(w)}</div>`);
          node.dataset.find = `${w.en} ${w.ru}`.toLowerCase();
          sec.querySelector('.tw-grid').append(node);
        });
        $app.append(sec);
      });
      $app.append(nothing);
      search.oninput = () => {
        const q = search.value.trim().toLowerCase();
        let shown = 0;
        $app.querySelectorAll('[data-find]').forEach((nd2) => { const on = !q || nd2.dataset.find.includes(q); nd2.hidden = !on; if (on) shown++; });
        nothing.hidden = shown > 0;
      };
    }
    $app.append(actions([btn(T.toHome, goHome)]));
  }

  /* Технические слова урока: по группам (буровая, бурение, скважина…), с озвучкой и «В мой словарь» */
  function tech() {
    $app.append(el(`<div><p class="label">Технические слова</p><h2>Словарь нефтяника · ${plural(L.techWords.length, 'термин', 'термина', 'терминов')}</h2>
      <p class="hint">Рабочие слова для буровой. Нажмите 🔊, чтобы услышать слово и пример.</p></div>`));
    const groups = {};
    L.techWords.forEach((w) => { (groups[w.group] = groups[w.group] || []).push(w); });
    Object.entries(groups).forEach(([g, list]) => {
      const sec = el(`<section class="tw-group"><h3>${esc((L.techGroups || {})[g] || g)}</h3><div class="tw-grid"></div></section>`);
      list.forEach((w) => {
        const c = termCard(w);
        sec.querySelector('.tw-grid').append(c);
      });
      $app.append(sec);
    });
    $app.append(reportButton('tech'));
    $app.append(actions([btn(T.back, () => go(idx - 1), 'btn ghost'), btn(T.next, next)]));
  }

  function dialog() {
    const d = L.dialog;
    const voiceOf = (s) => Object.keys(d.speakers).indexOf(s);
    const wrap = el(`<div><p class="label">${T.dialog}</p><h2>${esc(d.title)}</h2><p class="hint">${T.dialogHint}</p></div>`);
    const controls = el('<div style="display:flex;gap:10px;margin:0 0 14px;flex-wrap:wrap"></div>');
    const play = btn(T.playAll, () => playing ? stopAll() : playAll(), 'chip');
    const toggle = btn(T.hideText, () => {
      list.classList.toggle('hidden-text');
      toggle.textContent = list.classList.contains('hidden-text') ? T.showText : T.hideText;
    }, 'chip');
    controls.append(play, toggle);
    const list = el('<div></div>');
    d.lines.forEach((ln) => {
      const row = el(`<div class="line">
        <div class="who ${ln.s}">${esc(d.speakers[ln.s][0])}</div>
        <div class="bubble"><div class="text">${tappable(ln.en)}</div><div class="ru" hidden>${esc(nd(ln.ru))}</div>
          <button type="button" class="mini" data-k="say">🔊</button>
          <button type="button" class="mini" data-k="tr">${T.translation}</button></div>
      </div>`);
      row.querySelector('[data-k=say]').onclick = () => { stopAll(); tts.say(ln.en, { voice: voiceOf(ln.s), role: ln.s }); };
      row.querySelector('[data-k=tr]').onclick = () => { const r = row.querySelector('.ru'); r.hidden = !r.hidden; };
      list.append(row);
    });

    let playing = false;
    function stopAll() {
      playing = false; tts.stop(); play.textContent = T.playAll;
      list.querySelectorAll('.playing').forEach((n) => n.classList.remove('playing'));
    }
    function playAll() {
      stopAll(); playing = true; play.textContent = T.stop;
      const rows = [...list.children];
      const step = (i) => {
        rows.forEach((r) => r.classList.remove('playing'));
        if (!playing || i >= d.lines.length) return stopAll();
        rows[i].classList.add('playing');
        tts.say(d.lines[i].en, { voice: voiceOf(d.lines[i].s), role: d.lines[i].s, onend: () => setTimeout(() => step(i + 1), 350) });
      };
      step(0);
    }

    wrap.append(controls, list);
    $app.append(wrap);
    $app.append(reportButton('dialog'));
    $app.append(actions([btn(T.back, () => go(idx - 1), 'btn ghost'), btn(T.next, next)]));
  }

  /* ---------- задания: choice, picture, truefalse, input, build ---------- */
  const REPEAT = new Set(['exercise', 'retry', 'review', 'reviewRetry']); // разминка (warmup) не возвращается — только вспомнить // ошибки отсюда возвращаются в конце блока
  const RETRY = new Set(['retry', 'reviewRetry']);
  const COUNTED = new Set(['exercise', 'dialogTask', 'test', 'review']);   // точность — только первая попытка
  const COMBO_AT = [3, 5, 10, 15, 20];

  function task(s) {
    const t = s.task;
    const head = { warmup: T.warmupLabel, exercise: T.exercise, dialogTask: T.dialogTask, test: T.test, placement: 'Тест на уровень', retry: T.retryLabel, review: T.reviewTitle, reviewRetry: T.retryLabel }[s.section];
    if (!run) run = newRun('lesson');
    const exam = s.section === 'placement'; // в тесте на уровень — без подсказок и без показа ответа
    const box = el(`<div><p class="label">${head} · ${s.n} / ${s.total}</p></div>`);
    if (RETRY.has(s.section) && s.n === 1) box.append(el(`<div class="retry-banner">↻ <b>${T.retryLabel}.</b> ${T.retryIntro}</div>`));
    if (t.pic) box.append(el(pic(t.pic, 'pic task-pic')));
    if (t.text) box.append(el(`<div class="card read-text"><div class="r-small">Прочитайте текст</div><p>${exam ? esc(t.text) : tappable(t.text)}</p></div>`));
    if (t.listen) {
      const play = btn('🔊 Прослушать', () => { tts.stop(); tts.say(t.listen); }, 'btn listen-btn');
      const slow = btn('🐢 Медленно', () => { tts.stop(); tts.say(t.listen, { slow: true }); }, 'btn ghost listen-btn');
      const row = el('<div class="listen-row"></div>'); row.append(play, slow); box.append(row);
    }
    const qText = t.type === 'build' || t.type === 'translate' ? esc(t.ru) : t.type === 'dictation' ? T.dictationAsk : t.qRu ? esc(t.qRu) : exam ? esc(t.q) : tappable(t.q);
    if (t.type === 'translate') box.append(el(`<p class="q-ru">${T.translateAsk}</p>`));
    box.append(el(`<p class="q">${qText}</p>`));
    if (t.ru && !['build', 'translate'].includes(t.type)) box.append(el(`<p class="q-ru">${esc(t.ru)}</p>`));

    let getAnswer = () => null;
    let lock = () => {};
    const checkBtn = btn(exam ? 'Ответить' : T.check, () => check());
    checkBtn.disabled = true;
    const ready = (v) => { checkBtn.disabled = !v; };

    if (t.type === 'choice' || t.type === 'picture' || t.type === 'truefalse') {
      const opts = t.type === 'truefalse'
        ? [{ v: true, label: T.true }, { v: false, label: T.false }]
        : (RETRY.has(s.section) ? shuffle(t.options) : t.options).map((o) => ({ v: o, label: o }));
      const grid = el('<div class="options"></div>');
      let chosen = null;
      opts.forEach((o) => {
        const b = btn(esc(o.label), () => {
          grid.querySelectorAll('.opt').forEach((n) => n.classList.remove('sel'));
          b.classList.add('sel'); chosen = o.v; ready(true);
        }, 'opt');
        b.dataset.v = String(o.v);
        grid.append(b);
      });
      box.append(grid);
      getAnswer = () => chosen;
      lock = (correct) => grid.querySelectorAll('.opt').forEach((n) => {
        n.disabled = true;
        if (n.dataset.v === String(t.answer)) n.classList.add('ok');
        else if (n.classList.contains('sel') && !correct) n.classList.add('bad');
      });
    }

    if (['input', 'translate', 'dictation'].includes(t.type)) {
      const inp = el(`<input class="answer" type="text" autocomplete="off" autocapitalize="${t.type === 'input' ? 'none' : 'sentences'}" spellcheck="false" placeholder="${t.type === 'input' ? T.typeHere : T.typeSentence}">`);
      inp.oninput = () => ready(inp.value.trim().length > 0);
      inp.onkeydown = (e) => { if (e.key === 'Enter' && !checkBtn.disabled) checkBtn.click(); };
      box.append(inp);
      getAnswer = () => inp.value;
      lock = () => { inp.disabled = true; };
      setTimeout(() => inp.focus(), 50);
    }

    if (t.type === 'build') {
      const out = el('<div class="build-out"></div>');
      const pool = el('<div class="build-in"></div>');
      const picked = [];
      const redraw = () => {
        out.innerHTML = picked.length ? '' : `<span class="hint" style="margin:0">${T.buildHint}</span>`;
        picked.forEach((p, i) => out.append(btn(esc(p.w), () => { p.src.disabled = false; picked.splice(i, 1); redraw(); }, 'tile')));
        ready(picked.length === t.words.length);
      };
      shuffle(t.words).forEach((w) => {
        const b = btn(esc(w), () => { b.disabled = true; picked.push({ w, src: b }); redraw(); }, 'tile');
        pool.append(b);
      });
      redraw();
      box.append(out, pool);
      getAnswer = () => picked.map((p) => p.w).join(' ');
      lock = () => { out.querySelectorAll('button').forEach((n) => (n.disabled = true)); pool.querySelectorAll('button').forEach((n) => (n.disabled = true)); };
    }

    function check() {
      const a = getAnswer();
      const correct = t.type === 'truefalse' ? a === t.answer
        : (t.type === 'choice' || t.type === 'picture') ? a === t.answer
        : [t.answer, ...(t.accept || [])].some((x) => norm(a) === norm(x));
      if (s.section === 'test' && correct) testCorrect++;
      if (exam) { s.onResult(correct); return; }
      lock(correct);
      // точность, серия верных ответов, очки, ошибки — на повтор в конце блока
      if (correct) { run.combo++; run.maxCombo = Math.max(run.maxCombo, run.combo); } else run.combo = 0;
      if (COUNTED.has(s.section)) { run.total++; if (correct) run.right++; }
      // задание с ошибкой возвращается в конце блока, но не больше двух раз — чтобы не застрять
      const reps = run.reps.get(t) || 0;
      const willRepeat = !correct && REPEAT.has(s.section) && reps < 2;
      if (willRepeat) { run.retry.push(t); run.reps.set(t, reps + 1); }
      if (correct) stats.addXp(RETRY.has(s.section) ? XP.retry : s.section === 'review' ? XP.review : XP.first);
      if (s.section === 'review') srs.answer(t.srs, correct);
      const combo = correct && COMBO_AT.includes(run.combo);
      if (!correct) fx.bad(); else if (combo) fx.combo(); else fx.ok();

      // панель ответа выезжает снизу: зелёная или красная, с объяснением и кнопкой «Дальше»
      const shown = t.type === 'truefalse' ? (t.answer ? T.true : T.false) : t.answer;
      const fb = el(`<div class="fb-body" role="status">
        <div class="fb-title">${correct ? '✓' : '✗'} ${correct ? T.correct : T.wrong}${combo ? ` <span class="fb-combo">🔥 ${run.combo} ${T.inRow}</span>` : ''}</div>
        ${correct ? '' : `<div>${T.rightAnswer} <b class="k">${esc(shown)}</b></div>`}
        ${t.why ? `<div class="fb-why">${fmt(t.why)}</div>` : ''}
        ${willRepeat ? `<div class="fb-later">↻ ${T.retryLater}</div>` : ''}</div>`);
      bar.classList.add('fb', correct ? 'ok' : 'bad');
      const nextBtn = btn(T.next, afterTask);
      bar.firstChild.replaceChildren(fb, nextBtn);
      requestAnimationFrame(() => { $app.style.paddingBottom = `${bar.offsetHeight + 24}px`; nextBtn.focus({ preventScroll: true }); });

      // озвучиваем правильный вариант после звука ответа (та же фраза, что записана в tools/tts.py)
      const spoken = t.say || (t.q && t.q.includes('___') ? t.q.replace('___', t.answer)
        : t.type === 'build' ? t.answer + (/^(Is|Are|Am|Do|Does)\b/.test(t.answer) ? '?' : '.') : t.answer);
      if (t.type !== 'truefalse') sayTimer = setTimeout(() => tts.say(spoken), 420);
    }

    // после последнего задания блока — повтор заданий с ошибками, пока не будут решены верно
    function afterTask() {
      const nx = steps[idx + 1];
      const inBlock = nx && nx.kind === 'task' && (REPEAT.has(nx.section));
      if (run.retry.length && !inBlock) {
        const batch = run.retry.splice(0);
        const sec = s.section === 'review' || s.section === 'reviewRetry' ? 'reviewRetry' : 'retry';
        steps.splice(idx + 1, 0, ...batch.map((task, i) => ({ kind: 'task', section: sec, task, n: i + 1, total: batch.length })));
      }
      next();
    }

    $app.append(box);
    if (!exam) $app.append(reportButton(`${s.section}-${s.n}`));
    const skippable = !exam && s.section !== 'test';
    const skipBtn = skippable ? btn(T.skip, () => { clearTimeout(sayTimer); next(); }, 'btn ghost') : null;
    const bar = actions(skipBtn ? [skipBtn, checkBtn] : [checkBtn]);
    $app.append(bar);
  }

  function result() {
    const score = Math.round((testCorrect / L.test.length) * 100);
    const passed = score >= L.passPercent;
    const progress = store.get('progress', {});
    progress[L.id] = { score, passed: passed || !!(progress[L.id] && progress[L.id].passed), version: L.version, at: new Date().toISOString() };
    store.set('progress', progress);
    if (!run) run = newRun('lesson');
    if (passed && !run.bonus) { run.bonus = true; stats.addXp(XP.pass); }
    const inReview = srs.addLesson();
    $app.append(el(`<div class="result">
      <p class="label">${T.result}</p>
      <div class="big">${score}%</div>
      <h2>${passed ? T.passed : score >= 50 ? T.failed : T.failedLow}</h2>
      <p class="sub">${T.score} ${testCorrect} / ${L.test.length}</p>
    </div>`));
    $app.append(statTiles([
      [run.total ? `${Math.round((run.right / run.total) * 100)}%` : '—', T.statAccuracy],
      [mmss(Date.now() - run.start), T.statTime],
      [`+${run.xp}`, T.statXp],
      [inReview, T.statWords]
    ]));
    $app.append(streakLine(`${T.reviewNext}: ${whenText(srs.nextDue())}`));
    $app.append(progressCard());
    $app.append(actions([btn(T.toHome, goHome, 'btn ghost'), btn(T.retry, startLesson, passed ? 'btn ghost' : 'btn')]));
    if (passed) fx.done();
    if (passed) {
      const done = finishedLevel();
      if (done) setTimeout(() => celebrate({ big: true, title: done.last ? 'Курс пройден!' : `Уровень ${done.id} пройден!`, text: done.last ? 'Вы прошли весь курс BitByBit. Это большая работа — поздравляем!' : `Вы закрыли уровень ${done.id}. Дальше — ${done.next}.` }), 400);
      else setTimeout(() => celebrate({ big: false }), 300);
    }
  }

  const mmss = (ms) => { const sec = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
  const statTiles = (items) => el(`<div class="stat-tiles">${items.map(([v, k]) => `<div class="stat"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join('')}</div>`);
  function streakLine(extra = '') {
    const n = stats.streak();
    return el(`<p class="streak-line">${n ? `🔥 <b>${n}</b> ${daysWord(n)} ${T.streakSuffix}` : `🔥 ${T.streakNone}`}${extra ? ` · ${esc(extra)}` : ''}</p>`);
  }

  /* ---------- «Твоя очередь»: написать 2–3 фразы о себе и сравнить с образцом (по желанию) ---------- */
  function yourTurn() {
    const y = L.yourTurn;
    const box = el(`<div><p class="label">${T.yourTurnLabel}</p><h2>${rich(y.task)}</h2>
      <p class="hint">${T.yourTurnHint}</p>
      <textarea class="answer your-text" rows="4" autocapitalize="sentences" spellcheck="false" placeholder="${T.typeSentence}"></textarea>
      <div class="model" hidden><p class="label">${T.modelLabel}</p>${y.model.map((m) => `<button type="button" class="say-chip model-line" data-say="${esc(m)}">🔊 ${esc(nd(m))}</button>`).join('')}</div></div>`);
    const ta = box.querySelector('textarea'), model = box.querySelector('.model');
    const showBtn = btn(T.showModel, () => {
      model.hidden = false; showBtn.disabled = true;
      if (ta.value.trim().split(/\s+/).length >= 3) stats.addXp(XP.retry);
    }, 'btn ghost show-model');
    box.append(showBtn);
    $app.append(box);
    $app.append(actions([btn(T.skip, next, 'btn ghost'), btn(T.next, next)]));
  }

  /* ---------- Повторение слов ---------- */
  function reviewTask(w, i, pool) {
    const others = shuffle(pool.filter((x) => x.en !== w.en)).slice(0, 2);
    const why = `**${w.en}** — ${w.ru}`;
    return i % 2 === 0
      ? { type: 'choice', srs: w.en, pic: w.pic || undefined, q: w.full ? `${w.en} (${w.full})` : w.en, ru: T.reviewAsk, options: shuffle([w.ru, ...others.map((x) => x.ru)]), answer: w.ru, say: w.en, why }
      : { type: 'choice', srs: w.en, qRu: w.ru, ru: T.reviewAskEn, options: shuffle([w.en, ...others.map((x) => x.en)]), answer: w.en, say: w.en, why };
  }
  function startReview() {
    const pool = srs.list(), due = srs.due();
    const list = (due.length ? due : pool.slice().sort((a, b) => a.due - b.due)).slice(0, 10);
    run = newRun('review');
    steps = list.map((w, i) => ({ kind: 'task', section: 'review', task: reviewTask(w, i, pool), n: i + 1, total: list.length }));
    steps.push({ kind: 'reviewDone', early: !due.length });
    go(0);
  }
  function reviewDone(s) {
    const all = run.total && run.right === run.total;
    if (run.total) fx.done();
    $app.append(el(`<div class="result">
      <p class="label">${T.reviewTitle}</p>
      <div class="big">${run.right} / ${run.total}</div>
      <h2>${all ? T.reviewDoneOk : T.reviewDoneSome}</h2>
      <p class="sub">${s.early ? T.reviewEarly : `${T.reviewNext}: ${whenText(srs.nextDue())}`}</p>
    </div>`));
    $app.append(statTiles([[`+${run.xp}`, T.statXp], [mmss(Date.now() - run.start), T.statTime]]));
    $app.append(streakLine());
    $app.append(actions([btn(T.toHome, goHome)]));
  }

  /* ---------- Прогресс по уровням: сколько осталось до A2, B1, B2 ---------- */
  let C = null; // план курса (content/course.json)
  const passedIds = () => Object.entries(store.get('progress', {})).filter(([, v]) => v.passed).map(([k]) => k);
  const hm = (min) => { const h = Math.floor(min / 60), m = min % 60; return h ? `~${h} ч${m ? ` ${m} мин` : ''}` : `~${m} мин`; };

  function levelStates() {
    const done = new Set(passedIds());
    const placed = (store.get('placement', null) || {}).level || 'A0';
    const order = ['A0', 'A1', 'A2', 'B1', 'B2'];
    return C.levels.map((lv) => {
      // уровни ниже результата теста засчитываются: тест показал A2 → A1 уже пройден
      const credited = order.indexOf(placed) > order.indexOf(lv.id);
      const passedHere = [...done].filter((id) => id.startsWith(lv.id.toLowerCase() + '-')).length;
      const count = credited ? lv.lessons : Math.min(passedHere, lv.lessons);
      return { ...lv, done: count, credited, complete: count >= lv.lessons };
    });
  }

  // Какой уровень закрыт только что (для большого поздравления)
  function finishedLevel() {
    const st = levelStates();
    const i = st.findIndex((l) => l.id === L.level);
    if (i < 0 || !st[i].complete || st[i].credited) return null;
    const lastOfCourse = !st.slice(i + 1).some((l) => !l.later);
    return { id: st[i].id, next: st[i + 1] ? st[i + 1].id : '', last: lastOfCourse };
  }

  function progressCard() {
    const st = levelStates();
    const cur = st.findIndex((l) => !l.complete);
    const per = C.minutesPerLesson;
    let left = 0;
    const goals = st.slice(1).map((target, k) => {
      const before = st[k]; // уровень перед целью
      left += before.lessons - before.done;
      return { id: target.id, lessons: left, later: target.later };
    });
    const nodes = st.map((l, i) => `
      <div class="lv ${l.complete ? 'done' : i === cur ? 'now' : ''}">
        <div class="lv-dot">${l.complete ? '✓' : esc(l.id)}</div>
        <div class="lv-name">${esc(l.id)}</div>
        <div class="lv-bar"><i style="width:${Math.round((l.done / l.lessons) * 100)}%"></i></div>
        <div class="lv-num">${l.credited ? 'по тесту' : `${l.done}/${l.lessons}`}</div>
      </div>`).join('');
    const rows = goals.map((g) => `<li><span>До <b>${esc(g.id)}</b>${g.later ? ` <small>(${esc(g.later)})</small>` : ''}</span>
        <span>${g.lessons ? `${plural(g.lessons, 'урок', 'урока', 'уроков')} · ${hm(g.lessons * per)}` : '✓ уже есть'}</span></li>`).join('');
    const now = cur >= 0 ? st[cur] : null;
    return el(`<div class="card progress-card">
      <div class="pc-title">Ваш путь</div>
      <div class="lv-track">${nodes}</div>
      ${now ? `<p class="pc-now">Сейчас: <b>${esc(now.title)}</b> — пройдено ${now.done} из ${plural(now.lessons, 'урока', 'уроков', 'уроков')}.</p>` : '<p class="pc-now">Все уровни пройдены! 🎉</p>'}
      <ul class="pc-goals">${rows}</ul>
    </div>`);
  }

  /* ---------- Поздравление: фейерверк ---------- */
  function celebrate({ big = false, title = '', text = '' } = {}) {
    const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (big) {
      const box = el(`<div class="cele" role="dialog" aria-label="${esc(title)}">
        <div class="cele-card"><div class="cele-cup">🏆</div><h2>${esc(title)}</h2><p>${esc(text)}</p>
        <button type="button" class="btn">Ура, дальше!</button></div></div>`);
      box.querySelector('button').onclick = () => box.remove();
      document.body.append(box);
    }
    if (reduce) return; // без анимации для тех, кому она мешает
    const cv = document.createElement('canvas');
    cv.className = 'fx';
    document.body.append(cv);
    const ctx = cv.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = (cv.width = innerWidth * dpr), H = (cv.height = innerHeight * dpr);
    const colors = ['#e08a1e', '#f2b705', '#3fb59a', '#e4572e', '#4f86f7', '#b15be0'];
    const dur = big ? 6500 : 2600;
    let parts = [], nextAt = 0;
    const t0 = performance.now();
    const burst = () => {
      const x = W * (0.15 + Math.random() * 0.7), y = H * (0.12 + Math.random() * 0.35);
      const c = colors[Math.floor(Math.random() * colors.length)];
      const n = big ? 80 : 55;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + Math.random() * 0.2, sp = (2.5 + Math.random() * 3.5) * dpr;
        parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, c: Math.random() < 0.25 ? '#fff6d6' : c, r: (1.6 + Math.random() * 1.8) * dpr });
      }
    };
    const frame = (t) => {
      const e = t - t0;
      if (e < dur - 1200 && t >= nextAt) { burst(); nextAt = t + (big ? 280 : 450); }
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
      for (const p of parts) {
        p.vx *= 0.985; p.vy = p.vy * 0.985 + 0.05 * dpr;
        p.x += p.vx; p.y += p.vy; p.life -= 0.011;
        ctx.globalAlpha = Math.max(p.life, 0);
        ctx.fillStyle = p.c;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      parts = parts.filter((p) => p.life > 0);
      if (e < dur || parts.length) requestAnimationFrame(frame); else cv.remove();
    };
    requestAnimationFrame(frame);
  }


  /* ---------- Главный экран ---------- */
  function home() {
    const last = store.get('placement', null);
    const prog = store.get('progress', {});
    const rv = srs.list(), rvDue = srs.due().length, xp = stats.xp(), st = stats.streak();
    $app.append(el(`<div class="home">
      <h1>BitByBit</h1>
      <p class="sub">Английский с нуля до B1 — для нефтегаза и для жизни.</p>
      <div class="home-stats">
        <span class="hs${st && !stats.today() ? ' warn' : ''}">🔥 ${st ? `<b>${st}</b> ${daysWord(st)} ${T.streakSuffix}` : T.streakNone}</span>
        <span class="hs">⚡ <b>${xp}</b> ${T.xpLabel}</span>
        <span class="hs offline-chip"${offlineReady ? '' : ' hidden'}>📶 ${T.offlineReady}</span>
      </div>
      ${st && !stats.today() ? `<p class="hint">${T.streakKeep}</p>` : ''}
      <div class="home-cards">
        <button type="button" class="home-card" data-h="oil">
          <span class="hc-ico">🛢️</span>
          <span class="hc-title">${T.oilTitle}</span>
          <span class="hc-sub">${oilCount() ? plural(oilCount(), 'термин', 'термина', 'терминов') + ' · ' + T.oilGrows : T.oilEmptyShort}</span>
        </button>
        ${rv.length ? `<button type="button" class="home-card${rvDue ? ' due' : ''}" data-h="review">
          <span class="hc-ico">🔁</span>
          <span class="hc-title">${T.reviewTitle}</span>
          <span class="hc-sub">${rvDue ? `<b>${plural(rvDue, 'слово', 'слова', 'слов')}</b> ${T.reviewDue}` : `${plural(rv.length, 'слово', 'слова', 'слов')} · ${T.reviewNext.toLowerCase()}: ${whenText(srs.nextDue())}`}</span>
        </button>` : ''}
        <button type="button" class="home-card" data-h="placement">
          <span class="hc-ico">🎯</span>
          <span class="hc-title">${esc(P.title)}</span>
          <span class="hc-sub">${last ? `Ваш уровень: <b>${esc(last.level)}</b> · ${esc(new Date(last.at).toLocaleDateString('ru-RU'))}` : '25 вопросов · ~10 минут'}</span>
        </button>
      </div>
      <h3 class="home-h">${T.lessonsTitle}</h3>
      <div class="lesson-list">${ORDER.map((id, i) => {
        const l = LESSONS[id], pr = prog[id], open = i === 0 || (prog[ORDER[i - 1]] && prog[ORDER[i - 1]].passed);
        const state = pr && pr.passed ? 'done' : open ? 'open' : 'locked';
        return `<button type="button" class="lesson-row ${state}" data-lesson="${esc(id)}"${state === 'locked' && !DEV ? ' disabled' : ''}>
          <span class="lr-n">${state === 'done' ? '✓' : state === 'locked' ? '🔒' : i + 1}</span>
          <span class="lr-body"><span class="lr-title">${rich(l.title)}</span>
          <span class="lr-sub">${esc(l.level)} · ${l.minutes} ${T.minutes}${pr ? ` · ${T.lastTest} ${pr.score}%` : ''}${state === 'locked' ? ` · ${T.lockedHint}` : ''}</span></span>
        </button>`;
      }).join('')}</div>
    </div>`));
    $app.append(progressCard());
    if (DEV) {
      const demo = btn('🎆 Посмотреть поздравление с окончанием курса (разработка)', () => celebrate({ big: true, title: 'Курс пройден!', text: 'Вы прошли весь курс BitByBit. Это большая работа — поздравляем!' }), 'btn ghost demo-btn');
      $app.append(demo);
    }
    $app.querySelector('[data-h=placement]').onclick = startPlacement;
    $app.querySelectorAll('[data-lesson]').forEach((b) => { b.onclick = () => startLesson(b.dataset.lesson); });
    $app.querySelector('[data-h=oil]').onclick = () => { steps = [{ kind: 'oilDict' }]; go(0); };
    const rb = $app.querySelector('[data-h=review]');
    if (rb) rb.onclick = startReview;
  }

  /* ---------- Тест на уровень (ТЗ п. 5) ---------- */
  let P = null;          // содержимое теста
  let pRun = null;       // текущая попытка: ответы, серия ошибок

  function startPlacement() {
    pRun = { answers: [], wrongStreak: 0, stopped: false };
    steps = [{ kind: 'pIntro' }];
    P.questions.forEach((q, i) => steps.push({
      kind: 'task', section: 'placement', task: q, n: i + 1, total: P.questions.length,
      onResult: (ok) => {
        pRun.answers.push({ i, ok, level: q.level, skill: q.skill, topic: q.topic });
        pRun.wrongStreak = ok ? 0 : pRun.wrongStreak + 1;
        if (pRun.wrongStreak >= 3) pRun.stopped = true;
        go(pRun.stopped ? steps.length - 1 : idx + 1);
      }
    }));
    steps.push({ kind: 'pResult' });
    go(0);
  }

  function pIntro() {
    const last = store.get('placement', null);
    $app.append(el(`<div>
      <p class="label">🎯</p>
      <h1>${esc(P.title)}</h1>
      <p class="sub">${esc(P.subtitle)}</p>
      <div class="card"><ul class="p-rules">${P.rules.map((r) => `<li>${rich(r)}</li>`).join('')}</ul></div>
      <div class="card p-mix"><div><b>10</b> грамматика</div><div><b>8</b> слова</div><div><b>4</b> чтение</div><div><b>3</b> на слух</div></div>
      ${last ? `<p class="hint">Прошлый результат: ${esc(last.level)} (${esc(new Date(last.at).toLocaleDateString('ru-RU'))}). Тест полезно повторять раз в месяц — видно рост.</p>` : ''}
    </div>`));
    $app.append(actions([btn(T.back, goHome, 'btn ghost'), btn('Начать тест', next)]));
  }

  // Уровень: проходим уровни по порядку; уровень засчитан, если верно ≥ 60% его вопросов.
  function placementLevel(answers) {
    const order = ['A1', 'A2', 'B1'];
    const total = Object.fromEntries(order.map((l) => [l, P.questions.filter((q) => q.level === l).length]));
    const right = Object.fromEntries(order.map((l) => [l, answers.filter((a) => a.level === l && a.ok).length]));
    let level = 'A0';
    for (const l of order) {
      if (right[l] / total[l] >= P.passRatio) level = l; else break;
    }
    return { level, total, right };
  }

  function pResult() {
    const { level, total, right } = placementLevel(pRun.answers);
    const info = P.levels[level];
    const weak = [...new Set(pRun.answers.filter((a) => !a.ok).map((a) => a.topic))];
    const skills = { grammar: 'Грамматика', vocab: 'Слова', reading: 'Чтение', listening: 'На слух' };
    const bySkill = Object.keys(skills).map((k) => {
      const all = P.questions.filter((q) => q.skill === k).length;
      const ok = pRun.answers.filter((a) => a.skill === k && a.ok).length;
      return `<div class="p-skill"><span>${skills[k]}</span><span class="p-bar"><i style="width:${Math.round((ok / all) * 100)}%"></i></span><b>${ok}/${all}</b></div>`;
    }).join('');
    const record = { level, at: new Date().toISOString(), answered: pRun.answers.length, correct: pRun.answers.filter((a) => a.ok).length, weak };
    store.set('placement', record);
    const hist = store.get('placementHistory', []); hist.push(record); store.set('placementHistory', hist.slice(-12));
    $app.append(el(`<div class="result">
      <p class="label">Результат теста</p>
      <div class="big">${esc(level)}</div>
      <h2>${esc(info.title)}</h2>
      <p class="sub">${esc(info.advice)}</p>
      ${pRun.stopped ? `<p class="hint">Тест закончился раньше: три ошибки подряд. Значит, дальше пока сложно — это и есть ваш уровень.</p>` : ''}
    </div>`));
    $app.append(el(`<div class="card p-levels">${['A1', 'A2', 'B1'].map((l) => `<div><b>${l}</b> верно ${right[l]} из ${total[l]}</div>`).join('')}</div>`));
    $app.append(el(`<div class="card">${bySkill}</div>`));
    $app.append(progressCard());
    if (weak.length) $app.append(el(`<div class="card"><div style="font-weight:800;margin-bottom:6px">Что подтянуть</div><ul class="p-rules">${weak.map((w) => `<li>${rich(w)}</li>`).join('')}</ul></div>`));
    $app.append(actions([btn('На главную', goHome, 'btn ghost'), btn('Начать урок 1', startLesson)]));
  }

  /* ---------- старт ---------- */
  async function init() {
    try {
      // сборка в один файл (tools/build.py) кладёт данные прямо в страницу
      const inline = window.__BBB_DATA;
      const [t, p, c] = inline ? [inline.i18n, inline.placement, inline.course] : await Promise.all([
        fetch(`i18n/${LANG}.json`).then((r) => r.json()),
        fetch('content/placement/test.json').then((r) => r.json()),
        fetch('content/course.json').then((r) => r.json())
      ]);
      T = t; P = p; C = c;
      ORDER = C.levels.flatMap((lv) => lv.ready);
      const ls = inline ? ORDER.map((id) => inline.lessons[id])
        : await Promise.all(ORDER.map((id) => fetch(`content/lessons/${id}.json`).then((r) => r.json())));
      ls.forEach((l) => { LESSONS[l.id] = l; Object.entries(l.glossary).forEach(([k, v]) => { if (!GLOSS[k]) GLOSS[k] = v; }); });
      L = LESSONS[ORDER[0]];
    } catch (e) {
      $app.innerHTML = '<p>Не удалось загрузить урок. Откройте приложение через локальный сервер.</p>';
      return;
    }
    tts.load();
    await tts.loadClips(ORDER);
    initNotes(); // не ждём: урок открывается сразу, замечания подключатся следом
    // офлайн-режим: на сайте (https) приложение сохраняет свои файлы на телефоне
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      // скачана новая версия: перезагружаемся сразу на главном экране, а посреди урока — при выходе на главную
      const hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController) return;
        if (steps[idx] && steps[idx].kind === 'home') location.reload(); else { updateReady = true; toast(T.updateReady); }
      });
      navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready)
        .then(() => { offlineReady = true; const n = document.querySelector('.offline-chip'); if (n) n.hidden = false; })
        .catch(() => { /* без офлайна приложение тоже работает */ });
    }
    updateDictCount();
    document.querySelector('.brand').onclick = goHome;
    goHome();
  }
  init();
})();
