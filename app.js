/* 刷题中心 · 统一本地刷题程序 */
(function () {
  "use strict";

  const THEME_KEY = "quizhub_theme_v1";
  const LAST_BANK_KEY = "quizhub_last_bank_v1";
  const BANK_META_KEY = "quizhub_bank_meta_v1";
  const RESPONSE_MAX_LEN = 20000;
  const PUBLIC_SITE_URL = "https://hokkaidoooo.github.io/quiz-hub/";
  const EXPLANATION_COLLAPSE_LENGTH = 300;
  const EMPTY_META = { total: 0, subjects: [], chapters: {} };

  // 题库分两种：本引擎驱动的（有 data）和独立页面的（有 href，点卡片直接跳过去）。
  const banks = (Array.isArray(window.QUIZ_BANKS) ? window.QUIZ_BANKS : []).filter(
    (bank) => bank && bank.id && bank.name && (bank.data || bank.href)
  );

  function isExternalBank(bank) {
    return !!(bank && bank.href && !bank.data);
  }

  // 题库相关状态在切换题库时整体替换，所以都是 let。
  let activeBank = null;
  let renderingBankOverride = null;
  let STORAGE_KEY = "";
  let data = null;
  let meta = EMPTY_META;
  let allQuestions = [];
  let questionsById = new Map();
  // 科目 / 章节索引：首页与正确率汇总会反复取这些切片，
  // 1576 题量级下每次 filter 全表会明显拖慢渲染。
  let questionsBySubject = new Map();
  let questionsByChapter = new Map();
  // Every user navigation decision invalidates older asynchronous bank loads.
  // Without this token, a slow script can finish later and steal the page back.
  let bankSelectionVersion = 0;
  let bankChooserVersion = 0;
  let methodFamilyFilter = "all";
  let lastStorageWarning = "";
  const stateStores = new Map();
  let activeStateStore = null;
  let bankFilter = "all";
  let failedBankId = "";
  let restoringRoute = true;
  let routeVersion = 0;
  const unsavedNoteIds = new Set();
  const tableResizeObservers = new WeakMap();

  /** @type {{done: Record<string, {choice:string, response?:string, review?:string, correct:boolean|null, ts:number}>, wrong: string[], last: {mode:string, subject?:string, chapterKey?:string, index:number, questionId?:string}|null, notes: Record<string, {text:string, updatedAt:number}>}} */
  let state = { done: {}, wrong: [], last: null, notes: {}, drafts: {} };
  let noteEditorOpen = false;
  let noteEditorQuestionId = "";
  let notePreviewMode = false;
  let noteImageEditor;

  const el = {
    viewBanks: $("#view-banks"),
    viewHome: $("#view-home"),
    viewChapters: $("#view-chapters"),
    viewMethods: $("#view-methods"),
    viewQuiz: $("#view-quiz"),
    banksTitle: $("#banks-title"),
    banksNote: $("#banks-note"),
    bankGrid: $("#bank-grid"),
    brandTitle: $("#brand-title"),
    brandSub: $("#brand-sub"),
    btnBanks: $("#btn-banks"),
    btnSearch: $("#btn-search"),
    btnReview: $("#btn-review"),
    viewReview: $("#view-review"),
    reviewTitle: $("#review-title"),
    btnMethods: $("#btn-methods"),
    methodsTitle: $("#methods-title"),
    methodFilter: $("#method-filter"),
    methodList: $("#method-list"),
    btnBackMethods: $("#btn-back-methods"),
    methodHint: $("#method-hint"),
    btnAi: $("#btn-ai"),
    homeTitle: $("#home-title"),
    homeGreeting: $("#home-greeting"),
    homeNudge: $("#home-nudge"),
    homeQuoteAuthor: $("#home-quote-author"),
    quizTitle: $("#quiz-title"),
    subjectGrid: $("#subject-grid"),
    homeStats: $("#home-stats"),
    accuracySummary: $("#accuracy-summary"),
    chapterTitle: $("#chapter-title"),
    chapterList: $("#chapter-list"),
    quizMeta: $("#quiz-meta"),
    quizSource: $("#quiz-source"),
    quizProgress: $("#quiz-progress-fill"),
    quizProgressText: $("#quiz-progress-text"),
    questionGuideText: $("#question-guide-text"),
    shortcutHint: $(".shortcut-hint"),
    stem: $("#stem"),
    options: $("#options"),
    feedback: $("#feedback"),
    postAnswer: $("#post-answer"),
    postAnswerHint: $("#post-answer-hint"),
    explanation: $("#explanation"),
    explanationMeta: $("#explanation-meta"),
    explanationPreview: $("#explanation-preview"),
    explanationBody: $("#explanation-body"),
    notePanel: $("#note-panel"),
    noteBody: $("#note-body"),
    noteSnippet: $("#note-snippet"),
    noteEditPanel: $("#note-edit-panel"),
    noteInput: $("#note-input"),
    notePreview: $("#note-preview"),
    noteStatus: $("#note-status"),
    btnNoteToggle: $("#btn-note-toggle"),
    btnNoteEdit: $("#btn-note-edit"),
    btnNotePreviewTab: $("#btn-note-preview-tab"),
    btnNoteClear: $("#btn-note-clear"),
    btnPrev: $("#btn-prev"),
    btnNext: $("#btn-next"),
    btnNextAnswer: $("#btn-next-answer"),
    btnExplanationToggle: $("#btn-explanation-toggle"),
    btnRetry: $("#btn-retry"),
    btnHome: $("#btn-home"),
    btnBackChapters: $("#btn-back-chapters"),
    btnBackToChapters: $("#btn-back-to-chapters"),
    btnContinue: $("#btn-continue"),
    btnWrong: $("#btn-wrong"),
    btnNotes: $("#btn-notes"),
    btnReset: $("#btn-reset"),
    btnTheme: $("#btn-theme"),
    jumpInput: $("#jump-input"),
    btnJump: $("#btn-jump"),
    toast: $("#toast"),
    storageWarning: $("#storage-warning"),
    btnBackup: $("#btn-backup"),
    btnRetryLoad: $("#btn-retry-load"),
    loadError: $("#bank-load-error"),
    bankFilters: $("#bank-filters"),
    btnResumeBank: $("#btn-resume-bank"),
    btnCopyLink: $("#btn-copy-link"),
    btnReport: $("#btn-report"),
    reportDialog: $("#report-dialog"),
    reportPreview: $("#report-preview"),
    reportLink: $("#report-link"),
    studyNoteView: $("#study-note-view"),
    studyAiView: $("#study-ai-view"),
    btnStudyNotes: $("#btn-note-panel-tab"),
  };

  if (el.studyNoteView && el.notePanel) el.studyNoteView.append(el.notePanel);
  if (el.studyAiView) {
    const aiPanel = $("#ai-panel");
    if (aiPanel) el.studyAiView.append(aiPanel);
  }

  /** @type {{list: typeof allQuestions, index: number, mode: string, subject?: string, chapterKey?: string, attempts: Record<string, {choice:string, correct:boolean|null, ts:number}>, drafts: Record<string, string>}} */
  let session = { list: [], index: 0, mode: "home", attempts: {}, drafts: {} };

  function $(sel) {
    return document.querySelector(sel);
  }

  function emptyState() {
    return { done: {}, wrong: [], last: null, notes: {}, drafts: {} };
  }

  function isSubjectiveQuestion(q) {
    return !!q && q.kind === "subjective";
  }

  /* ==================== 题库层 ==================== */

  function bankById(id) {
    return banks.find((bank) => bank.id === id) || null;
  }

  async function loadBankData(bank) {
    const loaded = await window.QuizBankData.load(bank);
    rememberBankMeta(bank.id, loaded.meta.total);
    return loaded;
  }

  /** 记住各题库的真实题量，题库选择页不用先加载数据也能显示进度 */
  function readBankMetaCache() {
    try {
      const raw = localStorage.getItem(BANK_META_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function rememberBankMeta(bankId, total) {
    const cache = readBankMetaCache();
    if (cache[bankId] === total) return;
    cache[bankId] = total;
    try {
      localStorage.setItem(BANK_META_KEY, JSON.stringify(cache));
    } catch (_) {}
  }

  function bankStorageKey(bank) {
    return bank.storageKey || `quizhub_${bank.id}_v1`;
  }

  /** 当前题库数据载入后重算概览，避免旧答案污染正确率。 */
  async function bankOverview(bank) {
    // 独立页面题库的进度由它自己那一页保存，这里不去猜它的存储格式。
    if (isExternalBank(bank)) {
      return { total: bank.total || 0, done: 0, wrong: 0, notes: 0, percent: 0, accuracy: null };
    }
    const cached = readBankMetaCache();
    const loaded = window.QuizBankData.peek(bank.id);
    const total = loaded ? loaded.meta.total : bank.total || cached[bank.id] || 0;
    let raw;
    try {
      await runLegacyImport(bank);
      const key = bankStorageKey(bank);
      const stored = await window.QuizStorage.readRaw(key);
      if (stored !== null) {
        const parsed = window.QuizStorage.parse(stored, key);
        raw = loaded
          ? normalizeStoredState(parsed, new Map(loaded.questions.map((q) => [String(q.id), q])), bank.preserveRetiredRecords === true)
          : window.QuizRecordSchema.validate(parsed, "hub");
      }
    } catch (error) {
      return { total, error: error.message };
    }
    const done = raw && raw.done && typeof raw.done === "object" ? Object.keys(raw.done).length : 0;
    const wrong = raw && Array.isArray(raw.wrong) ? raw.wrong.length : 0;
    const notes = raw && raw.notes && typeof raw.notes === "object" ? Object.keys(raw.notes).length : 0;
    let correct = 0;
    let scored = 0;
    if (raw && raw.done && typeof raw.done === "object") {
      for (const result of Object.values(raw.done)) {
        if (!result || typeof result !== "object" || result.correct === null) continue;
        if (result.correct === true) correct += 1;
        if (result.correct === true || result.correct === false) scored += 1;
      }
    }
    return {
      total,
      done: Math.min(done, total || done),
      wrong,
      notes,
      percent: total ? Math.round((Math.min(done, total) / total) * 100) : 0,
      accuracy: loaded && scored ? Math.round((correct / scored) * 100) : null,
    };
  }

  async function runLegacyImport(bank) {
    if (isExternalBank(bank)) return;
    if (!bank.legacy || typeof bank.legacy.read !== "function") return;
    const flag = bank.legacy.flag || `quizhub_migrated_${bank.id}`;
    const storage = window.QuizStorage;
    if (await storage.readRaw(flag) !== null) return;
    const key = bankStorageKey(bank);
    const entries = [{ key: flag, raw: String(Date.now()), expectedRaw: null }];
    if (await storage.readRaw(key) === null) {
      const imported = await bank.legacy.read();
      if (imported) {
        window.QuizRecordSchema.validate(imported, "hub");
        entries.push({ key, value: imported, expectedRaw: null });
      }
    }
    try {
      await storage.transaction(entries);
    } catch (error) {
      if (!(error instanceof storage.ConflictError) || await storage.readRaw(flag) === null) throw error;
    }
  }

  async function renderBankChooser(message) {
    if (!el.bankGrid) return;
    const version = ++bankChooserVersion;
    const selectionVersion = bankSelectionVersion;
    if (!banks.length) {
      el.bankGrid.innerHTML =
        '<p class="bank-loading">banks.js 里还没有登记任何题库。</p>';
      return;
    }
    if (el.banksNote) {
      el.banksNote.textContent = message || `共 ${banks.length} 个题库 · 进度分开保存`;
    }
    const visible = banks.map((bank, index) => ({ bank, index }))
      .filter(({ bank }) => bankFilter === "all" || bankFilter === (/408|relax/.test(bank.id) ? "computer" : "math"));
    const overviews = await Promise.all(visible.map(({ bank }) => bankOverview(bank)));
    if (version !== bankChooserVersion || selectionVersion !== bankSelectionVersion || document.body.dataset.view !== "banks") return;
    const cards = document.createDocumentFragment();
    visible.forEach(({ bank, index }, i) => {
      const external = isExternalBank(bank);
      const overview = overviews[i];
      // 独立页面题库用 <a>，这样中键、右键新标签页打开都照常可用。
      const card = document.createElement(external ? "a" : "button");
      if (external) {
        card.href = bank.href;
      } else {
        card.type = "button";
      }
      card.className = "bank-card";
      if (external) card.classList.add("is-external");
      if (activeBank && activeBank.id === bank.id) card.classList.add("is-active");
      card.dataset.bank = bank.id;
      card.dataset.accent = String((index % 6) + 1);
      const tags = Array.isArray(bank.tags) ? bank.tags : [];
      card.innerHTML = `
        <div class="bank-card-head">
          <span class="bank-badge">${escapeHtml(bank.badge || bank.name.slice(0, 2))}</span>
          ${
            external
              ? '<span class="subject-arrow" aria-hidden="true">↗</span>'
              : activeBank && activeBank.id === bank.id
                ? '<span class="bank-card-flag">当前题库</span>'
                : '<span class="subject-arrow" aria-hidden="true">→</span>'
          }
        </div>
        <h3>${escapeHtml(bank.name)}</h3>
        ${bank.subtitle ? `<p class="bank-sub">${escapeHtml(bank.subtitle)}</p>` : ""}
        ${
          tags.length
            ? `<div class="bank-tags">${tags
                .map((tag) => `<span class="bank-tag">${escapeHtml(tag)}</span>`)
                .join("")}</div>`
            : ""
        }
        ${
          external
            ? `<div class="bank-stats">
          <span>题量 <strong>${bank.total || "—"}</strong></span>
          <span class="bank-open-hint">进度在该页面单独保存</span>
        </div>`
            : overview.error ? `<div class="bank-stats bank-record-error" role="status">${escapeHtml(overview.error)}</div>` : `<div class="bank-stats">
          <span>题量 <strong>${overview.total || "—"}</strong></span>
          <span>已做 <strong>${overview.done}</strong></span>
          <span>错题 <strong>${overview.wrong}</strong></span>
          <span>正确率 <strong>${overview.accuracy === null ? "—" : `${overview.accuracy}%`}</strong></span>
        </div>
        <div class="progress-bar"><i style="width:${overview.percent}%"></i></div>`
        }
      `;
      if (!external) card.addEventListener("click", () => selectBank(bank.id));
      cards.appendChild(card);
    });
    el.bankGrid.replaceChildren(cards);
    updateResumeBank();
  }

  function showBankChooser(message) {
    bankSelectionVersion += 1;
    flushNoteSave();
    noteEditorOpen = false;
    notePreviewMode = false;
    if (window.QuizAI) window.QuizAI.close();
    document.body.dataset.bank = "";
    el.bankGrid.setAttribute("aria-busy", "false");
    updateTopbar();
    showView("banks");
    return renderBankChooser(message);
  }

  function updateTopbar() {
    if (el.brandTitle) el.brandTitle.textContent = activeBank ? activeBank.name : "刷题中心";
    if (el.brandSub) {
      el.brandSub.textContent = activeBank
        ? `${meta.total} 题 · 进度自动保存`
        : "选择一个题库开始";
    }
    if (el.btnHome) {
      const hasActiveBank = !!activeBank;
      const homeHint = hasActiveBank ? `返回「${activeBank.name}」题库首页` : "先选择一个题库";
      el.btnHome.disabled = !hasActiveBank;
      el.btnHome.title = homeHint;
      el.btnHome.setAttribute("aria-label", hasActiveBank ? `题库首页，${activeBank.name}` : `题库首页，${homeHint}`);
    }
    if (el.btnReset) el.btnReset.classList.toggle("hidden", !activeBank);
    if (el.btnMethods) el.btnMethods.classList.toggle("hidden", !hasMethodLibrary());
  }

  function syncLocationNav(viewName) {
    const currentByButton = new Map([
      [el.btnBanks, viewName === "banks"],
      [el.btnHome, viewName === "home"],
      [el.btnReview, viewName === "review"],
    ]);
    for (const [button, isCurrent] of currentByButton) {
      if (!button) continue;
      button.classList.toggle("is-current", isCurrent);
      if (isCurrent) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
  }

  function selectBank(bankId, options) {
    const selectionVersion = ++bankSelectionVersion;
    const bank = bankById(bankId);
    if (!bank) {
      showBankChooser("这个题库已不可用，请重新选择。");
      return Promise.resolve(false);
    }
    // 独立页面题库不由本引擎驱动，卡片本身就是链接，不该走到这里。
    if (isExternalBank(bank)) return Promise.resolve(false);
    if (activeBank && activeBank.id === bank.id && data) {
      renderHome();
      return Promise.resolve(true);
    }
    if (el.banksNote) el.banksNote.textContent = `正在载入「${bank.name}」…`;
    el.loadError.hidden = true;
    el.bankGrid.setAttribute("aria-busy", "true");
    return loadBankData(bank)
      .then(async (loaded) => {
        if (selectionVersion !== bankSelectionVersion) return false;
        await runLegacyImport(bank);
        if (selectionVersion !== bankSelectionVersion) return false;
        return activateBank(bank, loaded, selectionVersion);
      })
      .catch((error) => {
        if (selectionVersion !== bankSelectionVersion) return false;
        failedBankId = bank.id;
        el.bankGrid.setAttribute("aria-busy", "false");
        const detail = error && error.message ? error.message : "题库加载失败";
        if (options && options.silent) {
          showBankChooser(detail);
        } else {
          showBankChooser(detail);
          toast(detail);
        }
        el.loadError.hidden = false;
        return false;
      });
  }

  async function activateBank(bank, loaded, selectionVersion) {
    const nextStorageKey = bankStorageKey(bank);
    const nextQuestionIndex = new Map(loaded.questions.map((q) => [String(q.id), q]));
    let nextStore = stateStores.get(bank.id);
    if (!nextStore) {
      nextStore = await window.QuizStorage.open(nextStorageKey, {
        empty: emptyState,
        normalize: (value) => normalizeStoredState(value, nextQuestionIndex, bank.preserveRetiredRecords === true),
        overwritePaths: ["last"],
        setPaths: ["wrong", "retiredRecords.wrong"],
        atomicPaths: ["done.*", "notes.*", "drafts.*", "retiredRecords.done.*", "retiredRecords.notes.*", "retiredRecords.drafts.*"],
      });
      if (selectionVersion !== bankSelectionVersion) return false;
      stateStores.set(bank.id, nextStore);
      nextStore.subscribe((event) => handleStateEvent(nextStore, event));
    } else if (!nextStore.pending) {
      await nextStore.refresh();
      if (selectionVersion !== bankSelectionVersion) return false;
      if (nextStore.error) throw nextStore.error;
    }
    el.bankGrid.setAttribute("aria-busy", "false");
    flushNoteSave();
    noteEditorOpen = false;
    notePreviewMode = false;
    unsavedNoteIds.clear();
    lastStorageWarning = "";
    if (el.storageWarning) el.storageWarning.hidden = true;

    activeBank = bank;
    data = loaded;
    meta = loaded.meta;
    allQuestions = loaded.questions;
    questionsById = nextQuestionIndex;
    questionsBySubject = new Map();
    questionsByChapter = new Map();
    for (const q of allQuestions) {
      const subjectList = questionsBySubject.get(q.subject);
      if (subjectList) subjectList.push(q);
      else questionsBySubject.set(q.subject, [q]);
      const chapterKey = chapterIndexKey(q.subject, q.chapterKey);
      const chapterList = questionsByChapter.get(chapterKey);
      if (chapterList) chapterList.push(q);
      else questionsByChapter.set(chapterKey, [q]);
    }
    STORAGE_KEY = nextStorageKey;
    methodFamilyFilter = "all";
    session = { list: [], index: 0, mode: "home", attempts: {}, drafts: {} };
    activeStateStore = nextStore;
    state = nextStore.value;
    document.body.dataset.bank = bank.id;
    try {
      localStorage.setItem(LAST_BANK_KEY, bank.id);
    } catch (_) {}
    if (window.QuizAI) window.QuizAI.setBank(bank, meta);
    updateTopbar();
    renderHome();
    if (nextStore.error) showStorageWarning(nextStore.error.message);
    return true;
  }

  /** 题库里图片是相对自己目录写的，这里补上题库根路径 */
  function resolveAssetUrl(source) {
    const raw = String(source || "").trim();
    if (!raw) return raw;
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//") || raw.startsWith("/")) return raw;
    if (raw.startsWith("#") || raw.startsWith("?")) return raw;
    const assetBank = renderingBankOverride || activeBank;
    const base = assetBank && assetBank.assetBase !== undefined
      ? assetBank.assetBase
      : assetBank
        ? assetBank.data.replace(/[^/]*$/, "")
        : "";
    if (!base) return raw;
    return `${base.replace(/\/*$/, "/")}${raw.replace(/^\.\//, "")}`;
  }

  function hasMethodLibrary() {
    return !!(meta && Array.isArray(meta.methodLibrary) && meta.methodLibrary.length);
  }

  function methodById(id) {
    if (!hasMethodLibrary()) return null;
    return meta.methodLibrary.find((method) => method.id === id) || null;
  }

  function methodsForQuestion(q) {
    if (!q || !Array.isArray(q.methods) || !hasMethodLibrary()) return [];
    return q.methods.map((id) => methodById(id)).filter(Boolean);
  }

  function renderMethodHint(q) {
    if (!el.methodHint) return;
    const methods = methodsForQuestion(q);
    if (!methods.length) {
      el.methodHint.classList.add("hidden");
      el.methodHint.innerHTML = "";
      return;
    }
    const primary = methods[0];
    const supporting = methods.slice(1);
    const rows = [
      `<p><b>识别信号</b> ${escapeHtml(primary.signal || "")}</p>`,
      `<p><b>第一动作</b> ${escapeHtml(primary.move || "")}</p>`,
    ];
    if (primary.pitfall) rows.push(`<p><b>易错</b> ${escapeHtml(primary.pitfall)}</p>`);
    if (supporting.length) {
      rows.push(
        `<p><b>辅助通法</b> ${escapeHtml(
          supporting.map((method) => `${method.id} ${method.name}`).join("、")
        )}</p>`
      );
    }
    el.methodHint.classList.remove("hidden");
    el.methodHint.innerHTML = `
      <details>
        <summary>本题通法：${escapeHtml(primary.id)} ${escapeHtml(primary.name)}</summary>
        <div class="method-hint-body">${rows.join("")}</div>
      </details>
    `;
    typesetMath(el.methodHint);
  }

  function openMethodCenter() {
    if (!hasMethodLibrary()) {
      toast("本题库没有通法库");
      return;
    }
    renderMethodCenter();
    showView("methods");
  }

  function renderMethodCenter() {
    const families = ["all", ...new Set(meta.methodLibrary.map((method) => method.family))];
    if (el.methodFilter) {
      el.methodFilter.innerHTML = "";
      for (const family of families) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `method-chip${family === methodFamilyFilter ? " is-active" : ""}`;
        chip.textContent = family === "all" ? "全部" : family;
        chip.setAttribute("aria-pressed", String(family === methodFamilyFilter));
        chip.addEventListener("click", () => {
          methodFamilyFilter = family;
          renderMethodCenter();
        });
        el.methodFilter.appendChild(chip);
      }
    }
    if (!el.methodList) return;
    const list = meta.methodLibrary.filter(
      (method) => methodFamilyFilter === "all" || method.family === methodFamilyFilter
    );
    el.methodList.innerHTML = list
      .map(
        (method) => `
        <article class="method-card">
          <div class="method-card-head">
            <span class="method-id">${escapeHtml(method.id)}</span>
            <h3>${escapeHtml(method.name)}</h3>
            <span class="method-family">${escapeHtml(method.family || "")}</span>
          </div>
          <dl>
            ${method.question ? `<dt>要解决</dt><dd>${escapeHtml(method.question)}</dd>` : ""}
            ${method.signal ? `<dt>识别信号</dt><dd>${escapeHtml(method.signal)}</dd>` : ""}
            ${method.move ? `<dt>第一动作</dt><dd>${escapeHtml(method.move)}</dd>` : ""}
            ${method.pitfall ? `<dt>易错</dt><dd>${escapeHtml(method.pitfall)}</dd>` : ""}
          </dl>
          ${
            Array.isArray(method.steps) && method.steps.length
              ? `<ol>${method.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol>`
              : ""
          }
        </article>
      `
      )
      .join("");
    typesetMath(el.methodList);
  }

  /* ==================== 题库层结束 ==================== */

  function correctnessForChoice(q, choice) {
    if (isSubjectiveQuestion(q) || q.unscoredReason) return null;
    const answerParts = getAnswerParts(q);
    if (!answerParts.length) return null;
    return (
      choice.length === answerParts.length &&
      answerParts.every((answer, index) => choice.charAt(index) === answer)
    );
  }

  function referencesMissingQuestion(position, questionIndex) {
    return position && position.questionId != null && !questionIndex.has(String(position.questionId));
  }

  function partitionStoredPosition(current, archived, questionIndex) {
    if (referencesMissingQuestion(current, questionIndex)) return { active: null, retired: current };
    if (archived && archived.questionId != null && !referencesMissingQuestion(archived, questionIndex)) {
      return { active: current == null ? archived : current, retired: undefined };
    }
    return { active: current, retired: archived };
  }

  function stateRecordEntries(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];
  }

  /** 当前题与移除题按ID分区，移除题的原记录不裁剪；重新入库时恢复到当前区。 */
  function partitionStoredRecords(parsed, questionIndex) {
    const archived = parsed.retiredRecords && typeof parsed.retiredRecords === "object"
      ? parsed.retiredRecords
      : {};
    const active = { done: Object.create(null), wrong: [], notes: Object.create(null), drafts: Object.create(null), last: null };
    const retiredRecords = { ...archived, done: Object.create(null), wrong: [], notes: Object.create(null), drafts: Object.create(null) };
    for (const collection of ["done", "notes", "drafts"]) {
      const records = new Map([...stateRecordEntries(archived[collection]), ...stateRecordEntries(parsed[collection])]);
      for (const [id, value] of records) {
        const target = questionIndex.has(id) ? active : retiredRecords;
        target[collection][id] = value;
      }
    }
    const wrongIds = new Set([
      ...(Array.isArray(archived.wrong) ? archived.wrong : []),
      ...(Array.isArray(parsed.wrong) ? parsed.wrong : []),
    ].map(String));
    for (const id of wrongIds) {
      const target = questionIndex.has(id) ? active : retiredRecords;
      target.wrong.push(id);
    }
    const position = partitionStoredPosition(parsed.last, archived.last, questionIndex);
    active.last = position.active;
    if (position.retired != null) retiredRecords.last = position.retired;
    return { active, retiredRecords };
  }

  function normalizeStoredState(parsed, questionIndex = questionsById,
    preserveRetiredRecords = activeBank && activeBank.preserveRetiredRecords === true) {
    window.QuizRecordSchema.validate(parsed, "hub");
    const partitioned = preserveRetiredRecords ? partitionStoredRecords(parsed, questionIndex) : null;
    const current = partitioned ? partitioned.active : parsed;
    const done = {};
    if (current.done && typeof current.done === "object" && !Array.isArray(current.done)) {
      for (const [id, result] of Object.entries(current.done)) {
        const q = questionIndex.get(id);
        if (!q || !result || typeof result !== "object") continue;
        if (isSubjectiveQuestion(q)) {
          const choice = String(result.choice || "").toUpperCase();
          if (choice !== "REVIEWED") throw new TypeError(`题目 ${id} 的作答类型与题目不一致，已保留原记录。`);
          const review = ["pending", "mastered", "revisit"].includes(result.review)
            ? result.review
            : "pending";
          done[id] = {
            ...result,
            choice: "REVIEWED",
            response: String(result.response || "").slice(0, RESPONSE_MAX_LEN),
            review,
            correct: null,
            ts: Number.isFinite(result.ts) ? result.ts : 0,
          };
          continue;
        }
        const choice = (Array.isArray(result.choice)
          ? result.choice.join("")
          : String(result.choice || "")
        ).toUpperCase();
        const expectedLength = getChoicePartCount(q);
        if (!/^[A-E]+$/.test(choice) || choice.length !== expectedLength) throw new TypeError(`题目 ${id} 的选择作答格式不匹配，已保留原记录。`);
        done[id] = {
          ...result,
          choice,
          // `correct` is derived from the current dataset so answer fixes do
          // not leave historical statistics permanently stale.
          correct: correctnessForChoice(q, choice),
          ts: Number.isFinite(result.ts) ? result.ts : 0,
        };
      }
    }

    const wrongSet = new Set(
      Array.isArray(current.wrong)
        ? current.wrong.map(String).filter((id) => questionIndex.has(id))
        : []
    );
    for (const [id, result] of Object.entries(done)) {
      const q = questionIndex.get(id);
      if (isSubjectiveQuestion(q)) {
        // "pending" only means the reference answer was viewed and the user has
        // not judged the attempt yet. Dropping the item here silently removed
        // bookmarked mistakes, so only an explicit "mastered" clears it.
        if (result.review === "revisit") wrongSet.add(id);
        else if (result.review === "mastered") wrongSet.delete(id);
      } else if (result.correct === false) {
        wrongSet.add(id);
      } else if (result.correct === true) {
        wrongSet.delete(id);
      }
    }

    const notes = {};
    if (current.notes && typeof current.notes === "object" && !Array.isArray(current.notes)) {
      for (const [id, note] of Object.entries(current.notes)) {
        if (!questionIndex.has(id) || !note || typeof note !== "object") continue;
        const text = String(note.text || "");
        if (!text.trim()) continue;
        notes[id] = {
          ...note,
          text,
          updatedAt: Number.isFinite(note.updatedAt) ? note.updatedAt : 0,
        };
      }
    }

    const validModes = new Set(["wrong", "subject", "chapter", "notes"]);
    const drafts = {};
    for (const [id, text] of stateRecordEntries(current.drafts)) {
      if (!questionIndex.has(id) || typeof text !== "string" || !text) continue;
      drafts[id] = text.slice(0, isSubjectiveQuestion(questionIndex.get(id)) ? RESPONSE_MAX_LEN : 10);
    }
    const last =
      current.last && typeof current.last === "object" && validModes.has(current.last.mode)
        && !referencesMissingQuestion(current.last, questionIndex)
        ? {
            ...current.last,
            mode: current.last.mode,
            index:
              Number.isInteger(current.last.index) && current.last.index >= 0 ? current.last.index : 0,
            ...(current.last.questionId != null ? { questionId: String(current.last.questionId) } : {}),
          }
        : null;
    const normalized = { ...parsed, done, wrong: [...wrongSet], last, notes, drafts };
    if (partitioned) normalized.retiredRecords = partitioned.retiredRecords;
    return normalized;
  }

  function handleStateEvent(store, event) {
    if (event.type === "error") {
      if (store === activeStateStore) showStorageWarning(event.error.message);
      return;
    }
    if (store !== activeStateStore) return;
    const noteId = el.noteInput?.dataset.questionId;
    const previousNote = noteId ? getNoteText(noteId) : "";
    state = event.value;
    const noteChanged = event.type !== "local" && noteId && getNoteText(noteId) !== previousNote;
    if (noteChanged && noteImageEditor.serialize() === previousNote) {
      const { selectionStart, selectionEnd, selectionDirection } = el.noteInput;
      noteImageEditor.load(getNoteText(noteId));
      el.noteInput.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      updateNoteStatus();
    }
    if ((event.type === "saved" || event.type === "external") && !store.pending) {
      lastStorageWarning = "";
      el.storageWarning.hidden = true;
      unsavedNoteIds.clear();
      updateNoteStatus();
    }
    if (event.type !== "external") return;
    if (document.body.dataset.view === "home") renderHome();
    else if (document.body.dataset.view === "quiz" && !document.activeElement?.matches("textarea")) {
      renderQuestion(null, { rememberPosition: false });
    }
  }

  function saveState(mutator) {
    const store = activeStateStore;
    if (!store) return Promise.resolve(false);
    let saving;
    try {
      saving = typeof mutator === "function" ? store.update(mutator) : store.flush();
    } catch (error) {
      showStorageWarning(error.message);
      return Promise.resolve(false);
    }
    return saving.then(() => true, (error) => {
      if (store === activeStateStore) showStorageWarning(error.message);
      return false;
    });
  }

  function showStorageWarning(message) {
    if (lastStorageWarning === message) return;
    lastStorageWarning = message;
    if (el.storageWarning) {
      el.storageWarning.textContent = message;
      if (activeStateStore?.pending && !(activeStateStore.error instanceof window.QuizStorage.ConflictError)) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "btn btn-ghost";
        retry.textContent = "重试保存";
        retry.addEventListener("click", () => saveState().then((saved) => { if (saved) toast("记录已保存"); }));
        el.storageWarning.appendChild(retry);
      }
      el.storageWarning.hidden = false;
      el.storageWarning.setAttribute("aria-live", "assertive");
    } else {
      toast(message);
    }
  }

  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.toast.classList.remove("show"), 1800);
  }

  function applyTheme(theme, persist) {
    const nextTheme = theme === "dark" ? "dark" : "light";
    const isDark = nextTheme === "dark";
    document.documentElement.dataset.theme = nextTheme;
    document.documentElement.style.colorScheme = nextTheme;

    const themeColor = $("#theme-color");
    if (themeColor) themeColor.content = isDark ? "#15181b" : "#f3f5f7";
    if (el.btnTheme) {
      el.btnTheme.textContent = isDark ? "☀ 浅色" : "☾ 暗色";
      el.btnTheme.setAttribute("aria-pressed", String(isDark));
      el.btnTheme.setAttribute("aria-label", isDark ? "切换到浅色主题" : "切换到暗色主题");
      el.btnTheme.title = isDark ? "切换到浅色主题" : "切换到暗色主题";
    }

    if (!persist) return;
    try {
      localStorage.setItem(THEME_KEY, nextTheme);
    } catch (_) {
      showStorageWarning("浏览器无法保存主题，本次切换仅在当前页面有效");
    }
  }

  function toggleTheme() {
    const currentTheme = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    applyTheme(currentTheme === "dark" ? "light" : "dark", true);
  }

  function setStudyPanel(mode) {
    const showAi = mode === "ai";
    el.studyNoteView.hidden = showAi;
    el.studyAiView.hidden = !showAi;
    el.btnStudyNotes.setAttribute("aria-selected", String(!showAi));
    el.btnStudyNotes.tabIndex = showAi ? -1 : 0;
    el.btnStudyNotes.classList.toggle("active", !showAi);
    el.btnAi.setAttribute("aria-selected", String(showAi));
    el.btnAi.tabIndex = showAi ? 0 : -1;
    el.btnAi.classList.toggle("active", showAi);
  }

  function activateStudyPanel(mode) {
    if (mode === "ai") window.QuizAI.open();
    else window.QuizAI.close({ restoreFocus: false });
  }

  function handleStudyPanelKeydown(event) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const tabs = [el.btnStudyNotes, el.btnAi];
    let index = tabs.indexOf(event.currentTarget);
    if (event.key === "Home") index = 0;
    else if (event.key === "End") index = tabs.length - 1;
    else if (event.key === "ArrowRight") index = (index + 1) % tabs.length;
    else index = (index - 1 + tabs.length) % tabs.length;
    event.preventDefault();
    activateStudyPanel(index === 0 ? "note" : "ai");
    tabs[index].focus();
  }

  function showView(name) {
    if (name !== "quiz" && window.QuizAI) window.QuizAI.close({ restoreFocus: false });
    document.body.dataset.view = name;
    el.btnSearch.hidden = name === "banks" || !activeBank;
    syncLocationNav(name);
    const views = {
      banks: el.viewBanks,
      home: el.viewHome,
      chapters: el.viewChapters,
      methods: el.viewMethods,
      quiz: el.viewQuiz,
      review: el.viewReview,
    };
    for (const [viewName, node] of Object.entries(views)) {
      if (!node) continue;
      const active = viewName === name;
      node.classList.toggle("hidden", !active);
      node.setAttribute("aria-hidden", String(!active));
    }
    const focusTarget =
      name === "banks"
        ? el.banksTitle || el.viewBanks
        : name === "home"
          ? el.homeTitle || el.viewHome
          : name === "chapters"
            ? el.chapterTitle || el.viewChapters
            : name === "methods"
              ? el.methodsTitle || el.viewMethods
              : name === "review"
                ? el.reviewTitle || el.viewReview
                : el.quizTitle || el.stem || el.viewQuiz;
    if (focusTarget) {
      focusTarget.tabIndex = -1;
      focusTarget.focus({ preventScroll: true });
    }
    requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0, behavior: "auto" }));
    if (name !== "quiz") syncRoute();
  }

  function currentRoute() {
    const view = document.body.dataset.view || "banks";
    const route = { view };
    if (view === "banks" || view === "review" || !activeBank) return { view };
    route.bank = activeBank.id;
    if (view === "chapters") {
      if (el.viewChapters.dataset.mode === "wrong") route.mode = "wrong";
      else route.subject = el.viewChapters.dataset.subject;
    }
    if (view === "quiz") {
      route.mode = session.mode;
      route.subject = session.subject;
      route.chapter = session.chapterKey;
      route.question = currentQ() ? String(currentQ().id) : "";
    }
    return route;
  }

  function routeHash(route) {
    return `#${new URLSearchParams(Object.entries(route).filter(([, value]) => value != null && value !== "")).toString()}`;
  }

  function syncRoute(replace = false) {
    if (restoringRoute) return;
    const hash = routeHash(currentRoute());
    if (location.hash === hash) return;
    history[replace ? "replaceState" : "pushState"]({ quizhub: true }, "", hash);
  }

  async function restoreRoute() {
    const version = ++routeVersion;
    restoringRoute = true;
    flushNoteSave();
    const params = new URLSearchParams(location.hash.slice(1));
    const view = params.get("view") || "banks";
    try {
      if (view === "banks") {
        showBankChooser();
        return;
      }
      if (view === "review") {
        showView("review");
        if (!window.QuizBookReview) throw new Error("整册复习模块未加载，请刷新页面后重试。");
        await window.QuizBookReview.open();
        return;
      }
      const bank = bankById(params.get("bank"));
      if (!bank || isExternalBank(bank)) throw new Error("链接中的题库不可用，请重新选择。");
      if (!await selectBank(bank.id, { silent: true })) return;
      if (version !== routeVersion) return;
      if (view === "home") return;
      if (view === "methods") {
        openMethodCenter();
        return;
      }
      if (view === "chapters") {
        if (params.get("mode") === "wrong") openWrongBook();
        else if (questionsBySubject.has(params.get("subject"))) openChapters(params.get("subject"));
        else throw new Error("链接中的分类已不可用。");
        return;
      }
      if (view !== "quiz") throw new Error("这个页面链接无法识别。");
      const q = questionsById.get(params.get("question"));
      if (!q) throw new Error("链接中的题目已不在当前题库。");
      let mode = params.get("mode") || "subject";
      let subject = params.get("subject") || (["subject", "chapter"].includes(mode) ? q.subject : undefined);
      const chapterKey = params.get("chapter");
      let list;
      if (mode === "wrong") list = wrongQuestions(params.get("subject") || undefined);
      else if (mode === "notes") list = notedQuestions();
      else if (mode === "chapter") list = chapterQuestions(subject, chapterKey);
      else if (mode === "subject") list = subjectQuestions(subject);
      else throw new Error("链接中的练习模式无法识别。");
      let index = list.findIndex((item) => String(item.id) === String(q.id));
      if (index < 0 && ["wrong", "notes"].includes(mode)) {
        mode = "subject";
        subject = q.subject;
        list = subjectQuestions(subject);
        index = list.findIndex((item) => String(item.id) === String(q.id));
        toast("这道题已不在该复习列表，已按题号打开。");
      }
      if (index < 0) throw new Error("题号与链接中的分类不一致。");
      startSession(list, { mode, subject, chapterKey, index });
    } catch (error) {
      showBankChooser(error.message);
      showStorageWarning(error.message);
    } finally {
      if (version === routeVersion) {
        restoringRoute = false;
        syncRoute(true);
      }
    }
  }

  function updateResumeBank() {
    let lastId;
    try { lastId = localStorage.getItem(LAST_BANK_KEY); }
    catch (error) { showStorageWarning(`无法读取上次题库：${error.message}`); }
    const bank = bankById(lastId);
    el.btnResumeBank.hidden = !bank || isExternalBank(bank);
    if (bank && !isExternalBank(bank)) {
      el.btnResumeBank.textContent = `继续上次 · ${bank.name}`;
      el.btnResumeBank.dataset.bank = bank.id;
    }
  }

  async function copyQuestionLink() {
    const url = new URL(routeHash(currentRoute()), PUBLIC_SITE_URL).href;
    try {
      await navigator.clipboard.writeText(url);
      toast("题目链接已复制");
    } catch (error) {
      const dialog = $("#share-dialog");
      $("#share-url").value = url;
      dialog.showModal();
      $("#share-url").select();
    }
  }

  function reportQuestion() {
    const q = currentQ();
    if (!q) return;
    const url = new URL(routeHash(currentRoute()), PUBLIC_SITE_URL).href;
    const body = `题库：${activeBank.name}\n题目 ID：${q.id}\n题目链接：${url}\n\n问题描述：\n\n建议或依据：`;
    el.reportPreview.value = body;
    el.reportLink.href = `https://github.com/Hokkaidoooo/quiz-hub/issues/new?${new URLSearchParams({ title: `题目反馈：${activeBank.name} ${q.id}`, body })}`;
    el.reportDialog.showModal();
  }

  const EMPTY_LIST = [];

  /**
   * 章节索引的唯一键。建索引和查索引都必须走这一个函数。
   * 修复的 bug：建索引时拼的是 subject + 空格 + chapterKey，查询时拼的是
   * subject + NUL + chapterKey，两边键永远对不上 —— chapterQuestions() 恒返回
   * 空数组，openChapters() 里的 if (!list.length) continue 于是跳过每一个章节，
   * 页面上只剩一条「本科目全部题目」。
   * 分隔符固定用 U+001F（单元分隔符）：subject 与 chapterKey 都不含该字符，
   * 所以不会出现 "a"+"b c" 和 "a b"+"c" 撞成同一个键的情况。
   */
  function chapterIndexKey(sid, ckey) {
    return `${sid}${ckey}`;
  }

  function subjectQuestions(sid) {
    return questionsBySubject.get(sid) || EMPTY_LIST;
  }

  function chapterQuestions(sid, ckey) {
    return questionsByChapter.get(chapterIndexKey(sid, ckey)) || EMPTY_LIST;
  }

  /** 错题列表；传入 subjectId 时按每日题或模拟卷过滤 */
  function wrongQuestions(subjectId) {
    const wrongSet = new Set(state.wrong.map(String));
    return allQuestions.filter((q) => {
      if (!wrongSet.has(String(q.id))) return false;
      if (subjectId && q.subject !== subjectId) return false;
      return true;
    });
  }

  function progressOf(list) {
    let done = 0;
    let correct = 0;
    let scored = 0;
    for (const q of list) {
      const r = state.done[q.id];
      if (r) {
        done += 1;
        if (r.correct !== null) scored += 1;
        if (r.correct === true) correct += 1;
      }
    }
    return { total: list.length, done, correct, scored };
  }

  function accuracyPercent(progress) {
    return progress.scored ? Math.round((progress.correct / progress.scored) * 100) : null;
  }

  function accuracyLabel(progress) {
    const percent = accuracyPercent(progress);
    return percent === null ? "—" : `${percent}%`;
  }

  function renderAccuracySummary() {
    const overall = progressOf(allQuestions);
    const overallPercent = accuracyPercent(overall);
    const incorrect = overall.scored - overall.correct;
    const overallDetail = overall.scored
      ? `答对 ${overall.correct} · 答错 ${incorrect} · 共判定 ${overall.scored}`
      : "完成答题后，这里会显示正确率";
    const groupedQuestions = new Map();
    for (const subject of meta.subjects) {
      const groupName = subject.group || subject.name;
      const current = groupedQuestions.get(groupName) || [];
      current.push(...subjectQuestions(subject.id));
      groupedQuestions.set(groupName, current);
    }
    const subjectItems = [...groupedQuestions.entries()]
      .map(([groupName, questions]) => {
        const progress = progressOf(questions);
        const percent = accuracyPercent(progress);
        const percentValue = percent === null ? 0 : percent;
        const detail = progress.scored
          ? `正确 ${progress.correct} / ${progress.scored}`
          : "暂无作答";
        const ariaLabel =
          percent === null
            ? `${groupName}正确率：暂无作答`
            : `${groupName}正确率：${percent}%`;
        return `
          <div class="accuracy-item">
            <div class="accuracy-item-head">
              <span>${escapeHtml(groupName)}</span>
              <strong>${accuracyLabel(progress)}</strong>
            </div>
            <div class="accuracy-detail">${detail}</div>
            <div class="accuracy-bar" role="progressbar" aria-label="${escapeHtml(
              ariaLabel
            )}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percentValue}">
              <i style="width:${percentValue}%"></i>
            </div>
          </div>
        `;
      })
      .join("");

    el.accuracySummary.innerHTML = `
      <div class="accuracy-overall">
        <span>总正确率</span>
        <strong id="accuracy-overall-value">${overallPercent === null ? "—" : `${overallPercent}%`}</strong>
        <small>${overallDetail}</small>
      </div>
      <div class="accuracy-subjects">${subjectItems}</div>
    `;
  }

  /** 计算机领域中英双语名言；按一年中的第几天轮换，当日固定 */
  const DAILY_QUOTES = [
    {
      zh: "空谈无益，给我看代码。",
      en: "Talk is cheap. Show me the code.",
      author: "Linus Torvalds",
    },
    {
      zh: "过早优化是万恶之源。",
      en: "Premature optimization is the root of all evil.",
      author: "Donald Knuth",
    },
    {
      zh: "程序首先是写给人读的，只是顺便让机器执行。",
      en: "Programs must be written for people to read, and only incidentally for machines to execute.",
      author: "Harold Abelson & Gerald Jay Sussman",
    },
    {
      zh: "调试的难度是写代码的两倍。因此，如果你写代码时已经用尽全力，你将没有余力调试。",
      en: "Debugging is twice as hard as writing the code in the first place. Therefore, if you write the code as cleverly as possible, you are, by definition, not smart enough to debug it.",
      author: "Brian Kernighan",
    },
    {
      zh: "计算机科学里只有两件难事：缓存失效和命名。",
      en: "There are only two hard things in Computer Science: cache invalidation and naming things.",
      author: "Phil Karlton",
    },
    {
      zh: "先让它跑起来，再让它正确，最后再让它快。",
      en: "Make it work, make it right, make it fast.",
      author: "Kent Beck",
    },
    {
      zh: "任何一个傻瓜都能写出计算机能理解的代码；优秀的程序员写出人能理解的代码。",
      en: "Any fool can write code that a computer can understand. Good programmers write code that humans can understand.",
      author: "Martin Fowler",
    },
    {
      zh: "预测未来最好的方式，就是去发明它。",
      en: "The best way to predict the future is to invent it.",
      author: "Alan Kay",
    },
    {
      zh: "简单的事情应当简单，复杂的事情应当可能。",
      en: "Simple things should be simple, complex things should be possible.",
      author: "Alan Kay",
    },
    {
      zh: "控制复杂性，是计算机编程的本质。",
      en: "Controlling complexity is the essence of computer programming.",
      author: "Brian Kernighan",
    },
    {
      zh: "学习一门新语言的唯一办法，是用它写程序。",
      en: "The only way to learn a new programming language is by writing programs in it.",
      author: "Dennis Ritchie",
    },
    {
      zh: "如果调试是去除 bug 的过程，那么编程一定是放入 bug 的过程。",
      en: "If debugging is the process of removing software bugs, then programming must be the process of putting them in.",
      author: "Edsger W. Dijkstra",
    },
    {
      zh: "用代码行数衡量编程进度，就像用重量衡量飞机制造进度。",
      en: "Measuring programming progress by lines of code is like measuring aircraft building progress by weight.",
      author: "Bill Gates",
    },
    {
      zh: "程序最重要的性质，是它是否实现了用户的意图。",
      en: "The most important property of a program is whether it accomplishes the intention of its user.",
      author: "C. A. R. Hoare",
    },
    {
      zh: "不要给烂代码写注释——重写它。",
      en: "Don't comment bad code — rewrite it.",
      author: "Brian Kernighan & P. J. Plauger",
    },
    {
      zh: "我最高产的一天之一，是扔掉一千行代码的那天。",
      en: "One of my most productive days was throwing away 1000 lines of code.",
      author: "Ken Thompson",
    },
    {
      zh: "有疑问时，用暴力解法。",
      en: "When in doubt, use brute force.",
      author: "Ken Thompson",
    },
    {
      zh: "删除的代码，才是已调试的代码。",
      en: "Deleted code is debugged code.",
      author: "Jeff Sickel",
    },
    {
      zh: "文档是你写给未来自己的情书。",
      en: "Documentation is a love letter that you write to your future self.",
      author: "Damian Conway",
    },
    {
      zh: "一门不影响你思考编程方式的语言，不值得去学。",
      en: "A language that doesn't affect the way you think about programming is not worth knowing.",
      author: "Alan Perlis",
    },
    {
      zh: "愚者无视复杂性，务实者忍受它，有人能规避它，天才消除它。",
      en: "Fools ignore complexity. Pragmatists suffer it. Some can avoid it. Geniuses remove it.",
      author: "Alan Perlis",
    },
    {
      zh: "最好的性能提升，是从「不能工作」到「能工作」。",
      en: "The best performance improvement is the transition from the nonworking state to the working state.",
      author: "John Ousterhout",
    },
    {
      zh: "软件的功能是让复杂看起来简单。",
      en: "The function of good software is to make the complex appear to be simple.",
      author: "Grady Booch",
    },
    {
      zh: "如果你优化一切，你将永远不快乐。",
      en: "If you optimize everything, you will always be unhappy.",
      author: "Donald Knuth",
    },
    {
      zh: "C 让你很容易射中自己的脚；C++ 让这更难，但一旦射中，整条腿都没了。",
      en: "C makes it easy to shoot yourself in the foot; C++ makes it harder, but when you do it blows your whole leg off.",
      author: "Bjarne Stroustrup",
    },
    {
      zh: "最有效的调试工具，仍是仔细思考，外加审慎放置的打印语句。",
      en: "The most effective debugging tool is still careful thought, coupled with judiciously placed print statements.",
      author: "Brian Kernighan",
    },
    {
      zh: "先解决问题，再写代码。",
      en: "First, solve the problem. Then, write the code.",
      author: "John Johnson",
    },
    {
      zh: "最便宜、最快、最可靠的组件，是那些根本不存在的组件。",
      en: "The cheapest, fastest, and most reliable components are those that aren't there.",
      author: "Gordon Bell",
    },
    {
      zh: "在软件可复用之前，它首先必须可用。",
      en: "Before software can be reusable it first has to be usable.",
      author: "Ralph Johnson",
    },
    {
      zh: "抽象是有选择的忽略。",
      en: "Abstraction is selective ignorance.",
      author: "Andrew Koenig",
    },
    {
      zh: "智能，是能够避免做事，却仍把事情做成。",
      en: "Intelligence is the ability to avoid doing work, yet getting the work done.",
      author: "Linus Torvalds",
    },
  ];

  function getDailyQuote(date = new Date()) {
    const start = new Date(date.getFullYear(), 0, 0);
    const dayOfYear = Math.floor((date - start) / 86400000);
    return DAILY_QUOTES[((dayOfYear % DAILY_QUOTES.length) + DAILY_QUOTES.length) % DAILY_QUOTES.length];
  }

  function renderHome() {
    if (!activeBank) {
      showBankChooser();
      return;
    }
    if (window.QuizAI) window.QuizAI.close();
    updateTopbar();
    showView("home");
    session.mode = "home";

    const results = Object.values(state.done);
    const totalDone = results.length;
    const scoredCount = results.filter((x) => x.correct !== null).length;
    const totalCorrect = results.filter((x) => x.correct === true).length;
    const wrongCount = state.wrong.length;
    const notesCount = notedQuestions().length;
    const quote = getDailyQuote();
    if (el.homeGreeting) el.homeGreeting.textContent = quote.en;
    if (el.homeNudge) el.homeNudge.textContent = quote.zh;
    if (el.homeQuoteAuthor) el.homeQuoteAuthor.textContent = `— ${quote.author}`;
    el.homeStats.innerHTML = `
      <span>题库 <strong>${escapeHtml(meta.total)}</strong> 题</span>
      <span>已做 <strong>${totalDone}</strong></span>
      <span>正确 <strong>${totalCorrect}</strong>${
        scoredCount ? `（${Math.round((totalCorrect / scoredCount) * 100)}%）` : ""
      }</span>
      <span>错题 <strong>${wrongCount}</strong></span>
      <span>笔记 <strong>${notesCount}</strong></span>
    `;
    renderAccuracySummary();

    el.subjectGrid.innerHTML = "";
    for (const s of meta.subjects) {
      const list = subjectQuestions(s.id);
      const p = progressOf(list);
      const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
      const card = document.createElement("button");
      card.type = "button";
      card.className = "subject-card";
      card.dataset.subject = s.id;
      card.innerHTML = `
        <div class="subject-card-heading">
          <span class="subject-code" aria-hidden="true">${escapeHtml(s.code || s.id.toUpperCase())}</span>
          <span class="subject-arrow" aria-hidden="true">→</span>
        </div>
        <h3>${escapeHtml(s.name)}</h3>
        <div class="meta">已做 ${p.done}/${p.total}<span>正确率 ${accuracyLabel(p)}</span></div>
        <div class="progress-bar"><i style="width:${pct}%"></i></div>
      `;
      card.addEventListener("click", () => openChapters(s.id));
      el.subjectGrid.appendChild(card);
    }

    el.btnContinue.disabled =
      !state.last ||
      !state.last.mode ||
      (state.last.mode === "wrong" && state.wrong.length === 0) ||
      (state.last.mode === "notes" && notesCount === 0);
    el.btnWrong.disabled = state.wrong.length === 0;
    if (el.btnNotes) el.btnNotes.disabled = notesCount === 0;
    if (el.btnMethods) el.btnMethods.classList.toggle("hidden", !hasMethodLibrary());
  }

  function notedQuestions() {
    return allQuestions
      .filter((q) => {
        const note = state.notes[q.id];
        return note && String(note.text || "").trim();
      })
      .sort(
        (a, b) =>
          (state.notes[b.id].updatedAt || 0) - (state.notes[a.id].updatedAt || 0)
      );
  }

  /** 「整套顺序刷」入口的文案，按题库类型给不同说法 */
  function allEntryCopy(subjectId, isDaily) {
    if (meta.allLabel) return { name: meta.allLabel, badge: meta.allBadge || "全部" };
    if (isDaily) return { name: "全部题目顺序刷", badge: "全部" };
    if (meta.mode === "papers") return { name: "整卷顺序刷", badge: "整卷" };
    return { name: "本科目全部题目", badge: "全部" };
  }

  function openChapters(subjectId) {
    const subj = meta.subjects.find((s) => s.id === subjectId);
    const chapters = meta.chapters[subjectId] || [];
    const isDaily = subjectId === "daily";
    if (el.viewChapters) {
      el.viewChapters.dataset.subject = subjectId;
      delete el.viewChapters.dataset.mode;
    }
    el.chapterTitle.textContent = subj ? subj.name : subjectId;
    if (el.btnBackChapters) el.btnBackChapters.textContent = "返回首页";
    el.chapterList.innerHTML = "";

    // 该科目 / 该套卷 / 该章的全部题目
    {
      const list = subjectQuestions(subjectId);
      const p = progressOf(list);
      const copy = allEntryCopy(subjectId, isDaily);
      const item = document.createElement("button");
      item.type = "button";
      item.className = "chapter-item";
      item.dataset.subject = subjectId;
      item.innerHTML = `
        <div class="left">
          <div class="name">${escapeHtml(copy.name)}</div>
          <div class="sub">共 ${p.total} 题 · 已做 ${p.done} · 正确率 ${accuracyLabel(p)}</div>
        </div>
        <span class="badge">${escapeHtml(copy.badge)}</span>
      `;
      item.addEventListener("click", () =>
        startSession(list, { mode: "subject", subject: subjectId, index: firstUnanswered(list) })
      );
      el.chapterList.appendChild(item);
    }

    for (const ch of chapters) {
      const list = chapterQuestions(subjectId, ch.key);
      if (!list.length) continue;
      const p = progressOf(list);
      const item = document.createElement("button");
      item.type = "button";
      item.className = "chapter-item";
      item.innerHTML = `
        <div class="left">
          <div class="name">${escapeHtml(ch.name)}</div>
          <div class="sub">共 ${p.total} 题 · 已做 ${p.done} · 正确率 ${accuracyLabel(p)}</div>
        </div>
        <span class="badge">${p.total}</span>
      `;
      item.addEventListener("click", () =>
        startSession(list, {
          mode: "chapter",
          subject: subjectId,
          chapterKey: ch.key,
          index: firstUnanswered(list),
        })
      );
      el.chapterList.appendChild(item);
    }

    showView("chapters");
  }

  function firstUnanswered(list) {
    for (let i = 0; i < list.length; i++) {
      if (!state.done[list[i].id]) return i;
    }
    return 0;
  }

  function startSession(list, opts) {
    if (!list.length) {
      toast("没有题目");
      return;
    }
    flushNoteSave();
    noteEditorOpen = false;
    noteEditorQuestionId = "";
    notePreviewMode = false;
    session = {
      list,
      index: Math.min(Math.max(opts.index || 0, 0), list.length - 1),
      mode: opts.mode || "chapter",
      subject: opts.subject,
      chapterKey: opts.chapterKey,
      attempts: {},
      drafts: {},
    };
    showView("quiz");
    renderQuestion("question");
  }

  function rememberSessionPosition() {
    const q = currentQ();
    const position = {
      mode: session.mode,
      index: session.index,
      ...(typeof session.subject === "string" ? { subject: session.subject } : {}),
      ...(typeof session.chapterKey === "string" ? { chapterKey: session.chapterKey } : {}),
      ...(q ? { questionId: String(q.id) } : {}),
    };
    if (window.QuizStorage.equal(state.last, position)) return;
    saveState((latest) => {
      latest.last = position;
    });
  }

  function resumeIndex(list, last) {
    if (!list.length) return 0;
    if (last && last.questionId) {
      const found = list.findIndex((q) => String(q.id) === String(last.questionId));
      if (found >= 0) return found;
    }
    const raw = last && Number.isInteger(last.index) ? last.index : 0;
    return Math.min(Math.max(raw, 0), list.length - 1);
  }

  function continueLast() {
    const last = state.last;
    if (!last) return;
    let list = [];
    if (last.mode === "wrong") {
      list = wrongQuestions(last.subject);
    } else if (last.mode === "notes") {
      list = notedQuestions();
    } else if (last.mode === "subject" && last.subject) {
      list = subjectQuestions(last.subject);
    } else if (last.mode === "chapter" && last.subject && last.chapterKey) {
      list = chapterQuestions(last.subject, last.chapterKey);
    } else {
      toast("无法恢复上次进度");
      return;
    }
    if (!list.length) {
      toast("题目列表为空");
      return;
    }
    startSession(list, {
      mode: last.mode,
      subject: last.subject,
      chapterKey: last.chapterKey,
      index: resumeIndex(list, last),
    });
  }

  function backToChaptersFromQuiz() {
    flushNoteSave();
    noteEditorOpen = false;
    notePreviewMode = false;
    if (session.mode === "wrong") {
      openWrongBook();
      return;
    }
    if (session.subject) {
      openChapters(session.subject);
      return;
    }
    renderHome();
  }

  function retryCurrentQuestion() {
    const q = currentQ();
    if (!q) return;
    const answered = session.mode === "wrong" ? session.attempts[q.id] : state.done[q.id];
    if (!answered) {
      toast("本题尚未作答");
      return;
    }
    flushNoteSave();
    noteEditorOpen = false;
    notePreviewMode = false;
    const questionId = String(q.id);
    delete session.attempts[questionId];
    saveState((latest) => {
      delete latest.done[questionId];
      delete latest.drafts[questionId];
      // A wrong-book question stays in the book until a replacement answer is
      // submitted. Retrying a just-corrected item must therefore restore it.
      if (session.mode === "wrong" && !latest.wrong.includes(questionId)) {
        latest.wrong.push(questionId);
      }
    });
    renderQuestion("option");
    toast("已清除本题作答，请重新完成");
  }

  function openWrongBook() {
    const allWrong = wrongQuestions();
    if (!allWrong.length) {
      toast("暂无错题");
      renderHome();
      return;
    }
    if (el.viewChapters) {
      delete el.viewChapters.dataset.subject;
      el.viewChapters.dataset.mode = "wrong";
    }
    el.chapterTitle.textContent = "错题本";
    if (el.btnBackChapters) el.btnBackChapters.textContent = "返回首页";
    el.chapterList.innerHTML = "";

    {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "chapter-item";
      item.dataset.wrongScope = "all";
      item.innerHTML = `
        <div class="left">
          <div class="name">全部错题</div>
          <div class="sub">全部分类 · 共 ${allWrong.length} 题</div>
        </div>
        <span class="badge">${allWrong.length}</span>
      `;
      item.addEventListener("click", () =>
        startSession(allWrong, { mode: "wrong", index: 0 })
      );
      el.chapterList.appendChild(item);
    }

    for (const s of meta.subjects) {
      const list = wrongQuestions(s.id);
      const item = document.createElement("button");
      item.type = "button";
      item.className = "chapter-item";
      item.dataset.wrongScope = s.id;
      item.dataset.subject = s.id;
      item.disabled = list.length === 0;
      item.innerHTML = `
        <div class="left">
          <div class="name">${escapeHtml(s.name)}</div>
          <div class="sub">${
            list.length ? `本分类错题 · 共 ${list.length} 题` : "本分类暂无错题"
          }</div>
        </div>
        <span class="badge">${list.length}</span>
      `;
      if (list.length) {
        item.addEventListener("click", () =>
          startSession(list, { mode: "wrong", subject: s.id, index: 0 })
        );
      }
      el.chapterList.appendChild(item);
    }

    showView("chapters");
  }

  function startNotesBook() {
    const list = notedQuestions();
    if (!list.length) {
      toast("暂无笔记");
      return;
    }
    startSession(list, { mode: "notes", index: 0 });
  }

  function currentQ() {
    return session.list[session.index];
  }

  function renderQuestion(focusTarget, options) {
    const q = currentQ();
    if (!q) return;

    flushNoteSave();
    if (!options || options.rememberPosition !== false) rememberSessionPosition();

    const total = session.list.length;
    const idx = session.index + 1;
    const pct = Math.round((idx / total) * 100);
    const answerParts = getAnswerParts(q);
    if (el.viewQuiz) el.viewQuiz.dataset.subject = q.subject || "";
    el.quizProgress.style.width = pct + "%";
    el.quizProgressText.textContent = `${idx} / ${total}`;
    // ARIA 挂在填充条上（视觉进度指示）；外层 bar 仅作轨道容器
    const progressBar = el.quizProgress;
    progressBar.setAttribute("role", "progressbar");
    progressBar.setAttribute("aria-valuemin", "0");
    progressBar.setAttribute("aria-valuemax", "100");
    progressBar.setAttribute("aria-valuenow", String(pct));
    progressBar.setAttribute("aria-label", `答题进度：${idx} / ${total}`);

    const modeLabel =
      session.mode === "wrong"
        ? session.subject
          ? `错题本 · ${q.subjectName}`
          : "错题本"
        : session.mode === "notes"
          ? "笔记本"
          : session.mode === "subject"
            ? q.subjectName + (q.subject === "daily" ? " · 全部题目" : " · 整卷")
            : q.chapter;

    if (el.quizTitle) {
      el.quizTitle.textContent = `${q.subjectName} · ${modeLabel} · 第 ${q.number} 题`;
    }
    el.quizMeta.innerHTML = `
      <span class="quiz-subject-mark" aria-hidden="true"></span>
      <strong>${escapeHtml(q.subjectName)}</strong>
      <span class="quiz-meta-separator" aria-hidden="true">/</span>
      <span>${escapeHtml(modeLabel)} · 第 ${escapeHtml(q.number)} 题</span>
    `;
    const showSource = activeBank.id === "ziming408" && Boolean(q.source);
    el.quizSource.textContent = showSource ? `来源：${q.source}` : "";
    el.quizSource.classList.toggle("hidden", !showSource);
    if (el.questionGuideText) {
      el.questionGuideText.textContent = isSubjectiveQuestion(q)
        ? meta.subjectiveLabel || "综合应用题"
        : q.unscoredReason
          ? `讨论题 · 不计判分：${q.unscoredReason}`
          : answerParts.length > 1
            ? `按顺序完成 ${answerParts.length} 个选择`
            : "选出最合适的一项";
    }
    if (el.shortcutHint) {
      el.shortcutHint.classList.toggle("hidden", isSubjectiveQuestion(q));
      el.shortcutHint.textContent = "键盘 A–E 也可作答";
    }

    el.stem.innerHTML = renderStructuredContent(window.QuizStemLayout.format(q.stem), "stem");
    renderMethodHint(q);
    if (window.QuizAI) window.QuizAI.setQuestion(q, { methods: methodsForQuestion(q) });
    el.options.innerHTML = "";
    el.feedback.classList.add("hidden");
    el.feedback.setAttribute("aria-hidden", "true");
    el.explanation.classList.add("hidden");
    el.explanation.setAttribute("aria-hidden", "true");
    if (el.postAnswer) el.postAnswer.classList.add("hidden");
    if (el.explanationPreview) {
      el.explanationPreview.classList.add("hidden");
      el.explanationPreview.innerHTML = "";
    }
    if (el.explanationBody) {
      el.explanationBody.classList.remove("hidden");
      el.explanationBody.innerHTML = "";
    }
    if (el.btnExplanationToggle) {
      el.btnExplanationToggle.classList.add("hidden");
      el.btnExplanationToggle.setAttribute("aria-expanded", "true");
    }
    const answered = session.mode === "wrong" ? session.attempts[q.id] : state.done[q.id];
    if (isSubjectiveQuestion(q)) {
      renderSubjectiveResponse(q, answered);
      if (answered) showResult(q, answered);
    } else {
      const partCount = getChoicePartCount(q);
      if (answered) {
        for (let partIndex = 0; partIndex < partCount; partIndex += 1) {
          renderOptionGroup(q, partIndex, answered);
        }
        showResult(q, answered);
      } else {
        const draft = state.drafts[q.id] || "";
        const partIndex = Math.min(draft.length, partCount - 1);
        renderOptionGroup(q, partIndex, null);
      }
    }
    setupNotePanel(q, false);

    el.btnPrev.disabled = session.index <= 0;
    el.btnNext.disabled = session.index >= session.list.length - 1;
    if (el.btnRetry) {
      el.btnRetry.classList.toggle("hidden", !answered);
      el.btnRetry.textContent = isSubjectiveQuestion(q) ? "重新作答" : "重做本题";
    }
    if (el.btnBackToChapters) {
      const canBackToChapters =
        session.mode === "wrong" ||
        ((session.mode === "subject" || session.mode === "chapter") && !!session.subject);
      el.btnBackToChapters.classList.toggle("hidden", !canBackToChapters);
      if (canBackToChapters) {
        el.btnBackToChapters.textContent =
          session.mode === "wrong" ? "返回错题本" : "返回分类";
      }
    }
    el.jumpInput.value = String(idx);
    el.jumpInput.max = String(total);

    installImageFallbacks(el.stem);
    installImageFallbacks(el.options);
    prepareScrollableTables(el.stem);
    prepareScrollableTables(el.options);
    typesetMath(el.stem);
    typesetMath(el.options);
    syncRoute();

    const target =
      focusTarget === "option"
        ? el.options.querySelector(".option:not(:disabled)")
        : focusTarget === "feedback"
          ? el.btnNextAnswer && !el.btnNextAnswer.classList.contains("hidden")
            ? el.btnNextAnswer
            : el.feedback
          : focusTarget === "note"
            ? el.noteInput
            : focusTarget === "question"
              ? el.quizTitle
            : null;
    if (target) {
      target.tabIndex = target.tabIndex < 0 ? -1 : target.tabIndex;
      target.focus({ preventScroll: true });
    }
    if (focusTarget === "question") {
      requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0, behavior: "auto" }));
    } else if (focusTarget === "option" && target) {
      requestAnimationFrame(() => target.scrollIntoView({ block: "nearest", behavior: "auto" }));
    }
    if (focusTarget === "feedback" && el.feedback) {
      const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      requestAnimationFrame(() => {
        (el.postAnswer || el.feedback).scrollIntoView({
          block: "nearest",
          behavior: reduceMotion ? "auto" : "smooth",
        });
      });
    }
  }

  function getChoicePartCount(q) {
    return Array.isArray(q.optionGroups) && q.optionGroups.length
      ? q.optionGroups.length
      : Math.max(getAnswerParts(q).length, 1);
  }

  function getAnswerParts(q) {
    if (isSubjectiveQuestion(q) || q.unscoredReason) return [];
    if (Array.isArray(q.answerParts) && q.answerParts.length) {
      return q.answerParts.map((part) => normalizeLetter(part));
    }
    const answer = normalizeLetter(q.answer);
    return answer ? [answer] : [];
  }

  function getOptionGroup(q, partIndex) {
    const configured = Array.isArray(q.optionGroups) ? q.optionGroups[partIndex] : null;
    return {
      label:
        configured && configured.label
          ? String(configured.label)
          : getChoicePartCount(q) > 1
            ? `第 ${partIndex + 1} 段`
            : "",
      options:
        configured && configured.options && typeof configured.options === "object"
          ? configured.options
          : q.options && typeof q.options === "object"
            ? q.options
            : {},
    };
  }

  function renderSubjectiveResponse(q, answered) {
    const wrapper = document.createElement("section");
    wrapper.className = "subjective-response";
    const heading = document.createElement("div");
    heading.className = "subjective-response-heading";
    heading.textContent = "我的作答";
    wrapper.appendChild(heading);

    if (answered) {
      const saved = document.createElement("div");
      saved.className = "subjective-response-saved";
      saved.innerHTML = answered.response
        ? renderMarkdownLite(answered.response)
        : '<span class="subjective-empty">未填写作答</span>';
      wrapper.appendChild(saved);
      el.options.appendChild(wrapper);
      return;
    }

    const textarea = document.createElement("textarea");
    textarea.className = "subjective-input";
    textarea.rows = 8;
    textarea.maxLength = RESPONSE_MAX_LEN;
    textarea.placeholder = "写下解题步骤、关键结论或最终答案…";
    textarea.value = state.drafts[q.id] || "";
    textarea.setAttribute("aria-label", "本题作答");
    const draftStatus = document.createElement("p");
    draftStatus.className = "draft-status";
    draftStatus.setAttribute("role", "status");
    draftStatus.textContent = textarea.value ? "已恢复作答草稿" : "作答草稿自动保存";
    textarea.addEventListener("input", () => {
      const text = textarea.value.slice(0, RESPONSE_MAX_LEN);
      draftStatus.textContent = "正在保存草稿…";
      saveState((latest) => {
        if (text) latest.drafts[q.id] = text;
        else delete latest.drafts[q.id];
      }).then((saved) => {
        if (textarea.value !== text) return;
        draftStatus.textContent = saved ? "草稿已保存" : "草稿未保存 · 请重试保存或导出备份";
      });
    });
    wrapper.appendChild(textarea);
    wrapper.appendChild(draftStatus);

    const actions = document.createElement("div");
    actions.className = "subjective-actions";
    const reveal = document.createElement("button");
    reveal.type = "button";
    reveal.className = "btn btn-primary";
    reveal.textContent = "查看参考答案";
    reveal.addEventListener("click", () => submitSubjectiveResponse(textarea.value));
    actions.appendChild(reveal);
    wrapper.appendChild(actions);
    el.options.appendChild(wrapper);
  }

  function submitSubjectiveResponse(response) {
    const q = currentQ();
    if (!q || !isSubjectiveQuestion(q)) return;
    const existing = session.mode === "wrong" ? session.attempts[q.id] : state.done[q.id];
    if (existing) return;
    const result = {
      choice: "REVIEWED",
      response: String(response || "").slice(0, RESPONSE_MAX_LEN),
      review: "pending",
      correct: null,
      ts: Date.now(),
    };
    if (session.mode === "wrong") session.attempts[q.id] = result;
    saveState((latest) => {
      latest.done[String(q.id)] = result;
      delete latest.drafts[String(q.id)];
    });
    renderQuestion("feedback");
  }

  function markSubjectiveReview(review) {
    if (!["mastered", "revisit"].includes(review)) return;
    const q = currentQ();
    if (!q || !isSubjectiveQuestion(q)) return;
    const result = session.mode === "wrong" ? session.attempts[q.id] : state.done[q.id];
    if (!result) return;
    const updated = { ...result, review, correct: null, ts: Date.now() };
    if (session.mode === "wrong") session.attempts[q.id] = updated;
    const questionId = String(q.id);
    saveState((latest) => {
      latest.done[questionId] = updated;
      if (review === "revisit") {
        if (!latest.wrong.includes(questionId)) latest.wrong.push(questionId);
      } else {
        latest.wrong = latest.wrong.filter((id) => id !== questionId);
      }
    });
    renderQuestion("feedback");
    toast(review === "mastered" ? "已标记为掌握" : "已加入错题本");
  }

  function renderOptionGroup(q, partIndex, answered) {
    const group = getOptionGroup(q, partIndex);
    const wrapper = document.createElement("section");
    wrapper.className = "option-group";
    wrapper.setAttribute("role", "group");
    if (group.label) {
      const label = document.createElement("div");
      label.className = "option-group-label";
      label.textContent = group.label;
      label.id = `quiz-option-group-label-${partIndex}`;
      wrapper.setAttribute("aria-labelledby", label.id);
      wrapper.appendChild(label);
    } else {
      wrapper.setAttribute("aria-label", "选项");
    }

    let letters = ["A", "B", "C", "D", "E"].filter((letter) => group.options[letter] != null);
    if (!letters.length) letters = ["A", "B", "C", "D"];
    for (const letter of letters) {
      const text =
        group.options[letter] != null
          ? group.options[letter]
          : "（选项解析不完整，请结合题干选择）";
      wrapper.appendChild(makeOptionBtn(q, partIndex, letter, text, answered));
    }
    el.options.appendChild(wrapper);
  }

  function makeOptionBtn(q, partIndex, letter, text, answered) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "option";
    btn.dataset.letter = letter;
    btn.dataset.partIndex = String(partIndex);
    btn.setAttribute("aria-keyshortcuts", `${letter} ${"ABCDE".indexOf(letter) + 1}`);
    btn.innerHTML = `<span class="key">${letter}</span><span class="text">${renderMarkdownLite(
      text || ""
    )}</span>`;
    const optionImages = Array.from(btn.querySelectorAll(".text img"));
    optionImages.forEach((img, index) => {
      if (!img.getAttribute("alt") || img.alt === "题目配图") {
        img.alt =
          optionImages.length > 1
            ? `选项 ${letter} 第 ${index + 1} 张配图`
            : `选项 ${letter} 配图`;
      }
    });

    if (answered) {
      btn.disabled = true;
      applyOptionStyle(btn, letter, answered.choice.charAt(partIndex), getAnswerParts(q)[partIndex]);
    } else {
      btn.addEventListener("click", () => chooseOption(letter, partIndex));
    }
    return btn;
  }

  function applyOptionStyle(btn, letter, choice, answer) {
    if (answer && letter === answer) btn.classList.add("correct");
    if (letter === choice && answer && letter !== answer) btn.classList.add("wrong");
    if (letter === choice) btn.classList.add("selected");
    const stateLabel =
      answer && letter === answer ? "正确答案" : letter === choice ? "你的选择" : "";
    if (stateLabel) {
      const marker = document.createElement("span");
      marker.className = "option-state";
      marker.textContent = stateLabel;
      btn.appendChild(marker);
      const textNode = btn.querySelector(".text");
      const accessibleParts = [textNode?.textContent?.trim() || ""];
      if (textNode) {
        textNode.querySelectorAll("img").forEach((img) => accessibleParts.push(img.alt || "配图"));
      }
      btn.setAttribute(
        "aria-label",
        `${letter}，${accessibleParts.filter(Boolean).join("，")}，${stateLabel}`
      );
    }
  }

  function normalizeLetter(value) {
    const letter = String(value || "").trim().toUpperCase();
    return /^[A-E]$/.test(letter) ? letter : "";
  }

  function chooseOption(letter, partIndex) {
    const q = currentQ();
    if (!q) return;
    const button = el.options.querySelector(
      `.option:not(:disabled)[data-letter="${letter}"][data-part-index="${partIndex}"]`
    );
    if (!button) return;
    const answered = session.mode === "wrong" ? session.attempts[q.id] : state.done[q.id];
    if (answered) return;

    const partCount = getChoicePartCount(q);
    const draft = state.drafts[q.id] || "";
    const expectedPart = Math.min(draft.length, partCount - 1);
    if (partIndex !== expectedPart) return;

    const choice = draft + letter;
    if (partIndex < partCount - 1) {
      saveState((latest) => { latest.drafts[String(q.id)] = choice; });
      renderQuestion("option");
      return;
    }
    submitAnswer(choice);
  }

  function submitAnswer(choice) {
    const q = currentQ();
    if (!q) return;
    const existing = session.mode === "wrong" ? session.attempts[q.id] : state.done[q.id];
    if (existing) return;

    const correct = correctnessForChoice(q, choice);
    const result = { choice, correct, ts: Date.now() };
    if (session.mode === "wrong") session.attempts[q.id] = result;

    const questionId = String(q.id);
    saveState((latest) => {
      latest.done[questionId] = result;
      delete latest.drafts[questionId];
      if (correct === false) {
        if (!latest.wrong.includes(questionId)) latest.wrong.push(questionId);
      } else if (correct === true) {
        latest.wrong = latest.wrong.filter((id) => id !== questionId);
      }
    });
    renderQuestion("feedback");
  }

  function hasNote(questionId) {
    const note = state.notes[questionId];
    return !!(note && String(note.text || "").trim());
  }

  function getNoteText(questionId) {
    const note = state.notes[questionId];
    return note ? String(note.text || "") : "";
  }

  function setupNotePanel(q, forceOpen) {
    if (!el.notePanel || !q) return;
    const existing = getNoteText(q.id);
    const questionId = String(q.id);
    const editorQuestionKey = STORAGE_KEY + ":" + questionId;
    const questionChanged = editorQuestionKey !== noteEditorQuestionId;
    if (questionChanged) {
      noteEditorQuestionId = editorQuestionKey;
      noteEditorOpen = true;
      notePreviewMode = false;
      noteImageEditor.load(existing);
    }
    const currentText = noteEditorQuestionId === editorQuestionKey ? noteImageEditor.serialize() : existing;
    const open = questionChanged || forceOpen || noteEditorOpen;
    noteEditorOpen = open;

    el.notePanel.classList.remove("hidden");
    el.notePanel.setAttribute("aria-hidden", "false");

    if (el.btnNoteToggle) {
      el.btnNoteToggle.textContent = open ? "收起" : existing ? "编辑笔记" : "写笔记";
      el.btnNoteToggle.setAttribute("aria-expanded", String(open));
    }

    if (el.noteInput) el.noteInput.dataset.questionId = questionId;

    if (open) {
      if (el.noteBody) el.noteBody.classList.remove("hidden");
      if (el.noteSnippet) {
        el.noteSnippet.classList.add("hidden");
        renderNoteContent(el.noteSnippet, null);
      }
      setNoteTab(notePreviewMode ? "preview" : "edit");
      updateNoteStatus(currentText);
    } else {
      if (el.noteBody) el.noteBody.classList.add("hidden");
      if (el.notePreview) renderNoteContent(el.notePreview, null);
      if (el.noteSnippet) {
        if (currentText) {
          el.noteSnippet.classList.remove("hidden");
          renderNoteContent(el.noteSnippet, currentText);
        } else {
          el.noteSnippet.classList.add("hidden");
          renderNoteContent(el.noteSnippet, null);
        }
      }
    }
  }

  function setNoteTab(mode) {
    notePreviewMode = mode === "preview";
    if (!el.noteInput || !el.notePreview) return;
    if (notePreviewMode) {
      if (el.noteEditPanel) el.noteEditPanel.classList.add("hidden");
      else el.noteInput.classList.add("hidden");
      el.notePreview.classList.remove("hidden");
      renderNoteContent(el.notePreview, noteImageEditor.serialize());
    } else {
      if (el.noteEditPanel) el.noteEditPanel.classList.remove("hidden");
      else el.noteInput.classList.remove("hidden");
      el.notePreview.classList.add("hidden");
      renderNoteContent(el.notePreview, null);
    }
    if (el.btnNoteEdit) {
      el.btnNoteEdit.classList.toggle("active", !notePreviewMode);
      el.btnNoteEdit.setAttribute("aria-selected", String(!notePreviewMode));
      el.btnNoteEdit.tabIndex = notePreviewMode ? -1 : 0;
    }
    if (el.btnNotePreviewTab) {
      el.btnNotePreviewTab.classList.toggle("active", notePreviewMode);
      el.btnNotePreviewTab.setAttribute("aria-selected", String(notePreviewMode));
      el.btnNotePreviewTab.tabIndex = notePreviewMode ? 0 : -1;
    }
  }

  function handleNoteTabKeydown(event) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const tabs = [el.btnNoteEdit, el.btnNotePreviewTab].filter(Boolean);
    if (tabs.length < 2) return;
    event.preventDefault();
    let index = tabs.indexOf(event.currentTarget);
    if (event.key === "Home") index = 0;
    else if (event.key === "End") index = tabs.length - 1;
    else if (event.key === "ArrowRight") index = (index + 1) % tabs.length;
    else index = (index - 1 + tabs.length) % tabs.length;
    setNoteTab(index === 0 ? "edit" : "preview");
    tabs[index].focus();
  }

  function updateNoteStatus(text, saved) {
    if (!el.noteStatus) return;
    const value = text == null && el.noteInput ? el.noteInput.value : text || "";
    const len = window.QuizNoteImages.parse(value).text.length;
    const questionId = el.noteInput ? el.noteInput.dataset.questionId : "";
    const isSaved = saved !== false && !unsavedNoteIds.has(questionId);
    if (!isSaved) {
      el.noteStatus.textContent = `未保存 · 仅本页保留 · ${len} 字`;
    } else if (!String(value).trim()) {
      el.noteStatus.textContent = `自动保存 · Markdown / $公式$ · ${len} 字`;
    } else {
      el.noteStatus.textContent = `已保存 · ${len} 字`;
    }
  }

  function scheduleNoteSave() {
    if (!el.noteInput) return;
    const questionId = el.noteInput.dataset.questionId;
    if (!questionId) return;
    const text = noteImageEditor.serialize();
    if (el.noteStatus) el.noteStatus.textContent = "保存中…";
    persistNote(questionId, text);
  }

  function flushNoteSave() {
    if (activeStateStore?.pending && !activeStateStore.error) saveState();
  }

  async function persistNote(questionId, text) {
    const store = activeStateStore;
    const content = String(text || "");
    unsavedNoteIds.add(questionId);
    const saved = await saveState((latest) => {
      if (!content.trim()) {
        delete latest.notes[questionId];
      } else {
        latest.notes[questionId] = { text: content, updatedAt: Date.now() };
      }
    });
    if (store !== activeStateStore) return saved;
    if (saved) unsavedNoteIds.delete(questionId);
    else unsavedNoteIds.add(questionId);
    if (el.noteInput && el.noteInput.dataset.questionId === String(questionId)) {
      updateNoteStatus(content, saved);
    }
    if (el.btnNotes && !el.viewHome.classList.contains("hidden")) {
      el.btnNotes.disabled = notedQuestions().length === 0;
    }
    return saved;
  }

  function toggleNoteEditor() {
    const q = currentQ();
    if (!q) return;
    if (noteEditorOpen) {
      flushNoteSave();
      noteEditorOpen = false;
      setupNotePanel(q, false);
    } else {
      noteEditorOpen = true;
      notePreviewMode = false;
      setupNotePanel(q, true);
      if (el.noteInput) el.noteInput.focus({ preventScroll: true });
    }
  }

  async function clearCurrentNote() {
    const q = currentQ();
    if (!q || !el.noteInput) return;
    if (!el.noteInput.value.trim() && !hasNote(q.id)) {
      toast("当前没有笔记");
      return;
    }
    if (!confirm("确定清空本题笔记？")) return;
    noteImageEditor.load("");
    const saved = await persistNote(String(q.id), "");
    setNoteTab(notePreviewMode ? "preview" : "edit");
    updateNoteStatus("", saved);
    if (saved) toast("笔记已清空");
  }

  function explanationTextLength(source) {
    const container = document.createElement("div");
    container.innerHTML = renderMarkdownLite(source || "");
    return String(container.textContent || "").replace(/\s+/g, "").length;
  }

  function emphasizeExplanationLead(block) {
    return block
      .replace(
        /^((?:【[^】]{1,32}】|(?:方法|步骤|结论|易错点|注意)[^<：:]{0,24}[：:]))/,
        '<strong class="explanation-lead">$1</strong>'
      )
      .replace(
        /^((?:I{1,4}|[A-D])\s*(?:正确|错误)[，,:：]?)/,
        '<strong class="explanation-lead">$1</strong>'
      );
  }

  function renderStructuredContent(source, variant = "explanation") {
    if (!source) return variant === "stem" ? "" : '<p class="explanation-empty">暂无解析文本。</p>';
    const container = document.createElement("div");
    container.innerHTML = renderMarkdownLite(source);
    const lines = [];
    let inlineNodes = [];
    const pushLine = () => {
      const wrapper = document.createElement("div");
      for (const node of inlineNodes) wrapper.appendChild(node.cloneNode(true));
      lines.push({ type: "line", html: wrapper.innerHTML });
      inlineNodes = [];
    };

    for (const node of Array.from(container.childNodes)) {
      const isElement = node.nodeType === Node.ELEMENT_NODE;
      if (isElement && node.tagName === "BR") {
        pushLine();
        continue;
      }
      const isMedia =
        isElement &&
        (node.matches(".table-scroll, img, .image-placeholder, .content-code") ||
          node.tagName === "TABLE");
      if (isMedia) {
        if (inlineNodes.length) pushLine();
        lines.push({ type: "media", html: node.outerHTML });
        continue;
      }
      inlineNodes.push(node);
    }
    if (inlineNodes.length) pushLine();

    const out = [];
    let paragraph = [];
    let listType = "";
    let listItems = [];
    const flushParagraph = () => {
      if (!paragraph.length) return;
      const html = paragraph.join("<br>");
      out.push(`<div class="${variant}-block">${variant === "explanation" ? emphasizeExplanationLead(html) : html}</div>`);
      paragraph = [];
    };
    const flushList = () => {
      if (!listItems.length) return;
      const statements = listType === "statements";
      if (statements && listItems.length === 1) {
        out.push(`<div class="${variant}-block">${listItems[0].plain}</div>`);
        listType = "";
        listItems = [];
        return;
      }
      const tag = listType === "ol" || statements ? "ol" : "ul";
      out.push(
        `<${tag} class="${variant}-${statements ? "statements" : "list"}">${listItems
          .map((item) => `<li>${statements ? item.html : item}</li>`)
          .join("")}</${tag}>`
      );
      listType = "";
      listItems = [];
    };

    for (const line of lines) {
      if (line.type === "media") {
        flushParagraph();
        flushList();
        out.push(`<div class="${variant}-media-block">${line.html}</div>`);
        continue;
      }
      const html = line.html.trim();
      if (!html) {
        flushParagraph();
        continue;
      }
      const heading = html.match(/^#{1,4}\s+([\s\S]+)$/);
      const stepHeading = html.match(/^[a-z][.、]\s+[\s\S]+[：:]$/);
      if (heading || stepHeading) {
        flushParagraph();
        flushList();
        out.push(`<h5 class="${variant}-subheading">${heading ? heading[1] : html}</h5>`);
        continue;
      }
      const statement = variant === "stem" && window.QuizStemLayout.matchStatement(html);
      const bullet = html.match(/^(?:\\?[-*]|[➢•])\s+([\s\S]+)$/);
      const ordered = html.match(/^\d+[.、]\s+([\s\S]+)$/);
      if (statement || bullet || ordered) {
        flushParagraph();
        const nextListType = statement ? "statements" : ordered ? "ol" : "ul";
        if (listType && listType !== nextListType) flushList();
        listType = nextListType;
        listItems.push(statement ? {
          plain: html,
          html: `<span class="statement-label">${statement.label}</span><div>${statement.content}</div>`,
        } : (bullet || ordered)[1]);
        continue;
      }
      flushList();
      paragraph.push(html);
    }
    flushParagraph();
    flushList();
    return out.join("");
  }

  function renderAnswerPreview(q) {
    if (isSubjectiveQuestion(q)) {
      return `
        <span class="preview-label">参考答案</span>
        <p class="preview-prompt">展开查看完整解答，再标记掌握情况。</p>
      `;
    }
    const answers = getAnswerParts(q);
    if (q.unscoredReason) {
      return `<span class="preview-label">讨论题 · 不计判分</span>
        <p class="preview-prompt">${escapeHtml(q.unscoredReason)} 请核对下面的推导。</p>`;
    }
    if (!answers.length) {
      return `
        <span class="preview-label">先核对题意</span>
        <p class="preview-prompt">本题暂无标准答案，请展开解析自行判断。</p>
      `;
    }
    const rows = answers
      .map((letter, partIndex) => {
        const group = getOptionGroup(q, partIndex);
        const optionText = group.options[letter] || "（正确选项文本缺失）";
        const groupLabel = answers.length > 1 ? group.label || `第 ${partIndex + 1} 段` : "";
        return `
          <div class="answer-summary-row">
            <span class="answer-summary-key">${escapeHtml(letter)}</span>
            <div class="answer-summary-copy">
              ${groupLabel ? `<strong>${escapeHtml(groupLabel)}</strong>` : ""}
              <span>${renderMarkdownLite(optionText)}</span>
            </div>
          </div>
        `;
      })
      .join("");
    return `
      <span class="preview-label">先看答案</span>
      <div class="answer-summary-list">${rows}</div>
      <p class="preview-prompt">想知道为什么选它，再展开完整推导。</p>
    `;
  }

  function setExplanationExpanded(expanded) {
    if (!el.explanationBody || !el.explanationPreview || !el.btnExplanationToggle) return;
    const collapsible = el.btnExplanationToggle.dataset.collapsible === "true";
    const showFull = !collapsible || expanded;
    el.explanationBody.classList.toggle("hidden", !showFull);
    el.explanationPreview.classList.toggle("hidden", showFull);
    el.btnExplanationToggle.classList.toggle("hidden", !collapsible);
    el.btnExplanationToggle.setAttribute("aria-expanded", String(showFull));
    el.btnExplanationToggle.textContent = showFull ? "收起解析" : "展开完整解析";
    if (showFull) prepareScrollableTables(el.explanationBody);
  }

  function toggleExplanation() {
    if (!el.btnExplanationToggle) return;
    const expanded = el.btnExplanationToggle.getAttribute("aria-expanded") === "true";
    setExplanationExpanded(!expanded);
  }

  function nextPracticeGroup() {
    if (!session.subject || !["chapter", "subject", "wrong"].includes(session.mode)) return null;
    const groups = meta.subjects.flatMap((subject) => {
      if (session.mode === "chapter") {
        return (meta.chapters[subject.id] || []).map((chapter) => ({
          mode: "chapter",
          subject: subject.id,
          chapterKey: chapter.key,
          label: `${subject.name} · ${chapter.name}`,
          list: chapterQuestions(subject.id, chapter.key),
        }));
      }
      return [{
        mode: session.mode,
        subject: subject.id,
        label: session.mode === "wrong" ? `${subject.name} · 错题本` : subject.name,
        list: session.mode === "wrong" ? wrongQuestions(subject.id) : subjectQuestions(subject.id),
      }];
    });
    const currentIndex = groups.findIndex((group) =>
      group.subject === session.subject &&
      (session.mode !== "chapter" || String(group.chapterKey) === String(session.chapterKey))
    );
    if (currentIndex < 0) throw new Error("当前练习分组未登记，无法确定下一组。");
    return groups.slice(currentIndex + 1).find((group) => group.list.length > 0) || null;
  }

  function nextFromAnswer() {
    if (session.index < session.list.length - 1) {
      go(1);
      return;
    }
    const nextGroup = nextPracticeGroup();
    if (nextGroup) {
      startSession(nextGroup.list, {
        mode: nextGroup.mode,
        subject: nextGroup.subject,
        chapterKey: nextGroup.chapterKey,
        index: firstUnanswered(nextGroup.list),
      });
      return;
    }
    flushNoteSave();
    noteEditorOpen = false;
    notePreviewMode = false;
    renderHome();
  }

  function showResult(q, result) {
    el.feedback.classList.remove("hidden", "ok", "bad", "neutral");
    el.feedback.classList.toggle("subjective", isSubjectiveQuestion(q));
    el.feedback.setAttribute("aria-hidden", "false");
    el.feedback.tabIndex = -1;
    const answers = getAnswerParts(q);
    const answerLabel = answers.join(" / ");
    let icon = "•";
    let title = "已记录选择";
    let detail = "本题暂无标准答案";

    if (isSubjectiveQuestion(q)) {
      el.feedback.classList.add("neutral");
      if (result.review === "mastered") {
        icon = "✓";
        title = "已标记为掌握";
      } else if (result.review === "revisit") {
        icon = "↺";
        title = "已加入错题本";
      } else {
        title = "参考答案已就绪";
      }
      detail = result.response ? "已提交本次作答" : "本次未填写作答";
    } else if (result.correct === null) {
      const choiceLabel = result.choice.split("").join(" / ");
      el.feedback.classList.add("neutral");
      title = q.unscoredReason ? "讨论题 · 已记录选择" : title;
      detail = q.unscoredReason
        ? `你选了 ${choiceLabel} · 不计判分：${escapeHtml(q.unscoredReason)}`
        : `你选了 ${choiceLabel} · 本题暂无标准答案`;
    } else if (result.correct) {
      el.feedback.classList.add("ok");
      icon = "✓";
      title = "回答正确";
      detail = `答案 ${answerLabel}`;
    } else {
      const choiceLabel = result.choice.split("").join(" / ");
      el.feedback.classList.add("bad");
      icon = "×";
      title = "回答错误";
      detail = `你选 ${choiceLabel} · 正确答案 ${answerLabel}`;
    }
    el.feedback.innerHTML = `
      <span class="feedback-icon" aria-hidden="true">${icon}</span>
      <span class="feedback-copy"><strong>${title}</strong><span>${detail}</span></span>
    `;
    if (isSubjectiveQuestion(q)) {
      const controls = document.createElement("div");
      controls.className = "subjective-review-actions";
      controls.innerHTML = `
        <button type="button" class="btn${result.review === "mastered" ? " active" : ""}" data-review="mastered" aria-pressed="${result.review === "mastered"}">已掌握</button>
        <button type="button" class="btn${result.review === "revisit" ? " active" : ""}" data-review="revisit" aria-pressed="${result.review === "revisit"}">需重做</button>
      `;
      controls.querySelectorAll("[data-review]").forEach((button) => {
        button.addEventListener("click", () => markSubjectiveReview(button.dataset.review));
      });
      el.feedback.appendChild(controls);
    }

    if (el.postAnswer) el.postAnswer.classList.remove("hidden");
    if (el.postAnswerHint) {
      el.postAnswerHint.textContent = isSubjectiveQuestion(q)
        ? result.review === "pending"
          ? "核对解法后，标记本题掌握情况。"
          : result.review === "mastered"
            ? "已掌握，可以继续下一题。"
            : "已保留在错题本，复盘后再做一次。"
        : result.correct === false
          ? "先确认正确选项，再展开推导找出分岔点。"
          : result.correct === true
            ? "这题已拿下；确认思路或趁热继续都可以。"
            : "结合解析核对后，再继续下一题。";
    }
    if (el.btnNextAnswer) {
      const lastQuestion = session.index >= session.list.length - 1;
      const nextGroup = lastQuestion ? nextPracticeGroup() : null;
      el.btnNextAnswer.innerHTML = !lastQuestion
        ? '下一题 <span aria-hidden="true">→</span>'
        : nextGroup
          ? '下一组 <span aria-hidden="true">→</span>'
          : '返回题库首页 <span aria-hidden="true">✓</span>';
      el.btnNextAnswer.title = nextGroup ? `继续：${nextGroup.label}` : lastQuestion ? "返回题库首页" : "继续下一题";
      if (lastQuestion && el.postAnswerHint) {
        el.postAnswerHint.textContent = nextGroup ? `接下来：${nextGroup.label}` : "本次练习已到最后一题。";
      }
    }

    const source = q.explanation || "";
    const textLength = explanationTextLength(source);
    const hasStructuredContent = /<table\b|!\[[^\]]*\]\(/i.test(source);
    const isCollapsible = textLength > EXPLANATION_COLLAPSE_LENGTH || hasStructuredContent;
    const minutes = Math.max(1, Math.ceil(textLength / 700));
    el.explanation.classList.remove("hidden");
    el.explanation.setAttribute("aria-hidden", "false");
    if (el.explanationMeta) {
      el.explanationMeta.textContent = isCollapsible
        ? `${textLength > 1000 || hasStructuredContent ? "深度解析" : "完整解析"} · 约 ${minutes} 分钟`
        : "简短解析";
    }
    el.explanationBody.innerHTML = renderStructuredContent(source);
    el.explanationPreview.innerHTML = renderAnswerPreview(q);
    el.btnExplanationToggle.dataset.collapsible = String(isCollapsible);
    // Subjective questions reveal the full solution as soon as the reference
    // answer is requested, so skip the second expand step.
    setExplanationExpanded(isSubjectiveQuestion(q) || !!q.unscoredReason || !isCollapsible);
    installImageFallbacks(el.explanationBody);
    installImageFallbacks(el.explanationPreview);
    prepareScrollableTables(el.explanationBody);
    prepareScrollableTables(el.explanationPreview);
    typesetMath(el.explanationBody);
    typesetMath(el.explanationPreview);
  }

  function go(delta) {
    const next = session.index + delta;
    if (next < 0 || next >= session.list.length) return;
    flushNoteSave();
    noteEditorOpen = false;
    notePreviewMode = false;
    session.index = next;
    renderQuestion("question");
  }

  function jumpTo() {
    const n = parseInt(el.jumpInput.value, 10);
    if (!n || n < 1 || n > session.list.length) {
      toast("题号超出范围");
      return;
    }
    flushNoteSave();
    noteEditorOpen = false;
    notePreviewMode = false;
    session.index = n - 1;
    renderQuestion("question");
  }

  function resetProgress() {
    if (!activeBank) return;
    if (
      !confirm(
        `确定清空「${activeBank.name}」的做题进度和错题本？笔记会保留，其他题库不受影响。此操作不可恢复。`
      )
    ) {
      return;
    }
    flushNoteSave();
    saveState((latest) => {
      latest.done = {};
      latest.wrong = [];
      latest.last = null;
      latest.drafts = {};
    }).then((saved) => { if (saved) toast("进度已清空（笔记已保留）"); });
    renderHome();
  }

  /* ---- lightweight markdown for stem/options/explanation ---- */
  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderMarkdownLite(src) {
    if (!src) return "";
    let s = String(src);

    // Protect math blocks and images temporarily
    const slots = [];
    const park = (html) => {
      slots.push(html);
      return `%%SLOT${slots.length - 1}%%`;
    };

    s = s.replace(/```([^\n`]*)\n?([\s\S]*?)```/g, (_, language, code) => {
      const languageLabel = String(language || "").trim();
      return park(
        `<pre class="content-code"${languageLabel ? ` data-language="${escapeHtml(languageLabel)}"` : ""}><code>${escapeHtml(
          String(code).replace(/\n$/, "")
        )}</code></pre>`
      );
    });

    // Inline code: keeps instruction mnemonics such as `$t0` out of the
    // math delimiters below, and KaTeX skips <code> when typesetting.
    s = s.replace(/`([^`\n]+)`/g, (_, code) =>
      park(`<code class="inline-code">${escapeHtml(code)}</code>`)
    );

    // Converted question data may contain HTML tables. Only restore a small,
    // attribute-limited whitelist after the surrounding source is escaped.
    s = s.replace(/<table\b[\s\S]*?<\/table>/gi, (table) =>
      park(`<div class="table-scroll">${sanitizeTableHtml(table)}</div>`)
    );

    // images
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, srcUrl) => {
      const url = srcUrl.trim();
      const safeUrl = safeImageUrl(url);
      if (!safeUrl) return park(imagePlaceholderHtml(alt || "图片"));
      return park(
        `<img src="${escapeHtml(safeUrl)}" alt="${escapeHtml(alt || "题目配图")}" loading="lazy" />`
      );
    });

    s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
      const safeUrl = safeLinkUrl(href.trim());
      // Invalid/ambiguous Markdown must remain visible as text. Dropping the
      // parenthesized part silently changed source notation such as
      // "x[3](第4块)" into just "x3".
      if (!safeUrl) return `[${label}](${href})`;
      return park(
        `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`
      );
    });

    // display math $$...$$
    s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_, m) => park(`$$${escapeHtml(m)}$$`));
    // inline math $...$
    s = s.replace(/\$([^\$\n]+?)\$/g, (_, m) => park(`$${escapeHtml(m)}$`));

    s = escapeHtml(s);

    // 加粗在转义之后再处理：此时数学、图片、代码都已经存进 slot，
    // 星号只可能来自正文，不会误伤公式里的乘号。
    s = s.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");

    // Convert plain-text newlines before restoring slots. Math/image/table
    // slots must keep real newlines so multi-line $$...$$ stays a single
    // text stream for KaTeX (turning them into <br> splits delimiters).
    s = s.replace(/\n/g, "<br>");
    s = s.replace(/%%SLOT(\d+)%%/g, (m, i) => slots[Number(i)] || escapeHtml(m));
    return s;
  }

  const NOTE_MATH = /^(?:\$\$[\s\S]+?(?<!\\)\$\$|\\\[[\s\S]+?\\\]|\\\([^\n]+?\\\)|\$(?!\$)(?:\\.|[^$\n])+(?<!\\)\$)/;
  const NOTE_MATH_IN_TEXT = new RegExp("(?<!\\\\)" + NOTE_MATH.source.slice(1), "g");

  function renderNoteContent(container, source) {
    for (const wrapper of container.querySelectorAll(".table-scroll")) {
      tableResizeObservers.get(wrapper)?.disconnect();
      tableResizeObservers.delete(wrapper);
    }
    container.replaceChildren(...(source === null ? [] : [renderNoteMarkdown(source)]));
    if (source === null) return;
    window.QuizNoteImageViewer.prepare(container);
    typesetMath(container);
    prepareScrollableTables(container);
  }

  function noteMathExtension(level) {
    return {
      name: "noteMath" + level,
      level,
      start: (source) => source.search(level === "block" ? /^(?:\$\$|\\\[)/m : /\$|\\[\[(]/),
      tokenizer(source) {
        const match = NOTE_MATH.exec(source);
        if (!match) return;
        if (level === "block" && !/^(?:\$\$|\\\[)/.test(match[0])) return;
        return { type: "noteMath" + level, raw: match[0], text: match[0] };
      },
      renderer: ({ text }) => escapeHtml(text),
    };
  }

  function tokenizeNoteTable(source) {
    const delimiter = source.split("\n", 2)[1];
    if (!delimiter || !/^[\s|:-]+$/.test(delimiter) || !delimiter.includes("-")) return false;
    // 表格先分列、后解析行内语法；仅在分列时保护公式里的竖线。
    const end = source.indexOf("\n\n");
    const candidate = end < 0 ? source : source.slice(0, end + 1);
    const formulas = [];
    let prefix = "QUIZTABLEMATH";
    while (candidate.includes(prefix)) prefix += "X";
    const masked = candidate.replace(NOTE_MATH_IN_TEXT, (formula) => {
      formulas.push(formula);
      return prefix + (formulas.length - 1) + "END";
    });
    const token = window.marked.Tokenizer.prototype.table.call(this, masked);
    if (!token || !formulas.length) return token;
    const restore = (text) => text.replace(new RegExp(prefix + "(\\d+)END", "g"), (_, index) => formulas[Number(index)]);
    token.raw = restore(token.raw);
    for (const cell of [...token.header, ...token.rows.flat()]) {
      cell.text = restore(cell.text);
      cell.tokens = this.lexer.inline(cell.text);
    }
    return token;
  }

  /** 使用 GFM 解析笔记结构；公式和本地图片保留原有语义。 */
  function renderNoteMarkdown(src) {
    if (!src || !String(src).trim()) {
      const empty = document.createElement("p");
      empty.className = "note-empty";
      empty.textContent = "（空笔记）";
      return empty;
    }
    if (!window.marked?.Marked || !window.DOMPurify?.sanitize) {
      throw new Error("笔记 Markdown 组件未加载，请刷新页面后重试。");
    }
    const note = window.QuizNoteImages.parse(src);
    const images = [];
    const parser = new window.marked.Marked({
      gfm: true,
      breaks: true,
      extensions: [noteMathExtension("inline"), noteMathExtension("block")],
      tokenizer: { table: tokenizeNoteTable },
      renderer: {
        html: ({ text }) => /^<br\s*\/?>$/i.test(text.trim()) ? "<br>" : escapeHtml(text),
        image({ text, href }) {
          const url = safeImageUrl(note.images.get(href) ?? href);
          if (!url) return imagePlaceholderHtml(text || "图片");
          images.push({ url, alt: text || "笔记图片" });
          return '<img data-note-image="' + (images.length - 1) + '">';
        },
        link({ tokens, href }) {
          const label = this.parser.parseInline(tokens);
          const url = safeLinkUrl(href);
          return url ? '<a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + label + "</a>" : label;
        },
        heading({ tokens, depth }) {
          return "<h" + depth + ' class="note-heading">' + this.parser.parseInline(tokens) + "</h" + depth + ">\n";
        },
        checkbox: ({ checked }) => '<span class="note-task-check" role="img" aria-label="' + (checked ? "已完成" : "未完成") + '">' + (checked ? "☑" : "☐") + "</span> ",
      },
    });
    const lexer = new window.marked.Lexer(parser.defaults);
    // 仅登记短引用，避免 Markdown 解析和 HTML 清理反复扫描 Base64。
    for (const id of note.images.keys()) lexer.tokens.links[id] = { href: id, title: null };
    const html = parser.parser(lexer.lex(note.text));
    const content = window.DOMPurify.sanitize(html, {
      ALLOWED_TAGS: ["p", "br", "hr", "strong", "em", "del", "blockquote", "ul", "ol", "li", "code", "pre", "a", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td", "img", "span"],
      ALLOWED_ATTR: ["class", "href", "target", "rel", "align", "start", "role", "aria-label", "data-note-image"],
      ALLOW_DATA_ATTR: false,
      RETURN_DOM_FRAGMENT: true,
    });
    for (const image of content.querySelectorAll("img[data-note-image]")) {
      const item = images[Number(image.dataset.noteImage)];
      image.className = "note-image";
      image.loading = "lazy";
      image.alt = item.alt;
      image.setAttribute("src", item.url);
      image.removeAttribute("data-note-image");
    }
    for (const list of content.querySelectorAll("ul, ol")) list.classList.add("note-list");
    for (const checkbox of content.querySelectorAll(".note-task-check")) checkbox.closest("li").classList.add("note-task");
    for (const pre of content.querySelectorAll("pre")) pre.classList.add("note-code");
    for (const code of content.querySelectorAll("code:not(pre code)")) code.classList.add("note-inline-code");
    for (const cell of content.querySelectorAll("th[align], td[align]")) {
      const align = cell.getAttribute("align");
      if (["left", "center", "right"].includes(align)) cell.style.textAlign = align;
      cell.removeAttribute("align");
    }
    for (const table of content.querySelectorAll("table")) {
      const wrapper = document.createElement("div");
      wrapper.className = "table-scroll";
      table.before(wrapper);
      wrapper.appendChild(table);
    }
    return content;
  }

  function sanitizeTableHtml(source) {
    const allowed = new Set([
      "TABLE",
      "CAPTION",
      "THEAD",
      "TBODY",
      "TFOOT",
      "TR",
      "TH",
      "TD",
      "BR",
      "STRONG",
      "EM",
      "CODE",
      "SUB",
      "SUP",
    ]);
    const documentNode = new DOMParser().parseFromString(source, "text/html");
    const table = documentNode.body.querySelector("table");
    if (!table) return escapeHtml(source);

    const serialize = (node) => {
      if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.nodeValue || "");
      if (node.nodeType !== Node.ELEMENT_NODE || !allowed.has(node.tagName)) {
        return Array.from(node.childNodes || [], serialize).join("");
      }
      const tag = node.tagName.toLowerCase();
      const attributes = [];
      if (node.tagName === "TH" || node.tagName === "TD") {
        for (const name of ["colspan", "rowspan"]) {
          const value = node.getAttribute(name);
          if (/^[1-9]\d?$/.test(value || "")) attributes.push(`${name}="${value}"`);
        }
      }
      if (node.tagName === "TH") {
        const scope = node.getAttribute("scope");
        if (["row", "col", "rowgroup", "colgroup"].includes(scope)) {
          attributes.push(`scope="${scope}"`);
        }
      }
      const children = Array.from(node.childNodes, serialize).join("");
      const attrs = attributes.length ? " " + attributes.join(" ") : "";
      return node.tagName === "BR"
        ? "<br>"
        : `<${tag}${attrs}>${children}</${tag}>`;
    };

    return serialize(table);
  }

  function safeImageUrl(source) {
    if (/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(source)) return source;
    const resolved = resolveAssetUrl(source);
    try {
      const url = new URL(resolved, window.location.href);
      return ["http:", "https:", "file:", "blob:"].includes(url.protocol) ? resolved : "";
    } catch (_) {
      return "";
    }
  }

  function safeLinkUrl(source) {
    const raw = String(source || "").trim();
    if (!raw || raw.includes("\\")) return "";
    const absoluteLike =
      /^[a-z][a-z0-9+.-]*:/i.test(raw) ||
      raw.startsWith("//") ||
      raw.startsWith("/") ||
      raw.startsWith("#") ||
      raw.startsWith("?");
    // Question text such as "[38MB, 46MB](9MB)" is an interval followed by
    // its size, not a Markdown link. Relative document links must look like a
    // path or filename instead of accepting every parenthesized word.
    const relativeDocument = /^(?:\.{1,2}\/|[^/?#]+\/|[^/?#]+\.[A-Za-z0-9]{1,16}(?:[?#]|$))/.test(raw);
    if (!absoluteLike && !relativeDocument) return "";
    const resolved = resolveAssetUrl(raw);
    try {
      const url = new URL(resolved, window.location.href);
      return ["http:", "https:", "file:"].includes(url.protocol) ? resolved : "";
    } catch (_) {
      return "";
    }
  }

  function imagePlaceholderHtml(label) {
    return `<span class="image-placeholder" role="img" aria-label="图片加载失败">${escapeHtml(
      `图片加载失败：${label}`
    )}</span>`;
  }

  function installImageFallbacks(root) {
    if (!root) return;
    root.querySelectorAll("img").forEach((img) => {
      const replace = () => {
        if (!img.isConnected) return;
        const placeholder = document.createElement("span");
        placeholder.className = "image-placeholder";
        placeholder.setAttribute("role", "img");
        placeholder.setAttribute("aria-label", "图片加载失败");
        placeholder.textContent = `图片加载失败：${img.alt || "题目图片"}`;
        img.replaceWith(placeholder);
      };
      img.addEventListener("error", replace, { once: true });
      if (img.complete && img.naturalWidth === 0) replace();
    });
  }

  function prepareScrollableTables(root) {
    if (!root) return;
    root.querySelectorAll(".table-scroll").forEach((wrapper) => {
      const update = () => {
        if (!wrapper.isConnected) return;
        const isScrollable =
          wrapper.clientWidth > 0 && wrapper.scrollWidth > wrapper.clientWidth + 1;
        wrapper.classList.toggle("is-scrollable", isScrollable);
        if (isScrollable) {
          wrapper.tabIndex = 0;
          wrapper.setAttribute("role", "region");
          wrapper.setAttribute("aria-label", "表格，可横向滚动查看");
        } else {
          wrapper.removeAttribute("tabindex");
          wrapper.removeAttribute("role");
          wrapper.removeAttribute("aria-label");
        }
      };
      if (window.ResizeObserver && !tableResizeObservers.has(wrapper)) {
        const observer = new ResizeObserver(update);
        observer.observe(wrapper);
        tableResizeObservers.set(wrapper, observer);
      }
      requestAnimationFrame(update);
    });
  }

  function typesetMath(root) {
    if (!window.renderMathInElement || !root) return;
    try {
      window.renderMathInElement(root, {
        delimiters: [
          { left: "$$", right: "$$", display: true },
          { left: "$", right: "$", display: false },
          { left: "\\(", right: "\\)", display: false },
          { left: "\\[", right: "\\]", display: true },
        ],
        throwOnError: false,
      });
    } catch (_) {}
  }

  function configureAccessibility() {
    if (el.feedback) {
      el.feedback.setAttribute("role", "status");
      el.feedback.setAttribute("aria-live", "polite");
      el.feedback.setAttribute("aria-atomic", "true");
    }
    if (el.toast) {
      el.toast.setAttribute("role", "status");
      el.toast.setAttribute("aria-live", "assertive");
      el.toast.setAttribute("aria-atomic", "true");
    }
    if (el.quizProgressText) {
      el.quizProgressText.setAttribute("aria-live", "polite");
      el.quizProgressText.setAttribute("aria-atomic", "true");
    }
  }


  function renderBookReviewQuestion(container, bankId, q, result, note) {
    const bank = bankById(bankId);
    if (!bank || isExternalBank(bank)) throw new Error("题库“" + bankId + "”无法用于整册复习。");
    const previousBank = renderingBankOverride;
    renderingBankOverride = bank;
    try {
      container.replaceChildren();
      const stem = document.createElement("div");
      stem.className = "stem book-review-stem";
      stem.innerHTML = renderStructuredContent(window.QuizStemLayout.format(q.stem), "stem");
      container.appendChild(stem);

      const subjective = isSubjectiveQuestion(q);
      const answers = getAnswerParts(q);
      const choicePartCount = getChoicePartCount(q);
      const savedChoices = Array.isArray(result?.choice)
        ? result.choice.map(normalizeLetter)
        : typeof result?.choice === "string" && /^[A-E]+$/i.test(result.choice)
          ? [...result.choice.toUpperCase()].map(normalizeLetter)
          : [];
      const optionGroups = [];
      if (!subjective) {
        for (let partIndex = 0; partIndex < choicePartCount; partIndex += 1) {
          const configured = getOptionGroup(q, partIndex);
          const letters = ["A", "B", "C", "D", "E"].filter(letter => configured.options[letter] != null);
          if (letters.length) optionGroups.push({ partIndex, configured, letters });
        }
      }

      if (optionGroups.length) {
        const groups = document.createElement("div");
        groups.className = "book-review-options";
        for (const { partIndex, configured, letters } of optionGroups) {
          const fieldset = document.createElement("fieldset");
          fieldset.className = "book-review-choice-group";
          const legend = document.createElement("legend");
          legend.textContent = configured.label || (optionGroups.length > 1 ? "第 " + (partIndex + 1) + " 段" : "选项");
          fieldset.appendChild(legend);
          for (const letter of letters) {
            const option = document.createElement("button");
            option.type = "button";
            option.className = "option book-review-option";
            option.disabled = true;
            option.dataset.partIndex = String(partIndex);
            option.dataset.letter = letter;
            option.innerHTML = '<span class="key">' + letter + '</span><span class="text">' + renderMarkdownLite(configured.options[letter]) + '</span>';
            applyOptionStyle(option, letter, savedChoices[partIndex] || "", answers[partIndex] || "");
            fieldset.appendChild(option);
          }
          groups.appendChild(fieldset);
        }
        container.appendChild(groups);
      }

      const resultPanel = document.createElement("section");
      resultPanel.className = "book-review-result";
      resultPanel.id = "book-review-result";
      const resultHeading = document.createElement("h4");
      resultHeading.textContent = "作答记录";
      resultPanel.appendChild(resultHeading);
      const resultStatus = document.createElement("p");
      resultStatus.className = "book-review-result-status";
      resultStatus.textContent = result
        ? result.correct === false
          ? "最近一次作答错误"
          : result.correct === true
            ? "最近一次作答正确"
            : result.review === "mastered"
              ? "最近一次自评：已掌握"
              : result.review === "revisit"
                ? "最近一次自评：需要重看"
                : result.choice === "REVIEWED"
                  ? "已记录查看，未判分"
                  : "已作答，未判分"
        : "尚无作答记录";
      resultStatus.dataset.state = result
        ? result.correct === false ? "wrong" : result.correct === true ? "correct" : "unscored"
        : "pending";
      resultPanel.appendChild(resultStatus);

      if (result && result.choice !== "REVIEWED") {
        const choice = document.createElement("p");
        choice.className = "book-review-result-line";
        choice.innerHTML = '<strong>你的选择</strong><span>' + escapeHtml(savedChoices.join(" / ") || String(result.choice)) + '</span>';
        resultPanel.appendChild(choice);
      }

      const answer = document.createElement("p");
      answer.className = "book-review-result-line";
      const answerText = answers.join(" / ") || (subjective ? "参考答案见解析" : q.unscoredReason ? "讨论题，不计判分" : "题库未提供标准答案");
      answer.innerHTML = '<strong>正确答案</strong><span>' + escapeHtml(answerText) + '</span>';
      resultPanel.appendChild(answer);
      container.appendChild(resultPanel);

      if (result?.response) {
        const response = document.createElement("section");
        response.className = "book-review-saved-response";
        const responseHeading = document.createElement("h4");
        responseHeading.textContent = "我的作答";
        const responseBody = document.createElement("div");
        responseBody.className = "book-review-response-body";
        responseBody.innerHTML = renderMarkdownLite(result.response);
        response.append(responseHeading, responseBody);
        container.appendChild(response);
      }

      const explanation = document.createElement("section");
      explanation.className = "book-review-section";
      explanation.id = "book-review-explanation";
      const explanationHeading = document.createElement("h4");
      explanationHeading.textContent = "解析";
      const explanationBody = document.createElement("div");
      explanationBody.className = "explanation-body book-review-explanation";
      explanationBody.innerHTML = renderStructuredContent(q.explanation || "", "explanation");
      explanation.append(explanationHeading, explanationBody);
      container.appendChild(explanation);

      const noteSection = document.createElement("section");
      noteSection.className = "book-review-section";
      noteSection.id = "book-review-note";
      const noteHeading = document.createElement("h4");
      noteHeading.textContent = "我的笔记";
      const noteBody = document.createElement("div");
      noteBody.className = "book-review-note-body";
      if (note && typeof note.text === "string" && note.text.trim()) {
        renderNoteContent(noteBody, note.text);
      } else {
        noteBody.textContent = "这题暂无笔记。";
      }
      noteSection.append(noteHeading, noteBody);
      container.appendChild(noteSection);

      installImageFallbacks(container);
      prepareScrollableTables(container);
      typesetMath(container);
    } finally {
      renderingBankOverride = previousBank;
    }
  }

  window.QuizBookReviewHost = Object.freeze({ renderQuestion: renderBookReviewQuestion });

  const questionSearch = window.QuizSearch.create({
    getCurrentBankId: () => activeBank?.id,
    beforeOpen: () => { flushNoteSave(); },
    onSelect: async result => {
      const bank = bankById(result.bankId);
      if (!bank) throw new Error("该题库已不可用，请重新检索。");
      if (isExternalBank(bank)) {
        if (activeStateStore?.pending) await activeStateStore.flush();
        location.assign(result.url);
        return;
      }
      const url = new URL(result.url);
      history.pushState({ quizhub: true }, "", url.hash);
      await restoreRoute();
      if (String(currentQ()?.id) !== result.questionId) throw new Error("题目未能打开，请重试。");
      if (result.note) requestAnimationFrame(() => {
        activateStudyPanel("note");
        const heading = $("#note-heading");
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
        heading.scrollIntoView({ block: "center" });
      });
    },
  });
  el.btnSearch.addEventListener("click", () => questionSearch.open());

  /* ---- keyboard ---- */
  document.addEventListener("keydown", (e) => {
    if (document.querySelector("#quiz-search[open]")) return;
    if (e.key === "Escape") {
      if (window.QuizAI && window.QuizAI.handleEscape()) {
        e.preventDefault();
        return;
      }
    }
    if (el.viewQuiz.classList.contains("hidden")) return;
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (
      e.target instanceof Element &&
      e.target.closest(
        "input, textarea, select, [contenteditable='true'], #ai-panel, #ai-settings"
      )
    ) {
      return;
    }

    const key = e.key.toUpperCase();
    if (["A", "B", "C", "D", "E", "1", "2", "3", "4", "5"].includes(key)) {
      const map = { 1: "A", 2: "B", 3: "C", 4: "D", 5: "E", A: "A", B: "B", C: "C", D: "D", E: "E" };
      const letter = map[key];
      const button = el.options.querySelector(
        `.option:not(:disabled)[data-letter="${letter}"]`
      );
      if (button) {
        e.preventDefault();
        button.click();
      }
      return;
    }
    if (key === "N" || e.key === "ArrowRight") {
      e.preventDefault();
      go(1);
    } else if (key === "P" || e.key === "ArrowLeft") {
      e.preventDefault();
      go(-1);
    }
  });

  /* ---- events ---- */
  el.btnHome.addEventListener("click", () => {
    flushNoteSave();
    noteEditorOpen = false;
    notePreviewMode = false;
    renderHome();
  });
  el.btnBackChapters.addEventListener("click", () => {
    flushNoteSave();
    renderHome();
  });
  if (el.btnBackToChapters) {
    el.btnBackToChapters.addEventListener("click", backToChaptersFromQuiz);
  }
  if (el.btnRetry) el.btnRetry.addEventListener("click", retryCurrentQuestion);
  el.btnContinue.addEventListener("click", continueLast);
  el.btnWrong.addEventListener("click", openWrongBook);
  if (el.btnNotes) el.btnNotes.addEventListener("click", startNotesBook);
  el.btnReset.addEventListener("click", resetProgress);
  el.btnTheme.addEventListener("click", toggleTheme);
  el.btnPrev.addEventListener("click", () => go(-1));
  el.btnNext.addEventListener("click", () => go(1));
  if (el.btnNextAnswer) el.btnNextAnswer.addEventListener("click", nextFromAnswer);
  if (el.btnExplanationToggle) {
    el.btnExplanationToggle.addEventListener("click", toggleExplanation);
  }
  el.btnJump.addEventListener("click", jumpTo);
  el.jumpInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") jumpTo();
  });
  if (el.btnNoteToggle) el.btnNoteToggle.addEventListener("click", toggleNoteEditor);
  if (el.btnStudyNotes) {
    el.btnStudyNotes.addEventListener("click", () => activateStudyPanel("note"));
    el.btnStudyNotes.addEventListener("keydown", handleStudyPanelKeydown);
  }
  if (el.btnAi) {
    el.btnAi.addEventListener("click", () => activateStudyPanel("ai"));
    el.btnAi.addEventListener("keydown", handleStudyPanelKeydown);
  }
  if (el.btnNoteEdit) el.btnNoteEdit.addEventListener("click", () => setNoteTab("edit"));
  if (el.btnNotePreviewTab) {
    el.btnNotePreviewTab.addEventListener("click", () => {
      flushNoteSave();
      setNoteTab("preview");
    });
  }
  if (el.btnNoteClear) el.btnNoteClear.addEventListener("click", clearCurrentNote);
  if (el.noteInput) {
    noteImageEditor = window.QuizNoteImages.attach(el.noteInput, {
      context: () => `${STORAGE_KEY}:${el.noteInput.dataset.questionId}`,
      onError: error => toast(error.message),
    });
    el.noteInput.addEventListener("input", scheduleNoteSave);
    el.noteInput.addEventListener("blur", flushNoteSave);
  }
  if (el.btnNoteEdit) el.btnNoteEdit.addEventListener("keydown", handleNoteTabKeydown);
  if (el.btnNotePreviewTab) {
    el.btnNotePreviewTab.addEventListener("keydown", handleNoteTabKeydown);
  }
  window.addEventListener("pagehide", flushNoteSave);
  window.addEventListener("popstate", restoreRoute);
  window.addEventListener("quizstoragechange", ({ detail }) => {
    if (document.body.dataset.view !== "banks" || el.bankGrid.getAttribute("aria-busy") === "true") return;
    if (detail.type !== "saved" && detail.type !== "external") return;
    if (banks.some(bank => !isExternalBank(bank) && bankStorageKey(bank) === detail.key)) renderBankChooser();
  });
  window.addEventListener("quizbackuprestored", ({ detail }) => {
    if (document.body.dataset.view === "banks") renderBankChooser();
    else if (detail.keys.includes(activeStateStore?.key)) restoreRoute();
  });

  if (el.btnBanks) el.btnBanks.addEventListener("click", () => showBankChooser());
  if (el.btnReview) el.btnReview.addEventListener("click", async () => {
    flushNoteSave();
    showView("review");
    if (!window.QuizBookReview) throw new Error("整册复习模块未加载，请刷新页面后重试。");
    await window.QuizBookReview.open();
  });
  el.btnBackup.addEventListener("click", () => {
    flushNoteSave();
    window.QuizBackup.open();
  });
  el.btnRetryLoad.addEventListener("click", () => selectBank(failedBankId));
  el.btnResumeBank.addEventListener("click", async () => {
    if (await selectBank(el.btnResumeBank.dataset.bank)) continueLast();
  });
  el.bankFilters.addEventListener("click", (event) => {
    const button = event.target.closest("[data-bank-filter]");
    if (!button) return;
    bankFilter = button.dataset.bankFilter;
    for (const item of el.bankFilters.querySelectorAll("button")) item.setAttribute("aria-pressed", String(item === button));
    renderBankChooser();
  });
  el.btnCopyLink.addEventListener("click", copyQuestionLink);
  el.btnReport.addEventListener("click", reportQuestion);
  if (el.btnMethods) el.btnMethods.addEventListener("click", openMethodCenter);
  if (el.btnBackMethods) el.btnBackMethods.addEventListener("click", renderHome);
  applyTheme(document.documentElement.dataset.theme, false);
  configureAccessibility();

  async function startApp() {
    if (window.QuizAI) {
      await window.QuizAI.init({
        toast,
        escapeHtml,
        typesetMath,
        onOpen: () => setStudyPanel("ai"),
        onClose: ({ restoreFocus }) => {
          setStudyPanel("note");
          if (restoreFocus) el.btnStudyNotes.focus({ preventScroll: true });
        },
      });
    }
    updateTopbar();
    if (!banks.length) return showBankChooser();
    if (location.hash) return restoreRoute();
    let lastBankId = "";
    try {
      lastBankId = localStorage.getItem(LAST_BANK_KEY) || "";
    } catch (_) {}
    history.replaceState({ quizhub: true }, "", routeHash({ view: "banks" }));
    restoringRoute = false;
    // 独立页面题库不自动恢复：否则上次刷过它，这里一打开就会被弹去那一页，回不到题库列表。
    const lastBank = lastBankId ? bankById(lastBankId) : null;
    if (lastBank && !isExternalBank(lastBank)) {
      showView("banks");
      return selectBank(lastBankId, { silent: true });
    }
    return showBankChooser();
  }

  startApp().catch(error => {
    console.error(error);
    showBankChooser(error.message);
  });
})();
