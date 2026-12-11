'use strict';

const test = require('node:test');
const assert = require('node:assert');
const G = require('../public/control/gamepad-core.js');

const XBOX = 'Xbox 360 Controller (XInput STANDARD GAMEPAD)';
const STADIA = 'Stadia Controller rev. A (STANDARD GAMEPAD Vendor: 18d1 Product: 9400)';

function pad(index, id, pressedButtons = [], timestamp = 0) {
  const buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: pressedButtons.includes(i), value: pressedButtons.includes(i) ? 1 : 0 }));
  return { index, id, connected: true, buttons, timestamp };
}

test('a press is reported once, on the up -> down edge', () => {
  const tr = G.createTracker();
  assert.deepStrictEqual(tr.update([pad(0, XBOX)], 1000, 5), []);
  const p = tr.update([pad(0, XBOX, [0], 20)], 1000, 5);
  assert.deepStrictEqual(p, [{ index: 0, id: XBOX, button: 0, at: 1020 }]);
  assert.deepStrictEqual(tr.update([pad(0, XBOX, [0], 20)], 1000, 5), [], 'holding is not a new press');
  tr.update([pad(0, XBOX)], 1000, 5);
  assert.strictEqual(tr.update([pad(0, XBOX, [0], 40)], 1000, 5).length, 1, 'release + press again counts');
});

test('the press that makes a pad appear is counted', () => {
  const tr = G.createTracker();
  const p = tr.update([null, pad(1, STADIA, [3], 7)], 0, 0);
  assert.strictEqual(p.length, 1);
  assert.strictEqual(p[0].index, 1);
});

test('simultaneous presses are ordered by pad timestamp', () => {
  const tr = G.createTracker();
  tr.update([pad(0, XBOX), pad(1, STADIA)], 0, 0);
  const p = tr.update([pad(0, XBOX, [0], 30.5), pad(1, STADIA, [0], 30.2)], 0, 0);
  assert.deepStrictEqual(p.map((x) => x.index), [1, 0]);
});

test('analog triggers count when pushed past half way; missing timestamp uses now', () => {
  const tr = G.createTracker();
  const p0 = pad(0, XBOX);
  tr.update([p0], 0, 0);
  const p1 = pad(0, XBOX);
  p1.buttons[7] = { pressed: false, value: 0.8 };
  assert.deepStrictEqual(tr.update([p1], 1000, 99), [{ index: 0, id: XBOX, button: 7, at: 99 }]);
});

test('pairing: one pad per team, re-pairing moves it', () => {
  let m = G.assign({}, 'team1', { index: 0, id: XBOX });
  m = G.assign(m, 'team2', { index: 1, id: STADIA });
  assert.strictEqual(G.teamFor(m, { index: 1, id: STADIA }), 'team2');
  m = G.assign(m, 'team3', { index: 0, id: XBOX });
  assert.deepStrictEqual(Object.keys(m).sort(), ['team2', 'team3'], 'the Xbox pad moved from team1 to team3');
  assert.strictEqual(G.teamFor(m, { index: 0, id: 'Other' }), null, 'same slot, different controller');
  assert.deepStrictEqual(Object.keys(G.prune(m, ['team3'])), ['team3']);
});

test('controller names are shortened for display', () => {
  assert.strictEqual(G.shortName(XBOX), 'Xbox 360 Controller');
  assert.strictEqual(G.shortName(STADIA), 'Stadia Controller');
  assert.strictEqual(G.shortName(''), 'Controller');
});

test('vendor and product ids are read from Chrome and Firefox ids', () => {
  assert.deepStrictEqual(G.parseIds(STADIA), { vendor: '18d1', product: '9400' });
  assert.deepStrictEqual(G.parseIds('18d1-9400-Stadia Controller'), { vendor: '18d1', product: '9400' });
  assert.deepStrictEqual(G.parseIds('Unknown Gamepad (Vendor: 2dc8 Product: 310a)'), { vendor: '2dc8', product: '310a' });
  assert.deepStrictEqual(G.parseIds('45e-b13-Xbox Wireless Controller'), { vendor: '045e', product: '0b13' });
  assert.deepStrictEqual(G.parseIds(XBOX), { vendor: null, product: null });
});

test('unknown or generic names are replaced using the vendor/product ids', () => {
  assert.strictEqual(G.shortName('Unknown Device (Vendor: 18d1 Product: 9400)'), 'Stadia Controller');
  assert.strictEqual(G.shortName('Unknown Gamepad (STANDARD GAMEPAD Vendor: 18d1 Product: 9400)'), 'Stadia Controller');
  assert.strictEqual(G.shortName('18d1-9400-Unknown'), 'Stadia Controller');
  assert.strictEqual(G.shortName('Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)'), 'PlayStation Controller');
  assert.strictEqual(G.shortName('Unknown Gamepad (Vendor: 2dc8 Product: 310a)'), '8BitDo Controller');
  // A real name from the browser is kept.
  assert.strictEqual(G.shortName('8BitDo Ultimate 2C (STANDARD GAMEPAD Vendor: 2dc8 Product: 310a)'), '8BitDo Ultimate 2C');
  // Unknown vendor with a generic name stays generic.
  assert.strictEqual(G.shortName('Unknown Gamepad (Vendor: abcd Product: 0001)'), 'Unknown Gamepad');
});

test('rumble support is detected from the vibration actuator', () => {
  const play = () => Promise.resolve('complete');
  assert.strictEqual(G.canRumble({ vibrationActuator: null }), false);
  assert.strictEqual(G.canRumble({}), false);
  assert.strictEqual(G.canRumble(null), false);
  assert.strictEqual(G.canRumble({ vibrationActuator: { type: 'dual-rumble', playEffect: play } }), true);
  assert.strictEqual(G.canRumble({ vibrationActuator: { effects: ['dual-rumble', 'trigger-rumble'], playEffect: play } }), true);
  assert.strictEqual(G.canRumble({ vibrationActuator: { effects: [], playEffect: play } }), false);
});

test('describePad reports what the diagnostics panel shows', () => {
  const d = G.describePad({
    index: 1, id: 'Unknown Device (STANDARD GAMEPAD Vendor: 18d1 Product: 9400)', mapping: 'standard',
    buttons: new Array(17), axes: [0, 0, 0, 0], vibrationActuator: null,
  });
  assert.deepStrictEqual(d, {
    index: 1, id: 'Unknown Device (STANDARD GAMEPAD Vendor: 18d1 Product: 9400)', name: 'Stadia Controller',
    vendor: '18d1', product: '9400', mapping: 'standard', buttons: 17, axes: 4, rumble: false,
  });
});
