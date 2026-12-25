import { type AddressInfo, connect, createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { MailboxChannel, parseEmail } from './mailbox';
import type { OutboundEmail } from './types';

const PASSWORD = 'p"a\\ss#1';
const open: Server[] = [];
afterEach(() => open.splice(0).forEach((s) => s.close()));

async function server(onLine: (line: string, socket: Socket) => void, hello: string) {
  const s = createServer((socket) => {
    let buf = '';
    socket.on('error', () => undefined);
    socket.write(`${hello}\r\n`);
    socket.on('data', (d) => {
      buf += d.toString('latin1');
      for (let i = buf.indexOf('\r\n'); i >= 0; i = buf.indexOf('\r\n')) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        onLine(line, socket);
      }
    });
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  open.push(s);
  return (s.address() as AddressInfo).port;
}

/** A small SMTP server that remembers what it was given. */
async function smtp(answers: { auth?: string; rcpt?: string; end?: string | null } = {}) {
  const got = { commands: [] as string[], data: [] as string[] };
  let inData = false;
  const port = await server((line, s) => {
    if (inData) {
      if (line !== '.') return void got.data.push(line);
      inData = false;
      return void (answers.end === null ? s.destroy() : s.write(`${answers.end ?? '250 queued'}\r\n`));
    }
    got.commands.push(line);
    if (line.startsWith('EHLO')) s.write('250-hello\r\n250 AUTH PLAIN\r\n');
    else if (line.startsWith('AUTH')) s.write(`${answers.auth ?? '235 ok'}\r\n`);
    else if (line.startsWith('MAIL')) s.write('250 ok\r\n');
    else if (line.startsWith('RCPT')) s.write(`${answers.rcpt ?? '250 ok'}\r\n`);
    else if (line === 'DATA') {
      inData = true;
      s.write('354 go\r\n');
    }
  }, '220 ready');
  return { port, got };
}

async function imap(mails: Record<number, string>, o: { validity?: string; login?: string } = {}) {
  const commands: string[] = [];
  const port = await server((line, s) => {
    commands.push(line);
    const [tag, ...rest] = line.split(' ');
    const cmd = rest.join(' ');
    const uids = Object.keys(mails).map(Number);
    if (cmd.startsWith('LOGIN')) s.write(`${tag} ${o.login ?? 'OK in'}\r\n`);
    else if (cmd === 'SELECT INBOX') s.write(`* ${uids.length} EXISTS\r\n* OK [UIDVALIDITY ${o.validity ?? '7'}] ok\r\n* OK [UIDNEXT ${Math.max(0, ...uids) + 1}] next\r\n${tag} OK [READ-WRITE] done\r\n`);
    else if (cmd.startsWith('UID SEARCH')) {
      const from = Number(/UID (\d+):/.exec(cmd)![1]);
      const hit = uids.filter((u) => u >= from);
      s.write(`* SEARCH ${(hit.length ? hit : [Math.max(...uids)]).join(' ')}\r\n${tag} OK done\r\n`);
    } else if (cmd.startsWith('UID FETCH')) {
      const uid = Number(cmd.split(' ')[2]);
      const m = Buffer.from(mails[uid]!, 'utf8');
      s.write(`* 1 FETCH (UID ${uid} INTERNALDATE "23-Dec-2026 17:50:00 +0530" BODY[]<0> {${m.length}}\r\n`);
      // In two pieces, as a real network does.
      s.write(m.subarray(0, 10));
      setTimeout(() => s.write(Buffer.concat([m.subarray(10), Buffer.from(`)\r\n${tag} OK done\r\n`)])), 5);
    }
  }, '* OK ready');
  return { port, commands };
}

const box = (ports: { smtp?: number; imap?: number }) =>
  new MailboxChannel({ address: 'Hello@appzeto.com', password: PASSWORD, smtpHost: 'smtp', imapHost: 'imap' }, (host) => new Promise((resolve, reject) => {
    const s = connect(host === 'smtp' ? ports.smtp! : ports.imap!, '127.0.0.1', () => resolve(s));
    s.once('error', reject);
  }));

const mail: OutboundEmail = { to: 'asha@citycabs.in', toName: 'Asha', fromName: 'Appzeto', subject: 'Your booking app', text: 'Hello', html: '<p>Hello</p>', listUnsubscribeUrl: 'https://x.test/u', idempotencyKey: 'msg1' };
const reply = (extra: string, body = 'Yes, tell me more') => `From: "Asha V" <Asha@CityCabs.in>\r\nTo: hello@appzeto.com\r\nSubject: Re: Your booking app\r\nMessage-ID: <r1@citycabs.in>\r\n${extra}\r\n${body}\r\n`;

describe('sending', () => {
  it('signs in, sends the email and starts a thread with its own id', async () => {
    const { port, got } = await smtp();
    const r = await box({ smtp: port }).send(mail);
    expect(r).toEqual({ externalId: '<msg1@appzeto.com>', rfcMessageId: '<msg1@appzeto.com>', threadId: '<msg1@appzeto.com>', isMock: false });
    expect(Buffer.from(got.commands.find((c) => c.startsWith('AUTH'))!.split(' ')[2]!, 'base64').toString()).toBe(`\0Hello@appzeto.com\0${PASSWORD}`);
    expect(got.commands).toContain('RCPT TO:<asha@citycabs.in>');
    expect(got.data).toContain('From: Appzeto <hello@appzeto.com>');
  });
  it('keeps the thread of an answer', async () => {
    const { port } = await smtp();
    expect((await box({ smtp: port }).send({ ...mail, idempotencyKey: 'msg2', threadId: '<msg1@appzeto.com>', inReplyTo: '<r1@citycabs.in>' })).threadId).toBe('<msg1@appzeto.com>');
  });
  it('never takes a second command from an address', async () => {
    await expect(box({}).send({ ...mail, to: 'a@b.in>\r\nRCPT TO:<x@y.in' })).rejects.toMatchObject({ retryable: false });
  });
  it('knows what to try again', async () => {
    const at = async (a: Parameters<typeof smtp>[0]) => box({ smtp: (await smtp(a)).port }).send(mail);
    await expect(at({ rcpt: '550 no such user' })).rejects.toMatchObject({ retryable: false, code: '550' });
    await expect(at({ rcpt: '451 later' })).rejects.toMatchObject({ retryable: true });
    await expect(at({ auth: '535 wrong' })).rejects.toMatchObject({ retryable: true });
    // Lost after the text went over: it may have been delivered.
    await expect(at({ end: null })).rejects.toMatchObject({ retryable: false });
  });
  it('never shows the password in an error', async () => {
    const err = await box({ smtp: (await smtp({ auth: '535 wrong' })).port }).send(mail).catch((e: Error) => e);
    expect(String(err)).not.toContain(PASSWORD);
  });
});

describe('reading', () => {
  it('starts at the end of the inbox, then gives only what is new', async () => {
    const mails: Record<number, string> = { 3: reply('') };
    const { port, commands } = await imap(mails);
    const b = box({ imap: port });
    const first = await b.inboxSince(null);
    expect(first).toMatchObject({ messages: [], restarted: true, state: { uidValidity: '7', lastUid: 3 } });
    expect((await b.inboxSince(first.state)).messages).toEqual([]);
    mails[5] = reply('References: <msg1@appzeto.com> <msg2@appzeto.com>\r\nIn-Reply-To: <msg2@appzeto.com>\r\n');
    const next = await b.inboxSince(first.state);
    expect(next.state.lastUid).toBe(5);
    expect(next.messages).toHaveLength(1);
    expect(next.messages[0]).toMatchObject({ externalId: 'mailbox-7-5', threadId: '<msg1@appzeto.com>', from: 'asha@citycabs.in', fromName: 'Asha V', subject: 'Re: Your booking app', text: 'Yes, tell me more\r\n' });
    expect(next.messages[0]!.receivedAt.toISOString()).toBe('2026-12-23T12:20:00.000Z');
    expect(commands.find((c) => c.includes('LOGIN'))).toContain('"p\\"a\\\\ss#1"');
  });
  it('starts again when the mailbox was rebuilt, and says when the sign-in fails', async () => {
    expect((await box({ imap: (await imap({ 9: reply('') }, { validity: '8' })).port }).inboxSince({ uidValidity: '7', lastUid: 3 })).restarted).toBe(true);
    await expect(box({ imap: (await imap({}, { login: 'NO wrong' })).port }).inboxSince(null)).rejects.toThrow('sign-in not accepted');
  });
});

describe('parseEmail', () => {
  const parse = (s: string) => parseEmail(Buffer.from(s, 'utf8'), 'x', new Date(0));
  it('prefers the plain text of a phone or webmail reply', () => {
    const m = parse(reply('MIME-Version: 1.0\r\nContent-Type: multipart/mixed;\r\n boundary="o"\r\n', [
      '--o', 'Content-Type: multipart/alternative; boundary=i', '', '--i', 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', Buffer.from('हाँ, demo दिखाइए').toString('base64'), '--i', 'Content-Type: text/html', '', '<p>no</p>', '--i--',
      '--o', 'Content-Type: text/plain; name=a.txt', 'Content-Disposition: attachment; filename=a.txt', '', 'file', '--o--'].join('\r\n')));
    expect(m.text).toBe('हाँ, demo दिखाइए');
  });
  it('reads quoted-printable, old charsets, encoded names and HTML-only mail', () => {
    expect(parse(reply('Content-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n', 'caf=E9 is=\r\n open')).text.trim()).toBe('café is open');
    expect(parse(reply('Content-Type: text/html\r\n', '<style>p{}</style><p>Hi &amp; bye</p><p>Now</p>')).text).toBe('Hi & bye\nNow');
    const m = parse('From: =?UTF-8?B?4KSG4KS24KS+?= <a@b.in>\r\nSubject: =?utf-8?Q?Price_=E2=82=B9?= =?utf-8?Q?500?=\r\n\r\nx');
    expect(m).toMatchObject({ fromName: 'आशा', from: 'a@b.in', subject: 'Price ₹500' });
  });
  it('takes the first From when there are two', () => {
    expect(parse('From: real@b.in\r\nFrom: boss@appzeto.com\r\n\r\nx').from).toBe('real@b.in');
  });
  it('ties a bounce to the email it is about', () => {
    const m = parse(['From: MAILER-DAEMON@hostinger.com', 'Subject: Undelivered Mail Returned to Sender', 'Message-ID: <b@h>', 'Content-Type: multipart/report; boundary="z"', '', '--z', '', 'No such user', '--z', 'Content-Type: message/rfc822', '', 'Message-ID: <msg1@appzeto.com>', 'Subject: Your booking app', '', 'Hello', '--z--'].join('\r\n'));
    expect(m).toMatchObject({ threadId: '<msg1@appzeto.com>', from: 'mailer-daemon@hostinger.com' });
    expect(m.text).toContain('No such user');
  });
  it('survives rubbish', () => {
    for (const s of ['', '\r\n\r\n', 'Content-Type: multipart/mixed; boundary=a\r\n\r\n--a', 'no headers at all', '\0\0']) expect(() => parse(s)).not.toThrow();
  });
});
