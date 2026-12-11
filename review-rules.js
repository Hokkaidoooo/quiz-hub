/* 复盘事件独立于原作答；每次尝试使用新键，备份合并时保留各次证据。 */
(function () {
  'use strict';
  const KEY = 'quizhub_sprint_review_v1';
  const DAY = 86400000;
  const CONFIDENCE = ['cannot', 'after-reveal', 'hesitant', 'independent'];
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const text = v => typeof v === 'string';
  const time = v => Number.isFinite(v) && v >= 0;
  const refKey = ref => `${ref.bankId}:${ref.questionId}`;
  function reference(ref) {
    return object(ref) && ['relax1000', 'lingyi408'].includes(ref.bankId) && text(ref.questionId) && ref.questionId.length > 0;
  }
  function validate(value) {
    if (!object(value)) throw new TypeError('复盘记录必须是对象。');
    for (const [key, row] of Object.entries(value)) {
      if (!object(row) || !text(row.type)) throw new TypeError(`复盘记录 ${key} 无效。`);
      let valid = false;
      if (row.type === 'attempt') valid = key === 'event:' + row.eventId && text(row.eventId) && reference(row) && time(row.at) && time(row.dueAt)
        && CONFIDENCE.includes(row.confidence) && [true, false, null].includes(row.correct)
        && text(row.response) && text(row.choice) && text(row.transferResponse)
        && typeof row.reasonComplete === 'boolean' && typeof row.transferComplete === 'boolean';
      if (row.type === 'session') valid = key === 'session' && Array.isArray(row.queue) && row.queue.every(reference)
        && Number.isInteger(row.index) && row.index >= 0 && row.index < Math.max(1, row.queue.length);
      if (row.type === 'draft') valid = key === `draft:${refKey(row)}` && reference(row) && text(row.choice) && text(row.response)
        && typeof row.revealed === 'boolean' && typeof row.aided === 'boolean' && text(row.transferResponse);
      if (row.type === 'classification') valid = key === `classify:${refKey(row)}` && reference(row) && text(row.gapId);
      if (!valid) throw new TypeError(`复盘记录 ${key} 格式无效；原内容已保留。`);
    }
    return value;
  }
  function attempts(value, ref) {
    return Object.values(value).filter(row => row.type === 'attempt' && refKey(row) === refKey(ref)).sort((a, b) => a.at - b.at);
  }
  function qualifies(row) {
    return row.confidence === 'independent' && row.correct === true && row.reasonComplete && row.transferComplete;
  }
  function localDay(timestamp) {
    const date = new Date(timestamp);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  function status(value, ref, now = Date.now()) {
    const history = attempts(value, ref);
    const last = history.at(-1);
    if (!last) return { label: '未复盘', priority: 3, due: false, lowered: false, last: null };
    const streak = [];
    for (let i = history.length - 1; i >= 0 && qualifies(history[i]); i -= 1) streak.unshift(history[i]);
    const days = new Set(streak.map(row => localDay(row.at)));
    const lowered = qualifies(last) && days.size >= 2;
    const due = last.dueAt <= now;
    return { label: due ? '到期复测' : lowered ? '可降低优先级' : '待复测', priority: due ? 0 : lowered ? 4 : 1, due, lowered, last };
  }
  function dueDate(days, now = Date.now()) {
    if (!Number.isInteger(days) || days < 0 || days > 30) throw new TypeError('复测间隔应为 0—30 天。');
    return now + days * DAY;
  }
  window.QuizReviewRules = Object.freeze({ KEY, validate, refKey, reference, attempts, status, dueDate });
})();
