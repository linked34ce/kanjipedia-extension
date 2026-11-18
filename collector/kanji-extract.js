import { ORIGIN } from '../shared/core.js';
import { JSDOM } from 'jsdom';
import {
  safeKanjiPath,
  isKanjiGrapheme,
  glyphImageKey,
} from '../shared/kanji.js';

export const KANJI_READING_PARSER_VERSION = '1.1.0';

export function kanjiReadingURL(prefix, page = 1, explicitFirst = false) {
  if (
    typeof prefix !== 'string' ||
    /^[ぁ-ゖー]{1,16}$/u.exec(prefix)?.[0] !== prefix
  )
    throw new Error('漢字の読み接頭辞はひらがなで指定してください');
  if (!Number.isSafeInteger(page) || page < 1)
    throw new Error('漢字検索のページ番号が不正です');

  const url = new URL('/search', ORIGIN);

  url.search = new URLSearchParams({ k: prefix, ky: '1', sk: 'leftHand' });
  if (page !== 1 || explicitFirst) url.searchParams.set('page', String(page));

  return url.href;
}

export function kanjiReadingPage(value, prefix) {
  const url = new URL(value, ORIGIN);
  const keys = [...url.searchParams.keys()];
  const page = url.searchParams.get('page') ?? '1';

  if (
    url.origin !== ORIGIN ||
    url.username ||
    url.password ||
    url.href.includes('#') ||
    url.pathname !== '/search' ||
    url.searchParams.get('k') !== prefix ||
    url.searchParams.get('ky') !== '1' ||
    url.searchParams.get('sk') !== 'leftHand' ||
    keys.some((key) => !['k', 'ky', 'sk', 'page'].includes(key)) ||
    new Set(keys).size !== keys.length ||
    /^[1-9][0-9]*$/.exec(page)?.[0] !== page ||
    !Number.isSafeInteger(Number(page))
  )
    throw new Error('漢字検索のページ条件が一致しません');

  return Number(page);
}

export function extractKanjiReading(html, { prefix, page, ...source }) {
  kanjiReadingURL(prefix, page);
  if (!html.trim()) throw new Error('空本文を漢字検索の0件とは扱いません');

  const dom = new JSDOM(html);

  try {
    const document = dom.window.document;
    const conditions = [
      ...document.querySelectorAll('#resultCondition > li'),
    ].map((node) => node.textContent.trim());

    if (
      document.querySelectorAll('#resultCondition').length !== 1 ||
      JSON.stringify(conditions) !==
        JSON.stringify([
          `検索ワード：${prefix}`,
          '絞り込み：「漢字のよみ」',
          '検索条件：「～で始まる」',
        ])
    )
      throw new Error('漢字の読み検索条件が一致しません');

    const counts = document.querySelectorAll('#resultCount');
    const match = /^漢字一字：([0-9]+(?:,[0-9]{3})*)件$/.exec(
      counts[0]?.textContent.trim() ?? '',
    );

    if (counts.length !== 1 || !match)
      throw new Error('漢字検索の件数表示が不正です');

    const total = Number(match[1].replaceAll(',', ''));
    const lists = document.querySelectorAll('#resultKanjiList');
    const currents = [
      ...document.querySelectorAll('.pagerSection .pageOn.current'),
    ];
    const links = [...document.querySelectorAll('.pagerSection a[href]')];

    if (!Number.isSafeInteger(total) || total > 1_000_000)
      throw new Error('漢字検索の件数が範囲外です');

    if (total === 0) {
      const empty = document.querySelectorAll('p.searchHit0');

      if (
        page !== 1 ||
        lists.length ||
        links.length ||
        currents.length ||
        empty.length !== 1 ||
        empty[0].textContent.trim() !== '検索内容に一致するデータがありません。'
      )
        throw new Error('漢字検索の0件構造が一致しません');

      return {
        total,
        page,
        lastPage: 1,
        rowCount: 0,
        records: [],
        diagnostics: [],
        parserVersion: KANJI_READING_PARSER_VERSION,
      };
    }

    if (lists.length !== 1 || document.querySelector('.searchHit0'))
      throw new Error('漢字検索の一覧が不正です');

    const rows = [...lists[0].children];

    if (
      !rows.length ||
      rows.length > total ||
      rows.some((node) => node.tagName !== 'LI')
    )
      throw new Error('漢字検索の行数または行構造が不正です');

    const single =
      page === 1 && rows.length === total && !links.length && !currents.length;

    if (
      (!currents.length && !single) ||
      currents.some((node) => node.textContent.trim() !== String(page))
    )
      throw new Error('漢字検索の現在ページが一致しません');

    const linkedPages = links.map((node) =>
      kanjiReadingPage(node.getAttribute('href'), prefix),
    );
    let lastPage = Math.max(page, ...linkedPages);

    if (page === 1) {
      const inferred = Math.ceil(total / rows.length);
      const declared = links
        .filter((node) => node.rel === 'last')
        .map((node) => kanjiReadingPage(node.getAttribute('href'), prefix));

      if (
        declared.some((value) => value !== inferred) ||
        (!links.length && inferred !== 1)
      )
        throw new Error('漢字検索のページャーと件数が一致しません');

      lastPage = Math.max(lastPage, inferred);
    }

    if (lastPage > 100_000 || page > lastPage)
      throw new Error('漢字検索のページ範囲が不正です');

    const records = [],
      diagnostics = [],
      paths = new Set();

    for (const row of rows) {
      const anchors = row.querySelectorAll(':scope > a');
      const anchor = anchors[0];
      const itemPath = safeKanjiPath(anchor?.getAttribute('href'));

      if (
        anchors.length !== 1 ||
        !itemPath ||
        [...row.children].some((node) => !['A', 'UL'].includes(node.tagName))
      )
        throw new Error('漢字検索の項目URLまたは行構造が不正です');
      if (paths.has(itemPath))
        throw new Error('漢字検索のページ内でURLが重複しています');

      paths.add(itemPath);

      const rawDisplay = anchor.textContent;
      const character = rawDisplay.trim();
      const image =
        anchor.children.length === 1 &&
        anchor.firstElementChild.tagName === 'IMG'
          ? anchor.firstElementChild
          : null;
      const imageKey =
        image &&
        !character &&
        !image.hasAttribute('srcset') &&
        !image.hasAttribute('sizes')
          ? glyphImageKey(image.getAttribute('src'))
          : null;

      if (imageKey) {
        records.push({
          imageKey,
          imagePath: image.getAttribute('src'),
          path: itemPath,
          rawDisplay,
          source: { ...source, prefix, page },
        });
      } else if (anchor.children.length || !isKanjiGrapheme(character)) {
        diagnostics.push({
          path: itemPath,
          rawDisplay,
          diagnostic: anchor.querySelector('img')
            ? 'image-glyph'
            : 'unknown-glyph-markup',
          source: { ...source, prefix, page },
        });
      } else
        records.push({
          character,
          path: itemPath,
          rawDisplay,
          source: { ...source, prefix, page },
        });
    }

    return {
      total,
      page,
      lastPage,
      rowCount: rows.length,
      records,
      diagnostics,
      parserVersion: KANJI_READING_PARSER_VERSION,
    };
  } finally {
    dom.window.close();
  }
}
