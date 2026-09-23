import { describe, expect, it } from 'vitest';
import { zonedDateTimeToUtc } from './timezones';

describe('zonedDateTimeToUtc', () => {
  it('convierte la hora de Bolivia a UTC', () => {
    expect(zonedDateTimeToUtc('2026-01-15T10:00', 'America/La_Paz')).toBe(
      '2026-01-15T14:00:00.000Z',
    );
  });

  it('respeta el horario estacional de Nueva York', () => {
    expect(zonedDateTimeToUtc('2026-07-15T10:00', 'America/New_York')).toBe(
      '2026-07-15T14:00:00.000Z',
    );
    expect(zonedDateTimeToUtc('2026-01-15T10:00', 'America/New_York')).toBe(
      '2026-01-15T15:00:00.000Z',
    );
  });
});
