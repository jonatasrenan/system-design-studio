// Takes a design session to the repository where it will be built (skill "handoff").
// Usage: node tools/handoff.mjs <slug> <target repo dir> [--dir <folder inside the repo>] [--force]
//
// Mechanical part only — the LLM writes the document that needs judgment (the builder's
// instructions, AGENTS.md) from what this prints:
//   1. copies the session into <repo>/<dir>/ (default docs/design/);
//   2. prints what already exists there and at the repo root, so nothing is overwritten blind;
//   3. warns when the session has no review yet, or has an open FAIL.
// Never touches a file outside <repo>/<dir>/ and never runs git: committing is the owner's step.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const force = argv.includes('--force');
const dirIdx = argv.indexOf('--dir');
const sub = dirIdx >= 0 ? argv[dirIdx + 1] : 'docs/design';
const [slug, repoArg] = argv.filter((a, i) => a !== '--force' && a !== '--dir' && (dirIdx < 0 || i !== dirIdx + 1));
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (!slug || !repoArg || !sub) fail('usage: node tools/handoff.mjs <slug> <target repo dir> [--dir <folder inside the repo>] [--force]');

const session = slug.includes('/') ? path.resolve(slug) : path.join(ROOT, 'sessions', slug);
if (!fs.existsSync(path.join(session, 'meta.json'))) fail(`session not found: ${session}`);
const repo = path.resolve(repoArg);
if (!fs.existsSync(repo) || !fs.statSync(repo).isDirectory()) fail(`target repository not found: ${repo}`);
const dest = path.resolve(repo, sub);
if (dest !== repo && !dest.startsWith(repo + path.sep)) fail(`--dir must stay inside the target repository: ${sub}`);
if (dest === repo) fail('--dir must be a folder inside the repository, not its root');
if (repo === ROOT || repo.startsWith(ROOT + path.sep)) fail('the target is this studio itself: pass the repository where the design will be built');

let scorecard = {};
try {
  scorecard = JSON.parse(fs.readFileSync(path.join(session, 'scorecard.json'), 'utf8'));
} catch {}
const g = scorecard.guardrails;

// the pair's own record lives next to the copy and is never part of the session
const PAIR_FILES = ['questions.md', 'decisions.md', 'perguntas.md', 'decisoes.md'];
const toCopy = fs.readdirSync(session).filter((f) => !f.startsWith('.') && f !== 'meta.json' && /\.(md|mmd|json)$/.test(f)).sort();
// a copy already there may carry the owner's edits, or another design: never write over it silently
if (fs.existsSync(dest) && !force) {
  const there = fs.readdirSync(dest).filter((f) => !f.startsWith('.')).sort();
  const same = (f) => fs.readFileSync(path.join(dest, f), 'utf8') === fs.readFileSync(path.join(session, f), 'utf8');
  const changed = toCopy.filter((f) => there.includes(f) && !same(f));
  const extra = there.filter((f) => !toCopy.includes(f) && !PAIR_FILES.includes(f));
  if (changed.length || extra.length)
    fail(
      `${dest} already exists and differs from this session` +
        (changed.length ? `\n  files with different content: ${changed.join(', ')}` : '') +
        (extra.length ? `\n  files this session doesn't have: ${extra.join(', ')}` : '') +
        '\nConfirm with the owner before overwriting; to go ahead, repeat with --force (files the session does not have stay where they are).',
    );
}
fs.mkdirSync(dest, { recursive: true });
for (const f of toCopy) fs.copyFileSync(path.join(session, f), path.join(dest, f));

const rel = path.relative(repo, dest);
const state = (f) => (fs.existsSync(path.join(repo, f)) ? 'ALREADY EXISTS: read it first and propose additions, do not overwrite' : 'does not exist');
console.log(`target repository: ${repo}`);
console.log(`session copied to: ${dest} (${toCopy.length} files: ${toCopy.join(', ')})`);
for (const f of ['AGENTS.md', 'CLAUDE.md', 'README.md', 'CONTEXT.md']) console.log(`${f}: ${state(f)}`);
if (!g) console.log('WARNING: this session has not been through the review yet.');
else if (g.fail > 0) console.log(`WARNING: the review has ${g.fail} open FAIL: ${(g.failures || []).join(' | ')}`);
if (g?.premises) console.log(`note: ${g.premises} checklist item(s) are still premises to validate.`);
console.log(`\nNext (for the LLM; the detail is in the handoff skill): write the builder's instructions from the session, referring to the design by its files in ${rel}/. Nothing was committed.`);
