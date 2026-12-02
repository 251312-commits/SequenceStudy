/* SequenceStudy: the browser UI. Study data and question generation live separately. */
(() => {
  'use strict';

  const STORAGE_KEYS = {
    visibility: 'csat_seq_trainer_final26_visibility_v1',
    stats: 'csat_seq_trainer_stats_v1',
  };
  const $ = (id) => document.getElementById(id);
  const ui = Object.fromEntries([
    'main-tab-quiz', 'main-tab-vault', 'quiz-view', 'input-view', 'range-count',
    'stat-total', 'stat-correct', 'stat-accuracy', 'btn-reset-stats',
    'quiz-problem-card', 'active-passage-title', 'problem-meta',
    'given-label', 'given-content', 'abc-boxes-grid', 'choices-grid',
    'selection-hint', 'btn-check-answer', 'btn-next-problem', 'feedback-panel',
    'empty-vault-quiz-card', 'btn-empty-go-vault', 'btn-empty-show-all',
    'vault-header-count', 'visible-header-count', 'btn-show-all', 'btn-hide-all',
    'vault-list', 'storage-notice', 'app-error',
  ].map((id) => [id, $(id)]));

  function storageNotice() {
    ui['storage-notice'].textContent = '기록을 저장할 수 없는 브라우저 설정이다. 지금 문제를 푸는 데는 지장이 없지만 새로고침하면 변경한 기록이 사라질 수 있다.';
    ui['storage-notice'].hidden = false;
  }

  function readStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch (_) {
      storageNotice();
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {
      storageNotice();
    }
  }

  function count(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }

  if (!Array.isArray(window.SequenceStudyPassages) || !window.SequenceStudyEngine) {
    ui['quiz-problem-card'].hidden = true;
    ui['app-error'].textContent = '학습 자료를 불러오지 못했다. 페이지를 새로고침해 다시 시도할 수 있다.';
    ui['app-error'].hidden = false;
    return;
  }

  const savedVisibility = readStorage(STORAGE_KEYS.visibility, {});
  const visibility = savedVisibility && typeof savedVisibility === 'object' && !Array.isArray(savedVisibility)
    ? savedVisibility : {};
  const savedStats = readStorage(STORAGE_KEYS.stats, {});
  const total = count(savedStats?.total);
  const state = {
    tab: 'quiz',
    passages: window.SequenceStudyPassages.map((passage) => ({
      ...passage,
      included: visibility[passage.id] !== false,
    })),
    stats: { total, correct: Math.min(count(savedStats?.correct), total) },
    problem: null,
    selectedId: null,
    submitted: false,
    lastPassageId: null,
    lastVariantsByPassage: new Map(),
  };

  const includedPassages = () => state.passages.filter((passage) => passage.included);

  function saveRange() {
    writeStorage(STORAGE_KEYS.visibility,
      Object.fromEntries(state.passages.map((passage) => [passage.id, passage.included])));
  }

  function renderStats() {
    ui['stat-total'].textContent = String(state.stats.total);
    ui['stat-correct'].textContent = String(state.stats.correct);
    ui['stat-accuracy'].textContent = state.stats.total
      ? `${Math.round(state.stats.correct / state.stats.total * 100)}%` : '0%';
  }

  function buildRangeList() {
    const fragment = document.createDocumentFragment();
    state.passages.forEach((passage) => {
      const row = document.createElement('div');
      row.className = 'passage-row';
      row.dataset.passageId = passage.id;

      const label = document.createElement('label');
      label.className = 'passage-toggle';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.includeId = passage.id;
      const title = document.createElement('span');
      title.className = 'passage-title';
      title.textContent = passage.title;
      label.append(checkbox, title);

      const practice = document.createElement('button');
      practice.type = 'button';
      practice.className = 'practice-btn';
      practice.dataset.practiceId = passage.id;
      practice.textContent = '풀기';
      practice.setAttribute('aria-label', `${passage.title} 풀기`);
      row.append(label, practice);
      fragment.append(row);
    });
    ui['vault-list'].replaceChildren(fragment);
  }

  function renderRange() {
    const included = includedPassages().length;
    ui['range-count'].textContent = `${included}/${state.passages.length}`;
    ui['vault-header-count'].textContent = String(state.passages.length);
    ui['visible-header-count'].textContent = String(included);
    ui['btn-show-all'].disabled = included === state.passages.length;
    ui['btn-hide-all'].disabled = included === 0;
    const byId = new Map(state.passages.map((passage) => [passage.id, passage]));
    for (const row of ui['vault-list'].children) {
      const passage = byId.get(row.dataset.passageId);
      row.querySelector('input').checked = passage.included;
      row.querySelector('button').disabled = !passage.included;
      row.classList.toggle('is-excluded', !passage.included);
    }
  }

  function switchTab(tab) {
    state.tab = tab;
    const isQuiz = tab === 'quiz';
    ui['quiz-view'].hidden = !isQuiz;
    ui['input-view'].hidden = isQuiz;
    for (const name of ['quiz', 'vault']) {
      const button = ui[`main-tab-${name}`];
      button.setAttribute('aria-selected', String(name === tab));
      button.tabIndex = name === tab ? 0 : -1;
    }
    // Moving between tabs never resets an answer or counts the same answer again.
    if (isQuiz && !state.problem) nextProblem();
  }

  function showEmptyState() {
    ui['empty-vault-quiz-card'].hidden = false;
    ui['quiz-problem-card'].hidden = true;
    ui['app-error'].hidden = true;
  }

  function clearProblem() {
    state.problem = null;
    state.selectedId = null;
    state.submitted = false;
  }

  function focusQuestion() {
    ui['active-passage-title'].focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function nextProblem(passage = null, focus = false) {
    const pool = includedPassages();
    if (!pool.length) {
      clearProblem();
      showEmptyState();
      return;
    }
    if (!passage) {
      const otherPassages = pool.filter((item) => item.id !== state.lastPassageId);
      const candidates = otherPassages.length ? otherPassages : pool;
      passage = candidates[Math.floor(Math.random() * candidates.length)];
    }
    if (!passage.included) return;
    try {
      const previousVariant = state.lastVariantsByPassage.get(passage.id);
      const problem = window.SequenceStudyEngine.generateProblem(passage, Math.random, previousVariant);
      state.lastVariantsByPassage.set(passage.id, problem.variantKey);
      state.problem = problem;
      state.selectedId = null;
      state.submitted = false;
      state.lastPassageId = passage.id;
      ui['app-error'].hidden = true;
      renderNewProblem();
      if (focus) focusQuestion();
    } catch (error) {
      clearProblem();
      ui['quiz-problem-card'].hidden = true;
      ui['empty-vault-quiz-card'].hidden = true;
      ui['app-error'].textContent = '이 지문으로 문제를 만들 수 없다. 학습 범위에서 다른 지문을 선택해 다시 풀 수 있다.';
      ui['app-error'].hidden = false;
      console.error('Question generation failed:', error);
    }
  }

  function renderNewProblem() {
    const problem = state.problem;
    ui['empty-vault-quiz-card'].hidden = true;
    ui['quiz-problem-card'].hidden = false;
    ui['active-passage-title'].textContent = problem.passageTitle;
    ui['problem-meta'].textContent = problem.rangeLabel || '';
    ui['given-label'].textContent = problem.givenLabel;
    ui['given-content'].textContent = problem.givenText;
    ui['feedback-panel'].hidden = true;
    ui['feedback-panel'].replaceChildren();
    ui['btn-check-answer'].hidden = false;
    ui['btn-check-answer'].disabled = true;
    ui['btn-next-problem'].hidden = true;
    ui['selection-hint'].textContent = '순서를 선택한 뒤 정답을 확인한다.';

    const cards = problem.cards.map((card) => {
      const box = document.createElement('section');
      box.className = 'abc-card';
      const heading = document.createElement('div');
      heading.className = 'abc-card-head';
      const label = document.createElement('strong');
      label.className = 'abc-label';
      label.textContent = `(${card.label})`;
      const order = document.createElement('span');
      order.className = 'answer-order';
      order.dataset.label = card.label;
      order.hidden = true;
      const paragraph = document.createElement('p');
      paragraph.className = 'passage-text';
      paragraph.lang = 'en';
      paragraph.textContent = card.text;
      heading.append(label, order);
      box.append(heading, paragraph);
      return box;
    });
    ui['abc-boxes-grid'].replaceChildren(...cards);

    const choices = problem.choices.map((choice) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'choice-btn';
      button.dataset.choiceId = String(choice.id);
      button.setAttribute('aria-pressed', 'false');
      button.textContent = `${choice.symbol} ${choice.text}`;
      return button;
    });
    ui['choices-grid'].replaceChildren(...choices);
  }

  function selectChoice(id) {
    if (state.submitted || !state.problem) return;
    const choice = state.problem.choices.find((item) => item.id === id);
    if (!choice) return;
    state.selectedId = id;
    ui['btn-check-answer'].disabled = false;
    for (const button of ui['choices-grid'].children) {
      const selected = Number(button.dataset.choiceId) === id;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    ui['selection-hint'].textContent = `선택: ${choice.symbol} ${choice.text}`;
  }

  function submitAnswer() {
    if (!state.problem || state.submitted || state.selectedId === null) return;
    const problem = state.problem;
    const selected = problem.choices.find((choice) => choice.id === state.selectedId);
    if (!selected) return;
    state.submitted = true;
    state.stats.total += 1;
    if (selected.isCorrect) state.stats.correct += 1;
    renderStats();
    writeStorage(STORAGE_KEYS.stats, state.stats);

    for (const button of ui['choices-grid'].children) {
      const choice = problem.choices.find((item) => item.id === Number(button.dataset.choiceId));
      button.disabled = true;
      button.classList.remove('is-selected');
      button.classList.toggle('is-correct', choice.isCorrect);
      button.classList.toggle('is-wrong', choice.id === selected.id && !choice.isCorrect);
      button.classList.toggle('is-muted', choice.id !== selected.id && !choice.isCorrect);
    }
    for (const order of ui['abc-boxes-grid'].querySelectorAll('.answer-order')) {
      order.textContent = `정답 순서 ${problem.correctOrder.indexOf(order.dataset.label) + 1}번째`;
      order.hidden = false;
    }

    const correct = problem.choices.find((choice) => choice.isCorrect);
    const feedback = ui['feedback-panel'];
    feedback.className = `feedback-panel ${selected.isCorrect ? 'feedback-correct' : 'feedback-wrong'}`;
    const result = document.createElement('strong');
    result.textContent = selected.isCorrect ? '정답!' : '오답';
    const answer = document.createElement('span');
    answer.textContent = `정답: ${correct.symbol} ${problem.correctSequence}`;
    ui['selection-hint'].textContent = `${selected.isCorrect ? '정답' : '오답'}. 정답 순서: ${correct.symbol} ${problem.correctSequence}`;
    feedback.replaceChildren(result, answer);
    feedback.hidden = false;
    ui['btn-check-answer'].hidden = true;
    ui['btn-next-problem'].hidden = false;
    ui['btn-next-problem'].focus({ preventScroll: true });
  }

  function rangeChanged() {
    saveRange();
    renderRange();
    const currentIncluded = state.problem && state.passages.some((passage) =>
      passage.id === state.problem.passageId && passage.included);
    if (!currentIncluded) {
      clearProblem();
      nextProblem();
    }
  }

  function includeAll(included) {
    state.passages.forEach((passage) => { passage.included = included; });
    rangeChanged();
  }

  ui['main-tab-quiz'].addEventListener('click', () => switchTab('quiz'));
  ui['main-tab-vault'].addEventListener('click', () => switchTab('vault'));
  for (const name of ['quiz', 'vault']) {
    ui[`main-tab-${name}`].addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const tab = event.key === 'Home' ? 'quiz' : event.key === 'End' ? 'vault'
        : name === 'quiz' ? 'vault' : 'quiz';
      switchTab(tab);
      ui[`main-tab-${tab}`].focus();
    });
  }
  ui['vault-list'].addEventListener('change', (event) => {
    const id = event.target.dataset.includeId;
    const passage = state.passages.find((item) => item.id === id);
    if (!passage) return;
    passage.included = event.target.checked;
    rangeChanged();
  });
  ui['vault-list'].addEventListener('click', (event) => {
    const button = event.target.closest('button[data-practice-id]');
    if (!button || button.disabled) return;
    const passage = state.passages.find((item) => item.id === button.dataset.practiceId);
    if (!passage?.included) return;
    nextProblem(passage);
    switchTab('quiz');
    focusQuestion();
  });
  ui['btn-show-all'].addEventListener('click', () => includeAll(true));
  ui['btn-hide-all'].addEventListener('click', () => includeAll(false));
  ui['btn-empty-go-vault'].addEventListener('click', () => {
    switchTab('vault');
    ui['main-tab-vault'].focus();
  });
  ui['btn-empty-show-all'].addEventListener('click', () => {
    includeAll(true);
    focusQuestion();
  });
  ui['choices-grid'].addEventListener('click', (event) => {
    const button = event.target.closest('button[data-choice-id]');
    if (button && !button.disabled) selectChoice(Number(button.dataset.choiceId));
  });
  ui['btn-check-answer'].addEventListener('click', submitAnswer);
  ui['btn-next-problem'].addEventListener('click', () => nextProblem(null, true));
  ui['btn-reset-stats'].addEventListener('click', () => {
    state.stats = { total: 0, correct: 0 };
    writeStorage(STORAGE_KEYS.stats, state.stats);
    renderStats();
  });

  document.addEventListener('keydown', (event) => {
    if (state.tab !== 'quiz' || !state.problem || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (!state.submitted && /^[1-5]$/.test(event.key)) {
      event.preventDefault();
      selectChoice(state.problem.choices[Number(event.key) - 1].id);
    } else if (event.key === 'Enter' && !target.closest('button, a, summary')) {
      event.preventDefault();
      if (state.submitted) nextProblem(null, true);
      else submitAnswer();
    }
  });

  buildRangeList();
  renderRange();
  renderStats();
  nextProblem();
})();
