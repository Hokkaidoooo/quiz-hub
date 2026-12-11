/* 六套题库的学习记录备份与恢复，不包含接口密钥或服务商配置。 */
(function () {
  'use strict';
  const VERSION = 1;
  const maxImportBytes = window.QUIZ_BACKUP_OPTIONS?.maxImportBytes ?? 0;
  const scriptUrl = document.currentScript.src;
  const hubBanks = (window.QUIZ_BANKS || []).filter(bank => bank.data);
  const names = new Map(hubBanks.map(bank => [bank.storageKey || `quizhub_${bank.id}_v1`, bank.name]));
  const kinds = new Map([...names.keys()].map(key => [key, 'hub']));
  if (!window.QuizReviewRules) throw new Error("复盘记录校验器未加载，备份模块无法初始化。");
  names.set(window.QuizReviewRules.KEY, '408冲刺复盘记录');
  kinds.set(window.QuizReviewRules.KEY, 'reviews');
  for (const [suffix, kind] of [['statuses', 'statuses'], ['notes', 'notes'], ['preferences', 'preferences']]) {
    const key = `mvt300:v1:${suffix}`;
    names.set(key, `中值定理 · ${{ statuses: '掌握状态', notes: '笔记', preferences: '阅读位置' }[suffix]}`);
    kinds.set(key, kind);
  }
  for (const key of ['quizhub:ai:v1:threads', 'mvt300:ai:v1:threads']) {
    names.set(key, key.startsWith('quizhub') ? 'AI 讲解记录' : '中值定理 AI 记录');
    kinds.set(key, 'threads');
  }
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  const clone = value => structuredClone(value);
  let dialog;
  let importData;
  let currentPlan;
  let lastFocus;
  let fileVersion = 0;
  let previewVersion = 0;
  let applying = false;

  class LegacyRestoreError extends Error {}

  function validateRecord(key, value) {
    return window.QuizRecordSchema.validate(value, kinds.get(key));
  }
  function normalizeRecord(key, value) {
    const validated = validateRecord(key, value);
    return ['statuses', 'notes'].includes(kinds.get(key)) ? window.QuizRecordSchema.canonicalMvtRecords(validated) : validated;
  }
  function decodeRecord(key, raw) {
    return normalizeRecord(key, window.QuizStorage.parse(raw, key));
  }
  async function exportData({ includeChats = false, pendingOnly = false } = {}) {
    const keys = [...kinds.keys()].filter(key => includeChats || kinds.get(key) !== 'threads');
    const snapshot = pendingOnly
      ? { entries: [], pending: window.QuizStorage.pendingEntries(keys), legacyEntries: [] }
      : await window.QuizStorage.capture(keys);
    const { entries, pending, legacyEntries } = snapshot;
    if (pendingOnly && !pending.length) throw new Error('本页没有待导出的未保存内容。');
    const payload = { app: 'quiz-hub', version: VERSION, exportedAt: new Date().toISOString(), entries, pending };
    if (legacyEntries.length) payload.legacyEntries = legacyEntries;
    return payload;
  }
  function indexRows(items, valid, message) {
    if (!Array.isArray(items)) throw new Error(message);
    const rows = new Map();
    for (const item of items) {
      if (!object(item) || !kinds.has(item.key) || rows.has(item.key) || !valid(item)) throw new Error(message);
      rows.set(item.key, item);
    }
    return rows;
  }
  function legacyBaseline(key, raw, replaceCorrupt) {
    if (raw === undefined) return undefined;
    if (raw === null) return {};
    try { return decodeRecord(key, raw); }
    catch (error) {
      if (replaceCorrupt) return undefined;
      throw new Error('旧版记录的原始版本损坏。请先保留备份，再勾选“允许用有效备份替换损坏记录”。', { cause: error });
    }
  }
  function decodeBackup(payload, { usePending, useLegacy, replaceCorrupt }, conflicts) {
    if (!object(payload)) throw new Error('备份不是有效对象。');
    if (payload.app === '中值场 300 题' && payload.version === 1) {
      const entries = ['statuses', 'notes', 'preferences'].filter(field => payload[field] !== undefined).map(field => ({ key: `mvt300:v1:${field}`, raw: JSON.stringify(payload[field]) }));
      payload = { app: 'quiz-hub', version: VERSION, entries };
    }
    if (payload.app !== 'quiz-hub' || payload.version !== VERSION || !Array.isArray(payload.entries)) throw new Error('备份格式或版本不匹配。');
    const entries = indexRows(payload.entries, item => typeof item.raw === 'string', '备份包含未知、重复或无效的记录。');
    const pending = indexRows(payload.pending ?? [], item => (
      object(item.value) && (item.baseValue === undefined || object(item.baseValue))
    ), '本页待保存记录格式不正确。');
    const legacy = indexRows(payload.legacyEntries ?? [], item => (
      (item.raw === null || typeof item.raw === 'string') && (item.baseRaw == null || typeof item.baseRaw === 'string')
    ), '备份中的旧版页面记录格式不正确。');
    const result = new Map();
    const pendingBases = new Map();
    let ignoredSaved = 0;
    for (const [key, { raw }] of entries) {
      const takePending = usePending && pending.has(key);
      try { result.set(key, decodeRecord(key, raw)); }
      catch (error) {
        if (!takePending) throw error;
        ignoredSaved += 1;
      }
    }
    if (usePending) {
      for (const [key, { value, baseValue }] of pending) {
        const incoming = normalizeRecord(key, value);
        const current = result.get(key);
        const base = baseValue === undefined ? undefined : normalizeRecord(key, baseValue);
        if (!current && base) pendingBases.set(key, base);
        result.set(key, current ? mergeRecord(key, current, incoming, 'incoming', { count: 0 }, { base, applyRemovals: true }) : incoming);
      }
    }
    if (useLegacy) {
      for (const [key, { raw, baseRaw }] of legacy) {
        if (raw === null) continue;
        const incoming = decodeRecord(key, raw);
        const current = result.get(key);
        const legacyMode = usePending && pending.has(key) ? 'current' : 'incoming';
        const base = legacyBaseline(key, baseRaw, replaceCorrupt);
        pendingBases.delete(key);
        result.set(key, current || base ? mergeRecord(key, current || {}, incoming, legacyMode, conflicts, { base }) : incoming);
      }
    }
    if (!result.size) {
      if (!usePending && pending.size) throw new Error('请勾选“采用备份中尚未保存的本页版本”。');
      if (!useLegacy && [...legacy.values()].some(item => item.raw !== null)) throw new Error('请勾选“合并备份中的旧版页面记录”。');
      throw new Error('备份中没有可恢复的学习记录。');
    }
    return { values: result, pendingBases, ignoredSaved };
  }
  function ownValue(record, key) {
    return record && Object.hasOwn(record, key) ? record[key] : undefined;
  }
  function mergeMap(current = {}, incoming = {}, preferIncoming, conflicts, { base, applyRemovals }) {
    const result = clone(current);
    const keys = new Set(Object.keys(incoming));
    if (base && applyRemovals) for (const key of Object.keys(base)) keys.add(key);
    for (const key of keys) {
      const before = ownValue(base, key);
      const after = ownValue(incoming, key);
      const saved = ownValue(current, key);
      const equal = window.QuizStorage.equal;
      if (equal(saved, after) || (base && equal(before, after))) continue;
      const independent = saved === undefined || (base && equal(before, saved));
      if (!independent) conflicts.count += 1;
      if (!independent && !preferIncoming) continue;
      if (after === undefined) delete result[key];
      else result[key] = clone(after);
    }
    return result;
  }
  function mergeRecord(key, current, incoming, mode, conflicts, { base, applyRemovals = false } = {}) {
    if (mode === 'replace') return clone(incoming);
    const preferIncoming = mode === 'incoming';
    if (kinds.get(key) !== 'hub') return mergeMap(current, incoming, preferIncoming, conflicts, { base, applyRemovals });
    const result = { ...clone(current) };
    for (const field of ['done', 'notes', 'drafts']) {
      result[field] = mergeMap(current[field], incoming[field], preferIncoming, conflicts, { base: base ? base[field] || {} : undefined, applyRemovals });
    }
    const beforeWrong = new Set(base?.wrong || []);
    const incomingWrong = new Set(incoming.wrong || []);
    const wrong = [...incomingWrong].filter(id => !beforeWrong.has(id));
    const savedWrong = (current.wrong || []).filter(id => !applyRemovals || !beforeWrong.has(id) || incomingWrong.has(id));
    result.wrong = [...new Set([...savedWrong, ...wrong])];
    const lastChanged = !base || !window.QuizStorage.equal(base.last, incoming.last);
    if (lastChanged && (!current.last || preferIncoming || (base && window.QuizStorage.equal(base.last, current.last)))) {
      result.last = clone(applyRemovals && base ? incoming.last ?? null : incoming.last ?? current.last ?? null);
    }
    if (current.retiredRecords || incoming.retiredRecords) {
      result.retiredRecords = mergeRecord(key, current.retiredRecords || {}, incoming.retiredRecords || {}, mode, conflicts, {
        base: base ? base.retiredRecords || {} : undefined, applyRemovals,
      });
    }
    for (const field of Object.keys(incoming)) {
      if (!Object.hasOwn(result, field) && (!base || !window.QuizStorage.equal(base[field], incoming[field]))) result[field] = clone(incoming[field]);
    }
    return result;
  }
  async function planImport(payload, { mode = 'current', usePending = false, useLegacy = false, resolveLegacy = false, replaceCorrupt = false } = {}) {
    if (!['current', 'incoming', 'replace'].includes(mode)) throw new Error('请选择有效的冲突处理方式。');
    const conflicts = { count: 0 };
    const { values, pendingBases, ignoredSaved } = decodeBackup(payload, { usePending, useLegacy, replaceCorrupt }, conflicts);
    const changes = [];
    const rows = [];
    for (const [key, incoming] of values) {
      if (window.QuizStorage.get(key)?.pending) throw new Error(`${names.get(key)}仍有本页待保存内容，请先导出并处理待保存记录。`);
      const { raw: expectedRaw, legacyRaw, legacyBaseRaw } = await window.QuizStorage.inspect(key);
      let current = {};
      let corrupted = false;
      let legacyCorrupted = false;
      if (expectedRaw !== null) {
        try { current = decodeRecord(key, expectedRaw); }
        catch (error) {
          if (!replaceCorrupt) throw new Error(`${names.get(key)}的现有记录损坏。先导出当前备份，再勾选“允许用有效备份替换损坏记录”。`);
          corrupted = true;
        }
      }
      if (legacyRaw !== undefined && !resolveLegacy) {
        const description = legacyRaw === null ? '删除了记录' : '有新修改';
        throw new LegacyRestoreError(`${names.get(key)}的旧版页面${description}。请先导出当前备份，再勾选“合并本机旧版页面的修改”。`);
      }
      let legacy;
      if (legacyRaw != null) {
        try { legacy = decodeRecord(key, legacyRaw); }
        catch (error) {
          if (!replaceCorrupt) throw new Error(`${names.get(key)}在旧版页面的记录损坏。请先导出备份，再勾选允许替换损坏记录。`, { cause: error });
          legacyCorrupted = true;
        }
      }
      const pendingBase = expectedRaw === null || corrupted ? undefined : pendingBases.get(key);
      let value = mergeRecord(key, current, incoming, mode, conflicts, { base: pendingBase });
      if (legacy) value = mergeRecord(key, value, legacy, 'current', conflicts, { base: legacyBaseline(key, legacyBaseRaw, replaceCorrupt) });
      changes.push({ key, value, expectedRaw, ...(legacyRaw === undefined ? {} : { expectedLegacyRaw: legacyRaw }) });
      const hub = kinds.get(key) === 'hub';
      rows.push({ key, name: names.get(key), records: Object.keys(hub ? incoming.done || {} : incoming).length, notes: hub ? Object.keys(incoming.notes || {}).length : null, corrupted: corrupted || legacyCorrupted, hasLegacy: legacyRaw !== undefined, legacyDeleted: legacyRaw === null });
    }
    return { changes, rows, conflicts: conflicts.count, mode, replaceCorrupt, ignoredSaved };
  }
  async function applyImport(plan) {
    if (!plan || !Array.isArray(plan.changes)) throw new Error('请先预览备份。');
    for (const change of plan.changes) {
      if (!kinds.has(change.key)) throw new Error('不允许恢复此存储键。');
      validateRecord(change.key, change.value);
      if (window.QuizStorage.get(change.key)?.pending) throw new Error('预览后产生了新草稿，请先保存再导入。');
    }
    await window.QuizStorage.transaction(plan.changes, { allowCorrupt: plan.replaceCorrupt, requireClean: true });
    window.dispatchEvent(new CustomEvent('quizbackuprestored', { detail: { keys: plan.changes.map(change => change.key) } }));
  }
  function download(payload, pendingOnly) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    const name = pendingOnly ? '刷题中心未保存内容' : '刷题中心备份';
    link.download = `${name}-${new Date().toISOString().replaceAll(':', '-').slice(0, 19)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function status(message, error = false, target = '#backup-status') {
    const node = dialog.querySelector(target);
    node.textContent = message;
    node.dataset.error = String(error);
  }
  function handle(action, target) {
    return async () => {
      try { await action(); }
      catch (error) { status(error.message, true, target); }
    };
  }
  function updatePendingExport() {
    const includeChats = dialog.querySelector('#backup-chats').checked;
    const hasPending = [...kinds].some(([key, kind]) => (includeChats || kind !== 'threads') && window.QuizStorage.get(key)?.pending);
    dialog.querySelector('#backup-export-pending').hidden = !hasPending;
  }
  function pendingRows() {
    updatePendingExport();
    const container = dialog.querySelector('#backup-pending');
    container.replaceChildren();
    const pending = window.QuizStorage.snapshot().filter(item => item.pending);
    if (!pending.length) return;
    const intro = document.createElement('p');
    intro.textContent = '以下内容尚未保存。请先导出备份，再重试或选择要保留的版本。';
    container.append(intro);
    for (const item of pending) {
      const row = document.createElement('div');
      row.className = 'backup-pending-row';
      const title = document.createElement('strong');
      title.textContent = names.get(item.key) || '当前记录';
      const message = document.createElement('p');
      message.textContent = item.error || '正在等待保存';
      row.append(title, message);
      const actions = item.conflict ? [['保留本页修改', 'keep-local'], ['使用已保存版本', 'use-saved']] : [['重试保存', 'retry']];
      if (item.legacyConflict) actions.shift();
      for (const [text, choice] of actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        button.addEventListener('click', handle(async () => {
          if (button.disabled) return;
          if (choice !== 'retry' && !confirm(`${text}：相同记录的另一版本将不再作为当前版本。请确认已导出备份。`)) return;
          const store = window.QuizStorage.get(item.key);
          if (!store) throw new Error('这份记录已关闭，请重新打开备份与恢复。');
          const buttons = row.querySelectorAll('button');
          for (const control of buttons) control.disabled = true;
          try {
            if (choice === 'retry') await store.flush();
            else await store.resolve(choice);
            pendingRows();
            status(item.legacyConflict ? '已切换到已保存版本。可导入刚刚导出的备份，合并旧版页面的修改。' : '记录已更新。');
          } finally {
            for (const control of buttons) control.disabled = false;
          }
        }));
        row.append(button);
      }
      container.append(row);
    }
  }
  function resetPreview() {
    currentPlan = null;
    dialog.querySelector('#backup-apply').disabled = true;
    dialog.querySelector('#backup-preview').replaceChildren();
    return ++previewVersion;
  }
  async function preview() {
    if (!importData || applying) return;
    const version = resetPreview();
    status('正在检查备份…');
    let plan;
    try {
      plan = await planImport(importData, {
        mode: dialog.querySelector('#backup-mode').value,
        usePending: dialog.querySelector('#backup-use-pending').checked,
        useLegacy: dialog.querySelector('#backup-use-legacy').checked,
        resolveLegacy: dialog.querySelector('#backup-resolve-legacy').checked,
        replaceCorrupt: dialog.querySelector('#backup-corrupt').checked,
      });
    } catch (error) {
      if (version !== previewVersion) return;
      if (error instanceof LegacyRestoreError) dialog.querySelector('#backup-local-legacy-option').hidden = false;
      status(error.message, true);
      return;
    }
    if (version !== previewVersion) return;
    currentPlan = plan;
    const summary = dialog.querySelector('#backup-preview');
    for (const row of plan.rows) {
      const line = document.createElement('li');
      const oldPage = row.legacyDeleted ? '（旧版已移除原记录）' : row.hasLegacy ? '（已核对本机旧版记录）' : '';
      line.textContent = `${row.name}：${row.records} 条记录${row.notes === null ? '' : `、${row.notes} 条笔记`}${row.corrupted ? '（替换损坏记录）' : ''}${oldPage}`;
      summary.append(line);
    }
    const ignored = plan.ignoredSaved ? ` ${plan.ignoredSaved} 份已保存记录损坏，将采用备份中的待保存版本。` : '';
    status(`检测到 ${plan.conflicts} 处不同版本。请确认合并方式后导入。${ignored}`);
    dialog.querySelector('#backup-apply').disabled = false;
  }
  async function selectBackup() {
    const version = ++fileVersion;
    const file = dialog.querySelector('#backup-file').files[0];
    const legacyOption = dialog.querySelector('#backup-file-legacy-option');
    importData = null;
    resetPreview();
    legacyOption.hidden = true;
    dialog.querySelector('#backup-local-legacy-option').hidden = true;
    dialog.querySelector('#backup-pending-option').hidden = true;
    for (const id of ['backup-use-legacy', 'backup-resolve-legacy', 'backup-use-pending']) dialog.querySelector('#' + id).checked = false;
    status(file ? '正在读取备份…' : '');
    if (!file) return;
    try {
      if (!Number.isSafeInteger(maxImportBytes) || maxImportBytes < 0) throw new Error('备份大小设置无效。');
      if (maxImportBytes && file.size > maxImportBytes) throw new Error(`备份超过当前配置的上限（${maxImportBytes} 字节）。`);
      const raw = await file.text();
      if (version !== fileVersion) return;
      importData = window.QuizStorage.parse(raw, 'backup-file');
      if (Array.isArray(importData?.pending) && importData.pending.length) dialog.querySelector('#backup-pending-option').hidden = false;
      if (Array.isArray(importData?.legacyEntries) && importData.legacyEntries.length) {
        const deleted = importData.legacyEntries.filter(item => item?.raw === null).length;
        dialog.querySelector('#backup-legacy-deletions').textContent = deleted ? `备份记录了 ${deleted} 项旧版页面删除操作。导入只恢复有内容的记录。` : '';
        legacyOption.hidden = false;
      }
      await preview();
    } catch (error) {
      if (version === fileVersion) status(error.message, true);
    }
  }
  function build() {
    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = new URL('backup.css', scriptUrl).href;
    document.head.append(stylesheet);
    dialog = document.createElement('dialog');
    dialog.id = 'quiz-backup-dialog';
    dialog.setAttribute('aria-labelledby', 'backup-title');
    dialog.innerHTML = `<div class="backup-heading"><h2 id="backup-title">备份与恢复</h2><button type="button" id="backup-close" aria-label="关闭备份与恢复">关闭</button></div>
      <p>六套题库的进度、笔记和作答草稿保存在当前浏览器。导出备份后，可在另一台设备或线上页面恢复。</p>
      <section><h3>导出当前记录</h3><label class="backup-check"><input type="checkbox" id="backup-chats">同时导出 AI 对话</label><p class="backup-hint">备份会包含尚未保存的本页内容。API Key 和服务商配置保留在原浏览器。</p><button type="button" id="backup-export">导出备份</button><button type="button" id="backup-export-pending" hidden>仅导出本页未保存内容</button><p id="backup-export-status" role="status" aria-live="polite"></p><p id="backup-pending-export-status" role="status" aria-live="polite" hidden></p></section>
      <section id="backup-pending" aria-label="待保存记录"></section>
      <section id="backup-import"><h3>从备份恢复</h3><label for="backup-file">选择备份文件</label><input type="file" id="backup-file" accept=".json,application/json">
      <label for="backup-mode">相同题目有不同记录时</label><select id="backup-mode"><option value="current">合并，保留当前版本</option><option value="incoming">合并，采用备份版本</option><option value="replace">替换备份中包含的题库记录</option></select>
      <div id="backup-pending-option" hidden><label class="backup-check"><input type="checkbox" id="backup-use-pending">采用备份中尚未保存的本页版本</label><p class="backup-hint">恢复到已有记录时，选择“合并，采用备份版本”可更新同一道题的旧笔记，并保留各自独有的记录。</p></div>
      <div id="backup-file-legacy-option" hidden><label class="backup-check"><input type="checkbox" id="backup-use-legacy">合并备份中的旧版页面记录</label><p id="backup-legacy-deletions" class="backup-hint"></p></div>
      <div id="backup-local-legacy-option" hidden><label class="backup-check"><input type="checkbox" id="backup-resolve-legacy">合并本机旧版页面的修改（请先导出当前备份）</label></div>
      <label class="backup-check"><input type="checkbox" id="backup-corrupt">允许用有效备份替换损坏记录（请先导出当前备份）</label>
      <ul id="backup-preview"></ul><button type="button" id="backup-apply" disabled>确认导入</button></section>
      <p id="backup-status" role="status" aria-live="polite"></p>`;
    document.body.append(dialog);
    dialog.querySelector('#backup-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => lastFocus?.focus());
    const exportButton = dialog.querySelector('#backup-export');
    exportButton.addEventListener('click', handle(async () => {
      if (exportButton.disabled) return;
      exportButton.disabled = true;
      status('正在导出备份…', false, '#backup-export-status');
      try {
        const payload = await exportData({ includeChats: dialog.querySelector('#backup-chats').checked });
        download(payload);
        const legacy = payload.legacyEntries ? ' 文件也包含旧版页面的修改，可在导入时选择合并。' : '';
        status(`备份文件已生成。请妥善保存，其中可能包含私人笔记。${legacy}`, false, '#backup-export-status');
      } finally {
        exportButton.disabled = false;
      }
    }, '#backup-export-status'));
    dialog.querySelector('#backup-export-pending').addEventListener('click', handle(async () => {
      dialog.querySelector('#backup-pending-export-status').hidden = false;
      const payload = await exportData({ pendingOnly: true, includeChats: dialog.querySelector('#backup-chats').checked });
      download(payload, true);
      status('文件已生成，仅包含本页有未保存修改的记录。', false, '#backup-pending-export-status');
    }, '#backup-pending-export-status'));
    dialog.querySelector('#backup-chats').addEventListener('change', updatePendingExport);
    window.addEventListener('quizstoragechange', () => { if (dialog.open) updatePendingExport(); });
    dialog.querySelector('#backup-file').addEventListener('change', selectBackup);
    for (const id of ['backup-mode', 'backup-use-pending', 'backup-use-legacy', 'backup-resolve-legacy', 'backup-corrupt']) dialog.querySelector('#' + id).addEventListener('change', preview);
    dialog.querySelector('#backup-apply').addEventListener('click', handle(async () => {
      if (applying || !currentPlan) return;
      applying = true;
      const plan = currentPlan;
      const controls = dialog.querySelectorAll('#backup-import :is(input, select, button)');
      for (const control of controls) control.disabled = true;
      status('正在导入备份…');
      try {
        await applyImport(plan);
        status('备份已导入，学习记录已更新。');
        pendingRows();
      } finally {
        applying = false;
        currentPlan = null;
        for (const control of controls) control.disabled = control.id === 'backup-apply';
      }
    }));
  }
  function open() {
    if (!dialog) build();
    lastFocus = document.activeElement;
    pendingRows();
    if (!dialog.open) dialog.showModal();
  }
  window.QuizBackup = Object.freeze({ open, exportData, planImport, applyImport });
})();
