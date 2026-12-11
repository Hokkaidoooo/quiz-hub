(function () {
  "use strict";

  let dom = null;
  let book = null;
  let index = 0;
  let loading = false;

  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  };

  function availableBooks() {
    return (window.QUIZ_BANKS || []).filter(bank => bank.data && !bank.href);
  }

  function setStatus(message, state) {
    dom.status.textContent = message;
    dom.status.dataset.state = state || "info";
    dom.status.hidden = !message;
  }

  function init() {
    if (dom) return;
    dom = {
      panel: document.querySelector("#review-panel"),
      status: document.querySelector("#review-status"),
    };
    if (!dom.panel || !dom.status) throw new Error("整册复习页面结构不完整，请刷新页面后重试。");
    document.addEventListener("keydown", handleKeydown);
  }

  function readBookRecord(bank) {
    const key = bank.storageKey || "quizhub_" + bank.id + "_v1";
    return window.QuizStorage.capture([key]).then(snapshot => {
      const entry = snapshot.entries.find(item => item.key === key);
      const pending = snapshot.pending.find(item => item.key === key);
      const legacy = snapshot.legacyEntries.find(item => item.key === key);
      if (legacy) {
        throw new Error("检测到题册记录有并行修改。请先回到题库首页处理存储冲突，再开始复习。");
      }
      const value = pending ? pending.value : entry ? window.QuizStorage.parse(entry.raw, key) : {};
      window.QuizRecordSchema.validate(value, "hub");
      return value;
    });
  }

  function renderChooser(selectedId) {
    const banks = availableBooks();
    dom.panel.replaceChildren();
    if (!banks.length) {
      setStatus("没有可复习的本地题册。", "error");
      return;
    }

    const section = element("section", "book-review-chooser");
    const heading = element("h3", "", "选择题册");
    const form = element("form", "book-review-form");
    const label = element("label", "book-review-picker");
    label.htmlFor = "book-review-bank";
    label.appendChild(element("span", "", "题册"));

    const select = element("select", "");
    select.id = "book-review-bank";
    select.name = "bank";
    select.required = true;
    const preferred = banks.some(bank => bank.id === selectedId) ? selectedId : banks[0].id;
    for (const bank of banks) {
      const option = element("option", "", bank.total ? bank.name + "（" + bank.total + " 题）" : bank.name);
      option.value = bank.id;
      option.selected = bank.id === preferred;
      select.appendChild(option);
    }
    label.appendChild(select);
    const submit = element("button", "btn btn-primary", loading ? "正在载入…" : "开始复习");
    submit.type = "submit";
    submit.disabled = loading;
    form.append(label, submit);
    form.addEventListener("submit", event => {
      event.preventDefault();
      loadBook(select.value);
    });
    section.append(heading, form);
    dom.panel.appendChild(section);
  }

  async function loadBook(bankId) {
    if (loading) return;
    const bank = availableBooks().find(item => item.id === bankId);
    if (!bank) {
      setStatus("题册不存在或不支持整册复习。", "error");
      return;
    }

    loading = true;
    setStatus("正在载入题册…", "info");
    renderChooser(bank.id);
    try {
      const loaded = await window.QuizBankData.load(bank);
      const record = await readBookRecord(bank);
      book = { bank, questions: loaded.questions, record, summary: summarizeBook(loaded.questions, record) };
      index = 0;
      setStatus("", "info");
      renderQuestion();
    } catch (error) {
      book = null;
      setStatus(error?.message || String(error), "error");
    } finally {
      loading = false;
      if (!book) renderChooser(bank.id);
    }
  }

  function summary() {
    return book.summary;
  }

  function summarizeBook(questions, record) {
    let answered = 0;
    let wrong = 0;
    let noted = 0;
    for (const question of questions) {
      const id = String(question.id);
      const result = record.done?.[id];
      const note = record.notes?.[id];
      if (result) {
        answered += 1;
        if (result.correct === false) wrong += 1;
      }
      if (typeof note?.text === "string" && note.text.trim()) noted += 1;
    }
    return { answered, wrong, noted };
  }

  function makeButton(label, className, handler, disabled) {
    const button = element("button", className, label);
    button.type = "button";
    button.disabled = Boolean(disabled);
    button.addEventListener("click", handler);
    return button;
  }

  function renderQuestion() {
    const question = book.questions[index];
    const counts = summary();
    const shell = element("div", "book-review");
    const header = element("header", "book-review-header");
    const heading = element("div", "book-review-heading");
    heading.appendChild(element("p", "book-review-bank", book.bank.name));
    heading.appendChild(element("h3", "", "第 " + (index + 1) + " / " + book.questions.length + " 题"));
    const detail = [question.subjectName || question.subject, question.chapter, question.source].filter(Boolean).join(" · ");
    if (detail) heading.appendChild(element("p", "book-review-detail", detail));
    header.append(heading, makeButton("切换题册", "btn", () => {
      book = null;
      index = 0;
      setStatus("", "info");
      renderChooser();
    }));
    shell.appendChild(header);

    const progress = element("div", "book-review-progress");
    const progressBar = element("progress", "book-review-progress-bar");
    progressBar.max = book.questions.length;
    progressBar.value = index + 1;
    progressBar.setAttribute("aria-label", "整册复习进度");
    const progressText = element("p", "book-review-counts", "已作答 " + counts.answered + " · 答错 " + counts.wrong + " · 有笔记 " + counts.noted);
    progress.append(progressBar, progressText);
    shell.appendChild(progress);

    const questionView = element("article", "card book-review-question");
    questionView.id = "book-review-question";
    window.QuizBookReviewHost.renderQuestion(
      questionView,
      book.bank.id,
      question,
      book.record.done?.[String(question.id)] || null,
      book.record.notes?.[String(question.id)] || null
    );
    shell.appendChild(questionView);

    const navigation = element("nav", "book-review-navigation");
    navigation.setAttribute("aria-label", "题目导航");
    navigation.appendChild(makeButton("← 上一题", "btn", () => move(-1), index === 0));
    const jumpForm = element("form", "book-review-jump");
    const jumpLabel = element("label", "", "跳转到");
    jumpLabel.htmlFor = "book-review-jump-input";
    const jumpInput = element("input", "");
    jumpInput.type = "number";
    jumpInput.id = "book-review-jump-input";
    jumpInput.min = "1";
    jumpInput.max = String(book.questions.length);
    jumpInput.required = true;
    jumpInput.value = String(index + 1);
    const jumpButton = element("button", "btn", "前往");
    jumpButton.type = "submit";
    jumpForm.append(jumpLabel, jumpInput, jumpButton);
    jumpForm.addEventListener("submit", event => {
      event.preventDefault();
      const target = Number(jumpInput.value);
      if (!Number.isInteger(target) || target < 1 || target > book.questions.length) {
        jumpInput.setCustomValidity("请输入 1 到 " + book.questions.length + " 之间的题号。");
        jumpInput.reportValidity();
        return;
      }
      jumpInput.setCustomValidity("");
      index = target - 1;
      renderQuestion();
    });
    navigation.append(jumpForm, makeButton("下一题 →", "btn btn-primary", () => move(1), index === book.questions.length - 1));
    shell.appendChild(navigation);
    dom.panel.replaceChildren(shell);
  }

  function move(direction) {
    const next = index + direction;
    if (next < 0 || next >= book.questions.length) return;
    index = next;
    renderQuestion();
  }

  function handleKeydown(event) {
    if (!book || document.body.dataset.view !== "review" || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(target.tagName))) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      move(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      move(1);
    }
  }

  async function open() {
    init();
    if (book) renderQuestion();
    else renderChooser();
  }

  window.QuizBookReview = Object.freeze({ open });
})();
