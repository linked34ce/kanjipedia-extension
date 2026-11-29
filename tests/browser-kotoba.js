import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { JSDOM } from 'jsdom';
import { buildExtension } from '../scripts/build.js';
import { root } from '../scripts/dictionary.js';
import { hash, readJSON, writeJSON } from '../collector/store.js';
import { verifyKanjiSeed } from '../collector/kanji-seed.js';
import { highlightPixels } from './helpers/highlight.js';

const origin = 'https://www.kanjipedia.jp';
const url = `${origin}/kotoba/0007016000`;
const evidenceMode = process.argv.includes('--evidence');
const extensionIndex = process.argv.indexOf('--extension');
const temporary = await fs.mkdtemp(
  path.join(os.tmpdir(), 'kanjipedia-kotoba-browser-'),
);
const artifacts = path.join(root, 'artifacts');
const label = evidenceMode ? 'kotoba-evidence' : 'kotoba-synthetic';
const expected = [
  { text: '螺', href: `${origin}/kanji/0007015300` },
  { text: '旋', href: `${origin}/kanji/0004072600` },
];
const variants = new Map([
  [
    `${origin}/kotoba/0001829400`,
    {
      markup: '<sup>△</sup>芸える',
      reading: 'う－える',
      sidebar:
        '<div id="kotobaOyajiSection"><p id="kotobaOyaji"><a href="/kanji/0001828800">芸</a></p></div>',
      links: [{ text: '芸', href: `${origin}/kanji/0001828800` }],
      savedArticle: true,
      interactionText: '芸',
    },
  ],
  [
    `${origin}/kotoba/0000120200`,
    {
      markup:
        '〈<sup>▲</sup>伊<sup>▲</sup>弉諾尊〉・〈<sup>▲</sup>伊邪那岐命〉',
      reading: 'いざなぎのみこと',
      links: [
        { text: '伊', href: `${origin}/kanji/0000119800` },
        { text: '弉', href: `${origin}/kanji/0004233000` },
        { text: '諾', href: `${origin}/kanji/0004539500` },
        { text: '尊', href: `${origin}/kanji/0004383300` },
        { text: '伊', href: `${origin}/kanji/0000119800` },
        { text: '邪', href: `${origin}/kanji/0002993400` },
        { text: '那', href: `${origin}/kanji/0005370300` },
        { text: '岐', href: `${origin}/kanji/0001193400` },
        { text: '命', href: `${origin}/kanji/0006674800` },
      ],
      savedArticle: true,
      interactionText: '弉',
    },
  ],
  [
    `${origin}/kotoba/0000120300`,
    {
      markup:
        '〈<sup>▲</sup>伊<sup>▲</sup>弉<sup>▲</sup>冉尊〉・〈<sup>▲</sup>伊邪那美命〉',
      reading: 'いざなみのみこと',
      links: [
        { text: '伊', href: `${origin}/kanji/0000119800` },
        { text: '弉', href: `${origin}/kanji/0004233000` },
        { text: '冉', href: `${origin}/kanji/0004130200` },
        { text: '尊', href: `${origin}/kanji/0004383300` },
        { text: '伊', href: `${origin}/kanji/0000119800` },
        { text: '邪', href: `${origin}/kanji/0002993400` },
        { text: '那', href: `${origin}/kanji/0005370300` },
        { text: '美', href: `${origin}/kanji/0005867600` },
        { text: '命', href: `${origin}/kanji/0006674800` },
      ],
      savedArticle: true,
      interactionText: '弉',
    },
  ],
  [
    `${origin}/kotoba/0000000011`,
    {
      markup: '<sup>▲</sup>唹<sup>▲</sup>囮',
      reading: '合成の読み',
      links: [
        { text: '唹', href: `${origin}/kanji/0000501600` },
        { text: '囮', href: `${origin}/kanji/0000644700` },
      ],
    },
  ],
  [
    `${origin}/kotoba/0001857000`,
    {
      markup: '<sup>△</sup>欠<sup>▲</sup>缺',
      reading: 'ケンケツ',
      links: [
        { text: '欠', href: `${origin}/kanji/0001854000` },
        { text: '缺', href: `${origin}/kanji/0001854000` },
      ],
      savedArticle: true,
      interactionText: '缺',
    },
  ],
  [
    `${origin}/kotoba/0002306400`,
    {
      markup: '<sup>▲</sup>膏<sup>▲</sup>肓',
      reading: 'コウコウ',
      links: [
        { text: '膏', href: `${origin}/kanji/0002305500` },
        { text: '肓', href: `${origin}/kanji/0002189900` },
      ],
      savedArticle: true,
      interactionText: '肓',
    },
  ],
  [
    `${origin}/kotoba/0000000006`,
    {
      markup: '國藝叱填頬剥 國󠄀',
      links: [
        { text: '國', href: `${origin}/kanji/0002372600` },
        { text: '藝', href: `${origin}/kanji/0001828800` },
        { text: '叱', href: `${origin}/kanji/0002920800` },
        { text: '填', href: `${origin}/kanji/0005071500` },
        { text: '頬', href: `${origin}/kanji/0006464900` },
        { text: '剥', href: `${origin}/kanji/0005630600` },
      ],
    },
  ],
  [
    `${origin}/kotoba/0000462900`,
    {
      markup: '園芸',
      reading: 'エンゲイ',
      links: [
        { text: '園', href: `${origin}/kanji/0000462400` },
        { text: '芸', href: `${origin}/kanji/0001828800` },
      ],
      collision: true,
    },
  ],
  [
    `${origin}/kotoba/0000365800`,
    {
      markup: '<sup>▲</sup>芸閣',
      reading: 'ウンカク',
      sidebar:
        '<div id="kotobaOyajiSection"><p id="kotobaOyaji"><a href="/kanji/0000365500">芸</a></p></div>',
      links: [
        { text: '芸', href: `${origin}/kanji/0000365500` },
        { text: '閣', href: `${origin}/kanji/0000910200` },
      ],
      collision: true,
    },
  ],
  [
    `${origin}/kotoba/0000098300`,
    {
      markup: '〈安芸〉',
      reading: 'あき',
      links: [
        { text: '安', href: `${origin}/kanji/0000097800` },
        { text: '芸', href: `${origin}/kanji/0001828800` },
      ],
      collision: true,
    },
  ],
  [
    `${origin}/kotoba/0000000001`,
    {
      markup:
        '〈螺旋〉・螺に旋る 螺󠄀𠮷󠄀﨑󠄀葛󠄀<sup>▲</sup><a href="/existing">旋</a>',
      links: [expected[0], expected[1], expected[0], expected[1]],
    },
  ],
  [
    `${origin}/kotoba/0000000002`,
    { markup: '螺<!-- 分割されたIVS -->󠄀旋', links: [expected[1]] },
  ],
  [
    `${origin}/kotoba/0000000003`,
    { markup: '螺<ruby>旋<rt>せん</rt></ruby>', links: [] },
  ],
  [`${origin}/kotoba/0000000004`, { markup: '白󠄀未󠄀々𠮷󠄀﨑󠄀葛󠄀', links: [] }],
  [`${origin}/kotoba/invalid`, { markup: '螺旋', links: [] }],
  [
    `${origin}/kotoba/0000000005`,
    {
      markup: '亜阿螺旋',
      links: [
        { text: '亜', href: `${origin}/kanji/0000000500` },
        { text: '阿', href: `${origin}/kanji/0000002900` },
        expected[0],
        expected[1],
      ],
    },
  ],
]);

async function saved(url) {
  const directory = path.join(root, '.local/survey');
  const source = await readJSON(path.join(directory, `${hash(url)}.json`));
  const body = await fs.readFile(path.join(directory, source.bodyFile), 'utf8');

  assert.equal(source.status, 200);
  assert.equal(source.bodyHash, hash(body));

  return body;
}

try {
  await fs.mkdir(artifacts, { recursive: true });

  let fixture = `<!doctype html><meta charset="utf-8"><title>合成fixture 螺旋</title>
    <style>body{font:20px serif;padding:30px} #kotobaArea>p{font:60px/1.2 serif;letter-spacing:.2em;color:#333} #kotobaArea>.kotobaYomi{font-size:20px} sup{font-size:45%} a{font:12px sans-serif;color:red}</style>
    <h3>螺旋</h3><div id="kotobaArea"><p><sup>▲</sup>螺旋</p><p class="kotobaYomi">ラセン</p></div><section id="other">螺旋・説明と関連語</section>`;
  const styles = new Map();

  if (evidenceMode) {
    await verifyKanjiSeed(path.join(root, '.local/survey'));

    const dom = new JSDOM(await saved(url));

    try {
      // 保存本文を使用し、サイトのスクリプトは実行しない。全通信は下記ルートで遮断する。
      dom.window.document
        .querySelectorAll('script,iframe,object,embed')
        .forEach((node) => node.remove());
      fixture = dom.serialize();
    } finally {
      dom.window.close();
    }

    for (const name of ['reset', 'common', 'pages', 'sp']) {
      const cssURL = `${origin}/common/css/${name}.css`;

      styles.set(cssURL, await saved(cssURL));
    }

    for (const [variantURL, variant] of variants) {
      if (!variant.collision && !variant.savedArticle) continue;
      const dom = new JSDOM(await saved(variantURL));
      try {
        dom.window.document
          .querySelectorAll('script,iframe,object,embed')
          .forEach((node) => node.remove());
        variant.html = dom.serialize();
      } finally {
        dom.window.close();
      }
    }
  }

  const extension =
    extensionIndex < 0
      ? path.join(temporary, 'extension')
      : path.resolve(process.argv[extensionIndex + 1]);
  const build =
    extensionIndex < 0
      ? await buildExtension({ output: extension })
      : { extension };

  async function check(enabled) {
    const context = await chromium.launchPersistentContext(
      path.join(temporary, enabled ? 'enabled' : 'baseline'),
      {
        channel: 'chromium',
        headless: true,
        viewport: { width: 1100, height: 800 },
        args: [
          '--disable-background-networking',
          '--host-resolver-rules=MAP * ~NOTFOUND',
          ...(enabled
            ? [
                `--disable-extensions-except=${extension}`,
                `--load-extension=${extension}`,
              ]
            : ['--disable-extensions']),
        ],
      },
    );

    try {
      const requests = [],
        errors = [];
      const contexts = new Map();

      await context.route('**/*', (route) => {
        const requestURL = route.request().url();

        requests.push(requestURL);

        if (requestURL === url)
          return route.fulfill({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            body: fixture,
          });
        if (variants.has(requestURL))
          return route.fulfill({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            body:
              variants.get(requestURL).html ??
              `<meta charset="utf-8"><div id="kotobaArea"><p>${variants.get(requestURL).markup}</p><p class="kotobaYomi">${variants.get(requestURL).reading ?? 'ラセン'}</p></div>${variants.get(requestURL).sidebar ?? ''}`,
          });
        if (styles.has(requestURL))
          return route.fulfill({
            status: 200,
            contentType: 'text/css',
            body: styles.get(requestURL),
          });
        if (
          [
            ...expected,
            ...[...variants.values()].flatMap((variant) => variant.links),
          ].some((entry) => entry.href === requestURL)
        )
          return route.fulfill({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            body: '<title>合成の遷移先</title><ul><li><h4><img alt="下つき" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></h4><div><p>白亜(ハクア)</p></div></li></ul>',
          });

        return route.abort();
      });

      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);

      page.on('pageerror', (error) => errors.push(error.message));
      cdp.on('Runtime.exceptionThrown', (event) =>
        errors.push(event.exceptionDetails.text),
      );
      cdp.on('Runtime.executionContextCreated', ({ context }) =>
        contexts.set(context.id, context),
      );
      cdp.on('Runtime.executionContextDestroyed', ({ executionContextId }) =>
        contexts.delete(executionContextId),
      );
      cdp.on('Runtime.executionContextsCleared', () => contexts.clear());
      await cdp.send('Runtime.enable');

      async function isolatedValue(expression) {
        const isolated = [...contexts.values()].find((entry) =>
          entry.origin.startsWith('chrome-extension://'),
        );

        assert.ok(isolated, '拡張の分離実行環境が読み込まれる');

        return (
          await cdp.send('Runtime.evaluate', {
            expression,
            contextId: isolated.id,
            returnByValue: true,
          })
        ).result.value;
      }

      const start = performance.now();

      await page.goto(url);
      if (enabled)
        await page.locator('a[data-kanjipedia-kanji]').first().waitFor();
      await page.waitForLoadState('networkidle');

      const initializationMs = performance.now() - start;
      const state = await page.evaluate(() => {
        const heading = document.querySelector(
          '#kotobaArea > p:not(.kotobaYomi)',
        );
        const style = getComputedStyle(heading);
        const typography = (style) =>
          Object.fromEntries(
            [
              'fontFamily',
              'fontSize',
              'fontWeight',
              'fontStyle',
              'lineHeight',
              'letterSpacing',
              'color',
            ].map((key) => [key, style[key]]),
          );
        const range = document.createRange();

        range.selectNodeContents(heading);

        return {
          text: heading.textContent,
          height: heading.getBoundingClientRect().height,
          textWidth: range.getBoundingClientRect().width,
          typography: typography(style),
          sup: [...heading.querySelectorAll('sup')].map(
            (node) => node.outerHTML,
          ),
          reading: document.querySelector('.kotobaYomi').outerHTML,
          other: [
            ...document.querySelectorAll(
              'h3, #kotobaExplanationSection, #kotobaOyajiSection, #additionalInformation, #other',
            ),
          ].map((node) => node.outerHTML),
          links: [...heading.querySelectorAll('a[data-kanjipedia-kanji]')].map(
            (node) => ({
              text: node.textContent,
              href: node.href,
              target: node.target,
              typography: typography(getComputedStyle(node)),
              highlight: getComputedStyle(node, '::before').backgroundImage,
            }),
          ),
        };
      });
      const initialRequests = [...requests].sort();

      await page.screenshot({
        path: path.join(
          artifacts,
          `${label}-${enabled ? 'enabled' : 'baseline'}.png`,
        ),
        fullPage: true,
      });

      let metrics;

      if (enabled) {
        assert.deepEqual(
          state.links.map(({ text, href }) => ({ text, href })),
          expected,
        );
        for (const entry of state.links) {
          assert.equal(entry.target, '');
          assert.deepEqual(entry.typography, state.typography);
          assert.ok(entry.highlight.includes('rgb(214, 233, 250)'));
        }
        assert.equal((await highlightPixels(page)).readingColorPixels, 0);

        metrics = await isolatedValue(
          'globalThis.__KANJIPEDIA_KANJI_METRICS__',
        );
        assert.equal(
          await isolatedValue('typeof globalThis.__KANJIPEDIA_DATA__'),
          'undefined',
        );
        const first = page.locator('a[data-kanjipedia-kanji]').first();

        await first.hover();
        assert.ok(
          (
            await first.evaluate(
              (node) => getComputedStyle(node, '::before').backgroundImage,
            )
          ).includes('rgb(190, 218, 243)'),
        );
        await page.mouse.move(1099, 799);
        await first.focus();
        await page.keyboard.press('Tab');
        assert.equal(
          await page.evaluate(() => document.activeElement.textContent),
          '旋',
        );
        assert.ok(
          (
            await page
              .locator('a[data-kanjipedia-kanji]')
              .nth(1)
              .evaluate(
                (node) => getComputedStyle(node, '::before').backgroundImage,
              )
          ).includes('rgb(78, 124, 166)'),
        );
        assert.equal((await highlightPixels(page)).readingColorPixels, 0);
        await page.keyboard.press('Shift+Tab');
        assert.equal(
          await page.evaluate(() => document.activeElement.textContent),
          '螺',
        );

        await page.emulateMedia({ forcedColors: 'active' });
        await page.keyboard.press('Tab');
        assert.deepEqual(
          await page.evaluate(() => {
            const link = document.activeElement;
            const style = getComputedStyle(link);

            return {
              text: link.textContent,
              underline: style.textDecorationLine,
              outline: style.outlineStyle,
              outlineWidth: style.outlineWidth,
            };
          }),
          {
            text: '旋',
            underline: 'underline',
            outline: 'solid',
            outlineWidth: '2px',
          },
          '強制カラー時もTabで移動した漢字リンクに下線とフォーカス枠を表示する',
        );
        await page.emulateMedia({ forcedColors: 'none' });

        // 各文字でクリックとEnterの両方を確認し、遷移後に既存機能の読込みも確かめる。
        for (const [index, entry] of expected.entries()) {
          for (const action of ['click', 'Enter']) {
            const anchor = page.locator('a[data-kanjipedia-kanji]').nth(index);
            const pageCount = context.pages().length;

            if (action === 'Enter') await anchor.focus();
            await Promise.all([
              page.waitForURL(entry.href),
              action === 'click'
                ? anchor.click()
                : page.keyboard.press('Enter'),
            ]);
            assert.equal(
              context.pages().length,
              pageCount,
              '同一タブで漢字へ移動する',
            );
            await page.locator('a[data-kanjipedia-link]').waitFor();
            assert.equal(
              await isolatedValue(
                'typeof globalThis.__KANJIPEDIA_KANJI_DATA__',
              ),
              'undefined',
            );
            assert.equal(
              await page
                .locator('a[data-kanjipedia-link]')
                .getAttribute('href'),
              `${origin}/kotoba/0005614200`,
            );
            await page.goto(url);
            await page.locator('a[data-kanjipedia-kanji]').first().waitFor();
          }
        }

        const script = await fs.readFile(
          path.join(extension, 'kotoba.js'),
          'utf8',
        );
        const isolated = [...contexts.values()].find((entry) =>
          entry.origin.startsWith('chrome-extension://'),
        );

        await cdp.send('Runtime.evaluate', {
          expression: script,
          contextId: isolated.id,
        });
        assert.equal(
          await isolatedValue('globalThis.__KANJIPEDIA_KANJI_METRICS__.count'),
          0,
        );
        assert.equal(await page.locator('a[data-kanjipedia-kanji]').count(), 2);
      }

      assert.deepEqual(errors, []);

      const variantStates = [];

      for (const [variantURL, variant] of variants) {
        const before = requests.length;

        await page.goto(variantURL);
        await page.waitForLoadState('networkidle');

        const observation = await page.evaluate(() => {
          const heading = document.querySelector('#kotobaArea > p');

          return {
            text: heading.textContent,
            height: heading.getBoundingClientRect().height,
            typography: [
              'fontFamily',
              'fontSize',
              'lineHeight',
              'letterSpacing',
            ].map((key) => getComputedStyle(heading)[key]),
            sup: [...heading.querySelectorAll('sup')].map(
              (node) => node.outerHTML,
            ),
            reading: document.querySelector('.kotobaYomi').outerHTML,
            sidebar:
              document.querySelector('#kotobaOyajiSection')?.outerHTML ?? '',
            originalLinks: [
              ...heading.querySelectorAll('a:not([data-kanjipedia-kanji])'),
            ].map((node) => node.outerHTML),
            links: [
              ...heading.querySelectorAll('a[data-kanjipedia-kanji]'),
            ].map((node) => ({ text: node.textContent, href: node.href })),
            nestedLinks: heading.querySelectorAll('a a').length,
          };
        });

        assert.deepEqual(
          observation.links,
          enabled ? variant.links : [],
          variantURL,
        );
        assert.equal(observation.nestedLinks, 0);
        variantStates.push({
          url: variantURL,
          ...observation,
          requests: requests.slice(before).sort(),
        });

        if (variant.collision || variant.savedArticle) {
          await page.screenshot({
            path: path.join(
              artifacts,
              `${label}-${new URL(variantURL).pathname.split('/').at(-1)}-${enabled ? 'enabled' : 'baseline'}.png`,
            ),
          });
          if (enabled) {
            // 衝突字と確認済み別表記で、マウスとキーボードから同じタブへ移動する。
            const index = variant.links.findIndex(
              (entry) => entry.text === (variant.interactionText ?? '芸'),
            );
            for (const action of ['click', 'Enter']) {
              const anchor = page
                .locator('a[data-kanjipedia-kanji]')
                .nth(index);
              const pageCount = context.pages().length;
              if (action === 'Enter') await anchor.focus();
              await Promise.all([
                page.waitForURL(variant.links[index].href),
                action === 'click'
                  ? anchor.click()
                  : page.keyboard.press('Enter'),
              ]);
              assert.equal(context.pages().length, pageCount);
              await page.locator('a[data-kanjipedia-link]').waitFor();
              await page.goto(variantURL);
              await page.locator('a[data-kanjipedia-kanji]').first().waitFor();
            }
          }
        }
      }

      assert.deepEqual(errors, []);

      return {
        requests: initialRequests,
        errors,
        state,
        initializationMs,
        metrics,
        variants: variantStates,
      };
    } finally {
      await context.close();
    }
  }

  const baseline = await check(false);
  const enabled = await check(true);

  for (const key of [
    'text',
    'height',
    'textWidth',
    'typography',
    'sup',
    'reading',
    'other',
  ])
    assert.deepEqual(
      enabled.state[key],
      baseline.state[key],
      `${key}を保持する`,
    );
  assert.deepEqual(
    enabled.requests,
    baseline.requests,
    '操作前の要求全体を比較し、先読みも検出する',
  );
  for (let index = 0; index < variants.size; index++) {
    for (const key of [
      'text',
      'height',
      'typography',
      'sup',
      'reading',
      'sidebar',
      'originalLinks',
      'requests',
    ])
      assert.deepEqual(
        enabled.variants[index][key],
        baseline.variants[index][key],
        `${key}を保持する`,
      );
  }

  const report = {
    fixture: evidenceMode
      ? 'saved HTML and CSS; scripts removed; network blocked'
      : 'synthetic; network blocked',
    build,
    baseline,
    enabled,
    addedHTTP: enabled.requests.length - baseline.requests.length,
    manualLiveCheck: false,
  };

  await writeJSON(path.join(artifacts, `${label}-report.json`), report);
  console.log(
    JSON.stringify(
      {
        fixture: report.fixture,
        build,
        addedHTTP: report.addedHTTP,
        errors: enabled.errors,
        typography: enabled.state.typography,
        metrics: enabled.metrics,
        initializationMs: enabled.initializationMs,
      },
      null,
      2,
    ),
  );
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}
