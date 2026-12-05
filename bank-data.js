/* 题库加载共用缓存，脚本路径始终相对于刷题中心根目录。 */
(function () {
  "use strict";

  const root = new URL(".", document.currentScript.src);
  const LOAD_TIMEOUT_MS = 20000;
  const cache = new Map();
  const loaders = new Map();

  function accept(bank, value) {
    const questions = bank.searchFormat === "mvt" ? value : value?.questions;
    if (!Array.isArray(questions) || !questions.length) {
      throw new Error(`题库「${bank.name}」的数据文件没有输出题目。`);
    }
    const content = bank.searchFormat === "mvt" ? {} : value;
    const loaded = { ...content, questions, meta: { subjects: [], chapters: {}, ...content.meta, total: questions.length } };
    cache.set(bank.id, loaded);
    return loaded;
  }

  function load(bank) {
    if (cache.has(bank.id)) return Promise.resolve(cache.get(bank.id));
    if (loaders.has(bank.id)) return loaders.get(bank.id);
    if (bank.searchFormat === "mvt" && window.MVT_QUESTIONS) {
      return Promise.resolve(accept(bank, window.MVT_QUESTIONS));
    }
    const source = bank.data || bank.searchData;
    if (!source) return Promise.reject(new Error(`题库「${bank.name}」未配置可检索题目。`));
    const globalName = bank.searchFormat === "mvt" ? "MVT_QUESTIONS" : "QUESTIONS_DATA";
    const loader = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      const finish = () => { clearTimeout(timer); script.remove(); };
      const timer = setTimeout(() => {
        finish();
        reject(new Error(`「${bank.name}」载入超时，请检查网络后重试。`));
      }, LOAD_TIMEOUT_MS);
      script.src = new URL(source, root).href;
      script.async = false;
      script.addEventListener("load", () => {
        finish();
        const value = window[globalName];
        if (globalName === "QUESTIONS_DATA") window[globalName] = undefined;
        try { resolve(accept(bank, value)); }
        catch (error) { reject(error); }
      });
      script.addEventListener("error", () => {
        finish();
        reject(new Error(`「${bank.name}」载入失败，请检查网络后重试。`));
      });
      document.head.appendChild(script);
    });
    loaders.set(bank.id, loader);
    loader.then(() => loaders.delete(bank.id), () => loaders.delete(bank.id));
    return loader;
  }

  window.QuizBankData = Object.freeze({ load, peek: id => cache.get(id), root: root.href });
})();
