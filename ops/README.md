# Local agent workflow

Use Claude Code in the repository for interactive delegation. Read CLAUDE.md
and AGENTS.md first. Project agents share a checkout. File ownership and
parallelism are instructions, not OS controls. Reviewers have no edit tools.
For separate concurrent sessions create a Git worktree per task from a
reviewed commit. Worktrees isolate edits, not credentials or processes.

## Optional metered run

Use Node 20+ and an authenticated Claude Code >= 2.1.217. This sends project
context to the configured provider and can incur charges. Never include real
audio, paths to customer data or secrets. Keep permissions and hooks enabled.

    node ops/run.mjs 1 "Review engine lifetime without edits" >> "$HOME/tinyasr-runs.jsonl"

The positional USD target applies to one print session including subagents.
It is an estimate and can be exceeded. The CLI also gets 16 turns and a
10 minute process timeout. No retries. stdout contains only counters and
a fresh run ID. Tokens are summed over all models and include subagents.
num_turns covers the main session only. null means the CLI did not report it.
Model answers are discarded. Use interactive mode for reports.
A failed CLI result exits nonzero even when it carries usage. A missing result
leaves a gap, never assume zero cost. ok means CLI completion, not verification.
If permission_denials is above 0, the run may have finished without doing the
work. The wrapper cannot turn delegation off or grant permissions. To compare
with and without delegation, follow docs/agent-evaluation.md.

## Isolated native verification

From the repository root with a trusted Docker daemon and reviewed build inputs:

    node --test ops/run.test.mjs
    docker build -t tinyasr-check:local - < ops/Dockerfile
    sh ops/check.sh

Each check copies five source files to a temporary directory and mounts it
read-only in a disposable offline container. Compilation needs executable
temporary space. The build downloads Debian packages. The test has no network,
host credentials or Docker socket. This isolates test execution only. The
host scripts and agent session remain trusted. Review changes to ops before
running. Do not run arbitrary untrusted repositories on a shared host.
CI runs no LLM. Keep the original harness and device checks. Gradle and Xcode
builds require their own environments. No AWS resources are provisioned.
