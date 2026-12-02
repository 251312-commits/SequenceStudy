/* Controller regressions. The small DOM double below covers only app.js's DOM
 * operations; it does not validate layout, real browser storage or native keys. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const RANGE_KEY = 'csat_seq_trainer_final26_visibility_v1';
const STATS_KEY = 'csat_seq_trainer_stats_v1';
const sources = Object.fromEntries(['index.html', 'passages.js', 'study-engine.js', 'app.js']
  .map((name) => [name, fs.readFileSync(path.join(ROOT, name), 'utf8')]));

class Element {
  constructor(tag, document) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = document;
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this._text = '';
    this.classList = {
      contains: (name) => this.className.split(/\s+/).includes(name),
      toggle: (name, force) => {
        const names = new Set(this.className.split(/\s+/).filter(Boolean));
        const add = force === undefined ? !names.has(name) : force;
        if (add) names.add(name); else names.delete(name);
        this.className = [...names].join(' ');
        return add;
      },
      remove: (...names) => names.forEach((name) => this.classList.toggle(name, false)),
    };
  }
  set textContent(value) { this.replaceChildren(); this._text = String(value); }
  get textContent() { return this._text + this.children.map((child) => child.textContent).join(''); }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'class') this.className = String(value);
    if (name === 'hidden' || name === 'disabled') this[name] = true;
    if (name === 'tabindex') this.tabIndex = Number(value);
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  append(...nodes) {
    for (const node of nodes) {
      if (node.tagName === '#FRAGMENT') {
        this.append(...node.children.slice());
        node.children = [];
      } else {
        node.parentNode = this;
        this.children.push(node);
      }
    }
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this._text = '';
    this.append(...nodes);
  }
  matches(selector) {
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    const match = /^([a-z]+)?(?:\[([^=\]]+)(?:="([^"]*)")?\])?$/.exec(selector);
    if (!match) throw new Error(`Unsupported controller test selector: ${selector}`);
    if (match[1] && this.tagName !== match[1].toUpperCase()) return false;
    if (!match[2]) return Boolean(match[1]);
    const key = match[2].replace(/^data-/, '').replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const value = match[2].startsWith('data-') ? this.dataset[key] : this.getAttribute(match[2]);
    return match[3] === undefined ? value != null : value === match[3];
  }
  closest(selectors) {
    for (let node = this; node; node = node.parentNode) {
      if (selectors.split(',').some((selector) => node.matches(selector.trim()))) return node;
    }
    return null;
  }
  querySelectorAll(selector) {
    return this.children.flatMap((child) => [
      ...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }
  focus() { this.ownerDocument.activeElement = this; }
}

function boot({ storage = new Map(), blockRead = false, blockWrite = false } = {}) {
  const document = new Element('#document');
  document.ownerDocument = document;
  document.body = new Element('body', document);
  document.append(document.body);
  document.activeElement = document.body;
  const elements = new Map();
  // Read the actual page's IDs/attributes; no parallel HTML fixture to drift.
  for (const match of sources['index.html'].matchAll(/<([a-z][\w-]*)\b([^>]*\bid="([^"]+)"[^>]*)>/gi)) {
    const element = new Element(match[1], document);
    for (const attr of match[2].matchAll(/(?:^|\s)([\w:-]+)(?:="([^"]*)")?/g)) {
      element.setAttribute(attr[1], attr[2] ?? '');
    }
    elements.set(match[3], element);
    document.body.append(element);
  }
  document.getElementById = (id) => elements.get(id) || null;
  document.createElement = (tag) => new Element(tag, document);
  document.createDocumentFragment = () => new Element('#fragment', document);
  const errors = [];
  const math = Object.create(Math);
  math.random = () => .37;
  const sandbox = {
    document, Math: math,
    console: { error: (...args) => errors.push(args) },
    scrollTo() {},
    localStorage: {
      getItem(key) {
        if (blockRead) throw new Error('Storage blocked');
        return storage.get(key) ?? null;
      },
      setItem(key, value) {
        if (blockWrite) throw new Error('Storage unavailable');
        storage.set(key, value);
      },
    },
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  for (const name of ['passages.js', 'study-engine.js']) vm.runInContext(sources[name], context, { filename: name });
  const generated = [];
  const generate = context.SequenceStudyEngine.generateProblem;
  context.SequenceStudyEngine.generateProblem = (...args) => {
    const problem = generate(...args);
    generated.push(problem);
    return problem;
  };
  vm.runInContext(sources['app.js'], context, { filename: 'app.js' });

  function fire(target, type, values = {}) {
    const event = { target, type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...values };
    for (let node = target; node; node = node.parentNode) {
      for (const handler of node.listeners.get(type) || []) handler(event);
    }
    return event;
  }
  const get = (id) => elements.get(id);
  function click(target) {
    const element = typeof target === 'string' ? get(target) : target;
    assert.equal(element.disabled, false, 'test action must target an enabled control');
    element.focus();
    return fire(element, 'click');
  }
  function choose(correct = true) {
    const choice = generated.at(-1).choices.find((item) => item.isCorrect === correct);
    click(get('choices-grid').children.find((button) => Number(button.dataset.choiceId) === choice.id));
  }
  function toggle(row, included) {
    const input = row.querySelector('input');
    input.checked = included;
    fire(input, 'change');
  }
  return { get, click, choose, toggle, fire, document, storage, generated, errors,
    key: (element, key, extra = {}) => fire(element, 'keydown', { key, ...extra }),
    passages: context.SequenceStudyPassages };
}

test('selection and graded result survive a tab roundtrip; one question counts once', () => {
  const h = boot();
  h.choose();
  const selected = h.get('choices-grid').children.find((button) => button.classList.contains('is-selected'));
  const question = h.get('given-content').textContent;
  h.click('main-tab-vault');
  h.click('main-tab-quiz');
  assert.equal(h.generated.length, 1);
  assert.equal(h.get('given-content').textContent, question);
  assert.equal(selected.getAttribute('aria-pressed'), 'true');
  assert.equal(h.get('btn-check-answer').disabled, false);

  h.click('btn-check-answer');
  assert.equal(h.get('stat-total').textContent, '1');
  assert.equal(h.get('stat-correct').textContent, '1');
  const feedback = h.get('feedback-panel').textContent;
  h.click('main-tab-vault');
  h.click('main-tab-quiz');
  assert.equal(h.generated.length, 1);
  assert.equal(h.get('feedback-panel').hidden, false);
  assert.equal(h.get('feedback-panel').textContent, feedback);
  assert.ok(h.get('choices-grid').children.every((button) => button.disabled));
  assert.equal(h.get('btn-check-answer').hidden, true);
  assert.equal(h.get('btn-next-problem').hidden, false);
  // A stale second click must also be harmless after returning to the problem.
  h.fire(h.get('btn-check-answer'), 'click');
  assert.deepEqual(JSON.parse(h.storage.get(STATS_KEY)), { total: 1, correct: 1 });
  assert.equal(h.errors.length, 0);
});

test('empty range is recoverable by selecting a single passage', () => {
  const h = boot();
  h.click('main-tab-vault');
  h.click('btn-hide-all');
  assert.equal(h.get('range-count').textContent, '0/26');
  assert.equal(h.get('quiz-problem-card').hidden, true);
  assert.equal(h.get('empty-vault-quiz-card').hidden, false);
  assert.ok(h.get('vault-list').children.every((row) => row.querySelector('button').disabled));
  h.click('main-tab-quiz');
  h.click('btn-empty-go-vault');
  const first = h.get('vault-list').children[0];
  h.toggle(first, true);
  assert.equal(h.get('range-count').textContent, '1/26');
  assert.equal(h.generated.at(-1).passageId, first.dataset.passageId);
  assert.equal(h.get('empty-vault-quiz-card').hidden, true);
  assert.equal(h.get('quiz-problem-card').hidden, false);
  h.click(first.querySelector('button'));
  assert.equal(h.get('input-view').hidden, true);
  assert.equal(h.document.activeElement, h.get('active-passage-title'));
  assert.equal(h.generated.at(-1).passageId, first.dataset.passageId);
  assert.equal(h.errors.length, 0);
});

test('existing storage keys preserve selected range and statistics across reloads', () => {
  const passages = require('../passages.js');
  const selectedIds = [passages[1].id, passages[4].id];
  const savedRange = Object.fromEntries(passages.map((passage) => [passage.id, selectedIds.includes(passage.id)]));
  const storage = new Map([
    [RANGE_KEY, JSON.stringify(savedRange)],
    [STATS_KEY, JSON.stringify({ total: 7, correct: 5 })],
  ]);
  const h = boot({ storage });
  assert.equal(h.get('range-count').textContent, '2/26');
  assert.equal(h.get('stat-total').textContent, '7');
  assert.equal(h.get('stat-correct').textContent, '5');
  assert.ok(selectedIds.includes(h.generated[0].passageId));
  h.choose(false);
  h.click('btn-check-answer');
  h.click('main-tab-vault');
  h.toggle(h.get('vault-list').children[0], true);

  const reloaded = boot({ storage });
  assert.equal(reloaded.get('stat-total').textContent, '8');
  assert.equal(reloaded.get('stat-correct').textContent, '5');
  assert.equal(reloaded.get('stat-accuracy').textContent, '63%');
  assert.equal(reloaded.get('range-count').textContent, '3/26');
  assert.deepEqual(reloaded.get('vault-list').children.filter((row) => row.querySelector('input').checked)
    .map((row) => row.dataset.passageId), [passages[0].id, ...selectedIds]);
  assert.deepEqual([...storage.keys()].sort(), [RANGE_KEY, STATS_KEY].sort());
});

test('Next resegments a single selected passage for both sentence and paragraph modes', async (t) => {
  const passages = require('../passages.js');
  for (const id of ['final-exam-29-01', 'lesson5-colorful-truth-ancient-sculptures']) {
    await t.test(id, () => {
      const savedRange = Object.fromEntries(passages.map((passage) => [passage.id, passage.id === id]));
      const h = boot({ storage: new Map([[RANGE_KEY, JSON.stringify(savedRange)]]) });
      assert.equal(h.get('range-count').textContent, '1/26');
      for (let round = 0; round < 5; round += 1) {
        const previous = h.generated.at(-1);
        h.choose();
        h.click('btn-check-answer');
        h.click('btn-next-problem');
        const current = h.generated.at(-1);
        assert.equal(current.passageId, id);
        // The harness uses a constant RNG, so a fresh random call alone is insufficient.
        assert.notEqual(current.variantKey, previous.variantKey);
        if (id.startsWith('lesson5-')) {
          assert.notEqual(current.rangeLabel, previous.rangeLabel);
          assert.notEqual(current.givenText, previous.givenText);
        } else {
          assert.equal(current.givenText, previous.givenText);
          assert.notEqual(current.cards.map((card) => card.text).join('\n'),
            previous.cards.map((card) => card.text).join('\n'));
        }
        assert.equal(h.get('feedback-panel').hidden, true);
        assert.equal(h.get('btn-check-answer').disabled, true);
        assert.equal(h.get('stat-total').textContent, String(round + 1));
      }
      assert.equal(h.errors.length, 0);
    });
  }
});

test('returning to a passage avoids its previous split after practicing another passage', () => {
  const h = boot();
  function practice(id) {
    h.click('main-tab-vault');
    const row = h.get('vault-list').children.find((item) => item.dataset.passageId === id);
    h.click(row.querySelector('button'));
    return h.generated.at(-1);
  }
  const first = practice('final-exam-29-01');
  practice('final-exam-29-02');
  const again = practice('final-exam-29-01');
  assert.equal(again.passageId, first.passageId);
  assert.notEqual(again.variantKey, first.variantKey);
  assert.equal(h.get('stat-total').textContent, '0');
  assert.equal(h.errors.length, 0);
});

test('corrupt or unavailable storage does not prevent practice', async (t) => {
  for (const [name, options, expectNotice] of [
    ['invalid JSON', { storage: new Map([[RANGE_KEY, '{broken'], [STATS_KEY, '{broken']]) }, true],
    ['invalid values', { storage: new Map([[RANGE_KEY, 'null'], [STATS_KEY, '{"total":-2,"correct":99}']]) }, false],
    ['blocked reads and writes', { blockRead: true, blockWrite: true }, true],
    ['write quota exhausted', { blockWrite: true }, false],
  ]) {
    await t.test(name, () => {
      const h = boot(options);
      assert.equal(h.get('range-count').textContent, '26/26');
      assert.equal(h.get('stat-total').textContent, '0');
      assert.equal(h.get('stat-correct').textContent, '0');
      assert.equal(h.get('storage-notice').hidden, !expectNotice);
      assert.equal(h.get('choices-grid').children.length, 5);
      h.choose();
      h.click('btn-check-answer');
      assert.equal(h.get('stat-total').textContent, '1');
      h.click('main-tab-vault');
      h.click('btn-hide-all');
      h.click('btn-show-all');
      assert.equal(h.get('range-count').textContent, '26/26');
      assert.equal(h.get('quiz-problem-card').hidden, false);
      if (options.blockWrite) assert.equal(h.get('storage-notice').hidden, false);
      assert.equal(h.errors.length, 0);
    });
  }
});

test('Enter on a focused tab or button is left to native activation', () => {
  const h = boot();
  h.choose();
  const enter = (id) => {
    h.get(id).focus();
    assert.equal(h.key(h.get(id), 'Enter').defaultPrevented, false);
  };
  enter('main-tab-vault');
  assert.equal(h.get('stat-total').textContent, '0');
  assert.equal(h.generated.length, 1);
  // Native activation is deliberately separate; this double does not synthesize it.
  h.click('main-tab-vault');
  assert.equal(h.get('input-view').hidden, false);
  h.click('main-tab-quiz');
  enter('btn-check-answer');
  assert.equal(h.get('stat-total').textContent, '0');
  h.click('btn-check-answer');
  assert.equal(h.get('stat-total').textContent, '1');
  enter('main-tab-quiz');
  enter('btn-next-problem');
  assert.equal(h.generated.length, 1);
  h.click('btn-next-problem');
  assert.equal(h.generated.length, 2);
  assert.equal(h.get('stat-total').textContent, '1');
});

test('keyboard shortcuts work outside controls, while input and repeat events are ignored', () => {
  const h = boot();
  assert.equal(h.key(h.document.body, '2').defaultPrevented, true);
  assert.equal(h.get('choices-grid').children[1].getAttribute('aria-pressed'), 'true');
  assert.equal(h.key(h.document.body, 'Enter', { repeat: true }).defaultPrevented, false);
  assert.equal(h.get('stat-total').textContent, '0');
  const input = h.get('vault-list').children[0].querySelector('input');
  assert.equal(h.key(input, 'Enter').defaultPrevented, false);
  assert.equal(h.key(h.document.body, 'Enter').defaultPrevented, true);
  assert.equal(h.get('stat-total').textContent, '1');
  h.key(h.get('main-tab-quiz'), 'ArrowRight');
  assert.equal(h.get('main-tab-vault').getAttribute('aria-selected'), 'true');
  assert.equal(h.document.activeElement, h.get('main-tab-vault'));
});
