# Agent orchestration

How Claude Code delegates work in this repository, what enforces it and why it is this small. The working rules are in [CLAUDE.md](../CLAUDE.md). The reasoning behind each decision is in Ukrainian at the end.

Facts about Claude Code were checked on 2026-12-30 against version 2.1.358 and the [subagents](https://code.claude.com/docs/en/sub-agents) and [hooks](https://code.claude.com/docs/en/hooks) documentation.

## Audit

- C++, JNI, Java, Objective-C++ and TypeScript sources total about 9 KB, roughly 3,000 tokens. One context holds all of it, so context isolation does not pay for ordinary tasks yet.
- Only the engine has behavioral tests. `bridge.cpp` gets a syntax check. Java and `RNTinyASR.mm` have no local check, which is why an independent reader is worth more here than extra implementers.
- `ops/check.sh` repeats the engine tests and the JNI syntax check in an offline container. CI runs it too. It does not compile Java or Objective-C++.
- agent-harness already guards tool calls, protects the rule files and runs the checks at Stop. Nothing here repeats that.
- Anthropic's advice is to [start with the simplest solution](https://www.anthropic.com/engineering/building-effective-agents). It also notes that [most coding tasks have fewer truly parallelizable parts than research](https://www.anthropic.com/engineering/multi-agent-research-system).

## Structure

```mermaid
flowchart TD
    U[User] -->|task, approvals| M[Main session: orchestrator]
    M -->|default: direct work| S[src, cpp, tests, metadata, docs]
    M -.->|settled contract| A[android-native<br/>writes android/]
    M -.->|settled contract| I[ios-native<br/>writes ios/]
    A -->|handoff| M
    I -->|handoff| M
    M -.->|.harness/review.diff| R[native-reviewer<br/>Read, Grep, Glob]
    R -->|findings| M
    G[agent-harness guard<br/>PreToolUse] --- M
    G --- A
    G --- I
    G --- R
    M --> H[agent-harness Stop<br/>integrity and checks]
    H -->|red| M
    H -->|green| D[Done]
```

Dotted lines are optional. Most tasks use none of them.

| Agent | Owns | Model, effort | Tools | Justification |
| --- | --- | --- | --- | --- |
| main session | everything outside `android/` and `ios/` | the user's choice | all | holds the contract and talks to the user |
| `android-native` | `android/` | Sonnet, medium | Read, Grep, Glob, Edit, Write, Bash | parallel platform work, noisy Gradle and crash logs |
| `ios-native` | `ios/` | Sonnet, medium | same | parallel platform work, noisy Xcode logs |
| `native-reviewer` | nothing | Opus, high | Read, Grep, Glob | fresh context for code that no local check covers |

**`cpp-engine` was considered and rejected.** The engine is one 59-line header. Its signature is the contract both bridges compile against, so its work blocks everything else and cannot run in parallel. The main session needs that context anyway and can load the `rust-ffi` skill. Add the agent when engine work regularly fills the main context, for example after streaming or a ring buffer appears.

There is no explorer agent either. The code is small enough to read directly. For a wide search outside it, the built-in Explore agent can be called with `model: haiku`.

## Execution loop

| Step | Main session does | Ends when |
| --- | --- | --- |
| Understand | reads the task and the files it names | the acceptance check is clear |
| Decompose | separates contract, platform and independent parts | dependencies are known |
| Delegate | nothing by default, otherwise the smallest useful set | prompts hold goal, contract, paths and check |
| Execute | contract first, then platforms in parallel | every handoff has arrived |
| Validate | compares `git status` with FILES_CHANGED, runs the checks | checks are green or a cause is known |
| Review | calls `native-reviewer` when the change qualifies | no confirmed blocking finding remains |
| Correct | returns each finding to the owner of the file | the failed check passes |
| Complete | reports results and every check not run | the harness Stop is green |

**Dependencies.** The Codegen spec and `Engine.hpp` come before the platform agents. Android and iOS are then independent. Review waits for both.

**Retries.** Resume the same agent with the decisive error line, so its successful work and context survive. After two failed fixes for one cause, stop. The main session finds the root cause itself, starts a new agent with `model: opus`, or reports the blocker. A correction needs a second review only if it changes ownership, threading or error paths.

**Stop conditions.** Finish when the acceptance check and Stop are green and no blocking finding remains. Stop early and ask when a public API, dependency or engine revision change is needed.

### Handoff

Workers return at most 250 words, the reviewer at most 400:

```text
STATUS:
SUMMARY:
FILES_CHANGED:   (the reviewer returns FINDINGS instead)
VALIDATION:
RISKS:
BLOCKERS:
NEXT_ACTION:
```

## What is enforced, and by what

| Rule | Mechanism | Strength |
| --- | --- | --- |
| Reviewer cannot write or run commands | `tools` allowlist | Claude Code withholds the tools. Do not add `memory` to this agent: it brings Write and Edit back |
| Agents cannot start agents | `Agent` missing from `tools` | Claude Code withholds the tool |
| Agents get no MCP tools | `tools` allowlist | Claude Code withholds the tools |
| Runaway agent stops | `maxTurns` | Claude Code stops it and marks the output partial |
| Agent does not see the conversation | separate context window | built in. CLAUDE.md, AGENTS.md and git status are still loaded |
| Secrets, publishing, force push, rule files | harness guard | hook on every tool call. It reads command text, so it catches mistakes, not a determined bypass |
| Checks and test integrity before "done" | harness Stop | hook, on the main session only. It gives up with a warning after 3 red attempts |
| Merge requires checks | CI plus branch protection | only if branch protection is enabled on GitHub, which was not checked |
| Android agent writes only `android/`, same for iOS | prompt | **no guarantee**. `git status` afterwards detects a violation |
| When to delegate, retry limit, handoff format | prompt | **no guarantee** |
| No API change without approval | prompt in AGENTS.md | **no guarantee**. Review the diff of `src/` |

The path limit could be a `PreToolUse` hook in the agent file. It would not cover writes through Bash, so it was left out until a real violation shows it is needed.

## Operating notes

- **New agents appear with a delay.** In the session that created `.claude/agents/`, delegation failed with "not found" until a later turn. If that lasts, start a new session.
- **Agents start in the main session's current folder.** Return to the project root before delegating.
- **Stop can fire while agents work.** In interactive sessions agents run in the background, and the main session may end its turn to wait. The harness Stop hook does not read the `background_tasks` field, so it may judge a half-finished tree and spend one of its 3 attempts. This follows from reading [stop.mjs](https://github.com/Bakalavr113/agent-harness/blob/main/plugin/hooks/stop.mjs); it has not been observed here. The fix belongs in the harness.
- **Harness rule files.** Edits to `.claude/**`, `CLAUDE.md` and `AGENTS.md` ask the user. Until merged, Stop lists them for a person to look at.
- **Inherited plugins.** A plugin skill may demand a subagent for each task. CLAUDE.md overrides that here.

## Example traces

These show the expected behavior. They are not recordings.

**Documentation fix, 0 agents.** Main edits README → Stop runs the checks → done.

**Android crash, 0 or 1 implementer and a review.**
1. Main reads the short stack trace and `TinyASRModule.java`. The fix is a few lines, so it works directly. With a long logcat or Gradle log it would start `android-native`.
2. No Java test setup exists, so main says a failing test could not be added.
3. Main runs the NDK syntax check and `tests/check.sh`, then writes the review diff.
4. `native-reviewer` returns CHANGES_REQUIRED: one path leaves `busy` set. Main fixes it and rechecks that path.

**Approved, substantial API change on both platforms, 3 agents.** For a few lines on each side main does both itself and calls only the reviewer.
1. The user approves the new method. Main edits the spec, `index.ts`, `Engine.hpp` and the engine test. Checks pass.
2. `android-native` and `ios-native` start in parallel with the same contract.
3. iOS returns DONE. Android returns PARTIAL with a compile error. Main resumes Android only.
4. Main compares FILES_CHANGED with `git status`, runs the checks and calls `native-reviewer`.
5. The reviewer finds different error codes. Main picks one and resumes the agent whose file must change.
6. Done, with Gradle, Xcode and device runs reported as not executed.

## Пояснення рішень

Ціни нижче взяті з [офіційного прайсу](https://platform.claude.com/docs/en/about-claude/pricing) 2026-12-30, за мільйон токенів.

### 1. Головна сесія працює сама, делегування є винятком

- **Навіщо.** Увесь код займає близько 3 тисяч токенів. Ізолювати поки майже нічого.
- **Як працює.** Субагент — це окремий цикл запитів до моделі з власним контекстом. Він отримує свій системний промпт, завдання, CLAUDE.md, AGENTS.md і git status, але не бачить розмови. Назад повертається лише фінальний звіт.
- **Альтернативи.** Обов'язковий конвеєр агентів, agent teams, окремий сервер оркестрації.
- **Компроміс.** Менше паралелізму, зате немає втрат контексту під час передачі.
- **Токени.** Кожен агент наново читає інструкції та файли. Головний контекст стає меншим, а загальна витрата зазвичай зростає.
- **Як ламається.** Модель може делегувати дрібницю або не делегувати велике завдання: це лише промпт.
- **Коли змінити.** Коли вимірювання з [agent-evaluation.md](agent-evaluation.md) покажуть виграш.

### 2. Два платформні агенти без `cpp-engine`

- **Навіщо.** `android/` та `ios/` не перетинаються, тому їх можна змінювати паралельно. Рушій є спільним контрактом і блокує обох.
- **Як працює.** Claude обирає агента за полем `description`. Описи постійно лежать у головному контексті, а тіло файлу завантажується лише під час запуску агента.
- **Альтернативи.** Чотири агенти, один спільний `native`, вбудований `general-purpose`.
- **Компроміс.** Два файли частково повторюють один одного, зате кожен має свої перевірки й типові помилки.
- **Токени.** Зайвий агент коштує трохи завжди (опис) і багато під час запуску.
- **Як ламається.** Агенти по-різному зрозуміють нечіткий контракт. Тому головна сесія спершу фіксує сигнатури та коди помилок.
- **Коли змінити.** Додати `cpp-engine`, коли рушій розростеться. Прибрати платформних агентів, якщо за місяць реальної роботи вони не знадобилися.

### 3. Рев'юер лише для читання

- **Навіщо.** Автор схильний підтверджувати власні припущення. Java та Objective-C++ тут не перевіряє жоден локальний тест.
- **Як працює.** У `tools` лише Read, Grep і Glob, тож записати файл йому нічим. Bash свідомо немає: через нього можна змінювати файли. Diff готує головна сесія.
- **Альтернативи.** Bash із хуком-фільтром, `permissionMode: plan`, вбудований `/code-review`. Режим `plan` ненадійний як гарантія: коли головна сесія в auto, acceptEdits або bypassPermissions, поле агента ігнорується.
- **Компроміс.** Рев'юер не може сам запустити тест і залежить від чесності diff.
- **Токени.** Це найдорожчий агент, тому він не запускається для документації та TypeScript.
- **Як ламається.** Хибні зауваження або застарілий diff. Тому кожна знахідка мусить мати конкретний тригер.
- **Коли змінити.** Коли з'являться Gradle- та Xcode-перевірки в CI, частину його роботи краще віддати їм.

### 4. Вибір моделей

- **Навіщо.** Реалізація за готовим контрактом простіша, ніж пошук гонок і помилок володіння.
- **Як працює.** Параметр `model` під час виклику має перевагу над полем у файлі агента. Далі йдуть `CLAUDE_CODE_SUBAGENT_MODEL` і модель головної сесії.
- **Альтернативи.** `inherit` для всіх, Haiku для реалізації, Opus для всіх.
- **Компроміс.** Sonnet може не впоратися зі складним native-дебагом. Тоді новий запуск отримує `model: opus`.
- **Токени.** Sonnet 5.6 коштує $2 за вхід і $10 за вихід, Opus 5.6 — $4 і $20. Отже, Sonnet-агент вигідний, лише якщо витратить менш ніж удвічі більше токенів, ніж Opus. Haiku 5.5 коштує $0.10 і $0.50 для промптів до 100 тисяч токенів, тому підходить для пошуку.
- **Як ламається.** Дешева модель робить кілька невдалих спроб і виходить дорожчою.
- **Коли змінити.** Після порівняння вартості одного *розв'язаного* завдання, а не одного запуску.

### 5. Короткі звіти та посилання замість вмісту

- **Навіщо.** Звіт агента залишається в головному контексті до кінця сесії або до стиснення.
- **Як працює.** Ізоляція контексту реальна: виклики інструментів агента не потрапляють у головну сесію. А ліміт у 250 слів — лише прохання в промпті.
- **Альтернативи.** Вільна форма, JSON-схема, звіти у файлах.
- **Компроміс.** Стислий звіт може приховати важливу деталь, тому є поля RISKS і VALIDATION.
- **Токени.** Кожен наступний запит знову читає звіт із кешу. Довгий лог у головній сесії оплачується багато разів.
- **Як ламається.** Агент напише DONE без перевірки. Тому головна сесія сама запускає тести.
- **Коли змінити.** Якщо звіти стануть довгими, зберігати деталі у файл і повертати шлях.

### 6. Без ізоляції у worktree

- **Навіщо відмовлятися.** Папки агентів не перетинаються, а обидва потребують свіжого контракту.
- **Як працює.** `isolation: worktree` створює окрему копію, типово від основної гілки, а не від поточного `HEAD`. Незакомічений контракт і бінарні файли з `vendor/`, які ігнорує git, туди не потраплять.
- **Альтернативи.** `worktree.baseRef: "head"` і проміжний коміт контракту.
- **Компроміс.** Спільна папка простіша, але межі тримаються на промпті.
- **Токени.** Worktree сам токенів не додає, але додає кроки злиття.
- **Як ламається.** Перевірка може прочитати наполовину змінений файл сусіда. Остаточний запуск робиться після завершення обох.
- **Коли змінити.** Коли два агенти мають змінювати ті самі файли або порівнюються два варіанти рішення.

### 7. Harness примушує, промпт лише спрямовує

- **Навіщо.** Модель може не виконати інструкцію. Хук виконує сам Claude Code.
- **Як працює.** `PreToolUse` із плагіна спрацьовує і для викликів субагентів. `Stop` спрацьовує лише для головної сесії, а для субагентів існує окрема подія `SubagentStop`, яку harness не використовує.
- **Альтернативи.** Перевірка на `SubagentStop`, власні хуки в кожному агенті.
- **Компроміс.** Помилка агента виявиться пізніше, на фінальній перевірці, зате ті самі тести не запускаються двічі.
- **Токени.** Зелений хук майже нічого не коштує. Червоний Stop додає ще одну ітерацію.
- **Як ламається.** Stop може спрацювати, поки фонові агенти ще працюють (див. Operating notes).
- **Коли змінити.** Якщо агенти часто повертають зламаний код, додати перевірку на `SubagentStop` у самому harness.

### 8. Обмежені повтори

- **Навіщо.** Без межі агент може повторювати ту саму помилку й витрачати гроші.
- **Як працює.** `SendMessage` відновлює агента з його історією, тож успішна робота не губиться. `maxTurns` — жорстка межа Claude Code, правило двох спроб — промпт.
- **Альтернативи.** Новий агент на кожну спробу, повний перезапуск.
- **Компроміс.** Відновлений агент пам'ятає контекст, але й свою хибну гіпотезу. Тому після двох невдач потрібен свіжий погляд.
- **Токени.** Відновлення може використати кеш попереднього запуску. Новий агент починає читати спочатку.
- **Як ламається.** Модель вважає ту саму причину новою і продовжує.
- **Коли змінити.** Якщо друга спроба майже ніколи не допомагає, залишити одну.

## Known weaknesses

- The benefit is unproven until the evaluation is run.
- File ownership and delegation triggers depend on the model following a prompt.
- The reviewer shares a model family with the author, so it can share blind spots.
- With this little code, removing both platform agents and keeping only the reviewer would be a reasonable result.
