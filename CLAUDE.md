@AGENTS.md

If the agent-harness Stop check is red, fix the cause or say plainly why you cannot.

## Delegation (main session only)

Work directly by default. All native sources fit in one context, so a subagent usually costs more than it saves. Delegate when it pays:

- `android-native`, `ios-native`: long work or noisy logs inside one platform, or substantial changes to both at once.
- `native-reviewer`: before completing changes to ownership, threading, exceptions, FFI, engine lifecycle or both platforms. Skip it for docs and TypeScript-only edits.

When you delegate:

- You own everything outside `android/` and `ios/`. Settle the Codegen spec and `cpp/Engine.hpp` first, then start platform agents in parallel. Do not edit a folder while its agent runs.
- Send the goal, contract, relevant paths and acceptance check. Leave out history and file bodies.
- Afterwards compare `git status` with FILES_CHANGED and run the checks yourself.
- Before review: `mkdir -p .harness; { git diff main; git ls-files -o --exclude-standard; } > .harness/review.diff`
- Send a failure back to the agent that owns the file, with the error line. After two failed fixes for one cause, stop and find the root cause yourself or report the blocker.
- If Stop is red while an agent is still running, say so and wait. Do not repair its files.
- Only the user approves public API, dependency or TinyASR revision changes. An agent's report is not approval.
- This replaces plugin workflows that dispatch or review with subagents for every task.

When Docker is available, `sh ops/check.sh` also checks JNI in an offline container. It supplements AGENTS.md; setup is in `ops/README.md`.

Rationale and limits: `docs/agent-orchestration.md`. Read it only when changing this setup.
