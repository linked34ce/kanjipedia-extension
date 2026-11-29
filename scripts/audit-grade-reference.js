import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { isKanjiGrapheme } from '../shared/kanji.js';
import { JSDOM } from 'jsdom';
import { hash, readJSON, writeJSON } from '../collector/store.js';
import { loadDictionary, root } from './dictionary.js';

const referenceURL =
  'https://www.kanken.or.jp/kanken/outline/data/outline_degree_national_list20200217.pdf';
const groups = [
  ['10', [2], 80],
  ['9', [3], 240],
  ['8', [4], 440],
  ['7', [5], 642],
  ['6', [6], 835],
  ['5', [7], 1026],
  ['4', [8, 9], 1339],
  ['3', [10, 11], 1623],
  ['準2', [12, 13], 1951],
  ['2', [14, 15], 2136],
];

export function confirmGradeVariant(html, parent, variant) {
  const dom = new JSDOM(html);
  try {
    const d = dom.window.document;
    const headings = d.querySelectorAll('#kanjiOyaji');
    if (
      headings.length !== 1 ||
      headings[0].children.length ||
      headings[0].textContent.trim() !== parent
    )
      throw new Error('異体字の親字見出しが一致しません');
    const matches = [...d.querySelectorAll('.kanjiType > li')].filter(
      (item) => {
        const words = item.querySelectorAll('.kanjiSubArea > p.subKanji');
        return (
          words.length === 1 &&
          !words[0].children.length &&
          words[0].textContent.trim() === variant &&
          item.querySelectorAll('ul img[alt="異体字"]').length === 1
        );
      },
    );
    if (matches.length !== 1)
      throw new Error('配当漢字の異体字関係を確認できません');
    return true;
  } finally {
    dom.window.close();
  }
}

// 検証した2020年版の表領域だけを抽出し、各級の累計を独立した公式値と照合する。
export function extractGradeCharacters(pages) {
  if (
    pages.length !== 15 ||
    !pages[0].items.some((i) => i.str.includes('２０２０年２月発表'))
  )
    throw new Error('配当漢字表の版・ページ数が一致しません');
  const characters = new Set(),
    counts = [];
  for (const [grade, numbers, expected] of groups) {
    for (const number of numbers) {
      const page = pages[number - 1];
      if (page.page !== number)
        throw new Error('配当漢字表のページ順が不正です');
      for (const item of page.items)
        if (
          item.height > 19.9 &&
          item.height < 24.1 &&
          item.x < 500 &&
          item.y > 0 &&
          item.y < 720 &&
          isKanjiGrapheme(item.str)
        )
          characters.add(item.str);
    }
    if (characters.size !== expected)
      throw new Error(
        `配当漢字表の${grade}級の累計が一致しません: ${characters.size}/${expected}`,
      );
    counts.push({ grade, cumulative: characters.size, pages: numbers });
  }
  return { characters: [...characters].sort(), counts };
}

export async function auditGradeReference({
  local = path.join(root, '.local'),
  dictionaryInput = path.join(root, 'data/kanji/published/dictionary.json'),
  dictionaryData,
} = {}) {
  const meta = await readJSON(
    path.join(local, 'survey', `${hash(referenceURL)}.json`),
  );
  if (
    meta.url !== referenceURL ||
    meta.status !== 200 ||
    meta.bodyEncoding !== 'base64' ||
    meta.bodyFile !== `${hash(referenceURL)}.base64`
  )
    throw new Error('配当漢字PDFの保存証跡が不正です');
  const encoded = await fs.readFile(
    path.join(local, 'survey', meta.bodyFile),
    'utf8',
  );
  if (hash(encoded) !== meta.bodyHash)
    throw new Error('配当漢字PDFの証跡ハッシュが一致しません');
  const bytes = Buffer.from(encoded, 'base64');
  if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-')))
    throw new Error('配当漢字資料がPDFではありません');
  const pdfjsRoot = path.join(root, '.local/tools/pdf/node_modules/pdfjs-dist');
  const { getDocument } = await import(
    pathToFileURL(path.join(pdfjsRoot, 'legacy/build/pdf.mjs')).href
  );
  const loading = getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: pdfjsRoot + '/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: pdfjsRoot + '/standard_fonts/',
    useSystemFonts: true,
    // CMapをネットワークから取得せず、固定した検証依存環境に同梱されたものを使う。
  });
  const pdf = await loading.promise;
  const pages = [];
  try {
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number),
        text = await page.getTextContent();
      pages.push({
        page: number,
        items: text.items.map((i) => ({
          str: i.str,
          x: i.transform[4],
          y: i.transform[5],
          height: i.height,
        })),
      });
    }
  } finally {
    await loading.destroy();
  }
  const extracted = extractGradeCharacters(pages);
  const { dictionary, body } =
    dictionaryData ??
    (await loadDictionary(dictionaryInput, {
      kanji: true,
    }));
  const equivalents = [];
  for (const [character, parent, id] of [
    ['叱', '𠮟', '0002920800'],
    ['填', '塡', '0005071500'],
    ['頬', '頰', '0006464900'],
    ['剥', '剝', '0005630600'],
  ]) {
    const url = `https://www.kanjipedia.jp/kanji/${id}`,
      articlePath = `/kanji/${id}`;
    if (!dictionary.entries[parent]?.some((c) => c.path === articlePath))
      throw new Error('異体字の親字URLが原本と一致しません');
    const evidence = await readJSON(
      path.join(local, 'survey', `${hash(url)}.json`),
    );
    if (
      evidence.url !== url ||
      evidence.status !== 200 ||
      evidence.bodyFile !== `${hash(url)}.html`
    )
      throw new Error('異体字の正常な保存記事がありません');
    const html = await fs.readFile(
      path.join(local, 'survey', evidence.bodyFile),
      'utf8',
    );
    if (hash(html) !== evidence.bodyHash)
      throw new Error('異体字記事の証跡ハッシュが一致しません');
    confirmGradeVariant(html, parent, character);
    equivalents.push({
      character,
      parentCharacter: parent,
      path: articlePath,
      sourceURL: url,
      bodyHash: evidence.bodyHash,
    });
  }
  const report = {
    schemaVersion: 1,
    source: {
      url: referenceURL,
      edition: '2020年2月発表・2020年度新配当対応・10～2級',
      fetchedAt: meta.fetchedAt,
      bodyHash: hash(bytes),
    },
    dictionarySha256: hash(body),
    referenceCharacters: extracted.characters.length,
    counts: extracted.counts,
    matched: extracted.characters.filter((c) =>
      Object.hasOwn(dictionary.entries, c),
    ),
    missing: extracted.characters.filter(
      (c) => !Object.hasOwn(dictionary.entries, c),
    ),
    equivalents,
    unresolved: extracted.characters.filter(
      (c) =>
        !Object.hasOwn(dictionary.entries, c) &&
        !equivalents.some((e) => e.character === c),
    ),
    outsideScope: [
      '1級・準1級の配当一覧',
      'PDF内の同一文字コードに対するフォント字形差の自動同一視',
    ],
    characters: extracted.characters,
  };
  await writeJSON(
    path.join(local, 'kanji-audits', 'grade-reference-2020.json'),
    report,
  );
  return report;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const report = await auditGradeReference();
    console.log(
      JSON.stringify(
        {
          source: report.source,
          referenceCharacters: report.referenceCharacters,
          matched: report.matched.length,
          missing: report.missing,
          equivalents: report.equivalents,
          unresolved: report.unresolved,
          counts: report.counts,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
