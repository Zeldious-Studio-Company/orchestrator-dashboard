// Issue #31 : tous les nœuds d'un orchestrateur sur la carte : chaque agent d'un workflow a sa propre bulle (son libellé), au lieu
// d'une seule bulle « workflow-subagent » ; la carte montre toutes les sessions et tous les types d'agents, sans « +N ».
// Lancer : node --test test/issue-31.test.cjs   (Node 18+, aucune dépendance)
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const L = require(path.join(ROOT, 'lib.cjs'));

test('agentTypeOf : un agent de workflow prend son libellé, les autres gardent leur type', () => {
  assert.strictEqual(L.agentTypeOf({ agentType: 'workflow-subagent', description: 'cadrage:producer' }, 'wf_1', null), 'cadrage:producer');
  assert.strictEqual(L.agentTypeOf({ agentType: 'workflow-subagent' }, 'wf_1', { label: 'bilan:coo' }), 'bilan:coo');
  assert.strictEqual(L.agentTypeOf({}, 'wf_1', { label: 'a > b\nc' }), 'a b c'); // jamais de « > » (séparateur des liens)
  assert.strictEqual(L.agentTypeOf({ agentType: 'workflow-subagent' }, 'wf_1', null), 'workflow-subagent'); // sans libellé
  assert.strictEqual(L.agentTypeOf({}, 'wf_1', { label: '   ' }), 'agent');
  assert.strictEqual(L.agentTypeOf({ agentType: 'reviewer', description: 'x' }, 'wf_1', null), 'reviewer'); // type explicite
  assert.strictEqual(L.agentTypeOf({ agentType: 'workflow-subagent', description: 'x' }, null, null), 'workflow-subagent'); // hors workflow
  assert.strictEqual(L.agentTypeOf({ description: 'x' }, null, null), 'agent');
  assert.strictEqual(L.agentTypeOf({ agentType: 'workflow-subagent', description: 'y'.repeat(100) }, 'wf_1', null).length, 60);
});

test('claudeAgents : un nœud par agent de workflow, lus dans le transcript de la session', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-wfnodes-'));
  const proj = path.join(tmp, 'proj');
  const cfg = path.join(tmp, 'claude');
  fs.mkdirSync(proj, { recursive: true });
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  try {
    const sid = 'sess-wfnodes-0001';
    const tdir = path.join(cfg, 'projects', path.resolve(proj).replace(/[^a-zA-Z0-9]/g, '-'));
    const wf = path.join(tdir, sid, 'subagents', 'workflows', 'wf_abc123');
    fs.mkdirSync(wf, { recursive: true });
    fs.writeFileSync(path.join(tdir, `${sid}.jsonl`), JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [], stop_reason: 'tool_use' } }) + '\n');
    const labels = ['cadrage:coo-producer', 's1:game-designer', 's2:level-designer'];
    labels.forEach((l, i) => {
      fs.writeFileSync(path.join(wf, `agent-a${i}.meta.json`), JSON.stringify({ agentType: 'workflow-subagent', description: l, model: 'sonnet' }));
      fs.writeFileSync(path.join(wf, `agent-a${i}.jsonl`), '');
    });
    fs.writeFileSync(path.join(wf, 'journal.jsonl'), labels.map((l, i) => JSON.stringify({ type: 'started', agentId: `a${i}`, label: l })).join('\n') + '\n');
    const [g] = L.claudeAgents([proj], new Map([[sid, 'job']]), new Map([['job', { name: 'Tâche', alive: true }]]), L.classifier());
    assert.deepStrictEqual(Object.keys(g.agentTypes).sort(), labels.slice().sort());
    assert.deepStrictEqual(g.agents.map((a) => a.status), ['running', 'running', 'running']);
  } finally {
    if (old == null) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = old;
  }
});

test('carte : aucun plafond de sessions ni de types d\'agents', () => {
  const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
  assert.match(app, /const MAXS = Infinity,/);
  assert.match(app, /const MAXA = Infinity,/);
});
