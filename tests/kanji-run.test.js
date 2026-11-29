import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { temporaryDirectory } from './helpers/files.js';
import {
  createRun,
  processRun,
  reportRun,
  exportRun,
  excludeKanjiTail,
} from '../collector/run.js';
import { HttpGate } from '../collector/http.js';
import { readJSON, writeJSON, hash } from '../collector/store.js';
import { kanjiRow, kanjiSearchFixture } from './fixtures/kanji-search.js';

const plan = (prefixes = ['あ']) =>
  prefixes.map((prefix) => ({ prefix, status: 'target' }));
const runFor = (prefixes) => createRun(plan(prefixes), { kind: 'kanji' });

test('未定義の収集種別をプロトタイプの名前でも受け付けない', () => {
  assert.throws(
    () => createRun(plan(), { kind: '__proto__' }),
    /不明な収集種別/,
  );
});

function fakeGate(bodies, state = {}) {
  let now = Date.parse('2026-11-18T00:00:00Z');
  const requests = [];
  const gate = new HttpGate({
    state,
    now: () => now,
    random: () => 0,
    sleep: async (ms) => {
      now += ms;
    },
    save: async () => {},
    request: async (url) => {
      requests.push(url);
      if (url.endsWith('/robots.txt'))
        return new Response('User-agent:*\nDisallow:');

      assert.equal(new URL(url).searchParams.get('ky'), '1');
      assert.equal(new URL(url).searchParams.has('wy'), false);
      assert.ok(bodies.length, `予定外の要求: ${url}`);

      const body = bodies.shift();

      return body instanceof Response ? body : new Response(body);
    },
  });

  return { gate, requests };
}

async function repeatedTail(t) {
  const directory = await temporaryDirectory(t);
  const run = runFor();
  const first = kanjiSearchFixture({
    total: 4,
    last: 3,
    rows: kanjiRow() + kanjiRow('阿', '0000002900'),
  });
  const second = kanjiSearchFixture({
    total: 4,
    last: 3,
    page: 2,
    rows: kanjiRow('亞', '0000000100'),
  });
  const { gate, requests } = fakeGate([first, second, first]);

  await assert.rejects(processRun(run, directory, gate), /現在ページ/);

  return { directory, run, requests };
}

test('利用者が確認した先頭反復の末尾を除外し、重複を加えず完了・再解析・出力できる', async (t) => {
  const { directory, run, requests } = await repeatedTail(t);
  const before = await exportRun(run, path.join(directory, 'out'), {
    partial: true,
  });
  const source = await fs.readFile(
    path.join(before.directory, 'dictionary.json'),
  );
  const originalError = run.queue[2].error;
  const report = await excludeKanjiTail(run, directory, {
    prefix: 'あ',
    page: 3,
    reason: '利用者が範囲外の末尾で先頭反復を確認',
  });

  assert.equal(report.complete, true);
  assert.equal(report.prefixes[0].actualTotal, 3);
  assert.equal(report.prefixes[0].countDifference, -1);
  assert.deepEqual(report.prefixes[0].missingPages, []);
  assert.deepEqual(report.prefixes[0].failedPages, []);
  assert.equal(report.prefixes[0].excludedPages[0].page, 3);
  assert.equal(report.prefixes[0].excludedPages[0].confirmedBy, 'user');
  assert.equal(run.queue[2].error, originalError);
  assert.equal(run.queue[2].parsed, undefined);
  assert.equal(requests.length, 4);
  assert.equal(
    (await processRun(run, directory, null, { reparse: true })).complete,
    true,
  );
  const after = await exportRun(run, path.join(directory, 'out'));

  assert.deepEqual(
    await fs.readFile(path.join(after.directory, 'dictionary.json')),
    source,
  );
  assert.equal(
    (await readJSON(path.join(directory, 'out/current.json'))).sha256,
    after.sha256,
  );
});

test('除外は確認理由と末尾の全先行ページを必要とし、不正な除外で完了扱いしない', async (t) => {
  const { directory, run } = await repeatedTail(t);

  for (const change of [
    (copy) => {
      copy.queue[1].parsed.rowCount = 100;
    },
    (copy) => {
      copy.queue[1].state = 'pending';
    },
    (copy) => {
      copy.queue[2].bodyHash = 'a'.repeat(64);
    },
    (copy) => {
      copy.queue[0].parsed.lastPage = 4;
    },
  ]) {
    const copy = structuredClone(run);
    change(copy);
    await assert.rejects(
      excludeKanjiTail(copy, directory, {
        prefix: 'あ',
        page: 3,
        reason: '確認済み',
      }),
      /除外記録/,
    );
    assert.equal(reportRun(copy).complete, false);
    assert.equal(copy.queue[2].state, 'failed');
  }
  await assert.rejects(
    excludeKanjiTail(run, directory, { prefix: 'あ', page: 3, reason: '' }),
    /除外記録/,
  );
  await assert.rejects(
    excludeKanjiTail(run, directory, {
      prefix: 'あ',
      page: 2,
      reason: '確認済み',
    }),
    /失敗ページ/,
  );
});

test('除外後も保存した反復応答のハッシュを再検証し、改変された証跡を拒否する', async (t) => {
  const { directory, run } = await repeatedTail(t);
  await excludeKanjiTail(run, directory, {
    prefix: 'あ',
    page: 3,
    reason: '確認済み',
  });
  await fs.appendFile(path.join(directory, '3042-3.html'), '改変');

  await assert.rejects(
    processRun(run, directory, null),
    /Saved HTML hash mismatch/,
  );
});

async function interruptTailReparse(t) {
  const { directory, run } = await repeatedTail(t);
  const report = await excludeKanjiTail(run, directory, {
    prefix: 'あ',
    page: 3,
    reason: '確認済み',
  });
  let interrupted = false;

  await assert.rejects(
    processRun(run, directory, null, {
      reparse: true,
      cancelled: () => interrupted,
      progress: () => {
        interrupted = true;
      },
    }),
    /Interrupted/,
  );

  const saved = await readJSON(path.join(directory, 'run.json'));

  assert.deepEqual(
    saved.queue.map(({ state }) => state),
    ['done', 'inflight', 'excluded'],
  );

  return { directory, saved, report };
}

for (const [command, options] of [
  ['resume-kanji', {}],
  ['reparse-kanji', { reparse: true }],
  ['reparse-kanji --accepted-only', { reparse: true, acceptedOnly: true }],
]) {
  test(`末尾除外の先行ページの再解析を中断しても ${command} で復旧できる`, async (t) => {
    const { directory, saved, report } = await interruptTailReparse(t);

    assert.deepEqual(await processRun(saved, directory, null, options), report);
  });
}

test('再解析の復旧で先行ページの保存応答がキューのハッシュと異なれば停止する', async (t) => {
  const { directory, saved } = await interruptTailReparse(t);
  const evidencePath = path.join(directory, '3042-2.response.json');
  const evidence = await readJSON(evidencePath);

  evidence.body += '<!-- 改変 -->';
  evidence.bodyHash = hash(evidence.body);
  await writeJSON(evidencePath, evidence);
  await fs.writeFile(path.join(directory, '3042-2.html'), evidence.body);

  await assert.rejects(
    processRun(saved, directory, null),
    /受入済みページの保存応答のハッシュ/,
  );
  assert.deepEqual(await readJSON(path.join(directory, 'run.json')), saved);
});

async function interruptAcceptedOnlyReparse(t, { includeFailed = true } = {}) {
  const directory = await temporaryDirectory(t);
  const run = runFor();
  const last = includeFailed ? 3 : 2;
  const bodies = [
    kanjiSearchFixture({ total: last, last }),
    kanjiSearchFixture({
      total: last,
      last,
      page: 2,
      rows: kanjiRow('阿', '0000002900'),
    }),
  ];
  if (includeFailed)
    bodies.push(kanjiSearchFixture({ total: last, last, page: 3 }));
  const { gate } = fakeGate(bodies);

  if (includeFailed)
    await assert.rejects(processRun(run, directory, gate), /項目URLが反復/);
  else assert.equal((await processRun(run, directory, gate)).complete, true);

  const options = { reparse: true, acceptedOnly: true };
  let interrupted = false;

  await assert.rejects(
    processRun(run, directory, null, {
      ...options,
      cancelled: () => interrupted,
      progress: () => {
        interrupted = true;
      },
    }),
    /Interrupted/,
  );

  const saved = await readJSON(path.join(directory, 'run.json'));
  assert.deepEqual(
    saved.queue.map(({ state }) => state),
    includeFailed ? ['done', 'inflight', 'failed'] : ['done', 'inflight'],
  );

  return { directory, saved, options };
}

test('受入済みページだけの再解析を再実行すると中断前の受入範囲と部分辞書を復元する', async (t) => {
  const { directory, saved, options } = await interruptAcceptedOnlyReparse(t);
  const failed = structuredClone(saved.queue[2]);
  const report = await processRun(saved, directory, null, options);

  assert.deepEqual(report.prefixes[0].missingPages, [3]);
  assert.deepEqual(saved.queue[2], failed);

  const result = await exportRun(saved, path.join(directory, 'out'), {
    partial: true,
  });
  const dictionary = await readJSON(
    path.join(result.directory, 'dictionary.json'),
  );

  assert.deepEqual(dictionary.entries['阿'], [{ path: '/kanji/0000002900' }]);
});

for (const [command, reparse] of [
  ['resume-kanji', false],
  ['reparse-kanji --accepted-only', true],
]) {
  test(`${command} は別の漢字を含む保存応答を拒否し、元の応答に戻せば復旧できる`, async (t) => {
    const { directory, saved, options } = await interruptAcceptedOnlyReparse(
      t,
      {
        includeFailed: false,
      },
    );
    const evidencePath = path.join(directory, '3042-2.response.json');
    const htmlPath = path.join(directory, '3042-2.html');
    const original = await readJSON(evidencePath);
    const body = kanjiSearchFixture({
      total: 2,
      last: 2,
      page: 2,
      rows: kanjiRow('亞', '0000000100'),
    });
    const { gate, requests } = fakeGate([]);
    const retryOptions = reparse ? options : {};

    await writeJSON(evidencePath, { ...original, body, bodyHash: hash(body) });
    await fs.writeFile(htmlPath, body);

    await assert.rejects(
      processRun(saved, directory, gate, retryOptions),
      /受入済みページの保存応答のハッシュ/,
    );

    await writeJSON(evidencePath, original);
    await fs.writeFile(htmlPath, original.body);
    const retry = await readJSON(path.join(directory, 'run.json'));
    assert.equal(
      (await processRun(retry, directory, gate, retryOptions)).complete,
      true,
    );
    assert.deepEqual(requests, []);

    const result = await exportRun(retry, path.join(directory, 'out'));
    const dictionary = await readJSON(
      path.join(result.directory, 'dictionary.json'),
    );
    assert.deepEqual(dictionary.entries['阿'], [{ path: '/kanji/0000002900' }]);
    assert.equal(dictionary.entries['亞'], undefined);
  });
}

test('resume-kanji は中断前に受入済みだったページの保存応答がなければ再取得せず停止する', async (t) => {
  const { directory, saved } = await interruptAcceptedOnlyReparse(t, {
    includeFailed: false,
  });
  const evidencePath = path.join(directory, '3042-2.response.json');
  const { gate, requests } = fakeGate([]);

  await fs.rename(evidencePath, path.join(directory, '3042-2.response.backup'));

  await assert.rejects(
    processRun(saved, directory, gate),
    /受入済みページの保存応答がありません/,
  );
  assert.deepEqual(requests, []);
});

test('漢字の複数ページと0件を専用runで完了し、基準辞書を保って安定出力する', async (t) => {
  const directory = await temporaryDirectory(t);
  const run = runFor(['あ', 'ゔ']);

  run.base = {
    runId: 'verified-seed',
    sha256: '既存原本のハッシュ',
    dictionaryKeys: 1,
  };
  run.baseRecords = [{ character: '螺', path: '/kanji/0007015300' }];

  const { gate, requests } = fakeGate([
    kanjiSearchFixture({
      total: 3,
      last: 2,
      rows: kanjiRow() + kanjiRow('阿', '0000002900'),
    }),
    kanjiSearchFixture({ prefix: 'ゔ', total: 0 }),
    kanjiSearchFixture({
      total: 3,
      page: 2,
      last: 2,
      rows: kanjiRow('<img alt="亞">', '0000000100'),
    }),
  ]);
  const report = await processRun(run, path.join(directory, 'run'), gate);

  assert.equal(report.complete, true);
  assert.equal(report.unresolved, 1);
  assert.deepEqual(
    report.prefixes.map(({ rows, uniqueURLs, total }) => [
      rows,
      uniqueURLs,
      total,
    ]),
    [
      [3, 3, 3],
      [0, 0, 0],
    ],
  );
  assert.equal(requests.length, 4);

  const resumed = await readJSON(path.join(directory, 'run/run.json'));

  await processRun(resumed, path.join(directory, 'run'), null);
  await processRun(resumed, path.join(directory, 'run'), null, {
    reparse: true,
  });

  const exported = await exportRun(resumed, path.join(directory, 'data'));
  const dictionary = await readJSON(
    path.join(exported.directory, 'dictionary.json'),
  );
  const body = await fs.readFile(
    path.join(exported.directory, 'dictionary.json'),
  );

  assert.deepEqual(dictionary, {
    schemaVersion: 1,
    entries: {
      亜: [{ path: '/kanji/0000000500' }],
      螺: [{ path: '/kanji/0007015300' }],
      阿: [{ path: '/kanji/0000002900' }],
    },
  });
  assert.equal(exported.sha256, hash(body));
  assert.equal(exported.base.runId, 'verified-seed');
  assert.deepEqual(exported.coverage.pending, ['image-glyph: 1行']);
  assert.ok(exported.coverage.missing.includes('指定外の読み接頭辞'));
  assert.equal(
    (await readJSON(path.join(directory, 'data/current.json'))).sha256,
    hash(body),
  );
});

test('別の読み範囲に現れる同じ漢字URLは重複として統合する', async (t) => {
  const directory = await temporaryDirectory(t);
  const run = runFor(['あ', 'つ']);
  const { gate } = fakeGate([
    kanjiSearchFixture(),
    kanjiSearchFixture({ prefix: 'つ' }),
  ]);

  const report = await processRun(run, directory, gate);

  assert.equal(report.complete, true);
  assert.equal(report.uniqueURLs, 1);
  assert.deepEqual(report.conflicts, []);
});

test('未受入の読み範囲を保ったまま別の範囲だけ再開し、全体を完了扱いしない', async (t) => {
  const directory = await temporaryDirectory(t);
  const run = runFor(['あ', 'い']);
  const failed = fakeGate([
    kanjiSearchFixture().replace('<a>1</a>', '<a>2</a>'),
  ]);

  await assert.rejects(processRun(run, directory, failed.gate), /現在ページ/);
  const held = structuredClone(run.queue[0]);
  const next = fakeGate([kanjiSearchFixture({ prefix: 'い' })]);
  const report = await processRun(run, directory, next.gate, {
    prefixes: ['い'],
  });

  assert.deepEqual(run.queue[0], held);
  assert.equal(run.queue[1].state, 'done');
  assert.equal(report.complete, false);
  assert.equal(report.prefixes[1].actualTotal, 1);
  assert.ok(
    next.requests.every(
      (url) =>
        !new URL(url).searchParams.has('k') ||
        new URL(url).searchParams.get('k') === 'い',
    ),
  );
  await assert.rejects(
    exportRun(run, path.join(directory, 'out')),
    /Incomplete run/,
  );
  await assert.rejects(
    processRun(run, directory, null, { prefixes: ['う'] }),
    /読み範囲/,
  );
});

test('漢字URLの別字矛盾は後続取得を止め、再開・再解析・部分出力でも保持する', async (t) => {
  const directory = await temporaryDirectory(t);
  const run = runFor(['あ', 'い', 'う']);
  const { gate, requests } = fakeGate([
    kanjiSearchFixture(),
    kanjiSearchFixture({ prefix: 'い', rows: kanjiRow('異') }),
  ]);

  await assert.rejects(
    processRun(run, path.join(directory, 'run'), gate),
    /Conflicting item/,
  );
  assert.equal(requests.length, 3);

  const saved = await readJSON(path.join(directory, 'run/run.json'));

  assert.equal(saved.queue[1].state, 'failed');
  assert.deepEqual(reportRun(saved).conflicts, ['/kanji/0000000500']);
  await assert.rejects(
    processRun(saved, path.join(directory, 'run'), null),
    /Conflicting item/,
  );
  await assert.rejects(
    processRun(saved, path.join(directory, 'run'), null, { reparse: true }),
    /Conflicting item/,
  );
  await assert.rejects(
    exportRun(saved, path.join(directory, 'data')),
    /Incomplete run/,
  );

  const partial = await exportRun(saved, path.join(directory, 'data'), {
    partial: true,
  });

  assert.deepEqual(
    (await readJSON(path.join(partial.directory, 'dictionary.json'))).entries,
    {},
  );
  assert.deepEqual(partial.conflicts, ['/kanji/0000000500']);
  await assert.rejects(fs.access(path.join(directory, 'data/current.json')), {
    code: 'ENOENT',
  });
});

for (const [label, second, reason] of [
  [
    '件数変動',
    kanjiSearchFixture({
      total: 4,
      last: 2,
      page: 2,
      rows: kanjiRow('阿', '0000002900'),
    }),
    /Result total changed/,
  ],
  ['反復ページ', kanjiSearchFixture({ total: 3, last: 3, page: 2 }), /反復/],
  [
    '1ページの上限超過',
    kanjiSearchFixture({
      total: 3,
      last: 2,
      page: 2,
      rows: Array.from({ length: 101 }, (_, index) =>
        kanjiRow('阿', String(index + 1).padStart(10, '0')),
      ).join(''),
    }),
    /行数/,
  ],
])
  test(`漢字検索の${label}を検出して完成世代を出力しない`, async (t) => {
    const directory = await temporaryDirectory(t);
    const first =
      label === '1ページの上限超過'
        ? kanjiSearchFixture({
            total: 3,
            last: 2,
            rows: kanjiRow(),
          })
        : kanjiSearchFixture({ total: 3, last: 3 });
    const { gate, requests } = fakeGate([first, second]);

    await assert.rejects(processRun(runFor(), directory, gate), reason);
    assert.equal(requests.length, 3);
    const saved = await readJSON(path.join(directory, 'run.json'));
    assert.equal(saved.complete, false);
    assert.equal(
      reportRun(saved).prefixes[0].observedRows,
      label === '1ページの上限超過' ? 1 : 2,
    );
  });

test('途中ページの実際の行数が少なくても全ページのURLが整合すれば受け入れる', async (t) => {
  const directory = await temporaryDirectory(t);
  const run = runFor();
  const { gate, requests } = fakeGate([
    kanjiSearchFixture({
      total: 8,
      last: 3,
      rows: kanjiRow() + kanjiRow('阿', '0000002900'),
    }),
    kanjiSearchFixture({
      total: 8,
      last: 3,
      page: 2,
      rows: kanjiRow('亞', '0000000100'),
    }),
    kanjiSearchFixture({
      total: 8,
      last: 3,
      page: 3,
      rows: kanjiRow('螺', '0007015300'),
    }),
  ]);
  const report = await processRun(run, directory, gate);

  assert.equal(report.complete, true);
  assert.equal(report.prefixes[0].actualTotal, 4);
  assert.equal(report.prefixes[0].countDifference, -4);
  assert.equal(report.prefixes[0].uniqueURLs, 4);
  assert.equal(requests.length, 4);
  assert.deepEqual(
    run.queue.map((job) => job.parsed.rowCount),
    [2, 1, 1],
  );
});

for (const total of [1, 4, 999])
  test(`表示${total}件でも実3行・2ページを採用し、差を保存してオフライン再解析する`, async (t) => {
    const directory = await temporaryDirectory(t);
    const run = runFor();
    const { gate, requests } = fakeGate([
      kanjiSearchFixture({
        total,
        last: 2,
        rows: kanjiRow() + kanjiRow('阿', '0000002900'),
      }),
      kanjiSearchFixture({
        total,
        last: 2,
        page: 2,
        rows: kanjiRow('<img>', '0000000100'),
      }),
    ]);
    const report = await processRun(run, directory, gate);

    assert.equal(report.complete, true);
    assert.equal(requests.length, 3);
    assert.equal(report.unresolved, 1);
    assert.equal(report.prefixes[0].actualTotal, 3);
    assert.equal(report.prefixes[0].total, total);
    assert.equal(report.prefixes[0].countDifference, 3 - total);
    assert.equal(report.prefixes[0].uniqueURLs, 3);
    assert.deepEqual(
      run.queue.map((job) => job.page),
      [1, 2],
    );

    const saved = await readJSON(path.join(directory, 'run.json'));
    const reparsed = await processRun(saved, directory, null, {
      reparse: true,
    });

    assert.deepEqual(reparsed.prefixes, report.prefixes);
    const exported = await exportRun(saved, path.join(directory, 'output'));

    assert.equal(exported.countPolicy, 'listed-rows');
    assert.equal(exported.prefixes[0].countDifference, 3 - total);
    assert.equal(exported.complete, true);
  });

test('基準辞書と検索結果の同じ文字の別URLを保持し、曖昧数を報告する', async (t) => {
  const directory = await temporaryDirectory(t);
  const run = runFor();

  run.baseRecords = [{ character: '亜', path: '/kanji/0000000001' }];
  await processRun(
    run,
    path.join(directory, 'run'),
    fakeGate([kanjiSearchFixture()]).gate,
  );
  const result = await exportRun(run, path.join(directory, 'data'));

  assert.deepEqual(
    (await readJSON(path.join(result.directory, 'dictionary.json'))).entries,
    {
      亜: [{ path: '/kanji/0000000001' }, { path: '/kanji/0000000500' }],
    },
  );
  assert.equal(result.ambiguousCharacters, 1);
});

test('基準辞書と検索結果の同一URLの別字も部分出力から除外する', async (t) => {
  const directory = await temporaryDirectory(t);
  const run = runFor();

  run.baseRecords = [{ character: '異', path: '/kanji/0000000500' }];
  await assert.rejects(
    processRun(
      run,
      path.join(directory, 'run'),
      fakeGate([kanjiSearchFixture()]).gate,
    ),
    /Conflicting item/,
  );
  const result = await exportRun(run, path.join(directory, 'data'), {
    partial: true,
  });

  assert.deepEqual(
    (await readJSON(path.join(result.directory, 'dictionary.json'))).entries,
    {},
  );
});

for (const [label, overrides, reason] of [
  ['失敗HTTP状態', { status: 503 }, /保存応答条件/],
  [
    '別の検索条件',
    { url: 'https://www.kanjipedia.jp/search?k=あ&wy=1&sk=leftHand' },
    /ページ条件/,
  ],
])
  test(`漢字の保存応答が${label}なら再取得せず拒否する`, async (t) => {
    const directory = await temporaryDirectory(t);
    const html = kanjiSearchFixture();

    await writeJSON(path.join(directory, '3042-1.response.json'), {
      body: html,
      bodyHash: hash(html),
      status: 200,
      url: 'https://www.kanjipedia.jp/search?k=あ&ky=1&sk=leftHand',
      fetchedAt: '2026-11-18T00:00:00Z',
      ...overrides,
    });
    await assert.rejects(processRun(runFor(), directory, null), reason);
    assert.equal(
      (await readJSON(path.join(directory, 'run.json'))).queue[0].state,
      'failed',
    );
  });

for (const boundary of ['HTML保存', '完了状態保存'])
  for (const failures of [0, 2]) {
    test(`漢字の${failures + 1}試行目の${boundary}失敗後も成功応答を再取得せず復元する`, async (t) => {
      const directory = await temporaryDirectory(t);
      const run = runFor();
      const { gate, requests } = fakeGate([
        ...Array.from(
          { length: failures },
          () => new Response('失敗', { status: 503 }),
        ),
        kanjiSearchFixture(),
      ]);
      const rename = fs.rename.bind(fs);
      let injected = false;

      fs.rename = async (from, to) => {
        const fail =
          boundary === 'HTML保存'
            ? to.endsWith('3042-1.html')
            : to.endsWith('run.json') && run.queue[0].state === 'done';

        if (!injected && fail) {
          injected = true;
          throw Object.assign(new Error('漢字保存境界の障害'), { code: 'EIO' });
        }

        return rename(from, to);
      };
      try {
        await assert.rejects(processRun(run, directory, gate), /漢字保存境界/);
      } finally {
        fs.rename = rename;
      }

      assert.equal(injected, true);
      const saved = await readJSON(path.join(directory, 'run.json'));
      const envelope = await readJSON(
        path.join(directory, '3042-1.response.json'),
      );

      assert.equal(saved.queue[0].attempts, failures + 1);
      assert.equal(hash(envelope.body), envelope.bodyHash);
      assert.equal((await processRun(saved, directory, null)).complete, true);
      assert.equal(requests.length, failures + 2);
      assert.equal(saved.queue[0].parsed.records[0].character, '亜');
    });
  }

for (const status of [403, 429])
  test(`漢字収集でも${status}の後続要求を送らず共有停止状態を維持する`, async (t) => {
    const directory = await temporaryDirectory(t);
    const { gate, requests } = fakeGate([new Response('拒否', { status })]);
    const run = runFor(['あ', 'い']);

    await assert.rejects(
      processRun(run, directory, gate),
      status === 429 ? /429/ : /Access blocked/,
    );
    assert.equal(requests.length, 2);
    const saved = await readJSON(path.join(directory, 'run.json'));
    assert.equal(saved.queue[0].state, 'failed');
    assert.equal(saved.queue[0].status, status);
    const failure = await readJSON(
      path.join(directory, saved.queue[0].failureFile),
    );
    assert.equal(failure.body, '拒否');
    assert.equal(failure.bodyHash, hash('拒否'));
    assert.equal(saved.queue[1].state, 'pending');
    if (status === 429) assert.ok(gate.state.cooldownUntil > 0);
  });

test('漢字収集の共有日次上限を再開してもリセットしない', async (t) => {
  const directory = await temporaryDirectory(t);
  const state = { day: '2026-11-18', count: 499, dailyLimit: 500 };
  const { gate, requests } = fakeGate([], state);
  const run = runFor();

  await assert.rejects(processRun(run, directory, gate), /daily limit/);
  assert.equal(state.count, 500);
  assert.equal(requests.length, 1);
  const resumed = fakeGate([], state);
  await assert.rejects(
    processRun(
      await readJSON(path.join(directory, 'run.json')),
      directory,
      resumed.gate,
    ),
    /daily limit/,
  );
  assert.deepEqual(resumed.requests, []);
});
