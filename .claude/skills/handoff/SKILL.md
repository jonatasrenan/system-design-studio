---
name: handoff
description: Takes a design to the repository where it will be built — copies the session into the repository and writes the builder's instructions (AGENTS.md) from the design's decisions, plus a glossary when the session has a Domain stage. Also generates the kickoff prompt to build the POC with several Claude Code agents. Use when the user says "take this design to the repository at X", "write the initial documentation in the repo", "generate the kickoff prompt" or similar.
---

# /handoff — from the design to the repository that builds it

The design stays in the studio; the system is built in another repository, by another Claude Code session that never saw this conversation. This skill takes over what was decided, so whoever builds starts out knowing.

## Rules

- **One design.** It runs on the session the user chose. With more than one candidate, confirm which before running.
- **Only what was asked, only where it was asked.** The tool writes inside one folder of the target repository (`docs/design/` by default). Outside it you write only the files listed below, and you never touch the code.
- **Don't overwrite.** If `AGENTS.md`, `CLAUDE.md` or `CONTEXT.md` already exist, read them and propose what to add; the owner decides.
- **No commit.** You write the files and stop. Committing is the owner's step, in their repository.
- **No studio mechanics in the text.** The files written there don't name skills, commands or tools from here; they refer to the design by its tabs ("Trade-offs", "POC") and by the files in the design folder.
- **Nothing invented.** Everything comes from the session. What the session didn't decide stays as `[to decide]`, not as a guess.

## Steps

1. `node tools/handoff.mjs <slug> <target repo dir> [--dir <folder>]`. It copies the session into the repository and prints what already exists there. If it refuses, pass the reason on to the user and stop.
2. If the tool warns of an open FAIL in the review, or that the session hasn't been reviewed yet, tell the user before going on: they decide whether to resolve it first. If it says the folder already exists and differs, show the warning and only repeat with `--force` after the user confirms it can be overwritten.
3. Write the files **in the same block of calls**:

### `AGENTS.md` (at the root of the target repository)

The instructions for whoever builds. Lean: aim for 10 thousand characters. Write it short the first time (tables instead of sentences, without repeating what is already in the design folder). Sections:

1. **What it is**: the system in three lines, the problem and the main case it solves.
2. **How to run and how to verify**: the commands the design's stack uses, marked `[confirm once the project exists]`.
3. **Structure**: the tree from the POC tab, as it is there.
4. **API contract**: the route table from the Design, with who can call each one.
5. **Data**: tables, keys, what the database guarantees, and the state table; with a Domain stage, the invariants with their IDs.
6. **Network calls**: the table from the Design, with the timeout and what the user sees when it fails.
7. **Attack order**: the POC's steps, each with its "done when", and what only comes in if there is time left.
8. **Standards the design adopted**: only the ones the session recorded, each with the tab where the decision lives. Code that already exists is not renamed or reorganized because of this list.
9. **A doubt about a rule or the architecture** (copy this block, with the design folder's real path):
   - You build; the design pair, which is the Claude Code session open in the design studio, decides what is a rule and what is implementation, where code lives, what is a defect and the order of the fronts. The owner decides scope, deadline and what to cut.
   - When the design doesn't answer, or a fact contradicts it (a route that doesn't return the field, a time that doesn't add up), don't decide over it: write in `docs/design/questions.md`, in the format `## Q<n>. <title>`, `- **Fact**: …`, `- **Question**: …`. Send the fact and the question, not the solution you imagine.
   - The answers are in `docs/design/decisions.md`, numbered, with the reason. They stand as decisions: follow them, and to disagree bring a new fact.
   - While you wait, carry on with another part of the step. Only stop if the answer changes what you are writing right now.
10. **Where the rest is**: one line per file of the design folder saying what to look for in it.

If the repository has a `CLAUDE.md` that doesn't point at `AGENTS.md`, propose adding the line `@AGENTS.md`; if it has none, create it with that single line.

### `CONTEXT.md` (only when the session has the Domain stage)

The system's glossary, and nothing beyond it (no decisions, no implementation detail):

```md
# <Context name>

<One or two sentences: what this context is and why it exists.>

## Language

**<Term>**:
<One or two sentences: what it is, not what it does. The name used in the code.>
_Avoid_: <discarded synonyms>
```

One block per context of the Domain, with the terms from the vocabulary table.

4. Close with a short message: what was written, what stayed as `[to decide]`, and the next step: open Claude Code in the target repository, check the files and make the first commit.

## Kickoff prompt for the build

When the user asks ("generate the kickoff prompt", "generate the initial prompt to build the POC with several agents"), write in chat, creating no file, the text to paste into Claude Code open in the target repository.

**How to split.** The default is **one prompt per front**: group the steps of the POC's attack order into fronts that touch different folders (for example: backend and data, clients of the external systems, screens), one per person or pair, and generate a prompt for each. If the user asks for a single prompt, generate one.

**What each prompt carries**, in a code block, ready to copy:

1. **Read first:** `AGENTS.md` and, in the design folder, the POC, the Design and, if they exist, the Data model and the Domain.
2. **Your role:** coordinate this front with Claude Code subagents, one per step that can run in parallel, and integrate the result. Say which steps depend on others and so go in sequence.
3. **The front's steps**, copied from the attack order: what each subagent builds, which folders it can write to (so two agents never touch the same file) and the **done when** of each, which is the acceptance criterion.
4. **What each subagent delivers:** the code with its test, its own tests passing, and a short summary of what it did and what stayed open.
5. **What the coordinator does at the end of each step:** runs the whole test suite and checks the "done when".
6. **The boundaries with the other fronts:** the contracts this front consumes or offers (routes, tables, formats), copied from the design, so the fronts move without waiting for each other.
7. **The design pair**: a doubt about a rule or the architecture goes to the questions file, and the answer in the decisions file stands as a decision.

Write each prompt as a direct instruction, without naming the studio or its tools. Close the answer saying who pastes which prompt and in what order the fronts meet to integrate.
