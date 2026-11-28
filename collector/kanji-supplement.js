import { promises as fs } from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { isKanjiGrapheme } from '../shared/kanji.js';
import { hash, readJSON, writeJSON } from './store.js';

const categories = {
  kyu01: '漢検１級の配当漢字一覧',
  kyu01j: '漢検準１級の配当漢字一覧',
  kyu0101j: '漢検１級 / 準１級の配当漢字一覧',
};

export function extractSupplementList(html, category) {
  if (!Object.hasOwn(categories, category))
    throw new Error('配当補助一覧の種別が不正です');
  const dom = new JSDOM(html);
  try {
    const d = dom.window.document,
      headings = d.querySelectorAll('h1'),
      counts = d.querySelectorAll('#kanji_list_count');
    const expected = Number(counts[0]?.getAttribute('data-total'));
    if (
      headings.length !== 1 ||
      !headings[0].textContent.startsWith(categories[category]) ||
      counts.length !== 1 ||
      !Number.isSafeInteger(expected) ||
      expected < 1 ||
      expected > 10000 ||
      counts[0].textContent.trim() !== String(expected)
    )
      throw new Error('配当補助一覧の見出し・件数が不正です');
    const rows = [...d.querySelectorAll('.kanji_bushu_list')];
    if (rows.length !== expected)
      throw new Error('配当補助一覧の項目数が表示と一致しません');
    const records = rows.map((row) => {
      const anchors = row.querySelectorAll(':scope > a[href]'),
        a = anchors[0];
      const glyphs = a?.querySelectorAll('p.big'),
        glyph = glyphs?.[0];
      const url = new URL(
        a?.getAttribute('href') ?? '',
        'https://kanji.jitenon.jp',
      );
      if (
        anchors.length !== 1 ||
        glyphs.length !== 1 ||
        url.origin !== 'https://kanji.jitenon.jp' ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !/^\/kanji[a-z]?\/[0-9]+$/.test(url.pathname)
      )
        throw new Error('配当補助一覧の文字リンクが不正です');
      let character = glyph.textContent.trim(),
        representation = 'text';
      if (glyph.children.length) {
        const image = glyph.firstElementChild;
        if (
          glyph.children.length !== 1 ||
          image.tagName !== 'IMG' ||
          character ||
          !/^https:\/\/kanji\.jitenon\.jp\/shotairesize\/[0-9]+\.gif$/.test(
            image.getAttribute('src') ?? '',
          )
        )
          throw new Error('配当補助一覧の画像表記が不正です');
        // 参照サイト自身が提示した文字ラベル。漢字ペディア画像への対応やUnicodeの推定には使わない。
        character = image.getAttribute('alt');
        representation = 'image-alt';
      }
      if (!isKanjiGrapheme(character))
        throw new Error('配当補助一覧の文字を確認できません');
      return { character, sourceURL: url.href, representation };
    });
    if (new Set(records.map((r) => r.sourceURL)).size !== records.length)
      throw new Error('配当補助一覧に項目URLの重複があります');
    return {
      category,
      declared: expected,
      records,
      description: d.querySelector('.kyu_range_note')?.textContent.trim() ?? '',
    };
  } finally {
    dom.window.close();
  }
}

export async function auditSupplementLists({
  local,
  dictionary,
  dictionarySha256,
}) {
  const groups = [];
  for (const category of Object.keys(categories)) {
    const url = `https://kanji.jitenon.jp/cat/${category}`,
      stem = hash(url);
    const meta = await readJSON(path.join(local, 'survey', `${stem}.json`));
    const body = await fs.readFile(
      path.join(local, 'survey', `${stem}.html`),
      'utf8',
    );
    if (
      meta.status !== 200 ||
      meta.url !== url ||
      meta.bodyFile !== `${stem}.html` ||
      meta.bodyHash !== hash(body)
    )
      throw new Error('配当補助一覧の保存証跡が一致しません');
    const parsed = extractSupplementList(body, category);
    const characters = [
      ...new Set(parsed.records.map((r) => r.character)),
    ].sort();
    groups.push({
      ...parsed,
      source: { url, bodyHash: meta.bodyHash, fetchedAt: meta.fetchedAt },
      characters,
      matched: characters.filter((c) => Object.hasOwn(dictionary.entries, c)),
      unmapped: characters.filter((c) => !Object.hasOwn(dictionary.entries, c)),
      ambiguous: characters.filter((c) => dictionary.entries[c]?.length > 1),
    });
  }
  const characters = [...new Set(groups.flatMap((g) => g.characters))].sort();
  const report = {
    schemaVersion: 1,
    basis: 'user-selected-nonofficial-lists',
    dictionarySha256,
    groups,
    characters,
    matched: characters.filter((c) => Object.hasOwn(dictionary.entries, c)),
    unmapped: characters.filter((c) => !Object.hasOwn(dictionary.entries, c)),
    note: '通常文字キーの集合比較。未対応文字を未収集親字の数とは扱わず、画像・別字体・異体字の関係は別途確認する。',
  };
  await writeJSON(
    path.join(local, 'kanji-audits', 'supplement-lists.json'),
    report,
  );
  return report;
}
