/* 学习记录保存在 IndexedDB。旧 Web Storage 原文用于迁移和恢复。 */
(function () {
  'use strict';
  const LOCK_NAME = 'quizhub:storage:v1';
  const scope = location.protocol === 'file:' ? new URL('.', document.currentScript.src).href : '';
  const DATABASE_NAME = 'quizhub:records:v2:' + scope;
  const OBJECT_STORE = 'records';
  const READ_PENDING = Symbol();
  const stores = new Map();
  const opening = new Map();
  const options = Object.assign({ warnBeforeUnload: true, protectLegacyWrites: true }, window.QUIZ_STORAGE_OPTIONS);
  let databasePromise;
  let channel;

  class StorageError extends Error {
    constructor(message, key, cause) {
      super(message, { cause });
      this.name = 'QuizStorageError';
      this.key = key;
    }
  }
  class ConflictError extends StorageError {
    constructor(key, field) {
      super('另一页面已修改相同记录，本页内容已保留。请在备份与恢复中选择保留的版本。', key);
      this.name = 'QuizStorageConflictError';
      this.field = field;
    }
  }
  class LegacyConflictError extends ConflictError {
    constructor(key) {
      super(key, 'legacy');
      this.name = 'QuizStorageLegacyConflictError';
      this.message = '旧版页面修改了这份记录。请先导出两页备份，再在“备份与恢复”中合并旧版页面的修改。';
    }
  }
  // JSON 记录只需复制可变容器；字符串不可变，无需反复复制整张图片的 Base64。
  function clone(value, copies = new Map()) {
    if (value === null || !['object', 'function', 'symbol'].includes(typeof value)) return value;
    if (copies.has(value)) return copies.get(value);
    const prototype = Object.getPrototypeOf(value);
    // 扩展字段的特殊类型沿用浏览器克隆语义，异常仍直接暴露。
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
      const copy = structuredClone(value);
      copies.set(value, copy);
      return copy;
    }
    const copy = Array.isArray(value) ? new Array(value.length) : {};
    copies.set(value, copy);
    for (const [key, child] of Object.entries(value)) {
      Object.defineProperty(copy, key, { value: clone(child, copies), enumerable: true, writable: true, configurable: true });
    }
    return copy;
  }
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  function equal(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equal(a[key], b[key]));
  }
  function validate(value) {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new TypeError('记录包含不允许的属性');
      validate(child);
    }
  }
  function parse(raw, key) {
    try {
      const value = JSON.parse(raw);
      validate(value);
      return value;
    } catch (error) {
      throw new StorageError('本地记录无法读取，已保留原始内容。请先导出备份，再恢复有效记录。', key, error);
    }
  }
  function failure(error, key) {
    if (error instanceof StorageError) return error;
    const details = {
      QuotaExceededError: '浏览器存储空间不足，记录未保存。请先导出备份，再释放此站点可用的存储空间。',
      SecurityError: '浏览器禁止访问本地存储，记录未保存。请先导出备份，再检查此页面的存储权限。',
      InvalidStateError: '本地数据库已关闭或不可用。请先导出本页记录，再重新打开页面。',
    };
    const message = details[error?.name] || '本地记录保存或读取失败（' + (error?.name || '未知错误') + '）。本页未保存的内容仍保留，请导出备份或重试。';
    return new StorageError(message, key, error);
  }
  function locked(action) {
    if (!navigator.locks?.request) {
      return Promise.reject(new StorageError('当前浏览器不支持安全保存。请使用新版浏览器或 HTTPS 页面，并先导出本页记录。', ''));
    }
    return navigator.locks.request(LOCK_NAME, { mode: 'exclusive' }, action);
  }
  function validKey(key) {
    if (typeof key !== 'string' || !key) throw new TypeError('存储键不能为空');
  }
  function legacyRaw(key) {
    try { return localStorage.getItem(key); }
    catch (error) { throw failure(error, key); }
  }
  function ensureChannel() {
    if (channel) return;
    channel = new BroadcastChannel(DATABASE_NAME);
    channel.addEventListener('message', event => {
      if (typeof event.data?.key === 'string') stores.get(event.data.key)?.refresh();
    });
  }
  function database() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, 1);
      let blocked = false;
      request.onupgradeneeded = () => request.result.createObjectStore(OBJECT_STORE);
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        blocked = true;
        reject(new StorageError('另一页面阻止本地数据库更新。请先备份并关闭旧页面后重试。', ''));
      };
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) { db.close(); return; }
        try { ensureChannel(); }
        catch (error) { db.close(); reject(error); return; }
        db.onclose = () => { databasePromise = null; };
        db.onversionchange = () => { db.close(); databasePromise = null; };
        resolve(db);
      };
    }).catch(error => { databasePromise = null; throw failure(error, ''); });
    return databasePromise;
  }
  async function databaseTransaction(mode, action) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(OBJECT_STORE, mode);
      let result;
      let actionError;
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(actionError || transaction.error || new DOMException('数据库事务已取消', 'AbortError'));
      try { action(transaction.objectStore(OBJECT_STORE), value => { result = value; }); }
      catch (error) { actionError = error; transaction.abort(); }
    });
  }
  async function writeEntries(entries) {
    await databaseTransaction('readwrite', store => {
      for (const [key, value] of entries) store.put(value, key);
    });
  }
  async function readEntry(key, migrate = true) {
    validKey(key);
    const saved = await databaseTransaction('readonly', (store, result) => {
      const request = store.get(key);
      request.onsuccess = () => result(request.result);
    });
    if (saved !== undefined) {
      if (!object(saved) || ![saved.raw, saved.legacyRaw].every(value => value === null || typeof value === 'string')) {
        throw new StorageError('本地数据库记录格式损坏，已停止写入。请保留当前数据并恢复有效备份。', key);
      }
      return saved;
    }
    const raw = legacyRaw(key);
    const migrated = { raw, legacyRaw: raw };
    // 连损坏原文也原样迁移，解析失败时仍能导出；旧键不删除、不再作为新版写入目标。
    if (migrate) await writeEntries([[key, migrated]]);
    return migrated;
  }
  function checkLegacy(key, entry, expected) {
    const current = legacyRaw(key);
    if (Object.hasOwn(expected, 'expectedLegacyRaw')) {
      if (expected.expectedLegacyRaw !== current) throw new ConflictError(key, 'legacy');
    } else if (options.protectLegacyWrites && current !== entry.legacyRaw) {
      throw new LegacyConflictError(key);
    }
    return current;
  }
  function normalize(raw, key, config) {
    const value = raw === null ? config.empty() : parse(raw, key);
    if (!object(value)) throw new StorageError('本地记录格式不正确，已保留原始内容。', key);
    try {
      return normalizeValue(clone(value), config);
    } catch (error) {
      if (error instanceof StorageError) throw error;
      throw new StorageError('本地记录格式不正确，已停止写入。', key, error);
    }
  }
  function normalizeValue(value, config) {
    validate(value);
    const result = config.normalize(value);
    if (!object(result)) throw new TypeError('记录必须为对象');
    validate(result);
    return result;
  }
  async function readRaw(key) {
    try { return await locked(async () => (await readEntry(key)).raw); }
    catch (error) { throw failure(error, key); }
  }
  async function inspect(key) {
    try {
      return await locked(async () => {
        const entry = await readEntry(key, false);
        const current = legacyRaw(key);
        if (current === entry.legacyRaw) return { raw: entry.raw };
        return { raw: entry.raw, legacyRaw: current, legacyBaseRaw: entry.legacyRaw };
      });
    } catch (error) { throw failure(error, key); }
  }
  function pendingEntries(keys) {
    const entries = [];
    for (const key of new Set(keys)) {
      const pending = stores.get(key)?.[READ_PENDING]();
      if (pending) entries.push({ key, ...pending });
    }
    return entries;
  }
  async function capture(keys) {
    try {
      return await locked(async () => {
        const entries = [];
        const legacyEntries = [];
        const selected = new Set(keys);
        for (const key of selected) {
          const entry = await readEntry(key, false);
          if (entry.raw !== null) entries.push({ key, raw: entry.raw });
          const current = legacyRaw(key);
          if (current !== entry.legacyRaw) legacyEntries.push({ key, raw: current, baseRaw: entry.legacyRaw });
        }
        // 在同一写入锁里取 pending，避免提交发生在持久记录快照与内存快照之间。
        const pending = pendingEntries(selected);
        return { entries, pending, legacyEntries };
      });
    } catch (error) { throw failure(error, ''); }
  }

  function merge(base, local, remote, config, field = '') {
    if (equal(local, base)) return clone(remote);
    if (equal(remote, base) || equal(local, remote)) return clone(local);
    if (config.overwritePaths.some(path => field === path || field.startsWith(path + '.'))) return clone(local);
    if (config.setPaths.includes(field)) {
      if (![base, local, remote].every(value => value === undefined || Array.isArray(value))) throw new ConflictError(config.key, field);
      const before = base || [];
      const after = local || [];
      const removed = before.filter(value => !after.includes(value));
      const added = after.filter(value => !before.includes(value));
      return [...new Set([...(remote || []).filter(value => !removed.includes(value)), ...added])];
    }
    if (config.atomicPaths.some(pattern => {
      const expected = pattern.split('.');
      const actual = field.split('.');
      return actual.length === expected.length && expected.every((part, index) => part === '*' || part === actual[index]);
    })) {
      if (config.keepLocal) return clone(local);
      throw new ConflictError(config.key, field);
    }
    if ((object(base) || base === undefined) && object(local) && object(remote)) {
      const result = {};
      const keys = new Set([...Object.keys(base || {}), ...Object.keys(local), ...Object.keys(remote)]);
      for (const key of keys) {
        const next = merge(ownValue(base, key), ownValue(local, key), ownValue(remote, key), config, field ? field + '.' + key : key);
        if (next !== undefined) result[key] = next;
      }
      return result;
    }
    if (config.keepLocal) return clone(local);
    throw new ConflictError(config.key, field);
  }
  function ownValue(value, key) {
    return value && Object.hasOwn(value, key) ? value[key] : undefined;
  }
  async function notify(key, source) {
    const item = stores.get(key);
    if (item && item !== source) await item.refresh();
    try { channel?.postMessage({ key }); }
    catch (error) {
      console.error('记录已保存，但跨页面通知失败。', error);
      window.dispatchEvent(new CustomEvent('quizstorageviewerror', { detail: { key, error } }));
    }
    window.dispatchEvent(new CustomEvent('quizstoragechange', { detail: { key } }));
  }
  async function open(key, settings = {}) {
    validKey(key);
    if (stores.has(key)) return stores.get(key);
    if (opening.has(key)) return opening.get(key);
    const promise = createStore(key, settings);
    opening.set(key, promise);
    try { return await promise; }
    finally { opening.delete(key); }
  }
  async function createStore(key, settings) {
    const config = Object.assign({ key, empty: () => ({}), normalize: value => value, overwritePaths: [], setPaths: [], atomicPaths: [] }, settings);
    let base;
    let value;
    let lastError = null;
    let inflight = null;
    let disposed = false;
    let editVersion = 0;
    const listeners = new Set();
    function emit(type, error) {
      for (const listener of listeners) {
        try { listener({ type, value: clone(value), error }); }
        catch (renderError) {
          console.error('记录已更新，但界面刷新失败。', renderError);
          window.dispatchEvent(new CustomEvent('quizstorageviewerror', { detail: { key, error: renderError } }));
        }
      }
      window.dispatchEvent(new CustomEvent('quizstoragechange', { detail: { key, type, error: error?.message } }));
    }
    const store = {
      key,
      get value() { return clone(value); },
      get pending() { return !equal(base, value); },
      get saving() { return inflight !== null; },
      get error() { return lastError; },
      [READ_PENDING]() { return store.pending ? { value: store.value, baseValue: clone(base) } : null; },
      update(mutator) {
        if (disposed) return Promise.reject(new StorageError('记录已关闭，请重新进入题库。', key));
        const next = clone(value);
        mutator(next);
        value = normalizeValue(next, config);
        editVersion += 1;
        emit('local');
        return store.flush();
      },
      flush(keepLocal = false) {
        if (inflight) return inflight;
        if (!store.pending) return Promise.resolve(store.value);
        const confirmedVersion = keepLocal ? editVersion : -1;
        inflight = (async () => {
          try {
            do {
              await locked(async () => {
                const entry = await readEntry(key, false);
                const currentLegacy = checkLegacy(key, entry, {});
                const latest = normalize(entry.raw, key, config);
                const submitted = value;
                const merged = normalizeValue(merge(base, submitted, latest, { ...config, keepLocal: confirmedVersion === editVersion }), config);
                await writeEntries([[key, { raw: JSON.stringify(merged), legacyRaw: currentLegacy }]]);
                if (equal(submitted, value)) {
                  base = merged;
                  value = clone(merged);
                } else {
                  // 只确认已提交的本页编辑，后续编辑仍须与其他页面的新记录合并。
                  base = submitted;
                }
                lastError = null;
                emit('saved');
              });
              await notify(key, store);
            } while (store.pending);
            return store.value;
          } catch (error) {
            lastError = failure(error, key);
            emit('error', lastError);
            throw lastError;
          } finally { inflight = null; }
        })();
        return inflight;
      },
      async refresh() {
        if (disposed) return null;
        try {
          return await locked(async () => {
            const entry = await readEntry(key);
            checkLegacy(key, entry, {});
            const latest = normalize(entry.raw, key, config);
            const combined = normalizeValue(merge(base, value, latest, config), config);
            base = latest;
            value = combined;
            lastError = null;
            emit('external');
            return store.value;
          });
        } catch (error) {
          lastError = failure(error, key);
          emit('error', lastError);
          return null;
        }
      },
      async resolve(choice) {
        if (choice !== 'keep-local' && choice !== 'use-saved') throw new TypeError('请选择保留版本');
        const selectedVersion = editVersion;
        if (inflight) {
          try { await inflight; }
          catch (error) { if (error !== lastError) throw error; }
        }
        function checkSelection() {
          if (selectedVersion !== editVersion) throw new StorageError('选择版本期间又有新编辑，已保留新内容。请先导出备份，再重新选择版本。', key);
        }
        checkSelection();
        if (choice === 'keep-local') return store.flush(true);
        return locked(async () => {
          const entry = await readEntry(key);
          checkSelection();
          const saved = normalize(entry.raw, key, config);
          const legacyChanged = options.protectLegacyWrites && legacyRaw(key) !== entry.legacyRaw;
          base = saved;
          value = clone(saved);
          lastError = legacyChanged ? new LegacyConflictError(key) : null;
          emit('external');
          if (lastError) emit('error', lastError);
          return store.value;
        });
      },
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      dispose() {
        if (store.pending || inflight) return false;
        disposed = true;
        listeners.clear();
        stores.delete(key);
        return true;
      },
    };
    try {
      return await locked(async () => {
        const entry = await readEntry(key);
        checkLegacy(key, entry, {});
        base = normalize(entry.raw, key, config);
        value = clone(base);
        stores.set(key, store);
        return store;
      });
    } catch (error) { throw failure(error, key); }
  }

  function entryRaw(entry) {
    if (Object.hasOwn(entry, 'raw')) return entry.raw;
    const raw = JSON.stringify(entry.value);
    if (typeof raw !== 'string') throw new TypeError('写入内容必须是JSON值或原始文本');
    return raw;
  }
  function validateEntries(entries) {
    const seen = new Set();
    for (const entry of entries) {
      validKey(entry.key);
      let location = 'database:';
      if (entry.store !== undefined) {
        if (entry.store === localStorage) location = 'local:';
        else if (entry.store === sessionStorage) location = 'session:';
        else throw new TypeError('不支持的存储位置');
      }
      const identity = location + entry.key;
      if (seen.has(identity)) throw new TypeError('同一事务包含重复存储键');
      seen.add(identity);
      if (Object.hasOwn(entry, 'raw') === Object.hasOwn(entry, 'value')) throw new TypeError('每项必须明确提供raw或value');
      if (Object.hasOwn(entry, 'value')) validate(entry.value);
      else if (entry.raw !== null && typeof entry.raw !== 'string') throw new TypeError('写入原文必须为字符串或null');
    }
  }
  async function recordTransaction(entries, settings) {
    const changes = [];
    for (const entry of entries) {
      const previous = await readEntry(entry.key, false);
      if (Object.hasOwn(entry, 'expectedRaw') && entry.expectedRaw !== previous.raw) throw new ConflictError(entry.key, '');
      if (Object.hasOwn(entry, 'value') && previous.raw !== null && !settings.allowCorrupt) parse(previous.raw, entry.key);
      changes.push({ entry, previous, raw: entryRaw(entry) });
    }
    await databaseTransaction('readwrite', store => {
      if (settings.requireClean && entries.some(entry => stores.get(entry.key)?.pending)) {
        throw new StorageError('预览后产生了本页待保存内容，请先导出并处理待保存记录。', '');
      }
      for (const { entry, previous, raw } of changes) {
        store.put({ raw, legacyRaw: checkLegacy(entry.key, previous, entry) }, entry.key);
      }
    });
  }
  function webTransaction(entries, settings) {
    const changes = entries.map(entry => {
      const previous = entry.store.getItem(entry.key);
      if (Object.hasOwn(entry, 'expectedRaw') && previous !== entry.expectedRaw) throw new ConflictError(entry.key, '');
      if (Object.hasOwn(entry, 'value') && previous !== null && !settings.allowCorrupt) parse(previous, entry.key);
      return { key: entry.key, storage: entry.store, previous, next: entryRaw(entry) };
    });
    const written = [];
    try {
      for (const change of changes) {
        if (change.next === null) change.storage.removeItem(change.key);
        else change.storage.setItem(change.key, change.next);
        written.push(change);
      }
    } catch (error) {
      const failures = [];
      for (const change of written.reverse()) {
        try {
          if (change.previous === null) change.storage.removeItem(change.key);
          else change.storage.setItem(change.key, change.previous);
        } catch (rollbackError) { failures.push(rollbackError); }
      }
      if (failures.length) throw new AggregateError([error, ...failures], '写入失败，部分设置未能回滚。请保留备份并查看当前设置。');
      throw failure(error, '');
    }
  }
  async function transaction(entries, settings = {}) {
    if (!Array.isArray(entries)) throw new TypeError('事务内容必须为数组');
    if (!entries.length) return;
    validateEntries(entries);
    const usesDatabase = entries.some(entry => entry.store === undefined);
    if (usesDatabase && entries.some(entry => entry.store !== undefined)) throw new TypeError('学习记录与浏览器设置不能混用同一事务');
    try {
      await locked(() => usesDatabase ? recordTransaction(entries, settings) : webTransaction(entries, settings));
    } catch (error) { throw failure(error, ''); }
    if (usesDatabase) await Promise.all(entries.map(entry => notify(entry.key)));
  }

  window.addEventListener('storage', event => {
    if (event.storageArea !== localStorage) return;
    if (event.key === null) for (const store of stores.values()) store.refresh();
    else stores.get(event.key)?.refresh();
  });
  window.addEventListener('beforeunload', event => {
    if (!options.warnBeforeUnload || ![...stores.values()].some(store => store.pending || store.saving)) return;
    event.preventDefault();
    event.returnValue = '';
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    for (const store of stores.values()) {
      if (store.pending && !(store.error instanceof ConflictError)) store.flush().catch(error => console.error(error.message));
    }
  });
  window.QuizStorage = Object.freeze({
    open, readRaw, inspect, capture, pendingEntries, transaction, parse, equal, StorageError, ConflictError, LegacyConflictError,
    snapshot: () => [...stores.values()].map(store => ({ key: store.key, value: store.value, pending: store.pending, error: store.error?.message || '', conflict: store.error instanceof ConflictError, legacyConflict: store.error instanceof LegacyConflictError })),
    get: key => stores.get(key),
    options,
  });
})();
