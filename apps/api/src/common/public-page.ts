/** Small standalone HTML pages the public sees (unsubscribe, enquiry and referral forms). No scripts; the chat window has its own page. */
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,Arial,sans-serif;max-width:480px;margin:8vh auto;padding:0 20px;color:#222;line-height:1.5}button{font:inherit;padding:10px 18px;border-radius:6px;border:1px solid #333;background:#222;color:#fff;cursor:pointer}label{display:block;margin:14px 0 0;font-weight:600}label small{font-weight:400;color:#666}input:not([type=checkbox]),textarea{font:inherit;width:100%;box-sizing:border-box;padding:9px;margin-top:4px;border:1px solid #aaa;border-radius:6px}label.check{font-weight:400;display:flex;gap:8px;align-items:flex-start}label.check input{margin-top:5px}form button{margin-top:18px}.err{background:#fdecea;border:1px solid #e0a09a;border-radius:6px;padding:10px}.hp{position:absolute;left:-9999px}.note{font-size:13px;color:#666}</style>
</head><body><h1 style="font-size:22px">${esc(title)}</h1>${body}</body></html>`;
