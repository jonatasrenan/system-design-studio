// Side-by-side facts of design sessions, for choosing among alternative designs of the same
// problem (skill "compare"). Read-only: prints what is already recorded in each session —
// nothing here is a judgment or a score.
// Usage: node tools/compare.mjs <slug> <slug> [...]      (no slug: every session)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SESSIONS = path.join(ROOT, 'sessions');
const wanted = process.argv.slice(2);

const all = (fs.existsSync(SESSIONS) ? fs.readdirSync(SESSIONS, { withFileTypes: true }) : []).filter((d) => d.isDirectory()).map((d) => d.name);
const unknown = wanted.filter((w) => !all.includes(w));
if (unknown.length) {
  console.error(`no session named: ${unknown.join(', ')}`);
  process.exit(1);
}
const slugs = (wanted.length ? wanted : all).sort();
if (!slugs.length) {
  console.error('there are no sessions to compare yet');
  process.exit(1);
}

const read = (dir, f) => {
  try {
    return fs.readFileSync(path.join(dir, f), 'utf8');
  } catch {
    return '';
  }
};
const json = (dir, f) => {
  try {
    return JSON.parse(read(dir, f));
  } catch {
    return {};
  }
};
// the body of the first section whose heading matches, without template hints
const section = (text, re) => {
  const m = text.match(new RegExp(`^##\\s+(?:${re.source})[^\\n]*\\n([\\s\\S]*?)(?=^##\\s|\\s*$(?![\\s\\S]))`, 'im'));
  return (m?.[1] ?? '').replace(/^_\(.*\)_$/gm, '').trim();
};
const flat = (s, n) => {
  const t = s.replace(/\s+/g, ' ');
  return t.length > n ? `${t.slice(0, n).trimEnd()}…` : t;
};
const counts = (g) =>
  g ? `${g.pass ?? 0} PASS · ${g.fail ?? 0} FAIL · ${g.na ?? 0} N/A · ${g.premises ?? 0} to validate · ${g.accepted_risks ?? 0} accepted risk(s)` : 'not done';

console.log(`# ${slugs.length} session(s)\n`);
for (const slug of slugs) {
  const dir = path.join(SESSIONS, slug);
  const meta = json(dir, 'meta.json');
  const sc = json(dir, 'scorecard.json');
  const poc = read(dir, '70-poc.md');
  const tradeoffs = read(dir, '40-tradeoffs.md');
  const items = sc.costs?.items ?? [];
  const sum = (k) => items.reduce((s, i) => s + (Number(i[k]) || 0), 0);
  const priciest = [...items].sort((a, b) => (Number(b.cost) || 0) - (Number(a.cost) || 0))[0];
  const firstPara = read(dir, '00-problem.md').replace(/^#.*$/m, '').trim().split(/\n\s*\n/)[0] ?? '';
  const steps = (section(poc, /Attack order|Order of attack|Ordem de ataque/).match(/^\s*\d+\.\s/gm) || []).length;
  const decisions = (tradeoffs.match(/^##\s+\d+\./gm) || []).length;
  const deferred = (section(tradeoffs, /Deferred decisions|Decisões adiadas/).match(/^-\s/gm) || []).length;
  const optional = ['25-domain.md', '35-data-model.md'].filter((f) => fs.existsSync(path.join(dir, f))).map((f) => f.replace(/^\d+-|\.md$/g, ''));

  console.log(`## ${meta.title || slug}  (${slug})`);
  console.log(`- status: ${meta.status || '?'} · updated ${meta.updated || '?'} · optional stages done: ${optional.join(', ') || 'none'}`);
  console.log(`- problem: ${flat(firstPara, 420) || '(not written)'}`);
  console.log(`- targets: ${(sc.slos ?? []).map((s) => `${s.name} ${s.target}`).join(' · ') || '(none recorded)'}`);
  console.log(`- capacity: ${(sc.capacity ?? []).map((c) => `${c.name} ${c.value}`).join(' · ') || '(none recorded)'}`);
  console.log(`- review: ${counts(sc.guardrails)}`);
  for (const f of sc.guardrails?.failures ?? []) console.log(`  - open FAIL: ${flat(String(f), 200)}`);
  console.log(`- components: ${(sc.components ?? []).length} · decisions in trade-offs: ${decisions} · deferred: ${deferred} · accepted risks: ${(sc.risks ?? []).length}`);
  console.log(
    `- cost: ${items.length ? `${sum('cost')} ${sc.costs?.unit || ''}${items.some((i) => typeof i.cost10x === 'number') ? ` (${sum('cost10x')} at 10x)` : ''}` : '(none recorded)'}${priciest ? ` — most expensive: ${priciest.component}, ${priciest.cost}` : ''}`,
  );
  console.log(`- what the POC proves: ${flat(section(poc, /What (?:this|the) POC proves|O que (?:esta|a) POC prova/), 500) || '(POC stage not written)'}`);
  console.log(`- attack order: ${steps || '?'} steps`);
  console.log(`- what the POC does not prove: ${flat(section(poc, /What (?:this|the) POC does NOT prove|O que (?:esta|a) POC n[ãa]o prova/), 400) || '(not written)'}`);
  console.log('');
}
console.log('--- end of comparison: the facts above come from the sessions; reading them against each other is yours ---');
