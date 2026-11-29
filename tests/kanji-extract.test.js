import test from 'node:test';
import assert from 'node:assert/strict';
import {
  kanjiReadingURL,
  kanjiReadingPage,
  extractKanjiReading,
} from '../collector/kanji-extract.js';
import { kanjiRow, kanjiSearchFixture } from './fixtures/kanji-search.js';

test('漢字の読み検索は言葉検索と条件を混同せず、省略ページを1として扱う', () => {
  assert.equal(
    kanjiReadingURL('あ'),
    'https://www.kanjipedia.jp/search?k=%E3%81%82&ky=1&sk=leftHand',
  );
  assert.equal(kanjiReadingPage('/search?k=あ&ky=1&sk=leftHand', 'あ'), 1);
  assert.equal(
    kanjiReadingPage('/search?k=あ&ky=1&sk=leftHand&page=2', 'あ'),
    2,
  );
  assert.throws(() => kanjiReadingURL('あ\n'), /読み接頭辞/);

  for (const value of [
    '/search?k=あ&wy=1&sk=leftHand',
    '/search?k=あ&ky=1&sk=perfect',
    '/search?k=い&ky=1&sk=leftHand',
    '/search?k=あ&ky=1&sk=leftHand&page=0',
    '/search?k=あ&ky=1&sk=leftHand&page=01',
    '/search?k=あ&ky=1&sk=leftHand&ky=1',
    'https://evil.test/search?k=あ&ky=1&sk=leftHand',
    '/search?k=あ&ky=1&sk=leftHand#x',
    '/search?k=あ&ky=1&sk=leftHand#',
    '/search?k=あ&ky=1&sk=leftHand&page=2%0A',
  ])
    assert.throws(() => kanjiReadingPage(value, 'あ'), /ページ条件/, value);
});

test('漢字一覧の文字・URL・元表示を抽出し、画像と未知の構造は推測せず保留する', () => {
  const parsed = extractKanjiReading(
    kanjiSearchFixture({
      total: 4,
      rows:
        kanjiRow('亜') +
        kanjiRow('𠮷', '0000000001') +
        kanjiRow('<img alt="螺">', '0000000002') +
        kanjiRow('<span>旋</span>', '0000000003'),
    }),
    { prefix: 'あ', page: 1, bodyHash: '確認用のハッシュ' },
  );

  assert.deepEqual(
    parsed.records.map(({ character, path, rawDisplay }) => ({
      character,
      path,
      rawDisplay,
    })),
    [
      { character: '亜', path: '/kanji/0000000500', rawDisplay: '亜' },
      { character: '𠮷', path: '/kanji/0000000001', rawDisplay: '𠮷' },
    ],
  );
  assert.deepEqual(
    parsed.diagnostics.map(({ path, diagnostic }) => [path, diagnostic]),
    [
      ['/kanji/0000000002', 'image-glyph'],
      ['/kanji/0000000003', 'unknown-glyph-markup'],
    ],
  );
  assert.equal(parsed.rowCount, 4);
  assert.equal(parsed.records[0].source.bodyHash, '確認用のハッシュ');
});

test('条件・件数・0件メッセージの整合した正常応答だけを0件として扱う', () => {
  const html = kanjiSearchFixture({ prefix: 'ゔ', total: 0 });
  const parsed = extractKanjiReading(html, { prefix: 'ゔ', page: 1 });

  assert.deepEqual(
    [
      parsed.total,
      parsed.lastPage,
      parsed.rowCount,
      parsed.records,
      parsed.diagnostics,
    ],
    [0, 1, 0, [], []],
  );
  assert.throws(
    () =>
      extractKanjiReading(html.replace('searchHit0', 'unknown'), {
        prefix: 'ゔ',
        page: 1,
      }),
    /0件構造/,
  );
  assert.throws(
    () => extractKanjiReading(html, { prefix: 'ゔ', page: 2 }),
    /0件構造/,
  );
});

for (const [label, html, reason] of [
  ['空本文', '', /空本文/],
  [
    '検索条件違い',
    kanjiSearchFixture().replace('漢字のよみ', '言葉のよみ'),
    /検索条件/,
  ],
  [
    '件数欠落',
    kanjiSearchFixture().replace('resultCount', 'unknown'),
    /件数表示/,
  ],
  [
    '重複URL',
    kanjiSearchFixture({ total: 2, rows: kanjiRow() + kanjiRow() }),
    /URLが重複/,
  ],
  [
    '危険URL',
    kanjiSearchFixture().replace(
      '/kanji/0000000500',
      'https://evil.test/kanji/0000000500',
    ),
    /項目URL/,
  ],
  [
    'ページ条件違い',
    kanjiSearchFixture().replace('ky=1', 'wy=1'),
    /ページ条件/,
  ],
  [
    '現在ページ違い',
    kanjiSearchFixture().replace('<a>1</a>', '<a>2</a>'),
    /現在ページ/,
  ],
  [
    '最終ページの根拠欠落',
    kanjiSearchFixture({ total: 3, last: 2 }).replace(
      'rel="last"',
      'rel="next"',
    ),
    /最終ページ/,
  ],
])
  test(`漢字検索の${label}で抽出を止める`, () => {
    assert.throws(
      () => extractKanjiReading(html, { prefix: 'あ', page: 1 }),
      reason,
    );
  });

test('表示件数より多い行も数え、ページ数は表示件数ではなくページャーで決める', () => {
  const parsed = extractKanjiReading(
    kanjiSearchFixture({
      total: 1,
      last: 2,
      rows: kanjiRow() + kanjiRow('阿', '0000002900'),
    }),
    { prefix: 'あ', page: 1 },
  );

  assert.equal(parsed.total, 1);
  assert.equal(parsed.rowCount, 2);
  assert.equal(parsed.lastPage, 2);

  const single = extractKanjiReading(
    kanjiSearchFixture({ total: 999 }).replace(
      /<div class="pagerSection">.*<\/div>/s,
      '',
    ),
    { prefix: 'あ', page: 1 },
  );

  assert.equal(single.lastPage, 1);
  assert.equal(single.rowCount, 1);
});

test('表示0件でも一覧があれば実際の行を数え、正常な0件メッセージと区別する', () => {
  const parsed = extractKanjiReading(
    kanjiSearchFixture().replace('漢字一字：1件', '漢字一字：0件'),
    { prefix: 'あ', page: 1 },
  );

  assert.equal(parsed.total, 0);
  assert.equal(parsed.rowCount, 1);
  assert.equal(parsed.records[0].path, '/kanji/0000000500');
});
