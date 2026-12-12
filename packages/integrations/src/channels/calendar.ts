import { googleTokenRequest } from './gmail';
import { ChannelError } from './types';

const API = 'https://www.googleapis.com/calendar/v3';

export interface BusyInterval {
  start: Date;
  end: Date;
}

export interface CalendarEventInput {
  summary: string;
  description: string;
  start: Date;
  end: Date;
  timeZone: string;
  attendees: { email: string; displayName?: string | null }[];
  /** Stable id so a retried create cannot make a second event (Calendar rejects a reused event id). */
  idempotencyKey: string;
}

export interface CalendarEvent {
  eventId: string;
  meetLink: string | null;
  htmlLink: string | null;
  isMock: boolean;
}

export interface CalendarProvider {
  readonly isMock: boolean;
  freeBusy(timeMin: Date, timeMax: Date): Promise<BusyInterval[]>;
  createEvent(e: CalendarEventInput): Promise<CalendarEvent>;
  moveEvent(eventId: string, start: Date, end: Date, timeZone: string): Promise<CalendarEvent>;
  cancelEvent(eventId: string): Promise<void>;
}

/** Calendar event ids: base32hex characters (a–v, 0–9), 5–1024 long. */
export function calendarEventId(key: string): string {
  const hex = Buffer.from(key).toString('hex'); // 0-9a-f ⊂ base32hex
  return `ap${hex}`.slice(0, 1000); // "ap" prefix: base32hex only allows a–v
}

/** Google Calendar (+ Meet) for the connected Google account. */
export class GoogleCalendarProvider implements CalendarProvider {
  readonly isMock = false;
  private accessToken?: { value: string; expiresAt: number };

  constructor(
    private readonly cfg: { clientId: string; clientSecret: string; refreshToken: string },
    private readonly calendarId = 'primary',
  ) {}

  private async token() {
    if (this.accessToken && this.accessToken.expiresAt > Date.now() + 60_000) return this.accessToken.value;
    const t = await googleTokenRequest({ client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret, refresh_token: this.cfg.refreshToken, grant_type: 'refresh_token' });
    this.accessToken = { value: t.access_token, expiresAt: Date.now() + t.expires_in * 1000 };
    return t.access_token;
  }

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${API}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${await this.token()}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 204) return undefined as T;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ChannelError(`Calendar ${res.status}: ${text.slice(0, 300)}`, res.status === 429 || res.status >= 500, String(res.status));
    }
    return (await res.json()) as T;
  }

  private cal() {
    return encodeURIComponent(this.calendarId);
  }

  async freeBusy(timeMin: Date, timeMax: Date): Promise<BusyInterval[]> {
    const r = await this.call<{ calendars: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }> }>('/freeBusy', {
      method: 'POST',
      body: JSON.stringify({ timeMin: timeMin.toISOString(), timeMax: timeMax.toISOString(), items: [{ id: this.calendarId }] }),
    });
    const cal = Object.values(r.calendars)[0];
    if (!cal || cal.errors?.length) throw new ChannelError(`Calendar free/busy failed: ${JSON.stringify(cal?.errors ?? 'no calendar')}`.slice(0, 300), false);
    return (cal.busy ?? []).map((b) => ({ start: new Date(b.start), end: new Date(b.end) }));
  }

  private toEvent(e: { id: string; hangoutLink?: string; htmlLink?: string; conferenceData?: { entryPoints?: { entryPointType: string; uri: string }[] } }): CalendarEvent {
    const video = e.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri ?? e.hangoutLink ?? null;
    return { eventId: e.id, meetLink: video, htmlLink: e.htmlLink ?? null, isMock: false };
  }

  async createEvent(e: CalendarEventInput): Promise<CalendarEvent> {
    const id = calendarEventId(e.idempotencyKey);
    const body = {
      id,
      summary: e.summary,
      description: e.description,
      start: { dateTime: e.start.toISOString(), timeZone: e.timeZone },
      end: { dateTime: e.end.toISOString(), timeZone: e.timeZone },
      attendees: e.attendees.map((a) => ({ email: a.email, ...(a.displayName ? { displayName: a.displayName } : {}) })),
      conferenceData: { createRequest: { requestId: id.slice(0, 64), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
      reminders: { useDefault: true },
      guestsCanModify: false,
      guestsCanInviteOthers: false,
    };
    try {
      return this.toEvent(await this.call(`/calendars/${this.cal()}/events?conferenceDataVersion=1&sendUpdates=all`, { method: 'POST', body: JSON.stringify(body) }));
    } catch (err) {
      // 409 = this id already exists: a previous attempt succeeded. Return that event.
      if (err instanceof ChannelError && err.code === '409') return this.toEvent(await this.call(`/calendars/${this.cal()}/events/${id}`));
      throw err;
    }
  }

  async moveEvent(eventId: string, start: Date, end: Date, timeZone: string): Promise<CalendarEvent> {
    return this.toEvent(
      await this.call(`/calendars/${this.cal()}/events/${encodeURIComponent(eventId)}?sendUpdates=all&conferenceDataVersion=1`, {
        method: 'PATCH',
        body: JSON.stringify({ start: { dateTime: start.toISOString(), timeZone }, end: { dateTime: end.toISOString(), timeZone } }),
      }),
    );
  }

  async cancelEvent(eventId: string): Promise<void> {
    try {
      await this.call(`/calendars/${this.cal()}/events/${encodeURIComponent(eventId)}?sendUpdates=all`, { method: 'DELETE' });
    } catch (err) {
      if (err instanceof ChannelError && (err.code === '404' || err.code === '410')) return; // already gone
      throw err;
    }
  }
}

/**
 * DEVELOPMENT MOCK — no calendar is touched. Free/busy comes from the caller (existing
 * meetings in the database); events get `mock-` ids and a `.invalid` Meet link.
 */
export class MockCalendarProvider implements CalendarProvider {
  readonly isMock = true;
  async freeBusy(): Promise<BusyInterval[]> {
    return [];
  }
  async createEvent(e: CalendarEventInput): Promise<CalendarEvent> {
    const id = `mock-${calendarEventId(e.idempotencyKey).slice(2, 26)}`;
    return { eventId: id, meetLink: `https://meet.invalid/${id}`, htmlLink: null, isMock: true };
  }
  async moveEvent(eventId: string): Promise<CalendarEvent> {
    return { eventId, meetLink: `https://meet.invalid/${eventId}`, htmlLink: null, isMock: true };
  }
  async cancelEvent(): Promise<void> {}
}
