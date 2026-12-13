import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accept, envelope, sanitizeStyle } from '../../src/shared/protocol.js';

const src = {};
const ok = { data: envelope('c1', 'ready', {}), origin: 'https://js.paytrust.com.br', source: src };

test('aceita só mensagens do canal, origem e janela esperados', () => {
  const exp = { channel: 'c1', origin: 'https://js.paytrust.com.br', source: src };
  assert.ok(accept(ok, exp));
  assert.equal(accept({ ...ok, origin: 'https://evil.example' }, exp), null);
  assert.equal(accept({ ...ok, source: {} }, exp), null);
  assert.equal(accept({ ...ok, data: envelope('outro', 'ready', {}) }, exp), null);
  assert.equal(accept({ ...ok, data: { ...ok.data, pt: 'x' } }, exp), null);
  assert.equal(accept({ ...ok, data: 'string' }, exp), null);
});

test('estilo da loja passa por lista fechada e bloqueia injeção', () => {
  const s = sanitizeStyle({
    color: '#111',
    fontSize: 15,
    backgroundColor: 'url(https://evil/x.png)',
    borderColor: 'red; background: url(x)',
    position: 'absolute',
    fontFamily: 'Inter, sans-serif',
    padding: 'expression(alert(1))',
  });
  assert.deepEqual(s, { color: '#111', fontSize: '15', fontFamily: 'Inter, sans-serif' });
});
