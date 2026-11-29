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

function findKotobaHeading(document) {
  if (
    document.location.origin !== ORIGIN ||
    !/^\/kotoba\/[0-9]{10,11}$/.test(document.location.pathname) ||
    document.location.search ||
    document.location.hash ||
    typeof Intl.Segmenter !== 'function'
  )
    return null;

  const areas = document.querySelectorAll('#kotobaArea');
  const headings = document.querySelectorAll(
    '#kotobaArea > p:not(.kotobaYomi)',
  );
  const readings = document.querySelectorAll('#kotobaArea > p.kotobaYomi');

  if (areas.length !== 1 || headings.length !== 1 || readings.length !== 1)
    return null;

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
    return null;

  const images = [...heading.children].filter((node) => node.tagName === 'IMG');
  const reading = readings[0].children.length
    ? ''
    : readings[0].textContent.trim();

  return { heading, images, reading };
}

export function linkKotobaDocument(document, dictionary, contexts) {
  const target = findKotobaHeading(document);

  if (!target) return 0;

  const { heading, images, reading } = target;

  return (
    linkHeadingText(heading, dictionary, reading, contexts) +
    linkHeadingImages(images, dictionary)
  );
}

function mapHeadingText(heading) {
  let offset = 0;
  let visibleHeading = '';
  const nodes = [];

  // Rangeの位置には注記も含まれるが、文脈表の位置では注記を除き画像を一枠として数える。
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
        visibleStart: visibleHeading.length,
      });

    if (node.nodeName !== 'SUP')
      visibleHeading += node.nodeName === 'IMG' ? '\uFFFC' : text;
  }

  return { nodes, visibleHeading };
}

function firstKanjiPath(document, first) {
  const sidebars = document.querySelectorAll(
    '#kotobaOyajiSection #kotobaOyaji',
  );
  const sidebar = sidebars[0];
  const firstAnchor = sidebar?.firstElementChild;

  if (
    sidebars.length !== 1 ||
    sidebar.children.length !== 1 ||
    firstAnchor.tagName !== 'A' ||
    firstAnchor.children.length ||
    sidebar.textContent.trim() !== first?.segment ||
    !isKanjiGrapheme(first?.segment)
  )
    return undefined;

  const path = safeKanjiPath(firstAnchor.getAttribute('href'));

  return path === safeKanjiPath(firstAnchor.href) ? path : undefined;
}

function createKanjiAnchor(document, path) {
  const anchor = document.createElement('a');

  anchor.href = new URL(path, ORIGIN).href;
  anchor.dataset.kanjipediaKanji = '1';

  return anchor;
}

function linkHeadingText(heading, dictionary, reading, contexts) {
  const document = heading.ownerDocument;
  const { nodes, visibleHeading } = mapHeadingText(heading);
  const segmenter = new Intl.Segmenter('ja', { granularity: 'grapheme' });
  const first = [...segmenter.segment(visibleHeading)].find(
    (item) => !/^[\s〈〉]+$/u.test(item.segment),
  );
  const firstPath = firstKanjiPath(document, first);
  const segments = [...segmenter.segment(heading.textContent)];
  let count = 0;

  // 全体の書記素境界を使うことで、別ノードのIVSから基底字を切り離さない。
  for (const { segment, index } of segments.reverse()) {
    const containing = nodes.find(
      ({ start, end }) => start <= index && index + segment.length <= end,
    );

    if (!containing) continue;

    const { node, start, visibleStart } = containing;
    const textOffset = index - start;
    const visibleIndex = visibleStart + textOffset;
    const path =
      chooseKanjiCandidate(dictionary, segment) ??
      chooseContextualKanji(dictionary, segment, {
        heading: visibleHeading,
        reading,
        index: visibleIndex,
        contexts,
        firstPath: visibleIndex === first?.index ? firstPath : undefined,
      });

    if (!path) continue;

    const range = document.createRange();

    range.setStart(node, textOffset);
    range.setEnd(node, textOffset + segment.length);
    range.surroundContents(createKanjiAnchor(document, path));
    count++;
  }

  return count;
}

function linkHeadingImages(images, dictionary) {
  const identity = (source) =>
    glyphImageKey(source) ?? variantGlyphImagePath(source);
  let count = 0;

  for (const image of images) {
    if (image.hasAttribute('srcset') || image.hasAttribute('sizes')) continue;

    const key = identity(image.getAttribute('src'));

    // base要素で別オリジンへ解決される場合も、画像の名前だけでは採用しない。
    if (!key || identity(image.src) !== key) continue;

    const path = chooseKanjiImageCandidate(dictionary, image.src);

    if (!path) continue;

    const anchor = createKanjiAnchor(image.ownerDocument, path);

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
