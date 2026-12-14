import { describe, expect, it } from 'vitest';
import { ENQUIRIES_DEFAULT, indiaMartTime, normalizePhone, parseIndiaMartLead, routeEnquiry } from './enquiries';

describe('normalizePhone', () => {
  it('handles Indian numbers written any way', () => {
    expect(normalizePhone('+91-9876543210')).toBe('+919876543210');
    expect(normalizePhone('09876543210')).toBe('+919876543210');
    expect(normalizePhone('9876543210')).toBe('+919876543210');
    expect(normalizePhone('919876543210')).toBe('+919876543210');
    expect(normalizePhone('+971 50 123 4567')).toBe('+971501234567');
    expect(normalizePhone('12345')).toBeNull();
  });
});

describe('IndiaMART', () => {
  it('reads a Lead Manager record', () => {
    const e = parseIndiaMartLead({
      UNIQUE_QUERY_ID: 2895123456, QUERY_TYPE: 'W', QUERY_TIME: '2026-12-14 11:20:33', SENDER_NAME: 'Ravi Sharma', SENDER_MOBILE: '+91-9876543210',
      SENDER_EMAIL: 'ravi@example.in', SENDER_COMPANY: 'Sharma Travels', SENDER_CITY: 'Indore', SENDER_STATE: 'Madhya Pradesh', SENDER_COUNTRY_ISO: 'IN',
      QUERY_PRODUCT_NAME: 'Taxi Booking App Development', QUERY_MESSAGE: 'Need app like Ola for 20 cabs', QUERY_MCAT_NAME: 'Mobile App Development', SUBJECT: 'Requirement for Taxi Booking App Development',
    });
    expect(e).toMatchObject({ externalId: '2895123456', name: 'Ravi Sharma', company: 'Sharma Travels', country: 'India', product: 'Taxi Booking App Development', queryType: 'W' });
    expect(e.message).toContain('Ola');
  });
  it('formats pull times in IST', () => {
    expect(indiaMartTime(new Date('2026-12-14T04:00:05Z'))).toBe('14-Dec-202609:30:05');
  });
});

describe('routeEnquiry', () => {
  const r = (t: string) => routeEnquiry(t, ENQUIRIES_DEFAULT.routing, ENQUIRIES_DEFAULT.fallbackAgentKey);
  it('sends each enquiry to the right agent', () => {
    expect(r('Taxi Booking App Development. Need app like Ola for 20 cabs')).toBe('taxi_mobility');
    expect(r('Online grocery delivery app for my kirana store')).toBe('quick_commerce');
    expect(r('Food delivery app for my restaurant')).toBe('food');
    expect(r('Salon booking app')).toBe('services');
    expect(r('Need something built')).toBe('custom_projects');
  });
});
