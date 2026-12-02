'use strict';
/* Minimal SMTP client using node:net and node:tls. Supports implicit TLS (port 465), STARTTLS, AUTH PLAIN/LOGIN. */
const net = require('node:net');
const tls = require('node:tls');
const os = require('node:os');
const crypto = require('node:crypto');

function encodeHeader(s) { return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`; }
function addr(s) { const m = String(s).match(/<([^>]+)>/); return (m ? m[1] : String(s)).trim(); }
function wrap64(buf) { return buf.toString('base64').replace(/.{1,76}/g, '$&\r\n'); }

function buildData(cfg, msg) {
  const fromAddr = addr(cfg.from), toAddr = addr(msg.to);
  const fromName = String(cfg.from).includes('<') ? String(cfg.from).split('<')[0].trim().replace(/^"|"$/g, '') : '';
  return [
    `From: ${fromName ? `${encodeHeader(fromName)} <${fromAddr}>` : fromAddr}`, `To: ${msg.toName ? `${encodeHeader(msg.toName)} <${toAddr}>` : toAddr}`,
    `Subject: ${encodeHeader(msg.subject)}`, `Date: ${new Date().toUTCString()}`, `Message-ID: <${crypto.randomBytes(12).toString('hex')}@${fromAddr.split('@')[1] || 'nbacademy'}>`,
    'MIME-Version: 1.0', ...(msg.html ? (b => [`Content-Type: multipart/alternative; boundary="${b}"`, '', `--${b}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap64(Buffer.from(msg.body || '', 'utf8')),
      `--${b}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap64(Buffer.from(msg.html, 'utf8')), `--${b}--`])('nb-' + crypto.randomBytes(12).toString('hex'))
      : ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', wrap64(Buffer.from(msg.body || '', 'utf8'))])].join('\r\n');
}
class SmtpError extends Error { constructor(m, code) { super(m); this.code = code; this.temporary = code >= 400 && code < 500; } }

/* One connection, one sign-in, several emails (mail services such as Gmail refuse sign-ins when there are too many: 454 4.7.0).
   Resolves with one {ok} or {ok:false, error, temporary} per email; a refused address does not stop the others. A failure before
   any email (connection, sign-in) rejects, with .temporary set for 4xx replies. */
function sendMany(cfg, msgs, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let sock, buf = '', closed = false, waiter = null, timer = null; const lines = [];
    const finish = (err, val) => { if (closed) return; closed = true; clearTimeout(timer); try { sock.end(); sock.destroy(); } catch (x) {} if (err) reject(err); else resolve(val); };
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { const w = waiter; waiter = null; if (w) w.rej(new Error('SMTP server did not respond in time.')); }, timeoutMs); };
    // read one complete reply (multi-line replies end with "250 " rather than "250-")
    const reply = () => new Promise((res, rej) => { const take = () => { const i = lines.findIndex(l => /^\d{3} /.test(l) || !/^\d{3}-/.test(l)); if (i < 0) return false; const all = lines.splice(0, i + 1); const last = all[all.length - 1]; res({code:Number(last.slice(0, 3)), text:all.map(l => l.slice(4)).join('\n')}); return true; };
      if (!take()) { waiter = {res:() => take(), rej}; arm(); } });
    const onData = chunk => { buf += chunk.toString('utf8'); let i; while ((i = buf.indexOf('\r\n')) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 2); } if (waiter && waiter.res()) { waiter = null; clearTimeout(timer); } };
    const cmd = async (line, want, label) => { sock.write(line + '\r\n'); const r = await reply(); const ok = Array.isArray(want) ? want.includes(r.code) : r.code === want;
      if (!ok) throw new SmtpError(`SMTP error after "${label || line.split(' ')[0]}": ${r.code} ${r.text.split('\n').pop()}`, r.code); return r; };
    const onErr = e => { if (waiter) { const w = waiter; waiter = null; w.rej(e); } else if (!closed) finish(e); };
    sock = cfg.secure ? tls.connect({host:cfg.host, port:cfg.port || 465, servername:cfg.host, rejectUnauthorized:cfg.rejectUnauthorized !== false}) : net.connect({host:cfg.host, port:cfg.port || 587});
    sock.on('data', onData); sock.on('error', onErr); sock.on('close', () => onErr(new Error('SMTP connection closed unexpectedly.')));
    (async () => {
      let r = await reply(); if (r.code !== 220) throw new SmtpError(`SMTP greeting failed: ${r.code} ${r.text}`, r.code);
      const host = os.hostname() || 'nbacademy';
      r = await cmd(`EHLO ${host}`, 250); let features = r.text;
      if (!cfg.secure && /STARTTLS/i.test(features)) {
        await cmd('STARTTLS', 220); const plain = sock; plain.removeAllListeners('data'); plain.removeAllListeners('close'); plain.removeAllListeners('error');
        sock = await new Promise((res, rej) => { const t = tls.connect({socket:plain, servername:cfg.host, rejectUnauthorized:cfg.rejectUnauthorized !== false}, () => res(t)); t.once('error', rej); });
        sock.on('data', onData); sock.on('error', onErr); sock.on('close', () => onErr(new Error('SMTP connection closed unexpectedly.')));
        r = await cmd(`EHLO ${host}`, 250); features = r.text;
      }
      if (cfg.user) {
        if (/AUTH[^\n]*PLAIN/i.test(features)) await cmd('AUTH PLAIN ' + Buffer.from(`\0${cfg.user}\0${cfg.pass || ''}`).toString('base64'), 235, 'AUTH');
        else { await cmd('AUTH LOGIN', 334, 'AUTH'); await cmd(Buffer.from(cfg.user).toString('base64'), 334, 'AUTH'); await cmd(Buffer.from(cfg.pass || '').toString('base64'), 235, 'AUTH'); }
      }
      const out = [];
      for (const msg of msgs) {
        try {
          await cmd(`MAIL FROM:<${addr(cfg.from)}>`, 250); await cmd(`RCPT TO:<${addr(msg.to)}>`, [250, 251]); await cmd('DATA', 354);
          await cmd(buildData(cfg, msg) + '\r\n.', 250, 'DATA'); out.push({ok:true});
        } catch (e) {
          out.push({ok:false, error:e.message, temporary:!!e.temporary});
          if (!(e instanceof SmtpError)) { while (out.length < msgs.length) out.push({ok:false, error:e.message, temporary:true}); break; }   // connection lost: the rest wait
          try { await cmd('RSET', 250); } catch (x) { while (out.length < msgs.length) out.push({ok:false, error:x.message, temporary:true}); break; }
        }
      }
      try { await cmd('QUIT', 221); } catch (e) {}
      return out;
    })().then(v => finish(null, v), e => finish(e));
  });
}
// One email (test email, older callers): the same session, one message
async function sendMail(cfg, msg, timeoutMs = 20000) { const [r] = await sendMany(cfg, [msg], timeoutMs); if (!r.ok) { const e = new Error(r.error); e.temporary = r.temporary; throw e; } return {ok:true}; }
module.exports = {sendMail, sendMany};
