import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { hash, readJSON } from '../collector/store.js';
import { survey } from '../collector/survey.js';
import { temporaryDirectory } from './helpers/files.js';

test('別表記の調査は5xxを再試行せず保存し、次の実行で成功・失敗の証跡を再利用する', async (t) => {
  const local = await temporaryDirectory(t);
  const calls = [];
  const output = [];
  const urls = [
    'https://www.kanjipedia.jp/kanji/0004233000',
    'https://www.kanjipedia.jp/kotoba/0000120200',
    'https://www.kanjipedia.jp/kotoba/0000120300',
  ];
  const gate = {
    async ensureRobots(origin, options) {
      calls.push({ origin, ...options });
    },
    async get(url, options) {
      calls.push({ url, ...options });

      if (url === urls[1])
        throw Object.assign(new Error('合成のサーバーエラー'), {
          retryable: true,
          response: { url, status: 503, body: '合成の失敗本文' },
        });

      return { url, status: 200, body: '合成の成功本文' };
    },
  };
  const options = {
    local,
    gate,
    group: 'kanji-alias-zou',
    cancelled: () => false,
    print: (evidence) => output.push(evidence),
  };

  await survey(options);

  assert.deepEqual(
    calls,
    urls.flatMap((url) => [
      { origin: 'https://www.kanjipedia.jp', force: false },
      { url, binary: false },
    ]),
  );
  const stem = hash(urls[1]);
  const evidence = await readJSON(path.join(local, 'survey', `${stem}.json`));

  assert.deepEqual(evidence, {
    url: urls[1],
    status: 503,
    bodyFile: `${stem}.html`,
    bodyHash: hash('合成の失敗本文'),
  });
  assert.equal(
    await fs.readFile(path.join(local, 'survey', evidence.bodyFile), 'utf8'),
    '合成の失敗本文',
  );

  calls.length = 0;
  output.length = 0;
  await survey(options);

  assert.deepEqual(calls, []);
  assert.deepEqual(
    output.map(({ url, cached, status }) => ({ url, cached, status })),
    urls.map((url, index) => ({
      url,
      cached: true,
      status: index === 1 ? 503 : 200,
    })),
  );
});
