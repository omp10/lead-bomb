import { detectLanguage, fixedText, signUnsubscribeToken } from '@appzeto/shared';

export interface FooterInput {
  senderName: string;
  aiDisclosure: string;
  companyLegalName: string;
  companyAddress: string;
  unsubscribeUrl: string;
  /** Click-to-chat link; left out when no WhatsApp number is set */
  whatsappUrl?: string | null;
  /** Human-written messages do not carry the AI disclosure. */
  aiWritten: boolean;
}

export function unsubscribeUrl(apiPublicUrl: string, encryptionKey: string, target: string, contactId?: string) {
  return `${apiPublicUrl.replace(/\/$/, '')}/api/v1/u/${signUnsubscribeToken({ target, contactId }, encryptionKey)}`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Plain text + HTML versions of an email with the compliance footer appended. */
export function composeEmail(body: string, f: FooterInput): { text: string; html: string } {
  const footerLines = [
    f.senderName,
    ...(f.aiWritten ? [f.aiDisclosure] : []),
    `${f.companyLegalName}, ${f.companyAddress}`,
    `Don't want these emails? Unsubscribe: ${f.unsubscribeUrl}`,
  ];
  const chat = f.whatsappUrl ? `\n\nPrefer WhatsApp? Chat with us here: ${f.whatsappUrl}` : '';
  const text = `${body.trim()}${chat}\n\n--\n${footerLines.join('\n')}`;
  const paragraphs = body
    .trim()
    .split(/\n{2,}/)
    .map((p) => `<p dir="auto" style="margin:0 0 12px">${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">${paragraphs}${f.whatsappUrl ? `<p style="margin:0 0 12px">Prefer WhatsApp? <a href="${esc(f.whatsappUrl)}" style="color:#128c4b;font-weight:bold">Chat with us on WhatsApp</a></p>` : ''}
<p style="margin:16px 0 0">${esc(f.senderName)}</p>
<p style="margin:16px 0 0;font-size:12px;color:#777">${f.aiWritten ? `${esc(f.aiDisclosure)}<br>` : ''}${esc(f.companyLegalName)}, ${esc(f.companyAddress)}<br>
<a href="${esc(f.unsubscribeUrl)}" style="color:#777">Unsubscribe</a></p></div>`;
  return { text, html };
}

/** First AI message in a WhatsApp chat says it is an AI; later ones do not repeat it. */
export function composeWhatsApp(body: string, aiWritten: boolean, firstAiMessageInChat: boolean, companyName: string): string {
  // The AI sometimes introduces itself; saying it twice reads like a machine.
  const saysSo = /\b(I'm|I’m|I am|this is)\b[^.!?\n]{0,60}\bAI (sales )?assistant\b/i.test(body);
  const prefix = aiWritten && firstAiMessageInChat && !saysSo ? fixedText(detectLanguage(body).language).aiNotice(companyName) : '';
  return `${prefix}${body.trim()}`.slice(0, 4_000);
}
