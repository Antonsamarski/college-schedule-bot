import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deletePhrase, isDeleteConfirmation } from '../lib/privacy.js';

test('deletion needs the full /delete_me and the own nick', () => {
  const row = { telegram_id: 42, username: 'Nick_Name' };
  assert.equal(deletePhrase(row), '/delete_me @Nick_Name');
  assert.equal(isDeleteConfirmation('@nick_name', row), true);
  assert.equal(isDeleteConfirmation('  @NICK_NAME ', row), true);
  assert.equal(isDeleteConfirmation('@other', row), false);
  assert.equal(isDeleteConfirmation('', row), false);
  assert.equal(isDeleteConfirmation('/delete_me @Nick_Name', row), false);
});

test('without a nick the confirmation is the numeric id', () => {
  const row = { telegram_id: 777, username: null };
  assert.equal(deletePhrase(row), '/delete_me 777');
  assert.equal(isDeleteConfirmation('777', row), true);
  assert.equal(isDeleteConfirmation('@777', row), false);
});
