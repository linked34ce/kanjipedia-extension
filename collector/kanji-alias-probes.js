import path from 'node:path';
import { promises as fs } from 'node:fs';
import { JSDOM } from 'jsdom';
import {
  glyphImageKey,
  isKanjiGrapheme,
  safeKanjiPath,
} from '../shared/kanji.js';
import { hash, readJSON } from './store.js';
import { kanjiSearchURL } from './kanji-seed.js';

// 別表記採用後も既存の言葉辞書に残った19文字。全漢字の一字検索ではない。
export const wordAliasProbeCharacters = [
  '瓊',
  '煢',
  '蓴',
  '葫',
  '蘖',
  '珎',
  '凋',
  '湮',
  '掻',
  '簪',
  '鈇',
  '籐',
  '莱',
  '菟',
  '譁',
  '豁',
  '箪',
  '鞆',
  '韜',
];

// 検索結果は記事を確認する入口に留め、検索語と親字の同一性の根拠にはしない。
export function extractAliasSearch(html, character, dictionary) {
  if (!isKanjiGrapheme(character)) throw new Error('別表記の検索語が不正です');
  const dom = new JSDOM(html);
  try {
    const d = dom.window.document;
    const conditions = d.querySelectorAll('#resultCondition');
    if (
      conditions.length !== 1 ||
      JSON.stringify(
        [...conditions[0].children].map((n) => n.textContent.trim()),
      ) !==
        JSON.stringify([
          `検索ワード：${character}`,
          '絞り込み：「漢字一字」',
          '検索条件：「～と一致する」',
        ])
    )
      throw new Error('別表記の検索条件が一致しません');
    const counts = d.querySelectorAll('#resultCount'),
      lists = d.querySelectorAll('#resultKanjiList');
    const match = /^漢字一字：([0-9,]+)件$/.exec(
      counts[0]?.textContent.trim() ?? '',
    );
    if (
      counts.length !== 1 ||
      !match ||
      d.querySelector('.pagerSection a[href]')
    )
      throw new Error('別表記の検索件数・ページ構造が不正です');
    const declared = Number(match[1].replaceAll(',', ''));
    const empty = d.querySelectorAll('p.searchHit0');
    if (declared === 0) {
      if (
        lists.length ||
        empty.length !== 1 ||
        empty[0].textContent.trim() !== '検索内容に一致するデータがありません。'
      )
        throw new Error('別表記の正常0件を確認できません');
      return { character, declared, rows: 0, targets: [] };
    }
    if (lists.length !== 1 || !lists[0].children.length || empty.length)
      throw new Error('別表記の検索一覧が不正です');
    const targets = [];
    for (const row of lists[0].children) {
      const anchors = row.querySelectorAll(':scope > a');
      const a = anchors[0],
        parentPath = safeKanjiPath(a?.getAttribute('href'));
      if (row.tagName !== 'LI' || anchors.length !== 1 || !parentPath)
        throw new Error('別表記の検索項目URLが不正です');
      const text = a.textContent.trim();
      if (!a.children.length) {
        if (
          !isKanjiGrapheme(text) ||
          !dictionary.entries[text]?.some((c) => c.path === parentPath)
        )
          throw new Error('別表記の検索親字が原本と一致しません');
      } else {
        const image = a.firstElementChild,
          key = glyphImageKey(image?.getAttribute('src'));
        if (
          a.children.length !== 1 ||
          image.tagName !== 'IMG' ||
          text ||
          !key ||
          !dictionary.images?.[key]?.some((c) => c.path === parentPath)
        )
          throw new Error('別表記の検索画像が原本と一致しません');
      }
      targets.push(parentPath);
    }
    if (new Set(targets).size !== targets.length)
      throw new Error('別表記の検索一覧に重複があります');
    return { character, declared, rows: targets.length, targets };
  } finally {
    dom.window.close();
  }
}

export async function loadAliasProbeTargets(
  local,
  dictionary,
  characters = wordAliasProbeCharacters,
) {
  const records = [];
  for (const character of characters) {
    const url = kanjiSearchURL(character),
      stem = hash(url);
    const source = await readJSON(path.join(local, 'survey', `${stem}.json`));
    if (
      !Number.isInteger(source.status) ||
      source.url !== url ||
      source.bodyFile !== `${stem}.html` ||
      !Number.isFinite(Date.parse(source.fetchedAt))
    )
      throw new Error('別表記検索の正常な保存証跡がありません');
    const html = await fs.readFile(
      path.join(local, 'survey', source.bodyFile),
      'utf8',
    );
    if (hash(html) !== source.bodyHash)
      throw new Error('別表記検索の本文ハッシュが一致しません');
    if (source.status !== 200) {
      records.push({
        character,
        state: 'http-error',
        status: source.status,
        source: { url, bodyHash: source.bodyHash, fetchedAt: source.fetchedAt },
      });
      continue;
    }
    records.push({
      ...extractAliasSearch(html, character, dictionary),
      source: { url, bodyHash: source.bodyHash, fetchedAt: source.fetchedAt },
    });
  }
  return {
    records,
    urls: [...new Set(records.flatMap((r) => r.targets ?? []))].map(
      (p) => `https://www.kanjipedia.jp${p}`,
    ),
  };
}
