'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { render, escapeHtml } = require('../public/shared/highlight.js');

test('highlights are off -> escaped text only', () => {
  assert.strictEqual(render('Paris & <b>', ['Paris'], false), 'Paris &amp; &lt;b&gt;');
});

test('wraps phrases case-insensitively, keeping original case', () => {
  assert.strictEqual(render('The CAPITAL is Paris', ['capital', 'paris'], true),
    'The <mark>CAPITAL</mark> is <mark>Paris</mark>');
});

test('longest phrase wins and regex characters are literal', () => {
  assert.strictEqual(render('New York City (NYC)?', ['New York', 'New York City', '(NYC)?'], true),
    '<mark>New York City</mark> <mark>(NYC)?</mark>');
});

test('HTML in text and phrases is escaped', () => {
  assert.strictEqual(render('<script>x</script> & y', ['<script>'], true),
    '<mark>&lt;script&gt;</mark>x&lt;/script&gt; &amp; y');
});

test('empty/invalid phrases are ignored', () => {
  assert.strictEqual(render('abc', ['', '  ', null, 5], true), 'abc');
  assert.strictEqual(render(null, ['a'], true), '');
  assert.strictEqual(escapeHtml(`"'`), '&quot;&#39;');
});
