---
name: prototype
description: Opens a design session from code that already exists — reads the code, writes the design as it stands, and puts that design through the normal flow, questioning requirements, estimates, data, trade-offs and what is still missing. Use when the user says "let's design from the existing code", "take this prototype into a design", "review what we've already built", or points at a folder of code already started.
---

# /prototype — the design from what already exists

There is already code. The work here is neither designing from scratch nor redoing what works: it is writing down the design the code already carries, testing that design against the problem and the guardrails, and showing what is missing.

## Rules

- **Read-only in the code's repository.** Never edit, create or delete a file there, and never run the code, its build or its tests (that writes folders into the repository). The design lives in the session, here in the studio.
- **The code is the source.** What is in the code is recorded as it is, even when you would do it differently. A divergence becomes a question or an entry in trade-offs, with the cost of changing; it never becomes a silent correction.
- **Check what is written against what the code does.** When the README or the user says one thing and the code does another, show both with the file ("the README says cancellation is partial; `OrderService.cs` cancels the whole order: which one holds?"). The design's terms are the names the code already uses.
- **Three states for every claim**, always visible in the text: **in the code** (it exists, with the file), **assumed** (you inferred it from the code or the README; the user confirms) and **open** (the code doesn't decide it).
- **One session per codebase.** A folder with several independent prototypes: one session for each, if the user asks.

## Steps

1. **Inventory.** `node tools/inventory.mjs <code folder>`, in a call of its own, by path, with no `cd`. It prints what a design needs: the documents written about the code, manifests, routes, authentication, what is stored, states, calls to other systems, what runs without being called, timeouts, tests, screens and loose ends noted in the code. Its patterns are heuristics: an empty section means "not found", so confirm in the code before writing that something is absent. Then read, at most, the 5 to 8 files the inventory points to as central (the routes, the main rule, the client of the main dependency, the data model). Don't read the whole tree.
2. **Session.** `node tools/new-session.mjs "<title>"`. In the Problem, the first line after the statement gives the origin: `Origin: existing code in <path>, commit <hash> of <date>`.
3. **Write the design as it stands, in one go**, in one block of calls: Problem, Requirements, Estimates, Design (with the story of a request, the API with the real routes and the network calls with the real timeouts), Data model (with the real tables), Domain if the classification of the dominant risk asks for it, Trade-offs, Operations, diagram and scorecard.
   - Route, table, class and folder names are the code's, untranslated and "uncorrected".
   - A requirement the code meets goes in as **in the code**; a target you inferred (response time, volume) goes in as **assumed**, with the math.
   - In Trade-offs, each decision the code already took goes in as a decision taken, with the options that existed, what is gained and lost and the 30s defense. A decision the code took without anyone having discussed it is the most valuable one to write down.
4. **Question.** In chat, 5 to 7 questions, each with the default already filled in by what the code does today, and saying what changes if the answer is different. Prioritize, in this order:
   - does the code solve, end to end, the main case of the problem? Which step of that case does it not cover?
   - what the code does that the problem doesn't ask for, and what the problem asks for that the code doesn't do;
   - premises hidden in the code: a timeout, a list limit, a hard-coded rule, data that comes from nowhere real;
   - what happens when a dependency is down, measured by what the code does, not by what it should do.
   "Default" closes them all and the flow goes on without stopping.
5. **Review**, in the usual format. The verdict is on the design the code implements. For the items about behavior (failures, timeouts, repeated actions, lost events, writes, secrets and personal data), PASS points at the file and the passage, and what the code doesn't do yet is FAIL or `[premise-to-validate]`, never PASS by intention.
6. **The POC** becomes "from the existing code to the target":
   - what the POC has to prove and what the code already proves today;
   - the attack order with only what is missing, each step with its "done when".
7. Close like every session (lint and first baseline) and tell the user, in a few lines: what the code already solves, the three questions that weigh the most and what is missing.

After that the session is an ordinary session: premise changes, review, rehearsing the defense and handoff work the same way.
