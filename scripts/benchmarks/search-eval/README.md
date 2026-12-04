# Pulpo Search Quality Evaluation Harness

Automated quality, relevance, anti-slop, citation-faithfulness, latency, and cost benchmark suite for `search.pulpo.baby`.

## What It Measures

1. **260-Query Golden Dataset** ([dataset.ts](./dataset.ts)) spanning 8 buckets:
   - `navigational` (35) — top-1 & top-3 authoritative domain hit rate
   - `factual` (35) — authoritative encyclopedic/reference answers
   - `technical` (40) — official docs, RFCs, GitHub, systems/engineering guides
   - `academic` (30) — arXiv, ACM, IEEE, Nature, Science, OpenAlex papers
   - `news` (30) — recency-sensitive news coverage
   - `local` (30) — local places intent recall (`apps/search/src/places.ts`)
   - `instant` (30) — zero-click instant answer accuracy (instant-answer, currency, clock, and dictionary parsers)
   - `adversarial_slop` (30) — SEO-farm, affiliate-mill, and AI-slop-prone queries

2. **Deterministic IR & Efficiency Metrics** ([metrics.ts](./metrics.ts)):
   - `NDCG@10`, `MRR`, navigational Top-1 / Top-3 hit rate, zero-result rate
   - Canonical duplicate rate (normalizing `www.`/`m.`/`amp.`, tracking params, trailing slashes)
   - Known SEO/AI-slop ratio at top-10
   - `apps/search` instant-answer accuracy and local-intent recall
   - Latency (`p50`, `p90`, `p95`, `mean`) and cost per 1,000 searches

3. **Pluggable Relevance, Anti-Slop & Citation Judges** ([judges.ts](./judges.ts)):
   - **Local Baseten Decision Models** (`baselabs/joey-1`, `baselabs/elephant-1`, `baselabs/groundhog-1`, `baselabs/mammoth-1`) via [baseten-server.py](./baseten-server.py) — evaluates graded relevance (`0–3` `score`) **and** SEO/AI-slop (`noul`) in **one shared-prefix prefill** with calibrated probabilities.
   - **OpenAI-Compatible LLM Judge** (e.g., `claude-haiku-5.5` on `https://pulpo.baby/v1`).
   - **Offline Heuristic Judge** for zero-network CI sanity checks.

## Verified Phase 0 Baseline Results (`dev` @ `acac21d87`)

### Local Baseten Decision Model (`baselabs/joey-1`, 2B, Apple Silicon MPS `bfloat16`) vs `claude-haiku-5.5`

Measured head-to-head on 31 SERP result judgments + 8 Quick Answer citation-faithfulness cases (see [baseline-report.json](./baseline-report.json)):

| Metric | `claude-haiku-5.5` (`pulpo.baby/v1`) | Local `baselabs/joey-1` (MPS) |
|---|---:|---:|
| **p50 Judgment Latency** | 1,555.8 ms | **169.2 ms (9.2× faster)** |
| **p90 Judgment Latency** | 2,812.8 ms | **183.8 ms (15.3× faster)** |
| **Cost / 1,000 Judgments** | $1.07 | **$0.00 local** (~$0.002 hosted) |
| **Exact Relevance Agreement** | baseline | **64.5%** |
| **Within-1 Relevance Agreement** | baseline | **93.6%** |
| **Spearman Rank Correlation (ρ)** | baseline | **0.857** |
| **Quadratic-Weighted Kappa (κ)** | baseline | **0.833** |
| **Anti-Slop Binary Agreement** | baseline | **87.1%** |
| **Citation Faithfulness Accuracy** | 100.0% (8/8) | **87.5% (7/8)** |

**Takeaway:** Local `baselabs/joey-1` is **9–15× faster** and **$0 locally** with strong inter-rater agreement (`κ = 0.833`, `ρ = 0.857`) and sharply calibrated slop probabilities (e.g. `0.03–0.12` on NIST/Wikipedia/Postgres docs vs `0.80–0.96` on SEO farms/scraper clones). Use `joey-1` for rapid inner-loop iteration and high-volume sweeps, and `claude-haiku-5.5` (or `elephant-1`/`mammoth-1`) for release-gate verification and citation-faithfulness checks.

### Deterministic Codebase Baseline (Before Sprints 1–4)

| Metric | Phase 0 Baseline | Target After Overhaul |
|---|---:|---:|
| **Instant Answer Accuracy** (30 queries) | **63.3%** (19/30) | ≥ 95% (Sprint 3) |
| **Local Places Intent Recall** (30 queries) | **53.3%** (16/30) | ≥ 95% (Sprint 4) |
| **Adversarial Slop Fixture NDCG@10** | **0.7957** (MRR 0.6667) | ≥ 0.95 (Sprint 2) |
| **Fixture Canonical Duplicate Rate** | **3.13%** | 0.00% (Sprint 2) |

## Usage

### Install dependencies and run tests on Node 26
```sh
npm ci --ignore-scripts
node --test scripts/benchmarks/search-eval/search-eval.test.ts
```

### Run the original offline fixture scorecard
```sh
node scripts/benchmarks/search-eval/run.ts --mode fixtures --judge heuristic
```

### Regenerate the before/after report

```sh
node scripts/benchmarks/search-eval/run.ts --mode engine-compare \
  --out scripts/benchmarks/search-eval/overhaul-report.json
```

[overhaul-report.json](./overhaul-report.json) contains two offline comparisons.

- `phase0Comparison` pairs the archived figures with output from the eight Phase 0 fixtures using the original primary list and authored Brave and Exa lists. MRR covers the three adversarial fixtures. Anti-slop precision is the share of returned top-10 slots free of known slop. Canonical dedup rate is the fraction of displayed results that are duplicates, averaged by query. Phase 0 has no recorded zero-result rate. The current heuristic replay gives overall NDCG@10 of 0.9316 and adversarial NDCG@10 of 0.8177. The report retains the archived scores of 0.9234 and 0.7957 alongside that replay.
- `coverage` compares one provider's original order with the production orchestrator using three fixture adapters on the same 260 queries. The labeled scenarios vary provider recall, ranking disagreement, duplicate URLs, and spam. NDCG@10 uses a shared ideal ranking of unique hits pooled across the providers. MRR counts grades of 2 or 3 as relevant. Anti-slop precision averages each query's clean-result fraction and scores an empty list as zero. The reranker ablation uses the same adapters and compares RRF alone with RRF plus the production reranker. The exact, two-sided sign tests describe paired changes within the fixture suite. The generated lists use shared scenario assumptions and provide regression evidence for those scenarios. Live A/B runs measure provider data and deployment behavior.

The classifier tests run the app parsers directly. They check calculated values and developer payloads, currency amount and codes, clock locations, and dictionary lookup terms. The offline run exercises parser payloads up to the network boundary for currency, remote clocks, and dictionary data, and the all-positive local bucket measures recall. Phase 0 stored only aggregate classifier counts. The classifier report therefore gives the largest exact paired p-value consistent with those counts and the new counts.

### Spin up local Baseten `baselabs/joey-1` decision server (Apple Silicon MPS / CUDA / CPU)
```sh
mkdir -p /tmp/baselabs-eval && cd /tmp/baselabs-eval
uv venv --python 3.12 .venv && source .venv/bin/activate
uv pip install torch transformers accelerate huggingface_hub hf_xet brotli httpx fastapi uvicorn pydantic einops safetensors tokenizers pillow protobuf
python -c "from huggingface_hub import snapshot_download; snapshot_download('baselabs/joey-1', local_dir='joey-1')"
git clone https://github.com/OmniJev/OneJev.git && git -C OneJev checkout 81ce62f1597c91e46767d4d02d6ac2e18534fe94 && git -C OneJev apply /tmp/baselabs-eval/joey-1/serve.patch
uv pip install --no-deps -e ./OneJev
python /path/to/pulpo/scripts/benchmarks/search-eval/baseten-server.py --model /tmp/baselabs-eval/joey-1 --device auto --port 8787
```

### Compare local `baselabs/joey-1` vs `claude-haiku-5.5`
```sh
SEARCH_EVAL_OPENAI_API_KEY="<key>" \
node scripts/benchmarks/search-eval/run.ts \
  --mode compare-judges \
  --baseline haiku \
  --candidate baseten \
  --baseten-url http://127.0.0.1:8787 \
  --baseten-model baselabs/joey-1
```

### Run live A/B comparisons on a Pulpo Search deployment

Use the same staging deployment, account, query limit, provider settings, and judge for every run. Leave the account's default search mode at Auto to measure the route's normal orchestrated behavior.

```sh
export SEARCH_EVAL_TARGET_URL="https://<staging-search-host>"
export SEARCH_EVAL_ORIGIN="$SEARCH_EVAL_TARGET_URL"
export SEARCH_EVAL_COOKIE="__Host-pulpo_session_search=..."

for variant in baseline orchestrated blended; do
  node scripts/benchmarks/search-eval/run.ts \
    --mode live --variant "$variant" --limit 230 --judge heuristic \
    --out "/tmp/pulpo-search-$variant.json"
done
```

Every query request carries `X-Search-Eval-Variant`. The `baseline` value selects the legacy route for the web and news queries in this dataset, `orchestrated` uses the account's configured mode, and `blended` sets `mode: "blended"` in the request body. Omit `--variant` to use the deployment's normal routing. Use `--providers id1,id2` to specify the same provider order across runs when both providers are available to the variants being compared.

The live CLI sends 230 non-instant golden queries at full coverage and checks the instant and local classifiers offline. A lower limit takes the first eligible queries in dataset order. Check `live.errorCount` before comparing quality because failed requests enter the scorecard as empty results. Check `live.multiProviderQueryCount` to verify that the blended run returned contributions from multiple providers. Cost is estimated from the response's providers and the deployment's advertised prices.
