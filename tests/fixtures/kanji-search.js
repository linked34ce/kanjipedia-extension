// 検索条件・見出しだけを合成し、サイトの本文は含めない。
export const kanjiRow = (character = '亜', id = '0000000500') =>
  `<li><a href="/kanji/${id}">${character}</a><ul><li>合成の読み</li></ul></li>`;

export function kanjiSearchFixture({
  prefix = 'あ',
  page = 1,
  total = 1,
  last = 1,
  rows = kanjiRow(),
} = {}) {
  return `<ul id="resultCondition"><li>検索ワード：${prefix}</li><li>絞り込み：「漢字のよみ」</li><li>検索条件：「～で始まる」</li></ul>
    <p id="resultCount">漢字一字：${total}件</p>${
      total === 0
        ? '<p class="searchHit0">検索内容に一致するデータがありません。</p>'
        : `<ul id="resultKanjiList">${rows}</ul><div class="pagerSection"><li class="pageOn current"><a>${page}</a></li><a href="/search?k=${prefix}&amp;ky=1&amp;sk=leftHand&amp;page=${last}" rel="last">最後</a></div>`
    }`;
}
