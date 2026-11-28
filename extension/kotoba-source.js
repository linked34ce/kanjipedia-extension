import { ORIGIN } from '../shared/core.js';
import {
  chooseKanjiCandidate,
  chooseKanjiImageCandidate,
  glyphImageKey,
  variantGlyphImagePath,
  isKanjiGrapheme,
  safeKanjiPath,
} from '../shared/kanji.js';
import { chooseContextualKanji } from '../shared/kanji-contexts.js';

export function linkKotobaDocument(document, dictionary, contexts) {
  if (
    document.location.origin !== ORIGIN ||
    !/^\/kotoba\/[0-9]{10,11}$/.test(document.location.pathname) ||
    document.location.search ||
    document.location.hash ||
    typeof Intl.Segmenter !== 'function'
  )
    return 0;

  const areas = document.querySelectorAll('#kotobaArea');
  const headings = document.querySelectorAll(
    '#kotobaArea > p:not(.kotobaYomi)',
  );
  const readings = document.querySelectorAll('#kotobaArea > p.kotobaYomi');

  if (areas.length !== 1 || headings.length !== 1 || readings.length !== 1)
    return 0;

  const heading = headings[0];

  // 確認した直下の構造だけを扱い、既存要素を置き換えない。
  if (
    [...heading.children].some(
      (node) =>
        !['A', 'SUP', 'IMG'].includes(node.tagName) ||
        (node.tagName === 'SUP' &&
          (node.children.length || !/^[▲△]+$/u.test(node.textContent))),
    )
  )
    return 0;

  const images = [...heading.children].filter((node) => node.tagName === 'IMG');

  // 注記を除いた表示文字列に対し、文脈対応表の文字位置を照合する。
  let visibleOffset = 0;
  const visibleStarts = new Map();
  const visibleHeading = [...heading.childNodes]
    .map((node) => {
      visibleStarts.set(node, visibleOffset);
      const text =
        node.nodeType === 8 || node.nodeName === 'SUP'
          ? ''
          : node.nodeName === 'IMG'
            ? '\uFFFC'
            : node.textContent;
      visibleOffset += text.length;
      return text;
    })
    .join('');
  const first = [
    ...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(
      visibleHeading,
    ),
  ].find((item) => !/^[\s〈〉]+$/u.test(item.segment));
  const sidebars = document.querySelectorAll(
    '#kotobaOyajiSection #kotobaOyaji',
  );
  const sidebar = sidebars[0];
  const firstAnchor = sidebar?.firstElementChild;
  const firstPath =
    sidebars.length === 1 &&
    sidebar.children.length === 1 &&
    firstAnchor.tagName === 'A' &&
    !firstAnchor.children.length &&
    sidebar.textContent.trim() === first?.segment &&
    isKanjiGrapheme(first?.segment) &&
    safeKanjiPath(firstAnchor.getAttribute('href')) ===
      safeKanjiPath(firstAnchor.href)
      ? safeKanjiPath(firstAnchor.href)
      : undefined;

  let offset = 0;
  const nodes = [...heading.childNodes].map((node) => {
    const start = offset;

    offset += node.nodeType === 8 ? 0 : node.textContent.length;

    return { node, start, end: offset };
  });
  const segments = [
    ...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(
      heading.textContent,
    ),
  ];
  let count = 0;

  // 全体の書記素境界を使うことで、別ノードのIVSから基底字を切り離さない。
  for (const { segment, index } of segments.reverse()) {
    const containing = nodes.find(
      ({ node, start, end }) =>
        node.nodeType === 3 && start <= index && index + segment.length <= end,
    );
    const visibleIndex = containing
      ? visibleStarts.get(containing.node) + index - containing.start
      : -1;
    const path =
      chooseKanjiCandidate(dictionary, segment) ??
      chooseContextualKanji(dictionary, segment, {
        heading: visibleHeading,
        reading: readings[0].children.length
          ? ''
          : readings[0].textContent.trim(),
        index: visibleIndex,
        contexts,
        firstPath: visibleIndex === first?.index ? firstPath : undefined,
      });

    if (!containing || !path) continue;

    const range = document.createRange();
    const anchor = document.createElement('a');

    range.setStart(containing.node, index - containing.start);
    range.setEnd(containing.node, index - containing.start + segment.length);
    anchor.href = new URL(path, ORIGIN).href;
    anchor.dataset.kanjipediaKanji = '1';
    range.surroundContents(anchor);
    count++;
  }

  for (const image of images) {
    if (image.hasAttribute('srcset') || image.hasAttribute('sizes')) continue;

    const identity = (source) =>
      glyphImageKey(source) ?? variantGlyphImagePath(source);
    const key = identity(image.getAttribute('src'));

    // base要素で別オリジンへ解決される場合も、画像の名前だけでは採用しない。
    if (!key || identity(image.src) !== key) continue;

    const path = chooseKanjiImageCandidate(dictionary, image.src);

    if (!path) continue;

    const anchor = document.createElement('a');

    anchor.href = new URL(path, ORIGIN).href;
    anchor.dataset.kanjipediaKanji = '1';
    anchor.dataset.kanjipediaImage = '1';
    if (!image.alt.trim()) anchor.setAttribute('aria-label', '漢字項目を開く');

    image.before(anchor);
    anchor.append(image);
    count++;
  }

  return count;
}

if (typeof document !== 'undefined' && globalThis.__KANJIPEDIA_KANJI_DATA__) {
  const start = performance.now();
  const count = linkKotobaDocument(
    document,
    globalThis.__KANJIPEDIA_KANJI_DATA__,
    globalThis.__KANJIPEDIA_KANJI_CONTEXTS__,
  );

  globalThis.__KANJIPEDIA_KANJI_METRICS__ = {
    count,
    durationMs: performance.now() - start,
  };
}
