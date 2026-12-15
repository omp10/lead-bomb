import { describe, expect, it } from 'vitest';
import { awake, eventRetryMinutes, eventsConfigSchema, localDayHour, matchDemos, parseTeamCommand, signEvent } from './team';

describe('team commands', () => {
  it('reads the short instructions salespeople send', () => {
    expect(parseTeamCommand('Take over')).toEqual({ kind: 'take_over', target: null });
    expect(parseTeamCommand('take over Spice Route.')).toEqual({ kind: 'take_over', target: 'Spice Route' });
    expect(parseTeamCommand('pause')).toEqual({ kind: 'pause', target: null });
    expect(parseTeamCommand('resume Spice Route')).toEqual({ kind: 'resume', target: 'Spice Route' });
    expect(parseTeamCommand('send the food demo')).toEqual({ kind: 'send_demo', demo: 'food demo', target: null });
    expect(parseTeamCommand('Send taxi video to City Cabs')).toEqual({ kind: 'send_demo', demo: 'taxi video', target: 'City Cabs' });
    expect(parseTeamCommand('today')).toEqual({ kind: 'today' });
  });
  it('never guesses', () => {
    for (const t of ['', 'ok', 'stop', 'sending it now', 'can you pause the ads?', 'today I will call them', 'takeovers are bad']) expect(parseTeamCommand(t)).toEqual({ kind: 'help' });
  });
  it('finds demos by name, kind or product', () => {
    const d = (title: string, kind: string, offeringSlugs: string[]) => ({ title, kind, offeringSlugs, description: '', industry: null });
    const all = [d('Food ordering app', 'PLAY_STORE', ['food-delivery']), d('Food app video', 'VIDEO', ['food-delivery']), d('City taxi', 'VIDEO', ['taxi-booking'])];
    expect(matchDemos('food video', all).map((x) => x.title)).toEqual(['Food app video']);
    expect(matchDemos('food demo', all)).toHaveLength(2);
    expect(matchDemos('taxi', all)).toHaveLength(1);
    expect(matchDemos('booking', all).map((x) => x.title)).toEqual(['City taxi']);
    expect(matchDemos('salon', all)).toEqual([]);
    expect(matchDemos('the demo', all)).toEqual([]);
  });
});

describe('local time', () => {
  it('uses the person’s own clock', () => {
    const t = new Date('2026-12-15T20:00:00Z');
    expect(localDayHour('Asia/Kolkata', t)).toEqual({ day: '2026-12-16', hour: 1 });
    expect(localDayHour('Europe/London', t)).toEqual({ day: '2026-12-15', hour: 20 });
    expect(localDayHour('Not/AZone', t).hour).toBe(1);
    expect([awake('Asia/Kolkata', t), awake('Europe/London', t)]).toEqual([false, true]);
  });
});

describe('outgoing events', () => {
  it('only accepts https addresses', () => {
    expect(eventsConfigSchema.safeParse({ url: 'https://n8n.example.com/webhook/x', types: ['deal.won'] }).success).toBe(true);
    expect(eventsConfigSchema.safeParse({ url: 'http://n8n.example.com/x', types: [] }).success).toBe(false);
    expect(eventsConfigSchema.safeParse({ url: 'https://n8n.example.com/x', types: ['nope'] }).success).toBe(false);
  });
  it('signs the time and body, and stops retrying', () => {
    expect(signEvent('s', '1', '{}')).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(signEvent('s', '1', '{}')).not.toBe(signEvent('s', '2', '{}'));
    expect([1, 2, 5, 6].map(eventRetryMinutes)).toEqual([1, 5, 1440, null]);
  });
});
