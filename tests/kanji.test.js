import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  safeKanjiPath,
  chooseKanjiCandidate,
  stableKanjiDictionary,
} from '../shared/kanji.js';
import { validateDictionary } from '../scripts/dictionary.js';
import { linkKotobaDocument } from '../extension/kotoba-source.js';

const dictionary = {
  schemaVersion: 1,
  entries: {
    螺: [{ path: '/kanji/0007015300' }],
    旋: [{ path: '/kanji/0004072600' }],
    '𠮷': [{ path: '/kanji/0000000001' }],
    﨑: [{ path: '/kanji/0000000002' }],
    崎: [{ path: '/kanji/0000000003' }],
    '葛󠄀': [{ path: '/kanji/0000000004' }],
    葛: [{ path: '/kanji/0000000005' }],
    龍: [{ path: '/kanji/0000000006' }],
    白: [{ path: '/kanji/0000000007' }, { path: '/kanji/0000000008' }],
  },
};

test('漢字URLは10桁の同一オリジンのみを受け付け、言葉URLとは分離する', () => {
  assert.equal(
    safeKanjiPath('https://www.kanjipedia.jp/kanji/0007015300'),
    '/kanji/0007015300',
  );

  for (const value of [
    '/kotoba/0007015300',
    '/kanji/00070153000',
    '/kanji/000701530',
    '/kanji/0007015300?q=1',
    '/kanji/0007015300?',
    '/kanji/0007015300#',
    '/kanji/0007015300\n',
    '//evil.test/kanji/0007015300',
    'https://a@www.kanjipedia.jp/kanji/0007015300',
    'http://www.kanjipedia.jp/kanji/0007015300',
    '/kanji/a/../0007015300',
    null,
  ])
    assert.equal(safeKanjiPath(value), null, String(value));
});

test('漢字対応表は重複を統合して安定生成し、曖昧な文字とURLの矛盾を区別する', () => {
  const records = [
    { character: '螺', path: '/kanji/0007015300' },
    { character: '旋', path: '/kanji/0004072600' },
    { character: '螺', path: '/kanji/0007015300' },
  ];
  const expected = {
    schemaVersion: 1,
    entries: {
      旋: [{ path: '/kanji/0004072600' }],
      螺: [{ path: '/kanji/0007015300' }],
    },
  };

  assert.deepEqual(stableKanjiDictionary(records), expected);
  assert.equal(
    JSON.stringify(stableKanjiDictionary(records.toReversed())),
    JSON.stringify(expected),
  );
  assert.equal(chooseKanjiCandidate(dictionary, '白'), null);
  assert.equal(chooseKanjiCandidate(dictionary, '未'), null);
  assert.equal(chooseKanjiCandidate(dictionary, '__proto__'), null);
  assert.throws(
    () =>
      stableKanjiDictionary([
        ...records,
        { character: '旋', path: '/kanji/0007015300' },
      ]),
    /異なる文字/,
  );
});

test('漢字用スキーマは書記素と候補の型・URLを検証する', async () => {
  await validateDictionary(dictionary, { kanji: true });

  for (const [character, candidates] of [
    ['螺旋', [{ path: '/kanji/0007015300' }]],
    ['あ', [{ path: '/kanji/0007015300' }]],
    ['々', [{ path: '/kanji/0007015300' }]],
    ['螺\n', [{ path: '/kanji/0007015300' }]],
    ['\uFAFF', [{ path: '/kanji/0007015300' }]],
    ['螺', []],
    ['螺', [{ path: '/kotoba/0007015300' }]],
    ['螺', [{ path: '/kanji/0007015300', reading: 'ラ' }]],
    ['螺', [{ path: '/kanji/00070153000' }]],
    ['螺', [{ path: '/kanji/0007015300\n' }]],
  ])
    await assert.rejects(
      validateDictionary(
        { schemaVersion: 1, entries: { [character]: candidates } },
        { kanji: true },
      ),
      /schema|書記素/,
    );

  await assert.rejects(
    validateDictionary(
      {
        schemaVersion: 1,
        entries: {
          螺: [{ path: '/kanji/0007015300' }],
          旋: [{ path: '/kanji/0007015300' }],
        },
      },
      { kanji: true },
    ),
    /異なる文字/,
  );
});

function page(t, markup, url = 'https://www.kanjipedia.jp/kotoba/0007016000') {
  const dom = new JSDOM(
    `<h3>螺旋</h3><div id="kotobaArea"><p id="heading">${markup}</p><p class="kotobaYomi">ラセン</p></div><section id="other">螺旋</section>`,
    { url },
  );

  t.after(() => dom.window.close());

  return dom.window.document;
}

test('大見出しの各漢字だけをリンクし、注記・送り仮名・画像・既存要素とイベントを保つ', (t) => {
  const document = page(
    t,
    '<sup>▲</sup>〈螺旋〉・螺に旋る <sup>△</sup><img alt="螺" src="gaiji.png"><a href="/existing">旋</a>白未々',
  );
  const heading = document.getElementById('heading');
  const before = heading.textContent;
  const image = heading.querySelector('img');
  const existing = heading.querySelector('a');
  let clicks = 0;

  existing.addEventListener('click', (event) => {
    event.preventDefault();
    clicks++;
  });

  assert.equal(linkKotobaDocument(document, dictionary), 4);
  assert.deepEqual(
    [...heading.querySelectorAll('a[data-kanjipedia-kanji]')].map((a) => [
      a.textContent,
      a.getAttribute('href'),
    ]),
    [
      ['螺', 'https://www.kanjipedia.jp/kanji/0007015300'],
      ['旋', 'https://www.kanjipedia.jp/kanji/0004072600'],
      ['螺', 'https://www.kanjipedia.jp/kanji/0007015300'],
      ['旋', 'https://www.kanjipedia.jp/kanji/0004072600'],
    ],
  );
  assert.equal(heading.textContent, before);
  assert.equal(heading.querySelector('img'), image);
  assert.equal(heading.querySelector('a[href="/existing"]'), existing);
  existing.click();
  assert.equal(clicks, 1);
  assert.equal(document.querySelector('h3').innerHTML, '螺旋');
  assert.equal(document.querySelector('.kotobaYomi').innerHTML, 'ラセン');
  assert.equal(document.getElementById('other').innerHTML, '螺旋');
  assert.equal(linkKotobaDocument(document, dictionary), 0);
  assert.equal(heading.querySelectorAll('a a').length, 0);
});

test('補助平面・互換漢字・旧字体・IVSを完全一致で扱い、通常字から流用しない', (t) => {
  const document = page(t, '𠮷﨑崎葛󠄀葛葛󠄁龍竜螺\uFE00');
  const before = document.getElementById('heading').textContent;

  linkKotobaDocument(document, dictionary);
  assert.deepEqual(
    [...document.querySelectorAll('a')].map((a) => [
      a.textContent,
      new URL(a.href).pathname,
    ]),
    [
      ['𠮷', '/kanji/0000000001'],
      ['﨑', '/kanji/0000000002'],
      ['崎', '/kanji/0000000003'],
      ['葛󠄀', '/kanji/0000000004'],
      ['葛', '/kanji/0000000005'],
      ['龍', '/kanji/0000000006'],
    ],
  );
  assert.equal(document.getElementById('heading').textContent, before);
});

test('別テキストノードのIVSとサロゲートペアから基底字を切り離さない', (t) => {
  const document = page(t, '');
  const heading = document.getElementById('heading');

  for (const text of ['葛', '\u{E0100}', '\uD842', '\uDFB7', '螺', '旋'])
    heading.append(document.createTextNode(text));

  assert.equal(linkKotobaDocument(document, dictionary), 2);
  assert.equal(heading.textContent, '葛󠄀𠮷螺旋');
  assert.deepEqual(
    [...heading.querySelectorAll('a')].map((a) => a.textContent),
    ['螺', '旋'],
  );
});

test('未知の入れ子・複数見出し・対象外URLはDOMを変更しない', (t) => {
  for (const markup of [
    '螺<ruby>旋<rt>せん</rt></ruby>',
    '<span>螺</span>旋',
    '<sup>螺</sup>旋',
  ]) {
    const document = page(t, markup);
    const before = document.body.innerHTML;

    assert.equal(linkKotobaDocument(document, dictionary), 0);
    assert.equal(document.body.innerHTML, before);
  }

  for (const url of [
    'https://evil.test/kotoba/0007016000',
    'https://www.kanjipedia.jp/kanji/0007015300',
    'https://www.kanjipedia.jp/kotoba/000701600000',
    'https://www.kanjipedia.jp/kotoba/0007016000?q=1',
  ])
    assert.equal(linkKotobaDocument(page(t, '螺旋', url), dictionary), 0);

  const comments = page(t, '螺<!-- 保持する注釈 -->旋');

  assert.equal(linkKotobaDocument(comments, dictionary), 2);
  assert.equal(comments.getElementById('heading').textContent, '螺旋');

  const document = page(t, '螺旋');

  document.getElementById('kotobaArea').append(document.createElement('p'));
  assert.equal(linkKotobaDocument(document, dictionary), 0);
  document.getElementById('kotobaArea').remove();
  assert.equal(linkKotobaDocument(document, dictionary), 0);
  assert.equal(
    linkKotobaDocument(
      page(t, '螺旋', 'https://www.kanjipedia.jp/kotoba/00007484700'),
      dictionary,
    ),
    2,
  );
});
