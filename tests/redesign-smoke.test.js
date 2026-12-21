const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'styles/swiss-minimal.css'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

test('Swiss Minimal stylesheet is linked and served with CSS MIME type', () => {
  assert.match(html, /<link rel="stylesheet" href="\/styles\/swiss-minimal\.css">/);
  assert.match(server, /['"]\/styles\/swiss-minimal\.css['"]/);
  assert.match(server, /['"]\.css['"]\s*:\s*['"]text\/css; charset=utf-8['"]/);
});

test('both theme palettes and responsive breakpoints exist', () => {
  assert.match(css, /:root\s*\{/);
  assert.match(css, /:root\[data-theme="dark"\]/);
  assert.match(css, /:root\[data-theme="amoled"\]/);
  assert.match(css, /@media\s*\(max-width:\s*759px\)/);
  assert.match(css, /@media\s*\(min-width:\s*760px\)/);
});

test('anonymous chat and saved Friends screen remain present without an inbox', () => {
  assert.match(html, /id="chat"/);
  assert.match(html, /id="who">Stranger</);
  assert.match(html, /id="frs"/);
  assert.match(html, /id="flist"/);
  assert.doesNotMatch(html, /recent chats|recent conversations|chat history list/i);
});

test('core client feature hooks remain in the original app', () => {
  for (const token of ["id=\"random\"", "id=\"fr\"", "id=\"vrec\"", "id=\"game\"", "id=\"report\"", "id=\"blk\""]) {
    assert.ok(html.includes(token), 'Missing expected UI hook: ' + token);
  }
  assert.match(html, /new MediaRecorder/);
  assert.match(html, /pv-friends/);
  assert.match(html, /new WebSocket/);
});

test('server keeps the health endpoint and WebSocket server', () => {
  assert.match(server, /url === '\/health'/);
  assert.match(server, /new WebSocketServer/);
});


test('matching and live chat use the new responsive editorial workspaces', () => {
  assert.match(html, /class="matching-layout"/);
  assert.match(html, /class="matching-visual"/);
  assert.match(html, /class="conversation-layout"/);
  assert.match(html, /class="chat-aside"/);
  assert.match(html, /id="cancelSearch"/);
  assert.match(css, /\.matching-layout\s*\{/);
  assert.match(css, /\.conversation-layout\s*\{/);
  assert.match(css, /@media\s*\(max-width:\s*760px\)/);
});

test('motion is purposeful and respects reduced-motion preferences', () => {
  assert.match(css, /@keyframes\s+match-art-float/);
  assert.match(css, /@keyframes\s+orbit-breathe/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

test('inline browser application script parses successfully', () => {
  const start = html.lastIndexOf('<script>');
  const end = html.indexOf('</script>', start);
  assert.ok(start >= 0 && end > start, 'Expected an inline application script');
  assert.doesNotThrow(() => new vm.Script(html.slice(start + 8, end)), 'Inline application JavaScript should parse');
});


test('settings menus expose state and support keyboard dismissal/navigation', () => {
  assert.match(html, /aria-haspopup="true" aria-expanded="false" aria-controls="thm"/);
  assert.match(html, /aria-controls="menu"/);
  assert.match(html, /document\.addEventListener\('keydown'/);
  assert.match(html, /ArrowDown/);
  assert.match(html, /setAttribute\('aria-expanded','false'\)/);
  assert.match(css, /#thm, #menu/);
});

test('safety reporting uses the in-app confirmation flow', () => {
  assert.match(html, /Your report helps keep Privo safer/);
  assert.doesNotMatch(html, /confirm\(L\('Report this person and end the chat\?'\)\)/);
  assert.match(html, /id="blk"/);
  assert.match(html, /id="report"/);
});

test('games have a labelled live region and responsive interaction polish', () => {
  assert.match(html, /id="game" class="glass" role="region" aria-label="Conversation games" aria-live="polite"/);
  assert.match(css, /#game \.gh/);
  assert.match(css, /#gb button:focus-visible/);
  assert.match(css, /prefers-reduced-motion: reduce/);
});
