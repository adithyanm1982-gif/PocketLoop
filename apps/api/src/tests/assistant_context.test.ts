import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationContextSchema } from '@pocketloop/shared';

test('assistant context accepts supported app sections and rejects invented sections', () => {
  assert.equal(ConversationContextSchema.parse({ currentSection: 'LIVE_POOL' }).currentSection, 'LIVE_POOL');
  assert.equal(ConversationContextSchema.parse({ currentSection: 'DINEOUT' }).currentSection, 'DINEOUT');
  assert.equal(ConversationContextSchema.safeParse({ currentSection: 'NOT_A_SECTION' }).success, false);
});
