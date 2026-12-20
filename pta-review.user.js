// ==UserScript==
// @name         PTA 题集重练
// @namespace    local.pta.review
// @version      0.9.0
// @description  直接在指定 PTA 题集原有的答题和评测界面中重新练习。
// @match        https://pintia.cn/problem-sets/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_addValueChangeListener
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @run-at       document-idle
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  function setIdForPath(path) {
    const id = path.match(/^\/problem-sets\/(\d+)(?:\/|$)/)?.[1];
    return id || null;
  }

  const keyPrefix = id => `pta-review:${id}:`;
  const roundKey = id => `${keyPrefix(id)}round`;
  const practiceSetting = id => `${keyPrefix(id)}native-review`;
  const hiddenAttribute = 'data-pta-review-hidden';
  const choiceSelector = 'input[type="radio"], input[type="checkbox"]';
  const blankSelector = 'input[type="text"], input[type="number"], input:not([type])';
  const editorSelector = '.cm-editor, .CodeMirror, .monaco-editor';
  const cardSelector = '[data-problem-id], [data-question-id], .question-item, ' +
    'div.pt-2.pl-4[class*="scroll-mt-"][id], div[class*="pc-x"].pt-2.pl-4[class*="scroll-mt-"]';
  const listSelector = '#exam-app .flex.flex-col.m-4.mb-0.flex-1';
  const resultSelector = '.space-y-4.text-sm.bg-bg-light.p-4.rounded-lg, .grid.text-sm.bg-bg-light.p-4.rounded-lg, ' +
    '[data-testid="problem-result"], [data-testid="answer-result"], .submission-result';
  const answerHeading = /^(?:正确答案|标准答案|参考答案|正确选项|答案)(?:\s*[：:]|$)/;
  const reasonHeading = /^(?:答案解析|题目解析|参考解析|解析|解题思路)(?:\s*[：:]|$)/;
  const reviewBoundary = /(?:正确答案|标准答案|参考答案|正确选项|答案解析|题目解析|参考解析|解析|解题思路|得分|你的答案|我的答案)\s*[：:]/;
  const promptSelector = '.pc-text-raw.text-xs.ellipsis, [data-testid="problem-title"], h1, h2, h3';

  const get = (key, fallback) => GM_getValue(key, fallback);
  const set = (key, value) => GM_setValue(key, value);
  let activeSet = setIdForPath(location.pathname);
  let currentRound = get(roundKey(activeSet), '');
  const progressPrefix = () => `${keyPrefix(activeSet)}progress:`;
  const roundPrefix = round => round ? `${progressPrefix()}${round}:` : progressPrefix();
  const progressKey = key => `${roundPrefix(currentRound)}${key}`;
  const clean = value => String(value ?? '').replace(/\r\n?/g, '\n').trim();
  function hash(value) {
    let code = 2166136261;
    for (const char of value) {
      code = Math.imul(code ^ char.codePointAt(0), 16777619);
    }
    return (code >>> 0).toString(36);
  }

  function findCards() {
    const list = document.querySelector(listSelector);
    const listed = list ? [...list.children].filter(card =>
      card.querySelector(promptSelector)) : [];
    const explicit = [...document.querySelectorAll(cardSelector)]
      .filter(card => !card.querySelector(cardSelector));
    const cards = [...new Set([...listed, ...explicit])].filter(card =>
      !explicit.some(other => other !== card && card.contains(other)));
    if (cards.length) return cards;

    const main = document.querySelector('#exam-app main, main, [role="main"]');
    // A single-question layout can omit the wrapper used by the exam list.
    return main && /\/problems\/\d+(?:\/|$)/.test(location.pathname) ? [main] : [];
  }

  function choiceCode(input, index) {
    const label = input.labels?.[0] ?? input.closest('label');
    const caption = clean(label?.textContent);
    const adjacentText = input.nextSibling?.nodeType === Node.TEXT_NODE ? clean(input.nextSibling.textContent) : '';
    const binary = [adjacentText, caption, input.value].find(value => /^(?:T|F|true|false|正确|错误|对|错)$/i.test(value));
    if (binary) return /^(?:T|true|正确|对)$/i.test(binary) ? 'T' : 'F';
    const letter = caption.match(/^\s*([A-Z])[.．、:：)）\s]/i)?.[1];
    if (letter) return letter.toUpperCase();
    return String.fromCharCode(65 + index);
  }

  function makeQuestion(card) {
    const choices = [...card.querySelectorAll(choiceSelector)];
    const programFill = /\/exam\/problems\/type\/5(?:\/|$)/.test(location.pathname);
    const blanks = [...card.querySelectorAll(blankSelector)]
      .filter(input => !input.closest('[role="search"]') &&
        (!input.closest(editorSelector) || (programFill && input.parentElement.matches('span.inline-flex'))));
    const inputs = choices.length ? choices : blanks;
    if (choices.length < 2 && (choices.length || !blanks.length)) return null;
    if (choices.length && new Set(choices.map(input => input.name).filter(Boolean)).size > 1) return null;
    if (!choices.length && !programFill && card.querySelector(editorSelector)) return null;

    const type = choices.length ? (choices[0].type === 'checkbox' ? 'multi' : 'single') : 'blank';
    const title = clean(card.querySelector(promptSelector)?.textContent);
    const number = title.match(/^\d+(?:[-–－.]\d+)+/)?.[0];
    const stem = clean(card.querySelector('.rendered-markdown, [data-testid="problem-description"], p')?.textContent);
    const nativeId = card.getAttribute('data-problem-id') || card.getAttribute('data-question-id') ||
      card.id.match(/^\d{8,}$/)?.[0] || location.pathname.match(/\/problems\/(\d+)(?:\/|$)/)?.[1];
    const category = location.pathname.match(/\/problems\/([a-z][a-z0-9_-]*)/i)?.[1] ?? type;
    const key = nativeId ? `id:${nativeId}` : `${category}:${number ?? ''}:${hash(stem || title)}`;
    const codes = choices.map(choiceCode);
    if (new Set(codes).size !== codes.length) return null;
    return { card, inputs, type, key, codes, programFill };
  }

  function parseAnswer(question, value) {
    const text = clean(value);
    if (!text) return null;
    if (question.type === 'blank') {
      const values = question.inputs.length === 1 ? [text] : text.split('\n').map(clean);
      return values.length === question.inputs.length && values.every(Boolean) ? values : null;
    }
    const verdict = /^(t|true|正确|对|√)$/i.test(text) ? 'T' :
      /^(f|false|错误|错|×)$/i.test(text) ? 'F' : null;
    const codes = verdict && question.codes.includes(verdict) ? [verdict] :
      [...new Set(text.toUpperCase().replace(/[\s,，、;；]+/g, ''))];
    if (!codes.every(code => question.codes.includes(code))) return null;
    if (question.type === 'single' && codes.length !== 1) return null;
    return codes.sort();
  }

  function nativeAnswer(question) {
    if (question.type === 'blank') return question.inputs.map(input => clean(input.value));
    return question.codes.filter((_, index) => question.inputs[index].checked).sort();
  }

  function answerText(question, values) {
    return values.join(question.type === 'blank' ? '\n' : '、');
  }

  function resultNodes(card) {
    const candidates = [...card.querySelectorAll(resultSelector)];
    for (const node of card.querySelectorAll('span, p, div, strong, b, dt, h4, h5')) {
      if (node.children.length > 1 || node.closest('.rendered-markdown, label')) continue;
      const text = clean(node.textContent);
      const heading = answerHeading.test(text) || reasonHeading.test(text);
      if (!heading && !/^(?:答案正确|答案错误|部分正确)$/.test(text)) continue;
      candidates.push(node);
      if (heading && !/[：:]\s*\S/.test(text)) {
        const next = node.nextElementSibling;
        if (next && !next.matches('button, a') && !next.querySelector(promptSelector) &&
          !answerHeading.test(clean(next.textContent)) && !reasonHeading.test(clean(next.textContent))) {
          candidates.push(next);
        }
      }
    }
    return [...new Set(candidates)].filter(node => !node.querySelector(`${choiceSelector}, ${blankSelector}`));
  }

  function reviewText(node) {
    // textContent retains text after the old result panel has been hidden.
    const texts = [...node.childNodes].map(child => clean(child.textContent)).filter(Boolean);
    return texts.join(node.matches('ul, ol, pre, .rendered-markdown') ? '\n' : ' ');
  }

  function reviewSection(results, heading) {
    for (const node of results) {
      for (const part of [node, ...node.querySelectorAll('span, p, div, strong, b, dt, h4, h5')]) {
        const text = reviewText(part);
        const title = text.match(heading);
        if (!title) continue;
        const inline = clean(text.slice(title[0].length).replace(/^[：:]\s*/, '').split(reviewBoundary)[0]);
        if (inline) return inline;

        const sibling = part.nextElementSibling;
        if (sibling && !sibling.matches('button, a') &&
          !sibling.querySelector(`${choiceSelector}, ${blankSelector}, ${promptSelector}`)) {
          const separate = reviewText(sibling);
          if (separate && !answerHeading.test(separate) && !reasonHeading.test(separate)) return separate;
        }
      }
    }
    return '';
  }

  const verdictPattern = /^(?:答案正确|答案错误|部分正确|部分错误)$/;
  const submissionPattern = /^(?:提交|提交本题|提交答案|递交评测|提交评测|保存作答|保存答案)$/;
  const style = document.createElement('style');
  style.textContent = `
    [${hiddenAttribute}] { display: none !important; }
    .pta-review-check-row { display: flex; align-items: center; gap: .5rem; margin: .5rem 0 .75rem; }
    .pta-review-check { padding: .25rem .75rem; border-radius: .375rem; font: inherit;
      color: white !important; background: #1c80f2 !important; opacity: 1 !important; }
    .pta-review-check:not(:disabled):hover { background: #166dce !important; }
    .pta-review-check:not(:disabled) { cursor: pointer; }
    .pta-review-check:disabled { background: #6b7280 !important; opacity: 1 !important; cursor: not-allowed; }
    .pta-review-copy { padding: .25rem .65rem; color: #1c80f2; cursor: pointer; }
    .pta-review-copy:hover { text-decoration: underline; }
    .pta-review-reference { color: #16834c; }
  `;
  document.head.append(style);

  const activeInputs = new WeakMap();
  let practicing = get(practiceSetting(activeSet), true);
  let questions = [];
  let page = '';
  let timer;

  function textNodes(root) {
    const nodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  }

  function findVerdict(results) {
    for (const block of results) {
      const node = textNodes(block).find(text => verdictPattern.test(clean(text.data)));
      if (node) return node;
    }
    return null;
  }

  function findScore(results) {
    for (const block of results) {
      if (!block.textContent.includes('得分')) continue;
      for (const node of textNodes(block)) {
        const value = clean(node.data);
        if (/^\d+(?:\.\d+)?\s*分$/.test(value)) return node;
        if (/^\d+(?:\.\d+)?$/.test(value) && /^\d+(?:\.\d+)?\s*分$/.test(clean(node.parentElement?.textContent))) {
          return node;
        }
      }
    }
    return null;
  }

  function capture(question) {
    question.oldValues = nativeAnswer(question);
    question.inputsAtRest = question.inputs.map(input => ({
      disabled: input.disabled,
      readonly: input.readOnly,
      checked: input.checked,
      value: input.value,
      fieldset: input.closest('fieldset[disabled]'),
      label: input.labels?.[0] ?? input.closest('label'),
    }));
    question.inputsAtRest.forEach(original => {
      original.lockedCursor = original.label?.classList.contains('cursor-not-allowed');
      original.pointingCursor = original.label?.classList.contains('cursor-pointer');
    });
    question.results = resultNodes(question.card);
    question.verdict = findVerdict(question.results);
    question.oldVerdict = question.verdict?.data;
    question.score = findScore(question.results);
    question.oldScore = question.score?.data;

    const published = reviewSection(question.results, answerHeading);
    question.expected = parseAnswer(question, published);
    question.hasPublishedAnswer = Boolean(question.expected);
    if (!question.expected && clean(question.oldVerdict) === '答案正确' &&
      question.oldValues.length && question.oldValues.every(Boolean)) {
      question.expected = question.oldValues;
    }
    const headerScore = clean(question.card.querySelector(promptSelector)?.parentElement?.textContent)
      .match(/(?:分数|满分)\s*[：:]?\s*(\d+(?:\.\d+)?)/)?.[1];
    question.fullScore = headerScore ?? (
      clean(question.oldVerdict) === '答案正确' ? clean(question.oldScore).match(/\d+(?:\.\d+)?/)?.[0] : undefined
    );
    question.inputs.forEach(input => activeInputs.set(input, question));
  }

  function readDraft(question) {
    if (question.type === 'blank') return question.inputs.map(input => input.value);
    return nativeAnswer(question);
  }

  function isComplete(question, draft) {
    if (!draft.length || !draft.every(value => clean(value))) return false;
    return question.type !== 'blank' || draft.length === question.inputs.length;
  }

  function equal(left, right) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }

  function setInputValue(input, value) {
    const property = input.matches(choiceSelector) ? 'checked' : 'value';
    // Bypass React's instance value tracker. PTA's form state must stay as it was.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, property)?.set;
    if (setter) setter.call(input, value);
    else input[property] = value;
  }

  function render(question) {
    const { draft = [], completed } = get(progressKey(question.key), {});
    const reveal = Boolean(completed && equal(completed, draft));
    question.inputs.forEach((input, index) => {
      const original = question.inputsAtRest[index];
      if (original.fieldset && original.fieldset.disabled !== reveal) original.fieldset.disabled = reveal;
      if (input.disabled !== reveal) input.disabled = reveal;
      if (original.label && original.lockedCursor) {
        original.label.classList.toggle('cursor-not-allowed', reveal);
        original.label.classList.toggle('cursor-pointer', !reveal || original.pointingCursor);
      }
      if (question.type === 'blank') {
        const nextValue = draft[index] ?? '';
        if (input.value !== nextValue) setInputValue(input, nextValue);
        if (input.readOnly !== reveal) input.readOnly = reveal;
      } else {
        const checked = draft.includes(question.codes[index]);
        if (input.checked !== checked) setInputValue(input, checked);
      }
    });
    updateCheckButton(question, draft, reveal);
    question.results.forEach(node => node.toggleAttribute(hiddenAttribute, !reveal));
    if (!question.verdict) return;
    let verdict = question.oldVerdict;
    let score = question.oldScore;
    let reference = '';
    const answer = question.type === 'blank' ? draft.map(clean) : draft;
    if (reveal && question.expected) {
      const correct = equal(answer, question.expected);
      verdict = correct ? '答案正确' : '答案错误';
      if (!correct && question.programFill) {
        verdict = question.hasPublishedAnswer ? '与标准答案不同' : '与已通过的填法不同';
        reference = '（参考答案：' + answerText(question, question.expected).replace(/\n/g, '、') + '）';
        if (score) score = score.replace(/\d+(?:\.\d+)?\s*分?/, '—');
      } else if (!correct) {
        reference = '（正确答案：' + answerText(question, question.expected).replace(/\n/g, '、') + '）';
      }
      const value = correct ? question.fullScore : question.programFill ? undefined : '0';
      if (score && value !== undefined) score = score.replace(/\d+(?:\.\d+)?/, value);
    } else if (reveal && !equal(answer, question.oldValues)) {
      verdict = '原评测结果：' + clean(question.oldVerdict);
    }
    if (question.verdict.data !== verdict) question.verdict.data = verdict;
    if (question.score && question.score.data !== score) question.score.data = score;
    renderReference(question, reference);
  }

  function renderReference(question, reference) {
    if (!reference) {
      question.reference?.remove();
      return;
    }
    if (!question.reference) {
      question.reference = document.createElement('span');
      question.reference.className = 'pta-review-reference';
    }
    if (question.reference.parentNode !== question.verdict.parentNode) question.verdict.after(question.reference);
    if (question.reference.textContent !== reference) question.reference.textContent = reference;
  }

  function questionText(question) {
    const { draft = readDraft(question) } = get(progressKey(question.key), {});
    const clone = question.card.cloneNode(true);
    const originals = [...question.card.querySelectorAll('*')];
    const copies = [...clone.querySelectorAll('*')];
    const copyOf = new Map(originals.map((node, index) => [node, copies[index]]));
    question.results.forEach(result => copyOf.get(result)?.remove());
    copyOf.get(question.check?.row)?.remove();

    question.inputs.forEach((input, index) => {
      const field = copyOf.get(input);
      if (!field) return;
      if (question.type === 'blank') {
        const suffix = input.nextElementSibling;
        if (suffix && /^\d+(?:\.\d+)?\s*分$/.test(clean(suffix.textContent))) copyOf.get(suffix)?.remove();
        field.replaceWith(`@${draft[index] ?? ''}@`);
      } else {
        field.remove();
      }
    });
    clone.querySelectorAll('button, input, select, textarea, style, script, .cm-gutters, .cm-announced, .cm-widgetBuffer, .pta-review-reference')
      .forEach(node => node.remove());
    clone.querySelectorAll('img').forEach(node => node.replaceWith(node.getAttribute('alt') ?? ''));
    clone.querySelectorAll('br').forEach(node => node.replaceWith('\n'));

    const codeBlocks = [];
    for (const block of clone.querySelectorAll('.cm-content, pre')) {
      if (!clone.contains(block)) continue;
      const lines = [...block.querySelectorAll('.cm-line')];
      const code = lines.length ? lines.map(line => line.textContent).join('\n') : block.textContent;
      const marker = `\u0000${codeBlocks.length}\u0000`;
      codeBlocks.push(code);
      block.replaceWith(`\n${marker}\n`);
    }
    clone.querySelectorAll('div, p, label, li, tr, h1, h2, h3, h4').forEach(node => node.after('\n'));
    const prompt = clone.textContent.trim().replace(/\n(?:[ \t]*\n){2,}/g, '\n\n')
      .replace(/\u0000(\d+)\u0000/g, (_marker, index) => '```\n' + codeBlocks[index] + '\n```');
    if (question.type === 'blank') return prompt;
    return `${prompt}\n\n我的答案：${answerText(question, draft) || '未作答'}`;
  }

  function updateCheckButton(question, draft, reveal) {
    if (!question.check) {
      const row = document.createElement('div');
      row.className = 'pta-review-check-row text-sm';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pta-review-check';
      button.textContent = '检查';
      button.addEventListener('click', () => finish(question));
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'pta-review-copy';
      copy.textContent = '复制';
      copy.title = '复制题目和我的作答';
      copy.addEventListener('click', () => {
        GM_setClipboard(questionText(question), 'text');
        copy.textContent = '已复制';
        window.clearTimeout(question.check.copyTimer);
        question.check.copyTimer = window.setTimeout(() => { copy.textContent = '复制'; }, 1000);
      });
      row.append(button, copy);
      question.check = { row, button };
    }
    const { row, button } = question.check;
    if (!row.isConnected) {
      const panel = question.results.find(node => node.matches(resultSelector) && node.isConnected);
      if (panel) panel.before(row);
      else question.card.append(row);
    }
    button.toggleAttribute(hiddenAttribute, reveal);
    const disabled = reveal || !isComplete(question, draft);
    if (button.disabled !== disabled) button.disabled = disabled;
  }

  function finish(question) {
    const record = get(progressKey(question.key), {});
    if (record.completed) return;
    const draft = record.draft ?? readDraft(question);
    if (!isComplete(question, draft)) return;
    set(progressKey(question.key), { draft, completed: draft });
    render(question);
  }

  function restore(question) {
    question.check?.row.remove();
    question.reference?.remove();
    question.inputs.forEach((input, index) => {
      const original = question.inputsAtRest[index];
      if (original.fieldset) original.fieldset.disabled = true;
      input.disabled = original.disabled;
      input.readOnly = original.readonly;
      if (original.label && original.lockedCursor) {
        original.label.classList.add('cursor-not-allowed');
        original.label.classList.toggle('cursor-pointer', Boolean(original.pointingCursor));
      }
      setInputValue(input, question.type === 'blank' ? original.value : original.checked);
      activeInputs.delete(input);
    });
    question.results.forEach(node => node.removeAttribute(hiddenAttribute));
    if (question.verdict) question.verdict.data = question.oldVerdict;
    if (question.score) question.score.data = question.oldScore;
  }

  function targetInput(target) {
    if (!(target instanceof Element)) return null;
    return target.closest('input') ?? target.closest('label')?.control ?? null;
  }

  window.addEventListener('click', event => {
    const input = targetInput(event.target);
    const question = activeInputs.get(input);
    if (question && question.type !== 'blank') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (input.disabled) return;

      const code = question.codes[question.inputs.indexOf(input)];
      const { draft = [] } = get(progressKey(question.key), {});
      const next = question.type === 'single' ? [code] :
        draft.includes(code) ? draft.filter(value => value !== code) : [...draft, code].sort();
      set(progressKey(question.key), { draft: next });
      window.setTimeout(() => {
        if (activeInputs.get(input) !== question) return;
        if (question.type === 'multi') input.focus({ preventScroll: true });
        render(question);
      });
      return;
    }

    const button = event.target instanceof Element ? event.target.closest('button, [role="button"]') : null;
    if (!button || !submissionPattern.test(clean(button.textContent))) return;
    const local = questions.filter(item => item.card.contains(button));
    if (!local.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    local.forEach(finish);
  }, true);

  for (const type of ['input', 'change']) {
    window.addEventListener(type, event => {
      const input = targetInput(event.target);
      const question = activeInputs.get(input);
      if (!question) return;
      event.stopImmediatePropagation();
      if (input.disabled) return;
      set(progressKey(question.key), { draft: readDraft(question) });
      render(question);
    }, true);
  }

  window.addEventListener('keydown', event => {
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey &&
      event.code === 'KeyR' && !event.repeat && setIdForPath(location.pathname) === activeSet && activeSet) {
      event.preventDefault();
      event.stopImmediatePropagation();
      restartPractice();
      return;
    }
    const question = activeInputs.get(targetInput(event.target));
    if (!question || event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    finish(question);
  }, true);

  function sync() {
    const path = location.pathname;
    const nextSet = setIdForPath(path);
    if (nextSet !== activeSet) {
      questions.forEach(restore);
      questions = [];
      activeSet = nextSet;
      currentRound = get(roundKey(activeSet), '');
      practicing = get(practiceSetting(activeSet), true);
    }
    watchSet(activeSet);
    const relative = activeSet ? path.slice(`/problem-sets/${activeSet}`.length) : '';
    if (!practicing || !/\/(?:exam|problems)(?:\/|$)/.test(relative)) {
      questions.forEach(restore);
      questions = [];
      page = path;
      return;
    }

    const next = findCards().map(makeQuestion).filter(Boolean);
    const reused = new Set();
    const existing = new Map(questions.map(question => [question.card, question]));
    const keys = new Map();
    for (const question of next) {
      const count = keys.get(question.key) ?? 0;
      keys.set(question.key, count + 1);
      if (count) question.key += ':' + count;
    }

    questions = next.map(question => {
      const previous = existing.get(question.card);
      if (page === path && previous && previous.key === question.key && equal(previous.inputs, question.inputs) &&
        (!previous.verdict || previous.verdict.isConnected)) {
        const panels = resultNodes(question.card);
        for (const node of panels) {
          if (!previous.results.includes(node)) previous.results.push(node);
        }
        if (!previous.verdict) {
          previous.verdict = findVerdict(previous.results);
          previous.oldVerdict = previous.verdict?.data;
          previous.score = findScore(previous.results);
          previous.oldScore = previous.score?.data;
          const published = parseAnswer(previous, reviewSection(previous.results, answerHeading));
          if (published) {
            previous.expected = published;
            previous.hasPublishedAnswer = true;
          } else if (clean(previous.oldVerdict) === '答案正确') {
            previous.expected ??= previous.oldValues.length && previous.oldValues.every(Boolean) ? previous.oldValues : null;
          }
          if (clean(previous.oldVerdict) === '答案正确') {
            previous.fullScore ??= clean(previous.oldScore).match(/\d+(?:\.\d+)?/)?.[0];
          }
        }
        reused.add(previous);
        return previous;
      }

      if (previous) restore(previous);
      capture(question);
      return question;
    });

    for (const previous of existing.values()) {
      if (!reused.has(previous) && !next.some(question => question.card === previous.card)) restore(previous);
    }
    questions.forEach(render);
    page = path;
  }

  function schedule() {
    if (timer) return;
    timer = window.setTimeout(() => {
      timer = 0;
      sync();
    }, 90);
  }

  function useRound(round) {
    if (round === currentRound) return;
    currentRound = round;
    questions.forEach(render);
  }

  const watchedSets = new Set();
  function watchSet(id) {
    if (!id || watchedSets.has(id)) return;
    watchedSets.add(id);

    GM_addValueChangeListener(roundKey(id), (_key, _oldRound, round) => {
      if (id === activeSet && typeof round === 'string') useRound(round);
    });
  }

  function restartPractice() {
    if (!activeSet) return;
    const previousRound = currentRound;
    const previousPrefix = roundPrefix(previousRound);
    const nextRound = `round-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    if (!practicing) {
      practicing = true;
      set(practiceSetting(activeSet), true);
    }
    useRound(nextRound);
    if (!questions.length) sync();
    set(roundKey(activeSet), nextRound);

    for (const key of GM_listValues()) {
      if (!key.startsWith(previousPrefix)) continue;
      if (!previousRound && key.startsWith(`${progressPrefix()}round-`)) continue;
      GM_deleteValue(key);
    }
  }

  GM_registerMenuCommand('重新开始这套题', restartPractice);
  GM_registerMenuCommand('切换重练／PTA 原页面', () => {
    if (!activeSet) return;
    practicing = !practicing;
    set(practiceSetting(activeSet), practicing);
    sync();
  });

  new MutationObserver(schedule).observe(document.body, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'readonly'],
  });
  window.addEventListener('popstate', schedule);
  window.setInterval(() => {
    if (location.pathname !== page) schedule();
  }, 650);
  sync();
})();
