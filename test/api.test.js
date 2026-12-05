'use strict';
// Run with: node --test test/api.test.js   (Node 22.13+)
// Starts the server on a random port with a throwaway data folder, plus fake SMTP, LDAP and OpenID Connect servers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nbacademy-test-'));
process.env.NB_DATA_DIR = dir;
process.env.NB_DEMO = '1'; // the tests run against the demo data
process.env.NB_REMOVE_ACCOUNTS = ''; // the tests use the demo accounts; removal is tested directly below
const {server, getState, deliverMail, runTick, syncHRSheet, setDueAtStart, makeHRAtStart, addCertificateAtStart, linkedinFollowUpAtStart, moveHRLearnersAtStart, setTeamsAtStart, certDesignAtStart, deleteCoursesAtStart, addBadgeAtStart, openCoursesAtStart, restoreCoursesAtStart, keepCourseAtStart, setNamesAtStart, markCompletedAtStart, hrDueAtStart, hrRemindAtStart, mailPause, removeAccounts, unenrolLearner, mergeCoursesAtStart, removeDemoData, _store} = require('../server/server.js');
const Core = require('../public/core.js');
let base;
const extras = [];
test.before(() => new Promise(r => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
test.after(() => { server.close(); extras.forEach(s => s.close()); fs.rmSync(dir, {recursive:true, force:true}); });

async function call(method, url, body, cookie, extra = {}) {
  const headers = {'X-NB-Request':'1', ...(cookie ? {Cookie:cookie} : {}), ...extra};
  let payload;
  if (body instanceof Buffer) payload = body; else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(base + url, {method, headers, body:payload, redirect:'manual'});
  const buf = Buffer.from(await r.arrayBuffer()), text = buf.toString('utf8'); let json = null; try { json = JSON.parse(text); } catch (e) {}
  return {status:r.status, json, text, buf, headers:r.headers, cookie:(r.headers.get('set-cookie') || '').split(';')[0]};
}
async function login(u, pw = 'demo') { const r = await call('POST', '/api/login', {username:u, password:pw}); assert.equal(r.status, 200, `login ${u}: ${r.text}`); return r.cookie; }
const op = (cookie, name, payload) => call('POST', '/api/op', {op:name, payload}, cookie);
const state = async c => (await call('GET', '/api/state', null, c)).json.state;

/* ---------- Sign-in and privacy ---------- */
test('login rejects a wrong password and accepts the right one', async () => {
  assert.equal((await call('POST', '/api/login', {username:'asha', password:'nope'})).status, 401);
  const c = await login('asha'); assert.match(c, /^nb_sid=/);
  assert.equal((await state(c)).me, 'u4');
});
test('passwords are stored hashed and never sent to the browser', async () => {
  assert.ok(getState().users.every(u => u.pwhash?.startsWith('scrypt$') && !u.password));
  const st = await call('GET', '/api/state', null, await login('admin'));
  assert.ok(!st.text.includes('pwhash') && !st.text.includes('scrypt$') && !st.text.includes('mfaSecret'));
});
test('requests without the X-NB-Request header are refused', async () => {
  const r = await fetch(base + '/api/login', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{"username":"asha","password":"demo"}'});
  assert.equal(r.status, 403);
});
test('learners do not receive quiz answers or other learners\' submissions', async () => {
  const st = await state(await login('asha'));
  assert.ok(!JSON.stringify(st.mods.m7.questions).includes('correct'));
  assert.ok(st.mods.m7.questions.every(q => q.answer === undefined));
  assert.ok(st.submissions.every(s => s.userId === 'u4'));
  assert.ok(!st.mods.m32, 'draft course DA210 is not visible to a learner');
});

/* ---------- Roles from the lifecycle guide ---------- */
test('a learner cannot grade; a trainer can and the learner is notified', async () => {
  const asha = await login('asha'), rohan = await login('rohan');
  assert.equal((await op(asha, 'grade', {mid:'m11', uid:'u5', grade:90})).status, 403);
  const r = await op(rohan, 'grade', {mid:'m11', uid:'u5', grade:91, feedback:'Nice', rubric:{rc1:{level:2}, rc2:{level:2}, rc3:{level:1}}}); assert.equal(r.status, 200);
  const sub = getState().submissions.find(s => s.cmid === 'm11' && s.userId === 'u5'); assert.equal(sub.grade, 100, 'rubric overrides the typed grade');
  assert.ok((await state(await login('kabir'))).notifications.some(n => n.subject.includes('graded')));
});
test('trainers cannot create or edit course content', async () => {
  const rohan = await login('rohan');
  assert.equal((await op(rohan, 'addSection', {cid:'c1'})).status, 403);
  assert.equal((await op(rohan, 'saveQuestion', {mid:'m7', q:{type:'tf', text:'x', answer:true}})).status, 403);
  assert.equal((await op(rohan, 'newCourse', {fullname:'X', shortname:'X1', catId:'k1'})).status, 403);
});
test('trainers assign only within their scope; team leads cannot assign at all', async () => {
  const priya = await login('priya');
  const ok = await op(priya, 'assign', {kind:'course', id:'c4', cohorts:['co2'], due:Date.now() + 10 * 864e5}); assert.equal(ok.status, 200); assert.ok(ok.json.result.assigned >= 2);
  assert.equal((await op(priya, 'assign', {kind:'course', id:'c1', users:['u7']})).status, 403, 'DA101 is not tagged to Priya');
  assert.equal((await op(priya, 'assign', {kind:'course', id:'c4', users:['u5']})).status, 403, 'Kabir is outside her cohorts and courses');
  const vikram = await login('vikram');
  assert.equal((await op(vikram, 'assign', {kind:'course', id:'c1', users:['u4']})).status, 403);
  assert.ok(getState().outbox.some(m => m.key === 'assigned'), 'assignment emails are queued');
});
test('team leads see only their mapped team and can send reminders to them', async () => {
  const vikram = await login('vikram'); const st = await state(vikram);
  const h = Core.H(st, 'u11'); assert.deepEqual(h.teamMembers().sort(), ['u4', 'u5', 'u6']);
  assert.ok(st.attempts.filter(a => a.userId === 'u4').every(a => JSON.stringify(a.answers) === '{}'), 'answers hidden from team leads');
  assert.ok(st.enrol.some(e => e.userId === 'u4' && e.courseId === 'c3'));
  assert.equal((await op(vikram, 'nudge', {cid:'c1', users:['u4']})).status, 200);
  assert.equal((await op(vikram, 'nudge', {cid:'c2', users:['u9']})).status, 403, 'Dev is not in his team');
  assert.equal((await op(vikram, 'saveMod', {cid:'c1', type:'page', sid:'c1s0', name:'x', fields:{content:'x'}})).status, 403);
});

/* ---------- Learner lifecycle ---------- */
test('overdue courses lock; access requests are approved with a new due date', async () => {
  const asha = await login('asha'), admin = await login('admin');
  const locked = await op(asha, 'startQuiz', {mid:'m28'}); assert.equal(locked.status, 423); assert.match(locked.json.error, /overdue and locked/);
  assert.equal((await op(asha, 'requestAccess', {cid:'c3', reason:'short'})).status, 400, 'justification required');
  const rq = await op(asha, 'requestAccess', {cid:'c3', reason:'I was on approved leave and need one more week.'}); assert.equal(rq.status, 200);
  assert.equal((await op(asha, 'requestAccess', {cid:'c3', reason:'Another request while one is pending'})).status, 400);
  assert.equal((await op(await login('rohan'), 'decideAccess', {id:rq.json.result.id, approve:true, due:Date.now() + 7 * 864e5})).status, 403, 'trainers do not approve');
  assert.equal((await op(admin, 'decideAccess', {id:rq.json.result.id, approve:false})).status, 400, 'rejection needs remarks');
  assert.equal((await op(admin, 'decideAccess', {id:rq.json.result.id, approve:true, due:Date.now() + 7 * 864e5, remarks:'One week'})).status, 200);
  const st = await op(asha, 'startQuiz', {mid:'m28'}); assert.equal(st.status, 200, 'unlocked with progress intact');
  assert.ok(getState().audit.some(a => a.action === 'Overdue access approved'));
});
test('sequential courses unlock step by step; pre-tests do not block', async () => {
  const zoya = await login('zoya');
  assert.equal((await op(zoya, 'startQuiz', {mid:'m45'})).status, 423, 'final assessment locked until earlier modules are done');
  assert.equal((await op(zoya, 'startQuiz', {mid:'m41'})).status, 400, 'pre-test already used its single attempt');
  const sv = await op(zoya, 'saveProgress', {mid:'m42', position:28, duration:30}); assert.equal(sv.status, 200); assert.equal(sv.json.result.completed, true);
});
test('SCORM content is served only to people in the course and saves progress', async () => {
  const asha = await login('asha');
  const r = await call('GET', '/scorm/m43/index.html', null, asha); assert.equal(r.status, 200); assert.match(r.text, /LMSInitialize/);
  assert.equal((await call('GET', '/scorm/m43/index.html', null, await login('dev'))).status, 404);
  assert.equal((await op(asha, 'scormCommit', {mid:'m43', cmi:{'cmi.core.lesson_location':'1'}})).status, 423, 'step-by-step: the video comes first');
  assert.equal((await op(asha, 'saveProgress', {mid:'m42', position:30, duration:30})).status, 200);
  const c = await op(asha, 'scormCommit', {mid:'m43', cmi:{'cmi.core.lesson_location':'2', 'cmi.suspend_data':'q1=b', 'cmi.core.lesson_status':'incomplete'}}); assert.equal(c.status, 200);
  assert.equal(getState().resume['u4:m43'].location, '2');
  const admin = await login('admin');
  const up = await call('POST', '/api/upload?name=pkg.zip', fs.readFileSync(path.join(__dirname, '../tools/demo-media/fire-safety-scorm12.zip')), admin, {'Content-Type':'application/zip'});
  const sm = await op(admin, 'saveMod', {cid:'c3', type:'scorm', sid:'c3s1', name:'Uploaded package', visible:true, fields:{packageId:up.json.result.id, maxgrade:100}});
  assert.equal(sm.status, 200); assert.equal(getState().mods[sm.json.result.id].launch, 'index.html');
  const bad = await call('POST', '/api/upload?name=bad.zip', Buffer.from('not a zip'), admin, {'Content-Type':'application/zip'});
  assert.equal((await op(admin, 'saveMod', {cid:'c3', type:'scorm', sid:'c3s1', name:'Bad', visible:true, fields:{packageId:bad.json.result.id}})).status, 400);
});
/* Builds a zip (stored entries) for SCORM tests */
function makeZip(entries) {
  const zlib = require('node:zlib'); const locals = [], centrals = []; let off = 0;
  for (const [name, content] of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content), nm = Buffer.from(name), crc = zlib.crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nm, data); centrals.push(ch, nm); off += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
const MAN_2004 = `<?xml version="1.0" encoding="UTF-8"?><manifest identifier="NB" version="1" xmlns="http://www.imsglobal.org/xsd/imscp_v1p1" xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_v1p3"><metadata><schema>ADL SCORM</schema><schemaversion>2004 4th Edition</schemaversion></metadata>
  <organizations default="ORG"><organization identifier="ORG"><title>NoBroker Story</title><item identifier="I1" identifierref="RES_SCO" parameters="?start=1"><title>Story</title></item></organization></organizations>
  <resources xml:base="content/"><resource identifier="RES_ASSET" type="webcontent" adlcp:scormType="asset" href="shared/player.js"><file href="shared/player.js"/></resource>
  <resource identifier="RES_SCO" type="webcontent" adlcp:scormType="sco" href="scormdriver/indexAPI.html"><file href="scormdriver/indexAPI.html"/></resource></resources></manifest>`;

test('SCORM 2004 packages zipped one folder deep: found, served, streamed and re-read when older', async () => {
  const admin = await login('admin'), asha = await login('asha');
  const audio = Buffer.alloc(5000, 7); audio.write('ID3', 0);
  const APP_JS = Array.from({length:800}, (_, i) => `window.slide${i} = function () { return 'Slide ${i} of the story'; };`).join('\n');
  const zip = makeZip([['NoBroker Story/imsmanifest.xml', MAN_2004], ['NoBroker Story/content/scormdriver/indexAPI.html', '<!doctype html><script src="../shared/player.mjs" type="module"></script>API_1484_11'],
    ['NoBroker Story/content/shared/player.js', 'x'], ['NoBroker Story/content/shared/player.mjs', 'export default 1'], ['NoBroker Story/content/Media/Intro.MP3', audio], ['NoBroker Story/content/shared/app.js', APP_JS]]);
  const up = await call('POST', '/api/upload?name=story.zip', zip, admin, {'Content-Type':'application/zip'}); assert.equal(up.status, 200, up.text);
  const sid = getState().courses.find(c => c.id === 'c1').sections[0].id;
  const sm = await op(admin, 'saveMod', {cid:'c1', type:'scorm', sid, name:'NoBroker Story', visible:true, fields:{packageId:up.json.result.id, maxgrade:100}});
  assert.equal(sm.status, 200, sm.text); const mid = sm.json.result.id, m = getState().mods[mid];
  assert.equal(m.scormVersion, '2004'); assert.equal(m.launch, 'NoBroker Story/content/scormdriver/indexAPI.html?start=1');
  const page = await call('GET', `/scorm/${mid}/NoBroker%20Story/content/scormdriver/indexAPI.html?start=1`, null, asha);
  assert.equal(page.status, 200); assert.match(page.text, /API_1484_11/);
  const mjs = await fetch(`${base}/scorm/${mid}/NoBroker%20Story/content/shared/player.mjs`, {headers:{Cookie:asha}}); assert.equal(mjs.headers.get('content-type'), 'text/javascript');
  // a link that differs only in capital letters still works; byte ranges for media
  const part = await fetch(`${base}/scorm/${mid}/NoBroker%20Story/content/media/intro.mp3`, {headers:{Cookie:asha, Range:'bytes=0-2'}});
  assert.equal(part.status, 206); assert.equal(part.headers.get('content-range'), 'bytes 0-2/5000'); assert.equal(Buffer.from(await part.arrayBuffer()).toString(), 'ID3');
  // Big packages load quickly: links carry the package id, so the browser keeps every file; text files go gzipped; unchanged files answer 304
  assert.match(fs.readFileSync(path.join(__dirname, '../public/js/base.js'), 'utf8'), /scormUrl: m => .*'~' \+ m\.packageId/);
  const vurl = `${base}/scorm/${mid}~${m.packageId}/NoBroker%20Story/content/shared/app.js`;
  const js = await fetch(vurl, {headers:{Cookie:asha, 'Accept-Encoding':'gzip'}});
  assert.equal(js.status, 200); assert.equal(js.headers.get('content-encoding'), 'gzip'); assert.match(js.headers.get('cache-control'), /immutable/);
  assert.ok(Number(js.headers.get('content-length')) < APP_JS.length / 5, 'sent gzipped'); assert.equal(await js.text(), APP_JS);
  const again = await fetch(vurl, {headers:{Cookie:asha, 'Accept-Encoding':'gzip', 'If-None-Match':js.headers.get('etag')}}); assert.equal(again.status, 304);
  const plain = await fetch(`${base}/scorm/${mid}/NoBroker%20Story/content/shared/app.js`, {headers:{Cookie:asha, 'Accept-Encoding':'identity'}});
  assert.equal(plain.headers.get('content-encoding'), null); assert.match(plain.headers.get('cache-control'), /no-cache/); assert.equal(await plain.text(), APP_JS);
  assert.equal((await fetch(vurl.replace('app.js', 'nothing.js'), {headers:{Cookie:asha}})).status, 404);
  assert.equal((await fetch(vurl, {headers:{Cookie:await login('dev')}})).status, 404, 'still only for people who may open the activity');
  // A package saved before SCORM 2004 support (wrong launch, no version) is read again when opened
  const S = getState(); S.mods[mid].launch = 'content/shared/player.js'; delete S.mods[mid].scormVersion;
  assert.equal((await call('GET', `/scorm/${mid}/x`, null, asha)).status, 404);
  assert.equal(getState().mods[mid].launch, 'NoBroker Story/content/scormdriver/indexAPI.html?start=1'); assert.equal(getState().mods[mid].scormVersion, '2004');
  // SCORM 2004 progress is saved through the same record (status and a percentage score)
  const c = await op(asha, 'scormCommit', {mid, cmi:{'cmi.core.lesson_location':'slide-4', 'cmi.suspend_data':'abc', 'cmi.core.lesson_status':'passed', 'cmi.core.score.raw':'90'}, finish:true});
  assert.equal(c.status, 200, c.text); assert.equal(c.json.result.completed, true);
  // A package whose manifest names a missing start page is refused with a clear message
  const broken = makeZip([['imsmanifest.xml', MAN_2004.replace('xml:base="content/"', '')]]);
  const up2 = await call('POST', '/api/upload?name=broken.zip', broken, admin, {'Content-Type':'application/zip'});
  const r2 = await op(admin, 'saveMod', {cid:'c1', type:'scorm', sid, name:'Broken', visible:true, fields:{packageId:up2.json.result.id}});
  assert.equal(r2.status, 400); assert.match(r2.json.error, /launch file "scormdriver\/indexAPI.html".*not in the package/);
});

test('SCORM packages inside folders, inside another zip, or made on a Mac are found; bundles are refused clearly', async () => {
  const admin = await login('admin'), asha = await login('asha'), sid = getState().courses.find(c => c.id === 'c1').sections[0].id;
  const MAN = name => `<manifest identifier="x"><metadata><schemaversion>1.2</schemaversion></metadata><organizations default="O"><organization identifier="O"><title>${name}</title><item identifier="i" identifierref="r"/></organization></organizations><resources><resource identifier="r" adlcp:scormtype="sco" href="index_lms.html"/></resources></manifest>`;
  const add = async (zip, name) => { const up = await call('POST', `/api/upload?name=${encodeURIComponent(name)}.zip`, zip, admin, {'Content-Type':'application/zip'}); return op(admin, 'saveMod', {cid:'c1', type:'scorm', sid, name, visible:true, fields:{packageId:up.json.result.id}}); };
  const cases = [
    ['two folders deep', makeZip([['Exports/NoBroker Introduction - SCORM/imsmanifest.xml', MAN('Intro')], ['Exports/NoBroker Introduction - SCORM/index_lms.html', 'intro page']]), 'Exports/NoBroker Introduction - SCORM/index_lms.html'],
    ['zip inside a zip', makeZip([['NoBroker Story.zip', makeZip([['imsmanifest.xml', MAN('Story')], ['index_lms.html', 'story page']])], ['readme.txt', 'upload this']]), 'index_lms.html'],
    ['made on a Mac', makeZip([['Story/imsmanifest.xml', MAN('Mac')], ['Story/index_lms.html', 'mac page'], ['__MACOSX/Story/._imsmanifest.xml', 'junk'], ['__MACOSX/Story/._index_lms.html', 'junk']]), 'Story/index_lms.html'],
  ];
  for (const [label, zip, launch] of cases) {
    const r = await add(zip, label); assert.equal(r.status, 200, `${label}: ${r.text}`);
    const m = getState().mods[r.json.result.id]; assert.equal(m.launch, launch, label);
    const page = await call('GET', `/scorm/${m.id}/${launch.split('/').map(encodeURIComponent).join('/')}`, null, asha); assert.equal(page.status, 200, label); assert.match(page.text, /page/, label);
  }
  const bundle = makeZip([['Intro/imsmanifest.xml', MAN('Intro')], ['Intro/index_lms.html', 'a'], ['Story/imsmanifest.xml', MAN('Story')], ['Story/index_lms.html', 'b']]);
  const r = await add(bundle, 'bundle'); assert.equal(r.status, 400); assert.match(r.json.error, /holds 2 SCORM packages \(Intro, Story\)/);
});

test('essay questions wait for a trainer, then count', async () => {
  const dev = await login('dev');
  const s = await op(dev, 'startQuiz', {mid:'m21'}); assert.equal(s.status, 200);
  const r = await op(dev, 'submitQuiz', {aid:s.json.result.id, answers:{q1:'true', q2:'1', q3:'2', q4:'FYI', q5:'Approval needed by Friday: Q3 budget'}});
  const a = getState().attempts.find(x => x.id === r.json.result.id); assert.equal(a.pending, true); assert.equal(a.score, 4);
  const g = await op(await login('priya'), 'gradeEssay', {aid:a.id, qid:'q5', mark:2, comment:'Clear'}); assert.equal(g.status, 200);
  const a2 = getState().attempts.find(x => x.id === a.id); assert.equal(a2.score, 6); assert.equal(a2.pending, false);
});
test('trainers can reset attempts and grant extra ones', async () => {
  const priya = await login('priya');
  assert.equal((await op(await login('zoya'), 'startQuiz', {mid:'m21'})).status, 400, 'Zoya used her only attempt');
  assert.equal((await op(priya, 'grantAttempts', {mid:'m21', userId:'u8', n:1})).status, 200);
  assert.equal((await op(await login('zoya'), 'startQuiz', {mid:'m21'})).status, 200);
  assert.equal((await op(priya, 'resetAttempts', {mid:'m21', userId:'u8'})).status, 200);
  assert.ok(getState().attempts.filter(x => x.cmid === 'm21' && x.userId === 'u8').every(x => x.archived));
});
test('live sessions: register, attendance completes the activity', async () => {
  const asha = await login('asha'), rohan = await login('rohan');
  assert.equal((await op(rohan, 'liveAttendance', {mid:'m49', marks:{u4:'present', u5:'absent'}})).status, 200);
  assert.ok(Core.H(getState(), 'u4').isDone(getState().mods.m49, 'u4'));
  assert.equal((await op(asha, 'liveAttendance', {mid:'m49', marks:{u4:'present'}})).status, 403);
});
test('feedback survey is required before the certificate, then it is issued automatically', async () => {
  const S = getState(), h = Core.H(S, 'u5');
  assert.equal(h.status('c6', 'u5'), 'completed'); const cert = S.certIssued.find(c => c.userId === 'u5' && c.cmid === 'm47');
  assert.ok(cert.expires > Date.now() + 300 * 864e5, 'valid for a year');
  const pdf = await call('GET', `/cert/${cert.code}.pdf`); assert.equal(pdf.status, 200); assert.equal(pdf.buf.subarray(0, 5).toString(), '%PDF-');
  assert.match((await call('GET', `/cert/${cert.code}`)).text, /Certificate verified/);
  const asha = await login('asha'); const r = await op(asha, 'claimCertificate', {mid:'m47'}); assert.equal(r.status, 400); assert.match(r.json.error, /feedback survey|required activity/);
});
test('recertification: certificates close to expiry re-assign the course', async () => {
  const S = getState(), meera = S.certIssued.find(c => c.id === 'ci_meera');
  assert.ok(meera.archived && meera.renewalStarted); const e = S.enrol.find(x => x.courseId === 'c6' && x.userId === 'u6');
  assert.equal(e.due, meera.expires); assert.equal(e.completedAt, null);
  assert.ok(S.outbox.some(m => m.userId === 'u6' && m.key === 'recert'));
});
test('deadline warnings and overdue notices are generated once', async () => {
  const S = getState(); const before = S.outbox.length;
  const e = S.enrol.find(x => x.courseId === 'c1' && x.userId === 'u8'); e.due = Date.now() + 2 * 864e5; e.remindersSent = [];
  runTick(); const after = S.outbox.length; assert.ok(after > before);
  assert.ok(S.outbox.slice(before).some(m => m.userId === 'u8' && m.key === 'deadline'));
  runTick(); assert.equal(S.outbox.filter(m => m.userId === 'u8' && m.key === 'deadline').length, S.outbox.slice(before).filter(m => m.userId === 'u8' && m.key === 'deadline').length + S.outbox.slice(0, before).filter(m => m.userId === 'u8' && m.key === 'deadline').length, 'no duplicate reminder');
});

/* ---------- Security ---------- */
test('password policy and account lockout', async () => {
  const admin = await login('admin');
  assert.equal((await op(admin, 'newUser', {firstname:'A', lastname:'B', username:'weak.one', email:'w@example.com', password:'abc'})).status, 400);
  for (let i = 0; i < 5; i++) await call('POST', '/api/login', {username:'arjun', password:'wrong'});
  const locked = await call('POST', '/api/login', {username:'arjun', password:'demo'}); assert.equal(locked.status, 401); assert.match(locked.json.error, /locked/);
  assert.equal((await op(admin, 'unlockUser', {id:'u7'})).status, 200);
  await login('arjun');
});
test('two-step sign-in with an authenticator code', async () => {
  const meera = await login('meera');
  const setup = await op(meera, 'mfaSetup', {}); const secret = setup.json.result.secret;
  assert.equal((await op(meera, 'mfaEnable', {code:'000000'})).status, 400);
  assert.equal((await op(meera, 'mfaEnable', {code:Core.totp(secret, Date.now())})).status, 200);
  const step1 = await call('POST', '/api/login', {username:'meera', password:'demo'}); assert.equal(step1.json.mfa, true); assert.ok(!step1.cookie.startsWith('nb_sid=') || step1.cookie === '');
  assert.equal((await call('POST', '/api/login/mfa', {ticket:step1.json.ticket, code:'123456'})).status, 401);
  const ok = await call('POST', '/api/login/mfa', {ticket:step1.json.ticket, code:Core.totp(secret, Date.now())}); assert.equal(ok.status, 200); assert.match(ok.cookie, /^nb_sid=/);
});
test('forgotten password: emailed link sets a new password (no account enumeration)', async () => {
  assert.equal((await call('POST', '/api/forgot', {login:'nobody-here'})).status, 200);
  assert.equal((await call('POST', '/api/forgot', {login:'zoya@nbacademy.example'})).status, 200);
  const mail = getState().outbox.filter(m => m.userId === 'u8' && m.key === 'passwordReset').pop(); assert.ok(mail);
  const token = /id=([\w-]+)/.exec(mail.body)[1];
  assert.equal((await call('GET', '/api/token?t=' + token)).json.valid, true);
  assert.equal((await call('POST', '/api/token-password', {token, password:'short'})).status, 400);
  assert.equal((await call('POST', '/api/token-password', {token, password:'Zoya@Reset2026'})).status, 200);
  assert.equal((await call('POST', '/api/token-password', {token, password:'Zoya@Again2026'})).status, 400, 'link works once');
  await login('zoya', 'Zoya@Reset2026');
});
test('new users must set a password and accept terms before doing anything else', async () => {
  const nisha = await login('nisha');
  assert.equal((await op(nisha, 'enrolMe', {cid:'c1'})).status, 428);
  assert.equal((await op(nisha, 'setOwnPassword', {password:'Nisha@2026'})).status, 200);
  assert.equal((await op(nisha, 'acceptTerms', {})).status, 200);
  assert.equal((await op(nisha, 'touch', {cid:'c6'})).status, 200);
});
test('sessions end after the inactivity timeout', async () => {
  const c = await login('dev');
  _store().db.prepare('UPDATE sessions SET last_seen = ? WHERE token = ?').run(Date.now() - 61 * 60e3, c.split('=')[1]);
  assert.equal((await call('GET', '/api/state', null, c)).json.state, null);
});
test('the audit log is hash-chained and the database refuses to change it', async () => {
  const admin = await login('admin');
  const v = await op(admin, 'verifyAudit', {}); assert.equal(v.json.result.ok, true); assert.ok(v.json.result.count > 5);
  assert.throws(() => _store().db.prepare("UPDATE records SET data = '{}' WHERE coll = 'audit'").run(), /append-only/);
  assert.throws(() => _store().db.prepare("DELETE FROM records WHERE coll = 'audit'").run(), /append-only/);
  const tampered = Core.clone(getState().audit); tampered[2].detail = 'changed'; assert.equal(Core.verifyAudit(tampered).ok, false);
});

/* ---------- Integrations with fake servers ---------- */
test('emails: welcome uses the designed template, every email shares the theme colour, HTML and text are both sent', async () => {
  const a = await login('admin');
  let r = await op(a, 'newUser', {firstname:'Meena', lastname:'Rao', username:'meena.rao', email:'meena@example.com', welcome:true, personas:['learner']});
  assert.equal(r.status, 200, r.text);
  let mail = getState().outbox.filter(m => m.to === 'meena@example.com' && m.key === 'welcome').pop();
  assert.ok(mail.html.includes('Welcome Aboard!') && mail.html.includes('#FB3753') && mail.html.includes('meena.rao') && mail.html.includes('Set Your Password'));
  for (const icon of ['welcome-FB3753', 'user-FB3753', 'clock-FB3753']) assert.ok(mail.html.includes(`/email-assets/${icon}.png`), icon);
  // The icons are served publicly as real PNGs (mail apps load them without signing in)
  for (const icon of ['welcome-FB3753', 'user-FB3753', 'clock-FB3753', 'header-bell-0E6175']) {
    const res = await fetch(`${base}/email-assets/${icon}.png`); assert.equal(res.status, 200, icon); assert.equal(res.headers.get('content-type'), 'image/png');
    const b = Buffer.from(await res.arrayBuffer()); assert.equal(b.subarray(1, 4).toString(), 'PNG'); assert.ok(b.length > 300 && b.length < 20000, `${icon} is ${b.length} bytes`);
  }
  assert.equal((await fetch(`${base}/email-assets/../../etc-FB3753.png`)).status, 404);
  assert.equal((await fetch(`${base}/email-assets/unknown-FB3753.png`)).status, 404);
  assert.ok(mail.html.includes('?go=setpassword&amp;id='), 'the set-password link is in the button');
  assert.match(mail.body, /Username: meena\.rao/, 'plain-text version too');
  // Another email uses the same design and colour, with a button for its link
  const S = getState(), dl = require('../public/core.js').renderEmail(S, 'deadline', {firstname:'Meena', course:'Safety', days:'3 days', due:'Fri', progress:40, link:'https://x.test/?go=course&id=c1'});
  assert.ok(dl.html.includes('background-color:#FB3753') && dl.html.includes('Continue the course') && dl.html.includes('Reminder: Safety is due in 3 days'));
  // Changing the email colour changes every email
  assert.equal((await op(a, 'saveEmailTheme', {color:'#0e6175'})).status, 200);
  assert.equal((await op(a, 'saveEmailTheme', {color:'red'})).status, 400);
  await op(a, 'newUser', {firstname:'Tara', lastname:'S', username:'tara.s', email:'tara.s@example.com', welcome:true, personas:['learner']});
  mail = getState().outbox.filter(m => m.to === 'tara.s@example.com').pop();
  assert.ok(mail.html.includes('#0E6175') && !mail.html.includes('#FB3753'));
  // An administrator can replace a template's HTML, clear it to use the shared design, and restore the default
  assert.equal((await op(a, 'saveTemplate', {key:'welcome', subject:'Welcome to {site}', body:'Hi {firstname}', email:true, inapp:false, html:''})).status, 200);
  assert.ok(!require('../public/core.js').renderEmail(getState(), 'welcome', {firstname:'X', link:'https://x'}).html.includes('Welcome Aboard!'));
  assert.equal((await op(a, 'saveTemplate', {key:'welcome', reset:true})).status, 200);
  assert.ok(require('../public/core.js').renderEmail(getState(), 'welcome', {firstname:'X', link:'https://x'}).html.includes('Welcome Aboard!'));
  await op(a, 'saveEmailTheme', {color:'#FB3753'});
});

test('email is delivered over SMTP', async () => {
  const got = [];
  const smtp = net.createServer(sock => {
    let data = false, buf = ''; sock.write('220 fake ESMTP\r\n');
    sock.on('data', d => { buf += d.toString(); let i; while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (data) { if (line === '.') { data = false; sock.write('250 queued\r\n'); } else got[got.length - 1] += line + '\n'; continue; }
      if (/^EHLO/i.test(line)) sock.write('250-fake\r\n250 AUTH PLAIN LOGIN\r\n'); else if (/^AUTH PLAIN/i.test(line)) sock.write('235 ok\r\n'); else if (/^(MAIL|RCPT)/i.test(line)) sock.write('250 ok\r\n');
      else if (/^DATA/i.test(line)) { data = true; got.push(''); sock.write('354 go\r\n'); } else if (/^QUIT/i.test(line)) { sock.write('221 bye\r\n'); sock.end(); } } });
  });
  await new Promise(r => smtp.listen(0, '127.0.0.1', r)); extras.push(smtp);
  const S = getState(); Object.assign(S.site.email, {enabled:true, host:'127.0.0.1', port:smtp.address().port, secure:false, user:'u', pass:'p', from:'NB Academy <no-reply@nb.test>'});
  S.outbox.forEach(m => { if (m.status === 'not sent') m.status = 'queued'; });
  await deliverMail();
  assert.ok(got.length > 0); assert.match(got[0], /Subject: /); assert.ok(S.outbox.some(m => m.status === 'sent'));
  // Links in emails are full web addresses even when no site address is set
  assert.ok(!S.site.url);
  const sentWithLinks = S.outbox.filter(m => m.status === 'sent' && m.body.includes('?go='));
  assert.ok(sentWithLinks.length > 0 && sentWithLinks.every(m => m.body.includes(base + '/?go=')), 'links are absolute');
  const decoded = got.map(g => [...g.matchAll(/Content-Transfer-Encoding: base64\n\n([A-Za-z0-9+\/=\n]+)/g)].map(x => Buffer.from(x[1].replace(/\s/g, ''), 'base64').toString('utf8')).join('\n')).join('\n');
  assert.ok(decoded.includes(base + '/?go='), 'the delivered message carries the absolute link');
  assert.ok(got.some(g => /multipart\/alternative/.test(g) && /text\/html/.test(g) && /text\/plain/.test(g)), 'HTML and plain text are both sent');
  assert.ok(!/src="\/email-assets\//.test(decoded) && decoded.includes(base + '/email-assets/'), 'icon addresses are absolute when sent');
  S.site.email.enabled = false;
});
test('SMTP settings: spaces are trimmed, app-password groups joined, and Google refusals explained', async () => {
  const seen = [];
  const smtp = net.createServer(sock => {
    let buf = ''; sock.write('220 smtp.gmail.com ESMTP gsmtp\r\n');
    sock.on('data', d => { buf += d.toString(); let i; while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (/^EHLO/i.test(line)) sock.write('250-smtp.gmail.com\r\n250 AUTH LOGIN PLAIN\r\n');
      else if (/^AUTH PLAIN /i.test(line)) { const [, u, pw] = Buffer.from(line.slice(11), 'base64').toString().split('\0'); seen.push([u, pw]);
        sock.write(pw === 'abcdefghijklmnop' && u === 'learning@nobroker.in' ? '235 ok\r\n' : '535 5.7.8 https://support.google.com/mail/?p=BadCredentials 2adb3069b0e04-5bfb7a86383sm1950569e87.44 - gsmtp\r\n'); }
      else if (/^(MAIL|RCPT)/i.test(line)) sock.write('250 ok\r\n'); else if (/^DATA/i.test(line)) sock.write('354 go\r\n'); else if (line === '.') sock.write('250 queued\r\n'); else if (/^QUIT/i.test(line)) { sock.write('221 bye\r\n'); sock.end(); } } });
  });
  await new Promise(r => smtp.listen(0, '127.0.0.1', r)); extras.push(smtp);
  const a = await login('admin'), port = smtp.address().port;
  // Wrong password: the error explains what Google wants
  assert.equal((await op(a, 'saveIntegration', {kind:'email', enabled:false, host:'127.0.0.1', port, secure:false, user:'learning@nobroker.in', pass:'NormalPassword1', from:'NB Academy <learning@nobroker.in>'})).status, 200);
  let t = await call('POST', '/api/admin/test-email', {to:'x@example.com'}, a);
  assert.equal(t.status, 400); assert.match(t.json.error, /app password/);
  assert.match(t.json.error, /Tried username "learning@nobroker.in" with a 15-character password/); assert.doesNotMatch(t.json.error, /NormalPassword1/);
  // App password pasted with spaces and a username with a stray space: cleaned up and accepted
  assert.equal((await op(a, 'saveIntegration', {kind:'email', enabled:false, host:'127.0.0.1', port, secure:false, user:' learning@nobroker.in ', pass:' abcd efgh ijkl mnop ', from:'NB Academy <learning@nobroker.in>'})).status, 200);
  assert.equal(getState().site.email.user, 'learning@nobroker.in'); assert.equal(getState().site.email.pass, 'abcdefghijklmnop');
  t = await call('POST', '/api/admin/test-email', {to:'x@example.com'}, a);
  assert.equal(t.status, 200, t.text); assert.deepEqual(seen[seen.length - 1], ['learning@nobroker.in', 'abcdefghijklmnop']);
  // An ordinary password that happens to contain spaces is kept as typed
  await op(a, 'saveIntegration', {kind:'email', enabled:false, host:'127.0.0.1', port, secure:false, user:'u', pass:'my long pass phrase', from:''});
  assert.equal(getState().site.email.pass, 'my long pass phrase');
});

test('LDAP sign-in creates the account on first use', async () => {
  const ldap = net.createServer(sock => sock.on('data', d => { const ok = d.includes(Buffer.from('dirpass')); sock.write(Buffer.from([0x30, 0x0c, 0x02, 0x01, 0x01, 0x61, 0x07, 0x0a, 0x01, ok ? 0 : 49, 0x04, 0x00, 0x04, 0x00])); }));
  await new Promise(r => ldap.listen(0, '127.0.0.1', r)); extras.push(ldap);
  const admin = await login('admin');
  assert.equal((await op(admin, 'saveIntegration', {kind:'ldap', enabled:true, url:`ldap://127.0.0.1:${ldap.address().port}`, bindDn:'uid={username},ou=people,dc=nb', autoCreate:true, emailDomain:'corp.test'})).status, 200);
  assert.equal((await call('POST', '/api/login', {username:'dir.user', password:'wrong'})).status, 401);
  const ok = await call('POST', '/api/login', {username:'dir.user', password:'dirpass'}); assert.equal(ok.status, 200);
  const u = getState().users.find(x => x.username === 'dir.user'); assert.equal(u.auth, 'ldap'); assert.equal(u.email, 'dir.user@corp.test');
  assert.ok(getState().enrol.some(e => e.userId === u.id && e.courseId === 'c6'), 'new-hire rule assigned the safety course');
  getState().site.ldap.enabled = false;
});
test('single sign-on with OpenID Connect', async () => {
  const {publicKey, privateKey} = crypto.generateKeyPairSync('rsa', {modulusLength:2048});
  const jwk = {...publicKey.export({format:'jwk'}), kid:'k1', alg:'RS256', use:'sig'}; let nonce = '', iss = '';
  const idp = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); const json = o => { res.writeHead(200, {'Content-Type':'application/json'}); res.end(JSON.stringify(o)); };
    if (u.pathname === '/.well-known/openid-configuration') return json({issuer:iss, authorization_endpoint:iss + '/authorize', token_endpoint:iss + '/token', jwks_uri:iss + '/jwks'});
    if (u.pathname === '/jwks') return json({keys:[jwk]});
    if (u.pathname === '/token') { const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url'); const hdr = b64({alg:'RS256', kid:'k1'}), pl = b64({iss, aud:'nb-client', sub:'123', email:'zoya@nbacademy.example', email_verified:true, nonce, exp:Math.floor(Date.now() / 1000) + 300});
      return json({id_token:`${hdr}.${pl}.${crypto.sign('sha256', Buffer.from(`${hdr}.${pl}`), privateKey).toString('base64url')}`, access_token:'x'}); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => idp.listen(0, '127.0.0.1', r)); extras.push(idp); iss = `http://127.0.0.1:${idp.address().port}`;
  Object.assign(getState().site.sso, {enabled:true, issuer:iss, clientId:'nb-client', clientSecret:'s', autoCreate:false, label:'Test SSO'});
  const start = await call('GET', '/auth/sso'); assert.equal(start.status, 302);
  const loc = new URL(start.headers.get('location')); nonce = loc.searchParams.get('nonce'); assert.ok(loc.searchParams.get('code_challenge'));
  const cb = await call('GET', `/auth/sso/callback?code=abc&state=${loc.searchParams.get('state')}`); assert.equal(cb.status, 302); assert.equal(cb.headers.get('location'), '/');
  assert.equal((await state(cb.cookie)).me, 'u8');
  const replay = await call('GET', `/auth/sso/callback?code=abc&state=${loc.searchParams.get('state')}`); assert.match(replay.headers.get('location'), /sso_error/);
  getState().site.sso.enabled = false;
});

/* ---------- Content governance ---------- */
test('versions: publish, restart in-progress learners, roll back', async () => {
  const admin = await login('admin');
  const p = await op(admin, 'publishCourse', {cid:'c3', notes:'Updated Topic 2', mode:'restart'}); assert.equal(p.status, 200); assert.equal(p.json.result.version, 2); assert.ok(p.json.result.restarted >= 1);
  const v = getState().courseVersions.find(x => x.courseId === 'c3' && x.version === 2);
  assert.equal((await op(admin, 'restoreVersion', {id:v.id})).status, 200);
});
test('courses with learner records can only be archived, not deleted', async () => {
  const admin = await login('admin');
  const d = await op(admin, 'deleteCourse', {id:'c2'}); assert.equal(d.status, 400); assert.match(d.json.error, /Archive it instead/);
  assert.equal((await op(admin, 'archiveCourse', {cid:'c2', on:true})).status, 200);
  assert.equal((await op(admin, 'enrolUser', {cid:'c2', userId:'u5', role:'student'})).status, 400, 'archived courses take no new enrolments');
  assert.equal((await op(admin, 'archiveCourse', {cid:'c2', on:false})).status, 200);
  assert.equal((await op(admin, 'deleteCourse', {id:'c5'})).status, 200, 'drafts can be deleted');
});
test('automatic assignment rules apply to new users and cohorts', async () => {
  const admin = await login('admin');
  const r = await op(admin, 'newUser', {firstname:'Ravi', lastname:'K', username:'ravi.k', email:'ravi@example.com', department:'Analytics', company:'NB Retail'}); assert.equal(r.status, 200);
  const S = getState(); const e = S.enrol.find(x => x.userId === r.json.result.id && x.courseId === 'c6');
  assert.ok(e && e.due > Date.now() + 14 * 864e5 && e.source === 'rule'); assert.ok(S.users.find(u => u.id === r.json.result.id).mustChangePassword);
  assert.ok(S.outbox.some(m => m.userId === r.json.result.id && m.key === 'welcome'));
  const rule = await op(admin, 'saveRule', {name:'Analytics get Excel', matchType:'department', matchValue:'Analytics', targetType:'course', targetId:'c1', days:30}); assert.equal(rule.status, 200);
  const run = await op(admin, 'runRule', {id:rule.json.result.id}); assert.ok(run.json.result.assigned >= 1);
});
test('question bank edits flow into quizzes', async () => {
  const admin = await login('admin');
  const b = getState().qbank.find(q => q.id === 'qb2');
  const r = await op(admin, 'saveBankQuestion', {id:'qb2', category:b.category, q:{type:'tf', text:'Never use a lift during a fire evacuation.', mark:1, answer:true}});
  assert.equal(r.status, 200); assert.ok(r.json.result.synced >= 1);
  assert.equal(getState().mods.m45.questions.find(q => q.bankId === 'qb2').text, 'Never use a lift during a fire evacuation.');
});
test('backup and restore round trip, including users', async () => {
  const admin = await login('admin');
  const b = await call('GET', '/api/backup/c1?users=1', null, admin); assert.equal(b.status, 200);
  const backup = JSON.parse(b.text); assert.equal(backup.format, 'nb-academy-course-backup'); assert.ok(backup.users.length >= 5);
  const r = await op(admin, 'restoreCourse', {backup:b.text, catId:'k1', includeUsers:true});
  assert.equal(r.status, 200); assert.equal(r.json.result.shortname, 'DA101-2'); assert.ok(r.json.result.enrolments >= 6);
});
test('CSV upload creates users with department, enrolments and due dates (a company column is ignored)', async () => {
  const admin = await login('admin');
  const csv = 'username,firstname,lastname,email,company,department,course1,role1,group1\nnew.one,New,One,new.one@example.com,NB Retail,Sales,DA101,student,Batch Z\nbad user,Bad,User,nope,,,DA101,student,';
  const r = await op(admin, 'uploadUsers', {csv, defaultPassword:'Pass@2026', dueDays:21});
  assert.equal(r.json.result.created, 1); assert.equal(r.json.result.skipped, 1);
  const S = getState(); const u = S.users.find(x => x.username === 'new.one'); assert.equal(u.department, 'Sales'); assert.ok(!('company' in u));
  const e = S.enrol.find(x => x.userId === u.id && x.courseId === 'c1'); assert.ok(e.due > Date.now() + 20 * 864e5);
  assert.ok(S.groups.some(g => g.name === 'Batch Z' && g.members.includes(u.id)));
  await login('new.one', 'Pass@2026');
});
test('uploads: owner and course members can download, outsiders cannot', async () => {
  const kabir = await login('kabir');
  const up = await call('POST', '/api/upload?name=sheet.txt', Buffer.from('hello workbook'), kabir, {'Content-Type':'text/plain'});
  const fid = up.json.result.id;
  assert.equal((await op(kabir, 'submit', {mid:'m13', text:'see file', files:[fid]})).status, 200);
  assert.equal((await call('GET', `/files/${fid}/sheet.txt`, null, kabir)).text, 'hello workbook');
  assert.equal((await call('GET', `/files/${fid}/sheet.txt`, null, await login('rohan'))).status, 200);
  assert.equal((await call('GET', `/files/${fid}/sheet.txt`, null, await login('dev'))).status, 404);
});
test('messages only between people who share a course or cohort', async () => {
  const dev = await login('dev');
  assert.equal((await op(dev, 'sendMessage', {to:'u8', text:'Hi Zoya'})).status, 200);
  assert.equal((await op(await login('sana'), 'sendMessage', {to:'u4', text:'Hi'})).status, 403);
});
test('a failed operation leaves no partial changes', async () => {
  const before = JSON.stringify(getState().courses);
  const r = await op(await login('admin'), 'restoreCourse', {backup:'{"format":"nb-academy-course-backup","course":{"sections":[]}}', catId:'nope'});
  assert.equal(r.status, 400); assert.equal(JSON.stringify(getState().courses), before);
});
test('data survives a restart', async () => {
  const Store = require('../server/store.js');
  const S2 = new Store(dir).load(), S = getState();
  for (const k of ['users', 'courses', 'submissions', 'audit', 'cohorts', 'accessRequests', 'certIssued']) assert.equal(S2[k].length, S[k].length, k);
  assert.equal(Object.keys(S2.mods).length, Object.keys(S.mods).length); assert.deepEqual(S2.audit.map(a => a.hash), S.audit.map(a => a.hash));
});
test('logging out ends the session', async () => {
  const c = await login('kabir'); await call('POST', '/api/logout', {}, c);
  assert.equal((await call('GET', '/api/state', null, c)).json.state, null);
  assert.equal((await op(c, 'touch', {cid:'c1'})).status, 401);
});

test('personas: users are created with several personas, and only administrators can change them', async () => {
  const a = await login('admin');
  let r = await op(a, 'newUser', {firstname:'Ravi', lastname:'Menon', username:'ravi.p', email:'ravi.p@example.com', password:'Strong@123', forceChange:false, welcome:false,
    personas:['learner', 'trainer', 'teamlead'], memberOf:['co1'], leads:['co2'], trains:['co3'], trainerCourses:['c1']});
  assert.equal(r.status, 200, r.text);
  const id = r.json.result.id, st = r.json.state;
  assert.ok(st.users.find(u => u.id === id).personas.includes('trainer'));
  assert.ok(st.sysroles.some(x => x.userId === id && x.roleId === 'teamlead'));
  assert.ok(st.cohorts.find(c => c.id === 'co2').leads.includes(id) && st.cohorts.find(c => c.id === 'co3').trainers.includes(id) && st.cohorts.find(c => c.id === 'co1').members.includes(id));
  assert.ok(st.enrol.some(e => e.userId === id && e.courseId === 'c1' && e.role === 'trainer'));
  // The administrator gives themselves the Learner persona
  r = await op(a, 'setPersonas', {userId:'u1', personas:['admin', 'learner']}); assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.state.users.find(u => u.id === 'u1').personas, ['learner']);
  assert.equal((await op(a, 'setPersonas', {userId:'u1', personas:['learner']})).status, 400); // cannot drop own admin
  // Removing a persona removes its mappings
  r = await op(a, 'setPersonas', {userId:id, personas:['learner'], memberOf:['co1']}); assert.equal(r.status, 200, r.text);
  assert.ok(!r.json.state.cohorts.find(c => c.id === 'co2').leads.includes(id) && !r.json.state.enrol.some(e => e.userId === id && e.role === 'trainer'));
  const l = await login('kabir'); assert.equal((await op(l, 'setPersonas', {userId:'u5', personas:['admin']})).status, 403);
});

test('built-in site administrators are created at start-up and cannot be removed in the app', async () => {
  const a = await login('admin'); const st = (await call('GET', '/api/state', null, a)).json.state;
  assert.ok(!st.users.some(x => x.email === 'rohit.chakrabarti@nobroker.in' || x.email === 'gaurav.garg@nobroker.in'), 'only geetansh.kumar is built in');
  for (const email of ['geetansh.kumar@nobroker.in']) {
    const u = st.users.find(x => x.email === email); assert.ok(u && u.admin && u.builtinAdmin, email);
    assert.ok(st.outbox.some(m => m.to === email), 'welcome email queued for ' + email);
  }
  const g = st.users.find(x => x.email === 'geetansh.kumar@nobroker.in'); assert.equal(g.username, 'geetansh.kumar');
  assert.equal((await op(a, 'deleteUser', {id:g.id})).status, 400);
  assert.equal((await op(a, 'setPersonas', {userId:g.id, personas:['learner']})).status, 200);
  assert.ok(getState().users.find(u => u.id === g.id).admin, 'the super administrator keeps administrator access');
  assert.equal((await op(a, 'updateProfile', {id:g.id, firstname:'G', lastname:'K', email:'other@example.com'})).status, 400);
  assert.equal((await op(a, 'suspendUser', {id:g.id, on:true})).status, 400);
  assert.equal((await op(a, 'setPersonas', {userId:g.id, personas:['admin', 'learner']})).status, 200);
});

test('new accounts, including built-in administrators, start with the default password and must change it', async () => {
  const a = await login('admin');
  const r = await op(a, 'newUser', {firstname:'Default', lastname:'Pw', username:'default.pw', email:'default.pw@example.com', welcome:false, personas:['learner']});
  assert.equal(r.status, 200, r.text);
  for (const un of ['default.pw', 'geetansh.kumar']) {
    const res = await call('POST', '/api/login', {username:un, password:'Welcome@1'});
    assert.equal(res.status, 200, `${un}: ${res.text}`);
    assert.equal(res.json.state.users.find(u => u.id === res.json.state.me).mustChangePassword, true, un);
    assert.equal((await op(res.cookie, 'sendMessage', {to:'u1', text:'hi'})).status, 428, `${un} must change the password before doing anything`);
  }
});

test('usernames may use capital letters, keep them, and are matched without regard to case', async () => {
  const a = await login('admin');
  let r = await op(a, 'newUser', {firstname:'Rahul', lastname:'Sharma', username:'Rahul.Sharma', email:'rahul.sharma@example.com', welcome:false, personas:['learner']});
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.state.users.find(u => u.id === r.json.result.id).username, 'Rahul.Sharma');
  r = await op(a, 'newUser', {firstname:'R', lastname:'S', username:'rahul.SHARMA', email:'r2@example.com', welcome:false, personas:['learner']});
  assert.equal(r.status, 400); assert.match(r.json.error, /already exists/);
  assert.equal((await op(a, 'newUser', {firstname:'R', lastname:'S', username:'rahul sharma', email:'r3@example.com', welcome:false, personas:['learner']})).status, 400);
  for (const typed of ['Rahul.Sharma', 'rahul.sharma', 'RAHUL.SHARMA']) assert.equal((await call('POST', '/api/login', {username:typed, password:'Welcome@1'})).status, 200, typed);
});

test('only the super administrator can remove, suspend or delete other administrators', async () => {
  const a = await login('admin');
  let r = await op(a, 'newUser', {firstname:'Second', lastname:'Admin', username:'admin2', email:'admin2@example.com', welcome:false, personas:['admin'], admin:true});
  assert.equal(r.status, 200, r.text); const id2 = r.json.result.id;
  assert.equal((await op(a, 'removeAdmin', {id:id2})).status, 403);
  assert.equal((await op(a, 'deleteUser', {id:id2})).status, 403);
  assert.equal((await op(a, 'suspendUser', {id:id2, on:true})).status, 403);
  assert.equal((await op(a, 'setPersonas', {userId:id2, personas:['learner']})).status, 403);
  // The super administrator signs in, sets a password and removes the other administrators' access
  const g = (await call('POST', '/api/login', {username:'geetansh.kumar', password:'Welcome@1'})).cookie;
  assert.equal((await op(g, 'setOwnPassword', {password:'Super@2026x'})).status, 200);
  r = await op(g, 'removeAdmin', {id:id2}); assert.equal(r.status, 200, r.text);
  const u2 = r.json.state.users.find(u => u.id === id2); assert.equal(u2.admin, false); assert.deepEqual(u2.personas, ['learner']);
  assert.ok(r.json.state.audit.some(x => x.action === 'Administrator access removed' && x.target === 'admin2'));
  assert.equal((await op(g, 'removeAdmin', {id:'u1'})).status, 200);
  assert.equal((await op(a, 'deleteUser', {id:id2})).status, 403, 'a former admin cannot manage users any more');
  assert.equal((await op(g, 'deleteUser', {id:id2})).status, 200);
  const me = (await call('GET', '/api/state', null, g)).json.state.users.find(u => u.username === 'geetansh.kumar');
  assert.equal((await op(g, 'removeAdmin', {id:me.id})).status, 400, 'cannot remove own access');
  // give the demo admin its access back for the remaining tests
  assert.equal((await op(g, 'setPersonas', {userId:'u1', personas:['admin']})).status, 200);
});

test('the super administrator holds every persona and can be assigned training', async () => {
  const g = (await call('POST', '/api/login', {username:'geetansh.kumar', password:'Super@2026x'})).cookie; assert.ok(g);
  let st = (await call('GET', '/api/state', null, g)).json.state;
  const me = st.users.find(u => u.id === st.me), H = require('../public/core.js').H(getState(), me.id);
  assert.deepEqual(H.personas(), ['learner', 'trainer', 'teamlead', 'moderator', 'hrbp', 'admin']);
  assert.ok(H.isTrainer() && H.isTeamLead() && H.learnerPersona());
  assert.equal(H.cohortsLed().length, getState().cohorts.length, 'sees every cohort as team lead');
  // unticking personas does not take them away
  assert.equal((await op(g, 'setPersonas', {userId:me.id, personas:['admin']})).status, 200);
  assert.deepEqual(require('../public/core.js').H(getState(), me.id).personas(), ['learner', 'trainer', 'teamlead', 'moderator', 'hrbp', 'admin']);
  // can be assigned a course like any learner
  const a = await login('admin');
  const r = await op(a, 'assign', {kind:'course', id:'c1', users:[me.id], due:Date.now() + 7 * 864e5, mandatory:true});
  assert.equal(r.status, 200, r.text);
  assert.ok(getState().enrol.some(e => e.courseId === 'c1' && e.userId === me.id && e.role === 'student'));
});

test('course group chats: trainers and admins create them; only members (and course managers) see them', async () => {
  const rohan = await login('rohan'), asha = await login('asha'), dev = await login('dev'), a = await login('admin');
  assert.equal((await op(asha, 'createChat', {cid:'c1', name:'Learners only'})).status, 403, 'learners cannot create chats');
  assert.equal((await op(rohan, 'createChat', {cid:'c2', name:'Not my course'})).status, 403, 'trainers only in their own courses');
  let r = await op(rohan, 'createChat', {cid:'c1', name:'DA101 everyone', mode:'course'}); assert.equal(r.status, 200, r.text);
  const everyone = r.json.result.id;
  const chat = r.json.state.chats.find(c => c.id === everyone);
  for (const id of ['u2', 'u4', 'u5']) assert.ok(chat.memberIds.includes(id));
  r = await op(asha, 'sendChatMessage', {id:everyone, text:'Hello team'}); assert.equal(r.status, 200, r.text);
  let st = (await call('GET', '/api/state', null, rohan)).json.state;
  assert.ok(st.chatMessages.some(m => m.chatId === everyone && m.text === 'Hello team'));
  st = (await call('GET', '/api/state', null, dev)).json.state;
  assert.ok(!st.chats.some(c => c.id === everyone) && !st.chatMessages.some(m => m.chatId === everyone), 'not in the course, cannot see it');
  assert.equal((await op(dev, 'sendChatMessage', {id:everyone, text:'hi'})).status, 403);
  // A smaller chat with chosen people
  r = await op(rohan, 'createChat', {cid:'c1', name:'Asha and Rohan', mode:'custom', members:['u4']}); assert.equal(r.status, 200, r.text);
  const small = r.json.result.id;
  st = (await call('GET', '/api/state', null, await login('kabir'))).json.state;
  assert.ok(!st.chats.some(c => c.id === small), 'kabir is not in the small chat');
  st = (await call('GET', '/api/state', null, a)).json.state;
  assert.ok(st.chats.some(c => c.id === small), 'admins can see every chat to moderate');
  assert.equal((await op(asha, 'updateChat', {id:small, name:'x', mode:'course'})).status, 403);
  assert.equal((await op(asha, 'deleteChat', {id:small})).status, 403);
  assert.equal((await op(rohan, 'deleteChat', {id:small})).status, 200);
  // Created together with a course, and removed with it
  r = await op(a, 'newCourse', {fullname:'Chat course', shortname:'CHAT1', catId:getState().categories[0].id, sections:1, groupChat:'on'});
  assert.equal(r.status, 200, r.text); const cid = r.json.result.id;
  assert.ok(r.json.state.chats.some(c => c.courseId === cid && c.mode === 'course'));
  r = await op(a, 'deleteCourse', {id:cid}); assert.equal(r.status, 200, r.text);
  assert.ok(!r.json.state.chats.some(c => c.courseId === cid));
});

test('teams: users get a team from the list, company is no longer asked for, and admins can edit the list', async () => {
  const a = await login('admin');
  let r = await op(a, 'newUser', {firstname:'Neha', lastname:'G', username:'neha.g', email:'neha.g@example.com', welcome:false, personas:['learner'], team:'legal sales'});
  assert.equal(r.status, 200, r.text); assert.equal(r.json.state.users.find(u => u.id === r.json.result.id).department, 'Legal Sales');
  const id = r.json.result.id;
  r = await op(a, 'newUser', {firstname:'X', lastname:'Y', username:'x.y', email:'x.y@example.com', welcome:false, personas:['learner'], team:'Marketing'});
  assert.equal(r.status, 400); assert.match(r.json.error, /not one of the teams/);
  assert.equal((await op(a, 'newUser', {firstname:'No', lastname:'Team', username:'no.team', email:'no.team@example.com', welcome:false, personas:['learner']})).status, 200, 'team is optional');
  r = await op(a, 'updateProfile', {id, firstname:'Neha', lastname:'G', email:'neha.g@example.com', team:'Hood'}); assert.equal(r.status, 200, r.text);
  assert.equal(getState().users.find(u => u.id === id).department, 'Hood');
  assert.deepEqual(getState().site.teams.slice(0, 3), ['Legal Servicing', 'Legal Sales', 'Seller Prepaid Legal']); assert.equal(require('../public/core.js').TEAMS.length, 24); assert.ok(['Training Team', 'Human Resources'].every(t => getState().site.teams.includes(t))); assert.ok(require('../public/core.js').TEAMS.every(t => getState().site.teams.includes(t)));
  assert.deepEqual(require('../public/core.js').emptyState().site.teams, require('../public/core.js').TEAMS, 'a real (non-demo) site starts with exactly the standard teams');
  // CSV upload checks the team column
  const csv = 'username,firstname,lastname,email,team\nt.one,T,One,t.one@example.com,PnM Sales\nt.two,T,Two,t.two@example.com,Unknown Team';
  r = await op(a, 'uploadUsers', {csv, updateExisting:false}); assert.equal(r.status, 200, r.text);
  assert.equal(getState().users.find(u => u.username === 't.one').department, 'PnM Sales'); assert.ok(!getState().users.some(u => u.username === 't.two'));
  // Admins can change the list; others cannot
  assert.equal((await op(await login('rohan'), 'saveTeams', {teams:'A\nB'})).status, 403);
  assert.equal((await op(a, 'saveTeams', {teams:[...getState().site.teams, 'Customer Success'].join('\n')})).status, 200);
  assert.equal((await op(a, 'updateProfile', {id, firstname:'Neha', lastname:'G', email:'neha.g@example.com', team:'Customer Success'})).status, 200);
});

test('standard teams added later join a saved list, but not ones an administrator removed', async () => {
  const Store = require('../server/store.js'), Core = require('../public/core.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nbacademy-teams-')); let st = new Store(d), S = Core.emptyState();
  S.site.teams = Core.TEAMS.filter(t => t !== 'Training Team' && t !== 'Human Resources'); S.site.teamsRemoved = ['Hood']; S.site.teams = S.site.teams.filter(t => t !== 'Hood');
  st.save(S); st = new Store(d); const L = st.load();
  assert.ok(L.site.teams.includes('Training Team') && L.site.teams.includes('Human Resources'), 'new standard teams are added');
  assert.ok(!L.site.teams.includes('Hood'), 'a removed team stays removed');
});

test('every page the interface links to exists (catches a screen going missing, like the quiz attempt did)', () => {
  const dir = path.join(__dirname, '..', 'public', 'js'), src = fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const defined = new Set([...src.matchAll(/VIEWS\.(\w+)\s*=/g)].map(m => m[1]));
  const linked = new Set([...src.matchAll(/\bgo\('(\w+)'/g), ...src.matchAll(/data-go="(\w+)"/g)].map(m => m[1]));
  const missing = [...linked].filter(v => !defined.has(v));
  assert.deepEqual(missing, [], `pages linked but not defined: ${missing.join(', ')}`);
  for (const fn of ['submitAttempt', 'tick', 'qnavButtons', 'backLink', 'pushNav']) assert.match(src, new RegExp(`function ${fn}\\(`), `${fn} is defined`);
});

test('large uploads are streamed to disk and the interface shows upload progress', async () => {
  const a = await login('admin');
  const big = Buffer.alloc(30 * 1024 * 1024, 65); // 30 MB, above the old 25 MB limit
  const r = await call('POST', '/api/upload?name=handbook.pdf', big, a, {'Content-Type':'application/pdf'});
  assert.equal(r.status, 200, r.text); assert.equal(r.json.result.size, big.length);
  const dir = path.join(__dirname, '..', 'public', 'js'), src = fs.readdirSync(dir).map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  assert.match(src, /x\.upload\.onprogress/, 'uploads report progress'); assert.match(src, /className = ['"]upbar['"]/, 'a progress bar is shown'); assert.match(src, /Waiting for upload/, 'saving waits for the upload');
});

test('forms keep the clicked button (e.g. "Save and add another") and hide fields for other question types', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  const act = read('js/actions.js'), i = act.indexOf('function submitForm'), body = act.slice(i, act.indexOf('\n}\n', i));
  assert.ok(body.indexOf('new FormData(f, submitter') < body.indexOf('.disabled = true'), 'form values are read before buttons are disabled');
  assert.match(act, /name="next" value="1">Save and add another/);
  assert.match(read('app.html'), /\[data-for\]\[hidden\]\{display:none!important\}/);
});

test('quiz questions: duplicates go below the original, questions can be reordered, and incomplete ones are refused', async () => {
  const a = await login('admin'), mid = Object.values(getState().mods).find(m => m.type === 'quiz' && m.courseId === 'c1').id;
  const ids = () => getState().mods[mid].questions.map(q => q.id);
  const first = ids()[0];
  let r = await op(a, 'saveQuestion', {mid, q:{type:'tf', text:'Copy of the first', mark:1, answer:true}, after:first}); assert.equal(r.status, 200, r.text);
  assert.equal(ids()[1], r.json.result.id, 'the duplicate sits right below');
  const dup = r.json.result.id;
  assert.equal((await op(a, 'moveQuestion', {mid, qid:dup, dir:-1})).status, 200); assert.equal(ids()[0], dup);
  assert.equal((await op(a, 'moveQuestion', {mid, qid:dup, to:99})).status, 200); assert.equal(ids()[ids().length - 1], dup);
  assert.equal((await op(await login('asha'), 'moveQuestion', {mid, qid:dup, dir:1})).status, 403, 'learners cannot reorder');
  assert.equal((await op(a, 'saveQuestion', {mid, q:{type:'mc', text:'No correct answer', options:[{text:'A'}, {text:'B'}]}})).status, 400);
  assert.equal((await op(a, 'deleteQuestion', {mid, qid:dup})).status, 200);
});

test('people who can edit a course are not held back by learner locks, even when enrolled as a learner', async () => {
  const S = getState(), Core = require('../public/core.js');
  // The admin is enrolled as a learner in the step-by-step safety course
  if (!S.enrol.some(e => e.courseId === 'c6' && e.userId === 'u1')) S.enrol.push({id:'e-admin-c6', courseId:'c6', userId:'u1', role:'student', time:Date.now()});
  const final = Object.values(S.mods).find(m => m.courseId === 'c6' && m.type === 'quiz' && !m.pretest);
  assert.ok(Core.H(S, 'u1').isLearner('c6'));
  assert.equal(Core.H(S, 'u1').modLock(final), null, 'no step-by-step lock for an editor');
  assert.ok(Core.H(S, 'u12').modLock(final), 'a real learner is still locked');
  const a = await login('admin');
  const r = await op(a, 'startQuiz', {mid:final.id}); assert.equal(r.status, 200, r.text);
  S.enrol = S.enrol.filter(e => e.id !== 'e-admin-c6');
});

test('user uploads accept friendly headers (as typed in Excel) and role names', () => {
  const Core = require('../public/core.js'), S = getState();
  const v = Core.validateUserRows(S, 'Username,First Name,Last Name,Email Address,Team,Course 1,Role 1\nfriendly.one,Friendly,One,friendly.one@example.com,Legal Sales,DA101,Trainer');
  assert.deepEqual(v.errors, []); assert.equal(v.rows.length, 1); assert.deepEqual(v.rows[0].errors, []);
  assert.equal(v.rows[0].fullname, 'Friendly One', 'older files with first and last name columns are joined'); assert.equal(v.rows[0].department, 'Legal Sales'); assert.equal(v.rows[0].enrols[0].role, 'trainer');
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'actions-ext.js'), 'utf8');
  assert.match(src, /xlsxTemplate:/); assert.match(src, /async function readXlsx/);
});

test('Company is gone: not stored, not shown, not used by rules; old values and the "Training" team are cleaned up', async () => {
  const a = await login('admin');
  let r = await op(a, 'newUser', {firstname:'Co', lastname:'Free', username:'co.free', email:'co.free@example.com', welcome:false, personas:['learner'], company:'NB Retail'});
  assert.equal(r.status, 200, r.text); assert.ok(!('company' in getState().users.find(u => u.id === r.json.result.id)));
  assert.ok(r.json.state.users.every(u => !('company' in u)), 'the user list sent to the browser has no company');
  r = await op(a, 'updateProfile', {id:r.json.result.id, firstname:'Co', lastname:'Free', email:'co.free@example.com', company:'X'}); assert.equal(r.status, 200, r.text);
  assert.ok(!('company' in getState().users.find(u => u.username === 'co.free')));
  assert.equal((await op(a, 'saveRule', {name:'By company', matchType:'company', matchValue:'NB Retail', targetType:'course', targetId:'c1', days:30})).status, 400);
  // Clean-up of data saved by older versions
  const S = {site:{teams:['Legal Sales', 'Training', 'Training Team', 'Hood']},
    users:[{id:'x1', company:'NB Retail', department:'Training'}, {id:'x2', company:'', department:' training '}, {id:'x3', department:'Hood'}],
    cohorts:[{id:'k1', name:'T', company:'NB', department:'Training'}],
    rules:[{id:'r1', name:'Old', match:{type:'company', value:'NB'}}, {id:'r2', name:'Trainers', match:{type:'department', value:'Training'}}]};
  const changes = Core.tidyData(S);
  assert.ok(changes.length >= 4, changes.join('\n'));
  assert.ok([...S.users, ...S.cohorts].every(x => !('company' in x)));
  assert.deepEqual(S.users.map(u => u.department), ['Training Team', 'Training Team', 'Hood']); assert.equal(S.cohorts[0].department, 'Training Team');
  assert.deepEqual(S.rules.map(r => [r.id, r.match.value]), [['r2', 'Training Team']]);
  assert.deepEqual(S.site.teams, ['Legal Sales', 'Training Team', 'Hood']);
  assert.deepEqual(Core.tidyData(S), [], 'running it again changes nothing');
  assert.ok(getState().users.every(u => !('company' in u)) && getState().cohorts.every(c => !('company' in c)), 'start-up cleaned the demo data too');
});

test('videos resume where the learner stopped (also once watched); switching tabs pauses and offers to resume', async () => {
  const c = await login('asha');
  let r = await op(c, 'saveProgress', {mid:'m42', position:175, duration:180}); assert.equal(r.status, 200, r.text); assert.equal(r.json.result.completed, true);
  r = await op(c, 'saveProgress', {mid:'m42', position:40, duration:180}); assert.equal(r.status, 200);
  const x = (await state(c)).resume['u4:m42']; assert.equal(x.position, 40, 'the latest position is kept, so a rewatch resumes there'); assert.ok(x.completed, 'and the video stays completed');
  // The page pauses the video when the tab is hidden, saves on the way out, offers "Resume from", and reopens the same page after a reload
  const page = ['base', 'views-activities', 'actions-ext', 'boot'].map(f => fs.readFileSync(path.join(__dirname, '../public/js', f + '.js'), 'utf8')).join('\n');
  for (const s of ["addEventListener('visibilitychange'", "addEventListener('pagehide'", 'vResume:', 'vRestart:', 'keepalive:!!opts.keepalive', 'Resume from', 'navTarget(st)']) assert.ok(page.includes(s), s);
});
test('live sessions: invite by email (accounts only), emails from the site address, changes and cancellations', async () => {
  const a = await login('admin'); let S0 = getState();
  const c1 = S0.courses.find(c => c.id === 'c1'), sid = c1.sections[1].id, inC1 = new Set(S0.enrol.filter(e => e.courseId === 'c1').map(e => e.userId));
  const asha = S0.users.find(u => u.username === 'asha'), outsider = S0.users.find(u => !u.admin && !inC1.has(u.id) && !u.suspended && u.email);
  assert.ok(inC1.has(asha.id) && outsider, 'demo data: asha is in DA101 and someone is not');
  const base = {cid:'c1', sid, type:'live', name:'Pivot tables live', intro:'', visible:true};
  const fields = (extra = {}) => ({mode:'room', start:Date.now() + 2 * 864e5, duration:45, capacity:0, location:'', link:'', recordingUrl:'', ...extra});
  let r = await op(a, 'saveMod', {...base, fields:fields({invites:`${asha.email}, nobody@nowhere.example`})});
  assert.equal(r.status, 400); assert.match(r.json.error, /No NB Academy account uses this email: nobody@nowhere\.example/);
  assert.ok(!Object.values(getState().mods).some(m => m.name === 'Pivot tables live'), 'nothing is saved when an email is unknown');
  const outbox0 = getState().outbox.length;
  r = await op(a, 'saveMod', {...base, fields:fields({invites:`${asha.email.toUpperCase()}\n${outsider.email}`})}); assert.equal(r.status, 200, r.text);
  const mid = r.json.result.id; let S1 = getState(), m = S1.mods[mid]; const start0 = m.start;
  assert.equal(m.mode, 'room'); assert.match(m.room, /^nbacademy-[a-z0-9]+$/i); assert.deepEqual(m.invitees.sort(), [asha.id, outsider.id].sort());
  assert.ok(S1.enrol.some(e => e.courseId === 'c1' && e.userId === outsider.id && e.role === 'student' && e.source === 'live invite'), 'an invitee outside the course is enrolled as a learner');
  const invites = S1.outbox.slice(outbox0).filter(x => x.key === 'liveInvite');
  assert.deepEqual(invites.map(x => x.to).sort(), [asha.email, outsider.email].sort());
  assert.match(invites[0].subject, /^Invitation: Pivot tables live on /); assert.match(invites[0].body, /Online, in NB Academy/); assert.match(invites[0].body, /\?go=mod&id=/); assert.match(invites[0].html, /Open the session/);
  assert.equal(S1.liveSignups.filter(x => x.cmid === mid && x.invited && x.status === 'registered').length, 2, 'invited learners hold a place');
  // Learners see that they are invited, but not who else is, nor the room name; trainers see the list
  const cl = await login('asha'), lm = (await state(cl)).mods[mid];
  assert.equal(lm.invitedMe, true); assert.equal(lm.inviteEmails, undefined); assert.equal(lm.invitees, undefined); assert.equal(lm.room, undefined);
  assert.deepEqual(r.json.state.mods[mid].inviteEmails.sort(), [asha.email, outsider.email].sort());
  // Saving again without changes sends nothing; a new time emails an update; removing someone tells them
  let n = getState().outbox.length;
  r = await op(a, 'saveMod', {...base, mid, fields:{...fields({invites:[asha.email, outsider.email].join(',')}), start:start0}}); assert.equal(r.status, 200, r.text); assert.equal(getState().outbox.length, n);
  r = await op(a, 'saveMod', {...base, mid, fields:fields({start:start0 + 3600e3, invites:[asha.email, outsider.email].join(',')})}); assert.equal(r.status, 200);
  assert.deepEqual(getState().outbox.slice(n).filter(x => x.key === 'liveUpdated').map(x => x.to).sort(), [asha.email, outsider.email].sort());
  n = getState().outbox.length;
  r = await op(a, 'saveMod', {...base, mid, fields:fields({start:start0 + 3600e3, invites:asha.email})}); assert.equal(r.status, 200);
  const gone = getState().outbox.slice(n); assert.equal(gone.length, 1, JSON.stringify(gone.map(x => [x.key, x.to, x.subject]))); assert.equal(gone[0].key, 'liveCancelled'); assert.equal(gone[0].to, outsider.email); assert.match(gone[0].body, /no longer invited/);
  assert.ok(!getState().liveSignups.some(x => x.cmid === mid && x.userId === outsider.id && !x.archived));
  // Deleting the session tells everyone still invited
  n = getState().outbox.length; r = await op(a, 'deleteMod', {id:mid}); assert.equal(r.status, 200);
  assert.deepEqual(getState().outbox.slice(n).map(x => [x.key, x.to]), [['liveCancelled', asha.email]]);
});
test('live sessions in NB Academy: signed meeting link, join window, moderators, attendance, settings kept private', async () => {
  const a = await login('admin'), S0 = getState(), sid = S0.courses.find(c => c.id === 'c1').sections[1].id;
  const asha = S0.users.find(u => u.username === 'asha');
  const save = (extra, mid) => op(a, 'saveMod', {cid:'c1', sid, type:'live', name:'Room test', intro:'', visible:true, ...(mid ? {mid} : {}), fields:{mode:'room', duration:60, capacity:0, location:'', link:'', recordingUrl:'', invites:asha.email, ...extra}});
  let r = await save({start:Date.now() + 5 * 6e4}); assert.equal(r.status, 200, r.text); const mid = r.json.result.id;
  const cl = await login('asha');
  r = await call('POST', '/api/live/join', {mid}, cl); assert.equal(r.status, 503, 'not set up yet'); assert.match(r.json.error, /meeting server/);
  assert.equal((await op(a, 'saveIntegration', {kind:'meetings', server:'http://meet.example.com', secret:'x'})).status, 400, 'https only');
  r = await op(a, 'saveIntegration', {kind:'meetings', server:'https://meet.example.com/', appId:'nbacademy', secret:'s3cret-value'}); assert.equal(r.status, 200, r.text);
  assert.equal(r.json.state.site.meetings.secret, '', 'the secret never goes to the browser'); assert.equal(r.json.state.site.meetings.secretSet, true);
  assert.deepEqual((await state(cl)).site.meetings, {ready:true}, 'learners only learn that meetings are ready');
  assert.match((await call('GET', '/', null, cl)).headers.get('content-security-policy'), /frame-src 'self' blob: https:\/\/meet\.example\.com/);
  assert.equal((await op(cl, 'liveJoin', {mid})).status, 400, 'joining only goes through /api/live/join');
  r = await call('POST', '/api/live/join', {mid}, cl); assert.equal(r.status, 200, r.text);
  const u = new URL(r.json.url), room = getState().mods[mid].room; assert.equal(u.origin + u.pathname, `https://meet.example.com/${room}`);
  const [hd, pl, sg] = u.searchParams.get('jwt').split('.'), crypto = require('node:crypto');
  assert.equal(sg, crypto.createHmac('sha256', 's3cret-value').update(hd + '.' + pl).digest('base64url'), 'signed with the shared secret');
  const claims = JSON.parse(Buffer.from(pl, 'base64url').toString());
  assert.equal(claims.iss, 'nbacademy'); assert.equal(claims.aud, 'jitsi'); assert.equal(claims.room, room); assert.equal(claims.moderator, false);
  assert.equal(claims.context.user.email, asha.email); assert.ok(claims.exp * 1000 > getState().mods[mid].start + 3600e3);
  const x = getState().liveSignups.find(y => y.cmid === mid && y.userId === asha.id); assert.equal(x.status, 'present'); assert.ok(x.joinedAt);
  r = await call('POST', '/api/live/join', {mid}, a); assert.equal(r.status, 200, r.text);
  assert.equal(JSON.parse(Buffer.from(new URL(r.json.url).searchParams.get('jwt').split('.')[1], 'base64url')).moderator, true, 'admins and trainers moderate');
  // Too early, and someone outside the course
  await save({start:Date.now() + 3 * 864e5}, mid);
  r = await call('POST', '/api/live/join', {mid}, cl); assert.equal(r.status, 400); assert.match(r.json.error, /opens 15 minutes before/);
  const inC1 = new Set(getState().enrol.filter(e => e.courseId === 'c1').map(e => e.userId)), other = getState().users.find(u => !u.admin && !inC1.has(u.id) && !u.suspended && u.username && u.username !== 'nisha');
  if (other) { r = await call('POST', '/api/live/join', {mid}, await login(other.username)); assert.ok([403, 404].includes(r.status), `outsider: ${r.status}`); }
  assert.equal((await op(a, 'saveIntegration', {kind:'meetings', server:'', appId:'nbacademy'})).status, 200, 'meetings can be switched off');
  await op(a, 'deleteMod', {id:mid});
});
test('quiz questions upload in bulk (Sno | Question Text | A–F | Correct Answer): all or nothing, add or replace', async () => {
  const a = await login('admin'), S0 = getState(), quiz = Object.values(S0.mods).find(m => m.type === 'quiz' && m.courseId === 'c1'), before = quiz.questions.length;
  const head = ['Sno', 'Question Text', 'A', 'B', 'C', 'D', 'E', 'F', 'Correct Answer'];
  const rows = [head,
    [1, 'What does legal on property mean?', 'Physical inspection', 'Verification of property documents', 'Interior design', 'Home loan', '', '', 'B'],
    [2, 'Legal services available in how many major cities?', 4, 5, 6, 8, '', '', 'C'],
    [3, 'Which is NOT listed?', 'Bengaluru', 'Pune', 'Kolkata', 'Mumbai', 'Delhi', 'Chennai', 'f'],
    ['', '', '', '', '', '', '', '', '']];
  let r = await op(a, 'importQuestions', {mid:quiz.id, rows}); assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.result, {added:3, replaced:0, total:before + 3});
  const qs = getState().mods[quiz.id].questions.slice(-3);
  assert.deepEqual(qs.map(q => [q.type, q.mark, q.options.length, q.options.find(o => o.correct).text]), [['mc', 1, 4, 'Verification of property documents'], ['mc', 1, 4, '6'], ['mc', 1, 6, 'Chennai']]);
  assert.equal(new Set(getState().mods[quiz.id].questions.map(q => q.id)).size, before + 3, 'every question gets its own id');
  // One bad row: nothing is added, and the message names the rows
  r = await op(a, 'importQuestions', {mid:quiz.id, rows:[head, rows[1], [2, 'Broken', 'x', 'y', '', '', '', '', 'D'], [3, 'All right', 'x', 'y', '', '', '', '', 'A,B']]});
  assert.equal(r.status, 400); assert.match(r.json.error, /row 3: Correct Answer "D" points to an empty option/); assert.match(r.json.error, /row 4: Every option is marked correct/);
  assert.equal(getState().mods[quiz.id].questions.length, before + 3);
  assert.equal((await op(a, 'importQuestions', {mid:quiz.id, rows:[['Name', 'Email'], ['x', 'y']]})).status, 400, 'a file without the right header is refused');
  // Replace, and a learner cannot upload
  r = await op(a, 'importQuestions', {mid:quiz.id, rows:[head, rows[1]], replace:true}); assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.result, {added:1, replaced:before + 3, total:1});
  assert.equal((await op(await login('asha'), 'importQuestions', {mid:quiz.id, rows})).status, 403);
  // The answer may also be the option's text, and CSV works through the same reader
  const csv = Core.csvGrid('Question Text,A,B,Correct Answer\n"Pick, carefully",Yes,No,No\n');
  assert.deepEqual(Core.parseQuestionRows(csv).questions[0].options, [{text:'Yes', correct:false}, {text:'No', correct:true}]);
});
test('Live sessions tab: admins schedule for any registered users, invitations by email, join, attendance, reminders, cancel', async () => {
  const a = await login('admin'), S0 = getState(), by = n => S0.users.find(u => u.username === n);
  const asha = by('asha'), kabir = by('kabir'), vikram = by('vikram');
  const inNoCourse = S0.users.find(u => !u.suspended && !u.admin && !S0.enrol.some(e => e.userId === u.id));
  const people = [asha.id, kabir.id, vikram.id, ...(inNoCourse ? [inNoCourse.id] : [])];
  const base = {name:'Legal process walkthrough', description:'Bring your questions.', duration:45, mode:'room', link:'', location:''};
  assert.equal((await op(await login('rohan'), 'saveSession', {...base, start:Date.now() + 864e5, invitees:[asha.id]})).status, 403, 'only administrators schedule');
  assert.equal((await op(a, 'saveSession', {...base, start:Date.now() + 864e5, invitees:[]})).status, 400, 'someone must be invited');
  assert.equal((await op(a, 'saveSession', {...base, mode:'vilt', start:Date.now() + 864e5, invitees:[asha.id]})).status, 400, 'an outside link is needed for that mode');
  let n = getState().outbox.length;
  let r = await op(a, 'saveSession', {...base, start:Date.now() + 2 * 864e5, invitees:people}); assert.equal(r.status, 200, r.text);
  const sid = r.json.result.id; assert.equal(r.json.result.invited, people.length);
  const inv = getState().outbox.slice(n); assert.deepEqual(inv.map(x => x.key), people.map(() => 'sessionInvite'));
  assert.match(inv[0].subject, /^Invitation: Legal process walkthrough on /); assert.match(inv[0].body, /\?go=session&id=/); assert.match(inv[0].body, /Bring your questions/); assert.doesNotMatch(inv[0].body, /Course:/);
  assert.ok(r.json.state.sessions.some(s => s.id === sid && s.invitees.length === people.length), 'admins see who is invited');
  // Invitees see their session (not the list); others see nothing
  const ca = await login('asha'), mine = (await state(ca)).sessions;
  assert.equal(mine.length, 1); assert.equal(mine[0].invitedCount, people.length); assert.equal(mine[0].invitees, undefined); assert.equal(mine[0].room, undefined);
  assert.deepEqual((await state(await login('priya'))).sessions, []);
  // Change the time: everyone gets an update; remove someone: they get a cancellation
  n = getState().outbox.length; const s = getState().sessions.find(x => x.id === sid);
  r = await op(a, 'saveSession', {...base, id:sid, start:s.start + 3600e3, invitees:people}); assert.equal(r.status, 200, r.text);
  assert.deepEqual(getState().outbox.slice(n).map(x => x.key), people.map(() => 'sessionUpdated'));
  n = getState().outbox.length; r = await op(a, 'saveSession', {...base, id:sid, start:s.start, invitees:people.filter(id => id !== kabir.id)});
  assert.deepEqual(getState().outbox.slice(n).map(x => [x.key, x.userId]), [['sessionCancelled', kabir.id]]);
  // Reminder the day before, once
  r = await op(a, 'saveSession', {...base, id:sid, start:Date.now() + 20 * 3600e3, invitees:[asha.id, vikram.id]}); assert.equal(r.status, 200);
  n = getState().outbox.length; runTick(); runTick();
  assert.deepEqual(getState().outbox.slice(n).filter(x => x.key === 'sessionReminder').map(x => x.userId).sort(), [asha.id, vikram.id].sort());
  // Join: needs the meeting server, then opens 15 minutes before; attendance is recorded
  await op(a, 'saveIntegration', {kind:'meetings', server:'https://meet.example.com', appId:'nbacademy', secret:'k-123'});
  r = await call('POST', '/api/live/join', {sid}, ca); assert.equal(r.status, 400); assert.match(r.json.error, /opens 15 minutes before/);
  await op(a, 'saveSession', {...base, id:sid, start:Date.now() + 5 * 6e4, invitees:[asha.id, vikram.id]});
  r = await call('POST', '/api/live/join', {sid}, ca); assert.equal(r.status, 200, r.text);
  assert.match(r.json.url, new RegExp(`^https://meet\\.example\\.com/${getState().sessions.find(x => x.id === sid).room}\\?jwt=`));
  assert.equal(getState().sessions.find(x => x.id === sid).attendance[asha.id].status, 'present');
  assert.equal((await call('POST', '/api/live/join', {sid}, await login('kabir'))).status, 403, 'removed people cannot join');
  assert.equal((await op(ca, 'sessionJoin', {id:sid})).status, 400, 'joining only goes through /api/live/join');
  r = await op(a, 'sessionAttendance', {id:sid, marks:{[vikram.id]:'absent', [kabir.id]:'present'}}); assert.equal(r.status, 200);
  const att = getState().sessions.find(x => x.id === sid).attendance; assert.equal(att[vikram.id].status, 'absent'); assert.equal(att[kabir.id], undefined, 'only invitees have attendance');
  // Cancel: everyone invited is told, with the reason; nobody can join
  n = getState().outbox.length; r = await op(a, 'cancelSession', {id:sid, reason:'Trainer unavailable.'}); assert.equal(r.status, 200);
  const cx = getState().outbox.slice(n); assert.deepEqual(cx.map(x => x.key), ['sessionCancelled', 'sessionCancelled']); assert.match(cx[0].body, /Trainer unavailable\./);
  assert.equal((await call('POST', '/api/live/join', {sid}, ca)).status, 400);
  await op(a, 'saveIntegration', {kind:'meetings', server:'', appId:'nbacademy'});
});
test('Content Moderator: adds users, creates courses and quizzes, has Trainer and Team Lead access; cannot touch admins or site settings', async () => {
  const a = await login('admin'); let S0 = getState();
  let r = await op(a, 'newUser', {firstname:'Mona', lastname:'Mod', username:'mona.mod', email:'mona.mod@example.com', welcome:false, password:'Mod@12345', personas:['moderator']});
  assert.equal(r.status, 200, r.text); const mid = r.json.result.id;
  const H = Core.H(getState(), mid);
  assert.ok(['trainer', 'teamlead', 'moderator'].every(x => H.personas(mid).includes(x)), 'moderators have Trainer and Team Lead access built in'); assert.ok(!H.personas(mid).includes('admin'));
  assert.ok(getState().sysroles.some(x => x.userId === mid && x.roleId === 'moderator'));
  assert.equal(H.cohortsLed(mid).length, getState().cohorts.length, 'team lead view covers every cohort');
  getState().users.find(u => u.id === mid).mustChangePassword = false; getState().users.find(u => u.id === mid).termsAccepted = 99; getState().users.find(u => u.id === mid).prefsSet = true;
  const m = await login('mona.mod', 'Mod@12345');
  // Can: add users, upload users, create courses, add a quiz with questions in any course, assign training
  r = await op(m, 'newUser', {firstname:'New', lastname:'Hire', username:'new.hire1', email:'new.hire1@example.com', welcome:false, personas:['learner']}); assert.equal(r.status, 200, r.text); const nh = r.json.result.id;
  r = await op(m, 'uploadUsers', {csv:'username,firstname,lastname,email\nnew.hire2,New,Two,new.hire2@example.com', defaultPassword:'Pass@2026'}); assert.equal(r.status, 200, r.text); assert.equal(r.json.result.created, 1);
  r = await op(m, 'newCourse', {fullname:'Legal basics', shortname:'LEG101', catId:getState().categories[0].id, sections:2}); assert.equal(r.status, 200, r.text); const cid = r.json.result.id;
  const sid = getState().courses.find(c => c.id === cid).sections[0].id;
  r = await op(m, 'saveMod', {cid, sid, type:'quiz', name:'Legal check', intro:'', visible:true, fields:{gradepass:60, timelimit:0, attempts:0}}); assert.equal(r.status, 200, r.text);
  r = await op(m, 'importQuestions', {mid:r.json.result.id, rows:[['Question Text', 'A', 'B', 'Correct Answer'], ['Is it legal?', 'Yes', 'No', 'A']]}); assert.equal(r.status, 200, r.text);
  r = await op(m, 'saveMod', {cid:'c1', sid:getState().courses.find(c => c.id === 'c1').sections[0].id, type:'page', name:'Moderator page', intro:'', visible:true, fields:{content:'Hello'}}); assert.equal(r.status, 200, 'can build any course: ' + r.text);
  r = await op(m, 'setPersonas', {userId:nh, personas:['learner', 'trainer']}); assert.equal(r.status, 200, r.text);
  // Cannot: make admins or moderators, change an admin's account, delete users, site settings, log in as others, delete courses
  const admin = getState().users.find(u => u.username === 'admin');
  assert.equal((await op(m, 'newUser', {firstname:'X', lastname:'Y', username:'x.admin', email:'x.admin@example.com', admin:true, welcome:false})).status, 403);
  assert.equal((await op(m, 'setPersonas', {userId:nh, personas:['learner', 'moderator']})).status, 403);
  assert.equal((await op(m, 'setPersonas', {userId:nh, personas:['admin']})).status, 403);
  assert.equal((await op(m, 'updateProfile', {id:admin.id, firstname:'Hacked', lastname:'x', email:admin.email, password:'Hacked@123'})).status, 403, 'cannot change an administrator, including the password');
  assert.notEqual((await op(m, 'adminResetPassword', {id:admin.id, mode:'temp'})).status, 200);
  assert.equal((await op(m, 'suspendUser', {id:admin.id, on:true})).status, 403);
  assert.equal((await op(m, 'suspendUser', {id:nh, on:true})).status, 403, 'only administrators mark accounts as inactive');
  assert.equal((await op(m, 'deleteUser', {id:nh})).status, 403, 'moderators add and edit users but do not delete them');
  assert.equal((await op(m, 'siteSettings', {name:'X'})).status, 403); assert.equal((await op(m, 'loginAsCheck', {id:nh})).status, 400);
  assert.equal((await op(m, 'deleteCourse', {id:cid})).status, 403);
  // Another moderator's account is also for administrators only
  r = await op(a, 'setPersonas', {userId:nh, personas:['moderator']}); assert.equal(r.status, 200, r.text);
  assert.equal((await op(m, 'updateProfile', {id:nh, firstname:'Z', lastname:'Z', email:'new.hire1@example.com'})).status, 403);
  // Edit access keeps cohort mappings that are not sent; removing moderator access takes the role away
  const co = getState().cohorts[0]; co.leads.push(nh);
  r = await op(a, 'setPersonas', {userId:nh, personas:['learner', 'teamlead']}); assert.equal(r.status, 200, r.text);
  assert.ok(getState().cohorts[0].leads.includes(nh), 'team lead mapping kept'); assert.ok(!getState().sysroles.some(x => x.userId === nh && x.roleId === 'moderator'));
  assert.ok(getState().roles.some(x => x.id === 'moderator' && x.name === 'Content Moderator'));
});
test('everyone learns only whether email is on, not the settings; the "email is not set up" note is for administrators', async () => {
  const a = await login('admin'); await op(a, 'saveIntegration', {kind:'email', enabled:true, host:'smtp.example.com', port:587, user:'x', from:'NB <x@example.com>'});
  const sa = await state(a); assert.equal(sa.site.emailOn, true); assert.equal(sa.site.email.pass, '');
  const sl = await state(await login('asha')); assert.equal(sl.site.emailOn, true); assert.equal(sl.site.email, undefined, 'no settings for non-administrators');
  await op(a, 'saveIntegration', {kind:'email', enabled:false, host:'smtp.example.com', port:587, user:'x', from:'NB <x@example.com>'});
  assert.equal((await state(a)).site.emailOn, false);
  const ui = fs.readFileSync(path.join(__dirname, '../public/js/views-admin.js'), 'utf8');
  assert.match(ui, /const emailOffNote = \(\) => S\.site\.emailOn \|\| !h\.has\('site:config'\) \? '' :/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../public/js/actions-ext.js'), 'utf8'), /S\.site\.email\?\.enabled/);
});
test('subjective quiz answers: trainers are told and see them under Grading to do until graded', async () => {
  const a = await login('admin'), S0 = getState(), sid = S0.courses.find(c => c.id === 'c1').sections[0].id;
  let r = await op(a, 'saveMod', {cid:'c1', sid, type:'quiz', name:'Explain it', intro:'', visible:true, fields:{gradepass:0, timelimit:0, attempts:0}}); assert.equal(r.status, 200, r.text); const qid = r.json.result.id;
  r = await op(a, 'saveQuestion', {mid:qid, q:{type:'essay', text:'Explain legal due diligence in two lines.', mark:5, guidance:'Mention documents and title.'}}); assert.equal(r.status, 200, r.text);
  assert.equal(Core.QTYPES.essay, 'Subjective (graded by a trainer)');
  const asha = getState().users.find(u => u.username === 'asha'), cl = await login('asha');
  const st = await op(cl, 'startQuiz', {mid:qid}); r = await op(cl, 'submitQuiz', {aid:st.json.result.id, answers:{[getState().mods[qid].questions[0].id]:'Check documents and clear title.'}}); assert.equal(r.status, 200, r.text);
  const att = getState().attempts.find(x => x.id === st.json.result.id); assert.equal(att.pending, true);
  const graders = Core.H(getState(), asha.id).enrolled('c1').filter(x => getState().roles.find(ro => ro.id === x.e.role)?.caps?.['grade:edit']).map(x => x.u.id);
  const notes = getState().notifications.filter(n => n.go === 'review' && n.gid === att.id);
  assert.ok(graders.length && graders.every(id => notes.some(n => n.userId === id && !n.read)), 'every trainer of the course is told, with a link to the answer');
  assert.match(notes[0].subject, /^To grade: Explain it/); assert.ok(!notes.some(n => n.userId === asha.id));
  const rohan = getState().users.find(u => u.username === 'rohan');
  assert.ok(Core.H(getState(), rohan.id).gradingQueue().some(x => x.a.id === att.id), 'listed under Grading to do');
  assert.ok(!Core.H(getState(), asha.id).gradingQueue().length, 'learners have no grading list');
  r = await op(await login('rohan'), 'gradeEssay', {aid:att.id, qid:getState().mods[qid].questions[0].id, mark:4, comment:'Good'}); assert.equal(r.status, 200, r.text);
  assert.ok(!Core.H(getState(), rohan.id).gradingQueue().some(x => x.a.id === att.id), 'gone once graded');
  assert.ok(getState().notifications.filter(n => n.go === 'review' && n.gid === att.id && n.subject.startsWith('To grade')).every(n => n.read), 'the reminders are marked done');
  // A course with no trainer: its content moderators are told, otherwise the administrators
  r = await op(a, 'newCourse', {fullname:'No trainer yet', shortname:'NOTR1', catId:getState().categories[0].id, sections:1}); const cid = r.json.result.id;
  await op(a, 'enrolUser', {cid, userId:asha.id, role:'student'});
  getState().courses.find(c => c.id === cid).status = 'published'; // a new course starts as a draft
  r = await op(a, 'saveMod', {cid, sid:getState().courses.find(c => c.id === cid).sections[0].id, type:'quiz', name:'Lonely quiz', intro:'', visible:true, fields:{gradepass:0, timelimit:0, attempts:0}}); const q2 = r.json.result.id;
  await op(a, 'saveQuestion', {mid:q2, q:{type:'essay', text:'Why?', mark:2}});
  const st2 = await op(cl, 'startQuiz', {mid:q2}); await op(cl, 'submitQuiz', {aid:st2.json.result.id, answers:{[getState().mods[q2].questions[0].id]:'Because.'}});
  const S1 = getState(), mods = S1.users.filter(u => !u.suspended && S1.sysroles.some(x => x.userId === u.id && x.roleId === 'moderator')).map(u => u.id);
  const expect = mods.length ? mods : S1.users.filter(u => u.admin && !u.suspended).map(u => u.id);
  assert.deepEqual(S1.notifications.filter(n => n.gid === st2.json.result.id).map(n => n.userId).sort(), expect.sort());
});
test('brand colours: primary #FB3753 and accent black, set once on existing sites; header text stays light', async () => {
  assert.deepEqual(Core.defaultSite().branding, {logo:null, primary:'#FB3753', accent:'#000000'});
  const old = {site:{branding:{logo:null, primary:'#0e6175', accent:'#d2831a'}}, users:[], cohorts:[], rules:[]};
  assert.ok(Core.tidyData(old).some(x => /#FB3753/.test(x))); assert.deepEqual(old.site.branding, {logo:null, primary:'#FB3753', accent:'#000000'});
  const custom = {site:{branding:{logo:'f1', primary:'#123456', accent:'#abcdef'}}, users:[], cohorts:[], rules:[]};
  Core.tidyData(custom); assert.deepEqual(custom.site.branding, {logo:null, primary:'#FB3753', accent:'#000000'}, 'colours and the new logo set once over what was saved');
  custom.site.branding.logo = 'f2'; Core.tidyData(custom); assert.equal(custom.site.branding.logo, 'f2', 'a logo uploaded later is kept');
  const upgraded = {site:{brandColours:2, brandLogo:2, branding:{logo:'f9', primary:'#FB3753', accent:'#000000'}}, users:[], cohorts:[], rules:[]};
  assert.ok(Core.tidyData(upgraded).some(x => /built-in NoBroker Academy logo/.test(x))); assert.equal(upgraded.site.branding.logo, null, 'the November 2026 logo replaces an upload once more'); assert.equal(upgraded.site.brandLogo, 3);
  custom.site.branding.primary = '#123456'; assert.deepEqual(Core.tidyData(custom), []); assert.equal(custom.site.branding.primary, '#123456', 'colours chosen later in Branding are kept');
  const css = (await call('GET', '/')).text;
  assert.match(css, /--nav:#FB3753; --nav-ink:#ffffff;/, 'header #FB3753 with light text, as before'); assert.match(css, /--brand:#FB3753; --brand-ink:#000000;/);
});
test('quiz editor: changing a question to another type (e.g. Subjective) redraws it without options', async () => {
  const views = fs.readFileSync(path.join(__dirname, '../public/js/views-activities.js'), 'utf8'), acts = fs.readFileSync(path.join(__dirname, '../public/js/actions-ext.js'), 'utf8');
  assert.match(views, /<article class="qb-card"[^`]*data-qtype="\$\{esc\(q\.type\)\}"/, 'each card records the type it shows');
  assert.match(acts, /type = card\.dataset\.qtype \|\| card\.querySelector\('\.qb-type'\)\.value/, 'the card is read as the type it shows, not the newly chosen one');
  // A subjective question is saved with no options
  const a = await login('admin'), sid = getState().courses.find(c => c.id === 'c1').sections[0].id;
  const m = await op(a, 'saveMod', {cid:'c1', sid, type:'quiz', name:'Type switch', intro:'', visible:true, fields:{gradepass:0, timelimit:0, attempts:0}});
  const r = await op(a, 'saveQuestion', {mid:m.json.result.id, q:{type:'essay', text:'Describe it.', mark:3, options:[{text:'x', correct:true}, {text:'y'}]}}); assert.equal(r.status, 200, r.text);
  const q = getState().mods[m.json.result.id].questions[0]; assert.equal(q.type, 'essay'); assert.equal(q.options, undefined);
});
test('slow connections: one request may carry several consecutive pieces, and pieces can be retried one by one', async () => {
  const a = await login('admin'), piece = 256 * 1024, data = Buffer.alloc(piece * 5 + 999); for (let i = 0; i < data.length; i++) data[i] = (i * 13 + 5) & 255;
  let r = await call('POST', '/api/upload/start', {name:'Slow link.zip', type:'application/zip', size:data.length, piece}, a); assert.equal(r.status, 200, r.text); const {id, pieces} = r.json; assert.equal(pieces, 6);
  const send = (i, n) => call('POST', `/api/upload/piece?id=${id}&index=${i}${n ? `&count=${n}` : ''}`, data.subarray(i * piece, Math.min(data.length, (i + (n || 1)) * piece)), a, {'Content-Type':'application/octet-stream'});
  assert.equal((await send(0, 3)).status, 200, 'three pieces in one request');
  assert.equal((await call('POST', `/api/upload/piece?id=${id}&index=3&count=2`, data.subarray(3 * piece, 4 * piece), a, {'Content-Type':'application/octet-stream'})).status, 400, 'a short body is refused');
  assert.equal((await call('POST', `/api/upload/piece?id=${id}&index=5&count=2`, data.subarray(5 * piece), a, {'Content-Type':'application/octet-stream'})).status, 400, 'past the end is refused');
  assert.equal((await send(3)).status, 200); assert.equal((await send(4, 2)).status, 200, 'the last group includes the short final piece');
  r = await call('POST', `/api/upload/finish?id=${id}`, {}, a); assert.equal(r.status, 200, r.text);
  const fid = r.json.result.id; assert.ok(fs.readFileSync(_store().filePath(fid)).equals(data), 'the file is put back together exactly');
  const ui = fs.readFileSync(path.join(__dirname, '../public/js/base.js'), 'utf8');
  assert.match(ui, /UPLOAD_SINGLE_MAX = 1024 \* 1024, UPLOAD_PIECE = 1024 \* 1024/, 'anything over 1 MB goes in 1 MB pieces');
});
test('server storage: administrators see free disk space; uploads are refused clearly when the disk is nearly full', async () => {
  const a = await login('admin');
  let r = await call('POST', '/api/admin/storage', {}, a); assert.equal(r.status, 200, r.text); assert.ok(r.json.free > 0 && r.json.total >= r.json.free); assert.equal(typeof r.json.pendingUploads, 'number');
  assert.equal((await call('POST', '/api/admin/storage', {}, await login('asha'))).status, 403);
  r = await call('POST', '/api/upload/start', {name:'Left over.zip', type:'application/zip', size:3 * 1048576, piece:1048576}, a); assert.equal(r.status, 200);
  const before = (await call('POST', '/api/admin/storage', {}, a)).json.pendingUploads; assert.ok(before >= 1);
  assert.equal((await call('POST', '/api/admin/storage/clean', {}, a)).json.pendingUploads, before, 'recent uploads are kept (they may still be running)');
  const real = fs.statfsSync; fs.statfsSync = () => ({bavail:50, bsize:1048576, blocks:1000});
  try {
    r = await call('POST', '/api/upload/start', {name:'Big.zip', type:'application/zip', size:60 * 1048576, piece:1048576}, a);
    assert.equal(r.status, 507); assert.match(r.json.error, /almost out of disk space \(50 MB free\)/);
  } finally { fs.statfsSync = real; }
  const ui = fs.readFileSync(path.join(__dirname, '../public/js/base.js'), 'utf8');
  assert.match(ui, /The web server in front of NB Academy refused the upload \(error \$\{x\.status\}\)/, 'a bare 5xx from the web server in front gets an explanation');
});
test('questions with more than one correct answer: upload (A,C), editor validation, tick-box marking, review and item analysis', async () => {
  const a = await login('admin'), sid = getState().courses.find(c => c.id === 'c1').sections[0].id;
  let r = await op(a, 'saveMod', {cid:'c1', sid, type:'quiz', name:'Select all that apply', intro:'', visible:true, fields:{gradepass:0, timelimit:0, attempts:0}}); const mid = r.json.result.id;
  const head = ['Sno', 'Question Text', 'A', 'B', 'C', 'D', 'Correct Answer'];
  // Several letters in any common style make a 'more than one answer' question; one letter stays single-answer
  const p = Core.parseQuestionRows([head, [1, 'Which are documents?', 'Sale deed', 'Paint', 'EC', 'Sofa', 'A,C'], [2, 'Pick two', 'w', 'x', 'y', 'z', 'b & d'], [3, 'And again', 'w', 'x', 'y', '', 'A and C'], [4, 'One', 'w', 'x', '', '', 'B'], [5, 'Bad', 'w', 'x', '', '', 'A,C'], [6, 'Twice', 'w', 'x', 'y', '', 'A,A']]);
  assert.deepEqual(p.questions.map(q => [q.type, q.options.filter(o => o.correct).map(o => o.text).join('+')]), [['mcm', 'Sale deed+EC'], ['mcm', 'x+z'], ['mcm', 'w+y'], ['mc', 'x']]);
  assert.deepEqual(p.errors.map(e => e.row), [6, 7]); assert.match(p.errors[0].error, /points to an empty option \(C\)/); assert.match(p.errors[1].error, /lists a letter twice/);
  r = await op(a, 'importQuestions', {mid, rows:[head, [1, 'Which are documents?', 'Sale deed', 'Paint', 'EC', 'Sofa', 'A,C'], [2, 'One', 'w', 'x', '', '', 'B']]}); assert.equal(r.status, 200, r.text);
  const [q1, q2] = getState().mods[mid].questions; assert.equal(q1.type, 'mcm'); assert.equal(Core.QTYPES.mcm, 'Multiple choice (more than one answer)');
  // The editor's save accepts any number of correct choices for this type, and still exactly one for single-answer
  assert.equal((await op(a, 'saveQuestion', {mid, q:{type:'mcm', text:'None ticked', mark:1, options:[{text:'a'}, {text:'b'}]}})).status, 400);
  assert.equal((await op(a, 'saveQuestion', {mid, q:{type:'mc', text:'Two ticked', mark:1, options:[{text:'a', correct:true}, {text:'b', correct:true}]}})).status, 400);
  // Learners: only exactly the correct set scores
  assert.equal(Core.gradeQ(q1, '0,2'), 1); assert.equal(Core.gradeQ(q1, '2,0'), 1); assert.equal(Core.gradeQ(q1, '0'), 0); assert.equal(Core.gradeQ(q1, '0,1,2'), 0); assert.equal(Core.gradeQ(q1, ''), 0);
  const cl = await login('asha'), lq = (await state(cl)).mods[mid].questions[0]; assert.equal(lq.type, 'mcm'); assert.deepEqual(lq.options, [{text:'Sale deed'}, {text:'Paint'}, {text:'EC'}, {text:'Sofa'}], 'learners do not see which are correct');
  const st = await op(cl, 'startQuiz', {mid}); r = await op(cl, 'submitQuiz', {aid:st.json.result.id, answers:{[q1.id]:'0,2', [q2.id]:'1'}}); assert.equal(r.status, 200, r.text);
  const at = getState().attempts.find(x => x.id === st.json.result.id); assert.equal(at.score, 2); assert.equal(at.review[q1.id].right, 'Sale deed, EC'); assert.equal(at.review[q1.id].options.filter(o => o.correct).length, 2);
  const it = Core.itemAnalysis(getState(), getState().mods[mid]).items.find(x => x.id === q1.id); assert.deepEqual(it.options.map(o => o.n), [1, 0, 1, 0], 'item analysis counts each ticked option');
  // The upload template no longer limits Correct Answer to one letter
  const x = fs.readFileSync(path.join(__dirname, '../public/js/actions-ext.js'), 'utf8'); assert.doesNotMatch(x, /<formula1>"A,B,C,D,E,F"<\/formula1>/); assert.match(x, /e\.g\. A,C/);
});
test('remove from course: admins anyone, trainers their learners; the learner is told and progress comes back on re-assignment', async () => {
  const a = await login('admin'), mk = async (un, role) => { const r = await op(a, 'newUser', {firstname:un, lastname:'Test', username:un, email:un + '@example.com', welcome:false, password:'Pass@2026', personas:['learner']}); assert.equal(r.status, 200, r.text); const u = getState().users.find(x => x.id === r.json.result.id); Object.assign(u, {mustChangePassword:false, termsAccepted:99, prefsSet:true}); if (role) assert.equal((await op(a, 'enrolUser', {cid:'c1', userId:u.id, role})).status, 200); return u; };
  const tr = await mk('rm.trainer', 'trainer'), tr2 = await mk('rm.trainer2', 'trainer'), ln = await mk('rm.learner', 'student'), other = await mk('rm.other', 'student');
  const caps = getState().roles.find(r => r.id === 'trainer').caps; assert.ok(caps['course:assign'] && !caps['course:enrol'], 'the Trainer role assigns but does not manage enrolment');
  getState().attempts.push({id:'a_rm1', cmid:Object.values(getState().mods).find(m => m.courseId === 'c1' && m.type === 'quiz').id, userId:ln.id, state:'finished', answers:{}, score:1, max:1, start:1, finish:2, review:{}});
  const ct = await login('rm.trainer', 'Pass@2026');
  assert.equal((await op(ct, 'unenrol', {cid:'c1', userId:tr2.id})).status, 403, 'a trainer cannot remove another trainer');
  assert.equal((await op(await login('rm.other', 'Pass@2026'), 'unenrol', {cid:'c1', userId:ln.id})).status, 403, 'a learner cannot remove anyone');
  let r = await op(ct, 'unenrol', {cid:'c1', userId:ln.id}); assert.equal(r.status, 200, r.text);
  assert.ok(!getState().enrol.some(e => e.courseId === 'c1' && e.userId === ln.id));
  assert.ok(getState().notifications.some(n => n.userId === ln.id && /^Removed from Excel for Data Analysis/.test(n.subject)), 'the learner is told');
  assert.ok(getState().audit.some(x => x.action === 'Removed from course' && /DA101 › rm\.learner Test/.test(x.target)));
  assert.ok(getState().attempts.some(x => x.id === 'a_rm1'), 'attempts and grades are kept');
  assert.equal((await op(ct, 'unenrol', {cid:'c1', userId:ln.id})).status, 404, 'already removed');
  assert.equal((await op(a, 'enrolUser', {cid:'c1', userId:ln.id, role:'student'})).status, 200, 'can be assigned again');
  assert.equal((await op(a, 'unenrol', {cid:'c1', userId:tr2.id})).status, 200, 'administrators can remove trainers');
  for (const u of [tr, tr2, ln, other]) await op(a, 'deleteUser', {id:u.id});
});
test('login page: brand colour fills the screen with the log-in card in the centre', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  const css = read('app.html'), js = read('js/views-main.js');
  assert.match(css, /body\{margin:0;/);
  assert.match(css, /\.login\{min-height:100vh;[^}]*background:var\(--nav\)/);
  assert.match(css, /\.login-mid\{[^}]*align-items:center;justify-content:center/);
  assert.match(css, /\.login-form\{background:var\(--surface\)/);
  assert.match(js, /<div class="login-top">[\s\S]*<div class="login-mid">[\s\S]*class="login-form"/);
  assert.match(js, /Learn, practice, and track every step\./); assert.doesNotMatch(js, /__codes|class="codes"/, 'no course names on the login page');
});

test('header: three or more views are behind one "Switch access" dropdown', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  const js = read('js/base.js');
  assert.match(js, /ms\.length > 2 \? `<details class="mdrop"><summary[\s\S]{0,200}<span>Switch access<\/span>/);
  assert.match(js, /: ms\.length > 1 \? `<div class="modesw"/, 'two views keep the small toggle');
  assert.match(read('js/actions.js'), /\.mdrop\[open\]/, 'closes on an outside click');
});

test('documents complete after 2 minutes on the page, measured by the server; only time that really passed counts', () => {
  const S = Core.clone(getState()), u = S.users.find(x => x.username === 'asha'), e = S.enrol.find(x => x.courseId === 'c3' && x.userId === u.id);
  e.due = Date.now() + 30 * 864e5; delete S.completion[u.id + ':m26'];
  let t = Date.now(); const env = {now:() => t, uid:p => (p || 'x') + Math.random().toString(36).slice(2), token:() => 'tok'};
  const beat = (start, sec) => { t += sec * 1000; return Core.run(S, u.id, 'docTime', {mid:'m26', start}, env); };
  assert.equal(beat(true, 0).seconds, 0);
  assert.equal(beat(false, 30).seconds, 30);
  assert.equal(beat(false, 600).seconds, 30, 'a long gap (tab away, computer asleep) does not count');
  assert.equal(beat(false, 50).seconds, 65, 'one report counts at most 35 seconds');
  assert.equal(beat(true, 20).seconds, 65, 'a new stretch (tab shown again) does not count the time away');
  let r; for (let i = 0; i < 2; i++) r = beat(false, 30);
  assert.equal(r.seconds, 125); assert.equal(r.completed, true, 'complete after 120 seconds');
  assert.ok(S.completion[u.id + ':m26']);
  assert.throws(() => Core.run(S, u.id, 'toggleDone', {id:'m25'}, env), /completes automatically/, 'documents are no longer marked done by hand');
  assert.throws(() => Core.run(S, u.id, 'docTime', {mid:'m27'}, env), /Not a document/);
});

test('course content is view-only for learners: no downloads, and files a browser cannot show are not sent', async () => {
  const a = await login('admin');
  const r0 = await op(a, 'newUser', {firstname:'View', lastname:'Only', username:'view.only', email:'view.only@example.com', welcome:false, password:'Pass@2026', personas:['learner']}); assert.equal(r0.status, 200, r0.text);
  const u = getState().users.find(x => x.id === r0.json.result.id); Object.assign(u, {mustChangePassword:false, termsAccepted:99, prefsSet:true});
  assert.equal((await op(a, 'enrolUser', {cid:'c3', userId:u.id, role:'student'})).status, 200);
  const f = getState().files.find(x => x.id === getState().mods.m26.fileId), fp = _store().filePath(f.id); if (!fs.existsSync(fp)) fs.writeFileSync(fp, 'cheat sheet');
  const lc = await login('view.only', 'Pass@2026'), url = `/files/${f.id}/x?dl=1`;
  let r = await call('GET', url, null, lc); assert.equal(r.status, 200); assert.match(r.headers.get('content-disposition'), /^inline/, 'a learner asking for a download gets the file to view');
  r = await call('GET', url, null, a); assert.match(r.headers.get('content-disposition'), /^attachment/, 'people who edit the course can still download');
  const type = f.type; f.type = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  try {
    r = await call('GET', url, null, lc); assert.equal(r.status, 403); assert.match(r.json.error, /upload it as a PDF/);
    assert.equal((await call('GET', url, null, a)).status, 200);
  } finally { f.type = type; }
  assert.ok(Core.mayDownloadFile(getState(), u.id, 'not-course-content'), 'other files (e.g. own submissions) are unaffected');
  const read = x => fs.readFileSync(path.join(__dirname, '..', 'public', x), 'utf8'), va = read('js/views-activities.js');
  assert.match(va, /<video id="vplayer" class="nosave"[^>]*controlslist="nodownload"/);
  assert.match(va, /const dl = h\.canEdit\(m\.courseId\)/, 'the Download button is for course editors only');
  assert.match(va, /#toolbar=0/, 'PDFs open without the viewer toolbar (download, print)');
});

test('full screen, next activity and growing answer boxes are wired up', () => {
  const read = x => fs.readFileSync(path.join(__dirname, '..', 'public', x), 'utf8'), va = read('js/views-activities.js'), base = read('js/base.js');
  assert.match(va, /data-act="fullScreen" data-target="vplayer"/); assert.match(va, /data-act="fullScreen" data-target="scormwrap"/);
  assert.match(va, /id="scormframe"[^>]*allow="fullscreen; autoplay" allowfullscreen/);
  assert.match(read('js/actions-ext.js'), /fullScreen: d => \{/);
  assert.match(base, /function setState[^\n]*watchDone\(\)/, 'completion is noticed after every state update');
  assert.match(base, /cancelAutoNext\(\)/, 'leaving the activity stops the countdown');
  assert.match(va, /function offerNext\(m\)/); assert.match(va, /function nextModOf\(m\)/);
  assert.match(base, /document\.addEventListener\('input', e => \{[^\n]*growArea\(t\); keepCaretInView\(t\)/);
});

test('phones: full-screen player for SCORM and documents; the document timer and reader are never reset by a refresh', () => {
  const read = x => fs.readFileSync(path.join(__dirname, '..', 'public', x), 'utf8'), va = read('js/views-activities.js'), base = read('js/base.js');
  assert.match(va, /<div class="player" id="scormwrap">\$\{playerBar\(m\.name\)\}<iframe id="scormframe"/, 'the course frame sits inside the player, so opening it never reloads the course');
  assert.match(va, /'▶ Play full screen'/);
  assert.match(va, /fullScreen[\s\S]{0,40}|function enterPlayer\(id\)/); assert.match(read('js/actions-ext.js'), /fullScreen: d => \{ if \(d\.target !== 'vplayer'\) return enterPlayer\(d\.target\);/, 'iPhones (no full screen for pages) get the player filling the window');
  assert.match(va, /user-scalable=no/, 'page zoom is off in the player (zooming paused Storyline)');
  assert.match(va, /screen\.orientation\?\.lock\?\.\('landscape'\)/);
  assert.match(base, /if \(ui\.player\) \{ exitPlayer\(true\); return; \}/, 'the phone Back button closes the player');
  assert.match(read('js/boot.js'), /document\.getElementById\('docview'\) \|\| document\.getElementById\('doctimer'\)\) return;/, 'the 45-second refresh skips documents');
  assert.match(va, /const cont = ui\.docT && ui\.docT\.mid === mid/, 'the document timer carries on through a redraw');
  assert.match(va, /if \(!cont\) beat\(true\);/);
});

test('progress reports save quickly and survive a restart; file access is remembered, and taken away on removal', async () => {
  const Store = require('../server/store.js'), a = await login('admin');
  const r0 = await op(a, 'newUser', {firstname:'Quick', lastname:'Save', username:'quick.save', email:'quick.save@example.com', welcome:false, password:'Pass@2026', personas:['learner']}); assert.equal(r0.status, 200, r0.text);
  const uid = r0.json.result.id;
  const en = await op(a, 'enrolUser', {cid:'c6', userId:uid, role:'student'}); assert.ok(en.status === 200 || /already enrolled/.test(en.text), en.text);
  const u = getState().users.find(x => x.id === uid); Object.assign(u, {mustChangePassword:false, termsAccepted:99, prefsSet:true}); _store().save(getState());
  const lc = await login('quick.save', 'Pass@2026'), fresh = () => new Store(_store().dir).load();
  // a video position report is answered without page data and is on disk at once
  let r = await op(lc, 'saveProgress', {mid:'m42', position:12, duration:30}); assert.equal(r.status, 200, r.text); assert.equal(r.json.state, undefined);
  assert.equal(fresh().resume[`${uid}:m42`].position, 12, 'the position is saved straight away');
  r = await op(lc, 'saveProgress', {mid:'m42', position:30, duration:30}); assert.equal(r.json.result.completed, true);
  // SCORM saves are answered without page data too, and kept
  r = await op(lc, 'scormCommit', {mid:'m43', cmi:{'cmi.core.lesson_location':'slide-7', 'cmi.suspend_data':'abc', 'cmi.core.lesson_status':'incomplete'}}); assert.equal(r.status, 200, r.text); assert.equal(r.json.state, undefined);
  const back = fresh(); assert.equal(back.resume[`${uid}:m43`].location, 'slide-7', 'the SCORM place is saved straight away'); assert.ok(back.completion[`${uid}:m42`] || back.resume[`${uid}:m42`].completed, 'and the completed video');
  // video and SCORM files: allowed while enrolled, refused right after removal from the course
  const vid = getState().mods.m42.fileId;
  assert.equal((await call('GET', `/files/${vid}/v.mp4`, null, lc, {Range:'bytes=0-3'})).status, 206);
  assert.equal((await call('GET', '/scorm/m43/index.html', null, lc)).status, 200);
  const un = await op(a, 'unenrol', {cid:'c6', userId:uid}); assert.equal(un.status, 200, un.text);
  assert.equal((await call('GET', `/files/${vid}/v.mp4`, null, lc, {Range:'bytes=0-3'})).status, 404, 'remembered access is forgotten on removal');
  assert.equal((await call('GET', '/scorm/m43/index.html', null, lc)).status, 404);
  // a large site: a progress report must not hold up the server (a full save checked every row: ~0.35 s each)
  const en2 = await op(a, 'enrolUser', {cid:'c6', userId:uid, role:'student'}); assert.equal(en2.status, 200, en2.text);
  const S = getState(), add = [], mids = Object.keys(S.mods).slice(0, 15);
  for (let i = 0; i < 4000; i++) { add.push({...u, id:'u_qs' + i, username:'qs' + i, email:`qs${i}@corp.example`}); }
  S.users.push(...add); add.forEach((x, i) => { S.enrol.push({id:'e_qs' + i, courseId:'c1', userId:x.id, role:'student', time:Date.now()}); mids.forEach(m => { S.resume[x.id + ':' + m] = {position:i, duration:600, watched:i, updated:Date.now()}; }); });
  for (let i = 0; i < 20000; i++) S.logs.push({id:'l_qs' + i, t:Date.now(), userId:'u_qs1', action:'x', detail:'y'.repeat(60)});
  _store().save(S);
  try {
    const t = Date.now(); for (let i = 0; i < 10; i++) assert.equal((await op(lc, 'saveProgress', {mid:'m42', position:i, duration:30})).status, 200);
    const ms = (Date.now() - t) / 10; assert.ok(ms < 120, `a progress report took ${ms} ms on a site with ${S.users.length} people`);
    assert.equal(fresh().resume[`${uid}:m42`].position, 9);
  } finally {
    S.users = S.users.filter(x => !x.id.startsWith('u_qs')); S.enrol = S.enrol.filter(e => !e.id.startsWith('e_qs')); S.logs = S.logs.filter(l => !l.id.startsWith('l_qs'));
    for (const k of Object.keys(S.resume)) if (k.startsWith('u_qs')) delete S.resume[k];
    _store().save(S);
  }
});

test('videos: a signed link works without the sign-in cookie (phone browsers\' own players), and files stream with ranges', async () => {
  const a = await login('admin');
  const r0 = await op(a, 'newUser', {firstname:'Media', lastname:'Key', username:'media.key', email:'media.key@example.com', welcome:false, password:'Pass@2026', personas:['learner']}); assert.equal(r0.status, 200, r0.text);
  const u = getState().users.find(x => x.id === r0.json.result.id); Object.assign(u, {mustChangePassword:false, termsAccepted:99, prefsSet:true});
  const re = await op(a, 'enrolUser', {cid:'c6', userId:u.id, role:'student'}); assert.ok(re.status === 200 || /already enrolled/.test(re.text), re.text);
  const vid = getState().mods.m42.fileId, body = Buffer.from('0123456789'.repeat(1000)); fs.writeFileSync(_store().filePath(vid), body);
  const f = getState().files.find(x => x.id === vid); f.type = 'video/mp4'; f.size = body.length;
  const lc = await login('media.key', 'Pass@2026'), st = (await call('GET', '/api/state', null, lc)).json.state, k = st.mediaKeys?.[vid];
  assert.ok(k, 'the view carries a key for each video the person can watch');
  assert.ok(!Object.keys(st.mediaKeys).includes(getState().mods.m26.fileId), 'only videos get keys');
  const url = `/files/${vid}/v.mp4?k=${encodeURIComponent(k)}`;
  let r = await call('GET', url); assert.equal(r.status, 200, 'works without a cookie'); assert.equal(r.buf.length, body.length); assert.match(r.headers.get('content-disposition'), /^inline/);
  r = await call('GET', url, null, null, {Range:'bytes=100-109'}); assert.equal(r.status, 206); assert.equal(r.headers.get('content-range'), `bytes 100-109/${body.length}`); assert.equal(r.text, '0123456789');
  r = await call('GET', url, null, null, {Range:'bytes=-5'}); assert.equal(r.status, 206); assert.equal(r.text, '56789');
  r = await call('GET', url, null, null, {Range:`bytes=${body.length}-`}); assert.equal(r.status, 416);
  assert.equal((await call('GET', `/files/${vid}/v.mp4?k=${encodeURIComponent(k.slice(0, -2) + 'xx')}`)).status, 401, 'a changed key does not work');
  assert.equal((await call('GET', `/files/${getState().mods.m26.fileId}/x?k=${encodeURIComponent(k)}`)).status, 401, 'a key opens only its own file');
  assert.equal((await call('GET', `/files/${vid}/v.mp4`)).status, 401, 'no key, no cookie: refused');
  const cur = getState().users.find(x => x.id === u.id); cur.suspended = true; try { assert.equal((await call('GET', url)).status, 401, 'suspended accounts lose their links'); } finally { cur.suspended = false; }
  assert.equal((await op(a, 'unenrol', {cid:'c6', userId:u.id})).status, 200);
  assert.equal((await call('GET', url)).status, 404, 'removed from the course: the link stops working');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'base.js'), 'utf8'), /S\?\.mediaKeys\?\.\[f\.id\] \? '\?k=/);
});

test('server configuration removes an account from its courses as a learner, once, keeping other roles and progress', async () => {
  const a = await login('admin');
  const r0 = await op(a, 'newUser', {firstname:'Learn', lastname:'Er', username:'unenrol.me', email:'Unenrol.Me@Example.com', welcome:false, password:'Pass@2026', personas:['learner']}); assert.equal(r0.status, 200, r0.text);
  const id = r0.json.result.id;
  for (const [cid, role] of [['c1', 'student'], ['c3', 'student'], ['c2', 'editingteacher']]) { const r = await op(a, 'enrolUser', {cid, userId:id, role}); assert.ok(r.status === 200 || /already enrolled/.test(r.text), r.text); }
  getState().completion[id + ':m25'] = Date.now();
  const roles = () => getState().enrol.filter(e => e.userId === id).map(e => e.courseId + ':' + e.role).sort();
  assert.ok(roles().includes('c2:editingteacher'));
  const before = getState().audit.length;
  unenrolLearner(['unenrol.me@example.com']);
  const learnerRoles = roles().filter(x => /student/.test(x));
  assert.deepEqual(learnerRoles, [], 'no learner enrolments left');
  assert.ok(roles().includes('c2:editingteacher'), 'other roles stay');
  assert.ok(getState().completion[id + ':m25'], 'progress is kept');
  assert.ok(getState().audit.slice(before).some(x => x.action === 'Removed from course'), 'audit log entry');
  assert.ok(getState().site.learnerUnenrolled['unenrol.me@example.com']);
  assert.equal((await op(a, 'enrolUser', {cid:'c1', userId:id, role:'student'})).status, 200);
  unenrolLearner(['unenrol.me@example.com']);
  assert.ok(roles().includes('c1:student'), 'runs only once: a later enrolment is kept');
  unenrolLearner(['nobody@example.com']); assert.equal(getState().site.learnerUnenrolled['nobody@example.com'], undefined, 'unknown accounts are retried later');
  const cfg = require('../server/site-admins.js'); assert.ok(cfg.unenrolLearner.includes('geetansh.kumar@nobroker.in'));
});

test('administrators mark a person as inactive: no sign-in, but enrolments, progress, grades and reports stay', async () => {
  const a = await login('admin');
  const r0 = await op(a, 'newUser', {firstname:'Ina', lastname:'Ctive', username:'ina.ctive', email:'ina.ctive@example.com', welcome:false, password:'Pass@2026', personas:['learner']}); assert.equal(r0.status, 200, r0.text);
  const id = r0.json.result.id; let u = getState().users.find(x => x.id === id); Object.assign(u, {mustChangePassword:false, termsAccepted:99, prefsSet:true});
  const re = await op(a, 'enrolUser', {cid:'c3', userId:id, role:'student'}); assert.ok(re.status === 200 || /already enrolled/.test(re.text), re.text);
  getState().completion[id + ':m25'] = Date.now(); getState().grades = getState().grades || [];
  const lc = await login('ina.ctive', 'Pass@2026'); assert.equal((await call('GET', '/api/state', null, lc)).status, 200);
  const enrolBefore = getState().enrol.filter(e => e.userId === id).length; assert.ok(enrolBefore >= 1);
  let r = await op(a, 'suspendUser', {id, on:true}); assert.equal(r.status, 200, r.text);
  u = getState().users.find(x => x.id === id); assert.equal(u.suspended, true); assert.ok(u.inactiveSince);
  const row = r.json.state.users.find(x => x.id === id); assert.equal(row.suspended, true); assert.ok(row.inactiveSince, 'admins see since when');
  assert.equal(getState().enrol.filter(e => e.userId === id).length, enrolBefore, 'still enrolled');
  assert.ok(getState().completion[id + ':m25'], 'progress stays');
  assert.ok(r.json.state.enrol.some(e => e.userId === id && e.courseId === 'c3'), 'still in the course lists and reports');
  assert.ok(getState().audit.some(x => x.action === 'User marked inactive' && x.target === 'ina.ctive'));
  // the open session stops working, and signing in again is refused
  assert.equal((await op(lc, 'docTime', {mid:'m25', start:true})).status, 401);
  const li = await call('POST', '/api/login', {username:'ina.ctive', password:'Pass@2026'}); assert.equal(li.status, 401); assert.match(li.text, /inactive/i);
  // no new training for an inactive person
  r = await op(a, 'assign', {kind:'course', id:'c1', users:[id], due:Date.now() + 5 * 864e5}); assert.notEqual(r.status, 200); assert.match(r.text, /Inactive/);
  r = await op(a, 'enrolUser', {cid:'c2', userId:id, role:'student'}); assert.equal(r.status, 400); assert.match(r.text, /is inactive/);
  assert.ok(!getState().enrol.some(e => e.userId === id && ['c1', 'c2'].includes(e.courseId) && e.time > Date.now() - 5000), 'nothing new was assigned');
  // active again: everything is as it was
  r = await op(a, 'suspendUser', {id, on:false}); assert.equal(r.status, 200, r.text);
  u = getState().users.find(x => x.id === id); assert.equal(u.suspended, false); assert.equal(u.inactiveSince, undefined);
  const lc2 = await login('ina.ctive', 'Pass@2026'), st = (await call('GET', '/api/state', null, lc2)).json.state;
  assert.ok(st.enrol.some(e => e.userId === id && e.courseId === 'c3')); assert.ok(st.completion[id + ':m25']);
  const read = x => fs.readFileSync(path.join(__dirname, '..', 'public', x), 'utf8');
  assert.match(read('js/views-admin.js'), /'Mark as active' : 'Mark as inactive'/); assert.match(read('js/views-admin.js'), /id="ustatus"/);
  assert.doesNotMatch(read('js/views-admin.js') + read('js/views-main.js') + read('js/actions.js'), />Suspended<|'Suspend'/);
});

test('course sections can be moved up and down; General stays first; activities move with their section', async () => {
  const a = await login('admin'), cid = 'c1';
  for (let n = getState().courses.find(c => c.id === cid).sections.length; n < 4; n++) assert.equal((await op(a, 'addSection', {cid})).status, 200);
  const secs = () => getState().courses.find(c => c.id === cid).sections, ids = () => secs().map(s => s.id);
  const before = ids(), modsOf = Object.fromEntries(secs().map(s => [s.id, s.mods.join(',')]));
  let r = await op(a, 'moveSection', {cid, sid:before[1], dir:1}); assert.equal(r.status, 200, r.text);
  assert.deepEqual(ids(), [before[0], before[2], before[1], ...before.slice(3)]);
  assert.deepEqual(r.json.state.courses.find(c => c.id === cid).sections.map(s => s.id), ids(), 'the new order is what everyone sees');
  for (const s of secs()) assert.equal(s.mods.join(','), modsOf[s.id], 'activities stay in their section');
  r = await op(a, 'moveSection', {cid, sid:before[1], dir:-1}); assert.equal(r.status, 200); assert.deepEqual(ids(), before);
  assert.equal((await op(a, 'moveSection', {cid, sid:before[0], dir:1})).status, 400, 'General stays at the top');
  assert.equal((await op(a, 'moveSection', {cid, sid:before[1], dir:-1})).status, 400, 'nothing goes above General');
  assert.equal((await op(a, 'moveSection', {cid, sid:before[before.length - 1], dir:1})).status, 400, 'the last section cannot go further down');
  assert.equal((await op(a, 'moveSection', {cid, sid:'nope', dir:1})).status, 404);
  assert.equal((await op(await login('asha'), 'moveSection', {cid, sid:before[1], dir:1})).status, 403, 'learners cannot rearrange a course');
  assert.deepEqual(ids(), before);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views-activities.js'), 'utf8'), /data-act="moveSection"[^>]*data-dir="-1"/);
});

test('a completed course stays at 100% when activities are added afterwards', async () => {
  const a = await login('admin'), cid = 'c6', S0 = getState();
  const doneE = S0.enrol.find(e => e.courseId === cid && e.completedAt), uid = doneE.userId;
  const h0 = Core.H(S0, uid); assert.equal(h0.progress(cid, uid), 100); assert.equal(h0.status(cid, uid), 'completed');
  // someone part-way through, for comparison
  const r0 = await op(a, 'newUser', {firstname:'Half', lastname:'Way', username:'half.way', email:'half.way@example.com', welcome:false, password:'Pass@2026', personas:['learner']}); assert.equal(r0.status, 200, r0.text);
  const hid = r0.json.result.id, re = await op(a, 'enrolUser', {cid, userId:hid, role:'student'}); assert.ok(re.status === 200 || /already enrolled/.test(re.text), re.text);
  const tracked = Core.H(getState(), hid).courseMods(cid).filter(Core.H(getState(), hid).trackable);
  const page = tracked.find(m => m.type === 'page' || m.type === 'file'); if (page) getState().completion[hid + ':' + page.id] = Date.now();
  const halfBefore = Core.H(getState(), hid).progress(cid, hid);
  // the course grows
  const sid = getState().courses.find(c => c.id === cid).sections[0].id;
  for (const name of ['New reading A', 'New reading B']) assert.equal((await op(a, 'saveMod', {cid, sid, type:'page', name, intro:'', visible:true, fields:{content:'More to read'}})).status, 200);
  const S1 = getState(), h1 = Core.H(S1, uid);
  assert.equal(h1.progress(cid, uid), 100, 'still 100% for the person who had completed it');
  assert.equal(h1.status(cid, uid), 'completed');
  assert.equal(S1.enrol.find(e => e.courseId === cid && e.userId === uid).completedAt, doneE.completedAt, 'completion date untouched');
  const st = (await call('GET', '/api/state', null, a)).json.state, hv = Core.H(st, st.me);
  assert.equal(hv.progress(cid, uid), 100, 'reports show 100% too');
  const halfAfter = Core.H(S1, hid).progress(cid, hid);
  assert.ok(halfAfter < 100 && (halfBefore === 0 || halfAfter < halfBefore), 'people who have not completed it see the new activities in their percentage');
  // a new cycle counts afresh against the course as it is now
  S1.enrol.find(e => e.courseId === cid && e.userId === uid).completedAt = null;
  try { assert.ok(Core.H(S1, uid).progress(cid, uid) < 100); } finally { S1.enrol.find(e => e.courseId === cid && e.userId === uid).completedAt = doneE.completedAt; }
});

test('site address: slips are repaired so links in emails work (scheme typed twice, missing colon, path, slash)', async () => {
  const n = Core.normSiteUrl;
  for (const [v, want] of [['https://https//lms.nbacademy.in', 'https://lms.nbacademy.in'], ['https//lms.nbacademy.in', 'https://lms.nbacademy.in'], ['https://https://lms.nbacademy.in/', 'https://lms.nbacademy.in'],
    ['lms.nbacademy.in', 'https://lms.nbacademy.in'], [' https://lms.nbacademy.in/login ', 'https://lms.nbacademy.in'], ['http://localhost:8080/', 'http://localhost:8080'], ['HTTPS://LMS.nbacademy.IN', 'https://lms.nbacademy.in'], ['', '']])
    assert.equal(n(v), want, v);
  assert.equal(n('not a site'), null); assert.equal(n('https://'), null);
  // repaired at start-up, with an audit line
  const S = {site:{url:'https://https//lms.nbacademy.in'}, users:[], cohorts:[], rules:[]};
  const out = Core.tidyData(S); assert.equal(S.site.url, 'https://lms.nbacademy.in'); assert.ok(out.some(x => /Site address corrected/.test(x)));
  // saved through the settings form
  const a = await login('admin'), keep = getState().site.url;
  try {
    let r = await op(a, 'siteSettings', {name:getState().site.name, tagline:getState().site.tagline, demo:getState().site.demo, url:'https://https//lms.nbacademy.in'}); assert.equal(r.status, 200, r.text);
    assert.equal(getState().site.url, 'https://lms.nbacademy.in');
    r = await op(a, 'siteSettings', {name:getState().site.name, tagline:getState().site.tagline, demo:getState().site.demo, url:'not a site'}); assert.equal(r.status, 400); assert.match(r.text, /should look like/);
    // the set-password link in the welcome email uses the clean address
    getState().site.url = 'https://https//lms.nbacademy.in';
    const r0 = await op(a, 'newUser', {firstname:'Link', lastname:'Check', username:'link.check', email:'link.check@example.com', welcome:true, personas:['learner']}); assert.equal(r0.status, 200, r0.text);
    const mail = getState().outbox.filter(m => m.to === 'link.check@example.com' && m.key === 'welcome').pop(); assert.ok(mail, 'welcome email queued');
    assert.match(mail.body + mail.html, /https:\/\/lms\.nbacademy\.in\/\?go=setpassword&(amp;)?id=/); assert.doesNotMatch(mail.body + mail.html, /https:\/\/https/);
  } finally { getState().site.url = keep; }
});

test('cloning a course: admins and content moderators get a draft copy with content but no people', async () => {
  const a = await login('admin'), src = getState().courses.find(c => c.id === 'c1');
  const srcMods = Object.values(getState().mods).filter(m => m.courseId === 'c1');
  // give the source something to check: a prerequisite link and an enrolment with progress
  const [m1, m2] = srcMods.filter(m => m.type !== 'label'); m2.requires = [m1.id];
  let r = await op(a, 'cloneCourse', {cid:'c1'}); assert.equal(r.status, 200, r.text);
  const S = getState(), cp = S.courses.find(c => c.id === r.json.result.id);
  assert.equal(cp.fullname, `${src.fullname} (copy)`); assert.equal(cp.shortname, `${src.shortname}-COPY`); assert.equal(cp.status, 'draft'); assert.equal(cp.catId, src.catId);
  assert.equal(cp.sections.length, src.sections.length); assert.deepEqual(cp.sections.map(s => s.name), src.sections.map(s => s.name));
  const cpMods = Object.values(S.mods).filter(m => m.courseId === cp.id);
  assert.equal(cpMods.length, src.sections.reduce((n, s) => n + s.mods.filter(id => S.mods[id]).length, 0), 'every activity copied');
  assert.ok(cpMods.every(m => !srcMods.some(x => x.id === m.id)), 'new activity ids');
  assert.deepEqual(cp.sections.flatMap(s => s.mods.map(id => S.mods[id].name)), src.sections.flatMap(s => s.mods.filter(id => S.mods[id]).map(id => S.mods[id].name)), 'same order');
  const q1 = srcMods.find(m => m.type === 'quiz' && m.questions?.length), q2 = q1 && cpMods.find(m => m.name === q1.name && m.type === 'quiz');
  if (q1) assert.equal(q2.questions.length, q1.questions.length, 'quiz questions copied');
  const c2 = cpMods.find(m => m.name === m2.name); assert.equal(S.mods[c2.requires[0]].courseId, cp.id, 'prerequisites point inside the copy');
  assert.equal(S.enrol.filter(e => e.courseId === cp.id).length, 0, 'nobody enrolled in the copy');
  assert.ok(S.audit.some(x => x.action === 'Course cloned'));
  // second clone gets a free short name; a taken one is refused; own name and category are kept
  r = await op(a, 'cloneCourse', {cid:'c1'}); assert.equal(r.json.result.shortname, `${src.shortname}-COPY-2`);
  r = await op(a, 'cloneCourse', {cid:'c1', shortname:src.shortname}); assert.equal(r.status, 400);
  const cat = S.categories.find(k => k.id !== src.catId) || S.categories[0];
  r = await op(a, 'cloneCourse', {cid:'c1', fullname:'Excel 2027', shortname:'XL27', catId:cat.id}); assert.equal(r.status, 200);
  const named = getState().courses.find(c => c.id === r.json.result.id); assert.equal(named.fullname, 'Excel 2027'); assert.equal(named.shortname, 'XL27'); assert.equal(named.catId, cat.id);
  // content moderators can; trainers and learners cannot
  const r0 = await op(a, 'newUser', {firstname:'Mo', lastname:'Derator', username:'clone.mod', email:'clone.mod@example.com', welcome:false, password:'Pass@2026', personas:['moderator']}); assert.equal(r0.status, 200, r0.text);
  Object.assign(getState().users.find(x => x.id === r0.json.result.id), {mustChangePassword:false, termsAccepted:99, prefsSet:true});
  if (!getState().sysroles.some(x => x.userId === r0.json.result.id && x.roleId === 'moderator')) getState().sysroles.push({id:'sr_clone', userId:r0.json.result.id, roleId:'moderator', ctx:null});
  assert.equal((await op(await login('clone.mod', 'Pass@2026'), 'cloneCourse', {cid:'c1'})).status, 200, 'moderator');
  assert.equal((await op(await login('rohan'), 'cloneCourse', {cid:'c1'})).status, 403, 'trainer');
  assert.equal((await op(await login('asha'), 'cloneCourse', {cid:'c1'})).status, 403, 'learner');
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views-course.js'), 'utf8'); assert.match(ui, /h\.isAdmin\(\) \|\| h\.isModerator\(\) \? `<button class="btn" type="button" data-act="cloneCourse"/);
  delete m2.requires;
});

test('import sections from another course: copies go to the end, the source is unchanged, editors of both only', async () => {
  const a = await login('admin'), S = getState(), from = S.courses.find(c => c.id === 'c3'), to = S.courses.find(c => c.id === 'c1');
  const pick = from.sections.filter(s => s.mods.some(id => S.mods[id])).slice(0, 2); assert.ok(pick.length >= 1);
  const fromBefore = JSON.stringify(from.sections), toCount = to.sections.length, srcModCount = Object.values(S.mods).filter(m => m.courseId === 'c3').length;
  const r = await op(a, 'importSections', {cid:'c1', from:'c3', sids:pick.map(s => s.id)}); assert.equal(r.status, 200, r.text);
  const S2 = getState(), t2 = S2.courses.find(c => c.id === 'c1'), added = t2.sections.slice(toCount);
  assert.equal(added.length, pick.length); assert.deepEqual(added.map(s => s.name), pick.map(s => s.name), 'same names, same order, at the end');
  const want = pick.reduce((n, s) => n + s.mods.filter(id => S2.mods[id]).length, 0);
  assert.equal(r.json.result.activities, want); assert.equal(added.reduce((n, s) => n + s.mods.length, 0), want);
  for (const s of added) for (const id of s.mods) { assert.equal(S2.mods[id].courseId, 'c1'); assert.ok(!pick.some(p => p.mods.includes(id)), 'new ids'); for (const rq of S2.mods[id].requires || []) assert.equal(S2.mods[rq].courseId, 'c1'); }
  assert.deepEqual(added.flatMap(s => s.mods.map(id => S2.mods[id].name)), pick.flatMap(s => s.mods.filter(id => S2.mods[id]).map(id => S2.mods[id].name)));
  assert.equal(JSON.stringify(S2.courses.find(c => c.id === 'c3').sections), fromBefore, 'source course unchanged');
  assert.equal(Object.values(S2.mods).filter(m => m.courseId === 'c3').length, srcModCount);
  assert.ok(S2.audit.some(x => x.action === 'Sections imported'));
  assert.equal((await op(a, 'importSections', {cid:'c1', from:'c3', sids:[]})).status, 400, 'nothing chosen');
  assert.equal((await op(a, 'importSections', {cid:'c1', from:'c1', sids:[to.sections[0].id]})).status, 400, 'same course');
  assert.equal((await op(a, 'importSections', {cid:'c1', from:'c3', sids:['nope']})).status, 400, 'unknown section');
  assert.equal((await op(await login('asha'), 'importSections', {cid:'c1', from:'c3', sids:[pick[0].id]})).status, 403, 'learners cannot');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views-activities.js'), 'utf8'), /data-act="importSections"/);
});

test('move learners with their progress from a copy of a course back into the original', async () => {
  const a = await login('admin'), mk = async (u) => { const r = await op(a, 'newUser', {firstname:u, lastname:'Mover', username:u, email:u + '@example.com', welcome:false, password:'Pass@2026', personas:['learner']}); assert.equal(r.status, 200, r.text); return r.json.result.id; };
  let r = await op(a, 'cloneCourse', {cid:'c1', fullname:'Excel for Data Analysis (new)', shortname:'DA101-NEW'}); assert.equal(r.status, 200, r.text);
  const copy = r.json.result.id, S = getState(), modsOf = cid => Core.H(S, S.users[0].id).courseMods(cid);
  const pair = (type) => { const c = modsOf(copy).find(m => m.type === type), o = c && modsOf('c1').find(m => m.type === type && m.name === c.name); return [c, o]; };
  const [cPage, oPage] = pair('page'), [cQuiz, oQuiz] = pair('quiz');
  assert.ok(cPage && oPage && cQuiz && oQuiz);
  // rename one activity in the copy so it has no pair
  const lone = modsOf(copy).find(m => m.type === 'forum' && !m.news) || modsOf(copy).find(m => m.id !== cPage.id && m.id !== cQuiz.id && m.type !== 'label'); lone.name = 'Only in the copy';
  const u1 = await mk('mover.one'), u2 = await mk('mover.two');
  for (const u of [u1, u2]) { const e = await op(a, 'enrolUser', {cid:copy, userId:u, role:'student'}); assert.equal(e.status, 200, e.text); }
  const e2 = await op(a, 'enrolUser', {cid:'c1', userId:u2, role:'student'}); assert.ok(e2.status === 200 || /already/.test(e2.text));
  const St = getState(), t0 = Date.now();
  St.completion[u1 + ':' + cPage.id] = t0 - 5000;
  St.attempts.push({id:'a_mv1', cmid:cQuiz.id, userId:u1, state:'finished', answers:{}, start:t0 - 9000, finish:t0 - 8000, score:8, max:10});
  St.resume[u1 + ':' + cPage.id] = {seconds:130, completed:t0 - 5000};
  // u2 already has the page done in the original, and some time on it in the copy
  St.completion[u2 + ':' + oPage.id] = t0 - 90000; St.completion[u2 + ':' + cPage.id] = t0 - 1000;
  St.resume[u2 + ':' + oPage.id] = {seconds:20}; St.resume[u2 + ':' + cPage.id] = {seconds:125, completed:t0 - 1000};
  // preview changes nothing
  const before = JSON.stringify({e:St.enrol, c:St.completion, a:St.attempts.length});
  r = await op(a, 'mergeCourse', {from:copy, into:'c1', preview:true}); assert.equal(r.status, 200, r.text);
  const pv = r.json.result; assert.equal(pv.learners, 2); assert.equal(pv.alreadyEnrolled, 1); assert.ok(pv.records >= 4);
  assert.ok(pv.unmatched.some(m => m.name === 'Only in the copy'), 'renamed activity is reported');
  assert.equal(JSON.stringify({e:getState().enrol, c:getState().completion, a:getState().attempts.length}), before, 'preview changes nothing');
  assert.equal((await op(await login('rohan'), 'mergeCourse', {from:copy, into:'c1', preview:true})).status, 403, 'administrators only');
  // move
  r = await op(a, 'mergeCourse', {from:copy, into:'c1'}); assert.equal(r.status, 200, r.text);
  const S2 = getState();
  assert.ok(S2.enrol.some(e => e.courseId === 'c1' && e.userId === u1), 'u1 now in the original');
  assert.equal(S2.enrol.filter(e => e.courseId === 'c1' && e.userId === u2).length, 1, 'u2 not enrolled twice');
  assert.ok(!S2.enrol.some(e => e.courseId === copy && [u1, u2].includes(e.userId)), 'no longer in the copy');
  assert.equal(S2.completion[u1 + ':' + oPage.id], t0 - 5000, 'completion moved'); assert.equal(S2.completion[u1 + ':' + cPage.id], undefined);
  assert.equal(S2.attempts.find(x => x.id === 'a_mv1').cmid, oQuiz.id, 'quiz attempt moved');
  assert.equal(S2.resume[u1 + ':' + oPage.id].seconds, 130);
  assert.equal(S2.completion[u2 + ':' + oPage.id], t0 - 90000, 'earliest completion kept');
  assert.equal(S2.resume[u2 + ':' + oPage.id].seconds, 125, 'further-along progress kept');
  const h = Core.H(S2, u1); assert.ok(h.isDone(S2.mods[oPage.id], u1)); assert.ok(h.progress('c1', u1) > 0);
  assert.equal(S2.courses.find(c => c.id === copy).status, 'archived', 'copy archived');
  assert.ok(S2.audit.some(x => x.action === 'Learners moved between courses'));
  assert.equal((await op(a, 'mergeCourse', {from:copy, into:'c1'})).status, 400, 'nothing left to move');
});

test('server configuration moves learners from a copy into the original once at start-up, after a backup', async () => {
  const a = await login('admin');
  let r = await op(a, 'cloneCourse', {cid:'c3', fullname:'Python Fundamentals – NHT (new)', shortname:'TE110-NEW'}); assert.equal(r.status, 200, r.text);
  const copy = r.json.result.id;
  const r0 = await op(a, 'newUser', {firstname:'Start', lastname:'Up', username:'start.up', email:'start.up@example.com', welcome:false, password:'Pass@2026', personas:['learner']}); assert.equal(r0.status, 200, r0.text);
  const uid = r0.json.result.id; assert.equal((await op(a, 'enrolUser', {cid:copy, userId:uid, role:'student'})).status, 200);
  const S = getState(), cm = Core.H(S, uid).courseMods(copy).find(m => m.type === 'page'); S.completion[uid + ':' + cm.id] = Date.now();
  const backups = () => { const d = path.join(process.env.NB_DATA_DIR, 'backups'); return fs.existsSync(d) ? fs.readdirSync(d).filter(f => f.startsWith('before-moving-learners')).length : 0; };
  const nb = backups();
  getState().courses.find(c => c.id === 'c3').fullname = 'Python Fundamentals - NHT';
  // every administrator still has to change the starting password (what stopped the first version on the live server)
  const admins = getState().users.filter(u => u.admin || u.builtinAdmin), was = admins.map(u => u.mustChangePassword);
  admins.forEach(u => u.mustChangePassword = true);
  try {
    assert.doesNotThrow(() => mergeCoursesAtStart([{from:'Python Fundamentals - NHT (new)', into:'Python Fundamentals - NHT'}])); // dash typed differently: still found
    admins.forEach((u, i) => { const cur = getState().users.find(x => x.id === u.id); if (cur) cur.mustChangePassword = was[i]; });
    const S2 = getState();
    assert.ok(S2.enrol.some(e => e.courseId === 'c3' && e.userId === uid), 'moved into the original');
    assert.ok(!S2.enrol.some(e => e.courseId === copy && e.userId === uid));
    const om = Core.H(S2, uid).courseMods('c3').find(m => m.type === 'page' && m.name === cm.name); assert.ok(S2.completion[uid + ':' + om.id], 'progress moved');
    assert.equal(S2.courses.find(c => c.id === copy).status, 'archived');
    assert.equal(backups(), nb + 1, 'a backup was written first');
    assert.equal(Object.keys(S2.site.coursesMerged).length >= 1, true);
    // runs once: a later enrolment in the copy is left alone
    S2.courses.find(c => c.id === copy).status = 'published';
    assert.equal((await op(a, 'enrolUser', {cid:copy, userId:uid, role:'student'})).status, 200);
    mergeCoursesAtStart([{from:'Python Fundamentals - NHT (new)', into:'Python Fundamentals - NHT'}]);
    assert.ok(getState().enrol.some(e => e.courseId === copy && e.userId === uid), 'not run twice');
    // unknown names: nothing happens, tried again later
    mergeCoursesAtStart([{from:'No such course', into:'Python Fundamentals - NHT'}]);
    assert.ok(!Object.keys(getState().site.coursesMerged).some(k => k.startsWith('no such')));
  } finally { getState().courses.find(c => c.id === 'c3').fullname = 'Python Fundamentals'; }
  assert.ok(require('../server/site-admins.js').mergeCourses.some(x => x.from === 'CPMS Tenant Search - NHT (new)' && x.into === 'CPMS Tenant Search - NHT'));
});

test('only the latest attempt needs grading: grading it clears "Essay to grade" even if older attempts were never marked', async () => {
  const a = await login('admin'), sid = getState().courses.find(c => c.id === 'c1').sections[0].id;
  let r = await op(a, 'saveMod', {cid:'c1', sid, type:'quiz', name:'Explain twice', intro:'', visible:true, fields:{gradepass:0, timelimit:0, attempts:0}}); const mid = r.json.result.id;
  for (const text of ['First essay question', 'Second essay question']) assert.equal((await op(a, 'saveQuestion', {mid, q:{type:'essay', text, mark:5}})).status, 200);
  const [q1, q2] = getState().mods[mid].questions.map(q => q.id), asha = getState().users.find(u => u.username === 'asha'), cl = await login('asha');
  const take = async () => { const st = await op(cl, 'startQuiz', {mid}); assert.equal((await op(cl, 'submitQuiz', {aid:st.json.result.id, answers:{[q1]:'Answer one', [q2]:'Answer two'}})).status, 200); return st.json.result.id; };
  const first = await take(), second = await take();
  const rohan = getState().users.find(u => u.username === 'rohan'), queue = () => Core.H(getState(), rohan.id).gradingQueue().filter(x => x.a.cmid === mid).map(x => x.a.id);
  assert.deepEqual(queue(), [second], 'only the latest attempt is listed');
  assert.ok(getState().notifications.filter(n => n.go === 'review' && n.gid === first).every(n => n.read), 'reminders for the replaced attempt are done');
  const hr = Core.H(getState(), rohan.id), m = getState().mods[mid];
  assert.equal(hr.needsGrading(m), 1);
  const tr = await login('rohan');
  assert.equal((await op(tr, 'gradeEssay', {aid:second, qid:q1, mark:4})).status, 200);
  assert.deepEqual(queue(), [second], 'still listed: one of two answers marked');
  assert.equal((await op(tr, 'gradeEssay', {aid:second, qid:q2, mark:3})).status, 200);
  assert.deepEqual(queue(), [], 'fully graded latest attempt: nothing to grade');
  const h2 = Core.H(getState(), rohan.id); assert.equal(h2.needsGrading(getState().mods[mid]), 0); assert.equal(h2.toGrade(h2.latestAttempt(mid, asha.id)), false);
  assert.equal(getState().attempts.find(x => x.id === first).pending, true, 'the older attempt is left as it was (it can still be marked)');
  assert.equal((await op(tr, 'gradeEssay', {aid:first, qid:q1, mark:5})).status, 200, 'older attempts can still be marked');
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'views-activities.js'), 'utf8');
  assert.match(ui, /const last = h\.latestAttempt\(m\.id, s\.id\), pend = h\.toGrade\(last\);/); assert.match(ui, /still to grade in this attempt/);
});

test('one full name per person: forms and uploads take a full name, and stored first and last names are joined once', async () => {
  const a = await login('admin');
  // new user with a single full name
  let r = await op(a, 'newUser', {fullname:'  Ravi   Kumar Sharma ', username:'ravi.ks', email:'ravi.ks@example.com', welcome:false, personas:['learner']}); assert.equal(r.status, 200, r.text);
  let u = getState().users.find(x => x.id === r.json.result.id); assert.equal(u.firstname, 'Ravi Kumar Sharma'); assert.equal(u.lastname, '');
  assert.equal(Core.H(getState(), u.id).fullname(u), 'Ravi Kumar Sharma');
  assert.equal((await op(a, 'newUser', {fullname:'  ', username:'no.name', email:'no.name@example.com', welcome:false})).status, 400, 'a name is required');
  // older callers sending first and last name still work, and are joined
  r = await op(a, 'newUser', {firstname:'Old', lastname:'Style', username:'old.style', email:'old.style@example.com', welcome:false}); assert.equal(r.status, 200, r.text);
  u = getState().users.find(x => x.id === r.json.result.id); assert.equal(u.firstname, 'Old Style'); assert.equal(u.lastname, '');
  // editing a profile
  assert.equal((await op(a, 'updateProfile', {id:u.id, fullname:'Old Style Renamed', email:u.email})).status, 200);
  assert.equal(getState().users.find(x => x.id === u.id).firstname, 'Old Style Renamed');
  // uploads: the fullname column
  const v = Core.validateUserRows(getState(), 'username,Full Name,email\nfull.col,Meena Iyer,full.col@example.com\nempty.col,,empty.col@example.com');
  assert.deepEqual(v.errors, []); assert.equal(v.rows[0].fullname, 'Meena Iyer'); assert.deepEqual(v.rows[0].errors, []); assert.ok(v.rows[1].errors.includes('Full name is empty'));
  assert.ok(Core.validateUserRows(getState(), 'username,email\nx,x@example.com').errors.some(e => /fullname/.test(e)), 'a name column is required');
  // stored separately (people created before this change): joined once at start-up, logged
  const S = {site:{}, users:[{id:'x1', firstname:'Asha', lastname:'Verma'}, {id:'x2', firstname:'Solo', lastname:''}, {id:'x3', firstname:'No', lastname:'  '}], cohorts:[], rules:[]};
  const out = Core.tidyData(S);
  assert.deepEqual(S.users.map(x => [x.firstname, x.lastname]), [['Asha Verma', ''], ['Solo', ''], ['No', '']]);
  assert.ok(out.some(x => /Names joined into one full name for 1 user/.test(x)));
  assert.equal(Core.tidyData(S).some(x => /Names joined/.test(x)), false, 'nothing to do the second time');
  // emails: {firstname} still greets with the first word, {name} is the full name
  r = await op(a, 'newUser', {fullname:'Greeting Check Person', username:'greet.chk', email:'greet.chk@example.com', welcome:true, personas:['learner']}); assert.equal(r.status, 200, r.text);
  const mail = getState().outbox.filter(m => m.to === 'greet.chk@example.com' && m.key === 'welcome').pop(); assert.ok(mail);
  assert.match(mail.body, /^Hi Greeting,/, 'emails still greet by first name'); assert.equal(mail.toName, 'Greeting Check Person');
  const ui = f => fs.readFileSync(path.join(__dirname, '..', 'public', 'js', f), 'utf8');
  assert.doesNotMatch(ui('actions.js') + ui('actions-ext.js') + ui('views-main.js'), /name="lastname"/, 'no Last name fields left');
  assert.match(ui('actions.js'), /<label for="nu1">Full name<\/label>/);
  assert.match(ui('actions-ext.js'), /\['fullname', 'Full name, e\.g\. Ravi Kumar', 28\], \['email'/);
  // the user template's dropdowns are placed by column name, never by fixed letters (they once slid onto the password column)
  const xsrc = ui('actions-ext.js'), tcols = [...xsrc.slice(xsrc.indexOf('function userTemplate')).match(/const COLS = \[([\s\S]*?)\]\];\n/)[1].matchAll(/\['(\w+)', /g)].map(m => m[1]);
  assert.deepEqual(tcols.slice(0, 8), ['username', 'fullname', 'email', 'team', 'password', 'course1', 'role1', 'group1']);
  assert.match(xsrc, /dv\(rng\('team'\)/); assert.match(xsrc, /dv\(rng\('course' \+ k\)/); assert.match(xsrc, /dv\(rng\('role' \+ k\)/);
  assert.doesNotMatch(xsrc, /\[\['E', 'H', 'K'\]/, 'no fixed column letters');
  assert.match(ui('views-workspaces.js'), /<tfoot><tr class="total"><th scope="row">Total<\/th>[\s\S]*?\(C\.summarize\(rows\)\)/, 'the Analytics summary table ends with a Total row over all its rows');
});

test('HR courses: HRBP assigns by name and email, 7 days, reminders, certificate, temporary access ends, kept apart from everything else', async () => {
  const a = await login('admin'), cat = getState().categories[0].id;
  // an HRBP (granted by an administrator)
  let r = await op(a, 'newUser', {fullname:'Hema HRBP', username:'hema.hr', email:'hema.hr@example.com', welcome:false, password:'Pass@2026', personas:['hrbp']}); assert.equal(r.status, 200, r.text);
  const hrbpId = r.json.result.id; Object.assign(getState().users.find(u => u.id === hrbpId), {mustChangePassword:false, termsAccepted:99, prefsSet:true});
  assert.ok(getState().sysroles.some(x => x.userId === hrbpId && x.roleId === 'hrbp'));
  assert.ok(Core.H(getState(), hrbpId).personas().includes('hrbp'));
  const hr = await login('hema.hr', 'Pass@2026');
  // only administrators and content moderators build HR courses
  assert.equal((await op(hr, 'newCourse', {fullname:'POSH', shortname:'POSH', catId:cat, hr:true})).status, 403);
  r = await op(a, 'newCourse', {fullname:'Prevention of Sexual Harassment', shortname:'POSH-26', catId:cat, hr:true, selfenrol:true}); assert.equal(r.status, 200, r.text);
  const cid = r.json.result.id, S0 = getState(), c = S0.courses.find(x => x.id === cid);
  assert.equal(c.hr, true); assert.equal(c.selfenrol, false, 'HR courses are never self-enrol');
  const cert = Object.values(S0.mods).find(m => m.courseId === cid && m.type === 'certificate'); assert.ok(cert && cert.requireCompletion, 'a certificate is added automatically');
  const sid = c.sections[0].id;
  r = await op(a, 'saveMod', {cid, sid, type:'page', name:'Policy', intro:'', visible:true, fields:{content:'Read the policy.'}}); assert.equal(r.status, 200, r.text); const page = r.json.result.id;
  assert.equal((await op(hr, 'hrAssign', {cid, people:[{name:'X', email:'x@example.com'}]})).status, 400, 'drafts cannot be assigned');
  assert.equal((await op(a, 'publishCourse', {cid})).status, 200);
  // a trainer cannot assign
  assert.equal((await op(await login('rohan'), 'hrAssign', {cid, people:[{name:'X', email:'x@example.com'}]})).status, 403);
  // assign: one new employee (temporary account), one existing user, one bad row
  const asha = getState().users.find(u => u.username === 'asha'), t0 = Date.now();
  r = await op(hr, 'hrAssign', {cid, people:[{fullname:'Tara Menon', email:'Tara.Menon@corp.example', team:'Legal Sales'}, {name:'Asha Verma', email:asha.email}, {name:'Oops', email:'not-an-email'}]});
  assert.equal(r.status, 200, r.text); const res = r.json.result;
  assert.equal(res.created, 1); assert.equal(res.assigned, 2); assert.equal(res.skipped.length, 1);
  assert.ok(Math.abs(res.due - (t0 + 7 * 864e5)) < 60e3, 'due in exactly 7 days');
  const S1 = getState(), kavya = S1.users.find(u => u.email === 'tara.menon@corp.example');
  assert.ok(kavya && kavya.hrTemp && kavya.mustChangePassword); assert.equal(kavya.firstname, 'Tara Menon'); assert.equal(kavya.username, 'tara.menon');
  assert.equal(asha.hrTemp, undefined, 'existing accounts are not made temporary');
  const ek = S1.enrol.find(e => e.courseId === cid && e.userId === kavya.id); assert.ok(ek.hr && ek.assignedBy === hrbpId);
  const mk = S1.outbox.filter(m => m.to === 'tara.menon@corp.example' && m.key === 'hrAssigned').pop(); assert.ok(mk, 'assignment email');
  assert.match(mk.body, /setpassword/); assert.match(mk.body, /7 days/); assert.match(mk.body, /access to NB Academy ends after the due date/);
  const ma = S1.outbox.filter(m => m.to === asha.email && m.key === 'hrAssigned').pop(); assert.ok(ma); assert.doesNotMatch(ma.body, /setpassword/);
  // kept apart: a team lead / trainer / regular analytics do not see it; the learner sees their own
  const rohanSt = (await call('GET', '/api/state', null, await login('rohan'))).json.state;
  assert.ok(!rohanSt.courses.some(x => x.id === cid) && !rohanSt.enrol.some(e => e.courseId === cid) && !rohanSt.users.some(u => u.id === kavya.id), 'trainers see nothing of HR');
  const priyaSt = (await call('GET', '/api/state', null, await login('priya'))).json.state;
  assert.ok(!priyaSt.enrol.some(e => e.courseId === cid), 'team leads see nothing of HR');
  const ashaSt = (await call('GET', '/api/state', null, await login('asha'))).json.state;
  assert.ok(ashaSt.courses.some(x => x.id === cid) && ashaSt.enrol.some(e => e.courseId === cid && e.userId === asha.id), 'the learner sees their own');
  assert.ok(!ashaSt.users.some(u => u.id === kavya.id), 'learners do not see temporary accounts');
  const hA = Core.H(getState(), getState().users.find(u => u.username === 'admin').id);
  assert.ok(!Core.learnerRows(getState(), hA).some(x => x.c.id === cid || x.u.hrTemp), 'regular analytics leave HR out');
  assert.equal(Core.learnerRows(getState(), hA, {hr:true}).filter(x => x.c.id === cid).length, 2, 'HR analytics have it');
  const hrSt = (await call('GET', '/api/state', null, hr)).json.state;
  assert.ok(hrSt.courses.some(x => x.id === cid) && hrSt.users.some(u => u.id === kavya.id && u.hrTemp) && hrSt.enrol.filter(e => e.courseId === cid).length === 2, 'HRBPs see HR courses and people');
  assert.ok(Core.H(getState(), hrbpId).canView(cid) && !Core.H(getState(), hrbpId).canEdit(cid), 'HRBPs can look through but not edit');
  // a temporary account sees only its HR course and the people who run it, and cannot enrol in anything else
  Object.assign(getState().users.find(u => u.id === kavya.id), {mustChangePassword:false, termsAccepted:99, prefsSet:true});
  const tl = await login('tara.menon', 'Welcome@1'), tst = (await call('GET', '/api/state', null, tl)).json.state;
  assert.deepEqual(tst.courses.map(x => x.id), [cid], 'only the HR course');
  assert.ok(!tst.users.some(u => u.username === 'asha' || u.id === asha.id), 'not the staff directory'); assert.ok(tst.users.some(u => u.id === hrbpId), 'but the HRBP who assigned it');
  assert.equal((await op(tl, 'enrolMe', {cid:'c1'})).status, 403);
  // reminders at 2 days and 1 day, once each
  const S2 = getState(), e2 = id => S2.enrol.find(e => e.courseId === cid && e.userId === id);
  e2(kavya.id).due = Date.now() + 1.5 * 864e5; runTick(); runTick();
  assert.equal(getState().outbox.filter(m => m.to === 'tara.menon@corp.example' && m.key === 'hrReminder').length, 1, 'one reminder');
  getState().enrol.find(e => e.courseId === cid && e.userId === kavya.id).due = Date.now() + 0.5 * 864e5; runTick();
  assert.equal(getState().outbox.filter(m => m.to === 'tara.menon@corp.example' && m.key === 'hrReminder').length, 2, 'second reminder at 1 day');
  assert.equal(getState().outbox.filter(m => m.to === 'tara.menon@corp.example' && m.key === 'deadline').length, 0, 'no regular deadline emails');
  // Asha completes: certificate issued
  getState().completion[asha.id + ':' + page] = Date.now(); Core._.checkBadges(getState(), {now:() => Date.now(), uid:p => (p || 'x') + Math.random().toString(36).slice(2)}, asha.id, cid);
  assert.ok(getState().enrol.find(e => e.courseId === cid && e.userId === asha.id).completedAt);
  assert.ok(getState().certIssued.some(x => x.userId === asha.id && x.cmid === cert.id), 'certificate issued on completion');
  // the HR certificate design: corner shapes and red mark, "12 June, 2026" style date
  const hcode = getState().certIssued.find(x => x.userId === asha.id && x.cmid === cert.id).code, hpdf = await call('GET', `/cert/${hcode}.pdf`);
  assert.equal(hpdf.status, 200); const ptxt = hpdf.buf.toString('latin1');
  assert.match(ptxt, /\(Certificate of Completion\)/); assert.match(ptxt, /\(Asha Verma\)/); assert.match(ptxt, /\(Prevention of Sexual Harassment\)/);
  assert.ok(ptxt.includes(`(${Core.hrCertDate(Date.now())})`), 'date as "27 November, 2026"'); assert.match(ptxt, /0\.937 0\.251 0\.337 rg/, 'red % mark');
  assert.equal(Core.hrCertDate(Date.UTC(2026, 5, 11, 20, 0)), '12 June, 2026', 'Indian date: 1:30 am on 12 June IST');
  // due date passes: HRBP told about Kavya (not about Asha), Kavya's temporary access ends; Asha's account stays
  for (const e of getState().enrol.filter(e => e.courseId === cid)) e.due = Date.now() - 1000;
  runTick();
  const missed = getState().outbox.filter(m => m.to === 'hema.hr@example.com' && m.key === 'hrMissed');
  assert.equal(missed.length, 1); assert.match(missed[0].subject, /Tara Menon/);
  const k2 = getState().users.find(u => u.id === kavya.id); assert.equal(k2.suspended, true); assert.equal(k2.hrExpired, true);
  assert.ok(!getState().users.find(u => u.id === asha.id).suspended, 'permanent accounts stay');
  assert.ok(getState().enrol.some(e => e.courseId === cid && e.userId === kavya.id), 'records stay');
  assert.equal((await call('POST', '/api/login', {username:'tara.menon', password:'Welcome@1'})).status, 401, 'cannot sign in any more');
  runTick(); assert.equal(getState().outbox.filter(m => m.to === 'hema.hr@example.com' && m.key === 'hrMissed').length, 1, 'told once');
  // assigning again reopens the temporary account with a new 7 days
  r = await op(hr, 'hrAssign', {cid, people:[{name:'Tara Menon', email:'tara.menon@corp.example'}]}); assert.equal(r.status, 200); assert.equal(r.json.result.renewed, 1);
  assert.equal(getState().users.find(u => u.id === kavya.id).suspended, false);
  // someone who completed is skipped unless "again"
  r = await op(hr, 'hrAssign', {cid, people:[{name:'Asha', email:asha.email}]}); assert.equal(r.json.result.skipped.length, 1); assert.match(r.json.result.skipped[0].why, /Already completed/);
  // only administrators grant HRBP
  const mod = await op(hr, 'setPersonas', {userId:asha.id, personas:['learner', 'hrbp']}); assert.equal(mod.status, 403);
  // HR courses cannot be given out through the regular tools
  assert.equal((await op(a, 'assign', {kind:'course', id:cid, users:[asha.id], due:Date.now() + 864e5})).status, 400);
  const zoya = getState().users.find(u => u.username === 'zoya');
  r = await op(a, 'enrolUser', {cid, userId:zoya.id, role:'student'}); assert.equal(r.status, 400); assert.match(r.text, /HR Courses tab/);
  // a course with learners cannot switch between HR and regular
  r = await op(a, 'courseSettings', {cid, fullname:c.fullname, shortname:c.shortname, catId:cat, summary:'', visible:true, hr:false}); assert.equal(r.status, 400);
  // a date of joining puts people in the month and day batches of the course
  r = await op(hr, 'hrAssign', {cid, people:[{name:'Bina Batch', email:'bina.batch@corp.example', doj:'05/12/2026'}]}); assert.equal(r.status, 200, r.text);
  const bina = getState().users.find(u => u.email === 'bina.batch@corp.example');
  assert.deepEqual(getState().groups.filter(g => g.courseId === cid && g.members.includes(bina.id)).map(g => g.name).sort(), ['5 Dec 2026 joiners', 'Dec 2026 joiners']);
  // bulk upload: each row is checked before anything is assigned (same columns as the Google Sheet)
  const up = Core.hrUploadRows(getState(), [['Emp ID', 'Emp Email', 'Full Name', 'Date Of Joining', 'Course Name'], ['E9', 'new.one@corp.example', 'New One', '27/11/2026', ''], ['', asha.email, '', '', 'POSH-26'],
    ['', 'x@corp.example', 'X', '', 'Fire Safety'], ['', 'y@corp.example', 'Y', 'someday', ''], ['', 'z@corp.example', '', '', ''], ['', 'new.one@corp.example', 'New One', '', 'Prevention of Sexual Harassment'], ['', '', '', '', '']], {cid});
  assert.equal(up.rows.length, 6);
  assert.deepEqual(up.rows.map(r => r.errors.length ? r.errors[0].replace(/ \(.*$/, '') : 'ok'), ['ok', 'ok', '"Fire Safety" is not an HR course', 'Date of joining "someday" is not a date', 'Full Name is needed for someone new', 'Same person and course earlier in the file']);
  assert.equal(up.rows[0].cid, cid, 'empty Course Name: the chosen course'); assert.equal(up.rows[0].doj, '27 Nov 2026'); assert.equal(up.rows[1].existing, true); assert.equal(up.rows[1].name, 'Asha Verma');
  assert.match(Core.hrUploadRows(getState(), [['a', 'b']], {cid}).errors[0], /header row/);
  // add individually: Emp ID, team and date of joining are kept
  r = await op(hr, 'hrAssign', {cid, people:[{fullname:'Ishaan Solo', email:'ishaan.solo@corp.example', empId:'E777', team:'Legal Sales', doj:'2026-12-01'}]}); assert.equal(r.status, 200, r.text);
  const ish = getState().users.find(u => u.email === 'ishaan.solo@corp.example'); assert.equal(ish.empId, 'E777'); assert.equal(ish.doj, '1 Dec 2026');
  // Emp ID and date of joining reach HR staff (for HR Analytics and its download), not other people
  const hv = (await state(hr)).users.find(u => u.id === ish.id); assert.equal(hv.empId, 'E777'); assert.equal(hv.doj, '1 Dec 2026');
  const rv = (await state(await login('rohan'))).users.find(u => u.email === asha.email); assert.equal(rv?.doj, undefined);
  // Participants: the due date is fixed (7 days), roles do not change, and the HRBP can remind and remove learners
  r = await op(a, 'setDue', {cid, userId:kavya.id, due:Date.now() + 30 * 864e5}); assert.equal(r.status, 400); assert.match(r.text, /always due 7 days/);
  r = await op(a, 'changeRole', {cid, userId:kavya.id, role:'teacher'}); assert.equal(r.status, 400);
  r = await op(hr, 'nudge', {cid, users:[kavya.id]}); assert.equal(r.status, 200, r.text);
  r = await op(hr, 'unenrol', {cid, userId:kavya.id}); assert.equal(r.status, 200, r.text);
  assert.ok(!getState().enrol.some(e => e.courseId === cid && e.userId === kavya.id), 'removed by the HRBP');
  assert.equal((await op(hr, 'unenrol', {cid:'c1', userId:asha.id})).status, 403, 'but not from regular courses');
});

test('HR courses from a private Google Sheet: service account key, new rows assigned once, joining dates, problems reported', async () => {
  // a fake Google: token endpoint checks the signed JWT, Sheets API needs the token
  const {publicKey, privateKey} = crypto.generateKeyPairSync('rsa', {modulusLength:2048});
  const SID = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', serial = d => Math.floor((Date.now() + 330 * 6e4) / 864e5) + 25569 + d;
  let values = [['Emp ID', 'Emp Email', 'Full Name', 'Business Unit', 'Date Of Joining', 'Course Name'], ['E001', 'old.joiner@corp.example', 'Old Joiner', 'Sales', serial(-40), 'POSH Awareness']];
  const g = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => {
    const J = (st, o) => { res.writeHead(st, {'Content-Type':'application/json'}); res.end(JSON.stringify(o)); };
    if (req.url === '/token') { const jwt = new URLSearchParams(b).get('assertion').split('.'); const ok = crypto.verify('RSA-SHA256', Buffer.from(jwt[0] + '.' + jwt[1]), publicKey, Buffer.from(jwt[2], 'base64url'));
      const cl = JSON.parse(Buffer.from(jwt[1], 'base64url')); return ok && /spreadsheets\.readonly/.test(cl.scope) ? J(200, {access_token:'tok', expires_in:3600}) : J(400, {error:'invalid_grant'}); }
    if (req.headers.authorization !== 'Bearer tok') return J(401, {});
    return req.url.startsWith(`/v4/spreadsheets/${SID}/values/`) ? J(200, {values}) : J(404, {error:{message:'not found'}}); }); });
  await new Promise(r => g.listen(0, '127.0.0.1', r)); extras.push(g);
  process.env.NB_GOOGLE_TOKEN_URL = `http://127.0.0.1:${g.address().port}/token`; process.env.NB_SHEETS_API = `http://127.0.0.1:${g.address().port}`;
  const a = await login('admin'), hr = await login('hema'), key = JSON.stringify({type:'service_account', client_email:'nb-sheets@nb-academy.iam.gserviceaccount.com', private_key:privateKey.export({type:'pkcs8', format:'pem'}), token_uri:'https://oauth2.googleapis.com/token'});
  // only administrators add the key; it never reaches the browser
  assert.equal((await call('POST', '/api/hr-sheet/key', {key}, hr)).status, 403);
  assert.equal((await call('POST', '/api/hr-sheet/key', {key:'{"nope":1}'}, a)).status, 400);
  let r = await call('POST', '/api/hr-sheet/key', {key}, a); assert.equal(r.status, 200, r.text); assert.equal(r.json.email, 'nb-sheets@nb-academy.iam.gserviceaccount.com');
  assert.doesNotMatch(r.text, /PRIVATE KEY/); assert.equal((await state(hr)).hrSheetAccount, 'nb-sheets@nb-academy.iam.gserviceaccount.com');
  // the HRBP connects the sheet; trainers cannot
  assert.equal((await op(await login('rohan'), 'hrSheetSettings', {sheet:SID})).status, 403);
  assert.equal((await op(hr, 'hrSheetSettings', {sheet:'not a link'})).status, 400);
  r = await op(hr, 'hrSheetSettings', {sheet:`https://docs.google.com/spreadsheets/d/${SID}/edit#gid=0`}); assert.equal(r.status, 200, r.text);
  assert.equal(getState().site.hrSheet.sheetId, SID);
  // first read: rows already in the sheet are only recorded, nobody is emailed
  r = await call('POST', '/api/hr-sheet/sync', {}, hr); assert.equal(r.status, 200, r.text);
  assert.equal(r.json.result.recorded, 1); assert.equal(r.json.result.assigned.length, 0);
  assert.ok(!getState().users.some(u => u.email === 'old.joiner@corp.example'));
  // new rows: joined today (two courses), joins in 10 days, unknown course, bad date
  values = [...values, ['E101', 'neha.new@corp.example', 'Neha New', 'Ops', serial(0), 'HR-POSH, Code of Conduct'], ['E102', 'later@corp.example', 'Lata Later', '', serial(10), 'POSH Awareness'],
    ['E103', 'nocourse@corp.example', 'No Course', '', serial(0), 'Fire Safety'], ['E104', 'baddate@corp.example', 'Bad Date', '', 'soon', 'POSH Awareness'], ['', '', '', '', '', '']];
  // checking first changes nothing
  r = await call('POST', '/api/hr-sheet/sync', {preview:true}, hr); assert.equal(r.status, 200, r.text); assert.equal(r.json.result.assign.length, 2);
  assert.ok(!getState().users.some(u => u.email === 'neha.new@corp.example'), 'a check changes nothing');
  r = await call('POST', '/api/hr-sheet/sync', {}, hr); const res = r.json.result;
  assert.equal(res.assigned.length, 2, JSON.stringify(res)); assert.equal(res.waiting.length, 1); assert.equal(res.problems.length, 2);
  assert.ok(res.problems.some(p => /not an HR course/.test(p.why) && p.row === 5)); assert.ok(res.problems.some(p => /not a date/.test(p.why)));
  const neha = getState().users.find(u => u.email === 'neha.new@corp.example'); assert.ok(neha.hrTemp); assert.equal(neha.empId, 'E101'); assert.equal(neha.firstname, 'Neha New');
  assert.equal(getState().enrol.filter(e => e.userId === neha.id && e.hr).length, 2);
  assert.equal(getState().enrol.find(e => e.userId === neha.id).assignedBy, 'u_hema');
  const mails = () => getState().outbox.filter(m => m.to === 'neha.new@corp.example' && m.key === 'hrAssigned').length; assert.equal(mails(), 2);
  // read again: nothing twice, and the rows with problems are not retried until they change
  const audits = getState().audit.length;
  r = await call('POST', '/api/hr-sheet/sync', {}, hr); assert.equal(r.json.result.assigned.length, 0); assert.equal(mails(), 2); assert.equal(getState().audit.length, audits, 'quiet when nothing changes');
  values[4][5] = 'POSH Awareness';
  r = await call('POST', '/api/hr-sheet/sync', {}, hr); assert.equal(r.json.result.assigned.length, 1); assert.equal(r.json.result.assigned[0].who, 'nocourse@corp.example');
  // the joining day arrives
  values[3][4] = serial(0); r = await call('POST', '/api/hr-sheet/sync', {}, hr); assert.equal(r.json.result.assigned.length, 1);
  // the scheduler reads it too; switched off, it does not
  values.push(['E105', 'sched@corp.example', 'Sam Sched', '', '', 'POSH Awareness']); await syncHRSheet();
  assert.ok(getState().enrol.some(e => e.userId === getState().users.find(u => u.email === 'sched@corp.example')?.id));
  assert.equal((await op(hr, 'hrSheetSettings', {on:false})).status, 200); values.push(['E106', 'off@corp.example', 'Off', '', '', 'POSH Awareness']); await syncHRSheet();
  assert.ok(!getState().users.some(u => u.email === 'off@corp.example'));
  assert.equal((await call('POST', '/api/hr-sheet/sync', {}, hr)).status, 400);
  // privacy: the sheet settings and the list of rows done stay with HR staff
  assert.equal((await state(await login('asha'))).site.hrSheet, undefined); assert.equal((await state(hr)).site.hrSheet.done, undefined);
  // a sheet not shared with the service account says so
  r = await op(hr, 'hrSheetSettings', {sheet:'9ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ'}); assert.equal(r.status, 200);
  r = await call('POST', '/api/hr-sheet/sync', {}, hr); assert.equal(r.status, 400); assert.match(r.json.error, /Share it with nb-sheets@/);
  assert.match(getState().site.hrSheet.last.error, /Share it with/);
  // joining batches: the month and the day, in each course
  const nb = cid => getState().groups.filter(x => x.courseId === cid && x.members.includes(neha.id)).map(x => x.name).sort();
  const dd = Core.dayText(Core.sheetDay(serial(0))), mm = dd.replace(/^\d+ /, '');
  assert.deepEqual(nb('c_hr1'), [`${dd} joiners`, `${mm} joiners`].sort()); assert.deepEqual(nb('c_hr2'), [`${dd} joiners`, `${mm} joiners`].sort());
  assert.equal(neha.doj, dd);
  assert.ok((await state(hr)).groups.some(g => g.courseId === 'c_hr1' && g.name === `${mm} joiners`), 'HRBPs see the batches of HR courses');
  // dates as people type them
  for (const [v, want] of [['27/11/2026', 20261127], ['2026-11-27', 20261127], ['27-Nov-2026', 20261127], ['27 November 2026', 20261127], ['Nov 27, 2026', 20261127], [46353, 20261127], ['31/02/2026', null], ['tomorrow', null]]) assert.equal(Core.sheetDay(v), want, String(v));
});

test('Upload users: a doj column puts learners in the joining batches (month and day) of their courses', async () => {
  const a = await login('admin'), c1 = getState().courses.find(c => c.id === 'c1');
  const csv = `username,fullname,email,course1,role1,course2,role2,Date of Joining\nbatch.one,Batch One,batch.one@example.com,${c1.shortname},Learner,,,27/11/2026\nbatch.two,Batch Two,batch.two@example.com,${c1.shortname},Learner,,,2026-12-03\nbatch.bad,Batch Bad,batch.bad@example.com,${c1.shortname},Learner,,,someday`;
  const r = await op(a, 'uploadUsers', {csv, welcome:false}); assert.equal(r.status, 200, r.text);
  assert.equal(r.json.result.created, 2); assert.match(r.json.result.errors.join(' '), /not a date/);
  const S = getState(), u1 = S.users.find(u => u.username === 'batch.one'), u2 = S.users.find(u => u.username === 'batch.two');
  const of = u => S.groups.filter(g => g.courseId === 'c1' && g.members.includes(u.id)).map(g => g.name).sort();
  assert.deepEqual(of(u1), ['27 Nov 2026 joiners', 'Nov 2026 joiners']); assert.deepEqual(of(u2), ['3 Dec 2026 joiners', 'Dec 2026 joiners']);
  assert.equal(u1.doj, '27 Nov 2026');
  assert.equal(S.groups.filter(g => g.courseId === 'c1' && g.name === 'Nov 2026 joiners').length, 1, 'one batch per month');
});

test('the server tells open tabs which version it runs, so they can offer a reload after an update', async () => {
  const v = await call('GET', '/api/version'); assert.equal(v.status, 200); assert.match(v.json.build, /^[0-9a-f]{12}$/);
  assert.equal(v.headers.get('cache-control'), 'no-store');
  assert.equal((await call('GET', '/api/site')).json.build, v.json.build);
});

test('email links typed as "https//…" are repaired: in saved templates, at start-up and in every email sent', async () => {
  for (const [v, want] of [['https//lms.nbacademy.in/', 'https://lms.nbacademy.in/'], ['Go to http//x.in/a', 'Go to http://x.in/a'], ['https:/lms.nbacademy.in', 'https://lms.nbacademy.in'], ['https://ok.in', 'https://ok.in'], ['<a href="https//a.in">', '<a href="https://a.in">'], ['https// space', 'https// space']]) assert.equal(Core.fixLinks(v), want, v);
  const a = await login('admin');
  let r = await op(a, 'saveTemplate', {key:'assigned', subject:'{course}', body:'Hi {firstname}, open https//lms.nbacademy.in/help', email:true, inapp:true}); assert.equal(r.status, 200, r.text);
  assert.equal(getState().site.templates.assigned.body, 'Hi {firstname}, open https://lms.nbacademy.in/help');
  // a template saved earlier with the slip: the email still goes out right, and start-up repairs the template
  getState().site.templates.assigned.body = 'See https//lms.nbacademy.in/help';
  const m = Core.renderEmail(getState(), 'assigned', {firstname:'A', course:'C', link:'https://x.in/?go=c'});
  assert.ok(!/https\/\//.test(m.text + m.html)); assert.match(m.html, /href="https:\/\/lms\.nbacademy\.in\/help"/);
  Core.tidyData(getState(), {now:() => Date.now(), uid:p => p + Date.now()}); assert.equal(getState().site.templates.assigned.body, 'See https://lms.nbacademy.in/help');
  await op(a, 'saveTemplate', {key:'assigned', reset:true});
});

test('big uploads stay fast: one starting-password hash, pages for thousands of people, no queued email dropped', async () => {
  const a = await login('admin'), c1 = getState().courses.find(c => c.id === 'c1');
  const rows = ['username,fullname,email,course1,role1']; for (let i = 0; i < 300; i++) rows.push(`load.u${i},Load User ${i},load.u${i}@corp.example,${c1.shortname},Learner`);
  let t = Date.now(); const r = await op(a, 'uploadUsers', {csv:rows.join('\n'), welcome:false}); const ms = Date.now() - t;
  assert.equal(r.status, 200, r.text); assert.equal(r.json.result.created, 300); assert.ok(ms < 5000, `300 users uploaded in ${ms} ms`);
  const made = getState().users.filter(u => u.username.startsWith('load.u'));
  assert.equal(new Set(made.map(u => u.pwhash)).size, 1, 'the starting password is hashed once'); assert.ok(made.every(u => u.mustChangePassword));
  assert.equal((await call('POST', '/api/login', {username:'load.u7', password:'Welcome@1'})).status, 200, 'and still works for signing in');
  // an administrator's page data with 3,000+ people (it took 34 s at 2,000 before the indexes)
  const S = getState(), add = []; for (let i = 0; i < 2700; i++) add.push({...made[0], id:'u_load' + i, username:'loadx' + i, email:`loadx${i}@corp.example`});
  S.users.push(...add); add.forEach((u, i) => S.enrol.push({id:'e_load' + i, courseId:'c1', userId:u.id, role:'student', time:Date.now()}));
  try {
    t = Date.now(); const V = Core.view(S, 'u1'); const vms = Date.now() - t; assert.ok(V.users.length > 3000); assert.ok(vms < 3000, `admin view for 3,000+ people in ${vms} ms`);
    const tr = getState().users.find(u => u.username === 'rohan'); t = Date.now(); Core.view(S, tr.id); assert.ok(Date.now() - t < 3000, 'trainer view too');
    assert.ok(Core.H(S, tr.id).trainerScope().has('u_load5'), 'trainer scope still lists the course learners');
  } finally { S.users = S.users.filter(u => !u.id.startsWith('u_load')); S.enrol = S.enrol.filter(e => !e.id.startsWith('e_load')); }
  // a learner's data stays small in large courses: staff, own group and themselves, and only the people their data mentions
  try {
    S.users.push(...add); add.forEach((u, i) => S.enrol.push({id:'e_load' + i, courseId:'c1', userId:u.id, role:'student', time:Date.now()}));
    const plain = made[1], tr = S.users.find(u => u.username === 'rohan');
    const LV = Core.view(S, plain.id), lsize = JSON.stringify(LV).length;
    assert.ok(lsize < 400000, `learner data ${lsize} bytes `); assert.ok(!LV.users.some(u => u.id === 'u_load9'), 'not every classmate');
    assert.ok(LV.users.some(u => u.id === tr.id), 'staff still there'); assert.ok(LV.enrol.some(e => e.courseId === 'c1' && e.userId === tr.id));
    assert.ok(LV.courses.find(c => c.id === 'c1').learnerCount > 2700, 'learner count still known');
    const TV = Core.view(S, tr.id); assert.ok(TV.enrol.filter(e => e.courseId === 'c1').length > 2700, 'trainers see everyone');
  } finally { S.users = S.users.filter(u => !u.id.startsWith('u_load')); S.enrol = S.enrol.filter(e => !e.id.startsWith('e_load')); }
  // trimming the email list never drops one still waiting to be sent
  const ob = getState().outbox;
  for (let i = 0; i < 3005; i++) ob.push({id:'m_load' + i, to:`q${i}@corp.example`, subject:'s', body:'b', status:i < 2 ? 'sent' : 'queued', time:Date.now()});
  await op(a, 'nudge', {cid:'c1', users:[getState().users.find(u => u.username === 'asha').id]});
  assert.equal(getState().outbox.filter(m => String(m.id).startsWith('m_load') && m.status === 'sent').length, 0, 'sent ones go first'); assert.equal(getState().outbox.filter(m => String(m.id).startsWith('m_load') && m.status === 'queued').length, 3003, 'queued emails kept');
  getState().outbox.splice(0, getState().outbox.length, ...getState().outbox.filter(m => !String(m.id).startsWith('m_load')));
  // page data is gzipped for browsers that accept it
  const gz = await new Promise((res, rej) => http.get(base + '/api/site', {headers:{'Accept-Encoding':'gzip', 'X-NB-Request':'1'}}, r => { const ch = []; r.on('data', d => ch.push(d)); r.on('end', () => res({enc:r.headers['content-encoding'], buf:Buffer.concat(ch)})); }).on('error', rej));
  if (gz.buf.length > 2048 || gz.enc) { assert.equal(gz.enc, 'gzip'); assert.ok(JSON.parse(zlib.gunzipSync(gz.buf)).site); }
  const big = await new Promise((res, rej) => http.get(base + '/api/state', {headers:{'Accept-Encoding':'gzip', Cookie:a, 'X-NB-Request':'1'}}, r => { const ch = []; r.on('data', d => ch.push(d)); r.on('end', () => res({enc:r.headers['content-encoding'], buf:Buffer.concat(ch)})); }).on('error', rej));
  assert.equal(big.enc, 'gzip'); assert.ok(JSON.parse(zlib.gunzipSync(big.buf)).state.users.length > 100);
  // failed emails: all sent again at once (administrators only)
  getState().outbox.push({id:'m_fail1', to:'f1@corp.example', subject:'s', body:'b', status:'failed', tries:3, error:'550', time:Date.now()}, {id:'m_fail2', to:'f2@corp.example', subject:'s', body:'b', status:'failed', tries:3, error:'550', time:Date.now()});
  assert.equal((await op(await login('rohan'), 'retryFailedEmails', {})).status, 403);
  const rr = await op(a, 'retryFailedEmails', {}); assert.equal(rr.status, 200, rr.text); assert.equal(rr.json.result.n, 2);
  assert.ok(getState().outbox.filter(m => m.id.startsWith?.('m_fail')).every(m => m.status === 'queued' && m.tries === 0 && !m.error));
  getState().outbox.splice(0, getState().outbox.length, ...getState().outbox.filter(m => !String(m.id).startsWith('m_fail')));
});

test('a due date for every learner of a course, once, from server/site-admins.js (setDue)', async () => {
  const S = getState(), c = S.courses.find(x => x.id === 'c1'), learners = S.enrol.filter(e => e.courseId === 'c1' && e.role === 'student'), staff = S.enrol.find(e => e.courseId === 'c1' && e.role !== 'student');
  assert.ok(learners.length > 0); const staffDue = staff?.due;
  learners[0].lockNotified = true; learners[0].remindersSent = ['7d'];
  setDueAtStart([{course:c.shortname.toLowerCase(), due:'2026-12-17'}, {course:'No such course', due:'2026-12-17'}]);
  const want = Date.UTC(2026, 11, 17, 18, 29);   // 17 Dec 2026 23:59 in India
  assert.ok(learners.every(e => e.due === want), 'every learner'); assert.equal(learners[0].lockNotified, false); assert.deepEqual(learners[0].remindersSent, []);
  if (staff) assert.equal(staff.due, staffDue, 'trainers untouched');
  assert.ok(S.audit.some(a => a.action === 'Due date changed for all learners' && a.target === c.shortname));
  learners[0].due = 1; setDueAtStart([{course:c.shortname, due:'2026-12-17'}]); assert.equal(learners[0].due, 1, 'once only');
  setDueAtStart([{course:c.shortname, due:'2026-12-17', run:2}]); assert.equal(learners[0].due, want, 'a new run applies it again (people enrolled since included)');
  // two courses with the same full name (e.g. a clone): both get it, archived ones do not
  const twin = {...c, id:'c_twin', shortname:'TWIN-1', status:'published'}, arch = {...c, id:'c_arch', shortname:'ARCH-1', status:'archived'}; S.courses.push(twin, arch);
  S.enrol.push({id:'e_twin', courseId:'c_twin', userId:learners[0].userId, role:'student', time:Date.now()}, {id:'e_arch', courseId:'c_arch', userId:learners[0].userId, role:'student', time:Date.now()});
  try { setDueAtStart([{course:c.fullname, due:'2026-12-18'}]); assert.equal(S.enrol.find(e => e.id === 'e_twin').due, Date.UTC(2026, 11, 18, 18, 29)); assert.equal(S.enrol.find(e => e.id === 'e_arch').due, undefined); }
  finally { S.courses = S.courses.filter(x => !['c_twin', 'c_arch'].includes(x.id)); S.enrol = S.enrol.filter(e => !['e_twin', 'e_arch'].includes(e.id)); }
  assert.ok(!Object.keys(S.site.dueSet).some(k => k.startsWith('no such course')), 'an unknown course is tried again later');
});

test('emails go out in batches over one sign-in; "try later" (454) pauses sending and nothing is marked failed', async () => {
  const {sendMany} = require('../server/mailer.js');
  let auths = 0, mode = 'ok'; const got = [];
  const smtp = net.createServer(sock => {
    let data = false, buf = ''; sock.write('220 smtp.gmail.com ESMTP\r\n');
    sock.on('data', d => { buf += d.toString(); let i; while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (data) { if (line === '.') { data = false; sock.write('250 2.0.0 OK\r\n'); } else got[got.length - 1] += line + '\n'; continue; }
      if (/^EHLO/i.test(line)) sock.write('250-smtp.gmail.com\r\n250 AUTH LOGIN PLAIN\r\n');
      else if (/^AUTH PLAIN/i.test(line)) { auths++; sock.write(mode === 'tempauth' ? '454 4.7.0 https://support.google.com/a/answer/6140680#tempauth 2adb3069b0e04 - gsmtp\r\n' : '235 2.7.0 Accepted\r\n'); }
      else if (/^MAIL/i.test(line)) sock.write('250 OK\r\n');
      else if (/^RCPT/i.test(line)) sock.write(/bad@/.test(line) ? '550 5.1.1 The email account that you tried to reach does not exist\r\n' : '250 OK\r\n');
      else if (/^RSET/i.test(line)) sock.write('250 OK\r\n');
      else if (/^DATA/i.test(line)) { data = true; got.push(''); sock.write('354 Go ahead\r\n'); }
      else if (/^QUIT/i.test(line)) { sock.write('221 bye\r\n'); sock.end(); } } });
  });
  await new Promise(r => smtp.listen(0, '127.0.0.1', r)); extras.push(smtp);
  const cfg = {enabled:true, host:'127.0.0.1', port:smtp.address().port, secure:false, user:'learning@nobroker.in', pass:'p', from:'NB Academy <learning@nobroker.in>'};
  const mk = to => ({to, toName:'', subject:'Hello', body:'Hi', html:'<p>Hi</p>'});
  const r = await sendMany(cfg, [mk('a@corp.example'), mk('bad@corp.example'), mk('c@corp.example')]);
  assert.deepEqual(r.map(x => x.ok), [true, false, true], 'a refused address does not stop the others'); assert.match(r[1].error, /550/); assert.equal(r[1].temporary, false);
  assert.equal(auths, 1, 'one sign-in for the batch'); assert.equal(got.length, 2);
  // through the queue: one sign-in per batch of 25, and Google's "too many sign-ins" keeps the emails queued and pauses sending
  const S = getState(), saved = {...S.site.email}; Object.assign(S.site.email, cfg); mailPause(0, true);
  const ids = []; for (let i = 0; i < 30; i++) { const id = 'm_b' + i; ids.push(id); S.outbox.push({id, to:`p${i}@corp.example`, toName:'', subject:'s', body:'b', status:'queued', time:Date.now()}); }
  const mine = () => S.outbox.filter(m => ids.includes(m.id));
  const parked = S.outbox.filter(m => m.status === 'queued' && !ids.includes(m.id)); parked.forEach(m => { m.status = 'parked'; });
  try {
    auths = 0; await deliverMail(); assert.equal(auths, 1); assert.equal(mine().filter(m => m.status === 'sent').length, 25);
    mode = 'tempauth'; auths = 0; await deliverMail();
    const rest = mine().filter(m => m.status !== 'sent'); assert.equal(rest.length, 5);
    assert.ok(rest.every(m => m.status === 'queued' && !(m.tries > 0)), 'not counted as failures'); assert.match(rest[0].error, /454 4\.7\.0/);
    assert.ok(mailPause() > Date.now() + 5 * 6e4, 'sending pauses about 10 minutes');
    auths = 0; await deliverMail(); assert.equal(auths, 0, 'nothing tried while paused');
    const ms = (await state(await login('admin'))).mailStatus; assert.ok(ms.pausedUntil > Date.now()); assert.match(ms.why, /454/); assert.equal(ms.queued >= 5, true, 'the Email log says why and until when');
    // refused again: waits longer (backing off instead of provoking the mail service)
    mailPause(1); const first = await (async () => { await deliverMail(); return mailPause() - Date.now(); })();
    mailPause(Date.now() - 1); await deliverMail(); assert.ok(mailPause() - Date.now() > first + 5 * 6e4, 'second pause longer than the first');
    assert.equal((await call('POST', '/api/mail/now', {}, await login('rohan'))).status, 403);
    mode = 'ok'; mailPause(0, true); await deliverMail(); assert.equal(mine().filter(m => m.status === 'sent').length, 30, 'sent once Google allows it again');
  } finally { parked.forEach(m => { m.status = 'queued'; }); Object.assign(S.site.email, saved); mailPause(0, true); S.outbox.splice(0, S.outbox.length, ...S.outbox.filter(m => !ids.includes(m.id))); }
});

test('Help center: a learner chats with the administrators; each sees only what they should', async () => {
  const learner = await login('asha'), other = await login('rohan'), a = await login('admin');
  const notes = uid => getState().notifications.filter(n => n.userId === uid && n.go === 'helpcenter');
  const admins = getState().users.filter(u => !u.suspended && Core.H(getState(), u.id).isAdmin()), admin1 = admins[0];
  const asha = getState().users.find(u => u.username === 'asha');
  assert.equal((await op(learner, 'supportSend', {text:'  '})).status, 400);
  let r = await op(learner, 'supportSend', {text:'The handbook does not open on my phone', page:'Google Sheets - Handbook (Google Sheets - Basics)'});
  assert.equal(r.status, 200, r.text); assert.ok(r.json.result.tid); assert.equal(r.json.state, undefined, 'answer only, no page data');
  const tid = r.json.result.tid, n1 = notes(admin1.id).length; assert.ok(n1 >= 1, 'administrators are told');
  await op(learner, 'supportSend', {text:'It keeps loading'}); assert.equal(notes(admin1.id).length, n1, 'one notification until they read it');
  // the learner sees their conversation only; another person sees nothing of it
  let sv = (await call('GET', '/api/support', null, learner)).json.support; assert.equal(sv.agent, false); assert.equal(sv.threads.length, 1); assert.equal(sv.msgs.length, 2); assert.equal(sv.msgs[0].page, 'Google Sheets - Handbook (Google Sheets - Basics)');
  assert.ok(!sv.people.some(p => p.email), 'no email addresses for learners');
  await op(other, 'supportSend', {text:'Mine', tid}); const ov = (await call('GET', '/api/support', null, other)).json.support;
  assert.ok(ov.threads.every(t => t.userId !== asha.id) && !ov.msgs.some(m => m.tid === tid), 'a reply with someone else\'s conversation id goes to their own conversation');
  // administrators see every conversation, reply, and the learner is told once
  const av = (await call('GET', '/api/support', null, a)).json.support; assert.equal(av.agent, true); assert.ok(av.threads.length >= 2); assert.ok(av.unread >= 2);
  assert.ok(av.people.find(p => p.id === asha.id).email);
  r = await op(a, 'supportSend', {text:'Please try again now', tid}); assert.equal(r.status, 200, r.text);
  assert.equal(notes(asha.id).length, 1); await op(a, 'supportSend', {text:'And reload', tid}); assert.equal(notes(asha.id).length, 1);
  sv = (await call('GET', '/api/support', null, learner)).json.support; assert.equal(sv.unread, 1); assert.ok(sv.people.find(p => p.agent));
  await op(learner, 'supportRead', {tid}); sv = (await call('GET', '/api/support', null, learner)).json.support; assert.equal(sv.unread, 0); assert.ok(notes(asha.id).every(n => n.read));
  // only administrators resolve; writing again reopens it and tells them again
  assert.equal((await op(learner, 'supportStatus', {tid, status:'resolved'})).status, 403);
  await op(a, 'supportStatus', {tid, status:'resolved'}); assert.equal(getState().supportThreads.find(t => t.id === tid).status, 'resolved');
  await op(a, 'supportRead', {tid}); const before = notes(admin1.id).length;
  await op(learner, 'supportSend', {text:'Back again'}); assert.equal(getState().supportThreads.find(t => t.id === tid).status, 'open'); assert.ok(notes(admin1.id).length > before);
  assert.equal((await op(learner, 'supportSend', {text:'x'.repeat(2001)})).status, 400);
});

test('file and SCORM access is checked quickly (not by building the whole page data) and still follows the same rules', async () => {
  const S = getState(), c1 = S.courses.find(c => c.id === 'c1'), sec = c1.sections[0];
  const f = {id:'f_fast', name:'handbook.pdf', type:'application/pdf', size:10, owner:'u1', time:Date.now()}; S.files.push(f);
  const m = {id:'m_fast', courseId:'c1', sectionId:sec.id, type:'file', name:'Handbook', fileId:'f_fast', visible:true}; S.mods[m.id] = m; sec.mods = [...(sec.mods || []), m.id];
  const asha = S.users.find(u => u.username === 'asha'), outsider = S.users.find(u => !S.enrol.some(e => e.userId === u.id && e.courseId === 'c1') && !Core.H(S, u.id).isAdmin() && !u.suspended && !Core.H(S, u.id).has('course:view', 'c1'));
  try {
    assert.equal(Core.canReadFile(S, asha.id, 'f_fast'), true, 'enrolled learner');
    if (outsider) assert.equal(Core.canReadFile(S, outsider.id, 'f_fast'), false, 'not enrolled: no');
    m.visible = false; assert.equal(Core.modAccess(S, asha.id, m), false, 'hidden activity: no'); assert.equal(Core.canReadFile(S, asha.id, 'f_fast'), Core.view(S, asha.id).files.some(x => x.id === 'f_fast'), 'same answer as the page data');
    m.visible = true;
    // speed with thousands of people on the site
    const add = []; for (let i = 0; i < 3000; i++) add.push({...asha, id:'u_fast' + i, username:'fast' + i, email:`fast${i}@corp.example`});
    S.users.push(...add); add.forEach((u, i) => S.enrol.push({id:'e_fast' + i, courseId:'c1', userId:u.id, role:'student', time:Date.now()}));
    let t = Date.now(); for (let i = 0; i < 50; i++) assert.ok(Core.canReadFile(S, 'u_fast' + i, 'f_fast')); const ms = Date.now() - t;
    assert.ok(ms < 500, `50 file checks in ${ms} ms (was a whole page data build each)`);
  } finally { S.users = S.users.filter(u => !u.id.startsWith('u_fast')); S.enrol = S.enrol.filter(e => !e.id.startsWith('e_fast')); delete S.mods.m_fast; sec.mods = (sec.mods || []).filter(x => x !== 'm_fast'); S.files = S.files.filter(x => x.id !== 'f_fast'); }
});

test('large files upload in pieces, in parallel and in any order, and are joined on the server', async () => {
  const a = await login('admin'), piece = 256 * 1024;
  const data = Buffer.alloc(piece * 2 + 1234); for (let i = 0; i < data.length; i++) data[i] = (i * 31 + 7) & 255;
  let r = await call('POST', '/api/upload/start', {name:'Big package.zip', type:'application/zip', size:data.length, piece}, a);
  assert.equal(r.status, 200, r.text); const {id, pieces} = r.json; assert.equal(pieces, 3);
  const put = (i, buf, who = a) => call('POST', `/api/upload/piece?id=${id}&index=${i}`, buf || data.subarray(i * piece, Math.min(data.length, (i + 1) * piece)), who, {'Content-Type':'application/octet-stream'});
  assert.equal((await call('POST', `/api/upload/finish?id=${id}`, {}, a)).status, 400, 'cannot finish before all pieces arrive');
  const rs = await Promise.all([put(2), put(0)]); rs.forEach(x => assert.equal(x.status, 200, x.text)); // out of order, at the same time
  assert.equal((await put(0)).status, 200, 'a repeated piece (a retry) is fine');
  assert.equal((await put(1, Buffer.alloc(10))).status, 400, 'a piece of the wrong size is refused');
  assert.equal((await put(1, null, await login('asha'))).status, 404, 'another user cannot add to this upload');
  r = await call('POST', `/api/upload/finish?id=${id}`, {}, a); assert.match(r.json.error, /missing 1 piece/);
  assert.equal((await put(1)).status, 200);
  r = await call('POST', `/api/upload/finish?id=${id}`, {}, a); assert.equal(r.status, 200, r.text);
  const f = r.json.result; assert.equal(f.size, data.length); assert.equal(f.name, 'Big package.zip');
  assert.ok(fs.readFileSync(_store().filePath(f.id)).equals(data), 'the joined file is identical');
  // Cancelling removes the partial file
  r = await call('POST', '/api/upload/start', {name:'x.bin', size:piece * 2, piece}, a); const id2 = r.json.id;
  assert.equal((await call('POST', `/api/upload/abort?id=${id2}`, {}, a)).status, 200);
  assert.equal((await call('POST', `/api/upload/piece?id=${id2}&index=0`, data.subarray(0, piece), a, {'Content-Type':'application/octet-stream'})).status, 404);
  assert.equal((await call('POST', '/api/upload/start', {name:'huge', size:5e12, piece}, a)).status, 413);
});

test('Learners no longer see a course Participants list (role and existing sites, once); trainers still do', async () => {
  const S = getState(); assert.equal(Core.H(S, 'u4').has('course:viewparticipants', 'c1'), false, 'learner');
  assert.ok(S.enrol.some(e => e.courseId === 'c1' && e.role !== 'student' && Core.H(S, e.userId).has('course:viewparticipants', 'c1')), 'staff still see it');
  const old = {site:{}, users:[], cohorts:[], rules:[], roles:[{id:'student', caps:{'course:view':true, 'course:viewparticipants':true}}]};
  assert.ok(Core.tidyData(old).some(x => /Participants list removed/.test(x))); assert.equal(old.roles[0].caps['course:viewparticipants'], undefined);
  old.roles[0].caps['course:viewparticipants'] = true; Core.tidyData(old); assert.equal(old.roles[0].caps['course:viewparticipants'], true, 'an administrator can give it back');
  const asha = await login('asha'), st = (await call('GET', '/api/state', null, asha)).json.state;
  assert.ok(st.enrol.filter(e => e.courseId === 'c1' && e.role === 'student').every(e => e.userId === 'u4'), 'other learners are not sent to a learner');
});

test('Live dashboard: administrators see who is online, where, and what was just completed; others cannot', async () => {
  const admin = await login('admin'), asha = await login('asha'), rohan = await login('rohan'), S = getState();
  const mid = Object.values(S.mods).find(m => m.courseId === 'c1' && m.type === 'page')?.id || Object.values(S.mods).find(m => m.courseId === 'c1').id;
  assert.equal((await call('POST', '/api/presence', {view:'mod', mid}, asha)).status, 200);
  assert.equal((await call('POST', '/api/presence', {view:'library', mid:'<script>'}, rohan)).status, 200);
  S.completion['u4:' + mid] = Date.now() - 60e3;
  assert.equal((await call('GET', '/api/live-now', null, asha)).status, 403, 'learners cannot see it');
  const L = (await call('GET', '/api/live-now', null, admin)).json.live;
  const a = L.people.find(p => p.uid === 'u4'), rid = S.users.find(u => u.username === 'rohan').id, m = L.people.find(p => p.uid === rid);
  assert.equal(a.mid, mid); assert.equal(a.cid, 'c1'); assert.equal(a.course, S.courses.find(c => c.id === 'c1').fullname); assert.equal(typeof a.progress, 'number');
  assert.equal(m.cid, null); assert.equal(m.view, 'library'); assert.ok(L.online >= 2); assert.ok(L.learning >= 1);
  assert.ok(L.done.some(d => d.uid === 'u4' && d.mid === mid && d.what === 'Completed'));
  const row = L.courses.find(c => c.cid === 'c1'); assert.ok(row.now >= 1 && row.hour >= 1);
  assert.equal(L.people[0].cid !== null, true, 'people in a course first');
  await call('POST', '/api/logout', {}, rohan); assert.ok(!(await call('GET', '/api/live-now', null, admin)).json.live.people.some(p => p.uid === rid), 'signing out leaves the list');
  delete S.completion['u4:' + mid];
  const ui = fs.readFileSync(path.join(__dirname, '../public/js/views-admin.js'), 'utf8'); assert.match(ui, /\['live', 'Live dashboard', 'site:config'\]/); assert.match(ui, /ui\.liveTimer = setTimeout\(liveLoad, 10e3\)/);
});

test('Certificate issued: email with an Add to LinkedIn button (and link in the text); the activity page has the button; optional LinkedIn company ID', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now();
  S.mods.m_li1 = {id:'m_li1', courseId:'c_li', type:'page', name:'Intro', visible:true, content:'x'};
  S.courses.push({id:'c_li', fullname:'Sheets & Charts', shortname:'LI-test', catId:cat, summary:'', visible:true, sections:[{id:'s_li', name:'General', mods:['m_li1']}]});
  S.enrol.push({id:'e_li1', courseId:'c_li', userId:'u4', role:'student', time:now}); S.completion['u4:m_li1'] = now;
  const before = S.outbox.length; addCertificateAtStart(['LI-test']);
  const cert = S.certIssued.find(x => x.userId === 'u4' && S.mods[x.cmid]?.courseId === 'c_li'); assert.ok(cert);
  const mail = S.outbox.slice(before).find(m => m.key === 'certificate' && m.userId === 'u4'); assert.ok(mail, 'certificate email queued');
  const url = Core.linkedinUrl(S, cert, 'Sheets & Charts'), q = new URL(url).searchParams;
  assert.equal(new URL(url).origin + new URL(url).pathname, 'https://www.linkedin.com/profile/add');
  assert.equal(q.get('startTask'), 'CERTIFICATION_NAME'); assert.equal(q.get('name'), 'Sheets & Charts'); assert.equal(q.get('certId'), cert.code);
  assert.equal(q.get('organizationName'), S.site.name); assert.equal(Number(q.get('issueYear')), new Date(cert.time).getFullYear());
  assert.ok(mail.html.includes('Add to LinkedIn profile') && mail.html.includes(url.replace(/&/g, '&amp;')), 'button in the email');
  assert.ok(mail.body.includes('Add it to your LinkedIn profile: ' + url), 'link in the plain text');
  const a = await login('admin');
  assert.equal((await call('POST', '/api/op', {op:'saveBranding', payload:{cert:{template:'classic', linkedinOrgId:'abc'}}}, a)).status, 400);
  assert.equal((await call('POST', '/api/op', {op:'saveBranding', payload:{cert:{template:'classic', linkedinOrgId:'12345678'}}}, a)).status, 200);
  const q2 = new URL(Core.linkedinUrl(getState(), cert, 'X')).searchParams; assert.equal(q2.get('organizationId'), '12345678'); assert.equal(q2.get('organizationName'), null);
  getState().site.cert.linkedinOrgId = '';
  assert.match(fs.readFileSync(path.join(__dirname, '../public/js/views-activities.js'), 'utf8'), /class="btn linkedin" href="\$\{esc\(C\.linkedinUrl\(S, iss, c\.certName \|\| c\.fullname\)\)\}"/);
  S.certIssued = S.certIssued.filter(x => x.id !== cert.id); delete S.completion['u4:m_li1'];
  S.enrol = S.enrol.filter(e => e.courseId !== 'c_li'); S.courses = S.courses.filter(x => x.id !== 'c_li'); delete S.mods.m_li1; delete S.mods[cert.cmid];
});

test('HR Participants: HRBPs remove people who left from every HR course at once; temporary accounts go inactive; admins may deactivate employees', async () => {
  const hr = await login('hema'), a = await login('admin'), S = getState();
  const cids = S.courses.filter(c => c.hr && c.status === 'published').map(c => c.id).slice(0, 2); assert.ok(cids.length >= 1);
  for (const cid of cids) assert.equal((await op(hr, 'hrAssign', {cid, people:[{fullname:'Leaver Temp', email:'leaver.temp@corp.example'}, {fullname:'Rohan Mehta', email:S.users.find(u => u.username === 'rohan').email}]})).status, 200);
  const T = () => getState(), temp = T().users.find(u => u.email === 'leaver.temp@corp.example'), rohan = T().users.find(u => u.username === 'rohan');
  assert.ok(T().outbox.some(m => m.userId === temp.id && /^hr/.test(m.key)));
  assert.equal((await op(await login('rohan'), 'hrRemovePeople', {userIds:[temp.id]})).status, 403, 'learners cannot');
  let r = await op(hr, 'hrRemovePeople', {userIds:[temp.id, rohan.id], reason:'Left the company', deactivate:true});
  assert.equal(r.status, 200); assert.equal(r.json.result.people, 2); assert.equal(r.json.result.enrols, cids.length * 2); assert.equal(r.json.result.inactive, 1, 'an HRBP cannot deactivate an employee account');
  const hrIds = new Set(T().courses.filter(c => c.hr).map(c => c.id));
  assert.ok(!T().enrol.some(e => hrIds.has(e.courseId) && (e.userId === temp.id || e.userId === rohan.id)), 'out of every HR course');
  assert.equal(T().users.find(u => u.id === temp.id).suspended, true); assert.ok(!T().users.find(u => u.id === rohan.id).suspended);
  assert.ok(T().enrol.some(e => e.userId === rohan.id && !hrIds.has(e.courseId)), 'other courses stay');
  assert.ok(!T().outbox.some(m => m.userId === temp.id && m.status === 'queued' && /^hr/.test(m.key)), 'queued HR emails dropped');
  assert.ok(T().audit.some(x => x.action === 'Removed from HR courses' && x.target === 'Leaver Temp' && /account made inactive/.test(x.detail || '')));
  assert.equal((await op(hr, 'hrRemovePeople', {userIds:[rohan.id]})).status, 400, 'nothing left to remove');
  assert.equal((await op(hr, 'hrAssign', {cid:cids[0], people:[{fullname:'Rohan Mehta', email:rohan.email}]})).status, 200);
  r = await op(a, 'hrRemovePeople', {userIds:[rohan.id], deactivate:true}); assert.equal(r.json.result.inactive, 1, 'an administrator can');
  T().users.find(u => u.id === rohan.id).suspended = false; delete T().users.find(u => u.id === rohan.id).inactiveSince;
  const ui = fs.readFileSync(path.join(__dirname, '../public/js/views-workspaces.js'), 'utf8'); assert.match(ui, /VIEWS\.hrpeople = /); assert.match(ui, /data-go="hrpeople">Participants</);
});

test('linkedinFollowUp in site-admins.js emails certificate holders the LinkedIn button once, skipping those who already had it', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now();
  S.mods.m_fu1 = {id:'m_fu1', courseId:'c_fu', type:'page', name:'Intro', visible:true, content:'x'}; S.mods.m_fuc = {id:'m_fuc', courseId:'c_fu', type:'certificate', name:'Certificate of completion', visible:true, requireCompletion:true, autoIssue:true};
  S.courses.push({id:'c_fu', fullname:'Follow Up Course', shortname:'FU-test', catId:cat, summary:'', visible:true, sections:[{id:'s_fu', name:'General', mods:['m_fu1', 'm_fuc']}]});
  S.certIssued.push({id:'ci_fu1', cmid:'m_fuc', userId:'u4', code:'FU1CODE', time:now}, {id:'ci_fu2', cmid:'m_fuc', userId:'u5', code:'FU2CODE', time:now});
  S.outbox.push({id:'em_fu', userId:'u5', to:'x@y', subject:'Your certificate for Follow Up Course', body:'', html:'<a>Add to LinkedIn profile</a>', key:'certificate', time:now, status:'sent', tries:1});
  const before = S.outbox.length; linkedinFollowUpAtStart(['FU-test']);
  const sent = S.outbox.slice(before).filter(m => m.key === 'certLinkedin'); assert.equal(sent.length, 1); assert.equal(sent[0].userId, 'u4');
  assert.match(sent[0].subject, /Add your Follow Up Course certificate to LinkedIn/); assert.ok(sent[0].html.includes('Add to LinkedIn profile') && sent[0].html.includes('certId=FU1CODE'));
  linkedinFollowUpAtStart(['FU-test']); assert.equal(S.outbox.filter(m => m.key === 'certLinkedin' && m.userId === 'u4').length, 1, 'once');
  assert.match(fs.readFileSync(path.join(__dirname, '../server/site-admins.js'), 'utf8'), /linkedinFollowUp: \[\s*'Google Sheets - Basics'/);
  S.certIssued = S.certIssued.filter(x => !/^ci_fu/.test(x.id)); S.courses = S.courses.filter(x => x.id !== 'c_fu'); delete S.mods.m_fu1; delete S.mods.m_fuc;
});

test('Certificates: no signatory; the verification link is fine print at the bottom left; existing sites drop the saved signatory once', async () => {
  const old = {site:{cert:{template:'classic', signatureName:'Gaurav Garg`', signatureTitle:'Deputy Vice President - HR', body:'has successfully completed'}}, users:[], cohorts:[], rules:[], roles:[]};
  assert.ok(Core.tidyData(old).some(x => /signatory "Gaurav Garg`" removed/.test(x))); assert.equal(old.site.cert.signatureName, ''); assert.equal(old.site.cert.signatureTitle, '');
  old.site.cert.signatureName = 'Later'; Core.tidyData(old); assert.equal(old.site.cert.signatureName, 'Later', 'once only');
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), va = read('public/js/views-activities.js'), pdf = read('server/pdf.js'), adm = read('public/js/views-admin.js');
  const fn = va.slice(va.indexOf('function certificateHTML('), va.indexOf('BODIES.certificate'));
  assert.doesNotMatch(fn, /signature/); assert.match(fn, /<p class="cert-verify">Verify at /); assert.match(read('public/app.html'), /\.cert \.cert-verify\{text-align:left;font-size:\.68rem/);
  assert.doesNotMatch(pdf.slice(0, pdf.indexOf('function hrCert(')), /signatureName/); assert.match(pdf, /text\(`Verify at \$\{o\.verifyUrl\}`, 60, 52, 'F1', 7/);
  assert.doesNotMatch(adm, /Signatory name/);
  assert.match(read('public/app.html'), /\.cert \.meta>span:last-child\{text-align:right/); assert.match(pdf, /right\('Verification code', y \+ 16/);
});

test('Certificate design per course: Glass (#FB3753 and white) on screen and in the PDF; set once for Google Sheets - Basics', async () => {
  const S = getState(), cat = S.courses[0].catId;
  S.courses.push({id:'c_gl', fullname:'Google Sheets - Basics', shortname:'GL-test', catId:cat, summary:'', visible:true, sections:[{id:'s_gl', name:'General', mods:[]}]});
  certDesignAtStart([{course:'Google Sheets – Basics', template:'glass'}, {course:'Google Sheets - Basics', template:'neon'}]);
  assert.equal(S.courses.find(c => c.id === 'c_gl').certTemplate, 'glass');
  const a = await login('admin');
  assert.equal((await op(a, 'courseSettings', {cid:'c1', fullname:S.courses.find(c => c.id === 'c1').fullname, shortname:S.courses.find(c => c.id === 'c1').shortname, certTemplate:'neon'})).status, 400);
  const c1 = getState().courses.find(c => c.id === 'c1');
  assert.equal((await op(a, 'courseSettings', {cid:'c1', fullname:c1.fullname, shortname:c1.shortname, visible:true, certTemplate:'glass'})).status, 200); assert.equal(getState().courses.find(c => c.id === 'c1').certTemplate, 'glass');
  assert.equal((await op(a, 'courseSettings', {cid:'c1', fullname:c1.fullname, shortname:c1.shortname, visible:true, certTemplate:''})).status, 200); assert.equal(getState().courses.find(c => c.id === 'c1').certTemplate, undefined);
  const {certificatePdf} = require('../server/pdf.js');
  const pdf = certificatePdf({site:'NB Academy', name:'Sagar Khare', course:'Google Sheets - Basics', date:'x', dateText:'4 December 2026', code:'XB985C8D4F', grade:100, template:'glass', verifyUrl:'https://lms.nbacademy.in/cert/XB985C8D4F'}).toString('latin1');
  assert.match(pdf, /0\.984 0\.216 0\.325 rg/, '#FB3753 title'); assert.match(pdf, /\(4 December 2026\)/); assert.doesNotMatch(pdf, /Gaurav/);
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('public/app.html'), /\.cert\.tpl-glass h2\{[^}]*color:#FB3753/); assert.match(read('public/js/views-activities.js'), /tpl-\$\{esc\(c\.certTemplate \|\| cs\.template/);
  assert.match(read('server/site-admins.js'), /\{course:'Google Sheets - Basics', template:'glass'\}/);
  S.courses = getState().courses.filter(c => c.id !== 'c_gl');
});

test('A learner who is also a trainer sees an HR course they are assigned (published and visible); a draft or hidden one stays out of reach', async () => {
  const S = getState(), hrc = S.courses.find(c => c.hr && c.status === 'published' && c.visible !== false), hr = await login('hema');
  const rohan = S.users.find(u => u.username === 'rohan'); rohan.personas = ['learner', 'trainer'];
  assert.equal((await op(hr, 'hrAssign', {cid:hrc.id, people:[{fullname:'Rohan Mehta', email:rohan.email}], again:true})).status, 200);
  const r = await login('rohan'), see = async () => (await call('GET', '/api/state', null, r)).json.state.courses.some(c => c.id === hrc.id);
  assert.equal(await see(), true, 'trainer persona does not hide the course');
  const c = getState().courses.find(x => x.id === hrc.id); c.status = 'draft'; assert.equal(await see(), false, 'a draft is not visible to learners');
  c.status = 'published'; c.visible = false; assert.equal(await see(), false, 'nor a hidden course'); c.visible = true;
  getState().enrol = getState().enrol.filter(e => !(e.courseId === hrc.id && e.userId === rohan.id));
});

test('Help center: a resolved conversation is archived 24 hours later; the person then starts a fresh one; administrators still see it', async () => {
  const a = await login('admin'), m = await login('kabir');
  let r = await op(m, 'supportSend', {text:'Video does not play'}); assert.equal(r.status, 200, JSON.stringify(r.json)); const tid = r.json.result.tid;
  assert.equal((await op(a, 'supportStatus', {tid, status:'resolved'})).status, 200);
  const S = getState(), th = S.supportThreads.find(x => x.id === tid); assert.ok(th.resolvedAt);
  Core.supportTick(S, {now:() => th.resolvedAt + 23 * 3600e3}); assert.equal(th.status, 'resolved', 'not before 24 hours');
  Core.supportTick(S, {now:() => th.resolvedAt + 24 * 3600e3 + 1}); assert.equal(th.status, 'archived');
  const meId = S.users.find(u => u.username === 'kabir').id;
  assert.ok(!Core.supportView(S, Core.H(S, meId)).threads.some(x => x.id === tid), 'gone from the person\'s panel'); assert.ok(Core.supportView(S, Core.H(S, S.users.find(u => u.username === 'admin').id)).threads.some(x => x.id === tid && x.status === 'archived'), 'administrators keep it');
  r = await op(m, 'supportSend', {text:'Another problem'}); assert.notEqual(r.json.result.tid, tid, 'a new conversation'); assert.equal(getState().supportThreads.find(x => x.id === tid).status, 'archived');
  assert.equal((await op(a, 'supportStatus', {tid, status:'open'})).status, 200); assert.equal(getState().supportThreads.find(x => x.id === tid).archivedAt, undefined, 'reopen brings it back');
  const ui = fs.readFileSync(path.join(__dirname, '../public/js/actions-ext.js'), 'utf8'); assert.match(ui, /data-act="helpArchived" data-on="1">Archived \(\$\{nArch\}\)/);
});

test('addBadge in site-admins.js: "PoSH Certified" (design A) earned on course completion; people who already completed get it; designs can be chosen in the badge editor', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now();
  S.mods.m_pb1 = {id:'m_pb1', courseId:'c_pb', type:'page', name:'Episode 1', visible:true, content:'x'};
  S.courses.push({id:'c_pb', fullname:'PoSH (2026)', shortname:'PoSH Comprehensive V2', catId:cat, summary:'', visible:true, status:'published', sections:[{id:'s_pb', name:'General', mods:['m_pb1']}]},
    {id:'c_pbx', fullname:'PoSH Comprehensive V2', shortname:'OLD-PB', catId:cat, summary:'', visible:false, status:'archived', sections:[{id:'s_pbx', name:'General', mods:[]}]});
  S.enrol.push({id:'e_pb1', courseId:'c_pb', userId:'u4', role:'student', time:now}, {id:'e_pb2', courseId:'c_pb', userId:'u5', role:'student', time:now});
  S.completion['u4:m_pb1'] = now;
  addBadgeAtStart([{course:'PoSH Comprehensive V2', name:'PoSH Certified', art:'posh-certified'}]);
  const b = S.badges.find(x => x.courseId === 'c_pb' && x.name === 'PoSH Certified'); assert.ok(b, 'on the live course, not the archived one');
  assert.equal(b.art, 'posh-certified'); assert.equal(b.criteria.type, 'course');
  assert.ok(S.badgeIssued.some(i => i.badgeId === b.id && i.userId === 'u4'), 'already completed: awarded'); assert.ok(!S.badgeIssued.some(i => i.badgeId === b.id && i.userId === 'u5'));
  S.completion['u5:m_pb1'] = now; Core._.checkBadges(S, {now:() => now, uid:p => p + Math.random().toString(36).slice(2, 8)}, 'u5', 'c_pb');
  assert.ok(S.badgeIssued.some(i => i.badgeId === b.id && i.userId === 'u5'), 'awarded on completion from now on');
  addBadgeAtStart([{course:'PoSH Comprehensive V2', name:'PoSH Certified', art:'posh-certified'}]); assert.equal(S.badges.filter(x => x.courseId === 'c_pb').length, 1, 'once');
  const a = await login('admin');
  let r = await op(a, 'saveBadge', {cid:'c1', name:'Art test', color:'#FB3753', art:'posh-certified', criteria:{type:'manual'}}); assert.equal(r.status, 200);
  assert.equal(getState().badges.find(x => x.id === r.json.result.id).art, 'posh-certified');
  await op(a, 'saveBadge', {cid:'c1', bid:r.json.result.id, name:'Art test', color:'#FB3753', art:'nope', criteria:{type:'manual'}}); assert.equal(getState().badges.find(x => x.id === r.json.result.id).art, undefined);
  await op(a, 'deleteBadge', {bid:r.json.result.id});
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('public/js/base.js'), /'posh-certified':\{label:'PoSH Certified rosette'/); assert.match(read('public/js/actions.js'), /name="art" value="\$\{k\}"/);
  assert.match(read('server/site-admins.js'), /\{course:'PoSH Comprehensive V2', name:'PoSH Certified', art:'posh-certified'/);
  const T = getState(); T.badgeIssued = T.badgeIssued.filter(i => i.badgeId !== b.id); T.badges = T.badges.filter(x => x.id !== b.id); T.enrol = T.enrol.filter(e => e.courseId !== 'c_pb');
  T.courses = T.courses.filter(c => !['c_pb', 'c_pbx'].includes(c.id)); delete T.mods.m_pb1; delete T.completion['u4:m_pb1']; delete T.completion['u5:m_pb1'];
});

test('End-of-course feedback: after finishing a course a learner must answer two pop-ups (course feedback, then NB Academy ease 1-10 + difficulties); admins see all answers', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now();
  S.courses.push({id:'c_nps', fullname:'Feedback Course', shortname:'NPS-1', catId:cat, summary:'', visible:true, status:'published', sections:[{id:'s_nps', name:'General', mods:[]}]});
  S.enrol.push({id:'e_nps1', courseId:'c_nps', userId:'u4', role:'student', time:now, completedAt:now}, {id:'e_nps0', courseId:'c_nps', userId:'u5', role:'student', time:now, completedAt:Core.NPS_SINCE - 1});
  const asha = await login('asha'), st = async c => (await call('GET', '/api/state', null, c)).json.state;
  let mine = (await st(asha)).npsPending.find(x => x.cid === 'c_nps'); assert.deepEqual(mine.need, ['course', 'tool']);
  assert.ok(!Core.npsPending(S, 'u5').some(x => x.cid === 'c_nps'), 'courses finished before the feature are not asked');
  assert.equal((await op(asha, 'npsSubmit', {cid:'c_nps', kind:'course', text:'x'})).status, 400, 'a few words needed');
  assert.equal((await op(asha, 'npsSubmit', {cid:'c_nps', kind:'course', text:'More examples please'})).status, 200);
  mine = (await st(asha)).npsPending.find(x => x.cid === 'c_nps'); assert.deepEqual(mine.need, ['tool'], 'then the second pop-up');
  assert.equal((await op(asha, 'npsSubmit', {cid:'c_nps', kind:'tool', score:11})).status, 400);
  assert.equal((await op(asha, 'npsSubmit', {cid:'c_nps', kind:'tool', score:8, text:'Video was slow on my phone'})).status, 200);
  assert.ok(!(await st(asha)).npsPending.some(x => x.cid === 'c_nps'), 'done');
  assert.equal((await op(await login('rohan'), 'npsSubmit', {cid:'c_nps', kind:'course', text:'hello there'})).status, 403, 'only people who finished it');
  const adminView = (await st(await login('admin'))).npsResponses.filter(r => r.courseId === 'c_nps'); assert.equal(adminView.length, 2);
  assert.ok((await st(asha)).npsResponses.every(r => r.userId === 'u4'), 'a learner sees only their own');
  const ui = fs.readFileSync(path.join(__dirname, '../public/js/actions-ext.js'), 'utf8'); assert.match(ui, /function syncNps\(\)/); assert.match(ui, /Was it easy for you to navigate through the tool\?/); assert.match(ui, /Please tell us how we can make this course better\./);
  assert.match(fs.readFileSync(path.join(__dirname, '../public/js/views-admin.js'), 'utf8'), /\['feedback', 'Course feedback', 'site:config'\]/);
  const T = getState(); T.npsResponses = T.npsResponses.filter(r => r.courseId !== 'c_nps'); T.enrol = T.enrol.filter(e => e.courseId !== 'c_nps'); T.courses = T.courses.filter(c => c.id !== 'c_nps');
});

test('markCompleted: an administrator (or HRBP for HR courses) marks a learner\'s course completed; activities count as done, the certificate is issued', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now();
  S.mods.m_mc1 = {id:'m_mc1', courseId:'c_mc', type:'scorm', name:'Episode 1', visible:true}; S.mods.m_mc2 = {id:'m_mc2', courseId:'c_mc', type:'quiz', name:'Final quiz', visible:true, gradepass:80, questions:[]};
  S.mods.m_mc3 = {id:'m_mc3', courseId:'c_mc', type:'certificate', name:'Certificate of completion', visible:true, requireCompletion:true, autoIssue:true};
  S.courses.push({id:'c_mc', fullname:'Mark Done Course', shortname:'MC-1', catId:cat, summary:'', visible:true, status:'published', hr:true, sections:[{id:'s_mc', name:'General', mods:['m_mc1', 'm_mc2', 'm_mc3']}]});
  S.enrol.push({id:'e_mc1', courseId:'c_mc', userId:'u4', role:'student', time:now, hr:true});
  assert.equal((await op(await login('rohan'), 'markCompleted', {cid:'c_mc', userId:'u4'})).status, 403);
  markCompletedAtStart([{email:S.users.find(u => u.id === 'u4').email, course:'MC-1'}, {email:'nobody@nowhere.example', course:'MC-1'}]);
  const T = getState(), e = T.enrol.find(x => x.id === 'e_mc1'); assert.ok(e.completedAt, 'course completed');
  assert.ok(T.markedDone['u4:m_mc1'] && T.markedDone['u4:m_mc2']); assert.ok(T.certIssued.some(c => c.cmid === 'm_mc3' && c.userId === 'u4'), 'certificate issued');
  assert.ok(T.audit.some(x => x.action === 'Marked as completed' && /MC-1: 2 activities marked done, certificate/.test(x.detail)));
  assert.ok(T.audit.some(x => x.action === 'Start-up job skipped: mark completed' && /nobody@nowhere/.test(x.target)));
  const asha = await login('asha'), st = (await call('GET', '/api/state', null, asha)).json.state; assert.ok(st.markedDone['u4:m_mc1'], 'the learner sees the activities as done');
  assert.match(fs.readFileSync(path.join(__dirname, '../server/site-admins.js'), 'utf8'), /\{email:'heena\.mirza@nobroker\.in', course:'PoSH Comprehensive V2'\}/);
  T.certIssued = T.certIssued.filter(c => c.cmid !== 'm_mc3'); T.enrol = T.enrol.filter(x => x.courseId !== 'c_mc'); T.courses = T.courses.filter(c => c.id !== 'c_mc');
  for (const k of ['m_mc1', 'm_mc2', 'm_mc3']) { delete T.mods[k]; delete T.markedDone['u4:' + k]; }
  T.npsResponses = (T.npsResponses || []).filter(r => r.courseId !== 'c_mc');
});

test('markCompleted fullScore: every graded activity counts as 100% (score column 100%), even over an earlier lower attempt; the job takes fullScore', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now();
  S.mods.m_fs1 = {id:'m_fs1', courseId:'c_fs', type:'scorm', name:'Episode 1', visible:true, maxgrade:100}; S.mods.m_fs2 = {id:'m_fs2', courseId:'c_fs', type:'quiz', name:'Final quiz', visible:true, gradepass:80, maxgrade:10, questions:[]};
  S.mods.m_fs3 = {id:'m_fs3', courseId:'c_fs', type:'certificate', name:'Certificate of completion', visible:true, requireCompletion:true, autoIssue:true};
  S.courses.push({id:'c_fs', fullname:'Full Score Course', shortname:'FS-1', catId:cat, summary:'', visible:true, status:'published', hr:true, sections:[{id:'s_fs', name:'General', mods:['m_fs1', 'm_fs2', 'm_fs3']}]});
  S.enrol.push({id:'e_fs1', courseId:'c_fs', userId:'u4', role:'student', time:now, hr:true});
  S.resume['u4:m_fs1'] = {score:60}; S.attempts.push({id:'at_fs1', cmid:'m_fs2', userId:'u4', score:8, max:10, finished:true, state:'finished', start:now, end:now});
  const before = Core.H(S, 'u4').courseTotal('c_fs', 'u4'); assert.ok(before < 100);
  markCompletedAtStart([{email:S.users.find(u => u.id === 'u4').email, course:'FS-1', fullScore:true}]);
  const T = getState(), h = Core.H(T, 'u4'); assert.ok(T.enrol.find(x => x.id === 'e_fs1').completedAt, 'course completed');
  assert.equal(h.courseTotal('c_fs', 'u4'), 100); assert.equal(h.quizPercent(T.mods.m_fs2, 'u4'), 100); assert.equal(T.scoreSet['u4:m_fs1'], 100);
  assert.ok(T.certIssued.some(c => c.cmid === 'm_fs3' && c.userId === 'u4'), 'certificate issued');
  assert.ok(T.audit.some(x => x.action === 'Marked as completed' && /FS-1: .*2 scores set to 100%/.test(x.detail)));
  const st = (await call('GET', '/api/state', null, await login('asha'))).json.state; assert.equal(st.scoreSet['u4:m_fs2'], 100, 'the learner sees the score');
  assert.match(fs.readFileSync(path.join(__dirname, '../server/site-admins.js'), 'utf8'), /\{email:'bala\.subrahmanyam@nobroker\.in', course:'PoSH Comprehensive V2', fullScore:true\}/);
  T.certIssued = T.certIssued.filter(c => c.cmid !== 'm_fs3'); T.enrol = T.enrol.filter(x => x.courseId !== 'c_fs'); T.courses = T.courses.filter(c => c.id !== 'c_fs'); T.attempts = T.attempts.filter(a => a.id !== 'at_fs1');
  for (const k of ['m_fs1', 'm_fs2', 'm_fs3']) { delete T.mods[k]; delete T.markedDone['u4:' + k]; delete T.scoreSet['u4:' + k]; delete T.resume['u4:' + k]; }
  T.npsResponses = (T.npsResponses || []).filter(r => r.courseId !== 'c_fs'); T.badgeIssued = (T.badgeIssued || []).filter(b => !T.badges.some(x => x.id === b.badgeId && x.courseId === 'c_fs'));
});

test('Course name on the certificate: PoSH certificates say "PoSH Comprehensive - Employee"; only certificates change', async () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('server/site-admins.js'), /template:'elite', text:'[^']*', name:'PoSH Comprehensive - Employee'\}/);
  assert.match(read('public/js/views-activities.js'), /\$\{esc\(c\.certName \|\| c\.fullname\)\}<\/div>/); assert.match(read('server/server.js'), /course:r\.course\?\.certName \|\| r\.course\?\.fullname/);
  const S = getState(), cat = S.courses[0].catId;
  S.courses.push({id:'c_cn', fullname:'PoSH Comprehensive V2 (test)', shortname:'CN-1', catId:cat, summary:'', visible:true, status:'published', sections:[{id:'s_cn', name:'General', mods:[]}]});
  certDesignAtStart([{course:'CN-1', template:'elite', name:'PoSH Comprehensive - Employee'}]);
  const c = S.courses.find(x => x.id === 'c_cn'); assert.equal(c.certName, 'PoSH Comprehensive - Employee'); assert.equal(c.fullname, 'PoSH Comprehensive V2 (test)', 'the course keeps its name');
  const a = await login('admin');
  assert.equal((await op(a, 'courseSettings', {cid:'c_cn', fullname:c.fullname, shortname:c.shortname, visible:true, certName:''})).status, 200); assert.equal(getState().courses.find(x => x.id === 'c_cn').certName, undefined);
  getState().courses = getState().courses.filter(x => x.id !== 'c_cn');
});

test('accounts listed for removal are deleted at start-up, but never a built-in administrator', async () => {
  const S0 = getState(); const admin = S0.users.find(u => u.username === 'admin'), dev = S0.users.find(u => u.username === 'dev');
  const devEnrolments = S0.enrol.filter(e => e.userId === dev.id).length; assert.ok(devEnrolments > 0);
  const c = await login('admin');
  // a site with no record yet only records the list (those accounts went at earlier starts): nobody is removed
  delete getState().site.accountsRemoved; removeAccounts(['dev@nbacademy.example']);
  assert.ok(getState().users.some(u => u.id === dev.id), 'first run only records'); assert.ok(getState().site.accountsRemoved['dev@nbacademy.example']);
  getState().site.accountsRemoved = {};
  removeAccounts(['admin', 'dev@nbacademy.example', 'geetansh.kumar', 'geetansh.kumar@nobroker.in', 'nobody']);
  const S1 = getState();
  assert.ok(!S1.users.some(u => u.id === admin.id || u.id === dev.id), 'admin and dev removed');
  assert.equal(S1.enrol.filter(e => e.userId === dev.id).length, 0);
  assert.ok(S1.users.some(u => u.username === 'geetansh.kumar' && u.admin), 'built-in admin kept');
  assert.ok(S1.audit.some(a => a.action === 'User removed by server configuration' && a.target === 'admin'));
  // once only: someone with that address added again later (e.g. assigned an HR course) stays at the next start
  getState().users.push({...dev, id:'u_dev_again', created:Date.now()}); removeAccounts(['admin', 'dev@nbacademy.example']);
  assert.ok(getState().users.some(u => u.id === 'u_dev_again'), 'added again: kept');
  assert.equal((await call('GET', '/api/state', null, c)).json.state, null, 'the removed admin is signed out');
  const site = (await call('GET', '/api/site')).json; assert.ok(!site.demoUsers.includes('admin')); assert.equal(site.codes, undefined, 'course names are not sent before sign-in');
});

test('a demo site started without --demo is cleaned: backup first, then only real accounts remain', async () => {
  const {spawn} = require('node:child_process'); const {DatabaseSync} = require('node:sqlite');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nbacademy-demo-'));
  const run = (args) => new Promise(resolve => {
    const env = {...process.env, NB_DATA_DIR:d, PORT:'0'}; delete env.NB_DEMO; delete env.NB_REMOVE_ACCOUNTS;
    const p = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js'), ...args], {env}); let out = '';
    p.stdout.on('data', b => { out += b; if (out.includes('running at')) p.kill(); }); p.stderr.on('data', b => { out += b; });
    p.on('exit', () => resolve(out));
  });
  assert.match(await run(['--demo']), /Loaded demo data/);
  const out = await run([]);
  assert.match(out, /Demo data removed: 8 courses/);
  const db = new DatabaseSync(path.join(d, 'nbacademy.db'));
  const rows = coll => db.prepare('SELECT data FROM records WHERE coll = ?').all(coll).map(r => JSON.parse(r.data));
  const users = rows('users');
  assert.deepEqual(users.map(u => u.username), ['geetansh.kumar']);
  assert.equal(rows('courses').length, 0); assert.equal(rows('cohorts').length, 0);
  assert.equal(JSON.parse(db.prepare("SELECT data FROM records WHERE coll = 'site'").get().data).demo, false);
  assert.ok(rows('audit').some(a => a.action === 'Demo data removed'));
  const backups = fs.readdirSync(path.join(d, 'backups')); assert.equal(backups.length, 1);
  assert.ok(fs.existsSync(path.join(d, 'backups', backups[0], 'nbacademy.db')));
  db.close();
  assert.doesNotMatch(await run([]), /Demo data removed/, 'only once');
});

test('the browser tab icon is the red NoBroker mark, in the page and at /favicon.ico', async () => {
  const BA = require('../public/js/brand-assets.js'), page = await call('GET', '/');
  assert.ok(page.text.includes(`<link rel="icon" id="favicon" type="image/png" href="${BA.icon.src}">`), 'favicon link in the page head');
  assert.ok(page.text.includes('<script src="js/brand-assets.js"></script>\n<script src="js/base.js"></script>'), 'brand images load before the app');
  for (const u of ['/favicon.ico', '/favicon.png']) {
    const r = await call('GET', u); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /image\/png/);
    assert.ok(r.buf.equals(Buffer.from(BA.icon.src.split(',')[1], 'base64')));
  }
  assert.match(BA.wordmark.src, /^data:image\/png;base64,/); assert.equal(BA.icon.w, 128);
});

test('Learner dashboard: badges sit in a shelf at the top (earned, then still to earn in their courses), not at the bottom of the side column', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '../public', f), 'utf8'), js = read('js/views-main.js'), css = read('app.html');
  const dash = js.slice(js.indexOf('VIEWS.dashboard'), js.indexOf('function pathCard'));
  assert.ok(dash.indexOf('${badgeShelf(earned)}') > -1 && dash.indexOf('${badgeShelf(earned)}') < dash.indexOf('<div class="stats"'), 'shelf comes before the tiles');
  assert.doesNotMatch(js, /My latest badges/);
  assert.match(js, /function badgeShelf\(earned\)[\s\S]*?!earned\.includes\(b\) && \(!b\.courseId \|\| mine\.has\(b\.courseId\)\)[\s\S]*?bm\$\{lock \? ' lock' : ''\}/);
  assert.match(js, /if \(!earned\.length && !toEarn\.length\) return ''/, 'no shelf when there are no badges at all');
  assert.match(css, /\.badgeband \.bm\.lock \.medal\{filter:grayscale\(1\)/);
});


test('makeHR in site-admins.js turns a course into an HR course once; learners stay, overdue ones raise no alerts', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now();
  S.courses.push({id:'c_posh', fullname:'PoSH Comprehensive V2', shortname:'PoSH Comprehensive - Employee', catId:cat, summary:'', visible:true, selfenrol:true, sections:[{id:'s_posh', name:'General', mods:[]}]});
  S.enrol.push({id:'e_posh1', courseId:'c_posh', userId:'u4', role:'student', time:now, due:now - 864e5}, {id:'e_posh2', courseId:'c_posh', userId:'u5', role:'student', time:now, due:now + 1.5 * 864e5});
  makeHRAtStart(['nothing like this', 'posh comprehensive – employee']);
  const c = S.courses.find(x => x.id === 'c_posh'); assert.equal(c.hr, true); assert.equal(c.selfenrol, false);
  assert.ok(c.sections.some(s => s.mods.some(id => S.mods[id]?.type === 'certificate')), 'HR certificate added');
  const [a, b] = ['e_posh1', 'e_posh2'].map(id => S.enrol.find(e => e.id === id)); assert.ok(a.hr && b.hr); assert.equal(a.hrMissed, true); assert.deepEqual(b.hrRem, [2]);
  assert.ok(S.audit.some(x => x.action === 'Course made an HR course' && x.target === 'PoSH Comprehensive - Employee'));
  delete c.hr; makeHRAtStart(['PoSH Comprehensive - Employee']); assert.equal(c.hr, undefined, 'only once');
  assert.ok(!S.site.hrMade['nothing like this'], 'an unmatched name is tried again later');
  assert.match(fs.readFileSync(path.join(__dirname, '../server/site-admins.js'), 'utf8'), /makeHR: \[\s*'PoSH Comprehensive V2'/);
  S.enrol = S.enrol.filter(e => e.courseId !== 'c_posh'); S.courses = S.courses.filter(x => x.id !== 'c_posh');
});

test('addCertificate in site-admins.js adds an automatic certificate once; learners who already completed get it at once', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now();
  S.mods.m_gs1 = {id:'m_gs1', courseId:'c_gs', type:'page', name:'Intro', visible:true, content:'x'};
  S.courses.push({id:'c_gs', fullname:'Google Sheets - Basics', shortname:'GSB-test', catId:cat, summary:'', visible:true, sections:[{id:'s_gs', name:'General', mods:['m_gs1']}]});
  S.enrol.push({id:'e_gs1', courseId:'c_gs', userId:'u4', role:'student', time:now}, {id:'e_gs2', courseId:'c_gs', userId:'u5', role:'student', time:now});
  S.completion['u4:m_gs1'] = now;
  addCertificateAtStart(['Google Sheets – Basics']);
  const c = S.courses.find(x => x.id === 'c_gs'), certs = c.sections.flatMap(s => s.mods).filter(id => S.mods[id]?.type === 'certificate');
  assert.equal(certs.length, 1); assert.equal(S.mods[certs[0]].autoIssue, true);
  assert.ok(S.certIssued.some(x => x.cmid === certs[0] && x.userId === 'u4'), 'already completed: issued');
  assert.ok(!S.certIssued.some(x => x.cmid === certs[0] && x.userId === 'u5'), 'not completed: not yet');
  addCertificateAtStart(['Google Sheets - Basics']); assert.equal(c.sections.flatMap(s => s.mods).filter(id => S.mods[id]?.type === 'certificate').length, 1, 'once');
  assert.match(fs.readFileSync(path.join(__dirname, '../server/site-admins.js'), 'utf8'), /addCertificate: \[\s*'Google Sheets - Basics'/);
  S.certIssued = S.certIssued.filter(x => x.cmid !== certs[0]); delete S.completion['u4:m_gs1'];
  S.enrol = S.enrol.filter(e => e.courseId !== 'c_gs'); S.courses = S.courses.filter(x => x.id !== 'c_gs'); delete S.mods.m_gs1; delete S.mods[certs[0]];
});


test('Dates in emails and notifications are India time, even on a server clock set to UTC', () => {
  const s = Core._.fmtD ? Core._.fmtD(Date.UTC(2026, 11, 4, 6, 58)) : null;
  const src = fs.readFileSync(path.join(__dirname, '../public/core.js'), 'utf8');
  assert.match(src, /function fmtD\(t\) \{[^\n]*timeZone:'Asia\/Kolkata'/);
  assert.match(s, /12:28/);
});

test('moveHRLearners: learners assigned the old course move to the right one, which opens for them; old links redirect; one email with the new link', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now(), due = now + 7 * 864e5;
  S.courses.push({id:'c_old', fullname:'PoSH Comprehensive V2', shortname:'PoSH Comprehensive - Employee', catId:cat, summary:'', visible:false, status:'archived', hr:true, sections:[{id:'s_old', name:'General', mods:[]}]},
    {id:'c_new', fullname:'PoSH Comprehensive (2026)', shortname:'PoSH Comprehensive V2', catId:cat, summary:'', visible:false, status:'draft', sections:[{id:'s_new', name:'General', mods:[]}]});
  S.enrol.push({id:'e_o1', courseId:'c_old', userId:'u4', role:'student', time:now, hr:true, due, assignedBy:'u1', assignedAt:now, mandatory:true, source:'hr'},
    {id:'e_n1', courseId:'c_new', userId:'u5', role:'student', time:now, hr:true, due, assignedBy:'u1', assignedAt:now});
  const before = S.outbox.length;
  moveHRLearnersAtStart([{from:'PoSH Comprehensive - Employee', into:'PoSH Comprehensive V2', since:new Date(now).toISOString().slice(0, 10)}]);
  const t = S.courses.find(c => c.id === 'c_new'); assert.equal(t.hr, true); assert.equal(t.status, 'published'); assert.equal(t.visible, true);
  const e = S.enrol.find(x => x.courseId === 'c_new' && x.userId === 'u4'); assert.ok(e && e.hr && e.due === due && e.assignedBy === 'u1', 'moved with due date and assigner');
  assert.ok(!S.enrol.some(x => x.courseId === 'c_old'), 'out of the old course'); assert.equal(S.site.courseMoves.c_old, 'c_new');
  const mails = S.outbox.slice(before).filter(m => m.key === 'hrMoved'); assert.deepEqual(mails.map(m => m.userId).sort(), ['u4', 'u5']);
  assert.ok(mails[0].body.includes('go=course&id=c_new'), 'the right link');
  const asha = await login('asha'), st = (await call('GET', '/api/state', null, asha)).json.state;
  assert.ok(st.courses.some(c => c.id === 'c_new'), 'the learner can open the course'); assert.equal(st.site.courseMoves.c_old, 'c_new');
  moveHRLearnersAtStart([{from:'PoSH Comprehensive - Employee', into:'PoSH Comprehensive V2', since:'2026-12-04'}]); assert.equal(S.outbox.filter(m => m.key === 'hrMoved').length, 2, 'once');
  // a second run (run:2), finding the old course by id: everyone assigned since gets the link again
  moveHRLearnersAtStart([{from:'whatever', fromId:'c_old', into:'PoSH Comprehensive V2', since:'2026-12-01', run:2}]);
  assert.equal(S.outbox.filter(m => m.key === 'hrMoved').length, 4, 'second email to both');
  // nothing matches: an audit entry says why (once per reason)
  moveHRLearnersAtStart([{from:'No such course', into:'Nothing either', since:'2026-12-01'}]); moveHRLearnersAtStart([{from:'No such course', into:'Nothing either', since:'2026-12-01'}]);
  assert.equal(S.audit.filter(x => x.action === 'Start-up job skipped: move HR learners' && x.target === 'No such course → Nothing either').length, 1);
  assert.match(fs.readFileSync(path.join(__dirname, '../public/js/views-activities.js'), 'utf8'), /const moved = S\.site\.courseMoves\?\.\[p\.id\]/);
  
  S.enrol = S.enrol.filter(x => !['c_old', 'c_new'].includes(x.courseId)); S.courses = S.courses.filter(c => !['c_old', 'c_new'].includes(c.id)); delete S.site.courseMoves;
  for (const id of Object.keys(S.mods)) if (S.mods[id].courseId === 'c_new') delete S.mods[id];
});

test('setTeams in site-admins.js sets teams by email once; a missing team is added, an existing one matched ignoring case', async () => {
  const S = getState(), a = S.users.find(u => u.username === 'asha'), r = S.users.find(u => u.username === 'rohan'), was = [a.department, r.department], teams0 = Core.teamsOf(S).slice();
  setTeamsAtStart([{team:'HomeStore', emails:[' ' + a.email.toUpperCase() + ' ', 'nobody@nowhere.example']}, {team:'Commercial  sales', emails:[r.email]}]);
  assert.equal(a.department, 'HomeStore'); assert.ok(Core.teamsOf(S).includes('HomeStore'), 'team added');
  assert.equal(r.department, 'Commercial Sales', 'existing team, its own spelling'); assert.ok(!Core.teamsOf(S).includes('Commercial  sales'));
  assert.ok(S.audit.some(x => x.action === 'Team set for people' && /nobody@nowhere\.example/.test(x.detail || '')));
  a.department = 'Legal Sales'; setTeamsAtStart([{team:'HomeStore', emails:[' ' + a.email.toUpperCase() + ' ', 'nobody@nowhere.example']}]); assert.equal(a.department, 'Legal Sales', 'once');
  const src = fs.readFileSync(path.join(__dirname, '../server/site-admins.js'), 'utf8'); assert.match(src, /setTeams: \[/); assert.match(src, /'priya\.meti@nobroker\.in'/); assert.match(src, /team:'Field Monetisation'/);
  [a.department, r.department] = was; S.site.teams = teams0;
});


test('deleteCourses in site-admins.js deletes a course once after a backup; a course with learner records is kept and the audit log says why', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now();
  S.courses.push({id:'c_del1', fullname:'Old PoSH', shortname:'DEL-1', catId:cat, summary:'', visible:false, status:'archived', sections:[{id:'s_d1', name:'General', mods:[]}]},
    {id:'c_del2', fullname:'Old PoSH 2', shortname:'DEL-2', catId:cat, summary:'', visible:false, status:'archived', sections:[{id:'s_d2', name:'General', mods:[]}]});
  S.enrol.push({id:'e_d2', courseId:'c_del2', userId:'u4', role:'student', time:now, startedAt:now, completedAt:now});
  deleteCoursesAtStart([{id:'c_del1'}, {id:'c_del2'}, {id:'c_gone'}]);
  const T = getState(); assert.ok(!T.courses.some(c => c.id === 'c_del1'), 'deleted'); assert.ok(T.courses.some(c => c.id === 'c_del2'), 'kept: has records');
  assert.ok(T.audit.some(x => x.action === 'Course deleted' && x.target === 'DEL-1')); assert.ok(T.audit.some(x => x.action === 'Start-up job skipped: delete course' && x.target === 'DEL-2'));
  assert.ok(fs.readdirSync(path.join(process.env.NB_DATA_DIR || path.join(__dirname, '../data'), 'backups')).some(f => f.startsWith('before-deleting-course-')));
  assert.match(fs.readFileSync(path.join(__dirname, '../server/site-admins.js'), 'utf8'), /deleteCourses: \[\],/);
  T.enrol = T.enrol.filter(e => e.courseId !== 'c_del2'); T.courses = T.courses.filter(c => c.id !== 'c_del2');
});

test('SCORM: a package\'s Exit / Complete and exit button no longer closes the tab; it saves and moves on to the next episode', () => {
  const va = fs.readFileSync(path.join(__dirname, '../public/js/views-activities.js'), 'utf8');
  assert.match(va, /window\.close = \(\) => document\.getElementById\('scormframe'\) \? exitScorm\(\) : window\._nbClose\(\)/);
  assert.match(va, /const exitScorm = async \(\) => \{[\s\S]*?await commit\(true\)[\s\S]*?exitPlayer\(\);[\s\S]*?offerNext\(/);
  assert.match(va, /w\.close = \(\) => exitScorm\(\)/, 'the package\'s own frame too');
});

test('My learning opens on "All": every assigned course together (HR courses included), overdue and in progress first', () => {
  const js = fs.readFileSync(path.join(__dirname, '../public/js/views-main.js'), 'utf8');
  assert.match(js, /const tab = p\.tab \|\| 'all', mine = myAssignments\(\);\n  const T = \[\['all', 'All', 'all'\]/);
  assert.match(js, /function myAssignments\(\) \{ return S\.enrol\.filter\(e => e\.userId === S\.me && h\.isLearner\(e\.courseId\) && h\.course\(e\.courseId\)\)/, 'no HR filter');
});

test('openCourses: a course learners cannot see is published and made visible once; why someone cannot open a course is explained', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now();
  S.courses.push({id:'c_op', fullname:'PoSH (open test)', shortname:'OPEN-TEST', catId:cat, summary:'', status:'draft', hr:true, sections:[{id:'s_op', name:'General', mods:[]}]});
  S.enrol.push({id:'e_op1', courseId:'c_op', userId:'u4', role:'student', time:now, hr:true}, {id:'e_op2', courseId:'c_op', userId:'u5', role:'guest-ish', time:now, hr:true});
  assert.equal(Core.whyHidden(S, 'u4', 'c_op'), 'the course is still a draft');
  openCoursesAtStart([{course:'OPEN-TEST', run:1}, {course:'No such course'}]);
  const c = S.courses.find(x => x.id === 'c_op'); assert.equal(c.status, 'published'); assert.equal(c.visible, true);
  assert.equal(Core.whyHidden(S, 'u4', 'c_op'), '');
  const a = S.audit.find(x => x.action === 'Course opened to learners' && x.target === 'OPEN-TEST'); assert.match(a.detail, /published, made visible/);
  assert.ok(S.audit.some(x => x.action === 'Start-up job skipped: open course' && x.target === 'No such course'));
  const asha = await login('asha'); assert.ok((await call('GET', '/api/state', null, asha)).json.state.courses.some(x => x.id === 'c_op'), 'the learner sees it now');
  c.visible = undefined; assert.equal(Core.whyHidden(S, 'u4', 'c_op'), 'the course is hidden from learners', 'an unset visibility counts as hidden');
  assert.match(fs.readFileSync(path.join(__dirname, '../server/site-admins.js'), 'utf8'), /openCourses: \[\s*\{course:'PoSH Comprehensive V2', run:1\}/);
  assert.match(fs.readFileSync(path.join(__dirname, '../public/js/views-course.js'), 'utf8'), /Learners cannot open this course: \$\{shut\}/);
  S.enrol = S.enrol.filter(e => e.courseId !== 'c_op'); S.courses = S.courses.filter(x => x.id !== 'c_op');
  for (const id of Object.keys(S.mods)) if (S.mods[id].courseId === 'c_op') delete S.mods[id];
});

test('restoreCourses brings back a deleted course with its learners from the backup; the delete job now refuses courses with learners enrolled', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now();
  S.mods.m_rs1 = {id:'m_rs1', courseId:'c_rs', type:'page', name:'Episode 1', visible:true, content:'x'};
  S.courses.push({id:'c_rs', fullname:'PoSH Restore', shortname:'RS-1', catId:cat, summary:'', visible:false, status:'published', hr:true, sections:[{id:'s_rs', name:'General', mods:['m_rs1']}]},
    {id:'c_rs0', fullname:'Empty old', shortname:'RS-0', catId:cat, summary:'', visible:false, status:'archived', sections:[{id:'s_rs0', name:'General', mods:[]}]});
  S.enrol.push({id:'e_rs1', courseId:'c_rs', userId:'u4', role:'student', time:now, hr:true, due:now + 7 * 864e5, assignedBy:'u1', assignedAt:now});
  S.site.courseMoves = {...(S.site.courseMoves || {}), c_rs:'c_somewhere'};
  // the new guard: learners enrolled → not deleted
  deleteCoursesAtStart([{id:'c_rs'}]); assert.ok(getState().courses.some(c => c.id === 'c_rs'));
  assert.ok(getState().audit.some(x => x.action === 'Start-up job skipped: delete course' && /1 learners are still enrolled/.test(x.detail)));
  // what happened on the live site: the course was deleted with its (not started) learners; then restore
  const store = require('../server/store.js'); const T = getState();
  delete T.site.coursesDeleted.c_rs; T.enrol = T.enrol.filter(e => e.courseId !== 'c_rs'); deleteCoursesAtStart([{id:'c_rs0'}]); // makes a backup (without the learner)…
  assert.ok(!getState().courses.some(c => c.id === 'c_rs0'));
  restoreCoursesAtStart([{id:'c_rs0'}]); assert.ok(!getState().courses.some(c => c.id === 'c_rs0'), 'an empty old course stays deleted');
  assert.ok(getState().audit.some(x => x.action === 'Course not restored' && x.target === 'RS-0'));
  T.enrol.push({id:'e_rs1', courseId:'c_rs', userId:'u4', role:'student', time:now, hr:true, due:now + 7 * 864e5, assignedBy:'u1', assignedAt:now});
  // simulate the old delete (no learner guard): back up, then remove course, activity and enrolment
  const dir = path.join(process.env.NB_DATA_DIR || path.join(__dirname, '../data'), 'backups');
  const before = new Set(fs.readdirSync(dir)); const { DatabaseSync } = require('node:sqlite');
  const live = fs.readdirSync(path.join(dir, '..')).find(f => f === 'nbacademy.db');
  const { saveNow } = require('../server/server.js'); if (saveNow) saveNow();
  const file = path.join(dir, 'before-deleting-course-9999-test.db'); const db = new DatabaseSync(file); db.exec('CREATE TABLE records (coll TEXT, id TEXT, data TEXT)');
  const ins = db.prepare('INSERT INTO records VALUES (?, ?, ?)'); const G = getState();
  ins.run('courses', 'c_rs', JSON.stringify(G.courses.find(c => c.id === 'c_rs'))); ins.run('mods', 'm_rs1', JSON.stringify(G.mods.m_rs1)); ins.run('enrol', 'e_rs1', JSON.stringify(G.enrol.find(e => e.id === 'e_rs1'))); db.close();
  G.courses = G.courses.filter(c => c.id !== 'c_rs'); delete G.mods.m_rs1; G.enrol = G.enrol.filter(e => e.courseId !== 'c_rs');
  restoreCoursesAtStart([{id:'c_rs'}]);
  const R = getState(), c = R.courses.find(x => x.id === 'c_rs'); assert.ok(c, 'restored'); assert.equal(c.status, 'published'); assert.equal(c.visible, true);
  const e = R.enrol.find(x => x.courseId === 'c_rs' && x.userId === 'u4'); assert.ok(e && e.hr && e.assignedBy === 'u1', 'enrolment back with its details'); assert.ok(R.mods.m_rs1);
  assert.equal(R.site.courseMoves.c_rs, undefined, 'old links open the course again');
  const asha = await login('asha'); assert.ok((await call('GET', '/api/state', null, asha)).json.state.courses.some(x => x.id === 'c_rs'), 'the learner sees it');
  fs.unlinkSync(file); R.enrol = R.enrol.filter(x => x.courseId !== 'c_rs'); R.courses = R.courses.filter(x => x.id !== 'c_rs'); delete R.mods.m_rs1;
});

test('keepCourse: learners wrongly moved to the duplicate and then removed from it are put back in the kept course; the duplicate goes; links fixed; one email', async () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now(), due = now + 7 * 864e5;
  S.mods.m_k1 = {id:'m_k1', courseId:'c_keep', type:'page', name:'Episode 1', visible:true, content:'x'};
  S.courses.push({id:'c_keep', fullname:'PoSH Comprehensive V2', shortname:'KEEP-V2', catId:cat, summary:'', visible:false, status:'published', hr:true, sections:[{id:'s_k', name:'General', mods:['m_k1']}]},
    {id:'c_dup', fullname:'PoSH Comprehensive V2', shortname:'KEEP-Employee', catId:cat, summary:'', visible:true, status:'published', hr:true, sections:[{id:'s_kd', name:'General', mods:[]}]});
  S.attempts.push({id:'a_k1', cmid:'m_k1', userId:'u6', score:1, finished:true}); // learner records stay in the kept course
  S.site.courseMoves = {...(S.site.courseMoves || {}), c_keep:'c_dup'};
  // the learners sat in the duplicate when a backup was taken…
  const dir = path.join(process.env.NB_DATA_DIR || path.join(__dirname, '../data'), 'backups'); fs.mkdirSync(dir, {recursive:true});
  const { DatabaseSync } = require('node:sqlite'); const file = path.join(dir, 'before-deleting-course-0000-keep-test.db');
  const db = new DatabaseSync(file); db.exec('CREATE TABLE records (coll TEXT, id TEXT, data TEXT)'); const ins = db.prepare('INSERT INTO records VALUES (?, ?, ?)');
  ins.run('enrol', 'e_k1', JSON.stringify({id:'e_k1', courseId:'c_dup', userId:'u4', role:'student', time:now, hr:true, due, assignedBy:'u1', assignedAt:now}));
  ins.run('enrol', 'e_k2', JSON.stringify({id:'e_k2', courseId:'c_dup', userId:'u5', role:'student', time:now, hr:true, due, assignedBy:'u1', assignedAt:now})); db.close();
  // …and an administrator has since removed them from it
  const before = S.outbox.length;
  keepCourseAtStart([{keep:'c_keep', drop:'KEEP-Employee', run:1}]);
  const T = getState(), k = T.courses.find(c => c.id === 'c_keep');
  assert.equal(k.visible, true); assert.equal(k.status, 'published');
  for (const u of ['u4', 'u5']) { const e = T.enrol.find(x => x.courseId === 'c_keep' && x.userId === u); assert.ok(e && e.hr && e.due === due && e.assignedBy === 'u1', u + ' put back'); }
  assert.ok(!T.courses.some(c => c.id === 'c_dup' && c.status !== 'archived'), 'duplicate gone');
  assert.equal(T.site.courseMoves.c_keep, undefined, 'the kept course opens itself'); assert.equal(T.site.courseMoves.c_dup, 'c_keep', 'links to the duplicate open the kept course');
  assert.deepEqual(T.outbox.slice(before).filter(m => m.key === 'hrMoved').map(m => m.userId).sort(), ['u4', 'u5']);
  assert.ok(T.outbox.slice(before).find(m => m.key === 'hrMoved').body.includes('go=course&id=c_keep'));
  assert.ok(T.audit.some(x => x.action === 'Course kept, duplicate removed' && /2 learners put back/.test(x.detail)));
  const asha = await login('asha'), st = (await call('GET', '/api/state', null, asha)).json.state; assert.ok(st.courses.some(c => c.id === 'c_keep'), 'the learner sees it in My learning');
  keepCourseAtStart([{keep:'c_keep', drop:'KEEP-Employee', run:1}]); assert.equal(T.outbox.filter(m => m.key === 'hrMoved' && m.userId === 'u4').length >= 1, true);
  assert.match(fs.readFileSync(path.join(__dirname, '../server/site-admins.js'), 'utf8'), /keepCourse: \[\s*\{keep:'c491b49e912ae', drop:'PoSH Comprehensive - Employee', run:1\}/);
  fs.unlinkSync(file); T.attempts = T.attempts.filter(a => a.id !== 'a_k1'); T.enrol = T.enrol.filter(e => !['c_keep', 'c_dup'].includes(e.courseId)); T.courses = T.courses.filter(c => !['c_keep', 'c_dup'].includes(c.id));
  for (const id of Object.keys(T.mods)) if (['c_keep', 'c_dup'].includes(T.mods[id].courseId)) delete T.mods[id];
});

test('setNames in site-admins.js corrects a full name by email, once', () => {
  const S = getState(), u = S.users.find(x => x.username === 'rohan'), was = u.firstname;
  setNamesAtStart([{email:' ' + u.email.toUpperCase(), fullname:'Rohan  Mehta Kumari'}, {email:'nobody@nowhere.example', fullname:'X'}]);
  assert.equal(u.firstname, 'Rohan Mehta Kumari'); assert.equal(u.lastname, '');
  assert.ok(S.audit.some(x => x.action === 'Name corrected' && x.target === 'Rohan Mehta Kumari'));
  u.firstname = was; setNamesAtStart([{email:u.email, fullname:'Rohan  Mehta Kumari'}]); assert.equal(u.firstname, was, 'once');
  assert.match(fs.readFileSync(path.join(__dirname, '../server/site-admins.js'), 'utf8'), /\{email:'preetham\.kumari@nobroker\.in', fullname:'Preetham Kumari'\}/);
});

test('The help button is hidden while a full-screen player is open (it covered a package\'s Next button on phones)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/app.html'), 'utf8'), va = fs.readFileSync(path.join(__dirname, '../public/js/views-activities.js'), 'utf8');
  assert.match(css, /html\.has-player #helpbtn,html\.has-player #helppanel\{display:none !important\}/);
  assert.match(va, /classList\.add\('has-player'\); if \(typeof syncHelp === 'function'\) syncHelp\(\);/);
});

test('Elite certificate (NoBroker navy and gold): background picture, wording, seal month and year, signatory; used for HR courses too; set for PoSH', async () => {
  const {certificatePdf} = require('../server/pdf.js'), bg = fs.readFileSync(path.join(__dirname, '../public/img/cert-elite.jpg'));
  const c = {fullname:'PoSH Comprehensive V2', certText:'In recognition of successfully completing the PoSH training.'};
  const pdf = certificatePdf({site:'NB Academy', name:'Preetham Kumari', course:c.fullname, date:'x', code:'XB985C8D4F', template:'elite', verifyUrl:'https://lms.nbacademy.in/cert/XB985C8D4F',
    eliteBg:bg, eliteText:Core.eliteText(c, '5 December 2026'), eliteSign:Core.ELITE_SIGN, eliteDisclaimer:Core.ELITE_DISCLAIMER, dateText:'5 December 2026'}).toString('latin1');
  assert.match(pdf, /\/Subtype \/Image \/Width 1684 \/Height 1190/); assert.match(pdf, /\/Im1 Do/); assert.match(pdf, /\(Preetham Kumari\)/); assert.doesNotMatch(pdf, /Gaurav Garg/, 'no signatory'); assert.doesNotMatch(pdf, /D E C E M B E R/, 'no month in the seal');
  assert.match(pdf, /\(Date of issue 5 December 2026  -  Verification code XB985C8D4F/); assert.match(pdf, /digitally issued by NB Academy/);
  assert.equal(Core.eliteText({fullname:'X'}, '5 December 2026'), 'In recognition of successfully completing X on 5 December 2026.');
  const r = await fetch(`${base}/img/cert-elite.jpg`); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/jpeg');
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('public/js/views-activities.js'), /if \(c\.certTemplate === 'elite' \|\| \(!c\.hr && cs\.template === 'elite'\)\) return eliteCertificateHTML/);
  assert.match(read('server/server.js'), /template:r\.course\?\.certTemplate \|\| \(r\.course\?\.hr \? 'hr' : cs\.template\)/, 'an HR course may choose its design');
  assert.match(read('server/site-admins.js'), /\{course:'PoSH Comprehensive V2', template:'elite', text:'In recognition of successfully completing the training on the Prevention of Sexual Harassment/);
});

test('HR sheet and bulk upload: Business Unit is the person\'s team (added to the team list when new, an existing person updated)', async () => {
  const S = getState(), hrc = S.courses.find(c => c.hr && c.status === 'published'), hema = S.users.find(u => u.username === 'hema'), rohan = S.users.find(u => u.username === 'rohan');
  const teams0 = Core.teamsOf(S).slice(), was = rohan.department;
  const env = {now:() => Date.now(), uid:p => p + Math.random().toString(36).slice(2, 10), hash:() => ({password:'x'}), defaultPassword:'Welcome@1'};
  S.site.hrSheet = {...(S.site.hrSheet || {}), started:Date.now(), done:{}, failed:{}, by:hema.id};
  const values = [['Emp ID', 'Emp Email', 'Full Name', 'Business Unit', 'Date Of Joining', 'Course Name'],
    ['NB1', 'bu.newperson@corp.example', 'BU New Person', 'Tenant  servicing', '', hrc.fullname],
    ['NB2', rohan.email, 'Rohan Mehta', 'Field Monetisation', '', hrc.fullname]];
  Core.hrSheetApply(S, env, values);
  const nu = S.users.find(u => u.email === 'bu.newperson@corp.example'); assert.ok(nu, 'assigned'); assert.equal(nu.department, 'Tenant servicing', 'new team, as written (spaces tidied)');
  assert.ok(Core.teamsOf(S).includes('Tenant servicing')); assert.equal(rohan.department, 'Field Monetisation', 'existing person updated');
  assert.ok(S.audit.some(x => x.action === 'Team changed' && /HR sheet, Business Unit|HR assignment/.test(x.detail || '')));
  const up = Core.hrUploadRows(S, [['Emp ID', 'Emp Email', 'Full Name', 'Business Unit', 'Date Of Joining', 'Course Name'], ['', 'x@corp.example', 'X Y', 'HomeStore', '', hrc.fullname]], {cid:hrc.id});
  assert.equal((up.rows || up.people || up)[0]?.team ?? up.rows?.[0]?.team, 'HomeStore');
  assert.match(fs.readFileSync(path.join(__dirname, '../public/js/actions-ext.js'), 'utf8'), /\{v:'Business Unit', s:1\}/, 'in the upload template');
  rohan.department = was; S.site.teams = teams0; S.enrol = S.enrol.filter(e => e.userId !== nu.id); S.users = S.users.filter(u => u.id !== nu.id);
});


test('Mark completed button on HR Participants (people list and course list) and, for administrators, on course Participants', () => {
  const ws = fs.readFileSync(path.join(__dirname, '../public/js/views-workspaces.js'), 'utf8'), vc = fs.readFileSync(path.join(__dirname, '../public/js/views-course.js'), 'utf8'), ax = fs.readFileSync(path.join(__dirname, '../public/js/actions-ext.js'), 'utf8');
  assert.match(ws, /data-act="markDone" data-u="\$\{u\.id\}">Mark completed</); assert.match(vc, /data-act="markDone" data-u="\$\{u\.id\}" data-c="\$\{c\.id\}">Mark completed</);
  assert.match(ax, /F\.markDone = async d => \{[\s\S]*?B\.op\('markCompleted', \{cid, userId:d\.u\}\)/);
});


test('HR courses: the assignment email says "NoBroker has assigned you"; HR candidates skip the accessibility step and see no Accessibility links', async () => {
  const S = getState(), hrc = S.courses.find(c => c.hr && c.status === 'published'), hr = await login('hema'), before = S.outbox.length;
  assert.equal((await op(hr, 'hrAssign', {cid:hrc.id, people:[{fullname:'Candidate Sender Test', email:'cand.sender@corp.example'}]})).status, 200);
  const mail = getState().outbox.slice(before).find(m => m.key === 'hrAssigned'); assert.ok(mail);
  assert.match(mail.body, /NoBroker has assigned you the mandatory course/); assert.doesNotMatch(mail.body, /Hema/);
  const b = fs.readFileSync(path.join(__dirname, '../public/js/base.js'), 'utf8'), vm = fs.readFileSync(path.join(__dirname, '../public/js/views-main.js'), 'utf8');
  assert.match(b, /if \(!u\.prefsSet && !u\.hrTemp\) return 'prefs';/); assert.match(b, /me\(\)\?\.hrTemp \? '' : '<button data-go="prefs">Accessibility<\/button>'/);
  assert.match(vm, /\$\{u\.hrTemp \? '' : `<section class="card stack"><h2>Accessibility<\/h2>/);
  const T = getState(), u = T.users.find(x => x.email === 'cand.sender@corp.example'); T.enrol = T.enrol.filter(e => e.userId !== u.id); T.users = T.users.filter(x => x.id !== u.id);
});

test('hrDue in site-admins.js: unfinished learners of an HR course get the new due date (India time) and one email; finished ones are left alone', () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now();
  S.courses.push({id:'c_hd', fullname:'Due Test Course', shortname:'HD-1', catId:cat, summary:'', visible:true, status:'published', hr:true, sections:[{id:'s_hd', name:'General', mods:[]}]});
  S.enrol.push({id:'e_hd1', courseId:'c_hd', userId:'u4', role:'student', time:now, hr:true, due:now + 864e5, hrRem:[], hrMissed:true}, {id:'e_hd2', courseId:'c_hd', userId:'u5', role:'student', time:now, hr:true, due:now, completedAt:now});
  const before = S.outbox.length; hrDueAtStart([{course:'HD-1', due:'2026-12-05T19:00'}]);
  const e = S.enrol.find(x => x.id === 'e_hd1'); assert.equal(e.due, Date.UTC(2026, 11, 5, 13, 30), '7 PM IST'); assert.equal(e.hrMissed, false); assert.deepEqual(e.hrRem, [2, 1]);
  assert.equal(S.enrol.find(x => x.id === 'e_hd2').due, now, 'completed: unchanged');
  const mails = S.outbox.slice(before).filter(m => m.key === 'hrDueChanged'); assert.equal(mails.length, 1); assert.equal(mails[0].userId, 'u4');
  assert.match(mails[0].subject, /5 December 2026, 7:00 PM IST/); assert.match(mails[0].body, /Please complete it by .*7:00 PM IST/);
  assert.match(mails[0].subject, /extended/i); assert.match(mails[0].body, /has been extended/);
  hrDueAtStart([{course:'HD-1', due:'2026-12-05T19:00'}]); assert.equal(S.outbox.filter(m => m.key === 'hrDueChanged' && m.userId === 'u4').length, 1, 'once');
  assert.match(fs.readFileSync(path.join(__dirname, '../server/site-admins.js'), 'utf8'), /\{course:'PoSH Comprehensive V2', due:'2026-12-05T19:00'\}/);
  S.enrol = S.enrol.filter(x => x.courseId !== 'c_hd'); S.courses = S.courses.filter(c => c.id !== 'c_hd');
});

test('hrRemind in site-admins.js: one reminder with the due date and time to every unfinished learner of an HR course', () => {
  const S = getState(), cat = S.courses[0].catId, now = Date.now(), due = Date.UTC(2026, 11, 5, 13, 30);
  S.courses.push({id:'c_hr9', fullname:'Remind Test Course', shortname:'HR-9', catId:cat, summary:'', visible:true, status:'published', hr:true, sections:[{id:'s_hr9', name:'General', mods:[]}]});
  S.enrol.push({id:'e_hr91', courseId:'c_hr9', userId:'u4', role:'student', time:now, hr:true, due}, {id:'e_hr92', courseId:'c_hr9', userId:'u5', role:'student', time:now, hr:true, due, completedAt:now});
  const before = S.outbox.length; hrRemindAtStart([{course:'HR-9', run:1}]);
  const mails = S.outbox.slice(before).filter(m => m.key === 'hrDueToday'); assert.equal(mails.length, 1); assert.equal(mails[0].userId, 'u4');
  assert.match(mails[0].body, /is due (today, |on )5 December 2026, at 7:00 PM IST/);
  hrRemindAtStart([{course:'HR-9', run:1}]); assert.equal(S.outbox.filter(m => m.key === 'hrDueToday' && m.userId === 'u4').length, 1, 'once');
  assert.match(fs.readFileSync(path.join(__dirname, '../server/site-admins.js'), 'utf8'), /hrRemind: \[\s*\{course:'PoSH Comprehensive V2', run:1\}/);
  S.enrol = S.enrol.filter(x => x.courseId !== 'c_hr9'); S.courses = S.courses.filter(c => c.id !== 'c_hr9');
});

test('Users list: an HRBP shows one "HRBP" chip, never "undefined"', () => {
  const v = fs.readFileSync(path.join(__dirname, '../public/js/views-admin.js'), 'utf8');
  assert.match(v, /moderator:'Content Moderator', hrbp:'HRBP'\}\[k\] \|\| esc\(k\)/); assert.match(v, /\['Team Lead', 'Content Moderator', 'Manager', 'HRBP'\]\.includes\(r\)/);
});

test('HR sheet: Business Unit is applied only when the sheet changes; a person on two rows with different units is not flipped every read', () => {
  const S = getState(), hrcs = S.courses.filter(c => c.hr && c.status === 'published').slice(0, 2), hema = S.users.find(u => u.username === 'hema'), u = S.users.find(x => x.username === 'rohan');
  const was = u.department, teams0 = Core.teamsOf(S).slice(), audits = () => S.audit.filter(x => x.action === 'Team changed' && x.target === Core.personName(u)).length;
  const env = {now:() => Date.now(), uid:p => p + Math.random().toString(36).slice(2, 10), hash:() => ({password:'x'}), defaultPassword:'Welcome@1'};
  S.site.hrSheet = {...(S.site.hrSheet || {}), started:Date.now(), done:{}, failed:{}, by:hema.id, teamSeen:{}};
  const values = [['Emp ID', 'Emp Email', 'Full Name', 'Business Unit', 'Date Of Joining', 'Course Name'],
    ['NB2', u.email, 'Rohan Mehta', 'Operations', '', hrcs[0].fullname], ['NB2', u.email, 'Rohan Mehta', 'Talent Acquisition', '', (hrcs[1] || hrcs[0]).fullname]];
  Core.hrSheetApply(S, env, values); assert.equal(u.department, 'Talent Acquisition', 'the lowest row wins'); const n1 = audits();
  Core.hrSheetApply(S, env, values); Core.hrSheetApply(S, env, values); assert.equal(u.department, 'Talent Acquisition'); assert.equal(audits(), n1, 'no change on later reads');
  u.department = 'Sales'; Core.hrSheetApply(S, env, values); assert.equal(u.department, 'Sales', 'a team set by hand stays while the sheet is unchanged');
  values[2][3] = 'HomeStore'; Core.hrSheetApply(S, env, values); assert.equal(u.department, 'HomeStore', 'a change in the sheet applies');
  u.department = was; S.site.teams = teams0;
});
