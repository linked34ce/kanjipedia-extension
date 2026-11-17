import { ORIGIN } from '../shared/core.js';
import { chooseKanjiCandidate } from '../shared/kanji.js';

export function linkKotobaDocument(document, dictionary) {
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

  // 確認した直下の構造だけを扱い、既存リンクや外字画像はそのまま残す。
  if (
    [...heading.children].some(
      (node) =>
        !['A', 'SUP', 'IMG'].includes(node.tagName) ||
        (node.tagName === 'SUP' &&
          (node.children.length || !/^[▲△]+$/u.test(node.textContent))),
    )
  )
    return 0;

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
    const path = chooseKanjiCandidate(dictionary, segment);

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

  return count;
}

if (typeof document !== 'undefined' && globalThis.__KANJIPEDIA_KANJI_DATA__) {
  const start = performance.now();
  const count = linkKotobaDocument(
    document,
    globalThis.__KANJIPEDIA_KANJI_DATA__,
  );

  globalThis.__KANJIPEDIA_KANJI_METRICS__ = {
    count,
    durationMs: performance.now() - start,
  };
}
