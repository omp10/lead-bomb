import { esc } from '../common/public-page';

/** Runs in the visitor's browser. Messages are written with textContent, never as HTML. */
const SCRIPT = String.raw`(function () {
  var $ = function (id) { return document.getElementById(id); };
  var KEY = 'engine-chat', token = null, seen = '', sent = [], known = [], closed = false, person = false, run = 0, slowTimer = null;
  try { token = localStorage.getItem(KEY); } catch (e) {}
  function keep(t) { token = t; try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); } catch (e) {} }
  function call(path, body) {
    var h = {}; if (token) h['x-chat-token'] = token; if (body) h['content-type'] = 'application/json';
    return fetch('webchat/' + path, { method: body ? 'POST' : 'GET', headers: h, body: body ? JSON.stringify(body) : undefined }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.ok) return d;
        var e = new Error(r.status === 429 && !/today/.test(d.message) ? 'Please wait a moment and try again.' : typeof d.message === 'string' && r.status < 500 ? d.message : 'Something went wrong. Please try again.');
        e.status = r.status; throw e;
      });
    });
  }
  function fail(text) { $('err').textContent = text || ''; $('err').hidden = !text; }
  function fill(el, text) {
    text.split(/(https?:\/\/[^\s<>"]+)/).forEach(function (part, i) {
      if (i % 2) { var a = document.createElement('a'); a.href = part; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = part; el.appendChild(a); }
      else el.appendChild(document.createTextNode(part));
    });
  }
  function draw() {
    var ids = known.map(function (m) { return m.id; });
    sent = sent.filter(function (m) { return ids.indexOf(m.id) < 0; });
    var all = known.concat(sent), log = $('log');
    log.textContent = '';
    all.forEach(function (m) {
      var b = document.createElement('div'); b.className = 'msg ' + (m.from === 'you' ? 'me' : 'us'); b.dir = 'auto';
      if (m.from !== 'you') { var w = document.createElement('div'); w.className = 'who'; w.dir = 'ltr'; w.textContent = m.from === 'person' ? 'Team member' : 'AI assistant'; b.appendChild(w); }
      fill(b, m.text); log.appendChild(b);
    });
    var waiting = all.length && all[all.length - 1].from === 'you' && !closed;
    $('wait').hidden = !waiting;
    $('wait').textContent = person ? 'A team member will reply here.' : 'Writing a reply…';
    clearTimeout(slowTimer);
    if (waiting && !person) slowTimer = setTimeout(function () { $('wait').textContent = 'A team member will look at this and reply here, or contact you.'; }, 45000);
    $('ended').hidden = !closed; $('write').hidden = closed;
    log.parentNode.scrollTop = log.parentNode.scrollHeight;
  }
  function show() { $('start').hidden = !!token; $('chat').hidden = !token; fail(''); }
  function reset() { run++; keep(null); seen = ''; known = []; sent = []; closed = false; person = false; show(); }
  function listen() {
    var mine = ++run, failures = 0;
    (function next() {
      if (mine !== run || !token || closed) return;
      if (document.hidden) { setTimeout(next, 2000); return; }
      var began = Date.now();
      call('messages?seen=' + seen).then(function (d) {
        if (mine !== run) return;
        failures = 0;
        if (d.version !== seen) { seen = d.version; known = d.messages; closed = d.closed; person = d.person; draw(); }
        setTimeout(next, Date.now() - began < 1000 ? 4000 : 500);
      }).catch(function (e) {
        if (mine !== run) return;
        if (e.status === 401) { reset(); return; }
        failures++; setTimeout(next, Math.min(60000, 4000 * failures));
      });
    })();
  }
  function busy(form, on) { form.querySelector('button').disabled = on; }
  $('start').addEventListener('submit', function (ev) {
    ev.preventDefault(); fail(''); var f = ev.target, v = {};
    new FormData(f).forEach(function (x, k) { v[k] = x; });
    busy(f, true);
    call('start', v).then(function (d) { keep(d.token); sent = [{ id: d.id, from: 'you', text: v.message }]; show(); draw(); listen(); $('text').focus(); })
      .catch(function (e) { fail(e.message); }).then(function () { busy(f, false); });
  });
  $('write').addEventListener('submit', function (ev) {
    ev.preventDefault(); var text = $('text').value.trim(), f = ev.target; if (!text || f.querySelector('button').disabled) return;
    fail(''); busy(f, true);
    call('send', { message: text }).then(function (d) { $('text').value = ''; sent.push({ id: d.id, from: 'you', text: text }); draw(); })
      .catch(function (e) { if (e.status === 401) { reset(); } fail(e.message); }).then(function () { busy(f, false); $('text').focus(); });
  });
  $('text').addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); $('write').requestSubmit(); } });
  $('again').addEventListener('click', reset);
  show(); if (token) listen();
})();`;

const STYLE = `*{box-sizing:border-box}[hidden]{display:none!important}html,body{height:100%;margin:0}body{font:15px/1.45 system-ui,Arial,sans-serif;color:#1f2937;background:#fff;display:flex;flex-direction:column}
header{background:#1f2937;color:#fff;padding:14px 16px}header h1{font-size:16px;margin:0}header p{margin:2px 0 0;font-size:12.5px;color:#d1d5db}
.err{background:#fdecea;border-bottom:1px solid #e0a09a;margin:0;padding:10px 16px;font-size:14px}
#start{padding:16px;overflow:auto;flex:1}label{display:block;font-weight:600;font-size:14px;margin:0 0 12px}label small{font-weight:400;color:#6b7280}
input,textarea{font:inherit;width:100%;padding:9px;margin-top:4px;border:1px solid #9ca3af;border-radius:8px;resize:none}
button{font:inherit;font-weight:600;padding:10px 16px;border-radius:8px;border:0;background:#1f2937;color:#fff;cursor:pointer}button:disabled{opacity:.6}
.note{font-size:12.5px;color:#6b7280}.hp{position:absolute;left:-9999px}
#chat{flex:1;min-height:0;display:flex;flex-direction:column}.scroll{flex:1;overflow:auto;padding:16px}#log{display:flex;flex-direction:column;gap:8px}
.msg{max-width:85%;padding:9px 12px;border-radius:12px;white-space:pre-wrap;overflow-wrap:anywhere}.msg a{color:inherit}.us{align-self:flex-start;background:#f3f4f6}.me{align-self:flex-end;background:#1f2937;color:#fff}.who{font-size:11.5px;color:#6b7280}
#wait{font-size:13px;color:#6b7280;margin:10px 0 0}#write{display:flex;gap:8px;align-items:flex-end;padding:10px;border-top:1px solid #e5e7eb}#write textarea{margin:0}#ended{padding:12px 16px;border-top:1px solid #e5e7eb}#ended p{margin:0 0 8px}`;

export const webChatPage = (company: string, nonce: string) => {
  const name = esc(company);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Chat with ${name}</title><style>${STYLE}</style></head><body>
<header><h1>${name}</h1><p>You are chatting with our AI assistant. A person can join at any time.</p></header>
<p id="err" class="err" role="alert" hidden></p>
<form id="start" hidden>
<label>Your name<input name="name" required maxlength="100" autocomplete="name"></label>
<label>Phone <small>with country code if outside India</small><input name="phone" type="tel" maxlength="40" autocomplete="tel"></label>
<label>Email <small>phone or email is enough</small><input name="email" type="email" maxlength="254" autocomplete="email"></label>
<label>How can we help?<textarea name="message" rows="3" required maxlength="1000" dir="auto"></textarea></label>
<div class="hp" aria-hidden="true"><label>Leave this empty<input name="website2" tabindex="-1" autocomplete="off"></label></div>
<button type="submit">Start chat</button>
<p class="note">${name} will use these details to answer you and contact you about your enquiry.</p>
</form>
<div id="chat" hidden><div class="scroll"><div id="log" role="log" aria-live="polite"></div><p id="wait" hidden></p></div>
<form id="write"><textarea id="text" rows="2" maxlength="1000" dir="auto" aria-label="Your message" placeholder="Type a message"></textarea><button type="submit">Send</button></form>
<div id="ended" hidden><p>This chat has ended.</p><button type="button" id="again">Start a new chat</button></div></div>
<noscript><p class="err">Please switch on JavaScript to chat.</p></noscript>
<script nonce="${nonce}">${SCRIPT}</script></body></html>`;
};
