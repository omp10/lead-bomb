import { describe, expect, it } from 'vitest';
import { CAPTURE_DEFAULT, captureConfigSchema, captureUrls, contactFormSchema, referralFormSchema, whatsappChatUrl, widgetScript } from './capture';
import { demoAttachment } from './demos';
import { countryFromPhone } from './enquiries';

describe('chat link', () => {
  it('opens WhatsApp with the greeting, or nothing without a number', () => {
    expect(whatsappChatUrl(CAPTURE_DEFAULT)).toBeNull();
    expect(whatsappChatUrl({ whatsappNumber: '+919876543210', greeting: 'Hi & hello' })).toBe('https://wa.me/919876543210?text=Hi%20%26%20hello');
    expect(captureConfigSchema.safeParse({ ...CAPTURE_DEFAULT, whatsappNumber: '9876543210' }).success).toBe(false);
  });
  it('gives a script that parses and points at our link', () => {
    const s = widgetScript(captureUrls('https://x.example/').chat, true);
    expect(() => new Function(s)).not.toThrow();
    expect(s).toContain('"https://x.example/api/v1/p/chat"');
  });
});

describe('countryFromPhone', () => {
  it('reads the dialling code', () => {
    expect(countryFromPhone('+971501234567')).toBe('United Arab Emirates');
    expect(countryFromPhone('+919876543210')).toBe('India');
    expect(countryFromPhone('+29912345678')).toBeNull();
  });
});

describe('public forms', () => {
  const ok = { name: 'Ravi', need: 'A food delivery app', phone: '98765 43210' };
  it('needs a way to reach the buyer', () => {
    expect(contactFormSchema.safeParse(ok).success).toBe(true);
    expect(contactFormSchema.safeParse({ ...ok, phone: '', email: 'r@x.in' }).success).toBe(true);
    expect(contactFormSchema.safeParse({ ...ok, phone: '123' }).success).toBe(false);
  });
  it('needs the friend to have agreed', () => {
    const r = { ...ok, yourName: 'Priya', yourPhone: '+919800000000' };
    expect(referralFormSchema.safeParse(r).success).toBe(false);
    expect(referralFormSchema.safeParse({ ...r, agreed: 'yes' }).success).toBe(true);
  });
});

describe('demoAttachment', () => {
  const base = 'https://x.example';
  it('sends an uploaded file through the tracked address', () => {
    expect(demoAttachment({ title: 'Tour', url: '', fileKey: 'ab.mp4', fileName: 'tour.mp4' }, base, 'tok')).toEqual({ type: 'video', link: `${base}/api/v1/d/tok/file`, filename: 'tour.mp4', caption: 'Tour' });
  });
  it('attaches a direct PDF or MP4 link, and nothing else', () => {
    expect(demoAttachment({ title: 'Brochure', url: 'https://a.example/b.PDF?x=1', fileKey: null, fileName: null }, base, 'tok')).toMatchObject({ type: 'document', filename: 'Brochure.pdf' });
    expect(demoAttachment({ title: 'Video', url: 'https://youtu.be/abc', fileKey: null, fileName: null }, base, 'tok')).toBeNull();
  });
});
