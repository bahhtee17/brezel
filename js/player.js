// Проигрыватель урока: шаги (вступление, сценка, новые слова, упражнения, босс, итог),
// проверка ответов, комбо, опыт, интервальное повторение и тетрадь ошибок.
import { tx, isNative } from './i18n.js';
import { h, esc, icon, soundBtn, deWord, pick, toast } from './ui.js';
import { mascotSVG, setMood } from './mascot.js';
import { art, scene as sceneArt, avatar, charName, hasArt } from './art.js';
import { mountExercise } from './exercises.js';
import { say, stop, sfx } from './speech.js';
import { learn, grade, addMistake, mistakeCorrect, mistakeWrong, isLearned } from './srs.js';
import { addXP, currentStreak, setLessonDraft } from './store.js';
import { word as wordById } from './content.js';
import { videoCard } from './video.js';
import { showTeach, showGuess } from './intro.js';
import { playMove, celebrate, closeParty, confetti, preloadMoves } from './moves.js';

let activeCleanup = null;
const PRAISE = [tx('Отлично!'), tx('Супер!'), tx('Так держать!'), 'Wunderbar!', 'Prima!', tx('Верно!'), 'Sehr gut!', 'Klasse!'];
const OOPS = [tx('Почти!'), tx('Не совсем'), tx('Ошибка — не страшно'), tx('Ещё разок')];
// Серия верных ответов подряд -> анимация маскота с конфетти.
const COMBO_MOVE = { 3: 'thumbs', 5: 'cheer', 7: 'dance', 10: 'hero' };
const COMBO_NEXT = { 3: 'cheer', 5: 'dance', 7: 'hero' };
const days = n => `${n} ${n % 10 === 1 && n % 100 !== 11 ? tx('день') : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? tx('дня') : tx('дней')}`;

// opts.onAnswer(step, ok, { hinted, skipped }) — после каждого ответа (для проверок освоения и входного теста).
// opts.allowSkip — кнопка «Не знаю» (входной тест). Подсказки есть везде, кроме экзаменов.
export function runPlayer(opts) {
  const { steps: initial, mode = 'lesson', title = '', onExit, onFinish, onAnswer, allowSkip = false, exam = false } = opts;
  const app = document.getElementById('app');
  app.innerHTML = '';
  stop();

  const { checkpoint, draft } = opts;
  // Случайные задания и повторы сохраняются вместе с порядком. Кнопки итога берём из текущего маршрута.
  const steps = draft ? [...draft.steps, initial.at(-1)] : initial.slice();
  let { idx = 0, done = 0, combo = 0, maxCombo = 0, right = 0, graded = 0, xp = 0 } = draft || {};
  const examResults = {}; // часть -> [score]
  const requeued = new Set(draft?.requeued);
  let ctl = null, canCheck = false, phase = 'answer', hinted = false;

  const bar = h('div', { class: 'progress__bar', style: { width: '0%' } });
  const comboEl = h('div', { class: 'combo' });
  const closeBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': tx('Выйти'), html: icon('close') });
  const head = h('div', { class: 'lesson__head' }, closeBtn, h('div', { class: 'progress' }, bar), comboEl);
  const body = h('div', { class: 'lesson__body' });
  const mainBtn = h('button', { class: 'btn', type: 'button' }, tx('Проверить'));
  const skipBtn = h('button', { class: 'btn btn--link skip-btn', type: 'button' }, tx('Не знаю'));
  const foot = h('div', { class: 'lesson__foot' }, mainBtn, allowSkip ? skipBtn : null);
  const root = h('div', { class: 'lesson' }, head, body, foot);

  const fbTitle = h('div', { class: 'feedback__title' });
  const fbText = h('div', { class: 'feedback__text' });
  const fbMascot = h('div', { html: mascotSVG('idle') });
  const fbBtn = h('button', { class: 'btn btn--ok', type: 'button' }, tx('Дальше'));
  const fbSay = h('span');
  const fbWhy = h('div', { class: 'why' });
  const feedback = h('div', { class: 'feedback', role: 'status' },
    h('div', { class: 'feedback__inner' }, h('div', { class: 'feedback__head' }, fbMascot, fbTitle, h('span', { class: 'spacer' }), fbSay), fbText, fbWhy, fbBtn));
  app.append(root, feedback);

  closeBtn.addEventListener('click', () => {
    if (checkpoint || idx >= steps.length - 1 || confirm(tx('Выйти? Прогресс этого урока не сохранится.'))) { cleanup(); stop(); onExit?.(); }
  });

  const onKey = e => {
    if (e.target.matches('input, textarea') && e.key !== 'Enter') return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = phase === 'feedback' ? fbBtn : mainBtn.isConnected ? mainBtn : foot.querySelector('.btn');
      if (target && !target.disabled) target.click();
    }
    else if (/^[1-9]$/.test(e.key) && phase === 'answer' && ctl?.choose) ctl.choose(Number(e.key) - 1);
  };
  // Новый проигрыватель (например, «Повторить сейчас») снимает обработчики прежнего.
  activeCleanup?.();
  document.addEventListener('keydown', onKey);
  function cleanup() { closeParty(); document.removeEventListener('keydown', onKey); if (activeCleanup === cleanup) activeCleanup = null; }
  activeCleanup = cleanup;
  window.addEventListener('hashchange', cleanup, { once: true });

  function savePosition(position) {
    if (!checkpoint || !position || activeCleanup !== cleanup) return;
    setLessonDraft(checkpoint.key, {
      ...checkpoint, updated: Date.now(), idx: position, done: done + position - idx,
      combo, maxCombo, right, graded, xp, requeued: [...requeued], steps: steps.slice(0, -1)
    });
  }

  function setProgress() {
    const total = steps.filter(s => s.kind !== 'outro' && s.kind !== 'gate').length;
    bar.style.width = `${Math.min(100, (done / Math.max(1, total)) * 100)}%`;
  }

  function setMain(label, { enabled = true, cls = '' } = {}) {
    mainBtn.textContent = label;
    mainBtn.className = `btn ${cls}`;
    mainBtn.disabled = !enabled;
  }

  function next() {
    closeParty();
    feedback.classList.remove('is-open');
    phase = 'answer';
    done++;
    idx++;
    setProgress();
    show();
  }

  function show() {
    if (activeCleanup !== cleanup) return;
    phase = 'answer';
    stop();
    body.innerHTML = '';
    body.scrollTop = 0;
    window.scrollTo(0, 0);
    const s = steps[idx];
    if (!s) return;
    if (s.kind !== 'outro') savePosition(idx);
    // «Шлагбаум» входного теста: если часть не сдана, остальные вопросы пропускаются.
    if (s.kind === 'gate') {
      if (!s.pass(examResults)) {
        const outroAt = steps.findIndex(x => x.kind === 'outro');
        if (outroAt > idx) steps.splice(idx + 1, outroAt - idx - 1);
      }
      idx++;
      setProgress();
      show();
      return;
    }
    foot.style.display = '';
    skipBtn.style.display = s.kind === 'ex' ? '' : 'none';
    ({ intro: showIntro, section: showSection, scene: showScene, teach: s => showTeach(s, introCtx), guess: s => showGuess(s, introCtx), word: showWord, ex: showEx, outro: showOutro })[s.kind](s);
  }

  // ---------- Вступление ----------
  function showIntro(s) {
    body.append(h('div', { class: 'stack stack--lg center', style: { margin: 'auto 0' } },
      h('div', { style: { width: '160px', margin: '0 auto' }, html: mascotSVG('wave') }),
      h('div', { class: 'task-kicker', text: s.kicker || '' }),
      h('h1', { style: { fontSize: '30px' }, text: s.title }),
      s.goal ? h('div', { class: 'task-sub', text: s.goal }) : null,
      s.note ? h('div', { class: 'scene-note', text: s.note }) : null,
      s.video ? videoCard(s.video, tx`Урок «${s.title}»`) : null));
    playMove(body.firstChild.firstChild, 'wave', { then: 'idle' });
    preloadMoves('thumbs', 'trophy');
    setMain(s.button || tx('Начать'));
    mainBtn.onclick = () => { sfx('tap'); next(); };
  }

  function showSection(s) {
    if (s.comic) {
      body.append(h('div', { class: 'stack stack--lg', style: { margin: 'auto 0' } },
        h('div', { class: 'comic comic--cover' },
          h('div', { class: 'comic__panel comic__panel--main' },
            h('div', { class: 'comic__bg', html: s.comic.art ? sceneArt(s.comic.art) : '' }),
            h('div', { class: 'comic__title', text: s.title }),
            h('div', { class: 'comic__badge', text: tx('Комикс') }))),
        s.text ? h('div', { class: 'comic__intro', html: s.text }) : null,
        h('div', { class: 'small muted center', text: tx('Отвечайте героям: выбирайте, слушайте, собирайте, печатайте и говорите.') })));
      setMain(s.button || tx('Начать'), { cls: 'btn--bad' });
      mainBtn.onclick = () => { sfx('tap'); next(); };
      return;
    }
    body.append(h('div', { class: 'stack stack--lg center', style: { margin: 'auto 0' } },
      h('div', { style: { width: '140px', margin: '0 auto' }, html: mascotSVG(s.mood || 'wave') }),
      s.badge ? h('div', {}, h('span', { class: 'part-badge', text: s.badge })) : null,
      h('h2', { style: { fontSize: '26px' }, text: s.title }),
      s.text ? h('div', { class: 'task-sub', html: s.text }) : null));
    setMain(s.button || tx('Дальше'), { cls: s.boss ? 'btn--bad' : '' });
    mainBtn.onclick = () => { sfx('tap'); next(); };
  }

  const introCtx = { body, setMain, mainBtn, next: () => next(), learn: id => learn(id) };

  // ---------- Сценка ----------
  function showScene(s) {
    const sc = s.scene;
    if (sc.art) body.append(h('div', { class: 'scene-art', html: sceneArt(sc.art) }));
    if (sc.setting) body.append(h('div', { class: 'scene-note', text: sc.setting }));
    const chat = h('div', { class: 'chat' });
    body.append(chat, h('div', { class: 'small muted center', text: tx('Нажмите на реплику — перевод и повтор') }));
    const words = (s.highlight || []).filter(Boolean).sort((a, b) => b.length - a.length);
    const mark = text => {
      let out = esc(text);
      words.forEach(w => { out = out.replace(new RegExp(`(^|[^\\wäöüß])(${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?=[^\\wäöüß]|$)`, 'gi'), '$1<span class="hl">$2</span>'); });
      return out;
    };
    let shown = 0;
    const addLine = () => {
      const l = sc.lines[shown];
      const me = l.who === 'you';
      const el = h('div', { class: `line ${me ? 'line--me' : ''}` },
        h('div', { html: avatar(l.who) }),
        h('div', { class: 'line__bubble' },
          h('div', { class: 'line__who', text: charName(l.who) }),
          h('div', { class: 'line__de', html: mark(l.de) }),
          h('div', { class: 'line__ru', text: l.ru })));
      el.addEventListener('click', () => { el.classList.toggle('show-ru'); say(l.de, { who: l.who }); });
      chat.append(el);
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      say(l.de, { who: l.who });
      shown++;
    };
    addLine();
    const update = () => setMain(shown < sc.lines.length ? tx('Дальше') : tx('Продолжить'), { cls: shown < sc.lines.length ? 'btn--sky' : '' });
    update();
    mainBtn.onclick = () => {
      if (shown < sc.lines.length) { addLine(); update(); }
      else next();
    };
  }

  // ---------- Новое слово ----------
  function showWord(s) {
    const w = s.word;
    learn(w.id);
    const card = h('div', { class: 'card word-card' },
      h('div', { html: art(w.img, '', { anim: true }) }),
      h('div', { class: 'word-card__de', html: deWord(w) }),
      w.plural ? h('div', { class: 'small muted', text: tx`мн. ч.: ${w.plural}` }) : null,
      h('div', { class: 'word-card__ru', text: w.ru }),
      h('div', { class: 'listen-box' }, soundBtn(() => say(w.art ? `${w.art} ${w.de}` : w.de)), soundBtn(() => say(w.art ? `${w.art} ${w.de}` : w.de, { slow: true }), { slow: true })),
      w.note ? h('div', {}, h('span', { class: 'word-card__note', text: w.note })) : null,
      w.ex ? h('div', { class: 'word-card__ex' },
        h('div', { class: 'ex-item', style: { justifyContent: 'center' } }, soundBtn(() => say(w.ex.de), { mini: true }), h('div', { style: { textAlign: 'left' } }, h('div', { class: 'de', text: w.ex.de }), h('div', { class: 'small muted', text: w.ex.ru })))) : null);
    body.append(h('div', { class: 'task-kicker center', text: tx`Новое слово · ${s.i + 1} из ${s.n}` }), card,
      h('div', { class: 'dots' }, Array.from({ length: s.n }, (_, k) => h('i', { class: k === s.i ? 'on' : '' }))));
    setTimeout(() => say(w.art ? `${w.art} ${w.de}` : w.de), 300);
    setMain(s.i + 1 < s.n ? tx('Дальше') : tx('К заданиям'));
    mainBtn.onclick = () => next();
  }

  // ---------- Упражнение ----------
  function showEx(s) {
    const ex = s.ex;
    const tagText = s.label || { warmup: tx('Разминка · повторение'), review: tx('Повторение'), boss: tx('Мини-босс') }[s.tag];
    if (tagText && ex.type !== 'info') body.append(h('div', { class: `task-kicker ${s.tag === 'boss' ? 'task-kicker--boss' : 'task-kicker--review'}`, html: `${s.tag === 'boss' ? icon('boss').replace('<svg', '<svg style="width:16px;height:16px;display:inline;vertical-align:-2px"') : ''} ${tagText}` }));
    if (s.retry) body.append(h('div', { class: 'task-kicker task-kicker--review', text: tx('Ещё раз: здесь была ошибка') }));
    const host = h('div', { class: 'stack stack--lg' });
    body.append(host);
    canCheck = false;
    const api = {
      ready: v => { canCheck = v; if (phase === 'answer') mainBtn.disabled = !v; },
      complete: res => finishEx(s, res),
      autoCheck: () => { if (phase === 'answer' && canCheck) mainBtn.click(); }
    };
    hinted = false;
    ctl = mountExercise(ex.boss ? ex : { ...ex, boss: s.tag === 'boss' }, host, api);
    if (ctl.selfComplete) { foot.style.display = 'none'; return; }
    if (ctl.info) { setMain(tx('Понятно')); mainBtn.onclick = () => next(); skipBtn.style.display = 'none'; return; }
    // Подсказка, как в Khan Academy: помогает, но ответ с ней засчитывается только наполовину и без опыта.
    if (ctl.hint && !exam) {
      const hintBtn = h('button', { class: 'hint-btn', type: 'button', html: tx`${icon('bulb')}<span>Подсказка</span>` });
      hintBtn.addEventListener('click', () => {
        if (phase !== 'answer' || hinted) return;
        const r = ctl.hint();
        if (r === false) { hintBtn.disabled = true; hintBtn.lastChild.textContent = tx('Подсказки нет'); return; }
        hinted = true;
        hintBtn.disabled = true;
        hintBtn.lastChild.textContent = tx('Подсказка взята');
        if (typeof r === 'string') host.append(h('div', { class: 'hint-note', html: r }));
      });
      host.append(h('div', { class: 'hint-row' }, hintBtn));
    }
    setMain(exam ? tx('Ответить') : tx('Проверить'), { enabled: canCheck });
    mainBtn.onclick = () => {
      if (!canCheck) return;
      finishEx(s, ctl.check());
    };
    skipBtn.onclick = () => { if (phase === 'answer') finishEx(s, { ok: false, skipped: true }); };
  }

  function finishEx(s, res) {
    if (phase !== 'answer' || steps[idx] !== s || activeCleanup !== cleanup) return;
    const ex = s.ex;
    phase = 'feedback';
    const ok = !!res.ok;
    const score = typeof res.score === 'number' ? res.score : ok ? 1 : 0;

    // Память слов и тетрадь ошибок.
    (mode === 'placement' ? [] : ex.words || []).forEach(id => {
      if (!isLearned(id)) return;
      grade(id, ok, !!ex.auto);
      if (ok) mistakeCorrect('word', id);
    });
    if (s.mistakeKey) {
      if (ok) { if (mistakeCorrect(s.mistakeKey.kind, s.mistakeKey.ref)) toast(tx('Ошибка исправлена навсегда — убрана из тетради!')); }
      else mistakeWrong(s.mistakeKey.kind, s.mistakeKey.ref);
    } else if (!ok && !ex.auto && ex.type !== 'pairs' && ex.type !== 'speakCard' && mode !== 'placement') {
      addMistake('ex', s.key || `${opts.lessonId || mode}:${idx}`, ex);
    }
    onAnswer?.(s, ok && !hinted, { hinted, skipped: !!res.skipped });

    if (exam) {
      (examResults[s.part] = examResults[s.part] || []).push(score);
      done++; idx++; setProgress();
      mainBtn.disabled = true;
      setTimeout(show, 120);
      return;
    }

    graded++;
    if (ok && hinted) {
      // С подсказкой: половина балла точности, без опыта и без комбо.
      right += 0.5;
      sfx('ok');
    } else if (ok) {
      right++;
      combo++;
      maxCombo = Math.max(maxCombo, combo);
      xp += s.tag === 'boss' ? 2 : 1;
      if (combo >= 3) xp += 1;
      if (res.bonus) xp += res.bonus;
      sfx(COMBO_MOVE[combo] ? 'combo' : 'ok');
      if (COMBO_MOVE[combo]) celebrate(COMBO_MOVE[combo], { text: tx`Комбо ×${combo}!`, count: 50 + combo * 8 });
      if (COMBO_NEXT[combo]) preloadMoves(COMBO_NEXT[combo]);
    } else {
      combo = 0;
      sfx('bad');
      // Ошибочное задание вернётся в конце урока (кроме «пар» и экзамена).
      const key = s.key || idx;
      if (!s.retry && !requeued.has(key) && ex.type !== 'pairs' && ex.type !== 'speakCard') {
        requeued.add(key);
        const outroAt = steps.findIndex(x => x.kind === 'outro');
        steps.splice(outroAt >= 0 ? outroAt : steps.length, 0, { ...s, retry: true, key });
      }
    }
    savePosition(idx + 1);
    comboEl.textContent = combo >= 3 ? tx`Комбо ×${combo}` : '';
    comboEl.classList.toggle('is-on', combo >= 3);
    if (combo >= 3) { comboEl.classList.remove('is-pop'); void comboEl.offsetWidth; comboEl.classList.add('is-pop'); }

    feedback.classList.toggle('feedback--bad', !ok);
    fbTitle.textContent = ok ? (res.bonus ? tx`${pick(PRAISE)} +${res.bonus} бонус` : pick(PRAISE)) : pick(OOPS);
    const parts = [];
    if (!ok && res.correct) parts.push(tx`Правильно: <b>${esc(res.correct)}</b>`);
    if (res.note) parts.push(esc(res.note));
    if (ok && hinted) parts.push(tx('С подсказкой: засчитано наполовину, без опыта.'));
    else if (ok && combo >= 3) parts.push(tx`Комбо ×${combo}: +1 опыт за ответ`);
    fbText.innerHTML = parts.join('<br>') || (ok ? tx('Так держать!') : '');
    renderWhy(s, res, ok);
    fbSay.innerHTML = '';
    if (res.sayAfter || (ok ? null : res.correct)) {
      const t = res.sayAfter || res.correct;
      if (!isNative(t)) fbSay.append(soundBtn(() => say(t), { mini: true }));
    }
    fbBtn.className = `btn ${ok ? 'btn--ok' : 'btn--bad'}`;
    fbBtn.textContent = ok ? tx('Дальше') : tx('Понятно');
    feedback.classList.add('is-open');
    fbMascot._move = null;
    fbMascot.classList.remove('move-host');
    fbMascot.innerHTML = mascotSVG('idle');
    setMood(fbMascot, ok ? 'happy' : 'sad', null);
    if (!ok) playMove(fbMascot, pick(['comfort', 'think']));
    foot.style.visibility = 'hidden';
    if (ok && res.sayAfter && ex.type !== 'speak' && !res.selfSay) setTimeout(() => say(res.sayAfter), 150);
    fbBtn.onclick = () => { foot.style.visibility = ''; next(); };
    setTimeout(() => fbBtn.focus({ preventScroll: true }), 50);
  }

  // «Почему так»: объяснение ошибки — разбор из задания, значения слов и правило урока.
  function renderWhy(s, res, ok) {
    fbWhy.innerHTML = '';
    if (ok) return;
    const ex = s.ex;
    const box = [];
    if (res.why) box.push(h('div', { class: 'why__main', html: res.why }));
    if (ex.explain && ex.explain !== res.note) box.push(h('div', { class: 'why__main', text: ex.explain }));
    const ws = (ex.words || []).map(wordById).filter(Boolean).slice(0, 2);
    ws.forEach(w => box.push(h('div', { class: 'why__word' },
      h('div', { class: 'why__pic', html: art(w.img) }),
      h('div', { class: 'why__wt' }, h('div', { class: 'de', html: deWord(w) }), h('div', { class: 'small muted', text: w.note ? `${w.ru} · ${w.note}` : w.ru })))));
    if (s.rule) {
      box.push(h('button', { class: 'why__rule-btn', type: 'button', html: tx`${icon('grammar')}<span>Правило: ${esc(s.rule.title)}</span>`, onclick: () => openRule(s.rule) }));
    }
    if (!box.length) return;
    fbWhy.append(h('div', { class: 'why__title', text: tx('Почему так') }), ...box);
  }

  // Правило урока поверх задания — без выхода из урока.
  function openRule(info) {
    const host = h('div', { class: 'stack' });
    const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-label': info.title || tx('Правило') },
      h('div', { class: 'sheet__card' },
        h('div', { class: 'sheet__bar' }, h('button', { class: 'icon-btn sheet__close', type: 'button', 'aria-label': tx('Закрыть'), html: icon('close') })),
        host));
    mountExercise({ ...info, kicker: tx('Правило урока') }, host, { ready() {}, complete() {} });
    sheet.addEventListener('click', e => { if (e.target === sheet || e.target.closest('.sheet__close')) sheet.remove(); });
    document.body.append(sheet);
  }

  // ---------- Итог ----------
  function showOutro(s) {
    document.querySelector('.sheet')?.remove();
    feedback.classList.remove('is-open');
    bar.style.width = '100%';
    let summary;
    if (s.render) {
      // Свой итоговый экран (входной тест): получает ответы по частям.
      summary = s.render(body, { examResults });
      onFinish?.(summary);
    } else if (exam) {
      summary = buildExamResult(s);
      onFinish?.(summary);
    } else {
      const acc = graded ? Math.round((right / graded) * 100) : 100;
      const bonus = s.bonusXP || 0;
      const total = xp + bonus;
      const streakWas = currentStreak();
      addXP(total);
      const streakNow = currentStreak();
      sfx('done');
      summary = { xp: total, acc, maxCombo };
      // Результат сохраняется сразу, даже если ученик закроет приложение на этом экране.
      const fin = onFinish?.(summary);
      if (checkpoint) setLessonDraft(checkpoint.key, null);
      const title = typeof s.title === 'function' ? s.title(summary) : s.title;
      const hero = h('div', { html: mascotSVG('happy') });
      const flame = total && streakNow > streakWas ? h('div', { class: 'streak-card' },
        h('div', { class: 'streak-card__m', html: mascotSVG('happy') }),
        h('div', {}, h('div', { class: 'streak-card__n', text: tx`Серия: ${days(streakNow)}` }),
          h('div', { class: 'small muted', text: streakNow > 1 ? tx('Вы занимаетесь каждый день — так и учат язык') : tx('Заходите завтра — серия вырастет') }))) : null;
      body.append(h('div', { class: 'stack stack--lg result', style: { margin: 'auto 0' } },
        hero,
        h('h1', { style: { fontSize: '28px' }, text: title || tx('Готово!') }),
        s.sub ? h('div', { class: 'task-sub', text: s.sub }) : null,
        h('div', { class: 'stats' },
          h('div', { class: 'stat stat--xp' }, h('div', { class: 'stat__k', text: tx('Опыт') }), h('div', { class: 'stat__v', text: `+${total}` })),
          h('div', { class: 'stat stat--acc' }, h('div', { class: 'stat__k', text: tx('Точность') }), h('div', { class: 'stat__v', text: `${acc}%` })),
          h('div', { class: 'stat stat--combo' }, h('div', { class: 'stat__k', text: tx('Комбо') }), h('div', { class: 'stat__v', text: `×${maxCombo}` }))),
        flame,
        s.extra ? s.extra(summary, fin) : null,
        s.teaser ? h('div', { class: 'teaser', html: tx`<b>Что дальше?</b> ${esc(s.teaser)}` }) : null));
      setTimeout(() => setMood(body, 'happy', 'idle', 2000), 50);
      playMove(hero, acc >= 60 ? 'trophy' : 'comfort');
      if (flame) playMove(flame.firstChild, 'flame');
      if (acc >= 60) confetti({ count: 110 });
    }
    foot.style.visibility = '';
    if (s.nextLabel && s.onNext) {
      foot.innerHTML = '';
      const nextB = h('button', { class: 'btn btn--ok', type: 'button' }, s.nextLabel);
      const homeB = h('button', { class: 'btn btn--ghost', type: 'button' }, s.homeLabel || tx('На карту'));
      foot.append(h('div', { class: 'stack' }, nextB, homeB));
      nextB.onclick = () => { cleanup(); s.onNext(); };
      homeB.onclick = () => { cleanup(); onExit?.(); };
    } else {
      setMain(tx('Продолжить'), { cls: 'btn--ok' });
      mainBtn.onclick = () => { cleanup(); onExit?.(); };
    }
  }

  function buildExamResult(s) {
    const parts = s.parts || [];
    let total = 0;
    const rows = parts.map(p => {
      const arr = examResults[p.id] || [];
      const pts = arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * (p.max || 25)) : 0;
      total += pts;
      return { ...p, pts };
    });
    const max = parts.reduce((a, p) => a + (p.max || 25), 0) || 100;
    const scaled = Math.round((total / max) * 100);
    const passed = scaled >= 60;
    addXP(passed ? 30 : 10);
    sfx(passed ? 'done' : 'bad');
    const hero = h('div', { html: mascotSVG(passed ? 'happy' : 'sad') });
    playMove(hero, passed ? 'grad' : 'comfort');
    if (passed) confetti({ count: 140 });
    body.append(h('div', { class: 'stack stack--lg result', style: { margin: 'auto 0' } },
      hero,
      h('h1', { style: { fontSize: '28px' }, text: passed ? tx('Тест сдан!') : tx('Пока не сдан') }),
      h('div', { class: 'task-sub', text: tx`${scaled} из 100 баллов. Для сдачи нужно 60 — как на экзамене Goethe.` }),
      h('div', { class: 'score-bars card' }, rows.map(r => h('div', {},
        h('div', { class: 'score-bar__top' }, h('span', { text: r.title }), h('span', { text: `${r.pts} / ${r.max || 25}` })),
        h('div', { class: 'score-bar__track' }, h('div', { class: 'score-bar__fill', style: { width: `${(r.pts / (r.max || 25)) * 100}%`, background: r.pts / (r.max || 25) >= 0.6 ? 'var(--ok)' : 'var(--bad)' } }))))),
      h('div', { class: 'teaser', html: passed ? tx('<b>Отлично!</b> Тема закрыта. Ошибки из теста можно повторить в разделе «Ошибки».') : tx('<b>Совет:</b> повторите уроки темы и слова в разделе «Слова», потом попробуйте ещё раз.') })));
    return { score: scaled, passed, rows };
  }

  setProgress();
  show();
}

// ---------- Сборка шагов урока ----------
// Варианты для «Угадай заранее»: само слово и 2 картинки — сначала из новых слов урока, потом из темы.
function guessOptions(w, lessonWords, topicWords) {
  const mix = a => a.map(x => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map(p => p[1]);
  const ok = x => x.id !== w.id && hasArt(x.img) && x.img !== w.img && x.ru !== w.ru;
  const pool = [...mix(lessonWords.filter(ok)), ...mix(topicWords.filter(x => ok(x) && !lessonWords.includes(x)))];
  const out = [];
  for (const x of pool) { if (out.length < 2 && !out.some(o => o.img === x.img)) out.push(x); }
  return mix([w, ...out]);
}

// «Доска» как правило урока: его можно открыть из объяснения ошибки.
function teachRule(t) {
  return { type: 'info', title: t.title || tx('Правило'), paras: [t.text], table: { rows: t.rows.map(r => [r.de, r.ru]), say: true } };
}

export function lessonSteps(lesson, topic, { warmup = [], interleave = [], genNew, nextLesson } = {}) {
  const wordsById = Object.fromEntries(topic.words.map(w => [w.id, w]));
  const newWords = (lesson.newWords || []).map(id => wordsById[id]).filter(Boolean);
  const steps = [];
  steps.push({
    kind: 'intro', kicker: tx`Тема ${topic.meta.n} · Урок ${lesson.index + 1}`, title: lesson.title, goal: lesson.goal, video: lesson.video,
    note: warmup.length ? tx`Сначала разминка: ${warmup.length} ${warmup.length === 1 ? tx('слово') : tx('слова')} из прошлых уроков.` : (lesson.index === 0 ? tx('Это ваш первый урок. Разминки пока нет — сразу к делу!') : '')
  });
  warmup.forEach((ex, i) => steps.push({ kind: 'ex', ex, tag: 'warmup', key: `w${i}` }));
  // Знакомство со словами: «Доска» (lesson.teach) для грамматики, затем «Угадай заранее» для остальных слов.
  const teach = lesson.teach;
  if (teach) steps.push({ kind: 'teach', teach });
  const covered = new Set((teach?.rows || []).map(r => r.word).filter(Boolean));
  const rest = newWords.filter(w => !covered.has(w.id));
  rest.forEach((w, i) => steps.push({ kind: 'guess', word: w, options: guessOptions(w, newWords, topic.words), i, n: rest.length }));

  // Упражнения: сначала автоузнавание новых слов, затем авторские задания; старые слова вкраплены (чередование).
  const auto = genNew ? genNew(newWords) : [];
  const all = (lesson.exercises || []).map((ex, i) => ({ ex, key: `${lesson.id}:${i}` }));
  // Объяснение грамматики в начале урока идёт сразу после новых слов, до тренировки.
  let lead = 0;
  while (lead < all.length && all[lead].ex.type === 'info') lead++;
  const authored = all.slice(lead);
  const mixed = all.slice(0, lead);
  auto.forEach((ex, i) => mixed.push({ ex, key: `${lesson.id}:a${i}` }));
  authored.forEach((x, i) => {
    mixed.push(x);
    if (i === 1 && interleave[0]) mixed.push({ ex: interleave[0], key: `${lesson.id}:i0`, tag: 'review' });
    if (i === 3 && interleave[1]) mixed.push({ ex: interleave[1], key: `${lesson.id}:i1`, tag: 'review' });
  });
  // Правило урока (первое объяснение грамматики) можно открыть из объяснения ошибки.
  const ruleInfo = (lesson.exercises || []).find(e => e.type === 'info') || (teach ? teachRule(teach) : null);
  mixed.forEach(x => steps.push({ kind: 'ex', ex: x.ex, key: x.key, tag: x.tag, rule: x.ex.type === 'info' || x.tag === 'review' ? null : ruleInfo }));

  if (lesson.boss && lesson.boss.turns?.length && lesson.boss.comic) {
    // Комикс-ролевая игра: обложка, затем кадры; фон кадров — сцена урока.
    const b = lesson.boss, n = b.turns.length;
    const comic = { art: b.comic.art || lesson.scene?.art };
    steps.push({ kind: 'section', boss: true, comic, title: b.title || tx('Комикс'), text: esc(b.intro || ''), button: tx('Поехали!') });
    b.turns.forEach((t, i) => steps.push({ kind: 'ex', ex: { type: 'comic', ...t, art: t.art || comic.art, boss: true }, tag: 'boss', label: tx`Комикс · кадр ${i + 1} из ${n}`, key: `${lesson.id}:b${i}` }));
  } else if (lesson.boss && lesson.boss.turns?.length) {
    steps.push({ kind: 'section', boss: true, mood: 'wave', badge: tx('Мини-босс'), title: lesson.boss.title || tx('Мини-босс'), text: esc(lesson.boss.intro || ''), button: tx('В бой!') });
    lesson.boss.turns.forEach((t, i) => steps.push({ kind: 'ex', ex: { ...t, boss: true }, tag: 'boss', key: `${lesson.id}:b${i}` }));
  }
  steps.push({
    kind: 'outro', title: tx('Урок пройден!'), sub: lesson.title, teaser: lesson.teaser, bonusXP: 10,
    nextLabel: nextLesson ? tx('Следующий урок') : null, onNext: nextLesson || null
  });
  return steps;
}
