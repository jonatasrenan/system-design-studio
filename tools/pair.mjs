// The record of the design pair (skill "pair"): the questions the builder's session leaves in
// <repo>/<dir>/questions.md and the numbered decisions the studio answers with in
// <repo>/<dir>/decisions.md. <dir> is where the handoff copied the design (default docs/design).
// Usage:
//   node tools/pair.mjs pending <target repo dir> [--dir <folder>]            questions with no decision yet
//   node tools/pair.mjs decide  <target repo dir> [--dir <folder>] < stdin    append one decision (validated)
//
// Mechanical only: finds the files, numbers the decision and validates its fields. The
// judgment is the LLM's. Never touches a file outside <repo>/<dir>/ and never runs git.
import fs from 'node:fs';
import path from 'node:path';

// each field is read by its English name or its Portuguese one (a session written in Portuguese stays in it)
const FIELDS = [
  ['Case', 'Caso'],
  ['Decision', 'Decisão'],
  ['Reason', 'Razão'],
  ['Type', 'Tipo'],
  ['Supersedes', 'Supera'],
];
const TYPES = ['rule', 'architecture', 'defect', 'polish', 'order', 'regra', 'arquitetura', 'defeito', 'acabamento', 'ordem'];

const argv = process.argv.slice(2);
const dirIdx = argv.indexOf('--dir');
const sub = dirIdx >= 0 ? argv[dirIdx + 1] : 'docs/design';
const [cmd, repoArg] = argv.filter((a, i) => a !== '--dir' && (dirIdx < 0 || i !== dirIdx + 1));
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (!['pending', 'decide'].includes(cmd) || !repoArg || !sub) fail('usage: node tools/pair.mjs pending|decide <target repo dir> [--dir <folder inside the repo>]');

const repo = path.resolve(repoArg);
const dir = path.resolve(repo, sub);
if (!dir.startsWith(repo + path.sep)) fail(`--dir must be a folder inside the target repository: ${sub}`);
if (!fs.existsSync(dir)) fail(`${dir} does not exist yet: hand the design off to this repository first.`);
// an existing file keeps its name, whichever language it was started in
const pick = (...names) => names.map((n) => path.join(dir, n)).find((f) => fs.existsSync(f)) ?? path.join(dir, names[0]);
const qFile = pick('questions.md', 'perguntas.md');
const dFile = pick('decisions.md', 'decisoes.md');
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

// "## Q3. title" … up to the next "## " (a question may also be numbered "P3", from "pergunta")
const blocks = (text, letters) =>
  [...text.matchAll(new RegExp(`^##\\s+[${letters}](\\d+)\\.\\s*([^\\n]*)\\n([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, 'gm'))].map((m) => ({
    n: Number(m[1]),
    title: m[2].trim(),
    body: m[3].trim(),
  }));
const refsOf = (s) => [...s.matchAll(/\b[QP](\d+)\b/g)].map((m) => Number(m[1]));
const questions = blocks(read(qFile), 'QP');
const decisions = blocks(read(dFile), 'D');
const answered = new Set(decisions.flatMap((d) => refsOf(d.title)));

if (cmd === 'pending') {
  const open = questions.filter((q) => !answered.has(q.n));
  console.log(`questions: ${qFile}${fs.existsSync(qFile) ? '' : ' (does not exist yet)'}`);
  console.log(`decisions: ${dFile}${fs.existsSync(dFile) ? '' : ' (does not exist yet)'}`);
  console.log(`${questions.length} question(s), ${decisions.length} decision(s), ${open.length} unanswered\n`);
  for (const q of open) console.log(`## Q${q.n}. ${q.title}\n${q.body}\n`);
  if (!open.length) console.log('(no pending question)');
  process.exit(0);
}

// decide
const input = fs.readFileSync(0, 'utf8').trim();
const head = input.match(/^##\s+(.+)$/m);
if (!head) fail('a decision starts with a heading: "## <short title> (answers Q<n>)" or, with no written question, "## <short title>"');
const fieldLine = (names) => input.match(new RegExp(`^- \\*\\*(?:${names.join('|')})\\*\\*:\\s*(\\S.*)$`, 'm'));
const missing = FIELDS.filter((names) => !fieldLine(names)).map((names) => names[0]);
if (missing.length)
  fail(
    `missing fields: ${missing.join(', ')}\nformat:\n## <title> (answers Q<n>)\n${FIELDS.map((f) => `- **${f[0]}**: …`).join('\n')}\nType: ${TYPES.slice(0, 5).join(' | ')}. Supersedes: "nothing", "D<n>" or the part of the design that changes.`,
  );
const type = fieldLine(FIELDS[3])[1].trim().toLowerCase();
if (!TYPES.includes(type)) fail(`Type "${type}" is not valid. Use one of: ${TYPES.slice(0, 5).join(', ')}`);
const refs = refsOf(head[1]);
for (const r of refs) {
  if (!questions.some((q) => q.n === r)) fail(`the decision says it answers Q${r}, but that question does not exist in ${path.basename(qFile)}`);
  if (answered.has(r)) fail(`Q${r} already has a decision. To change it, write a new decision and name the earlier one in "Supersedes".`);
}
const n = decisions.reduce((m, d) => Math.max(m, d.n), 0) + 1;
const title = head[1].replace(/^D\d+\.\s*/, '').trim();
const body = input.replace(/^##\s+.+$/m, '').trim();
const entry = `## D${n}. ${title}\n${body}\n- **When**: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC\n`;
const prev = read(dFile);
fs.writeFileSync(
  dFile,
  (prev.trim()
    ? `${prev.trimEnd()}\n\n`
    : `# Design pair decisions\n\nNumbered record of what was decided while building: the case, the decision, the reason and what it supersedes. It stands as a decision for whoever builds; to disagree, bring a new fact in \`${path.basename(qFile)}\`.\n\n`) + entry,
);
console.log(`recorded: D${n} in ${dFile}${refs.length ? ` (answers ${refs.map((r) => `Q${r}`).join(', ')})` : ''}`);
console.log('Now take the same decision into the session (Trade-offs and the tabs it changes) and tell whoever asked.');
