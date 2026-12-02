/* Question generation is independent of the page and never changes source passages. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SequenceStudyEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const LABELS = ['A', 'B', 'C'];
  const PERMUTATIONS = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2],
    [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];

  // These three sources are already shuffled exam questions, not continuous prose.
  // The study order below follows the connective evidence in the supplied text;
  // it has not been checked against an external answer key. Source data stay intact.
  const SOURCE_ORDERS = {
    // Moderation → vitamin C → "also" / zinc → "Too much zinc, however".
    'final-exam-30-01': ['C', 'A', 'B'],
    // Define plot → "In other words" / story example → contrasting plot example.
    'final-exam-test1-19': ['C', 'B', 'A'],
    // Introduce the experiment → "They were also shown" → "Most striking" / conclusion.
    'final-exam-test1-20': ['B', 'C', 'A'],
  };

  function compact(text) {
    return text.replace(/\s+/g, ' ').trim();
  }

  function extractParagraphs(text) {
    const normalized = String(text || '').replace(/\r\n?/g, '\n').trim();
    if (!normalized) return [];
    let paragraphs = normalized.split(/\n\s*\n+/).map(compact).filter(Boolean);
    if (paragraphs.length === 1 && normalized.indexOf('\n') !== -1) {
      paragraphs = normalized.split(/\n+/).map(compact).filter(Boolean);
    }
    return paragraphs;
  }

  function extractSentences(text) {
    const normalized = compact(String(text || ''));
    if (!normalized) return [];
    const protectedDots = new Set();

    function protectMatches(pattern, trimTrailingPunctuation) {
      let match;
      while ((match = pattern.exec(normalized)) !== null) {
        const value = trimTrailingPunctuation
          ? match[0].replace(/[.!?,;:)'"”’\]}]+$/, '')
          : match[0];
        for (let offset = 0; offset < value.length; offset += 1) {
          if (value[offset] === '.') protectedDots.add(match.index + offset);
        }
      }
    }

    protectMatches(/\b(?:https?:\/\/|www\.)[^\s<]+/gi, true);
    protectMatches(/\b(?:e\.g\.|i\.e\.|etc\.|vs\.|Dr\.|Mr\.|Mrs\.|Ms\.|Prof\.|Sr\.|Jr\.|St\.|Fig\.|No\.|vol\.|approx\.|est\.|dept\.|inc\.|corp\.|ltd\.|a\.m\.|p\.m\.)(?=\s|[)'"”’\]}]|$)/gi);
    protectMatches(/\b(?:[A-Z]\.){2,}/g);
    protectMatches(/\b[A-Z]\.(?=\s+(?:[A-Z]\.|[A-Z][a-z]))/g);
    for (let index = 1; index < normalized.length - 1; index += 1) {
      if (normalized[index] === '.' && /\d/.test(normalized[index - 1]) && /\d/.test(normalized[index + 1])) {
        protectedDots.add(index);
      }
    }

    // A forward scan also works in browsers without regular-expression lookbehind.
    const sentences = [];
    let start = 0;
    for (let index = 0; index < normalized.length; index += 1) {
      const character = normalized[index];
      if (!/[.!?…]/.test(character) || (character === '.' && protectedDots.has(index))) continue;
      let end = index + 1;
      while (end < normalized.length && /[.!?…]/.test(normalized[end])) end += 1;
      const punctuationEnd = end;
      while (end < normalized.length && /[)'"”’\]}]/.test(normalized[end])) end += 1;
      if (end < normalized.length && !/\s/.test(normalized[end])) continue;
      let next = end;
      while (next < normalized.length && /\s/.test(normalized[next])) next += 1;
      // Keep a lowercase speech attribution with its quote: “Why?” she asked.
      if (/["'”’]/.test(normalized.slice(punctuationEnd, end)) && /[a-z]/.test(normalized[next] || '')) continue;
      const sentence = normalized.slice(start, end).trim();
      if (sentence) sentences.push(sentence);
      start = end;
      while (start < normalized.length && /\s/.test(normalized[start])) start += 1;
      index = start - 1;
    }
    const remainder = normalized.slice(start).trim();
    if (remainder) sentences.push(remainder);
    return sentences;
  }

  function studyTextFor(passage) {
    const source = passage.text;
    const order = SOURCE_ORDERS[passage.id];
    if (order) {
      const paragraphs = extractParagraphs(source);
      if (paragraphs.length === 4) {
        const labeled = {};
        paragraphs.slice(1).forEach(function (paragraph) {
          const match = /^\(([ABC])\)\s+([\s\S]+)$/.exec(paragraph);
          if (match) labeled[match[1]] = match[2];
        });
        if (Object.keys(labeled).length === 3) {
          return [paragraphs[0]].concat(order.map(function (label) { return labeled[label]; })).join('\n\n');
        }
      }
    }

    if (passage.id === 'final-exam-28-03') {
      const paragraphs = extractParagraphs(source);
      const insertion = 'In contrast, people will typically show the precise opposite pattern for their successes and will interpret those events as being of outsize importance.';
      const anchor = 'So if someone aces a calculus test,';
      // This source has a detached insertion sentence. Its contrast follows the
      // failure example and introduces the success example beginning with "So".
      if (paragraphs.length === 2 && paragraphs[0] === insertion && paragraphs[1].split(anchor).length === 2) {
        return paragraphs[1].replace(anchor, insertion + ' ' + anchor);
      }
    }
    return source;
  }

  function preparePassage(passage) {
    if (!passage || typeof passage.text !== 'string' || !passage.text.trim()) {
      throw new Error('출제할 지문이 없다.');
    }
    const studyText = studyTextFor(passage);
    const paragraphs = extractParagraphs(studyText);
    let mode = passage.mode !== 'single' && paragraphs.length >= 4 ? 'multi' : 'single';
    let segments = mode === 'multi' ? paragraphs : extractSentences(studyText);
    if (Array.isArray(passage.customSegments) && passage.customSegments.length > 0) {
      const custom = passage.customSegments.filter(function (part) {
        return typeof part === 'string' && part.trim();
      }).map(compact);
      if (custom.length >= 4) {
        segments = custom;
      } else {
        mode = 'single';
        segments = extractSentences(custom.join(' '));
      }
    }
    if (segments.length < 4) {
      throw new Error('순서 문제를 만들려면 문장이나 문단이 4개 이상 필요하다.');
    }
    return { mode: mode, segments: segments };
  }

  function randomIndex(length, rng) {
    const value = rng();
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value >= 1) {
      throw new Error('난수는 0 이상 1 미만이어야 한다.');
    }
    return Math.floor(value * length);
  }

  function shuffle(items, rng) {
    const copy = items.slice();
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const target = randomIndex(index + 1, rng);
      const value = copy[index];
      copy[index] = copy[target];
      copy[target] = value;
    }
    return copy;
  }

  function sequenceText(order) {
    return order.map(function (label) { return '(' + label + ')'; }).join(' → ');
  }

  function chooseVariant(variants, previousVariant, rng) {
    const alternatives = variants.filter(function (variant) {
      return variant.key !== previousVariant;
    });
    const candidates = alternatives.length ? alternatives : variants;
    return candidates[randomIndex(candidates.length, rng)];
  }

  function sentenceVariants(total) {
    const variants = [];
    const minimum = Math.max(1, Math.floor(total / 3) - 1);
    const maximum = Math.ceil(total / 3) + 1;
    // Vary both cut points while keeping all three groups reasonably balanced.
    for (let first = minimum; first <= maximum; first += 1) {
      for (let second = minimum; second <= maximum; second += 1) {
        const third = total - first - second;
        const sizes = [first, second, third];
        if (third < 1 || Math.max(...sizes) - Math.min(...sizes) > 2) continue;
        variants.push({ key: 'single:' + sizes.join(','), sizes: sizes });
      }
    }
    return variants;
  }

  function generateProblem(passage, rng = Math.random, previousVariant = null) {
    const prepared = preparePassage(passage);
    const segments = prepared.segments;
    let givenText;
    let orderedParts;
    let rangeLabel;
    let variant;

    if (prepared.mode === 'multi') {
      const variants = segments.slice(0, -3).map(function (_, start) {
        return { key: 'multi:' + start, start: start };
      });
      variant = chooseVariant(variants, previousVariant, rng);
      const start = variant.start;
      givenText = segments[start];
      orderedParts = segments.slice(start + 1, start + 4);
      rangeLabel = (start + 1) + '–' + (start + 4) + '문단 · 전체 ' + segments.length + '문단';
    } else {
      givenText = segments[0];
      const remaining = segments.slice(1);
      variant = chooseVariant(sentenceVariants(remaining.length), previousVariant, rng);
      let cursor = 0;
      orderedParts = variant.sizes.map(function (size) {
        const part = remaining.slice(cursor, cursor + size).join(' ');
        cursor += size;
        return part;
      });
      rangeLabel = '전체 ' + segments.length + '문장';
    }

    // Choose directly from the five non-identity arrangements; no retry loop.
    const arrangement = PERMUTATIONS[1 + randomIndex(5, rng)];
    const cards = LABELS.map(function (label, index) {
      return { label: label, text: orderedParts[arrangement[index]] };
    });
    const correctOrder = [0, 1, 2].map(function (originalIndex) {
      return LABELS[arrangement.indexOf(originalIndex)];
    });
    const wrongOrders = PERMUTATIONS.map(function (permutation) {
      return permutation.map(function (index) { return LABELS[index]; });
    }).filter(function (order) { return order.join('') !== correctOrder.join(''); });
    const orders = shuffle([correctOrder].concat(shuffle(wrongOrders, rng).slice(0, 4)), rng);
    const choices = orders.map(function (order, index) {
      return {
        id: index,
        symbol: ['①', '②', '③', '④', '⑤'][index],
        text: sequenceText(order),
        order: order.slice(),
        isCorrect: order.join('') === correctOrder.join(''),
      };
    });

    return {
      passageId: passage.id,
      passageTitle: passage.title,
      givenText: givenText,
      givenLabel: prepared.mode === 'multi' ? '주어진 글' : '주어진 문장',
      cards: cards,
      choices: choices,
      correctOrder: correctOrder,
      correctSequence: sequenceText(correctOrder),
      rangeLabel: rangeLabel,
      variantKey: variant.key,
    };
  }

  return {
    extractParagraphs: extractParagraphs,
    extractSentences: extractSentences,
    preparePassage: preparePassage,
    generateProblem: generateProblem,
  };
});
