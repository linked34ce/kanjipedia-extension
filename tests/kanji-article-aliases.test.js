import test from 'node:test';
import assert from 'node:assert/strict';
import { extractArticleAliases } from '../collector/kanji-article-aliases.js';

const dictionary = {
  entries: { 俱: [{ path: '/kanji/0001663800' }] },
  images: { 'nw_0006.png': [{ path: '/kanji/0002189900' }] },
};
const fixture = (head, variant, label = '異体字') =>
  `<div id="kanjiLeftSection"><div><p id="kanjiOyaji">${head}</p></div><ul class="kanjiType"><li><div><ul><li><img alt="${label}"></li></ul><div class="kanjiSubArea"><p class="subKanji">${variant}</p></div></div></li></ul></div>`;

test('記事の異体字欄と親字を検査し、本文での言及を別表記に加えない', () => {
  const parsed = extractArticleAliases(
    fixture('俱', '倶') + '<p>別の文字は國</p>',
    '/kanji/0001663800',
    dictionary,
  );
  assert.deepEqual(parsed, {
    relations: [{ character: '倶', parentPath: '/kanji/0001663800' }],
    pending: [],
  });
  assert.throws(
    () =>
      extractArticleAliases(
        fixture('倶', '俱'),
        '/kanji/0001663800',
        dictionary,
      ),
    /原本/,
  );
  assert.throws(
    () =>
      extractArticleAliases('<p>エラー</p>', '/kanji/0001663800', dictionary),
    /親字見出し/,
  );
});

test('画像親字の異体字を文字として確認し、画像自体から文字コードを作らない', () => {
  const parsed = extractArticleAliases(
    fixture('<img src="/common/images/kanji/180/nw_0006.png">', '肓'),
    '/kanji/0002189900',
    dictionary,
  );
  assert.equal(parsed.relations[0].character, '肓');
  const image = extractArticleAliases(
    fixture('俱', '<img src="/common/images/kanji/120/pr_5036.png">'),
    '/kanji/0001663800',
    dictionary,
  );
  assert.equal(image.relations.length, 0);
  assert.equal(image.pending.length, 1);
  assert.throws(
    () =>
      extractArticleAliases(
        fixture('<img src="/common/images/kanji/180/nw_9999.png">', '肓'),
        '/kanji/0002189900',
        dictionary,
      ),
    /画像親字/,
  );
});

test('未確認の欄・複数字・入れ子を保留し、IVSがある表記はそのまま保持する', () => {
  for (const [value, label] of [
    ['俱俱', '異体字'],
    ['<ruby>倶</ruby>', '異体字'],
    ['倶', '別種'],
  ]) {
    const parsed = extractArticleAliases(
      fixture('俱', value, label),
      '/kanji/0001663800',
      dictionary,
    );
    assert.equal(parsed.relations.length, 0);
    assert.equal(parsed.pending.length, 1);
  }
  assert.equal(
    extractArticleAliases(fixture('俱', '倶󠄀'), '/kanji/0001663800', dictionary)
      .relations[0].character,
    '倶󠄀',
  );
});

test('旧字欄の単一画像は実URLで採用し、画像から文字コードを作らない', () => {
  const source = '/common/images/kanji/60/pr_6770.png';
  const parsed = extractArticleAliases(
    fixture('俱', `<img src="${source}">`, '旧字'),
    '/kanji/0001663800',
    dictionary,
  );
  assert.deepEqual(parsed.relations, [
    { image: source, parentPath: '/kanji/0001663800' },
  ]);
  assert.equal(parsed.relations[0].character, undefined);
  assert.equal(parsed.pending[0].reason, '画像表記の文字コードは未確定');
  for (const value of [
    `<img src="${source}" srcset="${source} 1x">`,
    `<img src="${source}">倶`,
    `<span><img src="${source}"></span>`,
    `<img src="https://evil.test${source}">`,
  ])
    assert.equal(
      extractArticleAliases(
        fixture('俱', value),
        '/kanji/0001663800',
        dictionary,
      ).relations.length,
      0,
    );
});
