(() => {
  'use strict';

  const STORAGE_KEYS = {
    history: 'manabi_drill_history_v1',
    progress: 'manabi_drill_progress_v1',
    settings: 'manabi_drill_settings_v1',
  };

  // Application State
  const state = {
    manifest: null,
    setsById: {},
    activeTab: 'home',
    selectedCategory: 'all',
    studySetId: null,
    studyMaskEnabled: true,
    studyFilter: 'all',
    studyRevealedIds: new Set(),
    launch: {
      setId: null,
      mode: 'input',     // 'input' | 'choice'
      scope: 'all',      // 'all' | '10' | 'weak'
      order: 'random',   // 'random' | 'sequential'
    },
    quiz: null,
    lastResult: null,
    selectedHistoryRecord: null,
    history: [],
    progress: {}, // { [questionId]: { attempts, correct, wrong, lastWrong, streak, setId } }
    settings: {
      webhookUrl: '',
      learnerName: '',
    },
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }

  function escapeHTML(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeReading(raw) {
    return String(raw ?? '')
      .trim()
      .replace(/[\s　]+/g, '')
      // Convert Katakana (ァ-ヶ) to Hiragana (ぁ-ゖ)
      .replace(/[\u30A1-\u30F6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
  }

  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function formatDateTime(iso) {
    const d = new Date(iso);
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${m}/${day} ${hh}:${mm}`;
  }

  function formatShortDate(iso) {
    const d = new Date(iso);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  let toastTimer = null;
  function showToast(message) {
    const el = $('toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2400);
  }

  function getQuestionStatus(qId) {
    const p = state.progress[qId];
    if (!p || p.attempts === 0) return 'unseen';
    if (p.lastWrong) return 'weak';
    if (p.correct >= 1) return 'mastered';
    return 'unseen';
  }

  function getSetStats(setId) {
    const setData = state.setsById[setId];
    if (!setData) return { total: 0, mastered: 0, weak: 0, bestScore: null };
    let mastered = 0;
    let weak = 0;
    for (const q of setData.questions) {
      const st = getQuestionStatus(q.id);
      if (st === 'mastered') mastered += 1;
      if (st === 'weak') weak += 1;
    }
    const setHistory = state.history.filter((h) => h.setId === setId);
    const bestScore = setHistory.length ? Math.max(...setHistory.map((h) => h.score)) : null;
    return { total: setData.questions.length, mastered, weak, bestScore };
  }

  function getAllQuestions() {
    const all = [];
    for (const meta of state.manifest.sets) {
      const setData = state.setsById[meta.id];
      if (!setData) continue;
      for (const q of setData.questions) {
        all.push({ ...q, setId: meta.id, setTitle: setData.title });
      }
    }
    return all;
  }

  function getWeakQuestions(setId = null) {
    const pool = setId
      ? (state.setsById[setId]?.questions || []).map((q) => ({ ...q, setId, setTitle: state.setsById[setId].title }))
      : getAllQuestions();
    return pool.filter((q) => getQuestionStatus(q.id) === 'weak');
  }

  function buildSentenceHTML(q, targetClass = 'target-kanji') {
    return `${escapeHTML(q.promptBefore)}<span class="${targetClass}">${escapeHTML(q.target)}</span>${escapeHTML(q.promptAfter)}`;
  }

  function buildPlainSentence(q) {
    return `${q.promptBefore}${q.target}${q.promptAfter}`;
  }

  // Navigation
  function showView(viewName) {
    const views = ['home', 'study', 'history', 'quiz', 'result'];
    for (const v of views) {
      const el = $(`view-${v}`);
      const active = v === viewName;
      el.hidden = !active;
      el.classList.toggle('is-active', active);
    }

    const isQuiz = viewName === 'quiz';
    document.body.classList.toggle('is-quiz-active', isQuiz);

    if (viewName === 'home' || viewName === 'study' || viewName === 'history') {
      state.activeTab = viewName;
      document.querySelectorAll('.nav-item').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.nav === viewName);
      });
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function renderHeader() {
    $('header-attempts').textContent = `${state.history.length}回`;
  }

  // HOME VIEW
  function renderHome() {
    renderHeader();

    const chipsEl = $('category-chips');
    const categories = state.manifest.categories;
    const chipItems = [{ id: 'all', name: 'すべて' }, ...categories];
    chipsEl.innerHTML = chipItems
      .map(
        (c) => `
        <button type="button" class="chip ${state.selectedCategory === c.id ? 'is-active' : ''}" data-cat="${escapeHTML(c.id)}">
          ${escapeHTML(c.name)}
        </button>`
      )
      .join('');

    chipsEl.querySelectorAll('.chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedCategory = btn.dataset.cat;
        renderHome();
      });
    });

    const filteredSets = state.manifest.sets.filter(
      (s) => state.selectedCategory === 'all' || s.categoryId === state.selectedCategory
    );

    const listEl = $('set-list');
    listEl.innerHTML = filteredSets
      .map((meta) => {
        const cat = categories.find((c) => c.id === meta.categoryId);
        const stats = getSetStats(meta.id);
        const pct = stats.total ? Math.round((stats.mastered / stats.total) * 100) : 0;
        return `
          <article class="set-card">
            <div class="set-card-top">
              <span class="cat-badge" style="color:${escapeHTML(cat?.accent || '#C84B31')};background:${escapeHTML(cat?.accentSoft || '#FDF1EE')}">
                ${escapeHTML(cat ? `${cat.subject}・${cat.name}` : meta.categoryId)}
              </span>
              ${
                stats.bestScore !== null
                  ? `<span class="best-score-badge">最高 ${stats.bestScore}点</span>`
                  : ''
              }
            </div>
            <h3 class="set-title">${escapeHTML(meta.title)}</h3>
            <p class="set-subtitle">${escapeHTML(meta.subtitle)}</p>

            <div class="set-progress-block">
              <div class="set-progress-labels">
                <span>習得済み ${stats.mastered} / ${stats.total}問</span>
                <span>${stats.weak > 0 ? `要復習 ${stats.weak}問` : `${pct}%`}</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill" style="width:${pct}%"></div>
              </div>
            </div>

            <div class="set-card-actions">
              <button type="button" class="btn btn-primary" data-launch-set="${escapeHTML(meta.id)}">テストを始める</button>
              <button type="button" class="btn btn-secondary" data-study-set="${escapeHTML(meta.id)}">暗記帳</button>
            </div>
          </article>
        `;
      })
      .join('');

    listEl.querySelectorAll('[data-launch-set]').forEach((btn) => {
      btn.addEventListener('click', () => openLaunchModal(btn.dataset.launchSet));
    });
    listEl.querySelectorAll('[data-study-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.studySetId = btn.dataset.studySet;
        renderStudy();
        showView('study');
      });
    });

    const weakAll = getWeakQuestions();
    const weakBanner = $('weak-banner');
    if (weakAll.length > 0) {
      $('weak-banner-count').textContent = String(weakAll.length);
      weakBanner.hidden = false;
    } else {
      weakBanner.hidden = true;
    }
  }

  // LAUNCH MODAL
  function openLaunchModal(setId) {
    const setData = state.setsById[setId];
    if (!setData) return;

    const stats = getSetStats(setId);
    state.launch.setId = setId;
    if (state.launch.scope === 'weak' && stats.weak === 0) {
      state.launch.scope = 'all';
    }

    $('launch-modal-sub').textContent = setData.subtitle;
    $('launch-modal-title').textContent = setData.title;

    const allBtn = document.querySelector('[data-opt-scope="all"]');
    allBtn.textContent = `全問（${setData.questions.length}問）`;

    const weakBtn = $('opt-scope-weak');
    weakBtn.textContent = `苦手だけ（${stats.weak}問）`;
    weakBtn.disabled = stats.weak === 0;

    syncLaunchModalUI();
    $('launch-modal').hidden = false;
  }

  function closeLaunchModal() {
    $('launch-modal').hidden = true;
  }

  function syncLaunchModalUI() {
    document.querySelectorAll('[data-opt-mode]').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.optMode === state.launch.mode);
    });
    document.querySelectorAll('[data-opt-scope]').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.optScope === state.launch.scope);
    });
    document.querySelectorAll('[data-opt-order]').forEach((btn) => {
      btn.classList.toggle('is-selected', btn.dataset.optOrder === state.launch.order);
    });
  }

  // QUIZ ENGINE
  function startQuiz({ setId, title, instruction, questions, mode, scopeLabel }) {
    if (!questions.length) {
      showToast('出題できる問題がありません');
      return;
    }

    state.quiz = {
      setId,
      title,
      instruction: instruction || '色つきの部分の読み方を答えよう',
      mode,
      scopeLabel,
      questions,
      index: 0,
      correctCount: 0,
      answered: false,
      results: [], // { question, userAnswer, isCorrect }
      startedAt: new Date().toISOString(),
    };

    closeLaunchModal();
    showView('quiz');
    renderQuizQuestion();
  }

  function startConfiguredQuiz() {
    const setData = state.setsById[state.launch.setId];
    if (!setData) return;

    let pool = setData.questions.map((q) => ({ ...q, setId: setData.id }));
    let scopeLabel = `全${pool.length}問`;

    if (state.launch.scope === 'weak') {
      pool = pool.filter((q) => getQuestionStatus(q.id) === 'weak');
      scopeLabel = `苦手復習 ${pool.length}問`;
    } else if (state.launch.scope === '10') {
      pool = shuffle(pool).slice(0, Math.min(10, pool.length));
      scopeLabel = `ランダム${pool.length}問`;
    }

    if (state.launch.order === 'random') {
      pool = shuffle(pool);
    } else {
      pool.sort((a, b) => (a.number || 0) - (b.number || 0));
    }

    startQuiz({
      setId: setData.id,
      title: setData.title,
      instruction: setData.instruction,
      questions: pool,
      mode: state.launch.mode,
      scopeLabel,
    });
  }

  function startWeakPractice(setId = null) {
    const weakList = shuffle(getWeakQuestions(setId));
    if (!weakList.length) {
      showToast('現在、苦手な問題はありません！');
      return;
    }
    const title = setId && state.setsById[setId]
      ? `${state.setsById[setId].title}（苦手復習）`
      : '苦手問題まとめ復習';
    startQuiz({
      setId: setId || weakList[0].setId,
      title,
      instruction: '間違えた問題の読み方をもう一度確認しよう',
      questions: weakList,
      mode: state.launch.mode || 'input',
      scopeLabel: `苦手復習 ${weakList.length}問`,
    });
  }

  function renderQuizQuestion() {
    const qz = state.quiz;
    const q = qz.questions[qz.index];
    qz.answered = false;

    const total = qz.questions.length;
    const currentNum = qz.index + 1;

    $('quiz-set-label').textContent = qz.title;
    $('quiz-counter').textContent = `${currentNum} / ${total}`;
    $('quiz-progress-bar').style.width = `${(currentNum / total) * 100}%`;
    $('quiz-live-score').textContent = `${qz.correctCount}問正解`;

    $('quiz-q-badge').textContent = `プリント No.${q.number}`;
    $('quiz-mode-pill').textContent = qz.mode === 'input' ? '入力テスト' : '4択クイズ';
    $('quiz-instruction').textContent = qz.instruction;
    $('quiz-sentence').innerHTML = buildSentenceHTML(q);

    $('quiz-feedback').hidden = true;
    $('quiz-input-hint').hidden = true;

    const inputArea = $('quiz-input-area');
    const choiceArea = $('quiz-choice-area');

    if (qz.mode === 'input') {
      inputArea.hidden = false;
      choiceArea.hidden = true;
      const inputEl = $('quiz-text-input');
      inputEl.value = '';
      inputEl.disabled = false;
      $('btn-quiz-submit').disabled = false;
      $('btn-quiz-skip').disabled = false;
      setTimeout(() => inputEl.focus({ preventScroll: true }), 40);
    } else {
      inputArea.hidden = true;
      choiceArea.hidden = false;
      const choices = shuffle(q.choices);
      choiceArea.innerHTML = choices
        .map(
          (ch, idx) => `
          <button type="button" class="choice-btn" id="choice-opt-${idx}" data-choice="${escapeHTML(ch)}">
            ${escapeHTML(ch)}
          </button>`
        )
        .join('');
      choiceArea.querySelectorAll('.choice-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (qz.answered) return;
          evaluateAnswer(btn.dataset.choice, btn);
        });
      });
    }
  }

  function handleInputSubmit(event) {
    event.preventDefault();
    const qz = state.quiz;
    if (!qz || qz.answered) return;

    const q = qz.questions[qz.index];
    const inputEl = $('quiz-text-input');
    const normalized = normalizeReading(inputEl.value);

    if (!normalized) {
      inputEl.focus();
      return;
    }

    // Gentle non-penalizing hint if learner accidentally included okurigana (e.g. はかる for 諮)
    if (q.okurigana && normalized === `${q.answer}${q.okurigana}`) {
      const hintEl = $('quiz-input-hint');
      hintEl.textContent = `送り仮名の「${q.okurigana}」は除いて、色つきの「${q.target}」の読みだけ入力してみよう！`;
      hintEl.hidden = false;
      inputEl.focus();
      return;
    }

    evaluateAnswer(normalized, null);
  }

  function evaluateAnswer(userAnswer, clickedChoiceBtn) {
    const qz = state.quiz;
    if (!qz || qz.answered) return;
    qz.answered = true;

    const q = qz.questions[qz.index];
    const normalized = normalizeReading(userAnswer);
    const accepted = [q.answer, ...(q.acceptedAnswers || [])].map(normalizeReading);
    const isCorrect = normalized !== '' && accepted.includes(normalized);

    if (isCorrect) {
      qz.correctCount += 1;
    }

    qz.results.push({
      question: q,
      userAnswer: normalized || '（未回答）',
      isCorrect,
    });

    // Update per-question progress
    const prev = state.progress[q.id] || {
      attempts: 0,
      correct: 0,
      wrong: 0,
      lastWrong: false,
      streak: 0,
      setId: q.setId || qz.setId,
    };
    prev.attempts += 1;
    if (isCorrect) {
      prev.correct += 1;
      prev.lastWrong = false;
      prev.streak = (prev.streak || 0) + 1;
    } else {
      prev.wrong += 1;
      prev.lastWrong = true;
      prev.streak = 0;
    }
    state.progress[q.id] = prev;
    saveJSON(STORAGE_KEYS.progress, state.progress);

    $('quiz-live-score').textContent = `${qz.correctCount}問正解`;

    // Lock inputs / style choices
    if (qz.mode === 'input') {
      $('quiz-text-input').disabled = true;
      $('btn-quiz-submit').disabled = true;
      $('btn-quiz-skip').disabled = true;
      $('quiz-input-hint').hidden = true;
    } else {
      document.querySelectorAll('#quiz-choice-area .choice-btn').forEach((btn) => {
        btn.disabled = true;
        const val = normalizeReading(btn.dataset.choice);
        if (accepted.includes(val)) {
          btn.classList.add('is-correct');
        } else if (btn === clickedChoiceBtn) {
          btn.classList.add('is-wrong');
        } else {
          btn.classList.add('is-dimmed');
        }
      });
    }

    // Show Feedback Panel
    const banner = $('feedback-banner');
    banner.className = `feedback-banner ${isCorrect ? 'is-ok' : 'is-err'}`;
    $('feedback-icon').textContent = isCorrect ? '◎' : '×';
    $('feedback-verdict').textContent = isCorrect ? '正解！' : 'おしい！';

    if (isCorrect) {
      $('feedback-answer-line').innerHTML = `<strong>${escapeHTML(q.target)}</strong> ＝ <strong>${escapeHTML(q.answer)}</strong>`;
    } else {
      $('feedback-answer-line').innerHTML =
        `正解は <strong>${escapeHTML(q.answer)}</strong>（あなたの回答：${escapeHTML(normalized || 'わからない')}）`;
    }

    $('feedback-meaning').textContent = q.meaning || '-';
    $('feedback-kanji-meta').textContent = `${q.kanji}（${q.strokes}・部首：${q.radical}・読み：${q.readings}）`;
    $('feedback-compounds').innerHTML = (q.compounds || [])
      .map((c) => `<span class="compound-chip">${escapeHTML(c)}</span>`)
      .join('');

    const noteEl = $('feedback-note');
    if (q.note) {
      noteEl.textContent = q.note;
      noteEl.hidden = false;
    } else {
      noteEl.hidden = true;
    }

    const isLast = qz.index >= qz.questions.length - 1;
    $('btn-quiz-next').textContent = isLast ? '結果を見る' : '次の問題へ';
    $('quiz-feedback').hidden = false;

    setTimeout(() => {
      $('btn-quiz-next').focus({ preventScroll: true });
    }, 60);
  }

  function nextQuizStep() {
    const qz = state.quiz;
    if (!qz) return;
    if (qz.index < qz.questions.length - 1) {
      qz.index += 1;
      renderQuizQuestion();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      finishQuiz();
    }
  }

  function finishQuiz() {
    const qz = state.quiz;
    const total = qz.questions.length;
    const correct = qz.correctCount;
    const score = total ? Math.round((correct / total) * 100) : 0;
    const finishedAt = new Date().toISOString();

    const missedItems = qz.results
      .filter((r) => !r.isCorrect)
      .map((r) => ({
        id: r.question.id,
        number: r.question.number,
        target: r.question.target,
        answer: r.question.answer,
        okurigana: r.question.okurigana || '',
        sentence: buildPlainSentence(r.question),
        userAnswer: r.userAnswer,
      }));

    const record = {
      id: `rec-${Date.now()}`,
      date: finishedAt,
      setId: qz.setId,
      setTitle: qz.title,
      mode: qz.mode === 'input' ? '入力テスト' : '4択クイズ',
      scopeLabel: qz.scopeLabel,
      correct,
      total,
      score,
      missed: missedItems,
    };

    state.history.unshift(record);
    if (state.history.length > 200) {
      state.history = state.history.slice(0, 200);
    }
    saveJSON(STORAGE_KEYS.history, state.history);

    state.lastResult = { record, results: qz.results, quizConfig: qz };
    renderResult();
    showView('result');
    syncToWebhookIfConfigured(record);
  }

  function getEncouragement(score) {
    if (score === 100) return '満点！完璧にマスターしました！';
    if (score >= 90) return 'すばらしい！ほぼ完璧です！';
    if (score >= 80) return 'いい調子！あと少しで満点です！';
    if (score >= 60) return 'よく頑張りました！間違えた漢字を復習しよう';
    return 'まずは覚え直しから！繰り返すとすぐ伸びます';
  }

  function renderResult() {
    renderHeader();
    const { record, results } = state.lastResult;
    $('result-set-name').textContent = `${record.setTitle}・${record.mode}（${record.scopeLabel}）`;
    $('result-score-pct').textContent = String(record.score);
    $('result-heading').textContent = getEncouragement(record.score);
    $('result-fraction').textContent = `${record.correct} / ${record.total}問 正解`;
    $('result-sync-status').hidden = true;

    // Animate score ring
    const circumference = 2 * Math.PI * 58; // ~364.4
    const ring = $('result-ring-fill');
    ring.style.stroke = record.score >= 80 ? '#26734D' : '#C84B31';
    ring.style.strokeDashoffset = String(circumference);
    requestAnimationFrame(() => {
      ring.style.strokeDashoffset = String(circumference * (1 - record.score / 100));
    });

    const missedCount = record.missed.length;
    const retryMissedBtn = $('btn-retry-missed');
    if (missedCount > 0) {
      retryMissedBtn.hidden = false;
      retryMissedBtn.textContent = `間違えた ${missedCount} 問だけ復習する`;
    } else {
      retryMissedBtn.hidden = true;
    }

    $('result-review-meta').textContent = missedCount > 0 ? `間違い ${missedCount}問` : '全問正解！';

    // Sort wrong items first for easy review
    const sorted = [...results].sort((a, b) => Number(a.isCorrect) - Number(b.isCorrect));
    $('result-review-list').innerHTML = sorted
      .map(
        (r) => `
        <div class="review-item ${r.isCorrect ? '' : 'is-wrong'}">
          <span class="review-mark ${r.isCorrect ? 'is-ok' : 'is-err'}">${r.isCorrect ? '◎' : '×'}</span>
          <div class="review-body">
            <p class="review-sentence">${buildSentenceHTML(r.question, 'mini-target')}</p>
            <p class="review-reading">
              正解：<strong>${escapeHTML(r.question.answer)}</strong>
              ${
                !r.isCorrect
                  ? `<span class="review-wrong-input">回答：${escapeHTML(r.userAnswer)}</span>`
                  : ''
              }
            </p>
          </div>
        </div>`
      )
      .join('');
  }

  function buildShareText(record) {
    const namePrefix = state.settings.learnerName ? `（${state.settings.learnerName}）` : '';
    const missedText =
      record.missed && record.missed.length > 0
        ? record.missed
            .map((m) => `${m.target}(${m.answer})${m.okurigana || ''}`)
            .join('、')
        : 'なし（全問正解！）';
    return [
      `【学習結果${namePrefix}】${record.setTitle}`,
      `日時: ${formatDateTime(record.date)}`,
      `モード: ${record.mode}（${record.scopeLabel}）`,
      `結果: ${record.correct} / ${record.total}問 正解（${record.score}点）`,
      `間違えた問題: ${missedText}`,
    ].join('\n');
  }

  async function shareRecord(record) {
    const text = buildShareText(record);
    if (navigator.share) {
      try {
        await navigator.share({ title: `${record.setTitle} 学習結果`, text });
        return;
      } catch {
        // User cancelled or share unsupported; fall back to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast('結果をコピーしました！LINEなどに貼り付けできます');
    } catch {
      prompt('以下のテキストをコピーして共有してください', text);
    }
  }

  async function postToWebhook(url, payload) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const text = (await res.text()).trim();
    if (text && text !== 'ok' && text.toLowerCase().includes('<html')) {
      throw new Error('GAS側でエラーが発生しました');
    }
    return text;
  }

  async function syncToWebhookIfConfigured(record) {
    const url = (state.settings.webhookUrl || '').trim();
    if (!url) return;
    const statusEl = $('result-sync-status');
    statusEl.textContent = 'スプレッドシートへ記録を送信中...';
    statusEl.style.color = '';
    statusEl.hidden = false;

    const payload = {
      date: formatDateTime(record.date),
      name: state.settings.learnerName || '',
      setTitle: record.setTitle,
      mode: `${record.mode}（${record.scopeLabel}）`,
      correct: record.correct,
      total: record.total,
      score: record.score,
      missed: record.missed.map((m) => `${m.target}(${m.answer})`).join('、') || 'なし',
    };

    try {
      await postToWebhook(url, payload);
      statusEl.textContent = '✓ スプレッドシートへ記録しました';
    } catch {
      statusEl.style.color = 'var(--err)';
      statusEl.textContent = '※ スプレッドシート送信に失敗（URL・公開設定を確認／スマホ内には保存済み）';
    }
  }

  // STUDY VIEW (暗記帳)
  function renderStudy() {
    const selectEl = $('study-set-select');
    if (!state.studySetId && state.manifest.sets.length) {
      state.studySetId = state.manifest.sets[0].id;
    }

    selectEl.innerHTML = state.manifest.sets
      .map(
        (s) =>
          `<option value="${escapeHTML(s.id)}" ${s.id === state.studySetId ? 'selected' : ''}>${escapeHTML(s.title)}</option>`
      )
      .join('');

    const toggleBtn = $('btn-toggle-mask');
    toggleBtn.classList.toggle('is-on', state.studyMaskEnabled);
    toggleBtn.setAttribute('aria-pressed', String(state.studyMaskEnabled));

    document.querySelectorAll('#study-filter-chips .chip').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.studyFilter === state.studyFilter);
    });

    const setData = state.setsById[state.studySetId];
    const listEl = $('study-list');
    if (!setData) {
      listEl.innerHTML = '<div class="empty-state">問題セットが見つかりません</div>';
      return;
    }

    const filtered = setData.questions.filter((q) => {
      if (state.studyFilter === 'all') return true;
      return getQuestionStatus(q.id) === state.studyFilter;
    });

    if (!filtered.length) {
      listEl.innerHTML = '<div class="empty-state">この条件に当てはまる問題はありません</div>';
      return;
    }

    const statusLabels = {
      mastered: { text: '習得済み', cls: 'is-mastered' },
      weak: { text: '要復習', cls: 'is-weak' },
      unseen: { text: '未挑戦', cls: 'is-unseen' },
    };

    listEl.innerHTML = filtered
      .map((q) => {
        const st = getQuestionStatus(q.id);
        const badge = statusLabels[st];
        const revealed = !state.studyMaskEnabled || state.studyRevealedIds.has(q.id);

        return `
          <button type="button" class="study-card" data-study-qid="${escapeHTML(q.id)}">
            <div class="study-card-head">
              <span class="study-num">No.${q.number}</span>
              <span class="status-dot-pill ${badge.cls}">${badge.text}</span>
            </div>
            <p class="study-sentence">${buildSentenceHTML(q)}</p>
            ${
              revealed
                ? `
                <div class="study-answer-box">
                  <div class="study-reading-row">
                    <span class="study-reading">${escapeHTML(q.answer)}</span>
                    <span class="study-meta-small">${escapeHTML(q.kanji)}・${escapeHTML(q.strokes)}・部首:${escapeHTML(q.radical)}</span>
                  </div>
                  <p class="study-meaning">${escapeHTML(q.meaning)}</p>
                </div>`
                : '<p class="study-tap-hint">タップして読みと意味を見る</p>'
            }
          </button>
        `;
      })
      .join('');

    listEl.querySelectorAll('.study-card').forEach((card) => {
      card.addEventListener('click', () => {
        if (!state.studyMaskEnabled) return;
        const qid = card.dataset.studyQid;
        if (state.studyRevealedIds.has(qid)) {
          state.studyRevealedIds.delete(qid);
        } else {
          state.studyRevealedIds.add(qid);
        }
        renderStudy();
      });
    });
  }

  // HISTORY VIEW (記録)
  function renderHistory() {
    renderHeader();

    const totalTests = state.history.length;
    const avgScore = totalTests
      ? Math.round(state.history.reduce((sum, h) => sum + h.score, 0) / totalTests)
      : null;

    const allQuestions = getAllQuestions();
    const masteredCount = allQuestions.filter((q) => getQuestionStatus(q.id) === 'mastered').length;

    $('stat-total-tests').textContent = String(totalTests);
    $('stat-avg-score').textContent = avgScore !== null ? String(avgScore) : '-';
    $('stat-mastered').textContent = String(masteredCount);

    // Score trend chart (last 10 attempts, oldest -> newest)
    const trendCard = $('trend-card');
    if (totalTests > 0) {
      trendCard.hidden = false;
      const recent = state.history.slice(0, 10).reverse();
      $('score-chart').innerHTML = recent
        .map((r) => {
          const heightPct = Math.max(8, r.score);
          return `
            <div class="chart-bar-col">
              <span class="chart-bar-val">${r.score}</span>
              <div class="chart-bar ${r.score >= 80 ? 'is-high' : ''}" style="height:${heightPct}%"></div>
              <span class="chart-bar-date">${formatShortDate(r.date)}</span>
            </div>
          `;
        })
        .join('');
    } else {
      trendCard.hidden = true;
    }

    // Weak words card
    const weakWords = allQuestions
      .filter((q) => (state.progress[q.id]?.wrong || 0) > 0)
      .sort((a, b) => {
        const pa = state.progress[a.id];
        const pb = state.progress[b.id];
        if (pa.lastWrong !== pb.lastWrong) return pa.lastWrong ? -1 : 1;
        return pb.wrong - pa.wrong;
      })
      .slice(0, 8);

    const weakCard = $('weak-words-card');
    if (weakWords.length > 0) {
      weakCard.hidden = false;
      $('weak-words-list').innerHTML = weakWords
        .map((q) => {
          const p = state.progress[q.id];
          return `
            <div class="weak-word-row">
              <div>
                <span class="weak-word-main">${escapeHTML(q.target)}${escapeHTML(q.okurigana || '')}</span>
                <span class="weak-word-reading">${escapeHTML(q.answer)}</span>
              </div>
              <span class="weak-word-miss">間違い ${p.wrong}回</span>
            </div>
          `;
        })
        .join('');
    } else {
      weakCard.hidden = true;
    }

    // History list
    const listEl = $('history-list');
    if (!totalTests) {
      listEl.innerHTML = '<div class="empty-state">まだテストの記録がありません。最初のテストに挑戦してみよう！</div>';
      return;
    }

    listEl.innerHTML = state.history
      .map(
        (rec) => `
        <button type="button" class="history-row" data-history-id="${escapeHTML(rec.id)}">
          <div>
            <p class="history-title">${escapeHTML(rec.setTitle)}</p>
            <p class="history-meta">${formatDateTime(rec.date)}・${escapeHTML(rec.mode)}（${escapeHTML(rec.scopeLabel)}）</p>
          </div>
          <div class="history-score">
            <span class="history-score-num ${rec.score >= 80 ? 'is-high' : ''}">${rec.score}点</span>
            <span class="history-score-frac">${rec.correct}/${rec.total}問</span>
          </div>
        </button>`
      )
      .join('');

    listEl.querySelectorAll('.history-row').forEach((row) => {
      row.addEventListener('click', () => {
        const rec = state.history.find((h) => h.id === row.dataset.historyId);
        if (rec) openHistoryDetailModal(rec);
      });
    });
  }

  function openHistoryDetailModal(record) {
    state.selectedHistoryRecord = record;
    $('history-detail-sub').textContent = `${formatDateTime(record.date)}・${record.mode}（${record.scopeLabel}）`;
    $('history-detail-title').textContent = `${record.setTitle}：${record.score}点（${record.correct}/${record.total}問）`;

    const body = $('history-detail-body');
    if (!record.missed || record.missed.length === 0) {
      body.innerHTML = '<div class="empty-state">全問正解でした！素晴らしい結果です。</div>';
    } else {
      body.innerHTML = `
        <p class="option-label">間違えた問題（${record.missed.length}問）</p>
        ${record.missed
          .map(
            (m) => `
          <div class="review-item is-wrong">
            <span class="review-mark is-err">×</span>
            <div class="review-body">
              <p class="review-sentence">${escapeHTML(m.sentence)}</p>
              <p class="review-reading">
                <strong>${escapeHTML(m.target)}</strong> ＝ <strong>${escapeHTML(m.answer)}</strong>
                <span class="review-wrong-input">回答：${escapeHTML(m.userAnswer)}</span>
              </p>
            </div>
          </div>`
          )
          .join('')}
      `;
    }

    $('history-detail-modal').hidden = false;
  }

  function exportHistoryCSV() {
    if (!state.history.length) {
      showToast('出力するテスト履歴がまだありません');
      return;
    }
    const header = ['日時', 'テスト', 'モード', '範囲', '正解数', '問題数', '点数', '間違えた問題'];
    const rows = state.history.map((h) => [
      formatDateTime(h.date),
      h.setTitle,
      h.mode,
      h.scopeLabel,
      h.correct,
      h.total,
      h.score,
      (h.missed || []).map((m) => `${m.target}(${m.answer})`).join(' / '),
    ]);
    const csv = '\uFEFF' + [header, ...rows]
      .map((cols) => cols.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `manabi-drill-history-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('CSVファイルをダウンロードしました');
  }

  // EVENT WIRING
  function bindEvents() {
    // Bottom Navigation
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.nav;
        if (target === 'home') renderHome();
        if (target === 'study') renderStudy();
        if (target === 'history') renderHistory();
        showView(target);
      });
    });

    // Global weak practice buttons
    $('btn-start-global-weak').addEventListener('click', () => startWeakPractice(null));
    $('btn-history-weak-practice').addEventListener('click', () => startWeakPractice(null));

    // Launch Modal options
    $('btn-close-launch').addEventListener('click', closeLaunchModal);
    $('launch-modal').addEventListener('click', (e) => {
      if (e.target === $('launch-modal')) closeLaunchModal();
    });

    document.querySelectorAll('[data-opt-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.launch.mode = btn.dataset.optMode;
        syncLaunchModalUI();
      });
    });
    document.querySelectorAll('[data-opt-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        state.launch.scope = btn.dataset.optScope;
        syncLaunchModalUI();
      });
    });
    document.querySelectorAll('[data-opt-order]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.launch.order = btn.dataset.optOrder;
        syncLaunchModalUI();
      });
    });
    $('btn-launch-start').addEventListener('click', startConfiguredQuiz);

    // Quiz Screen
    $('quiz-input-area').addEventListener('submit', handleInputSubmit);
    $('btn-quiz-skip').addEventListener('click', () => evaluateAnswer('', null));
    $('btn-quiz-next').addEventListener('click', nextQuizStep);
    $('btn-quiz-exit').addEventListener('click', () => {
      if (state.quiz && state.quiz.results.length > 0) {
        if (!confirm('途中のテストを終了してホームに戻りますか？')) return;
      }
      state.quiz = null;
      renderHome();
      showView('home');
    });

    // Result Screen
    $('btn-retry-missed').addEventListener('click', () => {
      if (!state.lastResult) return;
      const missedQuestions = state.lastResult.results
        .filter((r) => !r.isCorrect)
        .map((r) => r.question);
      const prev = state.lastResult.quizConfig;
      startQuiz({
        setId: prev.setId,
        title: prev.title,
        instruction: prev.instruction,
        questions: shuffle(missedQuestions),
        mode: prev.mode,
        scopeLabel: `間違い復習 ${missedQuestions.length}問`,
      });
    });

    $('btn-retry-same').addEventListener('click', () => {
      if (!state.lastResult) return;
      const prev = state.lastResult.quizConfig;
      startQuiz({
        setId: prev.setId,
        title: prev.title,
        instruction: prev.instruction,
        questions: shuffle(prev.questions),
        mode: prev.mode,
        scopeLabel: prev.scopeLabel,
      });
    });

    $('btn-share-result').addEventListener('click', () => {
      if (state.lastResult) shareRecord(state.lastResult.record);
    });

    $('btn-result-home').addEventListener('click', () => {
      renderHome();
      showView('home');
    });

    // Study View
    $('study-set-select').addEventListener('change', (e) => {
      state.studySetId = e.target.value;
      state.studyRevealedIds.clear();
      renderStudy();
    });

    $('btn-toggle-mask').addEventListener('click', () => {
      state.studyMaskEnabled = !state.studyMaskEnabled;
      state.studyRevealedIds.clear();
      renderStudy();
    });

    document.querySelectorAll('#study-filter-chips .chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.studyFilter = btn.dataset.studyFilter;
        renderStudy();
      });
    });

    // History View
    $('btn-export-csv').addEventListener('click', exportHistoryCSV);
    $('btn-close-history-detail').addEventListener('click', () => {
      $('history-detail-modal').hidden = true;
    });
    $('history-detail-modal').addEventListener('click', (e) => {
      if (e.target === $('history-detail-modal')) $('history-detail-modal').hidden = true;
    });
    $('btn-share-history-item').addEventListener('click', () => {
      if (state.selectedHistoryRecord) shareRecord(state.selectedHistoryRecord);
    });

    $('btn-reset-records').addEventListener('click', () => {
      if (!confirm('これまでのテスト履歴と習得記録をすべて消去しますか？')) return;
      state.history = [];
      state.progress = {};
      saveJSON(STORAGE_KEYS.history, state.history);
      saveJSON(STORAGE_KEYS.progress, state.progress);
      renderHistory();
      renderHome();
      showToast('学習記録を初期化しました');
    });

    // Google Sheets Modal
    $('btn-open-sheets-modal').addEventListener('click', () => {
      $('input-webhook-url').value = state.settings.webhookUrl || '';
      $('input-learner-name').value = state.settings.learnerName || '';
      $('sheets-test-status').hidden = true;
      $('sheets-modal').hidden = false;
    });
    $('btn-close-sheets').addEventListener('click', () => {
      $('sheets-modal').hidden = true;
    });
    $('sheets-modal').addEventListener('click', (e) => {
      if (e.target === $('sheets-modal')) $('sheets-modal').hidden = true;
    });
    $('btn-copy-gas').addEventListener('click', async () => {
      const code = $('gas-code-snippet').textContent;
      try {
        await navigator.clipboard.writeText(code);
        showToast('GASコードをコピーしました');
      } catch {
        showToast('コピーに失敗しました');
      }
    });
    $('btn-test-sheets').addEventListener('click', async () => {
      const url = $('input-webhook-url').value.trim();
      const statusEl = $('sheets-test-status');
      if (!url) {
        statusEl.style.color = 'var(--err)';
        statusEl.textContent = '先に GAS ウェブアプリ URL を入力してください。';
        statusEl.hidden = false;
        return;
      }
      const btn = $('btn-test-sheets');
      btn.disabled = true;
      statusEl.style.color = 'var(--ink-secondary)';
      statusEl.textContent = 'テスト送信中...';
      statusEl.hidden = false;
      try {
        await postToWebhook(url, {
          date: formatDateTime(new Date().toISOString()),
          name: $('input-learner-name').value.trim(),
          setTitle: '接続テスト',
          mode: '動作確認',
          correct: 1,
          total: 1,
          score: 100,
          missed: 'なし',
        });
        statusEl.style.color = 'var(--ok)';
        statusEl.textContent = '✓ 送信成功！スプレッドシートに「接続テスト」の1行が追加されました。';
      } catch (err) {
        statusEl.style.color = 'var(--err)';
        statusEl.textContent = `× 送信失敗（${err.message || '通信エラー'}）。URL末尾が /exec か、GAS公開設定が「全員」か確認してください。`;
      } finally {
        btn.disabled = false;
      }
    });
    $('btn-save-sheets').addEventListener('click', () => {
      state.settings.webhookUrl = $('input-webhook-url').value.trim();
      state.settings.learnerName = $('input-learner-name').value.trim();
      saveJSON(STORAGE_KEYS.settings, state.settings);
      $('sheets-modal').hidden = true;
      showToast(state.settings.webhookUrl ? 'スプレッドシート連携を保存しました' : '設定を保存しました');
    });
  }

  // BOOTSTRAP
  async function init() {
    state.history = loadJSON(STORAGE_KEYS.history, []);
    state.progress = loadJSON(STORAGE_KEYS.progress, {});
    state.settings = loadJSON(STORAGE_KEYS.settings, { webhookUrl: '', learnerName: '' });

    // Optional one-click setup via ?gas=<URL>&name=<NAME>
    try {
      const params = new URLSearchParams(window.location.search);
      const gasParam = params.get('gas');
      const nameParam = params.get('name');
      if (gasParam && gasParam.startsWith('https://script.google.com/')) {
        state.settings.webhookUrl = gasParam.trim();
        if (nameParam !== null) state.settings.learnerName = nameParam.trim();
        saveJSON(STORAGE_KEYS.settings, state.settings);
        history.replaceState(null, '', window.location.pathname);
        showToast('スプレッドシート連携を自動設定しました');
      }
    } catch {
      // Ignore malformed URL params
    }

    bindEvents();

    try {
      const res = await fetch('./data/manifest.json');
      if (!res.ok) throw new Error('manifest load failed');
      state.manifest = await res.json();

      await Promise.all(
        state.manifest.sets.map(async (meta) => {
          const setRes = await fetch(meta.dataFile);
          if (!setRes.ok) throw new Error(`set load failed: ${meta.id}`);
          state.setsById[meta.id] = await setRes.json();
        })
      );

      renderHome();
      showView('home');
    } catch (err) {
      console.error(err);
      $('set-list').innerHTML =
        '<div class="empty-state">問題データの読み込みに失敗しました。ページを再読み込みしてください。</div>';
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
