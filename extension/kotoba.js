(() => {
  // shared/core.js
  var ORIGIN = "https://www.kanjipedia.jp";

  // shared/kanji.js
  function isKanjiGrapheme(value) {
    if (typeof value !== "string") return false;
    const match = new RegExp("^(?:\\p{Unified_Ideograph}|(?=\\p{Script=Han})[\\uF900-\\uFAFF\\u{2F800}-\\u{2FA1F}])[\\uFE00-\\uFE0F\\u{E0100}-\\u{E01EF}]?$", "u").exec(
      value
    );
    return match?.[0] === value;
  }
  function safeKanjiPath(value) {
    if (typeof value !== "string") return null;
    const match = /^(?:https:\/\/www\.kanjipedia\.jp)?(\/kanji\/[0-9]{10})$/.exec(
      value
    );
    return match?.[0] === value ? match[1] : null;
  }
  function chooseKanjiCandidate(dictionary, character) {
    if (!isKanjiGrapheme(character) || !Object.hasOwn(dictionary.entries, character))
      return null;
    const candidates = dictionary.entries[character];
    if (!Array.isArray(candidates) || candidates.some((item) => !safeKanjiPath(item?.path)))
      return null;
    const paths = new Set(candidates.map((item) => safeKanjiPath(item.path)));
    return paths.size === 1 ? [...paths][0] : null;
  }

  // extension/kotoba-source.js
  function linkKotobaDocument(document2, dictionary) {
    if (document2.location.origin !== ORIGIN || !/^\/kotoba\/[0-9]{10,11}$/.test(document2.location.pathname) || document2.location.search || document2.location.hash || typeof Intl.Segmenter !== "function")
      return 0;
    const areas = document2.querySelectorAll("#kotobaArea");
    const headings = document2.querySelectorAll(
      "#kotobaArea > p:not(.kotobaYomi)"
    );
    const readings = document2.querySelectorAll("#kotobaArea > p.kotobaYomi");
    if (areas.length !== 1 || headings.length !== 1 || readings.length !== 1)
      return 0;
    const heading = headings[0];
    if ([...heading.children].some(
      (node) => !["A", "SUP", "IMG"].includes(node.tagName) || node.tagName === "SUP" && (node.children.length || !/^[▲△]+$/u.test(node.textContent))
    ))
      return 0;
    let offset = 0;
    const nodes = [...heading.childNodes].map((node) => {
      const start = offset;
      offset += node.nodeType === 8 ? 0 : node.textContent.length;
      return { node, start, end: offset };
    });
    const segments = [
      ...new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(
        heading.textContent
      )
    ];
    let count = 0;
    for (const { segment, index } of segments.reverse()) {
      const containing = nodes.find(
        ({ node, start, end }) => node.nodeType === 3 && start <= index && index + segment.length <= end
      );
      const path = chooseKanjiCandidate(dictionary, segment);
      if (!containing || !path) continue;
      const range = document2.createRange();
      const anchor = document2.createElement("a");
      range.setStart(containing.node, index - containing.start);
      range.setEnd(containing.node, index - containing.start + segment.length);
      anchor.href = new URL(path, ORIGIN).href;
      anchor.dataset.kanjipediaKanji = "1";
      range.surroundContents(anchor);
      count++;
    }
    return count;
  }
  if (typeof document !== "undefined" && globalThis.__KANJIPEDIA_KANJI_DATA__) {
    const start = performance.now();
    const count = linkKotobaDocument(
      document,
      globalThis.__KANJIPEDIA_KANJI_DATA__
    );
    globalThis.__KANJIPEDIA_KANJI_METRICS__ = {
      count,
      durationMs: performance.now() - start
    };
  }
})();
