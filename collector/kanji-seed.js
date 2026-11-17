import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { JSDOM } from 'jsdom';
import { ORIGIN } from '../shared/core.js';
import {
  KANJI_PARSER_VERSION,
  isKanjiGrapheme,
  safeKanjiPath,
  stableKanjiDictionary,
} from '../shared/kanji.js';
import { hash, readJSON, writeJSON } from './store.js';

export function kanjiSearchURL(character) {
  if (!isKanjiGrapheme(character))
    throw new Error('漢字1書記素を指定してください');

  const url = new URL('/search', ORIGIN);

  url.search = new URLSearchParams({ k: character, kt: '1', sk: 'perfect' });

  return url.href;
}

// この抽出器は確認済みの単一結果だけを受け付ける。0件・複数件は追加調査まで保留する。
export function extractKanjiExact(html, character) {
  const dom = new JSDOM(html);

  try {
    const document = dom.window.document;
    const condition = [
      ...document.querySelectorAll('#resultCondition > li'),
    ].map((n) => n.textContent.trim());

    if (
      JSON.stringify(condition) !==
      JSON.stringify([
        `検索ワード：${character}`,
        '絞り込み：「漢字一字」',
        '検索条件：「～と一致する」',
      ])
    )
      throw new Error('漢字検索の条件が一致しません');

    const counts = document.querySelectorAll('#resultCount');
    const lists = document.querySelectorAll('#resultKanjiList');

    if (
      counts.length !== 1 ||
      counts[0].textContent.trim() !== '漢字一字：1件' ||
      lists.length !== 1 ||
      lists[0].children.length !== 1 ||
      document.querySelector('.pagerSection a[href]')
    )
      throw new Error('確認済みの単一結果構造ではありません');

    const anchors = lists[0].querySelectorAll(':scope > li > a');
    const anchor = anchors[0];
    const entryPath = safeKanjiPath(anchor?.getAttribute('href'));

    if (
      anchors.length !== 1 ||
      anchor.children.length ||
      anchor.textContent.trim() !== character ||
      !entryPath
    )
      throw new Error('漢字検索の文字またはURLが不正です');

    return { character, path: entryPath, rawDisplay: anchor.textContent };
  } finally {
    dom.window.close();
  }
}

async function evidence(directory, url) {
  const id = hash(url);
  const source = await readJSON(path.join(directory, `${id}.json`));

  if (
    source.status !== 200 ||
    source.url !== url ||
    source.bodyFile !== `${id}.html`
  )
    throw new Error('確認用の正常応答がありません');

  const body = await fs.readFile(path.join(directory, source.bodyFile), 'utf8');

  if (hash(body) !== source.bodyHash)
    throw new Error('漢字調査本文のハッシュが一致しません');
  if (!Number.isFinite(Date.parse(source.fetchedAt)))
    throw new Error('取得日時が不正です');

  return {
    body,
    source: { url, fetchedAt: source.fetchedAt, bodyHash: source.bodyHash },
  };
}

export async function verifyKanjiSeed(surveyDirectory) {
  const word = await evidence(surveyDirectory, `${ORIGIN}/kotoba/0007016000`);
  const dom = new JSDOM(word.body);
  const records = [];

  try {
    const headings = dom.window.document.querySelectorAll(
      '#kotobaArea > p:not(.kotobaYomi)',
    );
    const first = dom.window.document.querySelectorAll('#kotobaOyaji > a');

    if (
      headings.length !== 1 ||
      headings[0].textContent !== '▲螺旋' ||
      first.length !== 1 ||
      first[0].textContent !== '螺'
    )
      throw new Error('螺旋記事の見出しまたは先頭漢字が一致しません');

    for (const character of ['螺', '旋']) {
      const search = await evidence(surveyDirectory, kanjiSearchURL(character));
      const record = extractKanjiExact(search.body, character);
      const article = await evidence(
        surveyDirectory,
        `${ORIGIN}${record.path}`,
      );
      const kanji = new JSDOM(article.body);

      try {
        const title = kanji.window.document.querySelectorAll('#kanjiOyaji');

        if (
          title.length !== 1 ||
          title[0].children.length ||
          title[0].textContent !== character
        )
          throw new Error('漢字本文の項目文字が一致しません');
      } finally {
        kanji.window.close();
      }

      if (
        character === '螺' &&
        safeKanjiPath(first[0].getAttribute('href')) !== record.path
      )
        throw new Error('先頭漢字リンクと漢字検索が一致しません');

      records.push({
        ...record,
        sources: [word.source, search.source, article.source],
      });
    }
  } finally {
    dom.window.close();
  }

  return records;
}

// 少数照合の成果は専用世代へ保存する。言葉runと完成世代の参照は更新しない。
export async function exportKanjiSeed({ local, dataDirectory }) {
  const records = await verifyKanjiSeed(path.join(local, 'survey'));
  const dictionary = stableKanjiDictionary(records);
  const runId = randomUUID();
  const dates = records
    .flatMap((r) => r.sources.map((s) => s.fetchedAt))
    .sort();
  const directory = path.join(dataDirectory, 'partial', runId);
  const body = `${JSON.stringify(dictionary, null, 2)}\n`;
  const manifest = {
    schemaVersion: 1,
    parserVersion: KANJI_PARSER_VERSION,
    runId,
    startedAt: dates[0],
    finishedAt: dates.at(-1),
    complete: false,
    records: records.length,
    uniqueURLs: new Set(records.map((r) => r.path)).size,
    unresolved: 0,
    conflicts: [],
    coverage: {
      kind: 'verified-seed',
      searchType: 'kt',
      condition: 'perfect',
      characters: ['螺', '旋'],
      missing: [
        '全収録漢字の読み検索範囲',
        '配当漢字一覧の出典・版と集合照合',
        '許容字体・異体字・IVS',
      ],
      pending: [
        '0件・複数件・画像表記の検索構造',
        '漢字の読み検索とページャー',
      ],
    },
    sha256: hash(body),
  };

  await writeJSON(
    path.join(local, 'kanji-runs', runId, 'records.json'),
    records,
  );
  await writeJSON(path.join(directory, 'dictionary.json'), dictionary);
  await writeJSON(path.join(directory, 'manifest.json'), manifest);

  return { directory, ...manifest };
}
