import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildExtension } from '../scripts/build.js';
import { root, loadDictionary } from '../scripts/dictionary.js';
import {
  acquireLock,
  readJSON,
  writeJSON,
  atomicWrite,
  hash,
} from './store.js';
import { HttpGate, Stop } from './http.js';
import { processRun, reportRun, exportRun, excludeKanjiTail } from './run.js';
import { initializeRun } from './cli-runs.js';
import { reviewVariants } from './review.js';
import { enrichCollisionContexts } from './kanji-contexts.js';
import { auditStrokeIndex } from './kanji-audit.js';
import { enrichCoverageAudit } from './kanji-coverage.js';
import { enrichKanjiAliases } from './kanji-aliases.js';
import { auditReferenceTargets } from './kanji-reference-targets.js';
import { exportKanjiSeed } from './kanji-seed.js';
import { survey } from './survey.js';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    help: { type: 'boolean', short: 'h' },
    refresh: { type: 'boolean' },
    run: { type: 'string' },
    prefixes: { type: 'string' },
    full: { type: 'boolean' },
    partial: { type: 'boolean' },
    'max-requests': { type: 'string' },
    group: { type: 'string' },
    input: { type: 'string' },
    'kanji-input': { type: 'string' },
    base: { type: 'string' },
    'seed-page': { type: 'string' },
    'from-survey': { type: 'boolean' },
    'accepted-only': { type: 'boolean' },
    path: { type: 'string' },
    variants: { type: 'string' },
    page: { type: 'string' },
    reason: { type: 'string' },
  },
});
const command = values.help ? 'help' : (positionals[0] ?? 'help');
const kanjiCommand = [
  'collect-kanji',
  'resume-kanji',
  'reparse-kanji',
  'report-kanji',
  'export-kanji',
  'exclude-tail-kanji',
  'enrich-contexts-kanji',
  'enrich-coverage-kanji',
  'enrich-aliases-kanji',
].includes(command);
const action = kanjiCommand ? command.replace(/-kanji$/, '') : command;
const local = path.join(root, '.local');
const runDirectory = (id) => {
  if (!/^[a-zA-Z0-9-]+$/.test(id ?? ''))
    throw new Error('Provide --run RUN_ID');

  return path.join(local, kanjiCommand ? 'kanji-runs' : 'runs', id);
};
const print = (value) => console.log(JSON.stringify(value, null, 2));
let release;
let cancelled = false;

process.on('SIGINT', () => {
  cancelled = true;
});

try {
  if (values['accepted-only'] && !(kanjiCommand && action === 'reparse'))
    throw new Error('--accepted-onlyはreparse-kanji専用です');

  if (command === 'help') {
    console.log(
      'audit-kanji [--run ID] [--kanji-input FILE] [--max-requests 10]\nsurvey --group kanji-coverage|kanji-grade-reference|kanji-variants [--max-requests 10]',
    );
    console.log(
      'audit-kanji-references [--run ID] [--kanji-input FILE] [--max-requests 10]',
    );
    console.log(
      'survey --group kanji-grade-supplement [--max-requests 6]\nenrich-coverage-kanji --run ID (offline; 保存した索引・配当表の照合結果を反映)\nenrich-aliases-kanji --run ID (offline; 索引・配当表・保存記事で確認した別表記を採用)',
    );
    console.log(
      'survey --group kanji-alias-word-probes|kanji-alias-word-articles [--max-requests 20] (未対応19文字の候補検索・記事確認)',
    );
    console.log(
      'survey --group kanji-alias-zou [--max-requests 4] (弉の別表記確認・奘と関連する言葉2記事)',
    );
    console.log(
      'survey --group kanji-collisions|kanji-collision-words [--refresh]\nenrich-contexts-kanji --run ID (offline; 確認済みの芸の文脈を保存証跡から補完)',
    );
    console.log(
      'exclude-tail-kanji --run ID --prefixes 読み --page N --reason 確認理由 (offline; 利用者の確認後のみ)',
    );
    console.log(
      'survey [--group terms|search|kana|article|target|kotoba-kanji|kanji-articles|kotoba-style] [--refresh] [--max-requests 10]\ncollect [--prefixes あ,か] [--full] [--from-survey] [--seed-page 2] [--max-requests 10]\nresume --run ID [--max-requests 10]\nreparse --run ID (offline)\nreport --run ID\nexport --run ID [--partial]\nexport-kanji-seed (offline; verified partial data)\nbuild [--input FILE] [--kanji-input FILE]\nvalidate [--input FILE] [--kanji-input FILE]\nreview-variants --path /kotoba/0005614200 --variants 白亜,白堊 (offline)\nreset-failures (preserves cooldown and daily budget)',
    );
    console.log(
      'survey --group kanji-reading [--refresh]\ncollect-kanji [--prefixes あ,ら,ゔ] [--full] [--base FILE] [--from-survey] [--max-requests 10]\nresume-kanji --run ID [--prefixes PREFIXES] [--max-requests 10]\nreparse-kanji --run ID [--accepted-only] (offline)\nreport-kanji --run ID\nexport-kanji --run ID [--partial]',
    );
  } else if (command === 'build' || command === 'validate') {
    let input = values.input;

    if (!input) {
      input = path.join(root, 'data/published/dictionary.json');

      try {
        await fs.access(input);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;

        const current = await readJSON(path.join(root, 'data/current.json'));

        input = path.join(root, 'data', current.directory, 'dictionary.json');

        if (hash(await fs.readFile(input)) !== current.sha256)
          throw new Error('Current generation hash mismatch', { cause: error });
      }
    }

    print(
      command === 'build'
        ? await buildExtension({ input, kanjiInput: values['kanji-input'] })
        : {
            valid: Boolean(await loadDictionary(input)),
            kanjiValid: Boolean(
              await loadDictionary(
                values['kanji-input'] ??
                  path.join(root, 'data/kanji/published/dictionary.json'),
                { kanji: true },
              ),
            ),
          },
    );
  } else if (action === 'report') {
    print(
      reportRun(
        await readJSON(path.join(runDirectory(values.run), 'run.json')),
      ),
    );
  } else {
    release = await acquireLock(local);

    const limit = Number(values['max-requests'] ?? 10);

    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)
      throw new Error('Request limit must be 1..500');

    const gate = new HttpGate({
      allowedHosts: [
        'www.kanjipedia.jp',
        'www.kanken.or.jp',
        'faq-kanken.dga.jp',
        'kanji.jitenon.jp',
      ],
      state: await readJSON(path.join(local, 'gate.json'), {}),
      save: (state) => writeJSON(path.join(local, 'gate.json'), state),
      maxRequests: limit,
      cancelled: () => cancelled,
      recordResponse: async (result) => {
        const id = `${Date.now()}-${hash(result.url).slice(0, 16)}`;

        await atomicWrite(path.join(local, 'http', `${id}.html`), result.body);
        await writeJSON(path.join(local, 'http', `${id}.json`), {
          ...result,
          body: undefined,
          bodyHash: hash(result.body),
        });
      },
    });

    if (command === 'audit-kanji' || command === 'audit-kanji-references') {
      const { dictionary } = await loadDictionary(
        values['kanji-input'] ??
          path.join(root, 'data/kanji/published/dictionary.json'),
        { kanji: true },
      );
      print(
        await (
          command === 'audit-kanji' ? auditStrokeIndex : auditReferenceTargets
        )({
          local,
          id: values.run ?? 'stroke-coverage-20261128',
          gate,
          dictionary,
          cancelled: () => cancelled,
          refresh: Boolean(values.refresh),
          print,
        }),
      );
    } else if (command === 'survey') {
      await survey({
        local,
        gate,
        group: values.group,
        kanjiInput: values['kanji-input'],
        refresh: values.refresh,
        cancelled: () => cancelled,
        print,
      });
    } else if (command === 'export-kanji-seed') {
      print(
        await exportKanjiSeed({
          local,
          dataDirectory: path.join(root, 'data/kanji'),
        }),
      );
    } else if (command === 'review-variants') {
      const review = await reviewVariants(
        path.join(local, 'survey'),
        values.path,
        (values.variants ?? '').split(','),
      );
      const file = path.join(local, 'verified-variants.json');
      const existing = await readJSON(file, []);

      await writeJSON(file, [
        ...existing.filter((v) => v.path !== review.path),
        review,
      ]);
      print(review);
    } else if (command === 'reset-failures') {
      gate.state.consecutiveFailures = 0;
      await gate.save(gate.state);
      print({ reset: true, cooldownUntil: gate.state.cooldownUntil });
    } else if (
      [
        'collect',
        'resume',
        'reparse',
        'export',
        'exclude-tail',
        'enrich-contexts',
        'enrich-coverage',
        'enrich-aliases',
      ].includes(action)
    ) {
      let run;

      if (action === 'collect')
        run = await initializeRun({
          local,
          values,
          kanjiCommand,
          runDirectory,
          print,
        });
      else
        run = await readJSON(path.join(runDirectory(values.run), 'run.json'));

      if (kanjiCommand && run.kind !== 'kanji')
        throw new Error('漢字収集runではありません');

      if (action === 'reparse' && !kanjiCommand)
        run.verifiedVariants = await readJSON(
          path.join(local, 'verified-variants.json'),
          run.verifiedVariants ?? [],
        );

      if (action === 'enrich-aliases') {
        const result = await enrichKanjiAliases(run, local);
        await writeJSON(path.join(runDirectory(run.runId), 'run.json'), run);
        print(result);
      } else if (action === 'enrich-coverage') {
        const result = await enrichCoverageAudit(run, local);
        await writeJSON(path.join(runDirectory(run.runId), 'run.json'), run);
        print(result);
      } else if (action === 'enrich-contexts') {
        const result = await enrichCollisionContexts(run, local);
        await writeJSON(path.join(runDirectory(run.runId), 'run.json'), run);
        print(result);
      } else if (action === 'exclude-tail')
        print(
          await excludeKanjiTail(run, runDirectory(run.runId), {
            prefix: values.prefixes,
            page: Number(values.page),
            reason: values.reason,
          }),
        );
      else if (action === 'export')
        print(
          await exportRun(
            run,
            path.join(root, kanjiCommand ? 'data/kanji' : 'data'),
            {
              partial: Boolean(values.partial),
            },
          ),
        );
      else {
        const report = await processRun(run, runDirectory(run.runId), gate, {
          reparse: action === 'reparse',
          acceptedOnly: Boolean(values['accepted-only']),
          prefixes:
            kanjiCommand && action === 'resume' && values.prefixes !== undefined
              ? values.prefixes.split(',').filter(Boolean)
              : undefined,
          cancelled: () => cancelled,
          progress: print,
        });

        print(report);

        if (!report.complete) process.exitCode = 2;
      }
    } else throw new Error(`Unknown command: ${command}`);
  }
} catch (error) {
  console.error(
    JSON.stringify({
      error: error.message,
      exitCode: typeof error.code === 'number' ? error.code : 1,
    }),
  );
  process.exitCode = typeof error.code === 'number' ? error.code : 1;
} finally {
  if (release) await release();
}
