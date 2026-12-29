@AGENTS.md

If the agent-harness Stop check is red, fix the cause or say plainly why you cannot.

## Delegation
Handle small single-scope tasks directly. Delegate only independent or context-heavy
work to the matching project agent. Agree on contracts first. Main owns src/ and
integration tests. Keep at most two writers active, never sharing files. Give
each an exact scope, acceptance check and remaining budget. Stop after one
unsuccessful targeted retry and report the blocker. Review risky lifetime or
cross-platform changes with native-reviewer after integrating edits.
Run sh ops/check.sh for isolated native verification when available. It supplements
AGENTS.md. Report skipped gates. See ops/README.md for boundaries and cost capture.
