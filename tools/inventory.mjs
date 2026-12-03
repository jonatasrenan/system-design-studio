// Inventory of existing code, so a design session can start from what is already built
// instead of from a blank idea (skill "prototype").
// Usage: node tools/inventory.mjs <code dir> [--max <chars per section>]
//
// Read-only, and bounded on purpose: it prints the facts a design needs (what runs, which
// routes exist, what is stored, which other systems are called, what is tested) so the LLM
// reads a handful of files afterwards instead of the whole tree. Every line carries the
// file it came from; nothing here is a judgment. The patterns are heuristics across the
// common stacks: an empty section means "not found by these patterns", never "absent".
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const maxIdx = args.indexOf('--max');
const MAX = maxIdx >= 0 && Number(args[maxIdx + 1]) > 0 ? Number(args[maxIdx + 1]) : 1800;
const target = args.find((a, i) => !a.startsWith('--') && (maxIdx < 0 || i !== maxIdx + 1));
if (!target || !fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
  console.error('usage: node tools/inventory.mjs <code dir> [--max <chars per section>]');
  process.exit(1);
}
const root = path.resolve(target);
const SKIP = new Set([
  'node_modules', 'bin', 'obj', '.git', 'dist', 'build', 'out', 'target', 'vendor', 'venv', '.venv', '__pycache__',
  '.dart_tool', 'coverage', 'TestResults', '.next', '.nuxt', '.vs', '.idea', '.gradle', 'Pods', '.terraform',
]);
const MAX_FILE = 400_000; // a bigger file is generated or data, not code someone wrote

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.isFile()) files.push(path.relative(root, p));
  }
})(root);
files.sort();

const cache = new Map();
const read = (rel) => {
  if (cache.has(rel)) return cache.get(rel);
  let c = '';
  try {
    if (fs.statSync(path.join(root, rel)).size <= MAX_FILE) c = fs.readFileSync(path.join(root, rel), 'utf8');
  } catch {}
  cache.set(rel, c);
  return c;
};
const clip = (s, n = MAX) => (s.length > n ? `${s.slice(0, n)}\n… (cut: ${s.length - n} more characters)` : s);
const section = (title, body) => {
  console.log(`\n## ${title}\n${body && String(body).trim() ? String(body).trimEnd() : '(nothing found)'}`);
};
const lineCount = (rel) => read(rel).split('\n').length;

// every match of `re` across the given files, as "file:line  text"
function grep(list, re, { max = 40, comments = false } = {}) {
  const out = [];
  for (const rel of list) {
    const lines = read(rel).split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!comments && /^\s*(\/\/|\*|\/\*|#|--)/.test(lines[i])) continue; // a commented line is not a fact about the code
      if (!re.test(lines[i])) continue;
      out.push(`${rel}:${i + 1}  ${lines[i].trim().slice(0, 160)}`);
      if (out.length >= max) return [...out, `… (limit of ${max} lines)`];
    }
  }
  return out;
}

const LANGS = {
  '.ts': 'TypeScript', '.tsx': 'TypeScript', '.js': 'JavaScript', '.jsx': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript',
  '.py': 'Python', '.go': 'Go', '.rs': 'Rust', '.java': 'Java', '.kt': 'Kotlin', '.cs': 'C#', '.rb': 'Ruby', '.php': 'PHP',
  '.dart': 'Dart', '.swift': 'Swift', '.scala': 'Scala', '.ex': 'Elixir', '.exs': 'Elixir', '.sql': 'SQL',
};
const isCode = (f) => path.extname(f) in LANGS && !/\.(min|bundle)\.js$/.test(f) && !/\.d\.ts$/.test(f);
const isTest = (f) =>
  /(^|\/)(tests?|__tests__|spec|specs|testes)\//i.test(f) ||
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(f) ||
  /(^|\/)test_[^/]+\.py$|_test\.(py|go|dart|rb|exs)$|_spec\.rb$/.test(f) ||
  /Tests?\.(cs|java|kt)$/.test(f) ||
  /Tests?\//.test(f);
const code = files.filter(isCode);
const prod = code.filter((f) => !isTest(f));
const tests = code.filter(isTest);

console.log(`# Code inventory: ${path.basename(root)}`);
console.log(`folder: ${root}`);
console.log(`files: ${files.length} (dependencies and build output skipped)`);

// --- history: who and when, from the repository the code lives in
try {
  const git = (a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const log = git(['log', '--format=%h|%ad|%an|%s', '--date=short', '--', '.']).split('\n').filter(Boolean);
  if (log.length) {
    const authors = [...new Set(log.map((l) => l.split('|')[2]))];
    section(
      'History',
      `${log.length} commits, from ${log.at(-1).split('|')[1]} to ${log[0].split('|')[1]}, by ${authors.length} author(s)\nlast: ${log[0].split('|')[0]} ${log[0].split('|').slice(3).join('|')}\n` +
        log.slice(0, 8).map((l) => `- ${l.split('|')[1]} ${l.split('|').slice(3).join('|')}`).join('\n'),
    );
  }
} catch {}

// --- shape: top folders with file counts, and code by language
const byTop = {};
for (const f of files) {
  const parts = f.split('/');
  const key = parts.length > 2 ? parts.slice(0, 2).join('/') : parts.length > 1 ? parts[0] : '(root)';
  (byTop[key] ||= []).push(f);
}
section(
  'Structure',
  clip(
    Object.entries(byTop)
      .map(([k, v]) => `${k}/  ${v.length} files${k === '(root)' ? `: ${v.join(', ')}` : ''}`)
      .join('\n'),
  ),
);
const byLang = {};
for (const f of code) {
  const l = (byLang[LANGS[path.extname(f)]] ||= { prod: 0, test: 0, lines: 0 });
  l[isTest(f) ? 'test' : 'prod']++;
  l.lines += lineCount(f);
}
section(
  'Code by language',
  Object.entries(byLang)
    .sort((a, b) => b[1].lines - a[1].lines)
    .map(([k, v]) => `${k}: ${v.prod} files + ${v.test} test files, ${v.lines} lines`)
    .join('\n'),
);

// --- what was written about it
for (const f of files.filter((f) => /(^|\/)(README|AGENTS|CLAUDE|ARCHITECTURE|CONTEXT)\.md$/i.test(f)).slice(0, 4)) section(`Document: ${f}`, clip(read(f), MAX * 2));

// --- manifests: what it depends on and how it runs
const MANIFESTS = /(^|\/)(package\.json|pyproject\.toml|requirements[^/]*\.txt|go\.mod|Cargo\.toml|Gemfile|pom\.xml|build\.gradle(\.kts)?|composer\.json|pubspec\.yaml|mix\.exs|[^/]+\.csproj|Dockerfile|docker-compose[^/]*\.ya?ml|compose\.ya?ml|Makefile|Procfile)$/;
const manifests = files.filter((f) => MANIFESTS.test(f));
for (const p of manifests.slice(0, 12)) {
  if (/package\.json$/.test(p)) {
    let j = {};
    try {
      j = JSON.parse(read(p));
    } catch {}
    section(
      `Manifest: ${p}`,
      `dependencies: ${Object.keys(j.dependencies || {}).join(', ') || '(none)'}\ndev: ${Object.keys(j.devDependencies || {}).join(', ') || '(none)'}\nscripts: ${Object.entries(j.scripts || {}).map(([k, v]) => `${k}=${v}`).join(' · ') || '(none)'}`,
    );
  } else section(`Manifest: ${p}`, clip(read(p), 900));
}
if (manifests.length > 12) console.log(`\n(${manifests.length - 12} more manifests not shown: ${manifests.slice(12).join(', ')})`);

if (!code.length) console.log('\n(this folder has no code these patterns recognise: only documents or configuration)');
else {
  section(
    'API routes',
    grep(
      prod,
      /\b(app|router|route|api|server|r|e|mux|group)\.(get|post|put|patch|delete|all|use|route|handle|handlefunc|any)\s*\(\s*['"`/]|@(app|router|api|bp|blueprint)\.(get|post|put|patch|delete|route)\(|@(Get|Post|Put|Patch|Delete|Request)Mapping|\[(Http(Get|Post|Put|Patch|Delete)|Route)\b|\bMap(Get|Post|Put|Patch|Delete|Group|Hub)\s*(<[^>]*>)?\s*\(|\bHandleFunc\s*\(|^\s*(get|post|put|patch|delete|resources?|namespace|scope)\s+['":]|\bRoute::(get|post|put|patch|delete)\(|\bpath\(\s*['"]|#\[(get|post|put|patch|delete)\(|\bGoRoute\(|<Route\s/i,
      { max: 60 },
    ).join('\n'),
  );
  section(
    'Authentication and authorization',
    grep(prod, /\[Authorize|\[AllowAnonymous|RequireAuthorization|AddAuthentication|UseAuthentication|passport\.|jwt\.(sign|verify)|jsonwebtoken|@login_required|@permission_classes|Depends\(\s*(get_current|auth|require)|before_action\s+:authenticate|@PreAuthorize|@Secured|SecurityFilterChain|\bcors\s*\(|AddCors|UseCors|bcrypt|argon2/i, { max: 20 }).join('\n'),
  );
  section(
    'What it stores (database, tables, files)',
    grep(
      files.filter((f) => isCode(f) || /\.(prisma|sql)$/.test(f)).filter((f) => !isTest(f)),
      /CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)|^\s*model\s+\w+\s*\{|DbSet<|Use(Sqlite|SqlServer|Npgsql|InMemoryDatabase)|@Entity\b|@Table\b|class\s+\w+\(.*\b(Model|Base|Document)\b.*\)|mongoose\.(model|Schema)|new\s+Schema\(|sequelize\.define|pgTable\(|sqliteTable\(|create_table\s|has_many\s|belongs_to\s|sql\.Open\(|gorm\.|redis\.|createClient\(|new\s+(Pool|PrismaClient|Redis|MongoClient|DynamoDB\w*)\(|boto3\.(resource|client)\(|\b(writeFile|appendFile)(Sync)?\(|File\.(WriteAll|Append)|open\([^)]*['"][wa]b?['"]/i,
      { max: 45 },
    ).join('\n'),
  );
  section('States and enumerations', grep(prod, /^\s*(export\s+)?(public\s+|internal\s+)?(const\s+)?enum\s+\w+|class\s+\w+\((\w+\.)?(Str)?Enum\)|^\s*enum\s+\w+:|\bstatus\b.*\b(in|oneOf|enum)\b\s*[\[(]/i, { max: 30 }).join('\n'));
  section(
    'Calls to other systems',
    grep(
      prod,
      /\bfetch\s*\(|axios\.|\bgot\(|requests\.(get|post|put|patch|delete)\(|httpx\.|aiohttp\.|urllib\.request|http\.(Get|Post|NewRequest)\(|HttpClient\b|RestTemplate|WebClient\b|Faraday|Net::HTTP|HTTParty|reqwest::|Dio\(|grpc\.|new\s+(WebSocket|EventSource)\(|(anthropic|openai)\b|https?:\/\/(?!localhost|127\.0\.0\.1|www\.w3\.org|schemas\.)[\w.-]+\.\w{2,}/i,
      { max: 50 },
    ).join('\n'),
  );
  const envs = new Set();
  for (const f of prod)
    for (const m of read(f).matchAll(/process\.env\.([A-Z][A-Z0-9_]+)|import\.meta\.env\.([A-Z][A-Z0-9_]+)|os\.(?:environ(?:\.get)?|getenv)[\[(]\s*['"]([A-Z][A-Z0-9_]+)|os\.Getenv\(\s*"([A-Z][A-Z0-9_]+)|ENV\[\s*['"]([A-Z][A-Z0-9_]+)|GetEnvironmentVariable\(\s*"([A-Z][A-Z0-9_]+)|env::var\(\s*"([A-Z][A-Z0-9_]+)|String\.fromEnvironment\(\s*['"]([A-Z][A-Z0-9_]+)/g))
      envs.add(m.slice(1).find(Boolean));
  section('Environment variables read', [...envs].sort().join(', '));
  section(
    'What runs without being called',
    grep(prod, /BackgroundService|IHostedService|PeriodicTimer|setInterval\s*\(|node-cron|cron\.schedule|@Scheduled|@shared_task|@celery|\bCelery\(|apscheduler|sidekiq|ActiveJob|perform_(later|async)|bullmq|new\s+(Queue|Worker)\(|\.subscribe\(|consumer\.(run|subscribe)|time\.NewTicker|tokio::spawn|\bgo\s+func\s*\(/i, { max: 25 }).join('\n'),
  );
  section(
    'Timeouts, retries, cancellation',
    grep(prod, /\btimeout\b\s*[:=(]|\.Timeout\s*=|AbortSignal\.timeout|AbortController|setTimeout\s*\([^)]*abort|WithTimeout\(|context\.WithDeadline|CancelAfter|\bretr(y|ies)\b\s*[:=(]|max_?retries|backoff|Polly|WaitAndRetry|AddStandardResilienceHandler|circuit.?breaker/i, { max: 25 }).join('\n'),
  );
  const cases = tests.reduce((s, f) => s + (read(f).match(/\b(it|test)\s*\(|^\s*(async\s+)?def\s+test_|\bfunc\s+Test\w+\(|\[(Test|TestCase|Fact|Theory)\b|@Test\b|#\[test\]|^\s*(it|test|specify)\s+['"]/gm) || []).length, 0);
  section(
    'Tests',
    `${tests.length} files, about ${cases} cases\n` +
      grep(tests, /WebApplicationFactory|WireMock|UseInMemoryDatabase|Substitute\.For|new Mock<|:memory:|nock\(|msw|jest\.mock\(|vi\.mock\(|unittest\.mock|monkeypatch|httptest\.|testcontainers|VCR\.|responses\.(add|activate)/i, { max: 15 }).join('\n'),
  );
  section('Front-end: screens and components', grep(prod.filter((f) => /\.(tsx|jsx|vue|svelte|dart)$/.test(f)), /export\s+(default\s+)?function\s+[A-Z]\w+|export\s+const\s+[A-Z]\w+\s*[:=]|class\s+\w+\s+extends\s+(Stateless|Stateful)Widget|extends\s+(Cubit|Bloc)</, { max: 40 }).join('\n'));
  // --- loose ends already flagged in the code
  section('Loose ends noted in the code', grep(code, /\b(TODO|FIXME|HACK|XXX)\b/, { max: 25, comments: true }).join('\n'));
}

console.log('\n--- end of inventory ---');
