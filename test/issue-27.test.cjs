// Issue #27 : « Relancer la session » s'affiche aussi sur une session arrêtée sans avoir fini (pending), pas seulement
// sur une session bloquée. Le serveur garde ses refus (vivante, transcrit récent, exécution en cours).
// Lancer : node --test test/issue-27.test.cjs   (Node 18+, aucune dépendance)
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const L = require(path.join(ROOT, 'lib.cjs'));
const src = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');

// showsRelaunch tirée de app.js telle quelle (une ligne), évaluée hors de la page
function showsRelaunch() {
  const m = src.match(/^const showsRelaunch = (.+);$/m);
  assert.ok(m, 'app.js définit showsRelaunch sur une ligne');
  return vm.runInNewContext(`(${m[1]})`);
}

test('showsRelaunch : bloquée ou à reprendre, jamais terminée ni passée à la suite', () => {
  const f = showsRelaunch();
  assert.strictEqual(f({ status: 'blocked' }), true);
  assert.strictEqual(f({ status: 'blocked', pending: false }), true);
  assert.strictEqual(f({ status: 'waiting', pending: true }), true, 'session d\'écoute arrêtée en attente du passage suivant');
  assert.strictEqual(f({ status: 'running', pending: true }), true, 'état « en cours » laissé par une session dont le processus est mort');
  assert.strictEqual(f({ status: '', pending: true }), true);
  assert.strictEqual(f({ status: 'waiting', pending: false }), false);
  assert.strictEqual(f({ status: 'running', alive: true }), false);
  assert.strictEqual(f({ status: 'done', pending: true }), false);
  assert.strictEqual(f({ status: 'handed-off', pending: true }), false);
  assert.strictEqual(f(null), false);
  assert.strictEqual(f(undefined), false);
});

test('détail d\'une session : le bloc de relance suit showsRelaunch, plus le seul statut « blocked »', () => {
  assert.ok(/showsRelaunch\(s\) \? relaunchBlock\(mapSel\) : null/.test(src));
  assert.ok(!/s\.status === 'blocked' \? relaunchBlock\(/.test(src));
});

test('serveur : une session à reprendre, non vivante, avec un identifiant valide, est relançable', () => {
  const plan = L.relaunchPlan({ sessions: [
    { id: 'ecoute', status: 'waiting', pending: true, alive: false, claudeSessionId: '2e06237e-27af-4c26-b886-ad0ed29835ab' },
    { id: 'vivante', status: 'waiting', pending: false, alive: true, claudeSessionId: 'abcdefgh-0001' },
  ] });
  assert.deepStrictEqual(plan['s:ecoute'], { ok: true, reason: 'ok', session: 'ecoute' });
  assert.deepStrictEqual(plan['s:vivante'], { ok: false, reason: 'alive', session: 'vivante' });
});

test('documentation : la relance couvre la session bloquée ou à reprendre', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert.ok(/Relaunching a blocked or stopped session/.test(read('SECURITY.md')));
  assert.ok(/stopped without finishing \(`pending`\)/.test(read('README.md')));
  assert.ok(/arrêtée sans avoir fini \(`pending`\)/.test(read('README.fr.md')));
});
