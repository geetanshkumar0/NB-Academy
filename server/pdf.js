'use strict';
/* Certificate PDF writer (A4 landscape, standard PDF fonts, no dependencies). */
const W = 842, Hh = 595;
const winAnsi = s => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/·/g, '-').replace(/₂/g, '2').replace(/[^\x20-\x7e]/g, '?');
const esc = s => winAnsi(s).replace(/[\\()]/g, '\\$&');
// Approximate Helvetica widths for centring (units per 1000)
const widthOf = (s, size, bold) => winAnsi(s).split('').reduce((a, ch) => a + (/[il.,:;'|!]/.test(ch) ? 280 : /[mwMW]/.test(ch) ? 850 : /[A-Z0-9]/.test(ch) ? 670 : ch === ' ' ? 280 : 540), 0) * size / 1000 * (bold ? 1.06 : 1);
const hexRgb = h => { const m = /^#?([0-9a-f]{6})$/i.exec(h || ''); const n = m ? parseInt(m[1], 16) : 0xFB3753; return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255].map(x => x.toFixed(3)).join(' '); };

function certificatePdf(o) {
  const c = [], text = (s, x, y, font, size, rgb = '0.11 0.16 0.19') => c.push(`BT ${rgb} rg /${font} ${size} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td (${esc(s)}) Tj ET`);
  const centre = (s, y, font, size, rgb) => text(s, (W - widthOf(s, size, font === 'F2')) / 2, y, font, size, rgb);
  const brand = hexRgb(o.primary), accent = hexRgb(o.accent);
  if (o.template === 'hr' && o.art) return finish(hrCert(o, c, text, centre), o);
  if (o.template === 'glass') return finish(glassCert(o, c, text, centre), o);
  if (o.template === 'modern') { c.push(`${brand} rg 0 0 ${W} ${Hh} re f`, `1 1 1 rg 30 30 ${W - 60} ${Hh - 60} re f`, `${accent} rg 30 ${Hh - 90} ${W - 60} 6 re f`); }
  else if (o.template === 'minimal') { c.push(`${brand} RG 1 w 40 40 ${W - 80} ${Hh - 80} re S`); }
  else { c.push('0.99 0.99 0.97 rg 0 0 842 595 re f', `${accent} RG 6 w 22 22 ${W - 44} ${Hh - 44} re S`, `${brand} RG 1.2 w 36 36 ${W - 72} ${Hh - 72} re S`); }
  centre(o.site, Hh - 110, 'F2', 16, brand);
  centre('Certificate of Completion', Hh - 165, 'F4', 34, brand);
  centre('This certifies that', Hh - 210, 'F1', 13, '0.35 0.38 0.40');
  centre(o.name, Hh - 262, 'F3', 34);
  c.push(`0.75 0.70 0.58 RG 0.8 w ${W / 2 - 180} ${Hh - 275} m ${W / 2 + 180} ${Hh - 275} l S`);
  centre(o.body || 'has successfully completed', Hh - 305, 'F1', 13, '0.35 0.38 0.40');
  centre(o.course, Hh - 338, 'F2', 20);
  if (o.grade != null) centre(`Final course grade: ${o.grade.toFixed(1)}%`, Hh - 362, 'F1', 11, '0.35 0.38 0.40');
  const y = 120;
  text('Date of issue', 90, y + 16, 'F1', 9, '0.45 0.47 0.49'); text(o.date, 90, y, 'F2', 12);
  if (o.expires) { text('Valid until', 250, y + 16, 'F1', 9, '0.45 0.47 0.49'); text(o.expires, 250, y, 'F2', 12); }
  const right = (str, yy, font, size, rgb) => text(str, 752 - widthOf(str, size, font === 'F2'), yy, font, size, rgb); // right-aligned where the signature used to be
  right('Verification code', y + 16, 'F1', 9, '0.45 0.47 0.49'); right(o.code, y, 'F2', 12);
  if (o.verifyUrl) text(`Verify at ${o.verifyUrl}`, 60, 52, 'F1', 7, '0.45 0.47 0.49'); // fine print, bottom left
  return finish(c, o);
}
// "Glass": white with soft #FB3753 light in the corners and a white rounded panel; bold red title, light name (screen look, flattened for print)
function glassCert(o, c, text, centre) {
  const red = '0.984 0.216 0.325', K = 0.5523;
  const circ = (cx, cy, r, rgb) => { const k = r * K; c.push(`${rgb} rg ${cx + r} ${cy} m ${cx + r} ${cy + k} ${cx + k} ${cy + r} ${cx} ${cy + r} c ${cx - k} ${cy + r} ${cx - r} ${cy + k} ${cx - r} ${cy} c ${cx - r} ${cy - k} ${cx - k} ${cy - r} ${cx} ${cy - r} c ${cx + k} ${cy - r} ${cx + r} ${cy - k} ${cx + r} ${cy} c f`); };
  c.push('1 0.965 0.973 rg 0 0 842 595 re f');
  // soft glows: rings from pale to paler
  [[0, 595, 330], [842, 520, 260], [520, 0, 300]].forEach(([x, y, r], i) => { for (let k = 24; k >= 1; k--) { const t = k / 24, mix = (a, b) => (a + (b - a) * t).toFixed(3); circ(x, y, r * t, i === 2 ? `1 ${mix(0.86, 0.965)} ${mix(0.89, 0.973)}` : `${mix(0.99, 1)} ${mix(0.62, 0.965)} ${mix(0.68, 0.973)}`); } });
  // white rounded panel
  const x0 = 28, y0 = 28, x1 = W - 28, y1 = Hh - 28, r = 18, k = r * K;
  c.push(`1 1 1 rg 1 0.88 0.9 RG 0.8 w ${x0 + r} ${y0} m ${x1 - r} ${y0} l ${x1 - r + k} ${y0} ${x1} ${y0 + r - k} ${x1} ${y0 + r} c ${x1} ${y1 - r} l ${x1} ${y1 - r + k} ${x1 - r + k} ${y1} ${x1 - r} ${y1} c ${x0 + r} ${y1} l ${x0 + r - k} ${y1} ${x0} ${y1 - r + k} ${x0} ${y1 - r} c ${x0} ${y0 + r} l ${x0} ${y0 + r - k} ${x0 + r - k} ${y0} ${x0 + r} ${y0} c B`);
  centre(o.site, Hh - 100, 'F2', 15, '0.11 0.16 0.19');
  centre('Certificate of Completion', Hh - 158, 'F2', 38, red);
  centre('T H I S   C E R T I F I E S   T H A T', Hh - 195, 'F2', 9, '0.878 0.141 0.247');
  centre(o.name, Hh - 248, 'F1', 34, '0.11 0.16 0.19');
  c.push(`0.992 0.6 0.66 RG 0.8 w ${W / 2 - 170} ${Hh - 264} m ${W / 2 + 170} ${Hh - 264} l S`);
  centre(o.body || 'has successfully completed', Hh - 294, 'F1', 13, '0.25 0.29 0.32');
  centre(o.course, Hh - 326, 'F2', 20, '0.11 0.16 0.19');
  if (o.grade != null) centre(`Final course grade: ${o.grade.toFixed(1)}%`, Hh - 350, 'F1', 11, '0.25 0.29 0.32');
  const y = 118, right = (s, yy, font, size, rgb) => text(s, W - 90 - widthOf(s, size, font === 'F2'), yy, font, size, rgb);
  text('Date', 90, y + 16, 'F2', 10, '0.11 0.16 0.19'); text(o.dateText || o.date, 90, y, 'F1', 12, '0.3 0.34 0.37');
  if (o.expires) { text('Valid until', 300, y + 16, 'F2', 10, '0.11 0.16 0.19'); text(o.expires, 300, y, 'F1', 12, '0.3 0.34 0.37'); }
  right('Verification code', y + 16, 'F2', 10, '0.11 0.16 0.19'); right(o.code, y, 'F1', 12, '0.3 0.34 0.37');
  if (o.verifyUrl) text(`Verify at ${o.verifyUrl}`, 90, 62, 'F1', 7.5, '0.45 0.47 0.49');
  return c;
}
// HR course certificate: the corner shapes and red % mark of o.art (coordinates from the top), then the wording, centred
function hrCert(o, c, text, centre) {
  const Y = y => (Hh - y).toFixed(1), K = 0.5523;
  c.push('1 1 1 rg 0 0 842 595 re f');
  for (const [fill, pts] of o.art.shapes) c.push(`${hexRgb(fill)} rg ${pts.map(([x, y], i) => `${x} ${Y(y)} ${i ? 'l' : 'm'}`).join(' ')} h f`);
  const circle = (cx, cy, r) => { const y = Hh - cy, k = r * K; return `${cx + r} ${y} m ${cx + r} ${y + k} ${cx + k} ${y + r} ${cx} ${y + r} c ${cx - k} ${y + r} ${cx - r} ${y + k} ${cx - r} ${y} c ${cx - r} ${y - k} ${cx - k} ${y - r} ${cx} ${y - r} c ${cx + k} ${y - r} ${cx + r} ${y - k} ${cx + r} ${y} c`; };
  const L = o.art.logo, r = L.r;
  c.push(`${hexRgb(L.fill)} rg ${circle(L.cx, L.cy, r)} f`);
  c.push(`1 1 1 RG ${(r * 0.1).toFixed(1)} w ${circle(L.cx - r * 0.3, L.cy + r * 0.28, r * 0.2)} S ${circle(L.cx + r * 0.3, L.cy - r * 0.28, r * 0.2)} S`);
  c.push(`1 1 1 RG ${(r * 0.1).toFixed(1)} w 1 J ${L.cx - r * 0.22} ${Y(L.cy - r * 0.55)} m ${L.cx + r * 0.22} ${Y(L.cy + r * 0.55)} l S`);
  centre('Certificate of Completion', Hh - 112, 'F2', 34, '0 0 0');
  centre(o.name, Hh - 178, 'F2', 17, '0 0 0');
  centre(o.body || 'has successfully completed', Hh - 232, 'F1', 12.5, '0 0 0');
  centre(o.course, Hh - 290, 'F2', 17, '0 0 0');
  centre('on', Hh - 345, 'F1', 12.5, '0 0 0');
  centre(o.date, Hh - 400, 'F2', 17, '0 0 0');
  text(`Certificate code ${o.code}${o.verifyUrl ? `  -  verify at ${o.verifyUrl}` : ''}`, 440, 16, 'F1', 7.5, '0.45 0.47 0.49');
  return c;
}
function finish(c, o) {
  const stream = c.join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${Hh}] /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R /F4 8 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Italic /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>',
    `<< /Title (${esc('Certificate - ' + o.name)}) /Producer (NB Academy) >>`
  ];
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'; const offs = [];
  objs.forEach((o2, i) => { offs.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o2}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o2 => String(o2).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${objs.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
module.exports = {certificatePdf};
