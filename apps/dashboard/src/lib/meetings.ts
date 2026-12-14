/** Meetings booked on the labelled mock calendar carry `mock-` event ids. */
export const isMockMeeting = (m: { calendarEventId: string | null }) => Boolean(m.calendarEventId?.startsWith('mock-'));
