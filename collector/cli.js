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
import {
  createRun,
  processRun,
  reportRun,
  exportRun,
  addPage,
  jobStem,
  excludeKanjiTail,
} from './run.js';
import { PREFIXES } from './prefixes.js';
import { searchURL, extractSearch, searchPage } from './extract.js';
import { reviewVariants } from './review.js';
import { enrichCollisionContexts } from './kanji-contexts.js';
import { auditStrokeIndex } from './kanji-audit.js';
import { enrichCoverageAudit } from './kanji-coverage.js';
import { enrichKanjiAliases } from './kanji-aliases.js';
import {
  wordAliasProbeCharacters,
  loadAliasProbeTargets,
} from './kanji-alias-probes.js';
import { auditReferenceTargets } from './kanji-reference-targets.js';
import { kanjiSearchURL, exportKanjiSeed } from './kanji-seed.js';
import {
  kanjiReadingURL,
  kanjiReadingPage,
  extractKanjiReading,
} from './kanji-extract.js';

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
      const groups = {
        'kanji-alias-zou': [
          'https://www.kanjipedia.jp/kanji/0004233000',
          'https://www.kanjipedia.jp/kotoba/0000120200',
          'https://www.kanjipedia.jp/kotoba/0000120300',
        ],
        'kanji-alias-word-probes': wordAliasProbeCharacters.map(kanjiSearchURL),
        'kanji-alias-words': ['0001857000', '0002306400'].map(
          (id) => `https://www.kanjipedia.jp/kotoba/${id}`,
        ),
        'kanji-alias-articles': [
          '0001663800',
          '0002189900',
          '0002360100',
          '0003697000',
        ].map((id) => `https://www.kanjipedia.jp/kanji/${id}`),
        'kanji-alias-probes': ['內', '戶', '倶', '肓', '噛', '仭'].map(
          kanjiSearchURL,
        ),
        'kanji-grade-supplement': [
          'https://kanji.jitenon.jp/cat/kyu01',
          'https://kanji.jitenon.jp/cat/kyu01j',
          'https://kanji.jitenon.jp/cat/kyu0101j',
        ],
        'kanji-grade-reference': [
          'https://faq-kanken.dga.jp/dantai-sprt/faq_detail.html?id=1010040',
          'https://www.kanken.or.jp/kanken/outline/data/outline_degree_national_list20200217.pdf',
        ],
        'kanji-variants': [
          'https://www.kanjipedia.jp/kanji/0001875800',
          'https://www.kanjipedia.jp/kanji/0002920800',
          'https://www.kanjipedia.jp/kanji/0005071500',
          'https://www.kanjipedia.jp/kanji/0006464900',
          'https://www.kanjipedia.jp/kanji/0005630600',
        ],
        'kanji-coverage': [
          'https://www.kanjipedia.jp/include/popup_soukakusu.html',
          'https://www.kanjipedia.jp/sakuin/soukakusu/1',
          'https://www.kanjipedia.jp/sakuin/soukakusu/12',
          'https://www.kanjipedia.jp/include/popup_kanji.html',
          'https://www.kanken.or.jp/kanken/grades/overview/',
        ],
        terms: [
          'https://www.kanjipedia.jp/howto/about.html',
          'https://www.kanjipedia.jp/include/menu.html',
          'https://www.kanken.or.jp/policy/',
          'https://www.kanken.or.jp/sitelink/',
        ],
        search: [searchURL('あ'), searchURL('あ', 1, true), searchURL('あ', 2)],
        kana: ['か', 'が', 'は', 'ば', 'ぱ'].map((k) => searchURL(k)),
        article: [
          'https://www.kanjipedia.jp/kanji/0000000500',
          'https://www.kanjipedia.jp/kotoba/0005614200',
        ],
        target: [searchURL('はくあ')],
        'kotoba-kanji': [
          'https://www.kanjipedia.jp/kotoba/0007016000',
          ...['螺', '旋'].map(kanjiSearchURL),
        ],
        'kanji-articles': [
          'https://www.kanjipedia.jp/kanji/0007015300',
          'https://www.kanjipedia.jp/kanji/0004072600',
        ],
        'kanji-collisions': [
          'https://www.kanjipedia.jp/kotoba/0000462900',
          'https://www.kanjipedia.jp/kotoba/0000365800',
          'https://www.kanjipedia.jp/kanji/0000365500',
          'https://www.kanjipedia.jp/kanji/0001828800',
        ],
        'kanji-collision-words': [
          '0001829400',
          '0000211800',
          '0001180700',
          '0001180800',
          '0007381300',
          '0004397800',
          '0000098300',
          '0006184300',
          '0003090000',
          '0006642200',
          '0003071100',
          '0006117400',
          '0002738900',
          '0005933900',
          '0007090200',
          '0006876700',
          '0005196100',
        ].map((id) => `https://www.kanjipedia.jp/kotoba/${id}`),
        'kotoba-style': ['reset', 'common', 'pages', 'sp'].map(
          (name) => `https://www.kanjipedia.jp/common/css/${name}.css`,
        ),
        'kanji-reading': [
          kanjiReadingURL('あ'),
          kanjiReadingURL('あ', 1, true),
          kanjiReadingURL('ゔ'),
          kanjiReadingURL('ら'),
          kanjiReadingURL('あ', 2),
        ],
      };
      if (
        ['kanji-alias-word-articles', 'kanji-alias-word-failed'].includes(
          values.group,
        )
      ) {
        const { dictionary } = await loadDictionary(
          values['kanji-input'] ??
            path.join(root, 'data/kanji/published/dictionary.json'),
          { kanji: true },
        );
        const probes = await loadAliasProbeTargets(local, dictionary);
        await writeJSON(
          path.join(local, 'kanji-audits/word-alias-probes.json'),
          probes,
        );
        groups[values.group] =
          values.group === 'kanji-alias-word-articles'
            ? probes.urls
            : probes.records
                .filter((r) => r.state === 'http-error')
                .map((r) => r.source.url);
      }
      const urls = groups[values.group ?? 'terms'];

      if (!urls) throw new Error('Unknown survey group');

      const refreshedOrigins = new Set();
      const describe = async (evidence) => {
        const url = new URL(evidence.url);

        if (
          url.pathname !== '/search' ||
          (!url.searchParams.has('wy') && !url.searchParams.has('ky')) ||
          evidence.status !== 200
        )
          return;

        const html = await fs.readFile(
          path.join(local, 'survey', evidence.bodyFile),
          'utf8',
        );

        if (hash(html) !== evidence.bodyHash)
          throw new Error('Survey hash mismatch');

        const prefix = url.searchParams.get('k');
        const kanji = url.searchParams.get('ky') === '1';
        const parsed = (kanji ? extractKanjiReading : extractSearch)(html, {
          prefix,
          page: (kanji ? kanjiReadingPage : searchPage)(url, prefix),
        });

        print({
          prefix,
          page: parsed.page,
          total: parsed.total,
          lastPage: parsed.lastPage,
          rowCount: parsed.rowCount,
          unresolved: parsed.diagnostics.length,
        });

        if (
          ['search', 'kanji-reading'].includes(values.group ?? 'terms') &&
          !urls.includes(
            (kanji ? kanjiReadingURL : searchURL)(prefix, parsed.lastPage),
          )
        )
          urls.push(
            (kanji ? kanjiReadingURL : searchURL)(prefix, parsed.lastPage),
          );
      };

      for (const url of urls) {
        if (cancelled) throw new Stop('Interrupted', 2);

        const evidenceId = hash(url);
        const file = path.join(local, 'survey', `${evidenceId}.json`);

        if (!values.refresh) {
          try {
            const existing = await readJSON(file);

            print({ cached: true, ...existing });
            await describe(existing);

            continue;
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
        }

        const origin = new URL(url).origin;

        await gate.ensureRobots(origin, {
          force: Boolean(values.refresh) && !refreshedOrigins.has(origin),
        });
        refreshedOrigins.add(origin);

        let result;

        try {
          result = await gate.get(url, {
            binary: new URL(url).pathname.endsWith('.pdf'),
          });
        } catch (error) {
          if (!error.retryable || !error.response) throw error;

          result = error.response; // 調査では5xxを再試行せず、一度だけ記録する
        }

        const bodyFile = `${evidenceId}.${result.bodyEncoding === 'base64' ? 'base64' : 'html'}`;

        await atomicWrite(path.join(local, 'survey', bodyFile), result.body);

        const evidence = {
          ...result,
          body: undefined,
          bodyFile,
          bodyHash: hash(result.body),
        };

        await writeJSON(file, evidence);
        print(evidence);
        await describe(evidence);
      }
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

      if (action === 'collect') {
        const requested = (values.prefixes ?? (values.full ? '' : 'あ'))
          .split(',')
          .filter(Boolean);

        if (requested.some((prefix) => !/^[ぁ-ゖ]{1,16}$/u.test(prefix)))
          throw new Error('Prefix must be 1..16 hiragana');

        const selected = [...(values.full ? PREFIXES : [])];

        for (const prefix of new Set(requested))
          if (!selected.some((p) => p.prefix === prefix))
            selected.push(
              PREFIXES.find((p) => p.prefix === prefix) ?? {
                prefix,
                status: 'target',
                verification: 'unconfirmed',
                reason: '明示された検索範囲',
              },
            );

        if (!selected.length) throw new Error('Provide at least one prefix');

        const seedPage = Number(values['seed-page'] ?? 1);

        if (!Number.isSafeInteger(seedPage) || seedPage < 1)
          throw new Error('Invalid seed page');
        if (kanjiCommand && seedPage !== 1)
          throw new Error('漢字収集はページ1から開始してください');

        run = createRun(selected, {
          full: Boolean(values.full),
          seedPage,
          kind: kanjiCommand ? 'kanji' : 'kotoba',
        });

        if (kanjiCommand) {
          if (values.base) {
            const base = await loadDictionary(values.base, { kanji: true });
            const source = await readJSON(
              path.join(path.dirname(values.base), 'manifest.json'),
            );

            if (source.sha256 !== hash(base.body))
              throw new Error('漢字基準辞書のハッシュが一致しません');

            run.base = {
              runId: source.runId,
              sha256: source.sha256,
              dictionaryKeys: Object.keys(base.dictionary.entries).length,
              imageKeys: Object.keys(base.dictionary.images ?? {}).length,
            };
            const { contexts, aliases } = base;
            if (contexts.body) run.contexts = contexts.dictionary;
            if (aliases.body) run.aliases = aliases.dictionary;
            if (source.coverage?.audit)
              run.coverageAudit = source.coverage.audit;
            run.baseRecords = Object.entries(base.dictionary.entries).flatMap(
              ([character, candidates]) =>
                candidates.map(({ path }) => ({
                  character,
                  path,
                  rawDisplay: character,
                  source: { kind: 'published-snapshot', ...run.base },
                })),
            );
            run.baseRecords.push(
              ...Object.entries(base.dictionary.images ?? {}).flatMap(
                ([imageKey, candidates]) =>
                  candidates.map(({ path }) => ({
                    imageKey,
                    path,
                    source: { kind: 'published-snapshot', ...run.base },
                  })),
              ),
            );
          }

          await writeJSON(path.join(runDirectory(run.runId), 'run.json'), run);
          print({ runId: run.runId, kind: 'kanji' });
        } else {
          if (values.base) throw new Error('--baseは漢字収集専用です');

          run.verifiedVariants = await readJSON(
            path.join(local, 'verified-variants.json'),
            [],
          );
        }

        if (values['from-survey']) {
          const surveyDirectory = path.join(local, 'survey');

          for (const file of await fs.readdir(surveyDirectory)) {
            if (!file.endsWith('.json')) continue;

            const evidence = await readJSON(path.join(surveyDirectory, file));
            const url = new URL(evidence.url);

            if (
              url.pathname !== '/search' ||
              evidence.status !== 200 ||
              url.searchParams.get(kanjiCommand ? 'ky' : 'wy') !== '1'
            )
              continue;

            const prefix = url.searchParams.get('k');

            if (!selected.some((p) => p.prefix === prefix)) continue;

            const page = (kanjiCommand ? kanjiReadingPage : searchPage)(
              url,
              prefix,
            );

            addPage(run, prefix, page);

            const stem = jobStem(prefix, page);
            const html = await fs.readFile(
              path.join(surveyDirectory, evidence.bodyFile),
              'utf8',
            );

            if (hash(html) !== evidence.bodyHash)
              throw new Error('Survey hash mismatch');

            const job = run.queue.find(
              (j) => j.prefix === prefix && j.page === page,
            );

            if (job.bodyHash) {
              if (job.bodyHash !== evidence.bodyHash)
                throw new Stop('同じ検索ページの保存応答が一致しません');

              continue;
            }

            const directory = runDirectory(run.runId);

            await writeJSON(path.join(directory, `${stem}.response.json`), {
              ...evidence,
              body: html,
            });
            await atomicWrite(path.join(directory, `${stem}.html`), html);
            Object.assign(job, {
              state: 'inflight',
              bodyFile: `${stem}.html`,
              bodyHash: evidence.bodyHash,
            });
            if (kanjiCommand)
              await writeJSON(path.join(directory, 'run.json'), run);
          }

          // 要求枠を消費する前に、取り込んだ証跡をすべてオフラインで処理する。
          run.queue.sort(
            (a, b) => Number(Boolean(b.bodyFile)) - Number(Boolean(a.bodyFile)),
          );
        }

        await writeJSON(path.join(runDirectory(run.runId), 'run.json'), run);
        if (!kanjiCommand) print({ runId: run.runId });
      } else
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
