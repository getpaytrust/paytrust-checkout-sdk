import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectBrand, luhn, formatNumber, parseExpiry, formatExpiry, validateCard, safeSummary } from '../../src/shared/card.js';

const NOW = new Date('2026-12-13T12:00:00Z');

test('detecta bandeiras brasileiras e internacionais', () => {
  assert.equal(detectBrand('4111111111111111').id, 'visa');
  assert.equal(detectBrand('5555555555554444').id, 'mastercard');
  assert.equal(detectBrand('2223000048400011').id, 'mastercard');
  assert.equal(detectBrand('378282246310005').id, 'amex');
  assert.equal(detectBrand('6362970000457013').id, 'elo');
  assert.equal(detectBrand('5067230000000000').id, 'elo');
  assert.equal(detectBrand('6062825624254001').id, 'hipercard');
  assert.equal(detectBrand('36490102462661').id, 'diners');
  assert.equal(detectBrand(''), null);
});

test('Luhn', () => {
  assert.ok(luhn('4111 1111 1111 1111'));
  assert.ok(!luhn('4111111111111112'));
  assert.ok(!luhn('1234'));
});

test('formatação do número e da validade', () => {
  assert.equal(formatNumber('4111111111111111'), '4111 1111 1111 1111');
  assert.equal(formatNumber('378282246310005'), '3782 822463 10005');
  assert.equal(formatExpiry('1230'), '12/30');
  assert.equal(formatExpiry('3'), '03');
  assert.deepEqual(parseExpiry('12/30'), { month: 12, year: 2030 });
  assert.deepEqual(parseExpiry('01/2031'), { month: 1, year: 2031 });
  assert.equal(parseExpiry('13/30'), null);
});

test('validação devolve só metadados, nunca dígitos', () => {
  const ok = validateCard({ number: '5555555555554444', expiry: '12/30', cvc: '123', holder: 'Ana Souza' }, NOW);
  assert.deepEqual(ok, { brand: 'mastercard', complete: true, empty: false, errors: {} });
  assert.ok(!JSON.stringify(ok).match(/\d{4}/));

  const bad = validateCard({ number: '4111111111111112', expiry: '11/26', cvc: '12', holder: 'A1' }, NOW);
  assert.equal(bad.complete, false);
  assert.deepEqual(Object.keys(bad.errors).sort(), ['cvc', 'expiry', 'holder', 'number']);
  assert.equal(bad.errors.expiry, 'Cartão vencido.');

  const amexCvc = validateCard({ number: '378282246310005', expiry: '12/30', cvc: '123', holder: 'Ana' }, NOW);
  assert.ok(amexCvc.errors.cvc, 'Amex exige 4 dígitos');
  assert.equal(validateCard({ number: '', expiry: '', cvc: '', holder: '' }, NOW).empty, true);
});

test('resumo seguro: BIN de 6, últimos 4, bandeira e titular', () => {
  assert.deepEqual(safeSummary('5555555555554444', ' ana souza '), { bin: '555555', last4: '4444', brand: 'mastercard', holder_name: 'ANA SOUZA' });
});
