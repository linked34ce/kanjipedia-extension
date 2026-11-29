const scopes = new Set([
  'parent-index',
  'grade-2-10',
  'grade-1-pre1',
  'variant-spellings',
  'ivs',
]);

// 生証跡を持つローカル記録から、辞書ハッシュに結び付いた検証要約だけを公開する。
export function publicCoverageAudit(value, dictionarySha256, aliasesSha256) {
  if (
    !value ||
    value.dictionarySha256 !== dictionarySha256 ||
    value.aliasesSha256 !== aliasesSha256 ||
    (aliasesSha256 !== undefined && !/^[a-f0-9]{64}$/.test(aliasesSha256)) ||
    !/^[a-f0-9]{64}$/.test(dictionarySha256) ||
    typeof value.checkedAt !== 'string' ||
    !Number.isFinite(Date.parse(value.checkedAt)) ||
    !Array.isArray(value.checks) ||
    value.checks.length > scopes.size ||
    new Set(value.checks.map((c) => c?.scope)).size !== value.checks.length ||
    !Array.isArray(value.missing) ||
    !value.missing.every(
      (s) => typeof s === 'string' && s.length > 0 && s.length <= 512,
    )
  )
    throw new Error('網羅性の検証要約または辞書ハッシュが不正です');
  const checks = value.checks.map((check) => {
    if (
      !check ||
      !scopes.has(check.scope) ||
      !['verified', 'incomplete', 'unverified'].includes(check.status)
    )
      throw new Error('網羅性の検証範囲・状態が不正です');
    let source;
    try {
      source = new URL(check.source);
    } catch {
      throw new Error('網羅性の検証出典が不正です');
    }
    if (
      source.protocol !== 'https:' ||
      source.username ||
      source.password ||
      source.port ||
      ![
        'www.kanjipedia.jp',
        'www.kanken.or.jp',
        'faq-kanken.dga.jp',
        'kanji.jitenon.jp',
      ].includes(source.hostname)
    )
      throw new Error('網羅性の検証出典が不正です');
    const result = {
      scope: check.scope,
      status: check.status,
      source: check.source,
    };
    for (const key of [
      'referenceItems',
      'matchedItems',
      'unresolvedItems',
      'additionalItems',
      'observedIVS',
    ]) {
      if (check[key] === undefined) continue;
      if (!Number.isSafeInteger(check[key]) || check[key] < 0)
        throw new Error('網羅性の検証件数が不正です');
      result[key] = check[key];
    }
    if (
      check.status === 'verified' &&
      (!Number.isSafeInteger(result.referenceItems) ||
        result.referenceItems !== result.matchedItems ||
        result.unresolvedItems !== 0 ||
        (result.additionalItems ?? 0) !== 0)
    )
      throw new Error('網羅性の検証完了と件数が一致しません');
    for (const key of ['edition', 'note']) {
      if (check[key] === undefined) continue;
      if (
        typeof check[key] !== 'string' ||
        !check[key] ||
        check[key].length > 512
      )
        throw new Error('網羅性の検証説明が不正です');
      result[key] = check[key];
    }
    return result;
  });
  return {
    dictionarySha256,
    ...(aliasesSha256 ? { aliasesSha256 } : {}),
    checkedAt: value.checkedAt,
    checks,
    missing: [...value.missing],
  };
}
