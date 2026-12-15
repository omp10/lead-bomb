import { describe, expect, it } from 'vitest';
import { parseSetting, type SettingKey, SETTINGS } from './settings';
import { messageSignals } from './signals';

describe('settings', () => {
  // The seed stores every default; one that fails its own rules breaks whatever reads it.
  it.each(Object.keys(SETTINGS) as SettingKey[])('%s has a valid default', (key) => {
    expect(() => parseSetting(key, SETTINGS[key].default)).not.toThrow();
  });
  it('counts a rupee amount as a budget', () => {
    expect(messageSignals('Please send a quotation, we have ₹50,000', SETTINGS['conversation.signals'].default)).toMatchObject({ level: 'ultra', budget: true });
  });
});
