# Agent evaluation

Does delegation help in this repository? This compares:

- **A, single agent:** the `Agent` tool is removed with `--disallowedTools Agent`.
- **B, dynamic:** the setup in [CLAUDE.md](../CLAUDE.md), where the main session may delegate.
- **C, reviewer only (scenario 4):** B with `--disallowedTools "Agent(android-native)" "Agent(ios-native)"`. Without it, the cost of the reviewer would be counted against the platform agents.

A still reads the delegation rules in CLAUDE.md but cannot follow them. That small overhead is accepted so that the files stay identical.

**No results exist yet.** The scenarios have not been run and no numbers are claimed.

## Scenarios

Write the task prompt and a hidden grader before the first run. The agent must not see the grader.

| # | Task | Grader: solved when | Expected agents in B |
| --- | --- | --- | --- |
| 1 | Documentation: state the 30-second and 1 MiB limits in the README usage section | the Usage section states both limits, they match `Engine.hpp`, only README changed | 0 |
| 2 | TypeScript: on a commit where the `replace` event no longer clears earlier words, fix the wrong transcript | hidden test with a stubbed native module passes for commit, replace and partial events | 0 |
| 3 | Android: `decode` fails to allocate its result, the app crashes or stays E_BUSY | a reader confirms that every exit settles once and clears `busy`; Java compiles in a host app | 0–1 and the reviewer |
| 4 | Cross-platform: add `cancel(): Promise<boolean>` that stops a running transcription between chunks; the prompt states that the API change is approved | engine test for cancel passes; a reader confirms equal behavior and error codes and one settlement for both promises; both platforms compile in a host app | 0–2 and the reviewer |
| 5 | Memory: lower peak memory of the accumulated JSON without changing the final words | engine tests pass; hidden test shows a lower allocation peak on 30 seconds of input with large replies | 0 and the reviewer |

This repository cannot compile the Java or Objective-C++ code: `tests/check.sh` and the NDK check do not cover them. Scenarios 3 and 4 need a New Architecture host app with Codegen. Without one, report them as "judged by reading, compilation not measured" and exclude them from the regression rate.

Scenario 4 is an evaluation task, not a planned feature. Scenario 3 describes the code as of commit `63624a6`. If it has been fixed since, start from that commit.

The expected column checks the delegation policy. It does not affect the solved result, because a different path to a correct end state is still correct.

## Procedure

1. Run `claude update`: Opus 5.6 and Sonnet 5.6 need 2.1.354 or later, and the terminal CLI here was 2.1.339. Then commit the agent setup. Make a fresh clone for every run at the scenario's commit, with the setup applied to both variants.
2. Keep the Claude Code version, main model, effort, permissions, plugins and prompt the same. The harness plugin is enabled in the untracked `.claude/settings.local.json`, so copy that file into each clone.
3. Alternate the order: A then B, next pair B then A. Do not run pairs at the same time.
4. Pilot with one run of each variant for scenarios 3 and 4. Check `permission_denials`: if B could not create `.harness/review.diff`, allow that command for all variants. If the graders work, run at least three pairs for each scenario.
5. Grade the final tree without knowing the variant. Remove `.harness/` and transcripts from what the grader sees.

Run from the clone. Add only the permissions the task needs, and the same ones for both variants:

```sh
claude -p "$(cat ../task.txt)" --model opus --permission-mode acceptEdits \
  --allowedTools "Bash(sh tests/check.sh)" "Bash(git status *)" "Bash(git diff *)" \
  --max-budget-usd 3 --output-format json > ../result.json
```

For variant A add `--disallowedTools Agent`. Commands outside the list are denied. Extend the list for all variants if that affects the task, for example with the NDK compiler.

## Metrics

| Metric | Source |
| --- | --- |
| Tokens, cache reads and writes, by model | `modelUsage` in the result. It includes subagents; the `usage` field does not |
| Estimated cost | `total_cost_usd`, a client-side estimate that includes subagents |
| Execution time | `duration_ms` |
| Number and type of agents | `subagent_stats` |
| Tool calls | unique `tool_use` ids in the main and subagent transcripts |
| Verification failures | `stop` events with verdict `red` or `gave-up` in `.harness/events.jsonl` |
| Regression rate | runs that break a check that passed at the start ÷ all graded runs |
| Solved | hidden grader |
| Review value | confirmed reviewer findings ÷ all reviewer findings, judged by a person |

```sh
jq '{cost:.total_cost_usd, ms:.duration_ms, agents:.subagent_stats.spawned,
  by_type:.subagent_stats.by_type, denials:(.permission_denials|length),
  models:(.modelUsage|map_values({inputTokens,outputTokens,
    cacheReadInputTokens,cacheCreationInputTokens}))}' ../result.json

# Tool calls. P is the project's folder under ~/.claude/projects
ID=$(jq -r .session_id ../result.json)
find "$P/$ID.jsonl" "$P/$ID" -name '*.jsonl' -exec cat {} + 2>/dev/null |
  jq -n '[inputs|select(.type=="assistant")|.message.content[]?
    |select(.type=="tool_use")|.id]|unique|length'

# Verification failures in this run
jq -s --arg id "$ID" '[.[]|select(.session==$id and .kind=="stop"
  and .verdict!="green")]|length' .harness/events.jsonl
```

The queries were tested on real output: the first on a run without subagents (2.1.339), the others on existing transcripts and events. `subagent_stats` was seen in real output but may change between versions. Transcripts contain full tool output: keep them private and commit only aggregates.

`ops/run.mjs` records one run with the same token and cost sources. It has no options for variants or permissions, so use the command above for this comparison.

The harness has its own paired trial in `../agent-harness/evaluation`. Its report is fixed to comparing runs with and without the plugin, so it is not reused here.

## Results

| Scenario | Variant | Solved / runs | Median USD | USD / solve | Median time | Input + output | Cache read | Cache write | Agents | Tool calls | Red stops | Regressions |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| — | — | — | — | — | — | — | — | — | — | — | — | — |

Leave unmeasured cells as —. Record failed, timed-out and over-budget runs too. USD / solve counts the cost of every run.

## Decision

These thresholds are starting choices, not measured facts:

- **Keep the platform agents** if in scenario 4 B solves at least as many runs as C and is either 25% faster by median or no more expensive per solve. Otherwise remove them.
- **Keep the reviewer** if it finds a confirmed defect in at least one of five reviewed changes and most of its findings are correct. Judge this on real work too.
- **Tighten the delegation rules** if B starts an agent in scenarios 1 or 2.

Three pairs per scenario can reveal a broken setup or a large difference. They cannot prove a small one. Repeat after a change of model, a major Claude Code update or a large growth of the code.
