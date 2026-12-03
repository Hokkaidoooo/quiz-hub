/* 题干编号识别与换行共用一套语法，公式、代码、表格及配图保持原文。 */
(function (root) {
  "use strict";

  const romanValues = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];
  const enclosedSeries = [
    "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳",
    "➀➁➂➃➄➅➆➇➈➉",
    "❶❷❸❹❺❻❼❽❾❿",
    "➊➋➌➍➎➏➐➑➒➓",
    "⑴⑵⑶⑷⑸⑹⑺⑻⑼⑽⑾⑿⒀⒁⒂⒃⒄⒅⒆⒇",
  ];
  const enclosedValues = new Map(enclosedSeries.flatMap(series => Array.from(series, (label, index) => [label, index + 1])));
  const roman = `(?:${[...romanValues].sort((a, b) => b.length - a.length).join("|")}|[Ⅰ-Ⅻⅰ-ⅻ])`;
  const markerSource = `(?<roman>${roman})[ \\t]*[.．、]|(?<enclosed>[${enclosedSeries.join("")}])|(?<parenthesized>[（(][1-9][0-9]?[）)])|(?<right>[1-9][0-9]?[)）])`;
  const markerPattern = new RegExp(markerSource, "g");
  const markerAtStart = new RegExp(`^(?:${markerPattern.source})`);
  const protectedPattern = /```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|<table\b[\s\S]*?<\/table>|!\[[^\]]*\]\([^)]+\)/gi;
  const questionTail = /(?<=[。；;])[ \t\n]*(?=(?:正确的是|错误的是|三项任务|下列说法|现收到|初始状态以及完成|A、B\s*的IP|I[—－-]\s*IV\s*依次|某系统采用|问[：:]))/g;

  function markerInfo(match) {
    if (match.groups.roman) {
      const label = match.groups.roman.normalize("NFKC").toUpperCase();
      return { family: "roman", number: romanValues.indexOf(label) + 1 };
    }
    if (match.groups.enclosed) return { family: "enclosed", number: enclosedValues.get(match.groups.enclosed) };
    return { family: "arabic", number: Number(match[0].match(/[0-9]+/)[0]) };
  }

  function isStatementMarker(text, match) {
    const previous = text[match.index - 1] || "";
    const following = text.slice(match.index + match[0].length);
    if (match.groups.roman && /[A-Za-zⅠ-Ⅻⅰ-ⅻ]/.test(previous)) return false;
    if (match.groups.parenthesized && /[A-Za-z_][A-Za-z0-9_]*$/.test(text.slice(0, match.index))) return false;
    if (match.groups.right && /[A-Za-z0-9_(（]/.test(previous)) return false;
    // “在①的基础上”“第①步”“采用(2)中方案”是在引用条目。
    if (/^[ \t]*(?:[的、，]|步|中方案|所述|所示)/.test(following) || previous === "第") return false;
    return true;
  }

  function statementRuns(text) {
    const runs = [];
    let current = [];
    const finish = () => {
      if (current.length > 1) runs.push(current);
      current = [];
    };
    for (const match of text.matchAll(markerPattern)) {
      if (!isStatementMarker(text, match)) continue;
      const info = markerInfo(match);
      if (info.number === 1) {
        finish();
        current = [{ ...info, match }];
        continue;
      }
      const previous = current.at(-1);
      if (!previous || info.family !== previous.family || info.number !== previous.number + 1) continue;
      const body = text.slice(previous.match.index + previous.match[0].length, match.index);
      if (!/[\p{L}\p{N}\ue000]/u.test(body)) continue;
      current.push({ ...info, match });
    }
    finish();
    return runs;
  }

  function format(source) {
    if (typeof source !== "string") throw new TypeError("题干必须为字符串");
    if (/[\ue000\ue001]/.test(source)) throw new Error("题干含有保留的排版标记");
    const slots = [];
    let text = source.replace(protectedPattern, content => {
      slots.push(content);
      return `\ue000${slots.length - 1}\ue001`;
    });
    text = text.replace(/在\s*\n\s*([①-⑳➀-➉❶-❿➊-➓]的基础上)/g, "在$1");
    text = text.replace(/(?<=[\u3400-\u9fff])[ \t]+(?=[\u3400-\u9fff])/g, "");
    const runs = statementRuns(text);
    const starts = runs.flatMap(run => run.map(item => item.match.index));
    for (const start of starts.sort((a, b) => b - a)) {
      text = text.slice(0, start).trimEnd() + "\n\n" + text.slice(start);
    }
    if (runs.length) text = text.replace(questionTail, "\n\n");
    text = text.replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return text.replace(/\ue000(\d+)\ue001/g, (_, index) => slots[Number(index)]);
  }

  function matchStatement(line) {
    const match = markerAtStart.exec(line);
    if (!match || !isStatementMarker(line, match)) return null;
    const content = line.slice(match[0].length).trimStart();
    if (!content) return null;
    return { label: match[0], content };
  }

  const api = Object.freeze({ format, matchStatement });
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.QuizStemLayout = api;
})(typeof window === "object" ? window : globalThis);
