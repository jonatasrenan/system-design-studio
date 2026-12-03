/* global marked, mermaid */
// Este arquivo renderiza DOIS modos com o mesmo código:
//  - vivo (viewer local): dados via /api + SSE
//  - estático (página compartilhada, gerada por tools/share.mjs): dados embutidos
//    em window.__DATA__ + auto-refresh por polling. Toda melhoria feita aqui
//    entra idêntica no compartilhado — se algo precisar divergir, combinar com o usuário.
const STATIC = !!window.__STATIC__;
// Configuração base: toda chamada a mermaid.initialize SUBSTITUI a configuração
// inteira (não faz merge), então quem re-inicializa precisa reenviar o tema junto —
// senão o diagrama volta ao tema claro.
const MERMAID_BASE = {
  startOnLoad: false,
  theme: 'dark',
  securityLevel: 'loose',
  // largura do diagrama é decisão de renderização, não do .mmd: rótulo longo quebra
  // em linhas (em vez de esticar o nó) e o espaçamento entre nós fica menor.
  flowchart: { useMaxWidth: true, htmlLabels: true, wrappingWidth: 160, nodeSpacing: 28, rankSpacing: 44, padding: 8 },
  elk: { mergeEdges: true, nodePlacementStrategy: 'BRANDES_KOEPF' },
  // ER: slightly tighter boxes so a 15-entity model fits the width at a readable size
  er: { useMaxWidth: true, fontSize: 12, entityPadding: 12, minEntityWidth: 90, minEntityHeight: 50, layoutDirection: 'TB' },
};
const mermaidInit = (renderer) =>
  mermaid.initialize({ ...MERMAID_BASE, flowchart: { ...MERMAID_BASE.flowchart, defaultRenderer: renderer } });
mermaidInit('dagre-wrapper');

// O motor padrão (dagre) empilha ramos lado a lado e cresce sempre para os lados.
// O ELK compacta em camadas e cresce para baixo — é o que mantém o desenho legível
// quando a largura acaba. Se ele falhar (ou devolver um SVG sem nós, do qual os
// tooltips dependem), cai para o motor padrão sem que o usuário perceba.
// Direction of the main diagram is a rendering choice too: a left-to-right source
// with five grouped layers becomes a 25%-zoom strip; top-down keeps every label
// readable at fit-to-width. The reader can flip it; the .mmd stays as written.
const DIAGRAM_DIR_KEY = 'sd-diagram-direction';
const diagramDirection = () => {
  try {
    return localStorage.getItem(DIAGRAM_DIR_KEY) || 'TB';
  } catch {
    return 'TB';
  }
};
const withDirection = (src, dir) =>
  dir ? src.replace(/^(\s*)(flowchart|graph)\s+(LR|RL|TB|TD|BT)\b/, `$1$2 ${dir}`) : src;

// Edge labels are what makes a busy map grow sideways: ELK lays every label out on
// one line next to its edge, so 27 labelled edges cost more width than 15 nodes.
// The layout therefore never sees the text: the viewer draws a numbered marker on
// each step edge and shows the text on hover ('hover', default) or draws it along
// the edge ('along').
const DIAGRAM_LABELS_KEY = 'sd-diagram-labels';
const diagramLabelsPref = () => {
  try {
    return localStorage.getItem(DIAGRAM_LABELS_KEY) === 'along' ? 'along' : 'hover';
  } catch {
    return 'hover';
  }
};
const EDGE_RE = /^(\s*)([A-Za-z0-9_]+)\s*(-->|-\.->|==>)\s*\|([^|]+)\|\s*([A-Za-z0-9_]+)\s*$/;
function edgeList(src) {
  const edges = [];
  for (const raw of src.split('\n')) {
    const m = raw.match(EDGE_RE);
    if (!m) continue;
    const label = m[4].trim().replace(/^"(.*)"$/, '$1'); // the label may come quoted
    const n = label.match(/^\s*(\d+)\s*[·.]\s*(.*)$/);
    edges.push({ from: m[2], to: m[5], dashed: m[3] === '-.->', n: n ? Number(n[1]) : null, text: n ? n[2].trim() : label });
  }
  return edges;
}
// The layout runs with no edge labels at all (the layout engine drops a purely
// numeric label anyway); the step numbers are drawn by the viewer as markers.
const stripEdgeLabels = (src) =>
  src
    .split('\n')
    .map((raw) => {
      const m = raw.match(EDGE_RE);
      return m ? `${m[1]}${m[2]} ${m[3]} ${m[5]}` : raw;
    })
    .join('\n');
// step-number markers at the midpoint of each numbered edge; returns one entry per
// path (null where the edge has no number) so hover handlers can use them
function drawStepMarkers(svg, src) {
  const NS = 'http://www.w3.org/2000/svg';
  const edges = edgeList(src);
  svg.querySelectorAll('.edge-step').forEach((e) => e.remove());
  const paths = [...svg.querySelectorAll('path.flowchart-link')];
  return paths.map((p, i) => {
    const cls = p.className.baseVal;
    const from = (cls.match(/LS-([A-Za-z0-9_]+)/) || [])[1];
    const to = (cls.match(/LE-([A-Za-z0-9_]+)/) || [])[1];
    const e = edges[i] && edges[i].from === from && edges[i].to === to ? edges[i] : edges.find((x) => x.from === from && x.to === to);
    if (!e || e.n === null) return null;
    const pt = p.getPointAtLength(p.getTotalLength() * 0.5);
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'edge-step');
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', pt.x);
    c.setAttribute('cy', pt.y);
    c.setAttribute('r', 10);
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('x', pt.x);
    t.setAttribute('y', pt.y + 3.5);
    t.setAttribute('text-anchor', 'middle');
    t.setAttribute('font-size', 10);
    t.textContent = String(e.n);
    g.append(c, t);
    svg.appendChild(g);
    return g;
  });
}
// node id → label text (first line, emoji kept), for the legend
function nodeNames(src) {
  const names = {};
  for (const m of src.matchAll(/^\s*([A-Za-z0-9_]+)\[([^\]]*)\]/gm)) names[m[1]] = m[2].split('<br>')[0].replace(/^"|"$/g, '').trim();
  return names;
}

// Full labels, placed by us: the layout runs with number-only edge labels (tight),
// then each edge's text is drawn at a different point along its own path — 38%,
// 62%, 28%… — skipping spots that collide with a node or with a label already
// placed. Labels stop sharing one horizontal band, which is what made the map wide.
function overlayEdgeLabels(svg, src) {
  const NS = 'http://www.w3.org/2000/svg';
  const edges = edgeList(src);
  svg.querySelectorAll('.edge-note').forEach((e) => e.remove());
  const boxes = [];
  for (const g of svg.querySelectorAll('g.node')) {
    const t = (g.getAttribute('transform') || '').match(/translate\(([-\d.]+),\s*([-\d.]+)\)/);
    const bb = g.getBBox();
    if (t) boxes.push({ x: +t[1] + bb.x - 4, y: +t[2] + bb.y - 4, w: bb.width + 8, h: bb.height + 8 });
  }
  const overlaps = (a, b) => !(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y);
  const wrap = (t, max) => {
    const out = [];
    let cur = '';
    for (const w of t.split(/\s+/)) {
      if ((cur + ' ' + w).trim().length > max && cur) {
        out.push(cur);
        cur = w;
      } else cur = (cur + ' ' + w).trim();
    }
    if (cur) out.push(cur);
    return out;
  };
  const paths = [...svg.querySelectorAll('path.flowchart-link')];
  const fs = 11;
  paths.forEach((p, i) => {
    const cls = p.className.baseVal;
    const from = (cls.match(/LS-([A-Za-z0-9_]+)/) || [])[1];
    const to = (cls.match(/LE-([A-Za-z0-9_]+)/) || [])[1];
    const e = edges[i] && edges[i].from === from && edges[i].to === to ? edges[i] : edges.find((x) => x.from === from && x.to === to);
    if (!e || !e.text) return;
    const lines = wrap(e.text, 24);
    const w = Math.max(...lines.map((l) => l.length)) * fs * 0.56 + 10;
    const h = lines.length * (fs + 3) + 6;
    const L = p.getTotalLength();
    let best = null;
    // the step number sits at the midpoint — start beside it, not on it
    for (const t of [0.38, 0.62, 0.28, 0.72, 0.18, 0.82, 0.5, 0.1, 0.9]) {
      const pt = p.getPointAtLength(L * t);
      const box = { x: pt.x - w / 2, y: pt.y - h / 2, w, h };
      if (!boxes.some((b) => overlaps(b, box))) {
        best = box;
        break;
      }
    }
    if (!best) {
      const pt = p.getPointAtLength(L * 0.5);
      best = { x: pt.x - w / 2, y: pt.y - h / 2, w, h };
    }
    boxes.push(best);
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', `edge-note${e.dashed ? ' dashed' : ''}`);
    g.dataset.from = from;
    g.dataset.to = to;
    const rect = document.createElementNS(NS, 'rect');
    for (const [k, v] of Object.entries({ x: best.x, y: best.y, width: w, height: h, rx: 3 })) rect.setAttribute(k, v);
    g.appendChild(rect);
    lines.forEach((ln, k) => {
      const tx = document.createElementNS(NS, 'text');
      tx.setAttribute('x', best.x + w / 2);
      tx.setAttribute('y', best.y + 4 + (k + 1) * (fs + 3) - 3);
      tx.setAttribute('text-anchor', 'middle');
      tx.setAttribute('font-size', fs);
      tx.textContent = ln;
      g.appendChild(tx);
    });
    svg.appendChild(g);
  });
}

// Default mode: the map carries only the step numbers; the full text of an edge
// shows up when the pointer is over the line (or its number), with that edge lit
// and the rest dimmed — the same tooltip the nodes use. A wide invisible stroke
// over each path makes a 1px line hoverable.
function attachEdgeTooltips(container, src, markers = []) {
  const edges = edgeList(src);
  if (!edges.length) return;
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.id = 'node-tip';
    document.body.appendChild(tipEl);
  }
  const names = nodeNames(src);
  const paths = [...container.querySelectorAll('path.flowchart-link')];
  const labels = markers; // one per path, null where the edge has no step number
  const allPaths = [...container.querySelectorAll('.edgePaths path')];
  const place = (e) => {
    const pad = 14;
    const w = tipEl.offsetWidth;
    const x = Math.min(e.clientX + pad, window.innerWidth - w - 8);
    const y = e.clientY + pad + tipEl.offsetHeight > window.innerHeight ? e.clientY - tipEl.offsetHeight - pad : e.clientY + pad;
    tipEl.style.left = `${x}px`;
    tipEl.style.top = `${y}px`;
  };
  paths.forEach((p, i) => {
    const cls = p.className.baseVal;
    const from = (cls.match(/LS-([A-Za-z0-9_]+)/) || [])[1];
    const to = (cls.match(/LE-([A-Za-z0-9_]+)/) || [])[1];
    const e = edges[i] && edges[i].from === from && edges[i].to === to ? edges[i] : edges.find((x) => x.from === from && x.to === to);
    if (!e) return;
    const hit = p.cloneNode(false);
    hit.removeAttribute('id');
    hit.removeAttribute('marker-end');
    hit.removeAttribute('marker-start');
    hit.setAttribute('class', 'edge-hit');
    p.after(hit);
    const show = (ev) => {
      allPaths.forEach((p2) => {
        p2.classList.toggle('edge-hl', p2 === p);
        p2.classList.toggle('edge-dim', p2 !== p && !p2.classList.contains('edge-hit'));
      });
      labels.forEach((l, j) => l && l.classList.toggle('edge-dim', j !== i));
      tipEl.innerHTML =
        `<b>${e.n !== null ? `${e.n} — ` : ''}${esc(names[from] ?? from)} → ${esc(names[to] ?? to)}</b>` + `<span>${esc(e.text)}</span>`;
      tipEl.style.display = 'block';
      place(ev);
    };
    const hide = () => {
      allPaths.forEach((p2) => p2.classList.remove('edge-hl', 'edge-dim'));
      labels.forEach((l) => l && l.classList.remove('edge-dim'));
      tipEl.style.display = 'none';
    };
    for (const target of [hit, labels[i]].filter(Boolean)) {
      target.style.cursor = 'help';
      target.addEventListener('mouseenter', show);
      target.addEventListener('mousemove', place);
      target.addEventListener('mouseleave', hide);
    }
  });
}

async function renderFlowchart(id, src, { direction } = {}) {
  const isFlowchart = /^\s*(flowchart|graph)\b/.test(src);
  if (isFlowchart && direction) src = withDirection(src, direction);
  if (isFlowchart) {
    try {
      mermaidInit('elk');
      const out = await mermaid.render(`${id}-elk`, src);
      const probe = document.createElement('div');
      probe.innerHTML = out.svg;
      if (probe.querySelector('svg') && probe.querySelectorAll('.node').length) return out;
    } catch {
      /* cai para o motor padrão */
    }
  }
  mermaidInit('dagre-wrapper');
  return mermaid.render(id, src);
}

// Tachado só com ~~duplo~~: o default do marked/GFM aceita ~simples~, o que
// transforma aproximações ("~0,5M ... ~30 B") em texto riscado e quebra o ** no meio.
marked.use({
  tokenizer: {
    del(src) {
      if (!src.startsWith('~')) return false;
      const cap = /^~~(?=[^\s~])([\s\S]*?[^\s~])~~(?!~)/.exec(src);
      if (cap) return { type: 'del', raw: cap[0], text: cap[1], tokens: this.lexer.inlineTokens(cap[1]) };
      return { type: 'text', raw: '~', text: '~' }; // ~ solto = "aproximadamente", nunca risco
    },
  },
});

const $ = (s) => document.querySelector(s);
const state = {
  sessions: [],
  learnings: '',
  patterns: '',
  guardrails: '',
  current: null,
  session: null,
  activeTab: null,
};
let mermaidSeq = 0;

// abas fixas, independentes da sessão
const GLOBAL_TABS = [
  { id: '__guardrails__', label: '🛡 Guardrails', key: 'guardrails' },
  { id: '__learnings__', label: '🧠 Learnings', key: 'learnings' },
  { id: '__patterns__', label: '🧩 Patterns', key: 'patterns' },
];

// Zoom do diagrama: "ajustar" cabe na largura disponível; acima disso o diagrama
// cresce e o contêiner rola, o que preserva a legibilidade em desenho largo.
function setupDiagramZoom(root, wrap) {
  const svg = wrap.querySelector('svg');
  if (!svg) return;
  const box = svg.viewBox?.baseVal;
  const natural = box?.width || svg.getBoundingClientRect().width || 1;
  const label = root.querySelector('.diagram-zoom-val');
  let z = null; // null = ajustar à largura
  const apply = () => {
    const avail = wrap.clientWidth || natural;
    const fit = Math.min(1, avail / natural);
    const factor = z ?? fit;
    svg.style.width = `${natural * factor}px`;
    svg.style.maxWidth = 'none';
    svg.style.height = 'auto';
    wrap.classList.toggle('is-zoomed', factor > fit + 0.001);
    label.textContent = `${Math.round(factor * 100)}%`;
  };
  // only the zoom buttons — the toolbar also holds the direction and text toggles
  root.querySelectorAll('.diagram-zoom button[data-z]').forEach((b) => {
    b.onclick = () => {
      const avail = wrap.clientWidth || natural;
      const fit = Math.min(1, avail / natural);
      if (b.dataset.z === 'fit') z = null;
      else z = Math.min(3, Math.max(0.2, (z ?? fit) * (b.dataset.z === 'in' ? 1.25 : 0.8)));
      apply();
    };
  });
  // arrastar para deslocar quando estiver ampliado
  let drag = null;
  wrap.addEventListener('pointerdown', (e) => {
    if (!wrap.classList.contains('is-zoomed') || e.target.closest('.node')) return;
    drag = { x: e.clientX, y: e.clientY, l: wrap.scrollLeft, t: wrap.scrollTop };
    wrap.setPointerCapture(e.pointerId);
  });
  wrap.addEventListener('pointermove', (e) => {
    if (!drag) return;
    wrap.scrollLeft = drag.l - (e.clientX - drag.x);
    wrap.scrollTop = drag.t - (e.clientY - drag.y);
  });
  wrap.addEventListener('pointerup', () => (drag = null));
  addEventListener('resize', apply, { passive: true });
  apply();
}

function tabTitle(file) {
  const m = file.content.match(/^#\s+(.+)$/m);
  if (m) return m[1].trim();
  return file.name.replace(/^\d+-/, '').replace(/\.md$/, '');
}

// Diagrams inside a stage's markdown (ER on the data-model tab, zoom sub-diagrams in
// design) get the same treatment as the main diagram: they break out of the 900px
// text column when they need the width, fit to it, and zoom/drag like the main one.
async function renderMermaidIn(container) {
  const blocks = container.querySelectorAll('code.language-mermaid');
  for (const code of blocks) {
    const src = code.textContent;
    const holder = document.createElement('div');
    holder.className = 'mermaid-block';
    try {
      const { svg } = await renderFlowchart(`mm-${++mermaidSeq}`, src);
      holder.innerHTML = `<div class="diagram-zoom">
          <button data-z="out" title="Zoom out">−</button>
          <button data-z="fit" title="Fit to width">fit</button>
          <button data-z="in" title="Zoom in">+</button>
          <span class="diagram-zoom-val">100%</span>
        </div><div class="diagram-wrap"></div>`;
      const wrap = holder.querySelector('.diagram-wrap');
      wrap.innerHTML = svg;
      code.closest('pre').replaceWith(holder);
      // wider than the text column → full-bleed, so the fit-to-width factor stays readable
      const natural = wrap.querySelector('svg')?.viewBox?.baseVal?.width || 0;
      if (natural > holder.clientWidth) holder.classList.add('wide');
      setupDiagramZoom(holder, wrap);
      continue;
    } catch (e) {
      holder.innerHTML = `<pre>${src}</pre><p style="color:#ef4444">mermaid: ${e.message}</p>`;
    }
    code.closest('pre').replaceWith(holder);
  }
}

const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function fmtCost(n) {
  return typeof n === 'number' ? n.toLocaleString('pt-BR', { maximumFractionDigits: 0 }) : esc(n);
}

function renderOverview(sc) {
  if (!sc) {
    return `<div class="empty"><p>No scorecard yet — the Overview fills in as the design progresses
      (SLOs and capacity alongside the requirements, costs as components come in, failure classes during the review, and scores during grading).</p></div>`;
  }
  const parts = [];

  // cards de topo: Custo total primeiro (o número-manchete, em verde);
  // guardrails só chama atenção quando há falha aberta (vermelho)
  const cards = [];
  const items = sc.costs?.items || [];
  const numeric = items.every((i) => typeof i.cost === 'number');
  // custo em 10x: explícito onde a escala não é linear (cost10x); extrapolado ×10 nos demais
  const has10x = items.some((i) => typeof i.cost10x === 'number');
  const total10x = items.reduce(
    (s, i) => s + (typeof i.cost10x === 'number' ? i.cost10x : typeof i.cost === 'number' ? i.cost * 10 : 0),
    0
  );
  if (items.length) {
    const total = items.reduce((s, i) => s + (typeof i.cost === 'number' ? i.cost : 0), 0);
    cards.push(`<div class="card good"><div class="card-label">Total cost</div>
      <div class="card-value">${numeric ? fmtCost(total) : '—'} <small>${esc(sc.costs.unit || '')}</small></div>
      ${has10x ? `<div class="card-sub">≈ ${fmtCost(total10x)} at 10x scale</div>` : ''}</div>`);
  }
  const g = sc.guardrails;
  if (g) {
    const cls = g.fail > 0 ? 'bad' : '';
    const premises = g.premises ?? 0;
    const acceptedRisks = g.accepted_risks ?? 0;
    // extra states shown only when in use — premises/accepted risks don't count against the design,
    // so they get the same neutral visual treatment as "n/a", never the "bad" one
    const extra = [premises ? `${premises} to validate` : '', acceptedRisks ? `${acceptedRisks} accepted risk(s)` : '']
      .filter(Boolean)
      .join(' · ');
    // public page: no internal vocabulary — "guardrails/pass/fail" becomes design language
    cards.push(
      STATIC
        ? `<div class="card ${cls}"><div class="card-label">Failure classes reviewed</div>
      <div class="card-value">${g.pass ?? 0} ok · ${g.fail ?? 0} open · ${g.na ?? 0} not applicable</div>
      ${extra ? `<div class="card-sub">${esc(extra)}</div>` : ''}</div>`
        : `<div class="card ${cls}"><div class="card-label">Guardrails</div>
      <div class="card-value">${g.pass ?? 0} pass · ${g.fail ?? 0} fail · ${g.na ?? 0} n/a</div>
      ${extra ? `<div class="card-sub">${esc(extra)}</div>` : ''}</div>`
    );
  }
  if (cards.length) parts.push(`<div class="cards">${cards.join('')}</div>`);

  const table = (title, head, rows) =>
    `<h2>${title}</h2><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
     <tbody>${rows.join('')}</tbody></table>`;

  if (items.length)
    parts.push(
      table(
        '💰 Costs by component',
        ['Component', `Cost (${esc(sc.costs.unit || '')})`, ...(has10x ? ['At 10x'] : []), 'Assumptions'],
        items.map(
          (i) =>
            `<tr><td>${esc(i.component)}</td><td class="num">${fmtCost(i.cost)}</td>` +
            (has10x
              ? `<td class="num">${typeof i.cost10x === 'number' ? fmtCost(i.cost10x) : `<span class="muted">×10</span>`}</td>`
              : '') +
            `<td>${esc(i.notes)}</td></tr>`
        )
      )
    );
  if (sc.slos?.length)
    parts.push(table('🎯 SLOs', ['SLO', 'Target'], sc.slos.map((s) => `<tr><td>${esc(s.name)}</td><td>${esc(s.target)}</td></tr>`)));
  if (sc.capacity?.length)
    parts.push(table('📈 Capacity', ['Dimension', 'Value'], sc.capacity.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.value)}</td></tr>`)));
  if (g?.failures?.length)
    parts.push(`<h2>🛡 Open failures${STATIC ? '' : ' (guardrails)'}</h2><ul>${g.failures.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>`);
  if (sc.risks?.length)
    parts.push(`<h2>⚠️ Accepted risks</h2><ul>${sc.risks.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`);

  return `<div class="md overview">${parts.join('') || '<p class="empty">empty scorecard</p>'}</div>`;
}

async function renderTab() {
  renderPrompts();
  const content = $('#content');
  const s = state.session;
  if (!s && !GLOBAL_TABS.some((t) => t.id === state.activeTab)) {
    // no design yet: the screen teaches how to start
    const cmd = (p) => `<span class="start-cmd"><code>${esc(p)}</code><button data-p="${esc(p)}">copy</button></span>`;
    content.innerHTML = `<div class="md start"><h1>Getting started</h1>
      <div class="hint"><p>There is no design in this folder yet. Each design is a session: you talk to Claude in the terminal and follow the design here. No code is written here.</p></div>
      <ol>
        <li>In the terminal, in this folder, open Claude Code:${cmd('claude')}</li>
        <li>Say what you want to design:${cmd("let's work on a system design for <problem>")}</li>
        <li>If code already exists, start from it:${cmd("let's design from the existing code in <folder>")}</li>
        <li>Claude comes back with a short numbered list of requirements. Answer the ones that matter and say <code>default</code> for the rest.</li>
        <li>Follow along here. The stages show up in the bar above as the design advances: problem, requirements, estimates, design, diagram, review and the POC.</li>
        <li>With the design on screen, ask for the review and rehearse the defense:${cmd('review this design')}${cmd('be the mesa')}</li>
      </ol>
      <p>The <strong>Ready prompts</strong> tab, on the right edge, has what to say at each stage. On the right, <strong>Guardrails</strong> is the checklist every design is reviewed against, <strong>Learnings</strong> the mistakes to avoid and <strong>Patterns</strong> what is already decided.</p></div>`;
    wireCopy(content);
    return;
  }
  const scrollPos = content.scrollTop;
  if (state.activeTab === '__overview__') {
    content.innerHTML = renderOverview(s.scorecard);
  } else if (state.activeTab === '__diagram__') {
    if (!s.diagram) {
      content.innerHTML = '<div class="empty"><p>No diagram yet — it shows up here as soon as the design starts taking shape.</p></div>';
    } else {
      const comps = s.scorecard?.components || [];
      // ficha do componente: o hover responde rápido; aqui é o material de estudo
      const compCard = (c) => {
        const row = (label, v) => (v ? `<div class="comp-row"><b>${label}</b><span>${esc(v)}</span></div>` : '');
        const tr = c.tradeoff
          ? `<a class="tr-link" data-tab="40-tradeoffs.md" data-tr="${esc(c.tradeoff)}">→ trade-off ${esc(c.tradeoff)}</a>`
          : '';
        return `<div class="comp" id="comp-${norm(c.name).replace(/ /g, '-')}"><b class="comp-name">${esc(c.name)}</b>
          ${row('What it is', c.what)}
          ${row('Role', c.purpose)}
          ${row('If it fails', c.failure)}
          ${row('How it scales', c.scaling)}
          ${row('Why', c.why)}
          ${row('Alternatives', c.rejected?.length ? c.rejected.join(' · ') : '')}${tr}</div>`;
      };
      const legend = comps.length ? `<div class="comp-legend">${comps.map(compCard).join('')}</div>` : '';
      content.innerHTML = `<div class="diagram-zoom">
          <span class="story-ctl">
            <button data-story="start" title="Walks the diagram step by step, following the numbered edges (← and → keys)">▶ tell the story</button>
            <button data-story="prev" title="Previous step (←)" hidden>◀</button>
            <span class="story-pos" hidden></span>
            <button data-story="next" title="Next step (→)" hidden>▶</button>
            <button data-story="stop" title="Leave the story (Esc)" hidden>✕</button>
          </span>
          <button data-present title="Shows only the diagram, full screen (Esc to leave)">⛶ present</button>
          <button data-dir></button>
          <button data-labels></button>
          <button data-z="out" title="Zoom out">−</button>
          <button data-z="fit" title="Fit to width">fit</button>
          <button data-z="in" title="Zoom in">+</button>
          <span class="diagram-zoom-val">100%</span>
        </div><div class="story-caption" hidden></div><div class="diagram-wrap"></div><div class="type-legend"></div>${legend}`;
      const wrap = content.querySelector('.diagram-wrap');
      const updateToggles = () => {
        const dir = diagramDirection();
        const labelsPref = diagramLabelsPref();
        const d = content.querySelector('[data-dir]');
        d.textContent = dir === 'TB' ? '↓ top-down' : '→ left-right';
        d.title = `Layout direction: ${dir === 'TB' ? 'top-down (click for left-to-right)' : 'left-to-right (click for top-down)'}`;
        const l = content.querySelector('[data-labels]');
        l.textContent = labelsPref === 'along' ? 'text: on map' : 'text: on hover';
        l.title =
          labelsPref === 'along'
            ? 'Edge text drawn along each edge — click to show it only on hover'
            : 'Edge text shows when the pointer is over a line or a step number — click to draw it on the map';
      };
      // a toggle re-draws only the drawing, in place: the wrap keeps its current height
      // while the new SVG is computed, so the cards below don't jump up and back down
      const draw = async () => {
        updateToggles();
        wrap.style.minHeight = `${wrap.clientHeight}px`;
        try {
          // the layout never sees edge text: the viewer draws the step markers and, on
          // request, the text along each edge; the full text is always one hover away
          const { svg } = await renderFlowchart(`mm-${++mermaidSeq}`, stripEdgeLabels(s.diagram), { direction: diagramDirection() });
          wrap.innerHTML = svg;
          const svgEl = wrap.querySelector('svg');
          const markers = drawStepMarkers(svgEl, s.diagram);
          if (diagramLabelsPref() === 'along') overlayEdgeLabels(svgEl, s.diagram);
          attachEdgeTooltips(wrap, s.diagram, markers);
          setupDiagramZoom(content, wrap);
          // ordem de pintura: arestas atrás de rótulos e nós (fundo → arestas → rótulos → nós)
          wrap.querySelectorAll('.edgePaths').forEach((ep) => {
            const anchor =
              ep.parentNode.querySelector(':scope > .edgeLabels') || ep.parentNode.querySelector(':scope > .nodes');
            if (anchor) ep.parentNode.insertBefore(ep, anchor);
          });
          attachNodeTooltips(wrap, comps);
          colorNodesByType(svgEl, content.querySelector('.type-legend'));
          setupStory(content, svgEl, s, markers);
        } catch (e) {
          wrap.innerHTML = `<pre>${s.diagram}</pre><p style="color:#ef4444">mermaid: ${e.message}</p>`;
        }
        wrap.style.minHeight = '';
      };
      content.querySelector('[data-dir]').onclick = () => {
        try {
          localStorage.setItem(DIAGRAM_DIR_KEY, diagramDirection() === 'TB' ? 'LR' : 'TB');
        } catch {}
        draw();
      };
      content.querySelector('[data-labels]').onclick = () => {
        try {
          localStorage.setItem(DIAGRAM_LABELS_KEY, diagramLabelsPref() === 'along' ? 'hover' : 'along');
        } catch {}
        draw();
      };
      content.querySelector('[data-present]').onclick = togglePresent;
      await draw();
      // clique na ficha → rola até o nó no diagrama e o destaca (inverso do clique no nó)
      content.querySelectorAll('.comp').forEach((card) => {
        card.addEventListener('click', (e) => {
          if (e.target.closest('.tr-link')) return;
          const node = wrap.querySelector(`.node[data-comp="${card.id.slice(5)}"]`);
          if (!node) return;
          node.scrollIntoView({ behavior: 'smooth', block: 'center' });
          node.classList.add('node-flash');
          setTimeout(() => node.classList.remove('node-flash'), 1600);
        });
      });
      content.querySelectorAll('.tr-link').forEach((a) => {
        a.onclick = async () => {
          await manualNav(a.dataset.tab);
          // rola até a entrada do trade-off e a acende ("## 5. Título")
          const n = (String(a.dataset.tr || '').match(/\d+/) || [])[0];
          if (!n) return;
          const h = [...content.querySelectorAll('.md h2')].find((el) => el.textContent.trim().startsWith(`${n}.`));
          if (!h) return;
          h.scrollIntoView({ behavior: 'smooth', block: 'start' });
          h.classList.add('tr-flash');
          setTimeout(() => h.classList.remove('tr-flash'), 2000);
        };
      });
    }
  } else if (GLOBAL_TABS.some((t) => t.id === state.activeTab)) {
    const tab = GLOBAL_TABS.find((t) => t.id === state.activeTab);
    content.innerHTML = `<div class="md">${marked.parse(state[tab.key] || '_empty_')}</div>`;
    await renderMermaidIn(content);
  } else {
    const file = s.files.find((f) => f.name === state.activeTab);
    content.innerHTML =
      !file && OPTIONAL_STAGES[state.activeTab]
        ? renderOptionalStage(state.activeTab, s.files)
        : `<div class="md">${file ? marked.parse(file.content) : ''}</div>`;
    await renderMermaidIn(content);
  }
  content.scrollTop = scrollPos;
}

// pipeline stage → [label, matching tab]
const STAGE_META = {
  '00-problem.md': ['Problem', '00-problem.md'],
  '10-requirements.md': ['Requirements', '10-requirements.md'],
  '20-estimates.md': ['Estimates', '20-estimates.md'],
  '25-domain.md': ['Domain', '25-domain.md'],
  '30-design.md': ['Design', '30-design.md'],
  '35-data-model.md': ['Data Model', '35-data-model.md'],
  'diagram.mmd': ['Diagram', '__diagram__'],
  'scorecard.json': ['Overview', '__overview__'],
  '40-tradeoffs.md': ['Trade-offs', '40-tradeoffs.md'],
  '45-review.md': ['Review', '45-review.md'],
  '50-operations.md': ['Operations', '50-operations.md'],
  '70-poc.md': ['POC/MVP', '70-poc.md'],
  '90-faq.md': ['Questions', '90-faq.md'],
};
const STATUS_TITLE = {
  ok: 'up to date — consistent with the last baseline',
  editado: 'being edited — diverged from the baseline (work in progress)',
  desatualizado: 'STALE — an upstream changed and this stage wasn\'t revisited',
  pendente: 'pending — doesn\'t exist yet',
  stub: 'template created, content not written yet',
  falhas: 'review open — there are FAILs awaiting a fix or a conscious record',
};

// --- tooltip nos nós do SVG do diagrama (descrição · por quê · descartadas) ---
const norm = (s) =>
  (s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

function bestComponent(label, comps) {
  const L = new Set(norm(label).split(' '));
  let best = null;
  let bestScore = 0;
  for (const c of comps) {
    const toks = norm(c.name).split(' ').filter(Boolean);
    if (!toks.length) continue;
    const hit = toks.filter((t) => L.has(t)).length / toks.length;
    if (hit > bestScore) {
      bestScore = hit;
      best = c;
    }
  }
  return bestScore >= 0.5 ? best : null;
}

let tipEl = null;
function attachNodeTooltips(container, comps) {
  if (!comps.length) return;
  if (!tipEl) {
    tipEl = document.createElement('div');
    tipEl.id = 'node-tip';
    document.body.appendChild(tipEl);
  }
  container.querySelectorAll('.node').forEach((node) => {
    const comp = bestComponent(node.textContent, comps);
    if (!comp) return;
    node.style.cursor = 'pointer';
    node.dataset.comp = norm(comp.name).replace(/ /g, '-');
    // clique no nó → rola até a ficha do componente na legenda
    node.addEventListener('click', () => {
      const card = document.getElementById(`comp-${norm(comp.name).replace(/ /g, '-')}`);
      if (!card) return;
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.add('flash');
      setTimeout(() => card.classList.remove('flash'), 1600);
    });
    // realce: hover no nó acende as arestas dele e esmaece o resto (leitura de diagrama denso)
    const mid = (node.id.match(/^flowchart-(.+)-\d+$/) || [])[1];
    const setHighlight = (on) => {
      const paths = [...container.querySelectorAll('.edgePaths path')];
      const labels = [...container.querySelectorAll('.edgeLabels > g')];
      paths.forEach((p2, i) => {
        const touches =
          on &&
          mid &&
          (p2.classList.contains(`LS-${mid}`) ||
            p2.classList.contains(`LE-${mid}`) ||
            new RegExp(`[-_]${mid}[-_]`).test(p2.id || ''));
        p2.classList.toggle('edge-hl', !!touches);
        p2.classList.toggle('edge-dim', on && !touches);
        labels[i]?.classList.toggle('edge-dim', on && !touches);
      });
    };
    node.addEventListener('mouseenter', () => {
      setHighlight(true);
      tipEl.innerHTML =
        `<b>${esc(comp.name)}</b><span>${esc(comp.purpose)}</span>` +
        (comp.tradeoff ? `<u>→ trade-off ${esc(comp.tradeoff)}</u>` : '');
      tipEl.style.display = 'block';
    });
    node.addEventListener('mousemove', (e) => {
      const pad = 14;
      const w = tipEl.offsetWidth;
      const x = Math.min(e.clientX + pad, window.innerWidth - w - 8);
      const y = e.clientY + pad + tipEl.offsetHeight > window.innerHeight ? e.clientY - tipEl.offsetHeight - pad : e.clientY + pad;
      tipEl.style.left = `${x}px`;
      tipEl.style.top = `${y}px`;
    });
    node.addEventListener('mouseleave', () => {
      setHighlight(false);
      tipEl.style.display = 'none';
    });
  });
}

// No follow button: the panel remembers the tab the person was on and only jumps to the
// stage the conversation just changed when nobody has touched the screen for a while.
const HOLD_MS = 20000;
const LAST_TAB_KEY = 'sd-last-tab';
let lastInteraction = 0;
for (const ev of ['pointerdown', 'keydown', 'wheel'])
  document.addEventListener(ev, () => (lastInteraction = Date.now()), { capture: true, passive: true });
const seen = { top: null, stamp: {} };
// the shared page always opens on the Problem: a reader starts from the beginning
const saveLastTab = () => {
  if (!state.current || STATIC) return;
  try {
    localStorage.setItem(LAST_TAB_KEY, JSON.stringify({ slug: state.current, tab: state.activeTab }));
  } catch {}
};
const readLastTab = () => {
  if (STATIC) return null;
  try {
    return JSON.parse(localStorage.getItem(LAST_TAB_KEY) || 'null');
  } catch {
    return null;
  }
};

// manual navigation: switches tab
function manualNav(tabId) {
  state.activeTab = tabId;
  saveLastTab();
  renderHeader();
  renderNav();
  return renderTab();
}

const FILE_TO_TAB = (name) => {
  if (name === 'diagram.mmd') return '__diagram__';
  if (name === 'scorecard.json') return '__overview__';
  if (name?.endsWith('.md')) return name;
  return null;
};

// navegação única: pipeline da sessão + documentos globais
// A missing optional stage (25-domain.md, 35-data-model.md) that was a
// conscious call, not an oversight, has a line under "## Deferred decisions" in
// 40-tradeoffs.md naming it and saying "dismissed" ("dispensad[a/o]" in a
// Portuguese session) — same convention the [deferred] lint uses server-side.
// Returns that line, or null.
// optional stages: the tab opens even with no file, explaining why the stage wasn't done
const OPTIONAL_STAGES = {
  '25-domain.md': {
    title: 'Domain',
    when: 'This stage is optional. It comes in when the dominant risk of the problem is data-shaped: contention, uniqueness, a lifecycle, or an invariant that carries the design.',
    what: 'The bounded contexts, the rules that can never be broken, the lifecycle of the main entities and the vocabulary.',
    ask: "let's model the domain",
  },
  '35-data-model.md': {
    title: 'Data Model',
    when: 'This stage is optional. It comes in with the Domain stage, when the row grain, the keys or the retention of the data decide whether the design holds.',
    what: 'What each row represents, the entities, the keys and indexes, what the database guarantees, and how long each piece of data lives.',
    ask: "let's detail the data model",
  },
};
function renderOptionalStage(name, files) {
  const o = OPTIONAL_STAGES[name];
  const reason = dismissedReason(name, files);
  const status = reason
    ? `<p><strong>Dismissed in this design.</strong> ${esc(reason)}</p>`
    : '<p><strong>Not decided yet.</strong> The call is made when the requirements close.</p>';
  return `<div class="md"><h1>${o.title}</h1><div class="hint">${status}
    <p>${o.when}</p>
    <p><strong>What it would hold:</strong> ${o.what}</p>
    <p><strong>To do it anyway:</strong> ${STATIC ? 'ask for this stage in the design conversation.' : `tell Claude "${o.ask}".`}</p></div></div>`;
}

const DISMISS_KEYWORDS = { '25-domain.md': /dom[íi]nio|domain/i, '35-data-model.md': /modelo\s+de\s+dados|data\s+model/i };
function dismissedReason(stageName, files) {
  const kw = DISMISS_KEYWORDS[stageName];
  if (!kw) return null;
  const tradeoffs = files.find((f) => f.name === '40-tradeoffs.md');
  if (!tradeoffs) return null;
  const m = tradeoffs.content.match(/^##\s+(?:Deferred decisions|Decisões adiadas)\s*$([\s\S]*?)(?=^##\s|\s*$(?![\s\S]))/m);
  if (!m) return null;
  for (const raw of m[1].split('\n')) {
    const line = raw.trim();
    if (/^-\s/.test(line) && kw.test(line) && /dispensad|dismissed/i.test(line)) return line.replace(/^-\s*/, '');
  }
  return null;
}

function renderNav() {
  const el = $('#pipeline');
  const s = state.session;
  const p = s?.pipeline;
  const clickable = new Set();
  let track = '';

  if (s && p) {
    // público com tudo verde: bolinhas de estado (e o ponto "ao vivo") viram ruído — some tudo
    const allGreen = STATIC && p.baseline && p.stages.every((st) => !st.exists || (st.status === 'ok' && !st.stub));
    document.body.classList.toggle('all-green', allGreen);
    // Diagrama sempre tem aba (com estado vazio); Scorecard só liga com dados reais
    const alwaysOpen = new Set(['__diagram__', ...Object.keys(OPTIONAL_STAGES)]);
    const nodes = p.stages.map((st) => {
      const [label, tabId] = STAGE_META[st.name] ?? [st.name, null];
      const enabled = tabId && (st.exists || alwaysOpen.has(tabId));
      if (enabled) clickable.add(tabId);
      const active = tabId === state.activeTab ? ' active' : '';
      // stub (laranja) só cede para "desatualizado" — o alerta vermelho tem prioridade
      let cls = st.status === 'desatualizado' ? 'desatualizado' : st.stub ? 'stub' : st.status;
      let title = `${st.name}: ${STATUS_TITLE[cls]}`;
      // an optional stage that never got a file BUT has a recorded dismissal reads
      // as a conscious call, not a forgotten tab — distinct dashed style, reason on hover
      if (st.status === 'pendente') {
        const reason = dismissedReason(st.name, s.files);
        if (reason) {
          cls = 'dismissed';
          title = `${st.name}: dismissed with reason — "${reason}"`;
        }
      }
      return `<button class="stage ${cls}${active}" data-tab="${enabled ? tabId : ''}"
        title="${esc(title)}" ${enabled ? '' : 'disabled'}>
        <span class="dot"></span>${label}</button>`;
    });
    // arquivos avulsos fora do pipeline viram nós neutros no fim
    for (const f of s.files.filter((f) => !(f.name in STAGE_META))) {
      clickable.add(f.name);
      const active = f.name === state.activeTab ? ' active' : '';
      nodes.push(`<button class="stage extra${active}" data-tab="${f.name}" title="${f.name}">${tabTitle(f)}</button>`);
    }
    track = nodes.join('<span class="arrow">→</span>');
    if (!p.baseline)
      track += '<span class="pipeline-note" title="Consistency between stages starts being tracked after the first baseline (node tools/check.mjs <slug> --baseline)">no baseline</span>';
  }

  // página compartilhada é só a sessão — documentos globais (aprendizados, padrões...) não viajam
  const globals = STATIC
    ? ''
    : GLOBAL_TABS.map((t) => {
        clickable.add(t.id);
        return `<button class="gtab${t.id === state.activeTab ? ' active' : ''}" data-tab="${t.id}">${t.label}</button>`;
      }).join('');

  if (!clickable.has(state.activeTab)) {
    // fallback: primeira etapa clicável na ordem do pipeline (Problema, numa sessão nova) — nunca o scorecard vazio
    const firstStage = s && p ? p.stages.map((st) => (STAGE_META[st.name] ?? [])[1]).find((t) => t && clickable.has(t)) : null;
    state.activeTab = s ? firstStage ?? '__overview__' : '__start__';
  }

  if (!s) {
    clickable.add('__start__');
    track = `<button class="stage${state.activeTab === '__start__' ? ' active' : ''}" data-tab="__start__">Getting started</button>`;
  }

  el.innerHTML = `<div class="pipeline-track">${track}</div><div class="global-tabs">${globals}</div>`;
  el.querySelectorAll('button[data-tab]').forEach((b) => {
    if (!b.dataset.tab) return;
    b.onclick = () => manualNav(b.dataset.tab);
  });
}

function renderHeader() {
  const sel = $('#session-select');
  sel.innerHTML = '';
  for (const s of state.sessions) {
    const o = document.createElement('option');
    o.value = s.slug;
    o.textContent = s.title;
    if (s.slug === state.current) o.selected = true;
    sel.appendChild(o);
  }
  sel.style.display = state.sessions.length && !STATIC ? '' : 'none';
  if (state.session?.meta?.title) {
    // single format "title - jonatasrenan"; the "System Design Studio" suffix is local-viewer only
    document.title = `${state.session.meta.title} - jonatasrenan${STATIC ? '' : ' System Design Studio'}`;
    if (STATIC) $('header h1').textContent = `${state.session.meta.title} - jonatasrenan`;
  }
  const badges = $('#session-badges');
  const meta = state.session?.meta || {};
  badges.innerHTML = '';
  // public page: "in-progress" doesn't show (noise for an external reader); "done" stays
  if (meta.status && !(STATIC && meta.status === 'in-progress'))
    badges.innerHTML += `<span class="badge status-${meta.status}">${meta.status === 'done' ? 'completed' : 'in progress'}</span>`;
  if (state.session && !STATIC) {
    if (state.shareBusy) {
      badges.innerHTML += `<span class="badge">⏳ publishing…</span>`;
    } else if (meta.share?.url) {
      badges.innerHTML += `<a class="badge share" href="${meta.share.url}" target="_blank" title="design published — updates itself on every change">🔗 shared</a><button class="badge share-btn" id="unshare-btn" title="takes the published page down">✕</button>`;
    } else {
      badges.innerHTML += `<button class="badge share-btn" id="share-btn" title="publishes this design to a public link that updates itself">🔗 share</button>`;
    }
  }
  const shareCall = async (action) => {
    state.shareBusy = true;
    renderHeader();
    try {
      const r = await fetch(`/api/session/${encodeURIComponent(state.current)}/${action}`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok) alert(d.error || 'failed to publish');
      else if (state.session) state.session.meta.share = d.share ?? undefined;
    } catch (e) {
      alert(`failed: ${e.message}`);
    }
    state.shareBusy = false;
    renderHeader();
  };
  const sb = $('#share-btn');
  if (sb) sb.onclick = () => shareCall('share');
  const ub = $('#unshare-btn');
  if (ub)
    ub.onclick = () => {
      if (confirm('Unshare? The public page goes offline.')) shareCall('unshare');
    };
}

let loadSeq = 0;
async function load(keepSession = true) {
  const seq = ++loadSeq;
  const data = STATIC
    ? {
        sessions: [{ slug: window.__DATA__.slug, title: window.__DATA__.meta?.title ?? 'design' }],
        learnings: '',
        patterns: '',
        guardrails: '',
      }
    : await (await fetch('/api/sessions')).json();
  if (seq !== loadSeq) return; // resposta atrasada de um load antigo — descarta
  state.sessions = data.sessions;
  state.learnings = data.learnings;
  state.patterns = data.patterns;
  state.guardrails = data.guardrails;
  const fromHash = decodeURIComponent(location.hash.slice(1));
  const exists = (slug) => state.sessions.some((s) => s.slug === slug);
  const first = !state.loadedOnce;
  const idle = Date.now() - lastInteraction > HOLD_MS;
  const saved = first ? readLastTab() : null;
  const top = state.sessions[0] ? `${state.sessions[0].slug}@${state.sessions[0].mtime ?? ''}` : null;
  const topSlug = state.sessions[0]?.slug ?? null;
  if (first) {
    // first load: the session in the address, else the last one the person was on, else the most recent
    state.current = exists(fromHash) ? fromHash : saved && exists(saved.slug) ? saved.slug : topSlug;
  } else if (idle && top !== seen.top && topSlug) {
    state.current = topSlug; // the conversation touched another session and nobody is using the screen
  } else if (!keepSession || !state.current || !exists(state.current)) {
    state.current = exists(fromHash) ? fromHash : topSlug;
  }
  seen.top = top;
  state.session = null;
  if (state.current) {
    if (STATIC) {
      state.session = window.__DATA__;
    } else {
      const r = await fetch(`/api/session/${encodeURIComponent(state.current)}`);
      if (seq !== loadSeq) return;
      if (r.ok) state.session = await r.json();
    }
  }
  if (state.session) {
    const s = state.session;
    const stamp = `${s.lastChanged}@${s.lastChangedAt ?? ''}`;
    const changed = seen.stamp[state.current] !== undefined && seen.stamp[state.current] !== stamp;
    const touched = FILE_TO_TAB(s.lastChanged);
    const valid = (t) => t && (t.startsWith('__') || OPTIONAL_STAGES[t] || s.files.some((f) => f.name === t));
    if (STATIC && first) {
      // public page: the FIRST load always opens on the Problem — reading starts from the beginning.
      // Jumping to the stage just changed only applies to the updates that follow.
      if (s.files.some((f) => f.name === '00-problem.md')) state.activeTab = '00-problem.md';
    } else if (first && saved?.slug === state.current && valid(saved.tab)) {
      state.activeTab = saved.tab; // back to where the person was
    } else if ((first || !state.activeTab || (changed && idle)) && touched) {
      state.activeTab = touched; // the stage the conversation just changed
    }
    seen.stamp[state.current] = stamp;
    state.loadedOnce = true;
    saveLastTab();
  } else {
    // session unavailable (server restarting): the next load goes back to the remembered tab
    state.loadedOnce = false;
  }
  renderHeader();
  renderNav();
  await renderTab();
}

$('#session-select').addEventListener('change', (e) => {
  state.current = e.target.value;
  location.hash = state.current;
  state.activeTab = null;
  load();
});

// vivo: SSE re-carrega a cada mudança de arquivo.
// estático: polling — se uma versão nova foi publicada, recarrega a página inteira.
function connect() {
  if (STATIC) {
    // a snapshot (share.mjs --file) is a photo: nothing to poll, so no live indicator either
    if (window.__SNAPSHOT__) {
      $('#live-dot').style.display = 'none';
      return;
    }
    // HEAD + ETag a cada 5s (só cabeçalhos). Versão nova → atualização SUAVE:
    // baixa o html, extrai os dados embutidos e re-renderiza no lugar (sem reload,
    // preserva scroll/aba de quem está assistindo). Reload completo só se o
    // código da página mudou (__APP_HASH__ diferente).
    let lastTag = null;
    let syncing = false;
    setInterval(async () => {
      if (syncing) return;
      try {
        const r = await fetch(location.href, { method: 'HEAD', cache: 'no-store' });
        const tag = r.headers.get('etag') || r.headers.get('last-modified');
        const changed = lastTag && tag && tag !== lastTag;
        if (tag) lastTag = tag;
        $('#live-dot').classList.remove('off');
        if (!changed) return;
        syncing = true;
        const txt = await (await fetch(location.href, { cache: 'no-store' })).text();
        const hash = txt.match(/__APP_HASH__ = "([^"]+)"/)?.[1];
        const dataLine = txt.match(/window\.__DATA__ = (.+);/)?.[1];
        if (hash && window.__APP_HASH__ && hash !== window.__APP_HASH__) {
          location.reload(); // código novo — precisa do reload de verdade
          return;
        }
        if (dataLine) {
          window.__DATA__ = JSON.parse(dataLine);
          window.__BUILD_AT__ = txt.match(/__BUILD_AT__ = "([^"]+)"/)?.[1] ?? window.__BUILD_AT__;
          await load(); // re-render in place — jumps to the stage just changed only when the reader is idle
        }
        syncing = false;
      } catch {
        syncing = false;
        $('#live-dot').classList.add('off');
      }
    }, 5000);
    return;
  }
  const es = new EventSource('/events');
  es.onopen = () => $('#live-dot').classList.remove('off');
  es.onmessage = () => load();
  es.onerror = () => {
    $('#live-dot').classList.add('off');
    es.close();
    setTimeout(connect, 1500);
  };
}

load();
connect();

// --- "Ready prompts" drawer: fixed text per tab, to pick the conversation back up from there ---
// <between angle brackets> is what the person swaps before sending. Local panel only: on the
// shared page the reader is not the one driving the conversation.
const PROMPTS = {
  '00-problem.md': [
    "let's work on a system design for <problem>",
    "let's design from the existing code in <folder>",
    'the problem changed: <what changed>. Adjust the design',
    'what was left out of scope, and why?',
  ],
  '10-requirements.md': [
    'change requirement <which> to <new value> and update what depends on it',
    'which requirement shapes the solution the most, and why?',
    'is any requirement missing for <scenario>?',
  ],
  '20-estimates.md': [
    'the real volume is <number> per day: redo the math',
    'show the math for <number> step by step',
    'which numbers here are assumptions that need confirming?',
  ],
  '25-domain.md': ["let's model the domain", 'what are the states of <entity>, and who moves each one?'],
  '30-design.md': [
    'what happens at step <N> if <component> is down?',
    'go deeper on the risk <which>',
    'is there a simpler way to do this?',
  ],
  '35-data-model.md': ["let's detail the data model", 'what does the system store, and for how long?'],
  '40-tradeoffs.md': [
    'why <choice>, and not <alternative>?',
    'I want to swap decision <N> for <alternative>: what changes in the design?',
    'which deferred decision is the riskiest?',
  ],
  '50-operations.md': ['how do I roll this back in minutes?', 'who is on call for this, and what pages them?'],
  __diagram__: [
    'explain the diagram in 1 minute',
    'if I remove the component <which>, what breaks?',
    'check that the diagram matches the design',
  ],
  __overview__: [
    'what is the most expensive item, and how do I reduce it?',
    "what's missing to close this design?",
    'compare this design with <other session>',
    'share this design',
  ],
  '90-faq.md': ['ask me the 5 hardest questions about this design', 'be the mesa: I want to rehearse the defense'],
  '45-review.md': ['review this design', 'fix the failure <which>', 'I accept the risk <which>: record it'],
  '70-poc.md': [
    'take this design to the repository at <path>',
    'generate the kickoff prompt to build the POC with several agents',
    'be our design pair while we build: check the pending questions',
    "check what's built against the design: what is a defect and what is polish?",
    "we're behind: what do we cut without losing what the POC proves?",
  ],
  __guardrails__: ['review this design', 'explain item <N> of the checklist with an example from this design'],
  __patterns__: ['this design departs from the pattern <which>: record why in trade-offs', 'record the decision <which> as a pattern'],
  __learnings__: ['record this mistake as a learning: <what happened>'],
};
const PROMPTS_OPEN_KEY = 'sd-prompts-open';
function renderPrompts() {
  const el = $('#prompts');
  if (!el || STATIC) return;
  let open = false;
  try {
    open = localStorage.getItem(PROMPTS_OPEN_KEY) === '1';
  } catch {}
  const toggle = () => {
    try {
      localStorage.setItem(PROMPTS_OPEN_KEY, open ? '0' : '1');
    } catch {}
    renderPrompts();
  };
  el.hidden = false;
  el.classList.toggle('collapsed', !open);
  el.style.top = `${$('#content').getBoundingClientRect().top}px`; // right below the stage bar
  if (!open) {
    // collapsed: a tab on the right edge that opens the drawer
    el.innerHTML = '<button class="prompts-toggle" title="Show the ready prompts">‹<span>💬 Ready prompts</span></button>';
    el.querySelector('.prompts-toggle').onclick = toggle;
    return;
  }
  const title = state.session?.meta?.title;
  const tabLabel =
    Object.values(STAGE_META).find(([, id]) => id === state.activeTab)?.[0] ??
    GLOBAL_TABS.find((t) => t.id === state.activeTab)?.label.replace(/^\S+\s/, '') ??
    '';
  const item = (p) =>
    `<li><span>${esc(p).replace(/&lt;(.+?)&gt;/g, '<em>&lt;$1&gt;</em>')}</span><button data-p="${esc(p)}">copy</button></li>`;
  const general = title
    ? [`let's continue the design "${title}"`, 'where did we leave off?']
    : ["let's work on a system design for <problem>"];
  const here = PROMPTS[state.activeTab] ?? [];
  el.innerHTML = `<h2>Ready prompts<button class="prompts-toggle" title="Collapse">collapse ›</button></h2>
    <p class="prompts-hint">Copy, swap what is <em>&lt;between angle brackets&gt;</em> and paste it in the terminal.</p>
    ${here.length ? `<h3>About ${esc(tabLabel)}</h3><ul>${here.map(item).join('')}</ul>` : ''}
    <h3>To pick it back up</h3><ul>${general.map(item).join('')}</ul>`;
  el.querySelector('.prompts-toggle').onclick = toggle;
  wireCopy(el);
}
// "copy" buttons: the text travels in data-p
function wireCopy(root) {
  for (const b of root.querySelectorAll('button[data-p]'))
    b.onclick = async () => {
      try {
        await navigator.clipboard.writeText(b.dataset.p);
        b.textContent = 'copied';
      } catch {
        b.textContent = 'error';
      }
      setTimeout(() => (b.textContent = 'copy'), 1200);
    };
}

// --- diagram: color by type, step-by-step story and presentation mode ---
// The type of each box comes from the emoji it already carries; nothing changes in the diagram source.
const NODE_TYPES = [
  ['👤', 'Actor', '#e2e8f0'],
  ['🌐', 'Edge', '#38bdf8'],
  ['🧭', 'Routing', '#22d3ee'],
  ['⚙', 'Service', '#34d399'],
  ['🗄', 'Data', '#a78bfa'],
  ['⚡', 'Cache', '#fbbf24'],
  ['📨', 'Queue', '#fb923c'],
  ['⏱', 'Scheduler', '#f472b6'],
  ['📊', 'Analytics', '#facc15'],
  ['🛡', 'Protection', '#f87171'],
  ['🔌', 'External system', '#64748b'],
];
function colorNodesByType(svg, legendEl) {
  const used = new Map();
  svg.querySelectorAll('.node').forEach((node) => {
    const t = NODE_TYPES.find(([e]) => node.textContent.includes(e));
    if (!t) return;
    used.set(t[0], t);
    const shape = node.querySelector('rect, polygon, circle, ellipse, path');
    if (!shape) return;
    shape.style.stroke = t[2];
    shape.style.strokeWidth = '1.6px';
    shape.style.fill = `${t[2]}1f`; // same color, almost transparent
  });
  if (legendEl)
    legendEl.innerHTML = NODE_TYPES.filter(([e]) => used.has(e))
      .map(([, label, color]) => `<span><i style="border-color:${color};background:${color}1f"></i>${label}</span>`)
      .join('');
}

let storyStep = 0; // 0 = outside the story; survives the redraw when the session changes in the conversation
let storyNav = null;
function storySteps(s) {
  const edges = edgeList(s.diagram).filter((e) => e.n !== null);
  const design = s.files.find((f) => f.name === '30-design.md')?.content ?? '';
  const section = design.match(/^##\s+.*(?:hist[óo]ria de uma request|story of a request).*$([\s\S]*?)(?=^##\s|\s*$(?![\s\S]))/im)?.[1] ?? '';
  const told = {};
  for (const m of section.matchAll(/^\s*(\d+)\.\s+(.+)$/gm)) told[Number(m[1])] = m[2].trim();
  return [...new Set(edges.map((e) => e.n))]
    .sort((a, b) => a - b)
    .map((n) => {
      const own = edges.filter((e) => e.n === n);
      return { n, edges: own, text: told[n] ?? own.map((e) => e.text).join(' · ') };
    });
}
function setupStory(content, svg, s, markers) {
  const steps = storySteps(s);
  const ctl = content.querySelector('.story-ctl');
  const caption = content.querySelector('.story-caption');
  const wrap = content.querySelector('.diagram-wrap');
  const btn = (k) => ctl.querySelector(`[data-story="${k}"]`);
  if (!steps.length) {
    ctl.hidden = true;
    storyNav = null;
    return;
  }
  const paths = [...svg.querySelectorAll('path.flowchart-link')];
  const nodeOf = (id) => svg.querySelector(`.node[id^="flowchart-${id}-"]`);
  const hitsOf = (step) => {
    const els = [];
    for (const e of step.edges) {
      paths.forEach((p, i) => {
        if (p.classList.contains(`LS-${e.from}`) && p.classList.contains(`LE-${e.to}`)) els.push(p, markers[i]);
      });
      els.push(nodeOf(e.from), nodeOf(e.to));
    }
    return els.filter(Boolean);
  };
  const show = () => {
    if (storyStep > steps.length) storyStep = steps.length;
    const on = storyStep > 0;
    wrap.classList.toggle('story-on', on);
    svg.querySelectorAll('.story-hit, .story-seen').forEach((el) => el.classList.remove('story-hit', 'story-seen'));
    btn('start').hidden = on;
    for (const k of ['prev', 'next', 'stop']) btn(k).hidden = !on;
    ctl.querySelector('.story-pos').hidden = !on;
    caption.hidden = !on;
    if (!on) return;
    steps.slice(0, storyStep - 1).forEach((st) => hitsOf(st).forEach((el) => el.classList.add('story-seen')));
    const cur = steps[storyStep - 1];
    hitsOf(cur).forEach((el) => {
      el.classList.remove('story-seen');
      el.classList.add('story-hit');
    });
    ctl.querySelector('.story-pos').textContent = `${storyStep} of ${steps.length}`;
    // the step comes from the request story, which is markdown: render bold/code instead of showing the asterisks
    caption.innerHTML = `<b>${cur.n}</b><span>${marked.parseInline(cur.text)}</span>`;
    btn('prev').disabled = storyStep === 1;
    btn('next').disabled = storyStep === steps.length;
  };
  storyNav = (d) => {
    if (d === 'stop') storyStep = 0;
    else if (d === 'start') storyStep = 1;
    else storyStep = Math.min(steps.length, Math.max(1, storyStep + d));
    show();
  };
  btn('start').onclick = () => storyNav('start');
  btn('prev').onclick = () => storyNav(-1);
  btn('next').onclick = () => storyNav(1);
  btn('stop').onclick = () => storyNav('stop');
  show();
}
function togglePresent() {
  const on = !document.body.classList.contains('present');
  document.body.classList.toggle('present', on);
  try {
    if (on) document.documentElement.requestFullscreen?.();
    else if (document.fullscreenElement) document.exitFullscreen?.();
  } catch {}
}
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) document.body.classList.remove('present');
});
document.addEventListener('keydown', (e) => {
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  if (state.activeTab !== '__diagram__') return;
  if (e.key === 'Escape') {
    if (document.body.classList.contains('present') && !document.fullscreenElement) document.body.classList.remove('present');
    else if (storyStep) storyNav?.('stop');
  } else if (storyNav && e.key === 'ArrowRight') storyNav(storyStep ? 1 : 'start');
  else if (storyNav && storyStep && e.key === 'ArrowLeft') storyNav(-1);
});
