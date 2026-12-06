// Issue #29 : une session Claude Code lancée depuis un autre projet inscrit (ex. l'agent permanent d'un studio lancé
// depuis le dépôt d'un jeu) garde son modèle, ses sous-agents et les agents de ses workflows sur la carte. Le transcript
// est cherché dans les dossiers de tous les projets inscrits, jamais dans tout <racine Claude>/projects. La relance et
// l'écriture partent dans le dossier réel de la session (le cwd de son transcript), sinon refus « otherFolder ».
// Le binaire claude est remplacé par un faux script (ORCH_DASHBOARD_CLAUDE) ; aucun vrai claude n'est lancé.
// Lancer : node --test test/issue-29.test.cjs   (Node 18+, aucune dépendance)
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const L = require(path.join(ROOT, 'lib.cjs'));
const server = require(path.join(ROOT, 'server.cjs'));
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const TOKEN = crypto.randomBytes(24).toString('hex');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-issue29-'));
const HOME = path.join(TMP, 'home');
const CLAUDE_CFG = path.join(TMP, 'claude-config');
const STUDIO = path.join(TMP, 'studio');        // projet inscrit qui déclare la session
const GAME = path.join(TMP, 'jeu');             // projet inscrit d'où la session a été lancée
const OUTSIDE = path.join(TMP, 'hors-registre'); // dossier existant, jamais inscrit
const FAKE_BIN = path.join(TMP, 'fake-claude.cjs');
const OUT = path.join(TMP, 'fake-out.json');
const PID = server.projectId(STUDIO);
const sanitize = (d) => path.resolve(d).replace(/[^a-zA-Z0-9]/g, '-');
const tdir = (d) => path.join(CLAUDE_CFG, 'projects', sanitize(d));
let srv = null, port = 0;

const FAKE = [
  "'use strict';",
  "const fs = require('fs');",
  "let input = '';",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', (d) => { input += d; });",
  "process.stdin.on('end', () => {",
  "  fs.writeFileSync(process.env.FAKE_CLAUDE_OUT, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), stdin: input }));",
  '  process.exit(0);',
  '});',
].join('\n');

// transcript de session : une ligne avec son cwd et un modèle, daté de cinq minutes (hors de la fenêtre « récent »)
function transcript(dir, sid, cwd) {
  fs.mkdirSync(tdir(dir), { recursive: true });
  const f = path.join(tdir(dir), `${sid}.jsonl`);
  const line = { type: 'assistant', cwd, sessionId: sid, timestamp: new Date().toISOString(), message: { model: 'claude-opus-5-5', role: 'assistant', content: [{ type: 'text', text: 'ok' }], stop_reason: 'tool_use' } };
  fs.writeFileSync(f, JSON.stringify(line) + '\n');
  const t = new Date(Date.now() - 5 * 60 * 1000);
  fs.utimesSync(f, t, t);
  return f;
}

before(() => {
  for (const d of [HOME, CLAUDE_CFG, STUDIO, GAME, OUTSIDE]) fs.mkdirSync(d, { recursive: true });
  process.env.CLAUDE_CONFIG_DIR = CLAUDE_CFG; // pour les appels directs à lib.cjs ci-dessous
  fs.writeFileSync(FAKE_BIN, FAKE + '\n');
  transcript(GAME, 'sess-duet-0001', GAME);
  transcript(GAME, 'sess-bad-00003', OUTSIDE); // rangé sous le jeu mais son cwd est ailleurs : incohérent
  transcript(OUTSIDE, 'sess-out-00002', OUTSIDE);
  // un workflow de la session sess-duet-0001, avec un agent en cours
  const wf = path.join(tdir(GAME), 'sess-duet-0001', 'subagents', 'workflows', 'wf_test-0001');
  fs.mkdirSync(wf, { recursive: true });
  fs.writeFileSync(path.join(wf, 'agent-a1b2c3d4.meta.json'), JSON.stringify({ agentType: 'workflow-subagent', description: 'cadrage:producer', model: 'claude-haiku-5-5', inWorkflowRun: true }));
  fs.writeFileSync(path.join(wf, 'agent-a1b2c3d4.jsonl'), JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-5-5', content: [] } }) + '\n');
  fs.writeFileSync(path.join(wf, 'journal.jsonl'), [{ type: 'launched' }, { type: 'started', agentId: 'a1b2c3d4', label: 'cadrage:producer' }].map((o) => JSON.stringify(o)).join('\n') + '\n');
});

after(() => {
  if (srv && !srv.killed) { try { srv.kill(); } catch {} }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
});

// ---------- fonctions pures (lib.cjs) ----------
test('findTranscript : le transcript d\'un autre projet n\'est trouvé que si ce projet est dans la liste', () => {
  assert.strictEqual(L.findTranscript('sess-duet-0001', [STUDIO]), null);
  assert.strictEqual(L.findTranscript('sess-duet-0001', [STUDIO, GAME]), path.join(tdir(GAME), 'sess-duet-0001.jsonl'),
    'un échec mis en cache pour [STUDIO] ne cache pas le résultat pour [STUDIO, GAME]');
  assert.strictEqual(L.findTranscript('sess-out-00002', [STUDIO, GAME]), null, 'jamais tout <racine Claude>/projects');
});

test('projectDirs : le projet d\'abord, sans doublon ni valeur vide', () => {
  assert.deepStrictEqual(L.projectDirs(STUDIO, [GAME, STUDIO, '', null, GAME]), [STUDIO, GAME]);
  assert.deepStrictEqual(L.projectDirs(STUDIO, undefined), [STUDIO]);
});

test('transcriptCwd : le cwd du transcript, absolu ; vide sinon', () => {
  assert.strictEqual(L.transcriptCwd(path.join(tdir(GAME), 'sess-duet-0001.jsonl')), GAME);
  const f = path.join(TMP, 'rel.jsonl');
  fs.writeFileSync(f, JSON.stringify({ cwd: 'relatif/dossier' }) + '\n');
  assert.strictEqual(L.transcriptCwd(f), '');
  assert.strictEqual(L.transcriptCwd(path.join(TMP, 'absent.jsonl')), '');
});

test('sessionDir : dossier réel de la session s\'il est sûr ; null sinon ; projet si le transcript est introuvable', () => {
  assert.deepStrictEqual(L.sessionDir('sess-duet-0001', STUDIO, [GAME]).dir, GAME);
  assert.strictEqual(L.sessionDir('sess-bad-00003', STUDIO, [GAME]).dir, null, 'cwd hors du dossier du transcript');
  assert.strictEqual(L.sessionDir('sess-inconnue-9', STUDIO, [GAME]).dir, STUDIO, 'comportement d\'origine');
  assert.strictEqual(L.sessionDir('sess-duet-0001', GAME, []).dir, GAME, 'transcript dans le dossier du projet lui-même');
});

// ---------- serveur réel : carte et relance ----------
const freePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.once('error', rej);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
});
function call(method, p, body) {
  const hdr = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, cookie: `od_k=${TOKEN}`, 'content-type': 'application/json' };
  const data = body == null ? null : JSON.stringify(body);
  if (data != null) hdr['content-length'] = Buffer.byteLength(data);
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: hdr }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { b += d; });
      res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch {} resolve({ status: res.statusCode, json: j }); });
    });
    r.on('error', reject);
    r.end(data == null ? undefined : data);
  });
}
const waitFor = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('délai dépassé');
    await new Promise((r) => setTimeout(r, 100));
  }
};
const readOut = () => { try { return JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { return null; } };
const relaunch = (target) => call('POST', '/api/relaunch', { project: PID, target, confirm: true });

test('serveur : agents du workflow sur la carte, relance dans le dossier réel, refus otherFolder', async () => {
  const added = new Date().toISOString();
  fs.writeFileSync(path.join(HOME, 'projects.json'), JSON.stringify({ projects: [
    { dir: STUDIO, adapter: 'json', file: '', added }, { dir: GAME, adapter: 'json', file: '', added },
  ] }));
  const sess = (id, sid) => ({ id, name: `Session ${id}`, kind: 'worker', alive: false, status: 'blocked', claudeSessionId: sid });
  fs.writeFileSync(path.join(STUDIO, '.orchestrator-dashboard.json'), JSON.stringify({
    project: { name: 'Studio' }, orchestrator: 'Test',
    sessions: [sess('duet', 'sess-duet-0001'), sess('bad', 'sess-bad-00003')], tasks: [],
  }));
  port = await freePort();
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^ORCH_DASHBOARD_/i.test(k)) delete env[k];
  Object.assign(env, { ORCH_DASHBOARD_HOME: HOME, ORCH_DASHBOARD_TOKEN: TOKEN, ORCH_DASHBOARD_CLAUDE: FAKE_BIN, CLAUDE_CONFIG_DIR: CLAUDE_CFG, FAKE_CLAUDE_OUT: OUT });
  srv = spawn(process.execPath, [path.join(ROOT, 'server.cjs'), 'serve', String(port)], { env, cwd: TMP, stdio: 'ignore', windowsHide: true });
  await waitFor(async () => { try { return (await call('GET', '/api/whoami')).status === 200; } catch { return false; } }, 10000);

  const snap = (await call('GET', `/api/snapshot?p=${PID}`)).json;
  const g = (snap.agents || []).find((x) => x.session === 'duet');
  assert.ok(g, 'la session duet a ses agents');
  assert.strictEqual(g.model, 'claude-opus-5-5');
  const a = g.agents.find((x) => x.id === 'a1b2c3d4');
  assert.ok(a, 'l\'agent du workflow est sur la carte');
  assert.strictEqual(a.workflow, 'wf_test-0001');
  assert.strictEqual(a.status, 'silent', 'session propriétaire arrêtée : agent démarré mais muet (règle d\'origine)');
  assert.deepStrictEqual(snap.relaunch.nodes['s:duet'], { ok: true, reason: 'ok', session: 'duet', dir: GAME });
  assert.deepStrictEqual(snap.relaunch.nodes['s:bad'], { ok: false, reason: 'otherFolder', session: 'bad' });

  const bad = await relaunch('s:bad');
  assert.strictEqual(bad.status, 409);
  assert.deepStrictEqual(bad.json, { error: 'refused', reason: 'otherFolder' });
  assert.strictEqual(fs.existsSync(OUT), false, 'rien n\'est lancé');

  const ok = await relaunch('s:duet');
  assert.strictEqual(ok.status, 202);
  const out = await waitFor(readOut);
  assert.deepStrictEqual(out.argv.slice(0, 3), ['-p', '--resume', 'sess-duet-0001']);
  assert.strictEqual(fs.realpathSync.native(out.cwd), fs.realpathSync.native(GAME), 'claude --resume part dans le dossier de la session');
});

test('page et docs : dossier de la session dans la confirmation, raison otherFolder en fr et en, docs à jour', () => {
  const app = read('app.js');
  assert.strictEqual((app.match(/row\('relaunch\.dir', \(relaunchPlanOf\(node\) \|\| \{\}\)\.dir \|\| snap\.project\.dir/g) || []).length, 2);
  assert.strictEqual((app.match(/'relaunch\.reason\.otherFolder':/g) || []).length, 2);
  assert.ok(/otherFolder|registered project/.test(read('SECURITY.md')));
  assert.ok(/other registered project/.test(read('FORMAT.md')));
  assert.ok(/autres projets inscrits/.test(read('FORMAT.fr.md')));
});
