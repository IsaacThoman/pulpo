import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BUCKET_COUNTS, GOLDEN_QUERIES } from './dataset.ts'
import { compareEngine } from './engine-compare.ts'
import { BENCHMARK_SERP_FIXTURES, CITATION_EVAL_CASES } from './fixtures.ts'
import { BasetenDecisionJudge, HeuristicJudge, OpenAICompatibleJudge } from './judges.ts'
import {
  canonicalDuplicateRate,
  canonicalizeUrl,
  isKnownSlopUrl,
  ndcgAtK,
  quadraticWeightedKappa,
  reciprocalRank,
  spearmanCorrelation,
  summarizeLatencies,
} from './metrics.ts'
import { compareJudges, deriveLiveQueryCostMicros, evaluateInstantAnswerQuery, evaluateLocalIntentQuery, fetchLiveSnapshots, runScorecard } from './run.ts'
import type { GoldenQuery, SearchEvalVariant } from './types.ts'

describe('search-eval golden dataset', () => {
  it('contains at least 250 unique queries spanning all 8 buckets', () => {
    assert.ok(GOLDEN_QUERIES.length >= 250, `Expected >=250 queries, got ${GOLDEN_QUERIES.length}`)
    const ids = new Set(GOLDEN_QUERIES.map(q => q.id))
    assert.equal(ids.size, GOLDEN_QUERIES.length, 'Query IDs must be unique')
    const queries = new Set(GOLDEN_QUERIES.map(q => q.query.toLowerCase()))
    assert.equal(queries.size, GOLDEN_QUERIES.length, 'Query texts must be unique')

    const expectedBuckets = [
      'navigational', 'factual', 'technical', 'academic',
      'news', 'local', 'instant', 'adversarial_slop',
    ]
    for (const bucket of expectedBuckets) {
      assert.ok((BUCKET_COUNTS[bucket] ?? 0) >= 30, `Bucket ${bucket} should have >=30 queries`)
    }
  })

  it('validates computed values and remote intent payloads with the app classifiers', () => {
    const testAnswer = (query: string, expected: Partial<GoldenQuery>) => evaluateInstantAnswerQuery({
      id: 'probe', bucket: 'instant', intentNote: '', query, ...expected,
    })

    assert.equal(testAnswer('sin(pi / 2)', { expectedInstantType: 'calculator', expectedInstantPattern: '^1$' }).passed, true)
    assert.equal(testAnswer('time in reykjavik', { expectedInstantType: 'time', expectedInstantExpressionPattern: '^Reykjavik$' }).actualLabel, 'World clock')
    assert.equal(testAnswer('define Ephemeral?', { expectedInstantType: 'dictionary', expectedInstantExpressionPattern: '^ephemeral$' }).passed, true)
    assert.equal(testAnswer('define recursion in programming', { expectedInstantType: 'dictionary' }).passed, false)
    assert.equal(testAnswer('$50 to eur', { expectedInstantType: 'currency', region: 'ca' }).actualText, '50 CAD -> EUR')
    assert.equal(testAnswer('¥75 to eur', { expectedInstantType: 'currency', region: 'cn' }).actualText, '75 CNY -> EUR')
    assert.equal(testAnswer('0.5 eth to usd', { expectedInstantType: 'currency' }).actualText, '0.5 ETH -> USD')
    assert.match(testAnswer('5 psi to kpa', { expectedInstantType: 'unit_conversion' }).actualText!, /34\.47/)
    assert.match(testAnswer('timer 5 min', { expectedInstantType: 'timer' }).actualText!, /"seconds":300/)
    assert.match(testAnswer('roll 2d20+3', { expectedInstantType: 'dice' }).actualText!, /"count":2,"sides":20,"modifier":3/)
    assert.equal(evaluateLocalIntentQuery({
      id: 'probe', bucket: 'local', intentNote: '', query: 'coffee near me', expectLocalIntent: false,
    }), false)
    assert.equal(evaluateLocalIntentQuery({
      id: 'probe', bucket: 'local', intentNote: '', query: 'calories in pizza near me', expectLocalIntent: false,
    }), true)
  })
})

describe('search-eval overhaul comparison', () => {
  it('measures paired ranking and classifier lift across the golden dataset', async () => {
    const { coverage, phase0Comparison, classifiers } = await compareEngine()
    assert.equal(coverage.queryCount, GOLDEN_QUERIES.length)
    for (const [bucket, queryCount] of Object.entries(BUCKET_COUNTS)) {
      assert.equal(coverage.byBucket[bucket]?.queryCount, queryCount)
    }
    assert.ok(coverage.metrics.ndcgAt10.delta! > 0.1)
    assert.ok(coverage.metrics.mrr.delta! > 0.05)
    assert.ok(coverage.metrics.antiSlopPrecision.delta! > 0.05)
    assert.ok(coverage.rerankerAblation.ndcgAt10.delta! > 0.02)
    assert.ok(coverage.rerankerAblation.antiSlopPrecision.delta! > 0.02)
    for (const group of [coverage.metrics, coverage.rerankerAblation]) {
      for (const metric of ['ndcgAt10', 'mrr', 'antiSlopPrecision'] as const) {
        assert.ok(group[metric].pValue < 0.01, `${metric} requires a paired effect on the fixture suite`)
      }
    }
    assert.ok(coverage.metrics.zeroResultRate.baseline! > 0)
    assert.equal(coverage.metrics.zeroResultRate.candidate, 0)
    assert.ok(coverage.metrics.canonicalDedupRate.baseline! > 0)
    assert.equal(coverage.metrics.canonicalDedupRate.candidate, 0)
    assert.ok(phase0Comparison.ndcgAt10.delta! > 0)
    assert.ok(phase0Comparison.mrr.delta! > 0)
    assert.equal(phase0Comparison.zeroResultRate.baseline, null)
    for (const classifier of [classifiers.instant, classifiers.local]) {
      assert.equal(classifier.total, 30)
      assert.ok(classifier.passed >= 29 && classifier.passed > classifier.baselinePassed)
      assert.ok(classifier.maxPairedPValue < 0.01)
    }
  })
})

describe('search-eval IR metrics', () => {
  it('canonicalizes tracking params, mobile/amp hosts, and trailing slashes', () => {
    assert.equal(
      canonicalizeUrl('https://m.reddit.com/r/MechanicalKeyboards/comments/abc/?utm_medium=android&fbclid=123#top'),
      canonicalizeUrl('https://www.reddit.com/r/MechanicalKeyboards/comments/abc'),
    )
    assert.equal(
      canonicalizeUrl('https://amp.example.com/article/amp/'),
      'example.com/article',
    )
    const dupRate = canonicalDuplicateRate([
      { url: 'https://www.example.com/docs/?utm_source=x', title: 'A', snippet: '' },
      { url: 'https://example.com/docs', title: 'A', snippet: '' },
      { url: 'https://other.org/page', title: 'B', snippet: '' },
    ])
    assert.equal(Number(dupRate.toFixed(4)), 0.3333)
  })

  it('computes NDCG@10, MRR, latency percentiles, Spearman rho, and weighted kappa', () => {
    assert.equal(ndcgAtK([3, 2, 1, 0], 10), 1)
    assert.ok(ndcgAtK([0, 1, 2, 3], 10) < 0.7)
    assert.ok(ndcgAtK([2], 10, [3, 2]) < 0.5)
    assert.equal(ndcgAtK([0, 0, 0], 10), 0)
    assert.equal(reciprocalRank([0, 1, 2, 3], 2), 1 / 3)
    assert.equal(reciprocalRank([0, 1, 0], 2), 0)

    const stats = summarizeLatencies([10, 20, 30, 40, 50, 60, 70, 80, 90, 100])
    assert.equal(stats.p50Ms, 50)
    assert.equal(stats.p90Ms, 90)
    assert.equal(stats.maxMs, 100)

    assert.equal(Number(spearmanCorrelation([0, 1, 2, 3], [0, 1, 2, 3]).toFixed(4)), 1)
    assert.equal(Number(quadraticWeightedKappa([0, 1, 2, 3], [0, 1, 2, 3], 3).toFixed(4)), 1)
    assert.ok(isKnownSlopUrl('https://www.w3schools.com/js/'))
    assert.ok(!isKnownSlopUrl('https://developer.mozilla.org/en-US/'))
  })
})

describe('search-eval judges & scorecard', () => {
  it('runs a full offline fixture scorecard with HeuristicJudge', async () => {
    const scorecard = await runScorecard({
      mode: 'fixtures',
      snapshots: BENCHMARK_SERP_FIXTURES,
      judge: new HeuristicJudge(),
    })
    assert.equal(scorecard.queryCount, BENCHMARK_SERP_FIXTURES.length)
    assert.ok(scorecard.quality)
    assert.ok(scorecard.quality.ndcgAt10 > 0)
    assert.ok(scorecard.quality.mrr > 0)
    assert.equal(scorecard.deterministic.navigationalTop1Rate, 1)
    assert.ok(scorecard.deterministic.canonicalDuplicateRate > 0)
    assert.ok(scorecard.deterministic.knownSlopAt10Rate > 0)
  })

  it('includes empty snapshots as zero in aggregate and per-bucket NDCG/MRR averages', async () => {
    const scorecard = await runScorecard({
      mode: 'fixtures',
      snapshots: [
        {
          queryId: 'nav-03',
          query: 'mdn fetch api',
          bucket: 'navigational',
          provider: 'kagi',
          latencyMs: 100,
          costMicros: 12_000,
          results: [{
            url: 'https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API',
            title: 'MDN Fetch API',
            snippet: 'MDN Fetch API reference',
          }],
        },
        {
          queryId: 'nav-01',
          query: 'github',
          bucket: 'navigational',
          provider: 'kagi',
          latencyMs: 100,
          costMicros: 0,
          results: [],
        },
      ],
      judge: new HeuristicJudge(),
    })
    assert.equal(scorecard.deterministic.zeroResultRate, 0.5)
    assert.equal(scorecard.quality?.ndcgAt10, 0.5)
    assert.equal(scorecard.quality?.mrr, 0.5)
    assert.equal(scorecard.quality?.byBucket.navigational?.queries, 2)
    assert.equal(scorecard.quality?.byBucket.navigational?.ndcgAt10, 0.5)
  })

  it('derives live query cost from provider pricing, cache hits, and empty outcomes', () => {
    const pricing = new Map([
      ['kagi', { priceMicros: 12_000 }],
      ['firecrawl', { priceMicros: 4_000, newsPriceMicros: 8_000 }],
    ])
    assert.equal(deriveLiveQueryCostMicros({ provider: 'kagi', category: 'web', resultCount: 10, pricingByProvider: pricing }), 12_000)
    assert.equal(deriveLiveQueryCostMicros({ provider: 'firecrawl', category: 'news', resultCount: 5, pricingByProvider: pricing }), 8_000)
    assert.equal(deriveLiveQueryCostMicros({ provider: 'kagi', category: 'web', resultCount: 0, pricingByProvider: pricing }), 0)
    assert.equal(deriveLiveQueryCostMicros({ provider: 'kagi', category: 'web', resultCount: 10, cache: 'hit', pricingByProvider: pricing }), 0)
    assert.equal(deriveLiveQueryCostMicros({ provider: 'unknown', category: 'web', resultCount: 10, pricingByProvider: pricing }), null)
  })

  it('sends each live variant only to the query endpoint and prices blended responses', async t => {
    const requests: Request[] = []
    t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
      const request = new Request(input, init)
      if (request.url.endsWith('/api/search/config')) {
        assert.equal(request.headers.get('x-search-eval-variant'), null)
        return Response.json({ providers: [{ id: 'kagi', priceMicros: 12_000 }, { id: 'brave', priceMicros: 3_000 }] })
      }
      requests.push(request)
      return Response.json({
        provider: 'kagi',
        providers: ['kagi', 'brave'],
        cached: request.headers.get('x-search-eval-variant') === 'orchestrated',
        results: [{ url: 'https://github.com', title: 'GitHub', snippet: 'GitHub' }],
      })
    })
    const variants: (SearchEvalVariant | undefined)[] = ['baseline', 'orchestrated', 'blended', undefined]
    for (const variant of variants) {
      const [snapshot] = await fetchLiveSnapshots({
        targetUrl: 'https://search.pulpo.baby', limit: 1, providers: ['kagi', 'brave'], variant,
      })
      const request = requests.at(-1)!
      assert.equal(request.url, 'https://search.pulpo.baby/api/search/query')
      assert.equal(request.method, 'POST')
      assert.equal(request.headers.get('x-search-eval-variant'), variant ?? null)
      const body = await request.json() as { mode?: string; providers?: string[] }
      assert.deepEqual(body.providers, ['kagi', 'brave'])
      assert.equal(body.mode, variant === 'blended' ? 'blended' : undefined)
      assert.equal(snapshot?.costMicros, variant === 'orchestrated' ? 0 : 15_000)
    }
  })

  it('accumulates token cost across invalid-JSON retries and preserves live snapshots on fetch errors', async () => {
    const originalFetch = globalThis.fetch
    let chatCalls = 0
    let queryCalls = 0
    try {
      globalThis.fetch = (async (input: string | URL) => {
        const url = String(input)
        if (url.endsWith('/chat/completions')) {
          chatCalls += 1
          return new Response(JSON.stringify({
            choices: [{
              message: {
                content: chatCalls === 1 ? 'not json at all' : '{"relevance": 2, "is_slop": false, "slop_prob": 0.1}',
              },
            }],
            usage: { prompt_tokens: 1000, completion_tokens: 100 },
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        if (url.endsWith('/api/search/config')) {
          return new Response(JSON.stringify({ providers: [{ id: 'kagi', priceMicros: 12_000 }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        queryCalls += 1
        if (queryCalls === 1) throw new Error('network timeout')
        return new Response(JSON.stringify({
          provider: 'kagi',
          results: [{ url: 'https://github.com', title: 'GitHub', snippet: 'GitHub' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }) as typeof fetch

      const haiku = new OpenAICompatibleJudge({ baseUrl: 'https://pulpo.baby/v1', apiKey: 'test-key', model: 'claude-haiku-5.5' })
      const judgment = await haiku.judgeResult({
        query: 'github',
        bucket: 'navigational',
        intentNote: 'Official GitHub',
        result: { url: 'https://github.com', title: 'GitHub', snippet: 'GitHub' },
      })
      assert.equal(chatCalls, 2)
      assert.equal(judgment.inputTokens, 2000)
      assert.equal(judgment.outputTokens, 200)
      assert.equal(Number((judgment.costUsd ?? 0).toFixed(4)), 0.003)

      const liveSnapshots = await fetchLiveSnapshots({ targetUrl: 'https://search.pulpo.baby', limit: 2 })
      assert.equal(liveSnapshots.length, 2)
      assert.equal(liveSnapshots[0]?.provider, 'error')
      assert.equal(liveSnapshots[0]?.results.length, 0)
      assert.equal(liveSnapshots[1]?.provider, 'kagi')
      assert.equal(liveSnapshots[1]?.costMicros, 12_000)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('parses BasetenDecisionJudge and OpenAICompatibleJudge payloads cleanly', async () => {
    const originalFetch = globalThis.fetch
    try {
      globalThis.fetch = (async (input: string | URL) => {
        const url = String(input)
        if (url.endsWith('/decide')) {
          return new Response(JSON.stringify({
            model: 'baselabs/joey-1',
            latency_ms: 42.5,
            input_tokens: 180,
            answers: {
              relevance: { type: 'score', score: 3, probabilities: [0.02, 0.03, 0.15, 0.8] },
              is_slop: { type: 'noul', noul: 0.04 },
              supported: { type: 'noul', noul: 0.93 },
            },
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '{"relevance": 3, "is_slop": false, "slop_prob": 0.05, "supported": true, "support_prob": 0.96, "reason": "Authoritative primary docs."}',
            },
          }],
          usage: { prompt_tokens: 210, completion_tokens: 28 },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }) as typeof fetch

      const baseten = new BasetenDecisionJudge({ baseUrl: 'http://127.0.0.1:8787', model: 'baselabs/joey-1' })
      const haiku = new OpenAICompatibleJudge({ baseUrl: 'https://pulpo.baby/v1', apiKey: 'test-key', model: 'claude-haiku-5.5' })

      const comparison = await compareJudges({
        baseline: haiku,
        candidate: baseten,
        snapshots: BENCHMARK_SERP_FIXTURES.slice(0, 1),
      })
      assert.equal(comparison.report.resultPairs, BENCHMARK_SERP_FIXTURES[0]!.results.length)
      assert.equal(comparison.report.citationPairs, CITATION_EVAL_CASES.length)
      assert.equal(comparison.report.relevance.exactAgreement, 1)
      assert.equal(comparison.report.relevance.slopAgreement, 1)
      assert.equal(comparison.report.citations.agreement, 1)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
