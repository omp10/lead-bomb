import { describe, expect, it } from 'vitest';
import { nextCities } from './sales-agents';

describe('nextCities', () => {
  const cities = ['Indore', 'Bhopal', 'Pune', 'Jaipur', 'Kochi'];
  it('covers every city before repeating, then takes the longest waiting', () => {
    const past: string[] = [];
    for (let i = 0; i < 12; i++) past.unshift(`taxi service ${nextCities(cities, past, 1, 'c1')[0]}`);
    const order = past.reverse().map((p) => p.split(' ').pop());
    expect(new Set(order.slice(0, 5)).size).toBe(5);
    expect(order.slice(5, 10)).toEqual(order.slice(0, 5));
  });
  it('starts campaigns at different cities', () => {
    expect(new Set(['a', 'b', 'c', 'd', 'e'].map((s) => nextCities(cities, [], 1, s)[0])).size).toBeGreaterThan(1);
  });
  it('searches new cities before ones already done', () => expect(nextCities(cities, ['cafe in Indore', 'spa in pune'], 5, 'x').slice(-2)).toEqual(['Pune', 'Indore']));
  it('handles no cities', () => expect(nextCities([], [], 2, 'x')).toEqual([]));
});
