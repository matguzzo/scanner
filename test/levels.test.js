import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveLevel } from '../lib/levels.js';

const e = (status, tier, ongoing = false) => ({ status, tier, ongoing });

test('allegation alone can never be high', () => {
  assert.notEqual(deriveLevel([e('allegation', 'A', true), e('allegation', 'A', true)], 3), 'high');
});
test('tier A ongoing finding → high', () => assert.equal(deriveLevel([e('finding', 'A', true)], 1), 'high'));
test('tier A finding not ongoing → concern', () => assert.equal(deriveLevel([e('finding', 'A', false)], 1), 'concern'));
test('ongoing must be strictly true', () => assert.equal(deriveLevel([{ status: 'finding', tier: 'A', ongoing: 'yes' }], 1), 'concern'));
test('tier B allegation → concern', () => assert.equal(deriveLevel([e('allegation', 'B')], 1), 'concern'));
test('tier C allegation → some', () => assert.equal(deriveLevel([e('allegation', 'C')], 1), 'some'));
test('positive only + searches → none_found', () => assert.equal(deriveLevel([e('positive', 'A')], 2), 'none_found'));
test('nothing + searches → none_found', () => assert.equal(deriveLevel([], 2), 'none_found'));
test('nothing + no searches → not_enough', () => assert.equal(deriveLevel([], 0), 'not_enough'));
