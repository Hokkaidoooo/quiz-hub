/* 六套题库共用检索；索引只驻留内存，笔记仍以现有学习记录为准。 */
(function () {
  "use strict";

  const DEBOUNCE_MS = 180;
  const PAGE_SIZE = 40;
  const SNIPPET_LENGTH = 160;
  const indexes = new Map();
  const noteTexts = new Map();
  const normalize = value => String(value).normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();

  function plainText(value) {
    return String(value || "")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/!\[([^\]]*)\]\[quiz-image-[a-f0-9-]+\]/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/<\/?(?:table|thead|tbody|tr|th|td|caption|p|br|div|span|b|strong|em|i|ul|ol|li|sub|sup|code|pre)(?:\s[^>]*|\s*\/?)>/gi, " ")
      .replace(/&(?:nbsp|amp|lt|gt|quot|apos);/g, entity => ({ "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" })[entity])
      .replace(/[*`#]/g, "")
      .replace(/\s+/g, " ").trim();
  }

  function indexBank(bank, data) {
    if (indexes.has(bank.id)) return indexes.get(bank.id);
    const rows = data.questions.map(question => {
      const mvt = bank.searchFormat === "mvt";
      const id = mvt ? window.QuizRecordSchema.mvtQuestionKey(question.id) : String(question.id);
      const number = mvt ? question.id : question.number;
      const title = [question.subjectName, question.chapter, number == null ? id : `第 ${number} 题`].filter(Boolean).join(" · ");
      const fields = [
        { label: "题号与分类", text: plainText([title, id, question.source, question.category].filter(Boolean).join(" ")) },
        { label: "题干", text: plainText(mvt ? question.statement : question.stem) },
        { label: "选项", text: plainText([...Object.values(question.options || {}), ...(question.optionGroups || []).flatMap(group => Object.values(group.options || {}))].join(" ")) },
        { label: "解析", text: plainText(question.explanation) },
      ].filter(field => field.text).map(field => ({ ...field, normalized: normalize(field.text) }));
      return { bankId: bank.id, questionId: id, title, fields, subject: question.subject };
    });
    indexes.set(bank.id, rows);
    return rows;
  }

  async function bankNotes(bank) {
    const key = bank.storageKey || `quizhub_${bank.id}_v1`;
    const store = window.QuizStorage.get(key);
    let value;
    if (store) {
      if (store.error) throw store.error;
      value = store.value;
    } else {
      const saved = await window.QuizStorage.inspect(key);
      if (saved.raw !== null && saved.legacyRaw != null) {
        throw new Error("存在尚未合并的旧版学习记录，请进入该题库处理后重试。");
      }
      const raw = saved.raw ?? saved.legacyRaw;
      value = raw == null ? {} : window.QuizStorage.parse(raw, key);
    }
    const mvt = bank.searchFormat === "mvt";
    window.QuizRecordSchema.validate(value, mvt ? "notes" : "hub");
    return mvt ? window.QuizRecordSchema.canonicalMvtRecords(value) : value.notes || {};
  }

  function noteField(bank, row, notes) {
    const entry = notes[row.questionId];
    const source = bank.searchFormat === "mvt" ? entry : entry?.text;
    const key = `${bank.id}:${row.questionId}`;
    if (!source?.trim()) { noteTexts.delete(key); return null; }
    const previous = noteTexts.get(key);
    if (previous?.source === source) return previous.field;
    const text = plainText(window.QuizNoteImages.parse(source).text);
    const field = { label: "笔记", text: text || "图片笔记", normalized: normalize(text) };
    noteTexts.set(key, { source, field });
    return field;
  }

  function match(row, note, terms, kind) {
    const fields = kind === "notes" ? (note ? [note] : []) : kind === "questions" ? row.fields : [...row.fields, ...(note ? [note] : [])];
    if (!fields.length || !terms.every(term => fields.some(field => field.normalized.includes(term)))) return null;
    const hit = (kind !== "questions" && note && (!terms.length || terms.some(term => note.normalized.includes(term))))
      ? note : fields.find(field => field.label !== "题号与分类" && terms.some(term => field.normalized.includes(term))) || fields[0];
    return { ...row, note: hit.label === "笔记", label: hit.label, snippet: snippet(hit.text, terms) };
  }

  function snippet(text, terms) {
    const positions = terms.map(term => normalize(text).indexOf(term)).filter(position => position >= 0);
    const start = positions.length ? Math.max(0, Math.min(...positions) - 36) : 0;
    return `${start ? "…" : ""}${text.slice(start, start + SNIPPET_LENGTH)}${text.length > start + SNIPPET_LENGTH ? "…" : ""}`;
  }

  function resultUrl(result, bank) {
    const url = new URL(bank.href || "index.html", window.QuizBankData.root);
    url.hash = new URLSearchParams(bank.href
      ? { question: result.questionId, ...(result.note ? { note: "1" } : {}) }
      : { view: "quiz", bank: bank.id, question: result.questionId, mode: result.note ? "notes" : "subject", ...(result.note ? {} : { subject: result.subject }) }).toString();
    return url.href;
  }

  function highlight(element, text, terms) {
    const expression = terms.length ? new RegExp(terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi") : null;
    if (!expression) { element.textContent = text; return; }
    let offset = 0;
    for (const hit of text.matchAll(expression)) {
      element.append(document.createTextNode(text.slice(offset, hit.index)));
      const mark = document.createElement("mark");
      mark.textContent = hit[0];
      element.append(mark);
      offset = hit.index + hit[0].length;
    }
    element.append(document.createTextNode(text.slice(offset)));
  }

  function create({ getCurrentBankId, beforeOpen, onSelect }) {
    const banks = window.QUIZ_BANKS.filter(bank => bank.data || bank.searchData);
    const dialog = document.createElement("dialog");
    dialog.id = "quiz-search";
    dialog.className = "quiz-search";
    dialog.setAttribute("aria-labelledby", "search-title");
    dialog.innerHTML = `
      <div class="search-heading"><h2 id="search-title">检索题目和笔记</h2><button type="button" class="search-button" id="search-close" aria-label="关闭检索">关闭</button></div>
      <form id="search-form" role="search">
        <label class="search-label" for="search-query">关键词或题号</label>
        <div class="search-input-row"><input type="search" id="search-query" placeholder="输入关键词、题号或笔记内容" autocomplete="off"><button class="search-button search-primary" type="submit">检索</button></div>
        <div class="search-filters"><label for="search-kind">检索内容 <select id="search-kind"><option value="all">题目和笔记</option><option value="questions">仅题目</option><option value="notes">仅笔记</option></select></label><button class="search-button" type="button" id="search-current">仅当前题库</button></div>
        <details id="search-scope"><summary id="search-scope-label"></summary><fieldset id="search-banks"><legend>选择要检索的题库，可多选</legend></fieldset></details>
      </form>
      <p class="search-status" id="search-status" role="status" aria-live="polite"></p>
      <div class="search-errors" id="search-errors" role="alert" hidden></div>
      <div id="search-results" class="search-results"></div>
      <button type="button" class="search-button search-more" id="search-more" hidden>显示更多</button>`;
    document.body.append(dialog);
    const find = selector => dialog.querySelector(selector);
    const input = find("#search-query");
    const kind = find("#search-kind");
    const status = find("#search-status");
    const errors = find("#search-errors");
    const results = find("#search-results");
    const more = find("#search-more");
    let scope = new Set();
    let currentId = "";
    let version = 0;
    let timer;
    let matches = [];
    let terms = [];
    let rendered = 0;
    let composing = false;

    for (const bank of banks) {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = bank.id;
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) scope.add(bank.id);
        else scope.delete(bank.id);
        updateScope();
        schedule();
      });
      label.append(checkbox, document.createTextNode(bank.name));
      find("#search-banks").append(label);
    }

    function updateScope() {
      for (const checkbox of find("#search-banks").querySelectorAll("input")) checkbox.checked = scope.has(checkbox.value);
      const selected = banks.filter(bank => scope.has(bank.id));
      find("#search-scope-label").textContent = selected.length === 1
        ? `检索范围：${selected[0].name}${scope.has(currentId) ? "（当前题库）" : ""}`
        : selected.length ? `检索范围：已选 ${selected.length} 个题库` : "检索范围：请选择题库";
    }

    function showErrors(messages) {
      errors.replaceChildren(...messages.map(message => {
        const p = document.createElement("p");
        p.textContent = message;
        return p;
      }));
      errors.hidden = !messages.length;
    }

    function renderMore() {
      const fragment = document.createDocumentFragment();
      const end = Math.min(rendered + PAGE_SIZE, matches.length);
      for (const result of matches.slice(rendered, end)) {
        const bank = banks.find(item => item.id === result.bankId);
        const link = document.createElement("a");
        link.className = "search-result";
        link.href = resultUrl(result, bank);
        link.dataset.bank = result.bankId;
        link.dataset.question = result.questionId;
        link.dataset.note = String(result.note);
        const caption = document.createElement("span");
        caption.className = "search-result-meta";
        caption.textContent = `${bank.name} · ${result.label}匹配 · ${result.questionId}`;
        const title = document.createElement("strong");
        highlight(title, result.title, terms);
        const preview = document.createElement("span");
        preview.className = "search-result-snippet";
        highlight(preview, result.snippet, terms);
        link.append(caption, title, preview);
        link.addEventListener("click", async event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          if (link.getAttribute("aria-busy") === "true") return;
          link.setAttribute("aria-busy", "true");
          try {
            await onSelect({ ...result, url: link.href });
            dialog.close();
          } catch (error) { showErrors([error.message]); }
          finally { link.removeAttribute("aria-busy"); }
        });
        fragment.append(link);
      }
      results.append(fragment);
      rendered = end;
      more.hidden = rendered >= matches.length;
      more.textContent = `显示更多（已显示 ${rendered} / ${matches.length}）`;
    }

    async function run() {
      clearTimeout(timer);
      const request = ++version;
      const selected = banks.filter(bank => scope.has(bank.id));
      const requestedKind = kind.value;
      terms = [...new Set(normalize(input.value).split(" ").filter(Boolean))];
      const requestedTerms = terms;
      results.replaceChildren();
      more.hidden = true;
      showErrors([]);
      results.setAttribute("aria-busy", "false");
      if (!selected.length) { status.textContent = "请至少选择一个题库。"; return; }
      if (!terms.length && requestedKind !== "notes") { status.textContent = "输入关键词或题号开始检索；多个关键词用空格分隔。"; return; }
      status.textContent = "正在检索…";
      results.setAttribute("aria-busy", "true");
      const batches = await Promise.all(selected.map(async bank => {
        try {
          const data = await window.QuizBankData.load(bank);
          let notes = {};
          const messages = [];
          if (requestedKind !== "questions") {
            try { notes = await bankNotes(bank); }
            catch (error) { messages.push(`${bank.name}：笔记读取失败，${error.message}`); }
          }
          const found = [];
          for (const row of indexBank(bank, data)) {
            let note = null;
            if (requestedKind !== "questions") {
              try { note = noteField(bank, row, notes); }
              catch (error) { messages.push(`${bank.name} ${row.questionId}：${error.message}`); }
            }
            const result = match(row, note, requestedTerms, requestedKind);
            if (result) found.push(result);
          }
          return { found, messages };
        } catch (error) { return { found: [], messages: [`${bank.name}：${error.message}`] }; }
      }));
      if (request !== version || !dialog.open) return;
      matches = batches.flatMap(batch => batch.found);
      const messages = batches.flatMap(batch => batch.messages);
      rendered = 0;
      status.textContent = `${messages.length ? "部分内容未能检索 · " : ""}找到 ${matches.length} 道题${matches.length ? "" : "，可以缩短关键词或调整范围"}。`;
      showErrors(messages);
      results.setAttribute("aria-busy", "false");
      renderMore();
    }

    function schedule() {
      clearTimeout(timer);
      version += 1;
      results.replaceChildren();
      more.hidden = true;
      status.textContent = "等待输入…";
      if (!composing) timer = setTimeout(run, DEBOUNCE_MS);
    }

    async function open() {
      currentId = getCurrentBankId();
      if (!banks.some(bank => bank.id === currentId)) throw new Error("请先进入一个题库。");
      scope = new Set([currentId]);
      find("#search-scope").open = false;
      updateScope();
      dialog.showModal();
      input.focus();
      input.select();
      try {
        if (beforeOpen) await beforeOpen();
        await run();
      } catch (error) { showErrors([error.message]); }
    }

    input.addEventListener("input", schedule);
    input.addEventListener("compositionstart", () => { composing = true; clearTimeout(timer); version += 1; });
    input.addEventListener("compositionend", () => { composing = false; schedule(); });
    kind.addEventListener("change", () => { run(); });
    find("#search-form").addEventListener("submit", event => { event.preventDefault(); if (!composing) run(); });
    find("#search-current").addEventListener("click", () => { scope = new Set([currentId]); updateScope(); run(); });
    find("#search-close").addEventListener("click", () => dialog.close());
    more.addEventListener("click", renderMore);
    dialog.addEventListener("close", () => { clearTimeout(timer); version += 1; });
    dialog.addEventListener("keydown", event => event.stopPropagation());
    window.addEventListener("quizstoragechange", ({ detail }) => {
      if (dialog.open && scope.size && banks.some(bank => scope.has(bank.id) && (bank.storageKey || `quizhub_${bank.id}_v1`) === detail.key)) schedule();
    });
    return { open, close: () => dialog.close() };
  }

  window.QuizSearch = Object.freeze({ create, plainText, normalize, match, snippet });
})();
