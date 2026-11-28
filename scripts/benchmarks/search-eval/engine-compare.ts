import baseline from './baseline-report.json' with { type: 'json' }
import { canonicalUrl, clusterNewsResults, createSearchOrchestrator } from './app-source.ts'
import { evaluateInstantAnswerQuery, evaluateLocalIntentQuery } from './classifiers.ts'
import { BUCKET_COUNTS, GOLDEN_QUERIES } from './dataset.ts'
import { coverageProviderLists, historicalProviderLists } from './engine-fixtures.ts'
import { BENCHMARK_SERP_FIXTURES } from './fixtures.ts'
import { HeuristicJudge } from './judges.ts'
import { canonicalDuplicateRate, isKnownSlopUrl, ndcgAtK, reciprocalRank } from './metrics.ts'
import type { EvalSerpResult, GoldenQuery } from './types.ts'

const limit = 10
const providers = ['primary', 'brave', 'exa'] as const
const evaluationTime = Date.parse('2026-11-28T12:00:00Z')
type ProviderLists = readonly EvalSerpResult[][]
type RankMetrics = ReturnType<typeof rankMetrics>

const round = (value: number) => Number(value.toFixed(4))
const mean = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length

function fixtureEngine(lists: ProviderLists, deferRanking = false) {
  return createSearchOrchestrator({
    providers: providers.map((id, index) => ({
      id,
      index: id,
      async search() {
        return { results: lists[index]! }
      },
    })),
    deferRanking,
    enrichers: false,
    clock: () => evaluationTime,
  })
}

async function runEngine(query: GoldenQuery, lists: ProviderLists, deferRanking = false) {
  const category = query.category ?? 'web'
  const { results, providers: used, failedProviders } = await fixtureEngine(lists, deferRanking)({
    query: query.query, category, limit, mode: 'blended',
  })
  if (used.length !== providers.length || failedProviders.length) {
    throw new Error(`Fixture providers did not complete for ${query.id}`)
  }
  return deferRanking && category === 'news' ? clusterNewsResults(results) : results
}

function rankMetrics(results: readonly EvalSerpResult[], grades: readonly number[], slop: readonly boolean[], ideal?: readonly number[]) {
  return {
    ndcgAt10: ndcgAtK(grades, limit, ideal),
    mrr: reciprocalRank(grades, 2),
    antiSlopPrecision: grades.length ? slop.filter(value => !value).length / grades.length : 0,
    zeroResultRate: Number(!results.length),
    canonicalDedupRate: canonicalDuplicateRate(results),
  }
}

function compare(baselineValue: number | null, candidate: number) {
  return {
    baseline: baselineValue === null ? null : round(baselineValue),
    candidate: round(candidate),
    delta: baselineValue === null ? null : round(candidate - baselineValue),
  }
}

function signTest(increased: number, decreased: number) {
  const discordant = increased + decreased
  let term = 2 ** -discordant
  let lowerTail = term
  for (let i = 1; i <= Math.min(increased, decreased); i += 1) {
    term *= (discordant - i + 1) / i
    lowerTail += term
  }
  return Math.min(1, 2 * lowerTail)
}

function pairedComparison(baselines: number[], candidates: number[]) {
  const changes = candidates.map((value, i) => value - baselines[i]!)
  const increased = changes.filter(change => change > 1e-10).length
  const decreased = changes.filter(change => change < -1e-10).length
  return {
    ...compare(mean(baselines), mean(candidates)),
    increased, decreased, unchanged: changes.length - increased - decreased,
    pValue: signTest(increased, decreased),
  }
}

function compareRankMetrics(baselines: RankMetrics[], candidates: RankMetrics[]) {
  const metric = (key: keyof RankMetrics) => pairedComparison(baselines.map(row => row[key]), candidates.map(row => row[key]))
  return {
    ndcgAt10: metric('ndcgAt10'),
    mrr: metric('mrr'),
    antiSlopPrecision: metric('antiSlopPrecision'),
    zeroResultRate: metric('zeroResultRate'),
    canonicalDedupRate: metric('canonicalDedupRate'),
  }
}

async function coverageComparison() {
  const samples = await Promise.all(GOLDEN_QUERIES.map(async (query, index) => {
    const lists = coverageProviderLists(query, index)
    const labels = new Map(lists.flat().map(hit => [canonicalUrl(hit.url), hit]))
    const ideal = [...labels.values()].map(hit => hit.grade)
    const [fused, ranked] = await Promise.all([runEngine(query, lists, true), runEngine(query, lists)])
    function score(results: EvalSerpResult[]) {
      const seen = new Set<string>()
      const slop: boolean[] = []
      const grades = results.slice(0, limit).map(hit => {
        const key = canonicalUrl(hit.url)!
        const label = labels.get(key)
        if (!label) throw new Error(`Missing fixture label for ${hit.url}`)
        slop.push(Boolean(label.slop))
        if (seen.has(key)) return 0
        seen.add(key)
        return label.grade
      })
      return rankMetrics(results.slice(0, limit), grades, slop, ideal)
    }
    return { bucket: query.bucket, baseline: score(lists[0]), fused: score(fused), ranked: score(ranked) }
  }))
  const match = (rows: typeof samples) => compareRankMetrics(rows.map(row => row.baseline), rows.map(row => row.ranked))
  return {
    queryCount: samples.length,
    source: 'authored scenarios with deterministic provider rank variation',
    metrics: match(samples),
    rerankerAblation: compareRankMetrics(samples.map(row => row.fused), samples.map(row => row.ranked)),
    byBucket: Object.fromEntries(Object.keys(BUCKET_COUNTS).map(bucket => {
      const rows = samples.filter(row => row.bucket === bucket)
      return [bucket, { queryCount: rows.length, metrics: match(rows) }]
    })),
  }
}

async function historicalFixtureComparison() {
  const judge = new HeuristicJudge()
  const byId = new Map(GOLDEN_QUERIES.map(query => [query.id, query]))
  const samples = await Promise.all(BENCHMARK_SERP_FIXTURES.map(async snapshot => {
    const query = byId.get(snapshot.queryId)!
    async function score(results: readonly EvalSerpResult[]) {
      const top = results.slice(0, limit)
      const judgments = await Promise.all(top.map(result => judge.judgeResult({ ...query, result })))
      const slop = top.map(item => isKnownSlopUrl(item.url, query.slopDomains))
      const metrics = rankMetrics(top, judgments.map(judgment => judgment.relevance), slop)
      return { ...metrics, slots: top.length, clean: slop.filter(value => !value).length }
    }
    const [before, after] = await Promise.all([
      score(snapshot.results), runEngine(query, historicalProviderLists(query.id)).then(score),
    ])
    return { bucket: query.bucket, before, after }
  }))
  const aggregate = (variant: 'before' | 'after') => {
    const rows = samples.map(row => row[variant])
    const adversarial = samples.filter(row => row.bucket === 'adversarial_slop').map(row => row[variant])
    return {
      ndcgAt10: mean(rows.map(row => row.ndcgAt10)),
      mrr: mean(adversarial.map(row => row.mrr)),
      adversarialNdcgAt10: mean(adversarial.map(row => row.ndcgAt10)),
      antiSlopPrecision: rows.reduce((n, row) => n + row.clean, 0) / rows.reduce((n, row) => n + row.slots, 0),
      zeroResultRate: mean(rows.map(row => row.zeroResultRate)),
      canonicalDedupRate: mean(rows.map(row => row.canonicalDedupRate)),
    }
  }
  return { queryCount: samples.length, replayedBaseline: aggregate('before'), candidate: aggregate('after') }
}

function compareClassifiers() {
  const original = baseline.deterministicBaseline
  const instant = GOLDEN_QUERIES.filter(query => query.bucket === 'instant').map(query => ({
    queryId: query.id, query: query.query, ...evaluateInstantAnswerQuery(query),
  }))
  const local = GOLDEN_QUERIES.filter(query => query.bucket === 'local').map(query => ({
    queryId: query.id, query: query.query, passed: evaluateLocalIntentQuery(query),
  }))
  function summarize(rows: typeof instant, legacyPassed: number, legacyTotal: number) {
    if (rows.length !== legacyTotal) throw new Error('Classifier dataset size differs from the Phase 0 report')
    const failures = rows.filter(row => !row.passed)
    const passed = rows.length - failures.length
    // Phase 0 retained the marginals only. Use the maximum feasible discordance,
    // which gives the largest two-sided exact McNemar p-value for these margins.
    const minOverlap = Math.max(0, passed + legacyPassed - legacyTotal)
    return {
      baselinePassed: legacyPassed, passed, total: rows.length, failures,
      maxPairedPValue: signTest(passed - minOverlap, legacyPassed - minOverlap),
    }
  }
  return {
    instant: summarize(instant, original.instantAnswerPassed, original.instantAnswerTotal),
    local: summarize(local, original.localIntentMatched, original.localIntentTotal),
  }
}

export async function compareEngine() {
  const [coverage, historical] = await Promise.all([coverageComparison(), historicalFixtureComparison()])
  const classifiers = compareClassifiers()
  const original = baseline.deterministicBaseline
  const after = historical.candidate
  return {
    generatedAt: new Date().toISOString(),
    mode: 'engine-compare',
    datasetSize: GOLDEN_QUERIES.length,
    buckets: BUCKET_COUNTS,
    phase0Commit: baseline.commit,
    historicalFixtures: {
      queryCount: historical.queryCount,
      mrrScope: 'adversarial_slop',
      adversarialNdcgAt10: compare(original.fixtureAdversarialSlopNdcgAt10, after.adversarialNdcgAt10),
      replayedBaseline: Object.fromEntries(Object.entries(historical.replayedBaseline).map(([key, value]) => [key, round(value)])),
    },
    phase0Comparison: {
      ndcgAt10: compare(original.fixtureNdcgAt10, after.ndcgAt10),
      mrr: compare(original.fixtureAdversarialSlopMrr, after.mrr),
      antiSlopPrecision: compare(1 - original.fixtureKnownSlopAt10Rate, after.antiSlopPrecision),
      instantAnswerAccuracy: compare(original.instantAnswerAccuracy, classifiers.instant.passed / classifiers.instant.total),
      localIntentAccuracy: compare(original.localIntentRecall, classifiers.local.passed / classifiers.local.total),
      zeroResultRate: compare(null, after.zeroResultRate),
      canonicalDedupRate: compare(original.fixtureCanonicalDuplicateRate, after.canonicalDedupRate),
    },
    classifiers,
    coverage,
  }
}
