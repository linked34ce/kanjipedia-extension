import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  extractStrokeIndex,
  strokeLocation,
  auditSummary,
  auditStrokeIndex,
  resolveOldReferences,
} from '../collector/kanji-audit.js';
import { temporaryDirectory } from './helpers/files.js';
import { atomicWrite, hash, writeJSON } from '../collector/store.js';
import { confirmGradeVariant } from '../scripts/audit-grade-reference.js';
import { publicCoverageAudit } from '../shared/kanji-coverage.js';
import { kanjiManifestDetails } from '../collector/run-adapters.js';
import { extractSupplementList } from '../collector/kanji-supplement.js';
import { Stop } from '../collector/http.js';

test('索引の拒否応答を保持し、通常の再開で追加要求しない', async (t) => {
  const local = await temporaryDirectory(t);
  let requests = 0;
  const gate = {
    used: 0,
    ensureRobots: async () => {},
    get: async () => {
      requests++;
      throw new Stop('Access blocked: HTTP 403');
    },
  };
  const options = { local, id: 'blocked', gate, dictionary: { entries: {} } };
  await assert.rejects(auditStrokeIndex(options), /Access blocked/);
  await assert.rejects(auditStrokeIndex(options), /拒否応答/);
  assert.equal(requests, 1);
});
import {
  referenceTarget,
  verifyReferenceEvidence,
  auditReferenceTargets,
} from '../collector/kanji-reference-targets.js';

test('参照先取得の5xxを保存して停止し、通常の再開では再取得しない', async (t) => {
  const local = await temporaryDirectory(t),
    id = 'references-test';
  const record = {
    kind: 'variant',
    path: '/kanji/other/0006906600',
    character: '予',
  };
  const queue = Array.from({ length: 39 }, (_, i) => ({
    state: 'done',
    parsed: {
      stroke: i + 1,
      page: 1,
      lastPage: 1,
      records: i === 0 ? [record] : [],
    },
  }));
  await writeJSON(path.join(local, 'kanji-audits', id, 'run.json'), { queue });
  let requests = 0;
  const gate = {
    ensureRobots: async () => {},
    get: async (url) => {
      requests++;
      const error = new Error('HTTP 500');
      error.response = {
        url,
        status: 500,
        headers: {},
        body: 'エラー',
        fetchedAt: '2026-11-28T09:00:00Z',
      };
      throw error;
    },
  };
  const options = { local, id, gate, dictionary: { entries: {} } };
  await assert.rejects(auditReferenceTargets(options), /HTTP 500/);
  await assert.rejects(auditReferenceTargets(options), /転送先/);
  assert.equal(requests, 1);
});

test('転送先の対応は保存HTTP証跡にも照合し、本文改変を見逃さない', async (t) => {
  const local = await temporaryDirectory(t),
    body = '転送応答';
  const response = {
    url: 'https://www.kanjipedia.jp/kanji/other/0001876000/',
    status: 301,
    headers: { location: 'http://www.kanjipedia.jp/kanji/0001875800' },
    fetchedAt: '2026-11-28T09:00:00Z',
    bodyHash: hash(body),
  };
  const stem = `123-${hash(response.url).slice(0, 16)}`;
  await atomicWrite(path.join(local, 'http', stem + '.html'), body);
  await writeJSON(path.join(local, 'http', stem + '.json'), response);
  assert.equal(await verifyReferenceEvidence(local, response), true);
  await atomicWrite(path.join(local, 'http', stem + '.html'), body + '改変');
  await assert.rejects(verifyReferenceEvidence(local, response), /HTTP証跡/);
});

test('参照先のLocationは既知の親字だけへ対応付け、別ホストや未収集URLを採用しない', () => {
  const dictionary = { entries: { 傑: [{ path: '/kanji/0001875800' }] } };
  const response = {
    url: 'https://www.kanjipedia.jp/kanji/other/0001876000/',
    status: 301,
    headers: { location: 'http://www.kanjipedia.jp/kanji/0001875800' },
  };
  assert.equal(referenceTarget(response, dictionary), '/kanji/0001875800');
  for (const location of [
    'https://evil.test/kanji/0001875800',
    'https://user@www.kanjipedia.jp/kanji/0001875800',
    'https://www.kanjipedia.jp/kanji/0000000001',
    'https://www.kanjipedia.jp/kanji/0001875800?x=1',
  ])
    assert.throws(
      () => referenceTarget({ ...response, headers: { location } }, dictionary),
      /親字URL/,
    );
  assert.throws(
    () => referenceTarget({ ...response, status: 200 }, dictionary),
    /転送先/,
  );
});

test('利用者指定一覧は全行と画像の明示ラベルを検証し、参照元の文字として区別する', () => {
  const html =
    '<h1>漢検１級の配当漢字一覧<span id="kanji_list_count" data-total="2">2</span></h1><div class="kanji_bushu_list"><a href="https://kanji.jitenon.jp/kanjig/3058"><div><p class="big">乂</p></div></a></div><div class="kanji_bushu_list"><a href="https://kanji.jitenon.jp/kanjiy/27711"><div><p class="big"><img src="https://kanji.jitenon.jp/shotairesize/27711.gif" alt="𣶏"></p></div></a></div>';
  const result = extractSupplementList(html, 'kyu01');
  assert.deepEqual(
    result.records.map((r) => [r.character, r.representation]),
    [
      ['乂', 'text'],
      ['𣶏', 'image-alt'],
    ],
  );
  for (const bad of [
    html.replace('data-total="2"', 'data-total="3"'),
    html.replace('alt="𣶏"', 'alt=""'),
    html.replace(
      'https://kanji.jitenon.jp/kanjig/3058',
      'https://evil.test/kanjig/3058',
    ),
    html.replace('<p class="big">乂</p>', '<p class="big"><ruby>乂</ruby></p>'),
  ])
    assert.throws(() => extractSupplementList(bad, 'kyu01'), /配当補助一覧/);
});

test('検証要約は本文を公開せず、辞書変更後に過去の網羅性判定を流用しない', () => {
  const dictionary = {
    schemaVersion: 1,
    entries: { 一: [{ path: '/kanji/0000209400' }] },
  };
  const sha = hash(`${JSON.stringify(dictionary, null, 2)}\n`);
  const audit = {
    dictionarySha256: sha,
    checkedAt: '2026-11-28T09:00:00Z',
    checks: [
      {
        scope: 'parent-index',
        status: 'verified',
        source: 'https://www.kanjipedia.jp/sakuin/soukakusu/1',
        referenceItems: 1,
        matchedItems: 1,
        unresolvedItems: 0,
        body: '非公開',
      },
    ],
    missing: ['異体字の照合'],
    body: '非公開',
  };
  const sanitized = publicCoverageAudit(audit, sha);
  assert.equal(sanitized.body, undefined);
  assert.equal(sanitized.checks[0].body, undefined);
  for (const patch of [
    { status: 'verified', matchedItems: 0 },
    { source: 'https://evil.test/' },
    { unresolvedItems: -1 },
  ])
    assert.throws(
      () =>
        publicCoverageAudit(
          { ...audit, checks: [{ ...audit.checks[0], ...patch }] },
          sha,
        ),
      /網羅性/,
    );
  assert.throws(() => publicCoverageAudit(audit, 'b'.repeat(64)), /ハッシュ/);
  const run = { kind: 'kanji', queue: [], full: true, coverageAudit: audit },
    report = { prefixes: [] };
  const details = kanjiManifestDetails(run, report, dictionary);
  assert.deepEqual(details.coverage.audit, sanitized);
  assert.deepEqual(details.coverage.missing, ['異体字の照合']);
  const changed = kanjiManifestDetails(run, report, {
    ...dictionary,
    entries: {},
  });
  assert.equal(changed.coverage.audit, undefined);
  assert(changed.coverage.missing.includes('配当漢字一覧の出典・版と集合照合'));

  run.aliases = {
    schemaVersion: 1,
    entries: { 壹: [{ path: '/kanji/0000209400' }] },
  };
  const aliasesSha = hash(`${JSON.stringify(run.aliases, null, 2)}\n`);
  assert.equal(
    kanjiManifestDetails(run, report, dictionary).coverage.audit,
    undefined,
    '原本が同じでも別表記を変更したら古い検証結果を流用しない',
  );
  run.coverageAudit = { ...audit, aliasesSha256: aliasesSha };
  assert.equal(
    kanjiManifestDetails(run, report, dictionary).coverage.audit.aliasesSha256,
    aliasesSha,
  );
  assert.throws(
    () => publicCoverageAudit(run.coverageAudit, sha, 'b'.repeat(64)),
    /ハッシュ/,
  );
});

test('配当表の別字体は記事の異体字欄で確認し、本文での言及だけでは採用しない', () => {
  const html =
    '<p id="kanjiOyaji">𠮟</p><ul class="kanjiType"><li><div><ul><li><img alt="異体字"></li></ul><div class="kanjiSubArea"><p class="subKanji">叱</p></div></div></li></ul>';
  assert.equal(confirmGradeVariant(html, '𠮟', '叱'), true);
  assert.throws(() => confirmGradeVariant(html, '叱', '𠮟'), /見出し/);
  assert.throws(
    () =>
      confirmGradeVariant(
        html.replace('alt="異体字"', 'alt="旧字"'),
        '𠮟',
        '叱',
      ),
    /異体字関係/,
  );
  assert.throws(
    () =>
      confirmGradeVariant(
        '<p id="kanjiOyaji">𠮟</p><p>叱という文字もある</p>',
        '𠮟',
        '叱',
      ),
    /異体字関係/,
  );
});

const url = 'https://www.kanjipedia.jp/sakuin/soukakusu/1';
const fixture = (rows, pager = '') =>
  `<title>一画 | 総画数索引 | 漢字ペディア</title><ul id="soukakusuList"><li><a href="/sakuin/soukakusu/1">一画～九画</a></li></ul><ul id="soukakusuChildList"><li class="current"><a href="/sakuin/soukakusu/1">一画</a></li></ul><dl id="soukakusuResultList"><dt>部首</dt><dd><ul>${rows}</ul></dd></dl>${pager}`;
const row = '<li><a href="/kanji/0000209400/">一</a></li>';

test('総画数索引は親字と旧字を分離し、注記や添字を字の一部にしない', () => {
  const parsed = extractStrokeIndex(
    fixture(
      row +
        '<li><a href="/kanji/other/0003504400/"><sup>▼</sup>剩<sub>剰</sub></a></li>',
    ),
    url,
  );
  assert.deepEqual(parsed.records, [
    { path: '/kanji/0000209400', kind: 'parent', character: '一' },
    {
      path: '/kanji/other/0003504400',
      kind: 'old',
      character: '剩',
      parentDisplay: '剰',
      parentImages: [],
    },
  ]);
  const empty =
    fixture('')
      .replace(
        /<dl[^]*<\/dl>/,
        '<p id="questionBtn"></p><h3>一画</h3><div class="pagerSection"><ul></ul></div><div id="jumpSection"></div>',
      )
      .replace(
        '<ul id="soukakusuList">',
        '<div id="contentsWrapper"><ul id="soukakusuList">',
      ) + '</div>';
  assert.equal(extractStrokeIndex(empty, url).records.length, 0);
  assert.throws(
    () =>
      extractStrokeIndex(
        empty.replace('<ul></ul>', '<ul></ul><p>エラー</p>'),
        url,
      ),
    /構造/,
  );
  assert.throws(() => extractStrokeIndex(fixture(''), url), /項目構造/);
  const old11 = extractStrokeIndex(
    fixture(
      '<li><a href="/kanji/other/00022778001/"><sup>▼</sup><img src="/common/images/kanji/30/pr_7693.png"><sub>皓</sub></a></li>',
    ),
    url,
  );
  assert.equal(old11.records[0].path, '/kanji/other/00022778001');
  assert.throws(
    () =>
      extractStrokeIndex(
        fixture(row.replace('0000209400', '00002094001')),
        url,
      ),
    /漢字リンク/,
  );
  for (const bad of [
    'https://evil.test/sakuin/soukakusu/1',
    '/sakuin/soukakusu/40',
    '/sakuin/soukakusu/1?x=1',
  ])
    assert.throws(() => strokeLocation(bad), /URL/);
  for (const html of [
    '<title>エラー</title>',
    fixture(row + row),
    fixture('<li><a href="https://evil.test/kanji/0000209400/">一</a></li>'),
    fixture('<li><a href="/kanji/other/0003504400/"><sup>▼</sup>剩</a></li>'),
  ])
    assert.throws(() => extractStrokeIndex(html, url), /索引/);
});

test('索引の反復ページを現在ページ表示で拒否し、画像文字を文字コードへ変換しない', () => {
  const html = fixture(
    '<li><a href="/kanji/other/0001876000/"><sup>▼</sup><img src="/common/images/kanji/30/pr_6770.png"><sub>傑</sub></a></li>',
    '<div class="pagerSection"><li class="pageOn current">1</li><a href="/sakuin/soukakusu/1/2" rel="last">最後</a></div>',
  );
  const parsed = extractStrokeIndex(html, url);
  assert.equal(parsed.lastPage, 2);
  assert.equal(parsed.records[0].image, '/common/images/kanji/30/pr_6770.png');
  assert.equal(parsed.records[0].character, undefined);
  assert.throws(() => extractStrokeIndex(html, url + '/2'), /現在ページ/);
});

test('索引と読み検索の差分はURL集合で求め、未取得範囲を完了にしない', () => {
  const summary = auditSummary(
    {
      queue: [
        {
          state: 'done',
          parsed: {
            stroke: 1,
            page: 1,
            records: [
              { kind: 'parent', path: '/kanji/0000209400' },
              { kind: 'parent', path: '/kanji/0000578500' },
              { kind: 'old', path: '/kanji/other/0003504400' },
            ],
          },
        },
      ],
    },
    {
      entries: {
        一: [{ path: '/kanji/0000209400' }],
        別: [{ path: '/kanji/0000000001' }],
      },
    },
  );
  assert.equal(summary.complete, false);
  assert.deepEqual(summary.missingParentURLs, [
    { kind: 'parent', path: '/kanji/0000578500' },
  ]);
  assert.deepEqual(summary.readingOnlyURLs, ['/kanji/0000000001']);
  assert.equal(summary.missingOldURLs.length, 1);
  const queue = Array.from({ length: 39 }, (_, i) => ({
    state: 'done',
    parsed: { stroke: i + 1, page: 1, lastPage: i === 0 ? 2 : 1, records: [] },
  }));
  assert.equal(
    auditSummary({ queue }, { entries: {} }).complete,
    false,
    '全画数があっても途中ページの欠落を見逃さない',
  );
  queue.push({
    state: 'done',
    parsed: { stroke: 1, page: 2, lastPage: 2, records: [] },
  });
  assert.equal(auditSummary({ queue }, { entries: {} }).complete, true);
});

test('旧字は索引の添字で親字へ対応付け、画像名から文字コードを作らず曖昧な芸は保留する', () => {
  const records = [
    { kind: 'parent', character: '国', path: '/kanji/0002320100' },
    { kind: 'parent', character: '芸', path: '/kanji/0000365500' },
    { kind: 'parent', character: '芸', path: '/kanji/0001828800' },
    {
      kind: 'parent',
      image: '/common/images/kanji/30/pr_4FF1.png',
      path: '/kanji/0001748400',
    },
    {
      kind: 'old',
      character: '國',
      path: '/kanji/other/0002320500',
      parentDisplay: '国',
      parentImages: [],
    },
    {
      kind: 'old',
      character: '藝',
      path: '/kanji/other/0001829000',
      parentDisplay: '芸',
      parentImages: [],
    },
    {
      kind: 'old',
      image: '/common/images/kanji/30/pr_unknown.png',
      path: '/kanji/other/0001748401',
      parentDisplay: '',
      parentImages: ['/common/images/kanji/30/pr_4FF1.png'],
    },
  ];
  const result = resolveOldReferences(records);
  assert.deepEqual(
    result.resolved.map((r) => r.parentPath),
    ['/kanji/0002320100', '/kanji/0001748400'],
  );
  assert.equal(result.unresolved[0].character, '藝');
  assert.equal(result.resolved[1].character, undefined);
});

test('保存済み索引を追加要求なしで再利用し、本文改変時は停止する', async (t) => {
  const local = await temporaryDirectory(t);
  const stem = hash(url),
    body = fixture(row);
  await atomicWrite(path.join(local, 'survey', stem + '.html'), body);
  await writeJSON(path.join(local, 'survey', stem + '.json'), {
    url,
    status: 200,
    bodyFile: stem + '.html',
    bodyHash: hash(body),
  });
  const options = {
    local,
    id: 'test',
    dictionary: { entries: {} },
    gate: { ensureRobots: () => assert.fail('保存済み索引では要求しない') },
  };
  const result = await auditStrokeIndex(options);
  assert.equal(result.parentURLs, 1);
  await atomicWrite(path.join(local, 'survey', stem + '.html'), body + '改変');
  await assert.rejects(auditStrokeIndex(options), /保存証跡/);
});
