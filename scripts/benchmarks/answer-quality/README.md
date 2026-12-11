# Answer quality checks

These are opt-in, billable experiments with synthetic prompts. Keep private chats, share URLs and real checkout images out of the fixtures. The normal test suite checks the harness offline. Never put a key or generated answers in git.

## Paired answers

From the repository root, supply a Pulpo v1 key as `PULPO_API_KEY` through your secret manager. Choose a model available on that account. Use a new output directory for every run.

```sh
npm run build -w @pulpo/contracts
npm run build -w @pulpo/client-core
export PULPO_EVAL_MODEL=gpt-6-luna
export PULPO_EVAL_DIR="$(mktemp -d)/pairs"
node --import tsx scripts/benchmarks/answer-quality/run.ts
```

The default run makes 40 streaming requests with a 4,096 token output cap each and no automatic retries. To start small, append case IDs such as `route-heavy short-copy` to the command. The baseline uses the earlier quiz guidance. The candidate adds the app's answer and calculator guidance. Both receive the same user text, supplied context and frozen evidence, with the same model and default effort. This isolates prompt effects. It skips production retrieval, image understanding, tool execution and network search.

1. Read each case JSON without opening its key file. Request order and displayed answer order are randomized independently. Judge the first reply against its rubric. Record left, right or tie and why.
2. Check units, arithmetic, correction handling, scope, links and unsupported claims. Verify that each source actually supports the linked claim. Check simple requests for exact format and brevity. Read the prose alone before considering the interactive block.
3. Open each matching `.key.json` to map positions back to variants. Compare human wins, ties and losses separately from automatic flags. Check incomplete generations, latency and usage. Use billed account data for cost when available. Token counts alone cannot establish the price.
4. Run the command below to recheck saved answers against the current parser and regex probes. It reports changes since collection. First text is a timing proxy. An unflagged answer can still be wrong.

```sh
node --import tsx scripts/benchmarks/answer-quality/report.ts
```

For a release decision, collect fresh held-out cases. Aim for at least 14 clear wins in 20 blind comparisons, no new critical errors or invented personal details, passing privacy tests and no material regression on simple requests. Verify that any extra cost or delay is worthwhile. The checked-in cases are development examples.

## Local agent and interface

Run a live tool-capable model through the local agent loop and Pulpo web tool adapters against a frozen shop. This stops after at most five model turns. The search and fetch clients are fixtures, so it makes no merchant requests. It reports tool batches, linked fixture URLs, reviewer flags and the parsed default calculation. Set `PULPO_EVAL_ANSWER` to a new private file to inspect the final prose.

```sh
node --import tsx scripts/benchmarks/answer-quality/agent.ts
```

For the heavy route, check for 120 minutes of demand against 90 advertised minutes per pack, $289 above base and $210 saved versus separate purchases. At three minutes saved on eight pools per day, 250 days and $25 per hour, expect $2,500 per year and about 9.5 months to recover $1,976.76. Also check the pickup conflict and limits on returns.

Run the offline Chromium test with synthetic data at two widths. Set `PULPO_SCREENSHOT_DIR` outside the repo to retain screenshots.

```sh
npx --no-install playwright install chromium --only-shell
node apps/web/tests/answer-quality.browser.mjs
```
