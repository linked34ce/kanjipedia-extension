(() => {
  // shared/core.js
  var ORIGIN = "https://www.kanjipedia.jp";
  function readingKey(value) {
    let text = value.trim();
    if (text.startsWith("(") && text.endsWith(")") || text.startsWith("\uFF08") && text.endsWith("\uFF09"))
      text = text.slice(1, -1);
    return text.normalize("NFC").replace(
      /[ぁ-ゖ]/gu,
      (char) => String.fromCodePoint(char.codePointAt(0) + 96)
    );
  }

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
    return uniquePath(dictionary.entries[character]);
  }
  function glyphImageKey(value) {
    if (typeof value !== "string") return null;
    const match = /^(?:https:\/\/www\.kanjipedia\.jp)?\/common\/images\/kanji\/(16|60|120|180)\/((?:std_[A-Za-z0-9_]{1,64}|nw_[0-9]{4})\.png)$/.exec(
      value
    );
    return match?.[0] === value && (match[1] === "60" || match[2].startsWith("std_")) ? match[2] : null;
  }
  function variantGlyphImagePath(value) {
    if (typeof value !== "string") return null;
    const match = /^(?:https:\/\/www\.kanjipedia\.jp)?(\/common\/images\/kanji\/(?:16|30|60)\/(?:pr|skj)_[0-9A-F]{4,6}(?:_0[12])?\.png)$/.exec(
      value
    );
    return match?.[0] === value ? match[1] : null;
  }
  function uniquePath(candidates) {
    if (!Array.isArray(candidates) || candidates.some((item) => !safeKanjiPath(item?.path)))
      return null;
    const paths = new Set(candidates.map((item) => safeKanjiPath(item.path)));
    return paths.size === 1 ? [...paths][0] : null;
  }
  function chooseKanjiImageCandidate(dictionary, source) {
    const key = glyphImageKey(source);
    if (key && dictionary.images && Object.hasOwn(dictionary.images, key))
      return uniquePath(dictionary.images[key]);
    const path = variantGlyphImagePath(source);
    if (!path || !dictionary.imageAliases || !Object.hasOwn(dictionary.imageAliases, path))
      return null;
    return uniquePath(dictionary.imageAliases[path]);
  }

  // shared/kanji-contexts.js
  function chooseContextualKanji(dictionary, character, { heading, reading, index, contexts, firstPath } = {}) {
    const single = chooseKanjiCandidate(dictionary, character);
    if (single) return single;
    const candidates = dictionary.entries[character];
    if (!Array.isArray(candidates) || candidates.some((item) => !safeKanjiPath(item.path)))
      return null;
    const allowed = new Set(candidates.map((item) => safeKanjiPath(item.path)));
    if (allowed.size < 2) return null;
    const paths = /* @__PURE__ */ new Set();
    if (firstPath !== void 0) {
      if (!allowed.has(firstPath)) return null;
      paths.add(firstPath);
    }
    if (Array.isArray(contexts?.entries) && typeof reading === "string") {
      for (const entry of contexts.entries)
        if (entry.character === character && entry.heading === heading && entry.index === index && entry.reading === readingKey(reading)) {
          if (!allowed.has(entry.path)) return null;
          paths.add(entry.path);
        }
    }
    return paths.size === 1 ? [...paths][0] : null;
  }

  // extension/kotoba-source.js
  function findKotobaHeading(document2) {
    if (document2.location.origin !== ORIGIN || !/^\/kotoba\/[0-9]{10,11}$/.test(document2.location.pathname) || document2.location.search || document2.location.hash || typeof Intl.Segmenter !== "function")
      return null;
    const areas = document2.querySelectorAll("#kotobaArea");
    const headings = document2.querySelectorAll(
      "#kotobaArea > p:not(.kotobaYomi)"
    );
    const readings = document2.querySelectorAll("#kotobaArea > p.kotobaYomi");
    if (areas.length !== 1 || headings.length !== 1 || readings.length !== 1)
      return null;
    const heading = headings[0];
    if ([...heading.children].some(
      (node) => !["A", "SUP", "IMG"].includes(node.tagName) || node.tagName === "SUP" && (node.children.length || !/^[▲△]+$/u.test(node.textContent))
    ))
      return null;
    const images = [...heading.children].filter((node) => node.tagName === "IMG");
    const reading = readings[0].children.length ? "" : readings[0].textContent.trim();
    return { heading, images, reading };
  }
  function linkKotobaDocument(document2, dictionary, contexts) {
    const target = findKotobaHeading(document2);
    if (!target) return 0;
    const { heading, images, reading } = target;
    return linkHeadingText(heading, dictionary, reading, contexts) + linkHeadingImages(images, dictionary);
  }
  function mapHeadingText(heading) {
    let offset = 0;
    let visibleHeading = "";
    const nodes = [];
    for (const node of heading.childNodes) {
      if (node.nodeType === 8) continue;
      const text = node.textContent;
      const start = offset;
      offset += text.length;
      if (node.nodeType === 3)
        nodes.push({
          node,
          start,
          end: offset,
          visibleStart: visibleHeading.length
        });
      if (node.nodeName !== "SUP")
        visibleHeading += node.nodeName === "IMG" ? "\uFFFC" : text;
    }
    return { nodes, visibleHeading };
  }
  function firstKanjiPath(document2, first) {
    const sidebars = document2.querySelectorAll(
      "#kotobaOyajiSection #kotobaOyaji"
    );
    const sidebar = sidebars[0];
    const firstAnchor = sidebar?.firstElementChild;
    if (sidebars.length !== 1 || sidebar.children.length !== 1 || firstAnchor.tagName !== "A" || firstAnchor.children.length || sidebar.textContent.trim() !== first?.segment || !isKanjiGrapheme(first?.segment))
      return void 0;
    const path = safeKanjiPath(firstAnchor.getAttribute("href"));
    return path === safeKanjiPath(firstAnchor.href) ? path : void 0;
  }
  function createKanjiAnchor(document2, path) {
    const anchor = document2.createElement("a");
    anchor.href = new URL(path, ORIGIN).href;
    anchor.dataset.kanjipediaKanji = "1";
    return anchor;
  }
  function linkHeadingText(heading, dictionary, reading, contexts) {
    const document2 = heading.ownerDocument;
    const { nodes, visibleHeading } = mapHeadingText(heading);
    const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });
    const first = [...segmenter.segment(visibleHeading)].find(
      (item) => !/^[\s〈〉]+$/u.test(item.segment)
    );
    const firstPath = firstKanjiPath(document2, first);
    const segments = [...segmenter.segment(heading.textContent)];
    let count = 0;
    for (const { segment, index } of segments.reverse()) {
      const containing = nodes.find(
        ({ start: start2, end }) => start2 <= index && index + segment.length <= end
      );
      if (!containing) continue;
      const { node, start, visibleStart } = containing;
      const textOffset = index - start;
      const visibleIndex = visibleStart + textOffset;
      const path = chooseKanjiCandidate(dictionary, segment) ?? chooseContextualKanji(dictionary, segment, {
        heading: visibleHeading,
        reading,
        index: visibleIndex,
        contexts,
        firstPath: visibleIndex === first?.index ? firstPath : void 0
      });
      if (!path) continue;
      const range = document2.createRange();
      range.setStart(node, textOffset);
      range.setEnd(node, textOffset + segment.length);
      range.surroundContents(createKanjiAnchor(document2, path));
      count++;
    }
    return count;
  }
  function linkHeadingImages(images, dictionary) {
    const identity = (source) => glyphImageKey(source) ?? variantGlyphImagePath(source);
    let count = 0;
    for (const image of images) {
      if (image.hasAttribute("srcset") || image.hasAttribute("sizes")) continue;
      const key = identity(image.getAttribute("src"));
      if (!key || identity(image.src) !== key) continue;
      const path = chooseKanjiImageCandidate(dictionary, image.src);
      if (!path) continue;
      const anchor = createKanjiAnchor(image.ownerDocument, path);
      anchor.dataset.kanjipediaImage = "1";
      if (!image.alt.trim()) anchor.setAttribute("aria-label", "\u6F22\u5B57\u9805\u76EE\u3092\u958B\u304F");
      image.before(anchor);
      anchor.append(image);
      count++;
    }
    return count;
  }
  if (typeof document !== "undefined" && globalThis.__KANJIPEDIA_KANJI_DATA__) {
    const start = performance.now();
    const count = linkKotobaDocument(
      document,
      globalThis.__KANJIPEDIA_KANJI_DATA__,
      globalThis.__KANJIPEDIA_KANJI_CONTEXTS__
    );
    globalThis.__KANJIPEDIA_KANJI_METRICS__ = {
      count,
      durationMs: performance.now() - start
    };
  }
})();
