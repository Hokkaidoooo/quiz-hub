/* 图片以 Markdown 引用定义随笔记保存，编辑框仅显示引用标记。 */
(function () {
  "use strict";

  const DEFINITION_PREFIX = "\n\n[quiz-image-";
  const DEFINITION = /^\[(quiz-image-[a-f0-9-]+)\]: (data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*)$/;
  const REFERENCE = /!\[[^\]\n]*\]\[(quiz-image-[a-f0-9-]+)\]/g;

  function parse(source) {
    const text = String(source || "");
    const start = text.lastIndexOf(DEFINITION_PREFIX);
    if (start < 0) return { text, images: new Map() };
    const definitions = text.slice(start + 2).split("\n").map(line => DEFINITION.exec(line));
    if (definitions.some(match => !match)) return { text, images: new Map() };
    const images = new Map();
    for (const [, id, url] of definitions) {
      if (images.has(id)) throw new Error("笔记包含重复的图片引用，请先修正笔记。");
      images.set(id, url);
    }
    return { text: text.slice(0, start), images };
  }

  function serialize(text, images) {
    const ids = [...new Set([...text.matchAll(REFERENCE)].map(match => match[1]))];
    const definitions = ids.filter(id => images.has(id)).map(id => `[${id}]: ${images.get(id)}`);
    return definitions.length ? text + "\n\n" + definitions.join("\n") : text;
  }

  function readImage(file) {
    if (!/^image\/(?:png|jpeg|gif|webp)$/.test(file.type)) {
      throw new Error("请粘贴 PNG、JPEG、GIF 或 WebP 图片。");
    }
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error(`图片读取失败：${reader.error?.message || file.name}`));
      reader.onabort = () => reject(new Error("图片读取已取消，请重新粘贴。"));
      reader.readAsDataURL(file);
    });
  }

  function attach(input, { context, onError }) {
    let images = new Map();
    let revision = 0;

    function load(source) {
      const note = parse(source);
      input.value = note.text;
      images = note.images;
      revision += 1;
    }

    async function paste(event) {
      const files = Array.from(event.clipboardData?.items || [])
        .filter(item => item.kind === "file" && item.type.startsWith("image/"))
        .map(item => item.getAsFile());
      if (!files.length) return;
      event.preventDefault();
      if (input.readOnly || input.disabled) throw new Error("笔记当前无法编辑，请先恢复记录。");
      if (files.some(file => !file)) throw new Error("剪贴板图片无法读取，请重新复制图片。");

      const currentContext = context();
      const currentRevision = revision;
      const text = input.value;
      const start = input.selectionStart;
      const end = input.selectionEnd;
      const urls = await Promise.all(files.map(readImage));
      if (currentContext !== context() || currentRevision !== revision || input.value !== text) {
        throw new Error("读取图片期间题目或笔记已变化，请在当前笔记重新粘贴。");
      }
      const additions = urls.map(url => ({ id: `quiz-image-${crypto.randomUUID()}`, url }));
      const markdown = additions.map(({ id }) => `![粘贴图片][${id}]`).join("\n");
      const replacement = (start > 0 && text[start - 1] !== "\n" ? "\n" : "") + markdown + "\n";
      if (input.maxLength >= 0 && text.length - (end - start) + replacement.length > input.maxLength) {
        throw new Error(`笔记最多 ${input.maxLength} 字，请删减文字后重新粘贴。`);
      }
      for (const { id, url } of additions) images.set(id, url);
      input.setRangeText(replacement, start, end, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }

    input.addEventListener("input", () => { revision += 1; });
    input.addEventListener("paste", event => { paste(event).catch(onError); });
    return Object.freeze({ load, serialize: () => serialize(input.value, images) });
  }

  window.QuizNoteImages = Object.freeze({ parse, attach });
})();
