---
name: compare
description: Puts alternative designs of the same problem side by side (one session per alternative) and says what actually separates them. Use when the user says "compare these designs", "which design should we pick", or "compare this with <other session>". Writes no file and gives no score.
---

# /compare — designs side by side

## Rules

- **No file, no score.** Everything happens in chat. Don't create a session or change the ones that exist.
- **Only what is in the sessions.** Each claim points at the tab it came from. What a session didn't decide shows up as "open", not as a guess.
- **Compare designs, not polish.** A session that is further along is not a better design: say when the difference is only one of stage.

## Steps

1. `node tools/compare.mjs <slug> <slug> [...]` with the sessions the user named (with none, ask which; it also runs over every session). It prints, per session, the problem, targets and capacity, the review counts and open FAILs, the cost, what the POC proves and doesn't, and the number of steps in the attack order. Read from each session only what is missing to judge a dimension (usually Trade-offs and the FAIL details of the Review).
2. With a single session, say so and offer to rehearse the defense instead.
3. Answer with two blocks:

**Side by side.** A table with the designs as columns and one row per dimension: what it solves, the dominant risk and how it is handled, cost now and at 10x, operational weight (components, team to run it), open failures and accepted risks, and how much has to be built before anything is proven. In each cell, one sentence with the strongest point or the weakness a reviewer would find, and the tab.

**What decides.** Two to four differences that really separate the designs (not a list of everything), the question the user still has to answer to choose and, if one design stands out, which and why. If none stands out, say so.

4. After the choice, recall the next step: taking the chosen design to the repository where it will be built.
