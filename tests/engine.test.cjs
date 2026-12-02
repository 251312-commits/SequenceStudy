const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const passages = require('../passages.js');
const engine = require('../study-engine.js');

function compact(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function orderedText(problem) {
  return [problem.givenText].concat(problem.correctOrder.map(function (label) {
    return problem.cards.find(function (card) { return card.label === label; }).text;
  })).join(' ');
}

function seededRandom(seed) {
  let value = seed >>> 0;
  return function () {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

test('all 26 passages match the restored exam set and original lessons', function () {
  assert.equal(passages.length, 26);
  assert.equal(new Set(passages.map(function (passage) { return passage.id; })).size, 26);
  // Fingerprint after importing csat-passages-final-exam-restored.json with stable site IDs.
  assert.equal(
    createHash('sha256').update(JSON.stringify(passages)).digest('hex'),
    '5d8e7e1470e410750c67232178925bc5d28b3f6de63455e23514065590f08198'
  );
});

test('every built-in passage produces five unique choices and one accurate answer', function () {
  const originalData = JSON.stringify(passages);
  for (const passage of passages) {
    const prepared = engine.preparePassage(passage);
    assert.ok(prepared.segments.length >= 4, passage.id);
    const candidates = prepared.mode === 'multi'
      ? prepared.segments.slice(0, -3).map(function (_, index) {
        return prepared.segments.slice(index, index + 4).join(' ');
      })
      : [prepared.segments.join(' ')];

    for (let seed = 1; seed <= 50; seed += 1) {
      const problem = engine.generateProblem(passage, seededRandom(seed));
      assert.equal(problem.passageId, passage.id);
      assert.equal(problem.choices.length, 5);
      assert.equal(new Set(problem.choices.map(function (choice) { return choice.text; })).size, 5);
      assert.equal(problem.choices.filter(function (choice) { return choice.isCorrect; }).length, 1);
      assert.deepEqual(problem.cards.map(function (card) { return card.label; }), ['A', 'B', 'C']);
      assert.equal(new Set(problem.correctOrder).size, 3);
      assert.notEqual(problem.correctOrder.join(''), 'ABC');
      assert.ok(problem.givenText.trim());
      for (const card of problem.cards) {
        assert.ok(card.text.trim(), passage.id + ' has an empty card');
        assert.ok(!card.text.includes('(추가 문단 없음)'));
        assert.ok(!/^\([ABC]\)\s/.test(card.text), passage.id + ' retains a source label');
      }
      const correct = problem.choices.find(function (choice) { return choice.isCorrect; });
      assert.deepEqual(correct.order, problem.correctOrder);
      assert.equal(correct.text, problem.correctSequence);
      assert.ok(candidates.includes(orderedText(problem)), passage.id + ' lost or reordered text');
      problem.choices.forEach(function (choice, index) {
        assert.equal(choice.id, index);
        assert.deepEqual(choice.order.slice().sort(), ['A', 'B', 'C']);
      });
    }
  }
  assert.equal(JSON.stringify(passages), originalData, 'question generation mutated source data');
});

test('short multi-paragraph sources use complete sentences without placeholder paragraphs', function () {
  const passage = {
    id: 'fallback', title: 'Fallback', mode: 'multi',
    text: 'First sentence. Second sentence.\n\nThird sentence. Fourth sentence. Fifth sentence.',
  };
  const prepared = engine.preparePassage(passage);
  assert.equal(prepared.mode, 'single');
  assert.equal(prepared.segments.length, 5);
  const problem = engine.generateProblem(passage, function () { return 0; });
  assert.equal(orderedText(problem), compact(passage.text));
  assert.throws(function () {
    engine.generateProblem({ text: 'Only one. Only two. Only three.' });
  }, /4개 이상/);
  assert.throws(function () { engine.generateProblem({ text: '' }); }, /지문/);
});

test('sentence splitting preserves punctuation, abbreviations, initials, decimals, and URLs', function () {
  const text = 'Dr. Lee met E. M. Forster. He paid 3.14 dollars. “Why?” she asked. Visit https://example.com. Then go home.';
  const sentences = engine.extractSentences(text);
  assert.deepEqual(sentences, [
    'Dr. Lee met E. M. Forster.',
    'He paid 3.14 dollars.',
    '“Why?” she asked.',
    'Visit https://example.com.',
    'Then go home.',
  ]);
  assert.equal(sentences.join(' '), text);
  assert.deepEqual(engine.extractSentences('Wait... Next! Last?'), ['Wait...', 'Next!', 'Last?']);
  for (const passage of passages) {
    assert.equal(engine.extractSentences(passage.text).join(' '), compact(passage.text), passage.id);
  }
});

test('original exam labels are normalized according to the supplied connective evidence', function () {
  const cases = [
    ['final-exam-30-01', ['Moderation entails', 'It’s also important', 'Too much zinc']],
    ['final-exam-test1-19', ['A story, as opposed', 'In other words', 'Here’s a plot']],
    ['final-exam-test1-20', ['Over time', 'They were also shown', 'Most striking']],
  ];
  for (const [id, beginnings] of cases) {
    const source = passages.find(function (passage) { return passage.id === id; });
    const prepared = engine.preparePassage(source);
    assert.equal(prepared.mode, 'multi');
    beginnings.forEach(function (beginning, index) {
      assert.ok(prepared.segments[index + 1].startsWith(beginning), id);
    });
    // Normalization reorders complete paragraphs, without rewriting their wording.
    const originalParagraphs = engine.extractParagraphs(source.text).map(function (paragraph) {
      return paragraph.replace(/^\([ABC]\)\s+/, '');
    });
    assert.deepEqual(prepared.segments.slice().sort(), originalParagraphs.sort());
  }
});

test('the detached contrast sentence connects the failure example to the success example', function () {
  const source = passages.find(function (passage) { return passage.id === 'final-exam-28-03'; });
  const prepared = engine.preparePassage(source);
  assert.equal(prepared.mode, 'single');
  assert.ok(prepared.segments[0].startsWith('Much research in social psychology'));
  const contrastIndex = prepared.segments.findIndex(function (sentence) {
    return sentence.startsWith('In contrast, people');
  });
  assert.ok(contrastIndex > 0);
  assert.ok(prepared.segments[contrastIndex - 1].endsWith('mathematician.”'));
  assert.ok(prepared.segments[contrastIndex + 1].startsWith('So if someone aces'));
  // Every source sentence survives exactly once, including the detached one.
  assert.deepEqual(
    prepared.segments.slice().sort(),
    engine.extractSentences(source.text).sort()
  );
});

test('long lessons allow both first and last four-paragraph windows', function () {
  const passage = passages.find(function (item) { return item.id.startsWith('lesson4-'); });
  const prepared = engine.preparePassage(passage);
  const first = engine.generateProblem(passage, function () { return 0; });
  const last = engine.generateProblem(passage, function () { return 0.999999; });
  assert.equal(orderedText(first), prepared.segments.slice(0, 4).join(' '));
  assert.equal(orderedText(last), prepared.segments.slice(-4).join(' '));
  assert.throws(function () { engine.generateProblem(passage, function () { return NaN; }); }, /난수/);
});

test('sentence boundaries vary while preserving every sentence in balanced groups', function () {
  for (const remainingCount of [7, 8]) {
    const sentences = ['Given sentence.'].concat(Array.from({ length: remainingCount }, function (_, index) {
      return 'Sentence ' + (index + 1) + '.';
    }));
    const passage = { id: 'sentence-variants', mode: 'single', text: sentences.join(' ') };
    const patterns = new Set();
    for (let roll = 0; roll < 60; roll += 1) {
      const problem = engine.generateProblem(passage, function () { return roll / 60; });
      const parts = problem.correctOrder.map(function (label) {
        return problem.cards.find(function (card) { return card.label === label; }).text;
      });
      const counts = parts.map(function (part) { return engine.extractSentences(part).length; });
      patterns.add(counts.join('/'));
      assert.equal(problem.givenText, sentences[0]);
      assert.equal(orderedText(problem), passage.text);
      assert.equal(counts.reduce(function (sum, count) { return sum + count; }, 0), remainingCount);
      assert.ok(Math.min(...counts) >= 1);
      assert.ok(Math.max(...counts) - Math.min(...counts) <= 2);
      assert.equal(problem.variantKey, 'single:' + counts.join(','));
    }
    for (const pattern of remainingCount === 7 ? ['3/2/2', '2/3/2', '2/2/3'] : ['2/3/3', '3/2/3', '3/3/2']) {
      assert.ok(patterns.has(pattern), 'missing sentence split ' + pattern);
    }
    assert.throws(function () {
      engine.generateProblem(passage, function () { return 1; });
    }, /난수/);
  }
});

test('an eleven-paragraph passage can select every contiguous four-paragraph window', function () {
  const paragraphs = Array.from({ length: 11 }, function (_, index) { return 'Paragraph ' + (index + 1) + '.'; });
  const passage = { id: 'eleven-paragraphs', mode: 'auto', text: paragraphs.join('\n\n') };
  for (let start = 0; start < 8; start += 1) {
    const problem = engine.generateProblem(passage, function () { return start / 8; });
    assert.equal(problem.variantKey, 'multi:' + start);
    assert.equal(problem.rangeLabel, (start + 1) + '–' + (start + 4) + '문단 · 전체 11문단');
    assert.equal(orderedText(problem), paragraphs.slice(start, start + 4).join(' '));
  }
});

test('another segmentation is selected without rerolling even when the random value repeats', function () {
  const examples = [
    { id: 'single-repeat', mode: 'single', text: 'Given. One. Two. Three. Four. Five. Six. Seven.' },
    { id: 'multi-repeat', mode: 'auto', text: 'One.\n\nTwo.\n\nThree.\n\nFour.\n\nFive.' },
  ];
  for (const passage of examples) {
    const original = JSON.stringify(passage);
    let previous = null;
    for (let turn = 0; turn < 20; turn += 1) {
      let calls = 0;
      const problem = engine.generateProblem(passage, function () {
        calls += 1;
        assert.ok(calls < 20, 'segmentation must not retry indefinitely');
        return 0;
      }, previous);
      assert.notEqual(problem.variantKey, previous);
      assert.equal(problem.choices.filter(function (choice) { return choice.isCorrect; }).length, 1);
      previous = problem.variantKey;
    }
    assert.equal(JSON.stringify(passage), original);
  }
});

test('a sole segmentation stays valid and its key is independent of answer-card shuffling', function () {
  for (const passage of [
    { mode: 'single', text: 'Given. One. Two. Three.' },
    { mode: 'auto', text: 'Given.\n\nOne.\n\nTwo.\n\nThree.' },
  ]) {
    const first = engine.generateProblem(passage, function () { return 0; });
    const next = engine.generateProblem(passage, function () { return 0.999999; }, first.variantKey);
    assert.equal(next.variantKey, first.variantKey);
    assert.equal(orderedText(first), compact(passage.text));
    assert.equal(orderedText(next), compact(passage.text));
    assert.notDeepEqual(next.correctOrder, first.correctOrder);
    assert.ok(next.cards.every(function (card) { return card.text.trim(); }));
  }
});

test('the same modules load in a browser context without Node or DOM dependencies', function () {
  const context = vm.createContext({});
  for (const filename of ['passages.js', 'study-engine.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', filename), 'utf8'), context);
  }
  assert.equal(context.SequenceStudyPassages.length, 26);
  const problem = context.SequenceStudyEngine.generateProblem(context.SequenceStudyPassages[0]);
  assert.equal(problem.choices.length, 5);
});
