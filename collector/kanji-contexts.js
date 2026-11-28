import { JSDOM } from 'jsdom';
import { segments, parseSegment } from '../extension/source.js';
import { readingKey } from '../shared/core.js';
import { safeKanjiPath } from '../shared/kanji.js';
import { stableKanjiDictionary } from '../shared/kanji.js';
import { validateKanjiContexts } from '../shared/kanji-contexts.js';
import { readJSON, hash } from './store.js';
import { promises as fs } from 'node:fs';
import nodePath from 'node:path';

export function contextRecords(heading, reading, character, path) {
  if (!safeKanjiPath(path)) throw new Error('文脈の漢字URLが不正です');

  return [
    ...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(heading),
  ]
    .filter((item) => item.segment === character)
    .map((item) => ({
      heading,
      reading: readingKey(reading),
      character,
      index: item.index,
      path,
    }));
}

// 記事に明示された掲載語だけを採用し、読みの部分一致で別字を推定しない。
export function articleContexts(html, character, path) {
  const dom = new JSDOM(html);

  try {
    const d = dom.window.document;
    if (
      d.querySelectorAll('#kanjiOyaji').length !== 1 ||
      d.querySelector('#kanjiOyaji').textContent.trim() !== character
    )
      throw new Error('字形衝突の漢字見出しが一致しません');

    const records = [];
    for (const anchor of d.querySelectorAll(
      '#additionalInformation > dd > ul > li > a[href^="/kotoba/"]',
    )) {
      const copy = anchor.cloneNode(true);
      copy.querySelectorAll('sup').forEach((node) => node.remove());
      const parsed = parseSegment({ text: copy.textContent, start: 0 });
      if (
        !parsed ||
        parsed.readings.length !== 1 ||
        !parsed.heading.startsWith(character)
      )
        continue;
      records.push(
        ...contextRecords(parsed.heading, parsed.readings[0], character, path),
      );
    }

    for (const marker of d.querySelectorAll('h4 > img[alt="下つき"]')) {
      const paragraphs = marker
        .closest('li')
        .querySelectorAll(':scope > div > p');
      if (paragraphs.length !== 1)
        throw new Error('下つき語の文脈構造が不正です');
      for (const part of segments(paragraphs[0].textContent)) {
        const parsed = parseSegment(part);
        if (!parsed || parsed.readings.length !== 1)
          throw new Error('下つき語の文脈を分解できません');
        records.push(
          ...contextRecords(
            parsed.heading,
            parsed.readings[0],
            character,
            path,
          ),
        );
      }
    }

    return records;
  } finally {
    dom.window.close();
  }
}

// 個別に意味を確認した言葉記事から、表記・読みと文字位置を取り出す。
export function reviewedWordContexts(html, character, path) {
  const dom = new JSDOM(html);

  try {
    const d = dom.window.document;
    const headings = d.querySelectorAll('#kotobaArea > p:not(.kotobaYomi)');
    const readings = d.querySelectorAll('#kotobaArea > p.kotobaYomi');
    if (headings.length !== 1 || readings.length !== 1)
      throw new Error('確認語の見出し構造が不正です');
    const heading = headings[0].cloneNode(true);
    heading.querySelectorAll('sup').forEach((node) => node.remove());
    if (heading.querySelector('*'))
      throw new Error('確認語に未知の表記構造があります');
    return contextRecords(
      heading.textContent.trim(),
      readings[0].textContent.trim(),
      character,
      path,
    );
  } finally {
    dom.window.close();
  }
}

export async function enrichCollisionContexts(run, local) {
  if (run.kind !== 'kanji') throw new Error('字形衝突の補完は漢字run専用です');
  const dictionary = stableKanjiDictionary([
    ...(run.baseRecords ?? []),
    ...run.queue
      .filter((job) => job.state === 'done')
      .flatMap((job) => job.parsed.records),
  ]);
  const sources = [];
  const records = [];
  const saved = async (path) => {
    const url = `https://www.kanjipedia.jp${path}`;
    const id = hash(url);
    const meta = await readJSON(nodePath.join(local, 'survey', `${id}.json`));
    if (
      !meta ||
      meta.url !== url ||
      meta.status !== 200 ||
      meta.bodyFile !== `${id}.html`
    )
      throw new Error(`字形衝突の保存証跡が不正です: ${path}`);
    const html = await fs.readFile(
      nodePath.join(local, 'survey', meta.bodyFile),
      'utf8',
    );
    if (hash(html) !== meta.bodyHash)
      throw new Error('字形衝突の証跡ハッシュが不正です');
    sources.push({ url, bodyHash: meta.bodyHash, fetchedAt: meta.fetchedAt });
    return html;
  };

  for (const path of ['/kanji/0000365500', '/kanji/0001828800'])
    records.push(...articleContexts(await saved(path), '芸', path));

  // 掲載語だけでは拾えない語を個別に確認。技芸・栽培・安芸の意でゲイ側に属する。
  for (const id of [
    '0000211800',
    '0001180700',
    '0001180800',
    '0007381300',
    '0004397800',
    '0000098300',
    '0006184300',
    '0003090000',
    '0006642200',
    '0003071100',
    '0006117400',
    '0002738900',
    '0005933900',
    '0007090200',
    '0006876700',
    '0005196100',
  ])
    records.push(
      ...reviewedWordContexts(
        await saved(`/kotoba/${id}`),
        '芸',
        '/kanji/0001828800',
      ),
    );

  const unique = new Map(
    records.map((entry) => [JSON.stringify(entry), entry]),
  );
  const contexts = {
    schemaVersion: 1,
    entries: [...unique]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, entry]) => entry),
  };
  validateKanjiContexts(contexts, dictionary);

  // 依頼された例の実見出し・読みとも照合し、逆の字へ結び付いていないことを確認する。
  for (const [word, target] of [
    ['0000462900', '/kanji/0001828800'],
    ['0000365800', '/kanji/0000365500'],
  ]) {
    const examples = reviewedWordContexts(
      await saved(`/kotoba/${word}`),
      '芸',
      target,
    );
    if (
      !examples.length ||
      examples.some(
        (example) =>
          !contexts.entries.some(
            (entry) => JSON.stringify(entry) === JSON.stringify(example),
          ),
      )
    )
      throw new Error('依頼された語の字形衝突を確認できません');
  }

  run.contexts = contexts;
  run.contextSources = sources;
  return {
    records: contexts.entries.length,
    words: new Set(
      contexts.entries.map((entry) => entry.heading + '\0' + entry.reading),
    ).size,
    sources: sources.length,
  };
}
