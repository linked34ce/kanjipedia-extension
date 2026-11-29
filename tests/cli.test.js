import { temporaryDirectory } from './helpers/files.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { root } from '../scripts/dictionary.js';
import { initializeRun } from '../collector/cli-runs.js';
import { hash, readJSON, writeJSON } from '../collector/store.js';

const execute = promisify(execFile);
const validate = (input) =>
  execute(
    process.execPath,
    ['collector/cli.js', 'validate', '--input', input],
    {
      cwd: root,
    },
  );

async function dictionaryFile(t) {
  const directory = await temporaryDirectory(t);
  const input = path.join(directory, 'dictionary.json');

  await writeJSON(input, {
    schemaVersion: 1,
    entries: { 白亜: [{ path: '/kotoba/0005614200', reading: 'ハクア' }] },
  });

  return { directory, input };
}

test('validateはmanifestと一致する辞書を受け入れ、構造が正しくても内容が変われば拒否する', async (t) => {
  const { directory, input } = await dictionaryFile(t);

  await writeJSON(path.join(directory, 'manifest.json'), {
    sha256: hash(await fs.readFile(input)),
  });

  assert.deepEqual(JSON.parse((await validate(input)).stdout), {
    valid: true,
    kanjiValid: true,
  });

  const dictionary = JSON.parse(await fs.readFile(input, 'utf8'));

  dictionary.entries.白亜[0].reading = 'ア';
  await writeJSON(input, dictionary);

  await assert.rejects(validate(input), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /Dictionary manifest hash mismatch/);

    return true;
  });
});

test('validateはmanifestのない合成辞書を検証でき、生成物を書き込まない', async (t) => {
  const { directory, input } = await dictionaryFile(t);

  assert.deepEqual(JSON.parse((await validate(input)).stdout), {
    valid: true,
    kanjiValid: true,
  });
  assert.deepEqual(await fs.readdir(directory), ['dictionary.json']);
});

test('validateは破損したmanifestを未提供として扱わず拒否する', async (t) => {
  const { directory, input } = await dictionaryFile(t);

  await fs.writeFile(path.join(directory, 'manifest.json'), '{');
  await assert.rejects(validate(input), (error) => {
    assert.equal(error.code, 1);
    assert.match(JSON.parse(error.stderr).error, /JSON/);
    return true;
  });
});

test('validateはJSONのnullをmanifest未提供と混同しない', async (t) => {
  const { directory, input } = await dictionaryFile(t);

  await writeJSON(path.join(directory, 'manifest.json'), null);
  await assert.rejects(validate(input), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /manifest hash mismatch/);

    return true;
  });
});

test('漢字収集の初期化は指定した読みの保存済み漢字検索だけを先に処理できる状態にする', async (t) => {
  const local = await temporaryDirectory(t);
  const survey = path.join(local, 'survey');
  const runDirectory = (id) => path.join(local, 'kanji-runs', id);
  const printed = [];
  const html = '<p>保存済みの検索結果</p>';
  const url = 'https://www.kanjipedia.jp/search?k=あ&ky=1&sk=leftHand&page=2';

  await fs.mkdir(survey);
  await fs.writeFile(path.join(survey, 'reading.html'), html);
  await writeJSON(path.join(survey, 'reading.json'), {
    url,
    status: 200,
    bodyFile: 'reading.html',
    bodyHash: hash(html),
  });
  await writeJSON(path.join(survey, 'word.json'), {
    url: url.replace('ky=1', 'wy=1'),
    status: 200,
  });

  const run = await initializeRun({
    local,
    values: { prefixes: 'あ', 'from-survey': true },
    kanjiCommand: true,
    runDirectory,
    print: (value) => printed.push(value),
  });
  const directory = runDirectory(run.runId);

  assert.deepEqual(printed, [{ runId: run.runId, kind: 'kanji' }]);
  assert.deepEqual(await readJSON(path.join(directory, 'run.json')), run);
  assert.deepEqual(
    run.queue.map(({ page, state }) => [page, state]),
    [
      [2, 'inflight'],
      [1, 'pending'],
    ],
  );
  const saved = await readJSON(path.join(directory, '3042-2.response.json'));
  assert.equal(saved.body, html);
  assert.equal(saved.url, url);
  assert.equal(
    await fs.readFile(path.join(directory, '3042-2.html'), 'utf8'),
    html,
  );
});
