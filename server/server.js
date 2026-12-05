#!/usr/bin/env node
'use strict';
/*
 * NB Academy server. Uses only Node.js built-in modules (Node 22.13 or newer).
 *
 *   node server/server.js            start (a new site starts empty; administrators come from server/site-admins.js)
 *   node server/server.js --demo     start with demo data (or set NB_DEMO=1); needed on every start to keep it
 *   node server/server.js --reset    delete the database and files first (combine with --demo for fresh demo data)
 *
 * A site that holds demo data but is started without --demo has the demo content removed
 * automatically (after a backup is written to data/backups/).
 *
 * Environment: PORT (default 8080), HOST (default 0.0.0.0), NB_DATA_DIR (default ./data),
 *              NB_SECURE_COOKIES=1 behind HTTPS,
 *              NB_PUBLIC_URL (overrides the site URL used in emails and SSO redirects).
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const {DatabaseSync} = require('node:sqlite');
const Core = require('../public/core.js');
const Store = require('./store.js');
const {sendMail, sendMany} = require('./mailer.js');
const ldap = require('./ldap.js');
const oidc = require('./oidc.js');
const {unzip, scormLaunch, resolvePackage} = require('./unzip.js');
const {certificatePdf} = require('./pdf.js');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const DATA = path.resolve(process.env.NB_DATA_DIR || path.join(ROOT, 'data'));
const SESSION_TTL = 7 * 24 * 3600 * 1000;
const MAX_JSON = 8 * 1024 * 1024, MAX_UPLOAD = (Number(process.env.NB_MAX_UPLOAD_MB) || 1024) * 1024 * 1024; // SCORM packages with video can be large
const args = new Set(process.argv.slice(2));

/* ---------- Passwords and environment for the core ---------- */
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 32, {N:16384, r:8, p:1}).toString('hex');
  return {pwhash:`scrypt$${salt}$${hash}`, password:undefined};
}
function verifyPassword(u, pw) {
  if (!u.pwhash) return false;
  const [, salt, hash] = u.pwhash.split('$');
  const got = crypto.scryptSync(String(pw), salt, 32, {N:16384, r:8, p:1}), want = Buffer.from(hash, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
/* The starting password (Welcome@1) is hashed once and shared: hashing is deliberately slow (about 30 ms), and doing it for every
   person in an upload of hundreds froze the server. Safe because that password is known anyway and must be changed at first sign-in. */
let defaultHash = null;
const hashFor = pw => { const d = process.env.NB_DEFAULT_PASSWORD || Core.DEFAULT_PASSWORD; if (String(pw) !== d) return hashPassword(pw); if (!defaultHash || defaultHash.pw !== d) defaultHash = {pw:d, h:hashPassword(d)}; return {...defaultHash.h}; };
let store;
const env = {now:() => Date.now(), uid:p => (p || 'x') + crypto.randomBytes(6).toString('hex'), token:() => crypto.randomBytes(24).toString('base64url'),
  hash:hashFor, verify:verifyPassword, defaultPassword:process.env.NB_DEFAULT_PASSWORD || Core.DEFAULT_PASSWORD, scormExtract:(fileId, cmid) => extractScorm(fileId, cmid)};

/* ---------- State ---------- */
if (args.has('--reset')) { for (const f of ['nbacademy.db', 'nbacademy.db-wal', 'nbacademy.db-shm']) fs.rmSync(path.join(DATA, f), {force:true}); for (const d of ['files', 'scorm']) fs.rmSync(path.join(DATA, d), {recursive:true, force:true}); console.log('Database and files deleted.'); }
store = new Store(DATA);
const DEMO = args.has('--demo') || process.env.NB_DEMO === '1';
let S;
/* Who may open a file or a SCORM package's files. Working this out needs the person's whole page data (Core.view),
   which takes a fraction of a second on a large site, and a video plays as many range requests while a SCORM
   course loads dozens of files: done every time, it held up the whole server. Access once granted is remembered
   for a few minutes; any change other than a progress report forgets it all. */
const ACCESS = new Map(), ACCESS_MS = 5 * 60e3; let accessGen = 0;
const SCORM_OK = new Map(), SCORM_PATHS = new Map(), GZ_JOBS = new Map(), GZ_DIR = path.join(DATA, 'scorm-gz');
/* Who is on the site right now: last report per person (page, course, activity), in memory only */
const PRESENCE = new Map();
function seen(uid, b = {}) {
  const now = Date.now(), was = PRESENCE.get(uid), id = v => (typeof v === 'string' && /^[\w-]{1,80}$/.test(v) ? v : null);
  const mid = id(b.mid) && S.mods[b.mid] ? b.mid : null, cid = mid ? S.mods[mid].courseId : (id(b.cid) && S.courses.some(c => c.id === b.cid) ? b.cid : null);
  PRESENCE.set(uid, {uid, t:now, first:was && now - was.t < 5 * 60e3 ? was.first : now, view:String(b.view || '').slice(0, 40), cid, mid});
  if (PRESENCE.size > 20000) for (const [k, v] of PRESENCE) if (now - v.t > 10 * 60e3) PRESENCE.delete(k);
}
function accessOk(key, check) {
  const hit = ACCESS.get(key), now = Date.now(); if (hit && hit.gen === accessGen && now - hit.t < ACCESS_MS) return true;
  const ok = !!check(); if (ok) { if (ACCESS.size > 50000) ACCESS.clear(); ACCESS.set(key, {gen:accessGen, t:now}); } return ok;
}
function forgetAccess() { accessGen++; ACCESS.clear(); }
if (store.isEmpty()) {
  if (!DEMO) {
    S = Core.emptyState();
    S.categories.push({id:env.uid('k'), name:'Miscellaneous'});
    Core._.audit(S, env, null, 'Site installed', S.site.name, 'Empty site');
    console.log('Created empty site. Sign in with one of the site administrator accounts listed in server/site-admins.js.');
  } else {
    const seeded = Core.seed(env); S = seeded.state;
    for (const [id, content] of Object.entries(seeded.files)) fs.writeFileSync(store.filePath(id), typeof content === 'string' ? content : Buffer.from(content.base64, 'base64'));
    console.log('Loaded demo data. Demo accounts use the password "demo".');
  }
  store.save(S);
} else S = store.load();
const siteUrl = () => { const v = process.env.NB_PUBLIC_URL || S.site.url || ''; return Core.normSiteUrl(v) || v.replace(/\/+$/, ''); }; // repaired, e.g. a scheme typed twice
/* Links in emails must be full web addresses. Use the site address setting (or NB_PUBLIC_URL);
   until one is set, use the address people reach this server at. */
let seenOrigin = '';
const publicBase = () => siteUrl() || seenOrigin;
const absolutize = (text, base) => base ? String(text).replace(/(^|[\s(<"'])\/(\?go=|cert\/|email-assets\/)/g, `$1${base}/$2`) : text;

/* ---------- Built-in site administrators (server/site-admins.js and NB_SITE_ADMINS) ---------- */
function ensureSiteAdmins() {
  const emails = [...new Set([...siteConfig.admins, ...(process.env.NB_SITE_ADMINS || '').split(',')].map(x => String(x).trim().toLowerCase()).filter(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))];
  const want = new Set(emails); let changed = false;
  for (const u of S.users) if (u.builtinAdmin && !want.has(String(u.email).toLowerCase())) { delete u.builtinAdmin; changed = true; }
  for (const email of emails) {
    let u = S.users.find(x => String(x.email).toLowerCase() === email);
    if (u) {
      // Never signed in and never set a password: give it the starting password, so it can be used
      if (!u.lastLogin && !u.pwChanged && u.mustChangePassword !== false && !u.defaultPwSet) { Object.assign(u, hashPassword(env.defaultPassword), {mustChangePassword:true, defaultPwSet:true}); changed = true; console.log(`Site administrator ${email}: sign in as "${u.username}" with the starting password; it must be changed at first sign-in.`); }
      if (!u.admin || !u.builtinAdmin || u.suspended) { const was = u.admin; Object.assign(u, {admin:true, builtinAdmin:true, suspended:false}); changed = true; if (!was) Core._.audit(S, env, null, 'Built-in administrator granted', u.username, email); }
      continue;
    }
    const local = email.split('@')[0], base = local.toLowerCase().replace(/[^a-z0-9._-]/g, '') || 'admin';
    let un = base, i = 2; while (Core.findUser(S, un)) un = base + i++;
    const parts = local.split(/[._-]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1));
    u = {id:env.uid('u'), username:un, email, firstname:parts.join(' ') || un, lastname:'', admin:true, builtinAdmin:true, created:Date.now(), mustChangePassword:true,
      department:'', defaultPwSet:true, ...hashPassword(env.defaultPassword)};
    S.users.push(u);
    const tok = Core._.makeToken(S, env, u.id, 'setpw', 7 * 24 * 3600e3);
    Core._.notifyT(S, env, 'welcome', u.id, {link:Core.linkTo(S, 'setpassword', tok)});
    Core._.audit(S, env, null, 'Built-in administrator created', un, email);
    console.log(`Site administrator ${email} created. Sign in as "${un}" with the starting password (it must be changed at first sign-in), or use this set-password link, valid 7 days: ${publicBase() || `http://localhost:${PORT}`}/?go=setpassword&id=${tok}`);
    changed = true;
  }
  if (changed) store.save(S);
}
/* Once per pair listed under "mergeCourses" in server/site-admins.js: move learners and their progress (op mergeCourse),
   after a backup of the database. Courses are found by full or short name (dashes and spaces ignored); if either name
   matches no course or more than one, nothing happens and it is tried again at the next start-up. */
/* Once per entry (S.site.dueSet): due date for every learner enrolled in a course at that moment, 23:59 India time on the day given */
function setDueAtStart(list) {
  const done = S.site.dueSet || (S.site.dueSet = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  for (const {course, due, run} of list || []) {
    const key = norm(course) + ' @ ' + due + (run ? ' #' + run : ''); if (done[key]) continue;   // a new "run" applies it again
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(due || '')); if (!m) { console.log(`Due date for "${course}": "${due}" is not a date (YYYY-MM-DD); skipped`); continue; }
    const when = Date.UTC(+m[1], +m[2] - 1, +m[3], 23, 59) - 330 * 6e4;
    // every course with that name that is not archived (a copy made with Clone can share the name)
    const found = S.courses.filter(c => c.status !== 'archived' && (norm(c.fullname) === norm(course) || norm(c.shortname) === norm(course)));
    if (!found.length) { console.log(`Due date for "${course}": no matching course; skipped (tried again at the next start)`); continue; }
    const h = Core.H(S, null);
    for (const c of found) {
      let n = 0; for (const e of S.enrol) if (e.courseId === c.id && h.role(e.role)?.caps?.['mod:submit']) { e.due = when; e.remindersSent = []; e.lockNotified = false; n++; }
      Core._.audit(S, env, null, 'Due date changed for all learners', c.shortname, `${n} learner${n === 1 ? '' : 's'} → ${new Date(when + 330 * 6e4).toISOString().slice(0, 10)} 23:59 (server configuration)`);
      console.log(`Due date ${due} set for ${n} learners in "${c.fullname}".`);
    }
    done[key] = Date.now(); store.save(S);
  }
}
/* Once at start-up: add a "Certificate of completion" activity (issued automatically) to every non-archived course of that name
   (server/site-admins.js `addCertificate`); learners who have already completed the course get theirs straight away. */
function addCertificateAtStart(list) {
  const done = S.site.certAdded || (S.site.certAdded = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  for (const name of list || []) {
    const key = norm(name); if (done[key]) continue;
    const found = S.courses.filter(c => c.status !== 'archived' && (norm(c.fullname) === key || norm(c.shortname) === key));
    if (!found.length) { console.log(`Certificate for "${name}": no matching course; skipped (tried again at the next start)`); continue; }
    for (const c of found) {
      const had = c.sections.some(s => s.mods.some(id => S.mods[id]?.type === 'certificate'));
      Core._.hrCertificate(S, env, c); let n = 0;
      const before = S.certIssued.length, h = Core.H(S, null);
      for (const e of S.enrol) if (e.courseId === c.id && h.isLearner(c.id, e.userId)) Core._.checkBadges(S, env, e.userId, c.id);
      n = S.certIssued.length - before;
      Core._.audit(S, env, null, had ? 'Certificate activity already present' : 'Certificate of completion added', c.shortname, `${n} certificate${n === 1 ? '' : 's'} issued to learners who had already completed (server configuration)`);
      console.log(`Certificate in "${c.fullname}": ${had ? 'already there' : 'added'}; ${n} issued.`);
    }
    done[key] = Date.now(); store.save(S);
  }
}
/* Once at start-up: a follow-up email with the "Add to LinkedIn profile" button to everyone holding a certificate of a
   course of that name (server/site-admins.js `linkedinFollowUp`), except those whose certificate email already had it. */
function linkedinFollowUpAtStart(list) {
  const done = S.site.linkedinFollowUp || (S.site.linkedinFollowUp = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  for (const name of list || []) {
    const key = norm(name); if (done[key]) continue;
    const found = S.courses.filter(c => c.status !== 'archived' && (norm(c.fullname) === key || norm(c.shortname) === key));
    if (!found.length) { console.log(`LinkedIn follow-up for "${name}": no matching course; skipped (tried again at the next start)`); continue; }
    let n = 0, had = 0;
    for (const c of found) {
      const mods = new Set(c.sections.flatMap(x => x.mods).filter(id => S.mods[id]?.type === 'certificate'));
      for (const cert of S.certIssued.filter(x => mods.has(x.cmid) && !x.archived)) {
        if (S.outbox.some(m => m.userId === cert.userId && m.key === 'certificate' && String(m.subject).includes(c.fullname) && /Add to LinkedIn profile/.test(m.html || ''))) { had++; continue; }
        Core._.notifyT(S, env, 'certLinkedin', cert.userId, {course:c.fullname, code:cert.code, linkedin:Core.linkedinUrl(S, cert, c.fullname)}, 'mod', cert.cmid); n++;
      }
      Core._.audit(S, env, null, 'LinkedIn follow-up emails', c.shortname, `${n} sent; ${had} already had the button (server configuration)`);
    }
    console.log(`LinkedIn follow-up for "${name}": ${n} emails queued, ${had} skipped.`);
    done[key] = Date.now(); store.save(S);
  }
}
/* Once at start-up: HR learners assigned to the wrong course (server/site-admins.js `moveHRLearners` {from, into, since}).
   `into` is found by its exact short name among courses that are not archived; `from` by its short name (archived or not).
   `into` becomes a published, visible HR course; learners in `from` move across with their due date and assignment details;
   old links to `from` open `into` (S.site.courseMoves); everyone moved, or assigned `into` since `since` (YYYY-MM-DD, India
   time) and not finished, gets one email with the right link. */
function moveHRLearnersAtStart(list) {
  const done = S.site.hrMoved || (S.site.hrMoved = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  for (const {from, fromId, into, since, run} of list || []) {
    const key = norm(from) + ' → ' + norm(into) + (run ? ' #' + run : ''); if (done[key]) continue;
    // the old course: by id when given, else by short name (archived or not)
    const F = fromId && S.courses.some(c => c.id === fromId) ? S.courses.filter(c => c.id === fromId) : S.courses.filter(c => norm(c.shortname) === norm(from));
    // the right course: not archived, not the old one; exact short name first, then full name; several → prefer published, then HR, then newest
    const live = S.courses.filter(c => c.status !== 'archived' && !F.includes(c));
    let T = live.filter(c => norm(c.shortname) === norm(into)); if (!T.length) T = live.filter(c => norm(c.fullname) === norm(into));
    if (T.length > 1) { const best = T.filter(c => (c.status || 'published') === 'published'); if (best.length) T = best; }
    if (T.length > 1) { const best = T.filter(c => c.hr); if (best.length) T = best; }
    if (T.length > 1) T = [T.sort((a, b) => (b.created || 0) - (a.created || 0))[0]];
    if (T.length !== 1 || F.length !== 1) {
      const why = `right course "${into}": ${T.length} found; old course "${fromId || from}": ${F.length} found (${F.map(c => `${c.shortname} [${c.status || 'published'}]`).join(', ') || 'none'})`;
      if (done['skip:' + key] !== why) { done['skip:' + key] = why; Core._.audit(S, env, null, 'Start-up job skipped: move HR learners', `${from} → ${into}`, why + '. Tried again at the next start.'); store.save(S); }
      console.log(`Move HR learners skipped: ${why}`); continue;
    }
    const t = T[0], f = F[0], h = Core.H(S, null), now = Date.now(), m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(since || ''), from0 = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) - 330 * 6e4 : now;
    const changes = [];
    if (!t.hr) { t.hr = true; t.selfenrol = false; Core._.hrCertificate(S, env, t); changes.push('made an HR course'); for (const e of S.enrol) if (e.courseId === t.id && h.isLearner(t.id, e.userId)) e.hr = true; }
    if ((t.status || 'published') !== 'published') { t.status = 'published'; changes.push('published'); }
    if (t.visible !== true) { t.visible = true; changes.push('made visible'); }
    const moved = [];
    for (const e of S.enrol.filter(x => x.courseId === f.id && h.isLearner(f.id, x.userId))) {
      const u = h.user(e.userId); if (!u) continue;
      let te = S.enrol.find(x => x.courseId === t.id && x.userId === u.id);
      if (te && !h.isLearner(t.id, u.id)) continue; // builds or teaches the new course: leave them
      if (!te) { te = {id:env.uid('e'), courseId:t.id, userId:u.id, role:'student', time:now}; S.enrol.push(te); }
      for (const k of ['due', 'mandatory', 'assignedBy', 'assignedAt', 'source', 'hrRem', 'hrMissed', 'remindersSent', 'lockNotified']) if (e[k] !== undefined && (te[k] === undefined || k === 'due')) te[k] = e[k];
      te.hr = true; S.enrol = S.enrol.filter(x => x !== e); S.groups.filter(g => g.courseId === f.id).forEach(g => g.members = g.members.filter(id => id !== u.id));
      const day = Core.sheetDay(u.doj); if (day) Core._.joinBatches(S, env, t.id, u.id, day);
      moved.push(u.id);
    }
    S.site.courseMoves = {...(S.site.courseMoves || {}), [f.id]:t.id};
    const notify = new Set([...moved, ...S.enrol.filter(e => e.courseId === t.id && e.hr && !e.completedAt && (e.assignedAt || 0) >= from0 && h.isLearner(t.id, e.userId)).map(e => e.userId)]);
    for (const uid of notify) { const e = S.enrol.find(x => x.courseId === t.id && x.userId === uid); Core._.notifyT(S, env, 'hrMoved', uid, {course:t.fullname, due:e?.due ? Core._.fmtD(e.due) : 'as before', short:'Use this link for the course'}, 'course', t.id); }
    Core._.audit(S, env, null, 'HR learners moved to the right course', `${f.shortname} → ${t.shortname}`, `${moved.length} moved, ${notify.size} emailed${changes.length ? '; course ' + changes.join(', ') : ''} (server configuration)`);
    console.log(`Moved ${moved.length} HR learners from "${f.shortname}" to "${t.shortname}"; ${notify.size} emailed.`);
    done[key] = now; store.save(S);
  }
}
/* Once at start-up: set people's team by email (server/site-admins.js `setTeams` [{team, emails}]). A team not on the site yet
   is added to Site administration's team list (names compared ignoring case and spaces). Each team entry runs once. */
function setTeamsAtStart(list) {
  const done = S.site.teamsSet || (S.site.teamsSet = {});
  const key = t => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
  for (const {team, emails} of list || []) {
    const name = String(team || '').replace(/\s+/g, ' ').trim(), want = [...new Set((emails || []).map(e => String(e).trim().toLowerCase()).filter(Boolean))];
    const mark = key(name) + ' #' + crypto.createHash('sha256').update(want.join(',')).digest('hex').slice(0, 10); if (!name || done[mark]) continue;
    const teams = Core.teamsOf(S); let real = teams.find(t => key(t) === key(name));
    if (!real) { S.site.teams = [...teams, name]; real = name; Core._.audit(S, env, null, 'Team added', name, 'server configuration'); }
    const byEmail = new Map(S.users.map(u => [String(u.email || '').toLowerCase(), u])); let n = 0; const missing = [];
    for (const e of want) { const u = byEmail.get(e); if (!u) { missing.push(e); continue; } if (u.department !== real) { u.department = real; n++; } }
    Core._.audit(S, env, null, 'Team set for people', real, `${n} updated${missing.length ? `; no account for ${missing.length}: ${missing.join(', ')}` : ''} (server configuration)`);
    console.log(`Team "${real}": ${n} people updated${missing.length ? `, ${missing.length} emails without an account` : ''}.`);
    done[mark] = Date.now(); store.save(S);
  }
}
/* Once at start-up: certificate design for a course (server/site-admins.js `certDesign` [{course, template}]), by full or short
   name, every course of that name that is not archived. Same as the course's Settings › Certificate design. */
function certDesignAtStart(list) {
  const done = S.site.certDesignSet || (S.site.certDesignSet = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  for (const {course, template, text, name} of list || []) {
    const key = norm(course) + ' = ' + template + (text ? ' / ' + crypto.createHash('sha256').update(text).digest('hex').slice(0, 8) : '') + (name ? ' / name ' + name : ''); if (done[key]) continue;
    if (!Core.CERT_TEMPLATES.includes(template)) { console.log(`Certificate design "${template}" is unknown; skipped`); continue; }
    const found = S.courses.filter(c => c.status !== 'archived' && (norm(c.fullname) === norm(course) || norm(c.shortname) === norm(course)));
    if (!found.length) { console.log(`Certificate design for "${course}": no matching course; skipped (tried again at the next start)`); continue; }
    for (const c of found) { c.certTemplate = template; if (text) c.certText = String(text).slice(0, 400); if (name) c.certName = String(name).slice(0, 200); Core._.audit(S, env, null, 'Certificate design changed', c.shortname, `${template}${text ? ', with its own wording' : ''} (server configuration)`); }
    done[key] = Date.now(); store.save(S);
  }
}
/* Once at start-up: delete courses for good (server/site-admins.js `deleteCourses` [{id, name}]), after a database backup in
   data/backups/. Same rule as the Delete button: a course holding learner records (started or completed enrolments,
   attempts, submissions, certificates) is not deleted; the audit log says so. */
function deleteCoursesAtStart(list) {
  const done = S.site.coursesDeleted || (S.site.coursesDeleted = {});
  for (const {id, name} of list || []) {
    if (!id || done[id]) continue;
    const c = S.courses.find(x => x.id === id);
    if (!c) { done[id] = Date.now(); store.save(S); continue; }
    const admin = S.users.find(u => u.builtinAdmin && !u.suspended) || S.users.find(u => u.admin && !u.suspended);
    if (!admin) { console.log('Delete course: no administrator account; skipped'); continue; }
    const enrolled = S.enrol.filter(e => e.courseId === id && Core.H(S, null).isLearner(id, e.userId)).length;
    if (enrolled) { Core._.audit(S, env, null, 'Start-up job skipped: delete course', c.shortname, `${enrolled} learners are still enrolled in it (${id}${name ? ', ' + name : ''}); not deleted.`); done[id] = Date.now(); store.save(S); continue; }
    const dir = path.join(DATA, 'backups'); fs.mkdirSync(dir, {recursive:true});
    const file = path.join(dir, 'before-deleting-course-' + new Date().toISOString().replace(/[:.]/g, '-') + '.db');
    try { store.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`); } catch (e) { console.log('Delete course: backup failed, skipped: ' + e.message); continue; }
    try {
      mutate(() => Core._.OPS.deleteCourse(S, Core.H(S, admin.id), {id}, env));
      Core._.audit(S, env, null, 'Course deleted', c.shortname, `${c.fullname} (${id}), server configuration; backup ${path.basename(file)}`);
      console.log(`Deleted course "${c.fullname}" (${id}). Backup: ${file}`);
    } catch (e) {
      Core._.audit(S, env, null, 'Start-up job skipped: delete course', c.shortname, `${e.message} (${id}${name ? ', ' + name : ''})`);
      console.log(`Delete course "${c.fullname}" skipped: ${e.message}`);
    }
    done[id] = Date.now(); store.save(S);
  }
}
/* Once at start-up: add a badge to a course (server/site-admins.js `addBadge` [{course, name, description, art, color}]),
   earned by completing the whole course; everyone who has already completed it gets it straight away. The course is found
   by exact short name, else full name, among courses that are not archived. */
function addBadgeAtStart(list) {
  const done = S.site.badgesAdded || (S.site.badgesAdded = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  for (const b0 of list || []) {
    const key = norm(b0.course) + ' / ' + norm(b0.name); if (done[key]) continue;
    const live = S.courses.filter(c => c.status !== 'archived');
    let found = live.filter(c => norm(c.shortname) === norm(b0.course)); if (!found.length) found = live.filter(c => norm(c.fullname) === norm(b0.course));
    if (found.length !== 1) { console.log(`Badge "${b0.name}": ${found.length} courses match "${b0.course}"; skipped (tried again at the next start)`); continue; }
    const c = found[0], h = Core.H(S, null);
    let b = S.badges.find(x => x.courseId === c.id && norm(x.name) === norm(b0.name));
    if (!b) { b = {id:env.uid('b'), courseId:c.id, created:Date.now()}; S.badges.push(b); }
    Object.assign(b, {name:b0.name, description:b0.description || '', color:b0.color || '#FB3753', criteria:{type:'course', mods:[]}}, Core._.BADGE_ARTS.includes(b0.art) ? {art:b0.art} : {});
    const before = S.badgeIssued.filter(i => i.badgeId === b.id).length;
    for (const e of S.enrol.filter(x => x.courseId === c.id && h.isLearner(c.id, x.userId))) Core._.checkBadges(S, env, e.userId, c.id);
    const n = S.badgeIssued.filter(i => i.badgeId === b.id).length - before;
    Core._.audit(S, env, null, 'Badge added', c.shortname, `${b.name}: earned on course completion; ${n} awarded to people who had already completed (server configuration)`);
    console.log(`Badge "${b.name}" in "${c.fullname}": ${n} awarded.`);
    done[key] = Date.now(); store.save(S);
  }
}
/* Once at start-up: open courses to their learners (server/site-admins.js `openCourses` [{course, run}]): every course of that
   full or short name that is not archived becomes published and visible. The audit log lists what changed and, for anyone
   enrolled who still cannot open it, why (inactive account, role without course access). */
function openCoursesAtStart(list) {
  const done = S.site.coursesOpened || (S.site.coursesOpened = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  for (const {course, run} of list || []) {
    const key = norm(course) + (run ? ' #' + run : ''); if (done[key]) continue;
    const found = S.courses.filter(c => c.status !== 'archived' && (norm(c.fullname) === norm(course) || norm(c.shortname) === norm(course)));
    if (!found.length) { Core._.audit(S, env, null, 'Start-up job skipped: open course', course, `No course that is not archived has this full or short name. Courses with similar names: ${S.courses.filter(c => /posh/i.test(c.fullname + c.shortname)).map(c => `${c.fullname} / ${c.shortname} [${c.status || 'published'}${c.visible ? '' : ', hidden'}${c.hr ? ', HR' : ''}] ${c.id}`).join('; ') || 'none'}`); done[key] = Date.now(); store.save(S); continue; }
    for (const c of found) {
      const changes = []; if ((c.status || 'published') !== 'published') { c.status = 'published'; changes.push('published'); } if (c.visible !== true) { c.visible = true; changes.push('made visible'); }
      const h = Core.H(S, null), learners = S.enrol.filter(e => e.courseId === c.id && h.isLearner(c.id, e.userId));
      const blocked = learners.map(e => [e.userId, Core.whyHidden(S, e.userId, c.id)]).filter(x => x[1]);
      Core._.audit(S, env, null, 'Course opened to learners', c.shortname, `${c.fullname} (${c.id}${c.hr ? ', HR' : ''}): ${changes.join(', ') || 'already published and visible'}; ${learners.length} learners enrolled${blocked.length ? `; still cannot open it: ${blocked.slice(0, 20).map(([u, why]) => `${h.fullname(u)} (${why})`).join(', ')}` : '; all can open it'} (server configuration)`);
    }
    done[key] = Date.now(); store.save(S);
  }
}
/* Once at start-up: bring back a course deleted by `deleteCourses` from the backup taken just before (server/site-admins.js
   `restoreCourses` [{id}]). Only when the backup shows learners enrolled in it (an old, empty course stays deleted). Restores
   the course with its sections, activities, enrolments (dates, due dates, who assigned), groups, badges and any progress,
   makes it published and visible, and stops old links redirecting elsewhere. */
function restoreCoursesAtStart(list) {
  const done = S.site.coursesRestored || (S.site.coursesRestored = {});
  for (const {id} of list || []) {
    if (!id || done[id]) continue;
    if (S.courses.some(c => c.id === id)) { done[id] = 'present'; store.save(S); continue; }
    const dir = path.join(DATA, 'backups'); let files = [];
    try { files = fs.readdirSync(dir).filter(f => /^before-deleting-course-.*\.db$/.test(f)).sort().reverse(); } catch (e) {}
    let rows = null, used = '';
    for (const f of files) {
      try {
        const db = new DatabaseSync(path.join(dir, f), {readOnly:true});
        const all = db.prepare('SELECT coll, id, data FROM records').all(); db.close();
        if (all.some(r => r.coll === 'courses' && r.id === id)) { rows = all; used = f; break; }
      } catch (e) { console.log(`Restore course ${id}: could not read ${f}: ${e.message}`); }
    }
    if (!rows) { Core._.audit(S, env, null, 'Start-up job skipped: restore course', id, 'No backup holds this course.'); done[id] = 'no backup'; store.save(S); continue; }
    const of = coll => rows.filter(r => r.coll === coll).map(r => ({id:r.id, v:JSON.parse(r.data)}));
    const course = of('courses').find(r => r.id === id).v, mods = of('mods').filter(r => r.v.courseId === id), mids = new Set(mods.map(r => r.id));
    const H0 = Core.H({...S, roles:S.roles}, null), roleOk = e => !!H0.role(e.role)?.caps?.['mod:submit'];
    const enrols = of('enrol').map(r => r.v).filter(e => e.courseId === id), learners = enrols.filter(roleOk);
    if (!learners.length) { Core._.audit(S, env, null, 'Course not restored', course.shortname, `The backup shows no learners in it, so it stays deleted (${used}).`); done[id] = 'no learners'; store.save(S); continue; }
    const users = new Set(S.users.map(u => u.id)); let ne = 0;
    S.courses.push({...course, status:'published', visible:true});
    for (const r of mods) S.mods[r.id] = r.v;
    for (const e of enrols) if (users.has(e.userId) && !S.enrol.some(x => x.courseId === id && x.userId === e.userId) && !S.enrol.some(x => x.id === e.id)) { S.enrol.push(e); ne++; }
    for (const g of of('groups').map(r => r.v).filter(g => g.courseId === id)) if (!S.groups.some(x => x.id === g.id)) S.groups.push(g);
    const bids = new Set();
    for (const b of of('badges').map(r => r.v).filter(b => b.courseId === id)) if (!S.badges.some(x => x.id === b.id)) { S.badges.push(b); bids.add(b.id); }
    for (const bi of of('badgeIssued').map(r => r.v).filter(x => bids.has(x.badgeId))) S.badgeIssued.push(bi);
    for (const k of ['submissions', 'attempts', 'lessonAttempts', 'certIssued', 'choiceAnswers', 'posts', 'glossary', 'wsSubs', 'wsAllocs']) for (const x of of(k).map(r => r.v).filter(x => mids.has(x.cmid))) if (!(S[k] || []).some(y => y.id === x.id)) (S[k] ||= []).push(x);
    for (const k of ['completion', 'resume', 'extraAttempts']) for (const r of of(k)) { const mid = r.id.slice(r.id.indexOf(':') + 1); if (mids.has(mid) && S[k][r.id] === undefined) S[k][r.id] = r.v; }
    if (S.site.courseMoves?.[id]) { const m = {...S.site.courseMoves}; delete m[id]; S.site.courseMoves = m; }
    Core._.audit(S, env, null, 'Course restored from backup', course.shortname, `${course.fullname} (${id}): ${mods.length} activities, ${ne} enrolments (${learners.length} learners in the backup); published and visible; from ${used} (server configuration)`);
    console.log(`Restored course "${course.fullname}" (${id}) with ${ne} enrolments from ${used}.`);
    done[id] = Date.now(); store.save(S);
  }
}
/* Once at start-up: two copies of a course, keep one (by id) and drop the other (by exact short name)
   (server/site-admins.js `keepCourse` [{keep, drop, run}]). Every learner who was in the dropped copy, now or in the
   earliest backup taken today (data/backups/before-deleting-course-*.db), is enrolled in the kept one with their due
   date and assignment details; the kept course becomes a published, visible HR course; links to the dropped copy open
   the kept one; the dropped copy is deleted after a backup (archived if it holds learner records); and the people
   put back get one email with the link. */
function keepCourseAtStart(list) {
  const done = S.site.coursesKept || (S.site.coursesKept = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  for (const {keep, drop, run} of list || []) {
    const key = keep + ' / ' + norm(drop) + (run ? ' #' + run : ''); if (done[key]) continue;
    const K = S.courses.find(c => c.id === keep), D = S.courses.filter(c => c.id !== keep && norm(c.shortname) === norm(drop));
    if (!K || D.length > 1) { Core._.audit(S, env, null, 'Start-up job skipped: keep course', `${keep} / ${drop}`, `${K ? 'kept course found' : 'kept course not found'}; ${D.length} courses with short name "${drop}"`); done[key] = Date.now(); store.save(S); continue; }
    const d = D[0], h = Core.H(S, null), now = Date.now(), changes = [];
    // who was in the dropped copy: now, and in the earliest backup that holds it
    const was = new Map();
    if (d) {
      for (const e of S.enrol.filter(x => x.courseId === d.id && h.isLearner(d.id, x.userId))) was.set(e.userId, e);
      const dir = path.join(DATA, 'backups'); let files = []; try { files = fs.readdirSync(dir).filter(f => /^before-deleting-course-.*\.db$/.test(f)).sort(); } catch (e) {}
      for (const f of files) {
        try { const db = new DatabaseSync(path.join(dir, f), {readOnly:true}); const rows = db.prepare("SELECT data FROM records WHERE coll = 'enrol'").all(); db.close();
          const es = rows.map(r => JSON.parse(r.data)).filter(e => e.courseId === d.id && h.role(e.role)?.caps?.['mod:submit']);
          if (es.length) { for (const e of es) if (!was.has(e.userId)) was.set(e.userId, e); changes.push(`${es.length} found in backup ${f}`); break; }
        } catch (e) { console.log(`Keep course: could not read ${f}: ${e.message}`); }
      }
    }
    // put them in the kept course
    const back = [];
    for (const [uid, e] of was) {
      const u = h.user(uid); if (!u) continue;
      let te = S.enrol.find(x => x.courseId === K.id && x.userId === uid);
      if (te) { if (!h.isLearner(K.id, uid)) continue; } else { te = {id:env.uid('e'), courseId:K.id, userId:uid, role:'student', time:e.time || now}; S.enrol.push(te); back.push(uid); }
      for (const k of ['due', 'mandatory', 'assignedBy', 'assignedAt', 'source']) if (e[k] !== undefined && te[k] === undefined) te[k] = e[k];
      te.hr = true; const day = Core.sheetDay(u.doj); if (day) Core._.joinBatches(S, env, K.id, uid, day);
    }
    if (!K.hr) { K.hr = true; K.selfenrol = false; Core._.hrCertificate(S, env, K); changes.push('kept course made an HR course'); for (const e of S.enrol) if (e.courseId === K.id && h.isLearner(K.id, e.userId)) e.hr = true; }
    if ((K.status || 'published') !== 'published') { K.status = 'published'; changes.push('published'); }
    if (K.visible !== true) { K.visible = true; changes.push('made visible'); }
    // links: the kept course opens itself; the dropped copy's links open the kept one
    const moves = {...(S.site.courseMoves || {})}; delete moves[K.id]; for (const [a, b] of Object.entries(moves)) if (b === K.id && a === K.id) delete moves[a];
    if (d) moves[d.id] = K.id; S.site.courseMoves = moves;
    // the dropped copy: out of everyone's way
    let dropped = 'not found';
    if (d) {
      S.enrol = S.enrol.filter(x => !(x.courseId === d.id && h.isLearner(d.id, x.userId)));
      const dir = path.join(DATA, 'backups'); fs.mkdirSync(dir, {recursive:true});
      const file = path.join(dir, 'before-deleting-course-' + new Date().toISOString().replace(/[:.]/g, '-') + '.db');
      try { store.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`); } catch (e) { console.log('Keep course: backup failed: ' + e.message); }
      const admin = S.users.find(u => u.builtinAdmin && !u.suspended) || S.users.find(u => u.admin && !u.suspended);
      try { if (!admin) throw new Error('no administrator'); Core._.OPS.deleteCourse(S, Core.H(S, admin.id), {id:d.id}, env); dropped = 'deleted'; }
      catch (e) { d.status = 'archived'; d.visible = false; d.selfenrol = false; d.hr = false; dropped = 'archived (' + e.message + ')'; }
    }
    for (const uid of back) Core._.notifyT(S, env, 'hrMoved', uid, {course:K.fullname, due:(S.enrol.find(x => x.courseId === K.id && x.userId === uid)?.due) ? Core._.fmtD(S.enrol.find(x => x.courseId === K.id && x.userId === uid).due) : 'as before', short:'Use this link for the course'}, 'course', K.id);
    Core._.audit(S, env, null, 'Course kept, duplicate removed', `${K.shortname} (kept) / ${drop}`, `${back.length} learners put back in ${K.fullname} (${K.id}) and emailed the link; ${changes.join('; ') || 'kept course already open'}; "${drop}" ${dropped} (server configuration)`);
    console.log(`Kept "${K.shortname}" (${back.length} learners put back); "${drop}" ${dropped}.`);
    done[key] = now; store.save(S);
  }
}
/* Once at start-up: correct people's full names by email (server/site-admins.js `setNames` [{email, fullname}]); once per entry. */
function setNamesAtStart(list) {
  const done = S.site.namesSet || (S.site.namesSet = {});
  for (const {email, fullname} of list || []) {
    const em = String(email || '').trim().toLowerCase(), name = String(fullname || '').replace(/\s+/g, ' ').trim(), key = em + ' = ' + name;
    if (!em || !name || done[key]) continue;
    const u = S.users.find(x => String(x.email || '').toLowerCase() === em);
    if (!u) { Core._.audit(S, env, null, 'Start-up job skipped: set name', em, 'No account with this email.'); done[key] = Date.now(); store.save(S); continue; }
    const was = Core.personName(u); u.firstname = name; u.lastname = '';
    Core._.audit(S, env, null, 'Name corrected', name, `${em}: was "${was}" (server configuration)`);
    done[key] = Date.now(); store.save(S);
  }
}
/* Once at start-up: mark a learner's course as completed (server/site-admins.js `markCompleted` [{email, course}]), course by
   exact short name, else full name (not archived); same as op markCompleted (activities done, certificate, badges). */
function markCompletedAtStart(list) {
  const done = S.site.markedCompleted || (S.site.markedCompleted = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  for (const {email, course, fullScore} of list || []) {
    const key = norm(email) + ' / ' + norm(course) + (fullScore ? ' / 100%' : ''); if (done[key]) continue;
    const u = S.users.find(x => norm(x.email) === norm(email)), live = S.courses.filter(c => c.status !== 'archived');
    let cs = live.filter(c => norm(c.shortname) === norm(course)); if (!cs.length) cs = live.filter(c => norm(c.fullname) === norm(course));
    const admin = S.users.find(x => x.builtinAdmin && !x.suspended) || S.users.find(x => x.admin && !x.suspended);
    if (!u || cs.length !== 1 || !admin) { Core._.audit(S, env, null, 'Start-up job skipped: mark completed', `${email} / ${course}`, `${u ? '' : 'no account with this email; '}${cs.length} courses match${admin ? '' : '; no administrator'}`); done[key] = Date.now(); store.save(S); continue; }
    try { mutate(() => Core._.OPS.markCompleted(S, Core.H(S, admin.id), {cid:cs[0].id, userId:u.id, fullScore:!!fullScore}, env)); }
    catch (e) { Core._.audit(S, env, null, 'Start-up job skipped: mark completed', `${email} / ${course}`, e.message); }
    (S.site.markedCompleted ||= {})[key] = Date.now(); store.save(S);
  }
}
/* Once at start-up: new due date for every learner of an HR course who has not finished it (server/site-admins.js
   `hrDue` [{course, due:'YYYY-MM-DDTHH:MM' India time, run}]), course by exact short name, else full name (not archived).
   Reminders already sent are not repeated, a "missed" alert waits for the new date, and each person gets the
   hrDueChanged email (new date and time, their progress, link). */
function hrDueAtStart(list) {
  const done = S.site.hrDueSet || (S.site.hrDueSet = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  for (const {course, due, run} of list || []) {
    const key = norm(course) + ' @ ' + due + (run ? ' #' + run : ''); if (done[key]) continue;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(due || ''); if (!m) { console.log(`HR due date "${due}" is not YYYY-MM-DDTHH:MM; skipped`); continue; }
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - 330 * 6e4;
    const live = S.courses.filter(c => c.status !== 'archived'); let cs = live.filter(c => norm(c.shortname) === norm(course)); if (!cs.length) cs = live.filter(c => norm(c.fullname) === norm(course));
    if (cs.length !== 1) { Core._.audit(S, env, null, 'Start-up job skipped: HR due date', course, `${cs.length} courses match`); done[key] = Date.now(); store.save(S); continue; }
    const c = cs[0], h = Core.H(S, null); let n = 0;
    const day = new Date(t).toLocaleDateString('en-GB', {day:'numeric', month:'long', year:'numeric', timeZone:'Asia/Kolkata'}), time = new Date(t).toLocaleTimeString('en-US', {hour:'numeric', minute:'2-digit', timeZone:'Asia/Kolkata'});
    const today = day === new Date().toLocaleDateString('en-GB', {day:'numeric', month:'long', year:'numeric', timeZone:'Asia/Kolkata'}), dueText = `${today ? 'today, ' : ''}${day}, ${time} IST`;
    for (const e of S.enrol.filter(x => x.courseId === c.id && !x.completedAt && h.isLearner(c.id, x.userId))) {
      const u = h.user(e.userId); if (!u || (u.suspended && !u.hrTemp)) continue;
      if (u.suspended && u.hrExpired) { u.suspended = false; delete u.hrExpired; delete u.inactiveSince; } // access ended by the old date: back until the new one
      e.due = t; e.hrRem = [2, 1]; e.hrMissed = false; e.remindersSent = []; e.lockNotified = false;
      Core._.notifyT(S, env, 'hrDueChanged', u.id, {course:c.fullname, due:dueText, progress:Core.H(S, u.id).progress(c.id, u.id), short:`Due ${dueText}`}, 'course', c.id);
      n++;
    }
    Core._.audit(S, env, null, 'HR due date changed', c.shortname, `${n} learners: due ${Core._.fmtD(t)}; each emailed (server configuration)`);
    console.log(`HR due date for "${c.fullname}": ${n} learners now due ${Core._.fmtD(t)}.`);
    done[key] = Date.now(); store.save(S);
  }
}
/* Once at start-up: a reminder to every learner of an HR course who has not finished it (server/site-admins.js `hrRemind`
   [{course, run}]), with their due date and time ("today, …, 7:00 PM IST") and progress (template hrDueToday). */
function hrRemindAtStart(list) {
  const done = S.site.hrReminded || (S.site.hrReminded = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  const ist = t => { const day = new Date(t).toLocaleDateString('en-GB', {day:'numeric', month:'long', year:'numeric', timeZone:'Asia/Kolkata'}), time = new Date(t).toLocaleTimeString('en-US', {hour:'numeric', minute:'2-digit', timeZone:'Asia/Kolkata'});
    return `${day === new Date().toLocaleDateString('en-GB', {day:'numeric', month:'long', year:'numeric', timeZone:'Asia/Kolkata'}) ? 'today, ' : 'on '}${day}, at ${time} IST`; };
  for (const {course, run} of list || []) {
    const key = norm(course) + (run ? ' #' + run : ''); if (done[key]) continue;
    const live = S.courses.filter(c => c.status !== 'archived'); let cs = live.filter(c => norm(c.shortname) === norm(course)); if (!cs.length) cs = live.filter(c => norm(c.fullname) === norm(course));
    if (cs.length !== 1) { Core._.audit(S, env, null, 'Start-up job skipped: HR reminder', course, `${cs.length} courses match`); done[key] = Date.now(); store.save(S); continue; }
    const c = cs[0], h = Core.H(S, null); let n = 0;
    for (const e of S.enrol.filter(x => x.courseId === c.id && !x.completedAt && h.isLearner(c.id, x.userId))) {
      const u = h.user(e.userId); if (!u || u.suspended) continue;
      Core._.notifyT(S, env, 'hrDueToday', u.id, {course:c.fullname, due:e.due ? ist(e.due) : 'soon', progress:Core.H(S, u.id).progress(c.id, u.id), short:e.due ? `Due ${ist(e.due)}` : 'Reminder'}, 'course', c.id); n++;
    }
    Core._.audit(S, env, null, 'HR reminder sent', c.shortname, `${n} learners who have not finished (server configuration)`);
    done[key] = Date.now(); store.save(S);
  }
}
/* Once at start-up: make a course an HR course (server/site-admins.js `makeHR`), by full or short name. Its learners stay
   enrolled with their progress and become HR enrolments (HR Analytics); due dates already passed raise no "missed" alerts. */
function makeHRAtStart(list) {
  const done = S.site.hrMade || (S.site.hrMade = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  for (const name of list || []) {
    const key = norm(name); if (done[key]) continue;
    const found = S.courses.filter(c => c.status !== 'archived' && (norm(c.fullname) === key || norm(c.shortname) === key));
    if (found.length !== 1) { console.log(`HR course "${name}": ${found.length ? 'several' : 'no'} matching courses; skipped (tried again at the next start)`); continue; }
    const c = found[0], h = Core.H(S, null), now = Date.now(); let n = 0;
    c.hr = true; c.selfenrol = false; Core._.hrCertificate(S, env, c);
    for (const e of S.enrol) if (e.courseId === c.id && h.isLearner(c.id, e.userId)) {
      e.hr = true; n++;
      if (e.due && e.due <= now) e.hrMissed = true; // already overdue before the move: no alert to the administrators
      else if (e.due) e.hrRem = [2, 1].filter(d => e.due - now <= d * 864e5);
    }
    Core._.audit(S, env, null, 'Course made an HR course', c.shortname, `${n} learner${n === 1 ? '' : 's'} kept with their progress (server configuration)`);
    console.log(`"${c.fullname}" is now an HR course (${n} learners kept).`);
    done[key] = now; store.save(S);
  }
}
function mergeCoursesAtStart(list) {
  const done = S.site.coursesMerged || (S.site.coursesMerged = {});
  const norm = x => String(x || '').toLowerCase().replace(/[\u2010-\u2015-]/g, '-').replace(/\s+/g, ' ').trim();
  const find = name => S.courses.filter(c => norm(c.fullname) === norm(name) || norm(c.shortname) === norm(name));
  for (const {from, into} of list || []) {
    const key = norm(from) + ' → ' + norm(into); if (done[key]) continue;
    const f = find(from), t = find(into);
    if (f.length !== 1 || t.length !== 1) { console.log(`Move learners "${from}" → "${into}": ${f.length} and ${t.length} matching courses; skipped`); continue; }
    // Act as an administrator directly (not through Core.run, whose sign-in checks refuse an account that still has to
    // change its starting password or set up two-step sign-in). Nothing here may stop the server from starting.
    const admin = S.users.find(u => u.builtinAdmin && !u.suspended) || S.users.find(u => u.admin && !u.suspended);
    if (!admin) { console.log('Move learners: no administrator account; skipped'); continue; }
    const merge = (st, payload) => Core._.OPS.mergeCourse(st, Core.H(st, admin.id), payload, env);
    try {
      const plan = merge(Core.clone(S), {from:f[0].id, into:t[0].id, preview:true});
      if (!plan.learners) { S.site.coursesMerged = {...(S.site.coursesMerged || {}), [key]:Date.now()}; store.save(S); console.log(`Move learners "${from}" → "${into}": nobody to move`); continue; }
      const dir = path.join(DATA, 'backups'); fs.mkdirSync(dir, {recursive:true});
      const file = path.join(dir, 'before-moving-learners-' + new Date().toISOString().replace(/[:.]/g, '-') + '.db');
      store.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
      const r = mutate(() => merge(S, {from:f[0].id, into:t[0].id}));
      S.site.coursesMerged = {...(S.site.coursesMerged || {}), [key]:Date.now()}; store.save(S);
      console.log(`Moved ${r.learners} learners (${r.records} progress records) from "${f[0].fullname}" to "${t[0].fullname}". Backup: ${file}`);
    } catch (e) { console.log(`Move learners "${from}" → "${into}" failed: ${e.message}`); }
  }
}
/* Once per account listed under "unenrolLearner" in server/site-admins.js: remove its learner enrolments in every course */
function unenrolLearner(list) {
  const done = S.site.learnerUnenrolled || (S.site.learnerUnenrolled = {}); let changed = false;
  for (const entry of (list || []).map(x => String(x).trim().toLowerCase()).filter(Boolean)) {
    if (done[entry]) continue;
    const u = Core.findUser(S, entry) || S.users.find(x => String(x.email).toLowerCase() === entry);
    if (!u) continue; // not created yet: try again at the next start-up
    const h = Core.H(S, u.id), mine = S.enrol.filter(e => e.userId === u.id && h.role(e.role)?.caps?.['mod:submit']);
    for (const e of mine) {
      const c = S.courses.find(x => x.id === e.courseId);
      S.enrol = S.enrol.filter(x => x !== e);
      S.groups.filter(g => g.courseId === e.courseId).forEach(g => g.members = (g.members || []).filter(m => m !== u.id));
      Core._.audit(S, env, null, 'Removed from course', `${c ? c.shortname : e.courseId} › ${u.username}`, 'As a learner, by server configuration (site-admins.js)');
    }
    done[entry] = Date.now(); changed = true;
    console.log(`Learner enrolments removed for ${entry}: ${mine.length}`);
  }
  if (changed) store.save(S);
}
/* Delete the accounts listed under "remove" in server/site-admins.js (or NB_REMOVE_ACCOUNTS) */
// Each listed account is removed ONCE (S.site.accountsRemoved), so someone added again later, for example assigned an HR course,
// is kept. A site that has no record yet (before this rule) records its list as done: those accounts were removed at earlier starts.
function removeAccounts(list) {
  const keep = new Set(siteConfig.admins.map(x => String(x).toLowerCase()));
  const first = !S.site.accountsRemoved, done = S.site.accountsRemoved || (S.site.accountsRemoved = {});
  let changed = first;
  for (const entry of list.map(x => String(x).trim().toLowerCase()).filter(Boolean)) {
    if (done[entry]) continue;
    done[entry] = Date.now(); changed = true;
    if (first) continue;
    const u = S.users.find(x => Core.sameName(x.username, entry) || Core.sameName(x.email, entry));
    if (!u || u.builtinAdmin || keep.has(String(u.email).toLowerCase())) continue;
    if (u.admin && !S.users.some(x => x.admin && x.id !== u.id && !x.suspended)) { console.log(`Not removing ${u.username}: it is the only administrator.`); continue; }
    S.users = S.users.filter(x => x.id !== u.id); S.enrol = S.enrol.filter(e => e.userId !== u.id); S.sysroles = S.sysroles.filter(r => r.userId !== u.id);
    S.groups.forEach(g => g.members = g.members.filter(m => m !== u.id));
    S.cohorts.forEach(c => { c.members = c.members.filter(m => m !== u.id); c.leads = c.leads.filter(m => m !== u.id); c.trainers = c.trainers.filter(m => m !== u.id); });
    S.tokens = (S.tokens || []).filter(t => t.userId !== u.id);
    Core._.audit(S, env, null, 'User removed by server configuration', u.username, u.email);
    store.dropUserSessions(u.id);
    console.log(`Removed account ${u.username} (${u.email}) as listed in server/site-admins.js.`);
    changed = true;
  }
  if (changed) store.save(S);
}
/* Turn a demo site into a clean one: back up, then keep only real accounts, site settings and the audit history */
function removeDemoData() {
  if (!S.site.demo || DEMO) return false;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-'), dir = path.join(DATA, 'backups', 'before-demo-removal-' + stamp);
  fs.mkdirSync(dir, {recursive:true});
  store.db.exec(`VACUUM INTO '${path.join(dir, 'nbacademy.db').replace(/'/g, "''")}'`);
  for (const d of ['files', 'scorm']) { const from = path.join(DATA, d); if (fs.existsSync(from)) { fs.cpSync(from, path.join(dir, d), {recursive:true}); fs.rmSync(from, {recursive:true, force:true}); } }
  fs.mkdirSync(path.join(DATA, 'files'), {recursive:true});
  const isDemoUser = u => /@nbacademy\.example$/i.test(String(u.email || ''));
  const keep = S.users.filter(u => !isDemoUser(u)), ids = new Set(keep.map(u => u.id));
  const E = Core.emptyState();
  E.site = {...S.site, demo:false};
  E.users = keep;
  E.sysroles = S.sysroles.filter(r => ids.has(r.userId) && E.roles.some(x => x.id === r.roleId));
  E.audit = S.audit;
  E.tokens = (S.tokens || []).filter(t => ids.has(t.userId));
  E.outbox = (S.outbox || []).filter(m => keep.some(u => u.email === m.to));
  E.categories = [{id:env.uid('k'), name:'Miscellaneous'}];
  const removedUsers = S.users.length - keep.length, removedCourses = S.courses.length;
  for (const u of S.users) if (!ids.has(u.id)) store.dropUserSessions(u.id);
  S = E;
  Core._.audit(S, env, null, 'Demo data removed', S.site.name, `${removedCourses} courses and ${removedUsers} demo accounts removed; backup in ${path.relative(DATA, dir)}`);
  store.save(S);
  console.log(`Demo data removed: ${removedCourses} courses and ${removedUsers} demo accounts. A backup of the previous data is in ${dir}`);
  return true;
}
const siteConfig = require('./site-admins');
ensureSiteAdmins();
removeDemoData();
// Meeting server secret given in the environment (NB_MEET_SECRET) is never stored; the settings page only shows that it is set
S.site.meetings = {server:'', appId:'nbacademy', secret:'', ...(S.site.meetings || {}), secretInEnv:!!process.env.NB_MEET_SECRET};
if (process.env.NB_MEET_URL) S.site.meetings.server = process.env.NB_MEET_URL.replace(/\/+$/, '');
if (process.env.NB_MEET_APP_ID) S.site.meetings.appId = process.env.NB_MEET_APP_ID;
// Clean up data from older versions (Company field removed, "Training" renamed to "Training Team")
{ const changes = Core.tidyData(S); if (changes.length) { for (const c of changes) { Core._.audit(S, env, null, 'Data clean-up', S.site.name, c); console.log('Data clean-up: ' + c); } store.save(S); } }
// Demo mode keeps the demo accounts (including 'admin'); the remove list applies to the real site
removeAccounts(process.env.NB_REMOVE_ACCOUNTS !== undefined ? process.env.NB_REMOVE_ACCOUNTS.split(',') : DEMO ? [] : siteConfig.remove);
if (!DEMO) unenrolLearner(siteConfig.unenrolLearner);
// Once (2 Dec 2026, afternoon): emails refused by Gmail for too many sign-ins (454 4.7.0) are queued again, now sent in batches
if (!S.site.failedRequeued2) { const n = Core.requeueFailed(S); S.site.failedRequeued2 = Date.now(); if (n) { Core._.audit(S, env, null, 'Failed emails sent again', '', `${n} email${n === 1 ? '' : 's'} (once, at start-up, after the Gmail sign-in limit)`); console.log(`${n} failed emails queued again.`); } store.save(S); }
// Once (2 Dec 2026): emails that failed during the big uploads are queued again
if (!S.site.failedRequeued1) { const n = Core.requeueFailed(S); S.site.failedRequeued1 = Date.now(); if (n) { Core._.audit(S, env, null, 'Failed emails sent again', '', `${n} email${n === 1 ? '' : 's'} (once, at start-up)`); console.log(`${n} failed emails queued again.`); } store.save(S); }
if (!DEMO) try { addCertificateAtStart(siteConfig.addCertificate); } catch (e) { console.log('Certificates at start-up failed: ' + e.message); }
if (!DEMO) try { linkedinFollowUpAtStart(siteConfig.linkedinFollowUp); } catch (e) { console.log('LinkedIn follow-up failed: ' + e.message); }
if (!DEMO) try { moveHRLearnersAtStart(siteConfig.moveHRLearners); } catch (e) { console.log('Moving HR learners failed: ' + e.message); }
if (!DEMO) try { deleteCoursesAtStart(siteConfig.deleteCourses); } catch (e) { console.log('Deleting courses failed: ' + e.message); }
if (!DEMO) try { restoreCoursesAtStart(siteConfig.restoreCourses); } catch (e) { console.log('Restoring courses failed: ' + e.message); }
if (!DEMO) try { keepCourseAtStart(siteConfig.keepCourse); } catch (e) { console.log('Keep course failed: ' + e.message); }
if (!DEMO) try { setTeamsAtStart(siteConfig.setTeams); } catch (e) { console.log('Setting teams failed: ' + e.message); }
if (!DEMO) try { certDesignAtStart(siteConfig.certDesign); } catch (e) { console.log('Certificate design failed: ' + e.message); }
if (!DEMO) try { addBadgeAtStart(siteConfig.addBadge); } catch (e) { console.log('Adding badges failed: ' + e.message); }
if (!DEMO) try { openCoursesAtStart(siteConfig.openCourses); } catch (e) { console.log('Opening courses failed: ' + e.message); }
if (!DEMO) try { setNamesAtStart(siteConfig.setNames); } catch (e) { console.log('Setting names failed: ' + e.message); }
if (!DEMO) try { markCompletedAtStart(siteConfig.markCompleted); } catch (e) { console.log('Marking completed failed: ' + e.message); }
if (!DEMO) try { hrDueAtStart(siteConfig.hrDue); } catch (e) { console.log('HR due dates failed: ' + e.message); }
if (!DEMO) try { hrRemindAtStart(siteConfig.hrRemind); } catch (e) { console.log('HR reminders failed: ' + e.message); }
if (!DEMO) try { makeHRAtStart(siteConfig.makeHR); } catch (e) { console.log('HR courses at start-up failed: ' + e.message); }
if (!DEMO) try { setDueAtStart(siteConfig.setDue); } catch (e) { console.log('Due dates at start-up failed: ' + e.message); }
if (!DEMO) try { mergeCoursesAtStart(siteConfig.mergeCourses); } catch (e) { console.log('Move learners at start-up failed: ' + e.message); }

/* Run an operation. If it fails part-way, reload the last saved state so nothing half-done remains. */
/* Progress reports: frequent (every few seconds per learner watching a video), and they change only the person's own records */
const PROGRESS_OPS = new Set(['heartbeat', 'touch', 'saveProgress', 'docTime', 'scormCommit']);
let fullSaveTimer = null;
function fullSaveSoon() { if (fullSaveTimer) return; fullSaveTimer = setTimeout(() => { fullSaveTimer = null; try { store.save(S); } catch (e) { console.error('Save error:', e.message); } }, 60e3); fullSaveTimer.unref?.(); }
function runOp(uid, name, payload) {
  try {
    const r = Core.run(S, uid, name, payload, env);
    if (PROGRESS_OPS.has(name)) { store.saveFor(S, uid); fullSaveSoon(); } else { store.save(S); forgetAccess(); }
    return r;
  }
  catch (e) { S = store.load(); forgetAccess(); throw e; }
}
function mutate(fn) { try { const r = fn(); store.save(S); forgetAccess(); return r; } catch (e) { S = store.load(); forgetAccess(); throw e; } }

/* ---------- Scheduler and email delivery ---------- */
function runTick() { try { const n = Core.tick(S, env); if (n) { store.save(S); forgetAccess(); } } catch (e) { console.error('Scheduler error:', e.message); S = store.load(); } }
let mailing = false;
/* Plain-language advice for the most common mail server refusals */
function smtpHint(cfg, msg) {
  const google = /gmail|google/i.test(cfg.host || '') || /gsmtp|google\.com/i.test(msg), ms = /office365|outlook|microsoft/i.test(cfg.host || '');
  if (/\b535\b|BadCredentials|Username and Password not accepted|authentication failed/i.test(msg)) {
    if (google) return ' — Google did not accept the username or password. Use the full email address as the username and an app password (16 letters from myaccount.google.com/apppasswords, for that same account) as the password, not the normal password. Save, then test again. If you cannot create app passwords, your Google Workspace admin has turned them off: ask them to allow app passwords for this mailbox, or to set up the SMTP relay (smtp-relay.gmail.com).';
    if (ms) return ' — Microsoft did not accept the sign-in. SMTP sign-in (SMTP AUTH) must be allowed for this mailbox in the Microsoft 365 admin centre, and accounts with multi-factor sign-in need an app password.';
    return ' — The mail server did not accept the username or password.';
  }
  if (/ETIMEDOUT|ECONNREFUSED|timed out/i.test(msg)) return ' — The mail server could not be reached. Check the server name and port; your hosting may block outgoing mail ports (try 587, or 465 with "Use TLS from the start").';
  if (/ENOTFOUND/i.test(msg)) return ' — There is no server with that name. Check the SMTP server address.';
  return '';
}
/* Email delivery: up to 25 emails per connection and sign-in (Gmail refuses too many sign-ins: 454 4.7.0), then the next batch
   a few seconds later. "Try later" replies (4xx) and Gmail's daily limit (5.4.5) do not count as failures: sending pauses
   (10 minutes, or an hour for the daily limit) and the emails stay queued. */
let mailPauseUntil = 0, mailPauseWhy = '', mailPauses = 0, mailLastSent = 0;   // pauses in a row: each one waits longer (10, 20, 40, 60 minutes)
const mailWait = msg => /\b5\.4\.5\b|quota|limit exceeded/i.test(msg) ? 60 * 6e4 : 10 * 6e4;
async function deliverMail() {
  const cfg = S.site.email; if (mailing || !cfg?.enabled || !cfg.host || Date.now() < mailPauseUntil) return; mailing = true;
  let more = false;
  try {
    const batch = S.outbox.filter(x => x.status === 'queued').slice(0, 25); if (!batch.length) return;
    for (const m of batch) { m.body = absolutize(m.body, publicBase()); if (m.html) m.html = absolutize(m.html, publicBase()); }
    let paused = false;
    const pause = (why, ms) => { if (paused) return; paused = true; mailPauses++; ms = Math.min(60 * 6e4, Math.max(ms, ms * 2 ** (mailPauses - 1))); mailPauseUntil = Date.now() + ms; mailPauseWhy = why; console.log(`Email paused for ${Math.round(ms / 6e4)} minutes: ${why}`); };
    let res = null;
    try { res = await sendMany(cfg, batch); }
    catch (e) {   // nothing sent: connection or sign-in failed
      const wait = e.temporary || /\b4\d\d\b|5\.4\.5|quota/i.test(e.message);
      if (wait) pause(e.message, mailWait(e.message));
      for (const m of batch) { m.error = e.message + smtpHint(cfg, e.message) + (wait ? ' Sending again automatically shortly.' : ''); if (!wait) { m.tries = (m.tries || 0) + 1; m.status = m.tries >= 3 ? 'failed' : 'queued'; } }
    }
    if (res) res.forEach((r, i) => { const m = batch[i];
      if (r.ok) { m.status = 'sent'; m.sentAt = Date.now(); m.error = ''; mailLastSent = m.sentAt; if (!paused) { mailPauses = 0; mailPauseWhy = ''; } return; }
      const wait = r.temporary || /5\.4\.5|quota/i.test(r.error); m.error = r.error + smtpHint(cfg, r.error);
      if (wait) { pause(r.error, mailWait(r.error)); m.waits = (m.waits || 0) + 1; if (m.waits >= 20) m.status = 'failed'; }
      else { m.tries = (m.tries || 0) + 1; m.status = m.tries >= 3 ? 'failed' : 'queued'; } });
    store.save(S);
    more = Date.now() >= mailPauseUntil && S.outbox.some(x => x.status === 'queued' && (x.tries || 0) === 0);
  } finally { mailing = false; }
  // more waiting (e.g. welcome emails after a big upload): the next batch in a few seconds instead of 30
  if (more) setTimeout(() => deliverMail().catch(() => {}), 3000);
}

/* ---------- SCORM ---------- */
function extractScorm(fileId, cmid) {
  const fp = store.filePath(fileId); if (!fs.existsSync(fp)) throw new Core.OpError('The package file is missing.', 400);
  let files, info;
  try { files = resolvePackage(unzip(fs.readFileSync(fp))).filter(f => !/(^|\/)__MACOSX\//.test(f.name)); info = scormLaunch(files); } catch (e) { throw new Core.OpError(`This SCORM package cannot be used: ${e.message}`, 400); }
  const dir = store.scormDir(cmid); fs.rmSync(dir, {recursive:true, force:true});
  for (const f of files) { const out = path.join(dir, f.name); if (!out.startsWith(dir + path.sep)) continue; fs.mkdirSync(path.dirname(out), {recursive:true}); fs.writeFileSync(out, f.data); }
  fs.writeFileSync(path.join(dir, '.package'), fileId); SCORM_OK.delete(cmid); SCORM_PATHS.clear();
  return info;
}
function ensureScorm(m) {
  const dir = store.scormDir(m.id), marker = path.join(dir, '.package');
  // Packages from before SCORM 2004 support (no scormVersion yet) are read again, so their launch file is found the new way
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === m.packageId && m.scormVersion) return;
  const info = extractScorm(m.packageId, m.id);
  if (m.launch !== info.launch || m.scormVersion !== info.version) mutate(() => { m.launch = info.launch; m.scormVersion = info.version; m.scormFiles = info.files; m.single = info.single; });
}
const SCORM_TYPES = {'.html':'text/html; charset=utf-8', '.htm':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.xml':'application/xml', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif', '.svg':'image/svg+xml', '.webp':'image/webp', '.mp4':'video/mp4', '.webm':'video/webm', '.mp3':'audio/mpeg', '.wav':'audio/wav', '.woff':'font/woff', '.woff2':'font/woff2', '.ttf':'font/ttf', '.pdf':'application/pdf', '.vtt':'text/vtt', '.swf':'application/x-shockwave-flash', '.mjs':'text/javascript', '.txt':'text/plain; charset=utf-8', '.xsd':'application/xml', '.dtd':'application/xml-dtd', '.ico':'image/x-icon', '.bmp':'image/bmp', '.otf':'font/otf', '.eot':'application/vnd.ms-fontobject', '.m4a':'audio/mp4', '.m4v':'video/mp4', '.ogg':'audio/ogg', '.oga':'audio/ogg', '.ogv':'video/ogg', '.aac':'audio/aac', '.wasm':'application/wasm', '.csv':'text/csv', '.webmanifest':'application/manifest+json', '.map':'application/json'};

/* SCORM files. A Storyline package is a thousand files or more, and the course shows nothing until its
   big scripts (several MB) and the first slide's files have arrived. So each file is cheap to serve:
   the package is checked once per run, file look-ups are remembered, text files are sent gzipped (made
   once, kept in data/scorm-gz), and the browser keeps every file: links carry the package id
   (/scorm/<mod>~<package>/…), so a new upload gets new links and the old copies are never used again. */
const gzippable = t => /^text\/|javascript|json|xml|svg/.test(t || '');
function scormPrepared(m) {
  if (SCORM_OK.get(m.id) === m.packageId && m.scormVersion) return;
  ensureScorm(m); SCORM_OK.set(m.id, m.packageId); SCORM_PATHS.clear();
  setTimeout(() => warmScorm(m.id, m.packageId).catch(() => {}), 50);
}
function scormFile(cmid, pkg, rel) {
  const key = cmid + '\u0000' + pkg + '\u0000' + rel; if (SCORM_PATHS.has(key)) return SCORM_PATHS.get(key);
  const dir = store.scormDir(cmid); let fp = path.join(dir, rel), hit = null;
  if (fp.startsWith(dir + path.sep) && !fs.existsSync(fp)) { // packages made on Windows sometimes differ only in capital letters from what they link to
    let cur = dir; for (const part of rel.split('/')) { const h = fs.existsSync(cur) && fs.statSync(cur).isDirectory() ? fs.readdirSync(cur).find(x => x.toLowerCase() === part.toLowerCase()) : null; if (!h) { cur = null; break; } cur = path.join(cur, h); }
    if (cur) fp = cur;
  }
  if (fp.startsWith(dir + path.sep)) { try { const st = fs.statSync(fp); if (st.isFile()) hit = {fp, size:st.size, mtime:Math.floor(st.mtimeMs)}; } catch (e) {} }
  if (SCORM_PATHS.size > 20000) SCORM_PATHS.clear();
  SCORM_PATHS.set(key, hit); return hit;
}
// The gzipped copy of a text file (made once, off the main thread); null when gzip does not help
function scormGz(cmid, pkg, rel, f) {
  const out = path.join(GZ_DIR, cmid, String(pkg).replace(/[^\w-]/g, '_'), rel + '.gz');
  if (!out.startsWith(GZ_DIR + path.sep)) return Promise.resolve(null);
  try { const st = fs.statSync(out); if (st.mtimeMs >= f.mtime) return Promise.resolve(st.size ? {file:out, size:st.size} : null); } catch (e) {}
  if (GZ_JOBS.has(out)) return GZ_JOBS.get(out);
  const job = (async () => {
    const buf = await fs.promises.readFile(f.fp);
    const gz = await new Promise((ok, no) => zlib.gzip(buf, {level:6}, (e, r) => e ? no(e) : ok(r)));
    const keep = gz.length < buf.length * 0.9; await fs.promises.mkdir(path.dirname(out), {recursive:true});
    const tmp = out + '.' + process.pid + '.tmp'; await fs.promises.writeFile(tmp, keep ? gz : ''); await fs.promises.rename(tmp, out); // an empty copy means "send it as it is"
    return keep ? {file:out, size:gz.length} : null;
  })().catch(() => null).finally(() => GZ_JOBS.delete(out));
  GZ_JOBS.set(out, job); return job;
}
// After a package is first opened, gzip its text files in the background, so learners never wait for it
async function warmScorm(cmid, pkg) {
  const base = path.join(GZ_DIR, cmid), mine = String(pkg).replace(/[^\w-]/g, '_'), done = path.join(base, mine, '.done');
  try { for (const d of fs.readdirSync(base)) if (d !== mine) fs.rmSync(path.join(base, d), {recursive:true, force:true}); } catch (e) {} // copies of earlier uploads
  if (fs.existsSync(done)) return;
  const dir = store.scormDir(cmid), walk = d => fs.readdirSync(d, {withFileTypes:true}).flatMap(x => x.isDirectory() ? walk(path.join(d, x.name)) : [path.join(d, x.name)]);
  for (const fp of walk(dir)) {
    if (SCORM_OK.get(cmid) !== pkg) return; // a new package came in
    if (!gzippable(SCORM_TYPES[path.extname(fp).toLowerCase()])) continue;
    const st = fs.statSync(fp); if (st.size < 1024) continue;
    await scormGz(cmid, pkg, path.relative(dir, fp).split(path.sep).join('/'), {fp, size:st.size, mtime:Math.floor(st.mtimeMs)});
  }
  fs.mkdirSync(path.dirname(done), {recursive:true}); fs.writeFileSync(done, String(Date.now()));
}
async function serveScorm(req, res, p) {
  const me = currentUser(req); if (!me) return sendErr(res, 401, 'Please log in.');
  const [, , seg, ...rest] = p.split('/'), [cmid, ver] = seg.split('~'), m = S.mods[cmid];
  if (!m || m.type !== 'scorm' || !accessOk(me.uid + '\u0000s\u0000' + cmid, () => { if (Core.modAccess(S, me.uid, m)) return true; const V = Core.view(S, me.uid); return V?.mods[cmid] && !V.mods[cmid].oversightOnly; })) return sendErr(res, 404, 'Not found.');
  const page = (title, msg) => send(res, 200, `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:15px/1.5 system-ui,sans-serif;padding:24px;color:#15212b"><h2 style="margin:0 0 8px">${title}</h2><p>${msg.replace(/[<>&]/g, c => ({'<':'&lt;', '>':'&gt;', '&':'&amp;'}[c]))}</p>`, {'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store'});
  try { scormPrepared(m); } catch (e) { return page('This SCORM package could not be opened', e.message + ' Ask an administrator to upload the package again.'); }
  let rel; try { rel = decodeURIComponent(rest.join('/')); } catch (e) { return sendErr(res, 400, 'Bad file name.'); }
  const f = scormFile(cmid, m.packageId, rel);
  if (!f) return rel === (m.launch || '').split('?')[0] ? page('The start page of this package is missing', `The package says it starts at "${rel}", but that file is not in the package. Ask an administrator to upload the package again.`) : sendErr(res, 404, 'Not found.');
  const type = SCORM_TYPES[path.extname(f.fp).toLowerCase()] || 'application/octet-stream', current = ver && ver === String(m.packageId);
  const tag = `"${f.size.toString(36)}-${f.mtime.toString(36)}"`;
  const headers = {'Content-Type':type, 'Cache-Control':current ? 'private, max-age=31536000, immutable' : 'private, no-cache', 'Accept-Ranges':'bytes', Vary:'Accept-Encoding',
    'Content-Security-Policy':"default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: mediastream:; frame-ancestors 'self'"};
  const inm = req.headers['if-none-match'] || '';
  if (inm && inm.split(',').some(t => t.trim().replace(/^W\//, '').replace(/-gz"$/, '"') === tag)) { res.writeHead(304, {...SEC_HEADERS, ...headers, ETag:tag}); return res.end(); }
  // Byte ranges, so audio and video inside packages can stream and seek (Safari needs this)
  const total = f.size, range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range) {
    let a = range[1] === '' ? Math.max(0, total - Number(range[2])) : Number(range[1]), b = range[1] !== '' && range[2] !== '' ? Number(range[2]) : total - 1; b = Math.min(b, total - 1);
    if (a > b || a >= total) { res.writeHead(416, {...SEC_HEADERS, 'Content-Range':`bytes */${total}`}); return res.end(); }
    res.writeHead(206, {...SEC_HEADERS, ...headers, ETag:tag, 'Content-Range':`bytes ${a}-${b}/${total}`, 'Content-Length':b - a + 1}); if (req.method === 'HEAD') return res.end(); return fs.createReadStream(f.fp, {start:a, end:b}).pipe(res);
  }
  if (total >= 1024 && gzippable(type) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    const gz = await scormGz(cmid, m.packageId, rel, f);
    if (gz) { res.writeHead(200, {...SEC_HEADERS, ...headers, ETag:tag.slice(0, -1) + '-gz"', 'Content-Encoding':'gzip', 'Content-Length':gz.size}); if (req.method === 'HEAD') return res.end(); return fs.createReadStream(gz.file).pipe(res); }
  }
  res.writeHead(200, {...SEC_HEADERS, ...headers, ETag:tag, 'Content-Length':total}); if (req.method === 'HEAD') return res.end(); return fs.createReadStream(f.fp).pipe(res);
}
const EMAIL_ICON_CACHE = new Map();
/* Uploads in pieces (for files over 16 MB). The server is far from many users (high latency), and one
   connection over a long distance is slow, so the browser sends 8 MB pieces on several connections at once.
   Each piece is written straight into its place in the file, so pieces may arrive in any order. Progress is
   kept on disk next to the file, so an upload survives a server restart. */
const PIECE_MAX = 16 * 1024 * 1024;
const upDir = () => path.join(DATA, 'uploads');
const upPart = id => path.join(upDir(), id + '.part'), upMeta = id => path.join(upDir(), id + '.json');
const upRead = id => { if (!/^up_[a-f0-9]{24}$/.test(id)) return null; try { return JSON.parse(fs.readFileSync(upMeta(id), 'utf8')); } catch (e) { return null; } };
const upWrite = (id, u) => fs.writeFileSync(upMeta(id), JSON.stringify(u));
const upDrop = id => { fs.rmSync(upPart(id), {force:true}); fs.rmSync(upMeta(id), {force:true}); };
/* Disk space where NB Academy keeps its data, and unfinished uploads waiting there (Site administration › General) */
/* ---------- HR courses from a private Google Sheet ----------
   A Google service account reads the sheet: its JSON key is uploaded by an administrator (kept in data/.google-sa.json, never sent
   to browsers) or given in NB_GOOGLE_SA_FILE. The sheet is shared with the account's email as Viewer. Read every 5 minutes. */
const gkeyFile = () => process.env.NB_GOOGLE_SA_FILE || path.join(DATA, '.google-sa.json');
function googleKey() { try { const k = JSON.parse(fs.readFileSync(gkeyFile(), 'utf8')); return k.client_email && k.private_key ? k : null; } catch (e) { return null; } }
let gToken = null;
async function googleToken(k) {
  if (gToken && gToken.email === k.client_email && gToken.exp > Date.now() + 60e3) return gToken.token;
  const url = process.env.NB_GOOGLE_TOKEN_URL || k.token_uri || 'https://oauth2.googleapis.com/token', iat = Math.floor(Date.now() / 1000);
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${b64({alg:'RS256', typ:'JWT'})}.${b64({iss:k.client_email, scope:'https://www.googleapis.com/auth/spreadsheets.readonly', aud:url, iat, exp:iat + 3600})}`;
  const jwt = `${body}.${crypto.sign('RSA-SHA256', Buffer.from(body), k.private_key).toString('base64url')}`;
  const r = await fetch(url, {method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion:jwt}), signal:AbortSignal.timeout(20e3)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Google did not accept the service account key (${j.error_description || j.error || r.status}). Upload a new key.`);
  gToken = {email:k.client_email, token:j.access_token, exp:Date.now() + (j.expires_in || 3600) * 1000}; return gToken.token;
}
async function readSheet(cfg) {
  const k = googleKey(); if (!k) throw new Error('No Google service account key yet. An administrator uploads it on this page.');
  const token = await googleToken(k), range = cfg.tab ? `'${cfg.tab.replace(/'/g, "''")}'!A1:Z` : 'A1:Z';
  const r = await fetch(`${process.env.NB_SHEETS_API || 'https://sheets.googleapis.com'}/v4/spreadsheets/${encodeURIComponent(cfg.sheetId)}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`,
    {headers:{Authorization:`Bearer ${token}`}, signal:AbortSignal.timeout(30e3)});
  const j = await r.json().catch(() => ({}));
  if (r.status === 403 || r.status === 404) throw new Error(`The sheet could not be opened. Share it with ${k.client_email} (Viewer) and check the link${cfg.tab ? ` and the tab name "${cfg.tab}"` : ''}.`);
  if (r.status === 400 && cfg.tab) throw new Error(`There is no tab called "${cfg.tab}" in the sheet.`);
  if (!r.ok) throw new Error(`Google Sheets answered ${r.status}${j.error?.message ? `: ${j.error.message}` : ''}.`);
  return j.values || [];
}
let sheetBusy = false;
async function syncHRSheet({preview = false, manual = false} = {}) {
  const cfg = S.site.hrSheet; if (!cfg?.sheetId || (!cfg.on && !preview)) { if (manual) throw Object.assign(new Error(cfg?.sheetId ? 'The Google Sheet sync is switched off. Switch it on first.' : 'Set up the Google Sheet first.'), {status:400}); return null; }
  if (sheetBusy && !preview) return null; if (!preview) sheetBusy = true;
  try {
    const values = await readSheet(cfg);
    if (preview) return Core.hrSheetApply(S, env, values, {preview:true});
    const r = mutate(() => Core.hrSheetApply(S, env, values));
    if (S.outbox.some(m => m.status === 'queued')) setImmediate(deliverMail);
    return r;
  } catch (e) {
    if (!preview) try { mutate(() => { if (S.site.hrSheet) S.site.hrSheet.last = {...(S.site.hrSheet.last || {}), time:Date.now(), error:e.message}; }); } catch (er) {}
    throw Object.assign(e, {status:e.status || 400});
  } finally { if (!preview) sheetBusy = false; }
}
function storageInfo() {
  let free = null, total = null; try { const s = fs.statfsSync(DATA); free = s.bavail * s.bsize; total = s.blocks * s.bsize; } catch (e) {}
  let pending = 0, pendingBytes = 0; try { for (const f of fs.readdirSync(upDir())) if (f.endsWith('.part')) { pending++; pendingBytes += (fs.statSync(path.join(upDir(), f)).blocks || 0) * 512; } } catch (e) {}
  return {free, total, pendingUploads:pending, pendingBytes};
}
const mbText = b => b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : Math.round(b / 1048576) + ' MB';
function upClean() { // forget pieced uploads untouched for a day
  try { const old = Date.now() - 24 * 3600e3; for (const f of fs.readdirSync(upDir())) if (f.endsWith('.json')) { const id = f.slice(0, -5), u = upRead(id); if (!u || u.touched < old) upDrop(id); } } catch (e) {}
}
/* ---------- HTTP helpers ---------- */
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; frame-src 'self' blob:; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'";
/* Live sessions held in NB Academy run on a Jitsi server (set in Site administration, or NB_MEET_URL / NB_MEET_APP_ID / NB_MEET_SECRET).
   Each person gets a link signed with the shared secret (JWT, HS256), so only NB Academy accounts can get in;
   trainers and admins join as moderators. The page may frame the meeting server, with camera, microphone and screen sharing. */
function meetingConfig() {
  const x = S.site.meetings || {};
  return {server:(process.env.NB_MEET_URL || x.server || '').replace(/\/+$/, ''), appId:process.env.NB_MEET_APP_ID || x.appId || 'nbacademy', secret:process.env.NB_MEET_SECRET || x.secret || ''};
}
function meetOrigin() { try { const s = meetingConfig().server; return s ? new URL(s).origin : ''; } catch (e) { return ''; } }
function jitsiToken(mt, r) {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000), mod = !!r.moderator;
  const payload = {aud:'jitsi', iss:mt.appId, sub:'*', room:r.room, iat:now, nbf:now - 60, exp:Math.floor(r.until / 1000), moderator:mod,
    context:{user:{id:r.id, name:r.name, email:r.email, moderator:String(mod), affiliation:mod ? 'owner' : 'member'}, features:{recording:String(mod), livestreaming:'false', 'screen-sharing':'true', transcription:'false', 'outbound-call':'false'}}};
  const data = b64({alg:'HS256', typ:'JWT'}) + '.' + b64(payload);
  return data + '.' + crypto.createHmac('sha256', mt.secret).update(data).digest('base64url');
}
function meetingUrl(mt, r) {
  const opts = ['config.prejoinConfig.enabled=false', 'config.disableDeepLinking=true', 'config.startWithAudioMuted=' + !r.moderator, 'config.enableWelcomePage=false', 'interfaceConfig.SHOW_JITSI_WATERMARK=false', 'interfaceConfig.MOBILE_APP_PROMO=false'];
  return `${mt.server}/${encodeURIComponent(r.room)}?jwt=${jitsiToken(mt, r)}#${opts.join('&')}`;
}
const SEC_HEADERS = {'Content-Security-Policy':CSP, 'X-Content-Type-Options':'nosniff', 'X-Frame-Options':'SAMEORIGIN', 'Referrer-Policy':'same-origin'};
function send(res, status, body, headers = {}) {
  const json = typeof body === 'object' && !Buffer.isBuffer(body);
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  // page data for administrators runs to megabytes with thousands of people: gzip it (about ten times smaller) when the browser accepts it
  const gz = json && buf.length > 2048 && /\bgzip\b/.test(res.req?.headers?.['accept-encoding'] || '');
  if (gz) buf = zlib.gzipSync(buf, {level:1});
  res.writeHead(status, {...SEC_HEADERS, 'Content-Length':buf.length, ...(json ? {'Content-Type':'application/json; charset=utf-8', Vary:'Accept-Encoding'} : {}), ...(gz ? {'Content-Encoding':'gzip'} : {}), ...headers});
  res.end(buf);
}
const sendErr = (res, status, msg, extra) => send(res, status, {error:msg, ...extra});
const redirect = (res, to, headers = {}) => { res.writeHead(302, {Location:to, ...headers}); res.end(); };
function cookies(req) { return Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))])); }
function sessionCookie(req, token, maxAge) {
  const secure = process.env.NB_SECURE_COOKIES === '1' || req.headers['x-forwarded-proto'] === 'https';
  return `nb_sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAge / 1000)}${secure ? '; Secure' : ''}`;
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(Object.assign(new Error('The upload is too large.'), {status:413})); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject);
  });
}
async function readJSON(req) { const b = await readBody(req, MAX_JSON); try { return b.length ? JSON.parse(b.toString('utf8')) : {}; } catch (e) { throw Object.assign(new Error('Invalid JSON.'), {status:400}); } }
const idleMs = () => (S.site.security?.sessionTimeout || 60) * 60e3;
/* Signed media links. Some phone browsers (Vivo, Oppo, Xiaomi and others) hand a video to their own player, which loads it
   again without the sign-in cookie. Each video, its captions and session recordings therefore carry a signed key (?k=)
   that stands in for the cookie for that one file and person. The key changes every 6 hours and is valid for 6 to 12 hours,
   so the link stays the same while someone watches. The secret is kept in the data folder, so keys survive restarts. */
let MEDIA_SECRET = null;
function mediaSecret() {
  if (MEDIA_SECRET) return MEDIA_SECRET;
  const f = path.join(DATA, '.media-key');
  try { MEDIA_SECRET = fs.readFileSync(f); } catch (e) { MEDIA_SECRET = crypto.randomBytes(32); try { fs.writeFileSync(f, MEDIA_SECRET, {mode:0o600}); } catch (e2) {} }
  return MEDIA_SECRET;
}
const mediaSig = (uid, fileId, exp) => crypto.createHmac('sha256', mediaSecret()).update(`${uid}|${fileId}|${exp}`).digest('base64url').slice(0, 32);
function mediaKey(uid, fileId, now = Date.now()) { const exp = (Math.ceil(now / 6 / 3600e3) + 1) * 6 * 3600e3; return `${uid}.${exp}.${mediaSig(uid, fileId, exp)}`; }
function mediaUser(fileId, k) {
  const m = /^([\w-]+)\.(\d+)\.([\w-]{32})$/.exec(k || ''); if (!m || Number(m[2]) < Date.now()) return null;
  const a = Buffer.from(m[3]), b = Buffer.from(mediaSig(m[1], fileId, Number(m[2]))); if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const u = S.users.find(x => x.id === m[1]); return u && !u.suspended ? {uid:u.id} : null;
}
/* A person's view of the site, plus signed keys for the videos they can watch */
function viewFor(uid) {
  const V = Core.view(S, uid); if (!V) return V; const keys = {};
  for (const m of Object.values(V.mods || {})) for (const id of [m.type === 'video' && m.fileId, m.type === 'video' && m.captionsId, m.recordingFileId]) if (id && !keys[id]) keys[id] = mediaKey(uid, id);
  V.mediaKeys = keys;
  // email delivery status for Site administration › Email log
  if (Core.H(S, uid).has('site:config')) V.mailStatus = {pausedUntil:mailPauseUntil > Date.now() ? mailPauseUntil : 0, why:mailPauseUntil > Date.now() ? mailPauseWhy : '', lastSent:mailLastSent || Math.max(0, ...S.outbox.map(m => m.sentAt || 0)), queued:S.outbox.filter(m => m.status === 'queued').length, failed:S.outbox.filter(m => m.status === 'failed').length};
  if (V.site.hrSheet || Core.H(S, uid).hrAccess() || Core.H(S, uid).has('site:config')) { const k = googleKey(); V.hrSheetAccount = k ? k.client_email : ''; }
  return V;
}
function currentUser(req) { const t = cookies(req).nb_sid; const uid = store.sessionUser(t, idleMs()); const u = uid && S.users.find(x => x.id === uid); return u && !u.suspended ? {uid, token:t} : null; }
function checkCsrf(req) { if (req.headers['x-nb-request'] !== '1') throw Object.assign(new Error('Missing request header.'), {status:403}); }
function startSession(req, res, uid, body) { const token = crypto.randomBytes(32).toString('hex'); store.createSession(token, uid, SESSION_TTL); return send(res, 200, body || {state:viewFor(uid), server:true}, {'Set-Cookie':sessionCookie(req, token, SESSION_TTL)}); }
const origin = req => siteUrl() || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;

/* Login throttling per IP (on top of per-account lockout) */
const fails = new Map();
const throttled = ip => { const f = fails.get(ip); return f && f.n >= 20 && Date.now() - f.t < 15 * 60e3; };
const failed = ip => { const f = fails.get(ip); if (!f || Date.now() - f.t > 15 * 60e3) fails.set(ip, {n:1, t:Date.now()}); else f.n++; };
/* Second factor: short-lived tickets between password and code */
const mfaTickets = new Map();

/* ---------- Page shell ---------- */
function shell() {
  const frag = fs.readFileSync(path.join(PUBLIC, 'app.html'), 'utf8');
  const cut = frag.indexOf('<div id="app">');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="nb-mode" content="server">${frag.slice(0, cut)}</head><body>${frag.slice(cut)}</body></html>`;
}
const BRAND_ASSETS = require('../public/js/brand-assets.js');
const FAVICON_PNG = Buffer.from(BRAND_ASSETS.icon.src.split(',')[1], 'base64'); // the red NoBroker mark
let SHELL = shell();
/* Which version of the app this server runs: a fingerprint of the files the browser loads. Open tabs compare it with the
   one they started with (GET /api/version) and offer a reload after an update. */
const BUILD = (() => { const hsh = crypto.createHash('sha256'); const add = f => { try { hsh.update(f); hsh.update(fs.readFileSync(path.join(PUBLIC, f))); } catch (e) {} };
  for (const f of fs.readdirSync(PUBLIC).filter(f => /\.(js|html)$/.test(f)).sort()) add(f);
  try { for (const f of fs.readdirSync(path.join(PUBLIC, 'js')).filter(f => f.endsWith('.js')).sort()) add('js/' + f); } catch (e) {}
  return hsh.digest('hex').slice(0, 12); })();
const MIME = {'.js':'text/javascript; charset=utf-8'};
const INLINE_TYPES = /^(image\/(png|jpe?g|gif|webp)|application\/pdf|text\/plain|text\/vtt|video\/(mp4|webm)|audio\/(mpeg|wav|ogg))$/;
const e = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;'}[c]));

function certLookup(code) {
  const c = S.certIssued.find(x => x.code === String(code).toUpperCase()); if (!c) return null;
  const m = S.mods[c.cmid], course = m ? S.courses.find(x => x.id === m.courseId) : null, u = S.users.find(x => x.id === c.userId);
  return {c, m, course, u};
}
function certPage(code) {
  const r = certLookup(code);
  const body = r ? `<h1>Certificate verified</h1><p><b>${e(r.u ? Core.personName(r.u) : 'Former user')}</b> was awarded <b>${e(r.m?.name || 'a certificate')}</b> for <b>${e(r.course?.fullname || 'a course')}</b> on ${new Date(r.c.time).toDateString()}.</p>
      ${r.c.expires ? `<p>${r.c.expires < Date.now() ? `<b style="color:#b0342b">Expired</b> on ${new Date(r.c.expires).toDateString()}.` : `Valid until ${new Date(r.c.expires).toDateString()}.`}</p>` : ''}<p>Code: <code>${e(r.c.code)}</code> · <a href="/cert/${e(r.c.code)}.pdf">Download PDF</a></p>`
    : `<h1>No certificate found</h1><p>The code <code>${e(code)}</code> does not match any certificate issued by ${e(S.site.name)}.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Certificate check · ${e(S.site.name)}</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:640px;margin:60px auto;padding:0 16px;color:#15212b}h1{font-size:1.6rem}code{background:#eef2f5;padding:2px 6px;border-radius:4px}</style></head><body>${body}<p><a href="/">${e(S.site.name)}</a></p></body></html>`;
}
// Elite certificate: the design's background (public/img/cert-elite.jpg), wording, signatory and the seal's month and year
let ELITE_BG = null;
function eliteFor(r) {
  if ((r.course?.certTemplate || (r.course?.hr ? 'hr' : (S.site.cert || {}).template)) !== 'elite' || !r.course) return {};
  if (!ELITE_BG) try { ELITE_BG = fs.readFileSync(path.join(PUBLIC, 'img', 'cert-elite.jpg')); } catch (e) { ELITE_BG = Buffer.alloc(0); }
  const dateText = new Date(r.c.time).toLocaleDateString('en-GB', {day:'numeric', month:'long', year:'numeric', timeZone:'Asia/Kolkata'});
  return {eliteBg:ELITE_BG.length ? ELITE_BG : null, eliteText:Core.eliteText(r.course, dateText), eliteSign:r.course.certSign || Core.ELITE_SIGN, eliteDisclaimer:r.course.certDisclaimer || Core.ELITE_DISCLAIMER};
}
function certPdfFor(code) {
  const r = certLookup(code); if (!r) return null; const b = S.site.branding || {}, cs = S.site.cert || {};
  return certificatePdf({site:S.site.name, name:r.u ? Core.personName(r.u) : 'Former user', course:r.course?.certName || r.course?.fullname || '', date:new Date(r.c.time).toDateString(), expires:r.c.expires ? new Date(r.c.expires).toDateString() : '', code:r.c.code, grade:r.c.grade, verifyUrl:`${siteUrl() || ''}/cert/${r.c.code}`.replace(/^\/cert/, '/cert'), primary:b.primary, accent:b.accent, template:r.course?.certTemplate || (r.course?.hr ? 'hr' : cs.template), ...eliteFor(r), dateText:new Date(r.c.time).toLocaleDateString('en-GB', {day:'numeric', month:'long', year:'numeric', timeZone:'Asia/Kolkata'}), art:Core.HR_CERT_ART, ...(r.course?.hr ? {date:Core.hrCertDate(r.c.time)} : {}), signatureName:cs.signatureName, signatureTitle:cs.signatureTitle, body:cs.body});
}

/* ---------- Login helpers ---------- */
async function passwordLogin(username, password) {
  const typed = String(username || '').trim();
  let u = Core.findUser(S, typed);
  const name = u ? u.username : typed.toLowerCase();
  const L = S.site.ldap || {};
  if (L.enabled && (u?.auth === 'ldap' || (!u && L.autoCreate))) {
    const r = await ldap.bind(L.url, L.bindDn.replace('{username}', ldap.escapeDn(name)), String(password || ''));
    if (!r.ok) { if (u) mutate(() => Core.login(S, name, '\u0000never', env)); return {error:'Invalid login, please try again.'}; }
    if (!u) mutate(() => { u = createExternalUser({username:name, email:L.emailDomain ? `${name}@${L.emailDomain}` : `${name}@example.com`, firstname:name, lastname:'', auth:'ldap'}); });
    return mutate(() => Core.login(S, name, null, env, {trusted:true, via:'LDAP'}));
  }
  if (u?.auth === 'sso') return {error:'This account signs in with single sign-on. Use the button below the form.'};
  return mutate(() => Core.login(S, name, password, env));
}
function createExternalUser(x) {
  let un = String(x.username || x.email.split('@')[0]).toLowerCase().replace(/[^a-z0-9._-]/g, '') || 'user'; const base = un; let i = 1;
  while (Core.findUser(S, un)) un = `${base}${++i}`;
  const u = {id:env.uid('u'), username:un, email:x.email, firstname:Core.fullNameOf(x) || un, lastname:'', admin:false, created:Date.now(), auth:x.auth, ...hashPassword(crypto.randomBytes(24).toString('hex'))};
  S.users.push(u); Core._.audit(S, env, null, 'User created automatically', un, `First sign-in via ${x.auth.toUpperCase()}`); Core._.applyRules(S, env, u.id);
  return u;
}
function afterPassword(req, res, u) {
  if (u.mfaEnabled && u.mfaSecret) {
    const ticket = crypto.randomBytes(18).toString('base64url'); mfaTickets.set(ticket, {uid:u.id, at:Date.now(), tries:0});
    for (const [k, v] of mfaTickets) if (Date.now() - v.at > 300e3) mfaTickets.delete(k);
    return send(res, 200, {mfa:true, ticket});
  }
  return startSession(req, res, u.id);
}

/* ---------- Router ---------- */
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  if (req.headers.host && !siteUrl()) seenOrigin = `${req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? 'https' : 'http'}://${req.headers.host}`;
  const p = url.pathname;
  try {
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) { if (process.env.NODE_ENV !== 'production') SHELL = shell(); const mo = meetOrigin(); return send(res, 200, SHELL, {...(mo ? {'Content-Security-Policy':CSP.replace("frame-src 'self' blob:", `frame-src 'self' blob: ${mo}`)} : {}), 'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-cache'}); }
    if (req.method === 'GET' && /^\/(core|core-ext|demo-media)\.js$/.test(p)) return send(res, 200, fs.readFileSync(path.join(PUBLIC, p)), {'Content-Type':MIME['.js'], 'Cache-Control':'no-cache'});
    if (req.method === 'GET' && /^\/js\/[a-z0-9-]+\.js$/.test(p) && fs.existsSync(path.join(PUBLIC, p))) return send(res, 200, fs.readFileSync(path.join(PUBLIC, p)), {'Content-Type':MIME['.js'], 'Cache-Control':'no-cache'});
    if (req.method === 'GET' && p === '/health') return send(res, 200, {ok:true, users:S.users.length, courses:S.courses.length, queuedEmails:S.outbox.filter(m => m.status === 'queued').length});
    if (req.method === 'GET' && /^\/cert\/[A-Za-z0-9]+\.pdf$/.test(p)) { const pdf = certPdfFor(p.slice(6, -4)); return pdf ? send(res, 200, pdf, {'Content-Type':'application/pdf', 'Content-Disposition':`inline; filename="certificate-${p.slice(6, -4)}.pdf"`}) : sendErr(res, 404, 'Certificate not found.'); }
    if (req.method === 'GET' && p.startsWith('/cert/')) return send(res, 200, certPage(decodeURIComponent(p.slice(6))), {'Content-Type':'text/html; charset=utf-8'});
    if (req.method === 'GET' && /^\/img\/[a-z0-9-]+\.(jpg|png)$/.test(p) && fs.existsSync(path.join(PUBLIC, p))) return send(res, 200, fs.readFileSync(path.join(PUBLIC, p)), {'Content-Type':p.endsWith('.png') ? 'image/png' : 'image/jpeg', 'Cache-Control':'public, max-age=86400'});
    if (req.method === 'GET' && (p === '/favicon.ico' || p === '/favicon.png')) {
      // Tab icon: the uploaded site logo if set, otherwise the red NoBroker mark.
      const id = S.site.branding?.logo, f = id && S.files.find(x => x.id === id);
      if (f && fs.existsSync(store.filePath(id))) return send(res, 200, fs.readFileSync(store.filePath(id)), {'Content-Type':f.type, 'Cache-Control':'public, max-age=300', 'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'"});
      return send(res, 200, FAVICON_PNG, {'Content-Type':'image/png', 'Cache-Control':'public, max-age=86400'});
    }
    if (req.method === 'GET' && p === '/api/logo') { const id = S.site.branding?.logo, f = id && S.files.find(x => x.id === id); if (!f || !fs.existsSync(store.filePath(id))) return sendErr(res, 404, 'No logo.'); return send(res, 200, fs.readFileSync(store.filePath(id)), {'Content-Type':f.type, 'Cache-Control':'public, max-age=300', 'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'"}); }
    if (req.method === 'GET' && p === '/api/version') return send(res, 200, {build:BUILD}, {'Cache-Control':'no-store'});
    if (req.method === 'GET' && p === '/api/site') return send(res, 200, {build:BUILD, site:{name:S.site.name, tagline:S.site.tagline, branding:S.site.branding, terms:S.site.terms?.version}, demo:!!S.site.demo, demoUsers:S.site.demo ? ['admin', 'rohan', 'priya', 'vikram', 'asha', 'kabir', 'nisha', 'sana', 'hema'].filter(un => S.users.some(u => u.username === un && !u.suspended)) : [],
      sso:S.site.sso?.enabled ? {label:S.site.sso.label} : null, forgot:true});

    if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/files/')) {
      const id = p.split('/')[2], me = currentUser(req) || mediaUser(id, url.searchParams.get('k')); if (!me) return sendErr(res, 401, 'Please log in.');
      const f = S.files.find(x => x.id === id);
      if (!f || !accessOk(me.uid + '\u0000f\u0000' + id, () => Core.canReadFile(S, me.uid, id))) return sendErr(res, 404, 'File not found.');
      const fp = store.filePath(id); if (!fs.existsSync(fp)) return sendErr(res, 404, 'File not found.');
      // Course content is view-only for learners: never sent as a download, and kinds a browser cannot show are not sent at all
      const viewOnly = !Core.mayDownloadFile(S, me.uid, id), playable = INLINE_TYPES.test(f.type) || (viewOnly && /^(video|audio)\/[\w.+-]+$/.test(f.type));
      if (viewOnly && !playable) return sendErr(res, 403, 'This file can only be viewed in NB Academy, and this kind of file cannot be shown in the browser. Ask your trainer to upload it as a PDF.');
      const size = fs.statSync(fp).size, inline = playable && (viewOnly || url.searchParams.get('dl') !== '1');
      const base = {'Content-Type':inline ? f.type : 'application/octet-stream', 'Content-Disposition':`${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'Cache-Control':'private, max-age=3600', 'Accept-Ranges':'bytes'};
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      // Streamed from disk (large videos are not read into memory); ranges let players seek and resume
      let start = 0, end = size - 1, status = 200; const extra = {};
      if (range && inline) {
        if (range[1]) { start = Number(range[1]); end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1; } else if (range[2]) start = Math.max(0, size - Number(range[2]));
        if (start > end || start >= size) { res.writeHead(416, {...SEC_HEADERS, 'Content-Range':`bytes */${size}`}); return res.end(); }
        status = 206; extra['Content-Range'] = `bytes ${start}-${end}/${size}`;
      }
      res.writeHead(status, {...SEC_HEADERS, ...base, ...extra, 'Content-Length':size ? end - start + 1 : 0});
      if (req.method === 'HEAD' || !size) return res.end();
      const rs = fs.createReadStream(fp, {start, end}); rs.on('error', () => res.destroy()); res.on('close', () => rs.destroy()); return rs.pipe(res);
    }
    // Email icons: public (mail apps fetch them without signing in), drawn once per colour and cached
    if (req.method === 'GET' && p.startsWith('/email-assets/')) {
      const mm = /^\/email-assets\/([a-z-]+)-([0-9A-Fa-f]{6})\.png$/.exec(p); if (!mm) return sendErr(res, 404, 'Not found.');
      const key = mm[1] + '-' + mm[2].toUpperCase(); let png = EMAIL_ICON_CACHE.get(key);
      if (!png) { const b = Core.emailIcon(mm[1], '#' + mm[2], x => zlib.deflateSync(x, {level:9})); if (!b) return sendErr(res, 404, 'Not found.'); png = Buffer.from(b); if (EMAIL_ICON_CACHE.size > 200) EMAIL_ICON_CACHE.clear(); EMAIL_ICON_CACHE.set(key, png); }
      return send(res, 200, png, {'Content-Type':'image/png', 'Cache-Control':'public, max-age=31536000, immutable', 'Cross-Origin-Resource-Policy':'cross-origin'});
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && p.startsWith('/scorm/')) return await serveScorm(req, res, p);
    if (req.method === 'GET' && p === '/api/state') { const me = currentUser(req); if (!me) return send(res, 200, {state:null}); return send(res, 200, {state:viewFor(me.uid), server:true}); }
    // Help center: just the conversations, polled every few seconds while the chat is open (not the whole page data)
    if (req.method === 'GET' && p === '/api/support') { const me = currentUser(req); if (!me) return sendErr(res, 401, 'Please sign in.'); return send(res, 200, {support:Core.supportView(S, Core.H(S, me.uid).freeze())}, {'Cache-Control':'no-store'}); }
    if (req.method === 'GET' && p === '/api/token') { const t = Core._.useToken(S, env, url.searchParams.get('t'), false); const u = t && S.users.find(x => x.id === t.userId); return send(res, 200, u ? {valid:true, name:u.firstname, username:u.username, kind:t.kind} : {valid:false}); }
    if (req.method === 'GET' && p.startsWith('/api/backup/')) {
      const me = currentUser(req); if (!me) return sendErr(res, 401, 'Please log in.');
      const b = runOp(me.uid, 'backupCourse', {cid:p.split('/')[3], includeUsers:url.searchParams.get('users') === '1'});
      const name = `backup-${b.course.shortname}-${new Date().toISOString().slice(0, 10)}.nbz.json`.replace(/[^\w.-]/g, '_');
      return send(res, 200, JSON.stringify(b, null, 1), {'Content-Type':'application/json; charset=utf-8', 'Content-Disposition':`attachment; filename="${name}"`});
    }
    /* Single sign-on (OpenID Connect) */
    if (req.method === 'GET' && p === '/auth/sso') {
      const sso = S.site.sso; if (!sso?.enabled) return redirect(res, '/?sso_error=' + encodeURIComponent('Single sign-on is not enabled.'));
      try { return redirect(res, await oidc.startUrl(sso, `${origin(req)}/auth/sso/callback`)); } catch (er) { return redirect(res, '/?sso_error=' + encodeURIComponent(er.message)); }
    }
    if (req.method === 'GET' && p === '/auth/sso/callback') {
      const sso = S.site.sso;
      try {
        if (url.searchParams.get('error')) throw new Error(url.searchParams.get('error_description') || url.searchParams.get('error'));
        const claims = await oidc.finish(sso, `${origin(req)}/auth/sso/callback`, url.searchParams.get('code'), url.searchParams.get('state'));
        let u = S.users.find(x => x.email.toLowerCase() === String(claims.email).toLowerCase());
        if (!u && !sso.autoCreate) throw new Error(`No ${S.site.name} account uses ${claims.email}. Ask an administrator to create one.`);
        const r = mutate(() => { if (!u) u = createExternalUser({email:claims.email, username:claims.preferred_username || claims.email.split('@')[0], fullname:claims.name || [claims.given_name, claims.family_name].filter(Boolean).join(' '), auth:'sso'}); return Core.login(S, u.username, null, env, {trusted:true, via:'SSO'}); });
        if (!r.user) throw new Error(r.error);
        const token = crypto.randomBytes(32).toString('hex'); store.createSession(token, r.user.id, SESSION_TTL);
        return redirect(res, '/', {'Set-Cookie':sessionCookie(req, token, SESSION_TTL)});
      } catch (er) { return redirect(res, '/?sso_error=' + encodeURIComponent(er.message)); }
    }

    // Live dashboard for administrators: who is online now and what was just completed (polled every 10 s while open)
    if (req.method === 'GET' && p === '/api/live-now') { const me = currentUser(req); if (!me) return sendErr(res, 401, 'Please sign in.'); const live = Core.liveNow(S, me.uid, [...PRESENCE.values()], Date.now()); seen(me.uid, {view:'admin'}); return send(res, 200, {live}, {'Cache-Control':'no-store'}); }
    if (req.method !== 'POST') return sendErr(res, 404, 'Not found.');
    checkCsrf(req);
    // The browser says every 30 s which page the person is on (kept in memory only, for the live dashboard)
    if (p === '/api/presence') { const me = currentUser(req); if (!me) return sendErr(res, 401, 'Please sign in.'); const b = await readJSON(req); seen(me.uid, b); return send(res, 200, {ok:true}); }
    const ip = req.socket.remoteAddress || '?';

    if (p === '/api/login') {
      if (throttled(ip)) return sendErr(res, 429, 'Too many failed logins from this network. Try again in 15 minutes.');
      const b = await readJSON(req);
      const r = await passwordLogin(b.username, b.password);
      if (!r.user) { failed(ip); return sendErr(res, 401, r.error); }
      fails.delete(ip); return afterPassword(req, res, r.user);
    }
    if (p === '/api/login/mfa') {
      const b = await readJSON(req); const t = mfaTickets.get(b.ticket);
      if (!t || Date.now() - t.at > 300e3) return sendErr(res, 401, 'Your sign-in has expired. Enter your password again.', {restart:true});
      const u = S.users.find(x => x.id === t.uid);
      if (!u || !Core.verifyTotp(u.mfaSecret, b.code, Date.now())) { if (++t.tries >= 5) mfaTickets.delete(b.ticket); return sendErr(res, 401, 'That code is not correct. Use the newest code from your authenticator app.'); }
      mfaTickets.delete(b.ticket); return startSession(req, res, u.id);
    }
    if (p === '/api/logout') { const t = cookies(req).nb_sid; if (t) { const u = store.sessionUser(t); if (u) PRESENCE.delete(u); store.dropSession(t); } return send(res, 200, {ok:true}, {'Set-Cookie':sessionCookie(req, '', 0)}); }
    if (p === '/api/forgot') {
      if (throttled(ip)) return sendErr(res, 429, 'Too many requests. Try again later.'); failed(ip);
      const b = await readJSON(req); const q = String(b.login || '').trim().toLowerCase();
      const u = S.users.find(x => Core.sameName(x.username, q) || Core.sameName(x.email, q));
      if (u && !u.suspended && u.auth !== 'sso' && u.auth !== 'ldap') mutate(() => { const tok = Core._.makeToken(S, env, u.id, 'reset', 2 * 3600e3); Core._.notifyT(S, env, 'passwordReset', u.id, {link:Core.linkTo(S, 'setpassword', tok)}); });
      deliverMail();
      return send(res, 200, {ok:true});
    }
    if (p === '/api/token-password') {
      const b = await readJSON(req);
      const r = mutate(() => { const t = Core._.useToken(S, env, b.token, false); if (!t) throw new Core.OpError('This link has expired or was already used. Ask for a new one.', 400);
        Core._.checkPassword(S, b.password); const u = S.users.find(x => x.id === t.userId); Object.assign(u, hashPassword(b.password)); u.mustChangePassword = false; u.lockedUntil = null; u.failedLogins = 0; u.pwChanged = Date.now();
        Core._.useToken(S, env, b.token, true); Core._.audit(S, env, u.id, 'Password set from emailed link', u.username); return u; });
      store.dropUserSessions(r.id);
      return send(res, 200, {ok:true, username:r.username});
    }

    const me = currentUser(req); if (!me) return sendErr(res, 401, 'Your session has ended. Please log in again.');

    if (p === '/api/op') {
      const b = await readJSON(req);
      if (['registerFile', 'loginAsCheck', 'liveJoin', 'sessionJoin'].includes(b.op)) return sendErr(res, 400, 'Not allowed.');
      const result = runOp(me.uid, b.op, b.payload);
      if (b.op === 'deleteUser' || (b.op === 'suspendUser' && b.payload?.on)) store.dropUserSessions(b.payload.id);
      if (['setOwnPassword', 'updateProfile'].includes(b.op) && b.payload?.password) { /* keep this session, end others */ }
      if (S.outbox.some(m => m.status === 'queued')) setImmediate(deliverMail);
      if (['heartbeat', 'touch', 'saveProgress', 'docTime', 'scormCommit', 'supportSend', 'supportRead', 'supportStatus'].includes(b.op)) return send(res, 200, {result}); // frequent, answer only (no page data)
      return send(res, 200, {result, state:viewFor(me.uid)});
    }
    if (p === '/api/admin/storage' || p === '/api/admin/storage/clean') {
      if (!Core.H(S, me.uid).has('site:config')) return sendErr(res, 403, 'Not allowed.');
      if (p.endsWith('/clean')) { const old = Date.now() - 15 * 6e4; try { for (const f of fs.readdirSync(upDir())) if (f.endsWith('.json')) { const id = f.slice(0, -5), u = upRead(id); if (!u || u.touched < old) upDrop(id); } } catch (e) {} }
      return send(res, 200, storageInfo());
    }
    if (p === '/api/mail/now') {
      if (!Core.H(S, me.uid).has('site:config')) return sendErr(res, 403, 'Not allowed.');
      mailPauseUntil = 0; await deliverMail().catch(() => {}); return send(res, 200, {state:viewFor(me.uid)});
    }
    if (p === '/api/hr-sheet/key') {
      if (!Core.H(S, me.uid).isAdmin() && !Core.H(S, me.uid).has('site:config')) return sendErr(res, 403, 'Only administrators can add the Google service account key.');
      const b = await readJSON(req);
      if (b.remove) { try { fs.unlinkSync(gkeyFile()); } catch (e) {} gToken = null; mutate(() => Core._.audit(S, env, me.uid, 'Google service account key removed', '')); return send(res, 200, {state:viewFor(me.uid)}); }
      let k; try { k = JSON.parse(String(b.key || '')); } catch (e) { return sendErr(res, 400, 'This is not a Google service account key file (JSON).'); }
      if (k.type !== 'service_account' || !/^[^@\s]+@[^@\s]+$/.test(k.client_email || '') || !/BEGIN PRIVATE KEY/.test(k.private_key || '')) return sendErr(res, 400, 'This is not a Google service account key file. In Google Cloud choose the service account › Keys › Add key › JSON.');
      try { crypto.createPrivateKey(k.private_key); } catch (e) { return sendErr(res, 400, 'The private key in this file cannot be read.'); }
      fs.writeFileSync(gkeyFile(), JSON.stringify({type:k.type, client_email:k.client_email, private_key:k.private_key, token_uri:k.token_uri || ''}), {mode:0o600}); gToken = null;
      mutate(() => Core._.audit(S, env, me.uid, 'Google service account key added', k.client_email));
      return send(res, 200, {email:k.client_email, state:viewFor(me.uid)});
    }
    if (p === '/api/hr-sheet/sync') {
      { const hm = Core.H(S, me.uid); if (!hm.hrAccess() && !hm.has('site:config')) return sendErr(res, 403, 'Only HRBPs and administrators can read the HR Google Sheet.'); }
      const b = await readJSON(req);
      try { const result = await syncHRSheet({preview:!!b.preview, manual:true}); return send(res, 200, {result, state:viewFor(me.uid)}); }
      catch (e) { return send(res, e.status || 400, {error:e.message, state:viewFor(me.uid)}); }
    }
    if (p === '/api/live/join') {
      const b = await readJSON(req), mt = meetingConfig();
      if (!mt.server || !mt.secret) return sendErr(res, 503, 'Video meetings are not set up yet. An administrator needs to add the meeting server in Site administration › Email, sign-in and meetings.');
      const r = b.sid ? runOp(me.uid, 'sessionJoin', {id:b.sid}) : runOp(me.uid, 'liveJoin', {mid:b.mid});
      return send(res, 200, {url:meetingUrl(mt, r), origin:new URL(mt.server).origin, state:viewFor(me.uid)});
    }
    if (p === '/api/loginas') {
      const b = await readJSON(req);
      const r = runOp(me.uid, 'loginAsCheck', {id:b.id});
      mutate(() => Core._.audit(S, env, me.uid, 'Logged in as another user', S.users.find(u => u.id === r.id).username));
      store.dropSession(me.token);
      const token = crypto.randomBytes(32).toString('hex'); store.createSession(token, r.id, 4 * 3600e3, me.uid);
      return send(res, 200, {state:viewFor(r.id)}, {'Set-Cookie':sessionCookie(req, token, 4 * 3600e3)});
    }
    if (p === '/api/upload/start') {
      const b = await readJSON(req), size = Math.floor(Number(b.size) || 0), piece = Math.floor(Number(b.piece) || 8 * 1024 * 1024);
      if (size <= 0) return sendErr(res, 400, 'The file is empty.');
      if (size > MAX_UPLOAD) return sendErr(res, 413, `The file is larger than ${Math.round(MAX_UPLOAD / 1048576)} MB.`);
      if (piece < 256 * 1024 || piece > PIECE_MAX) return sendErr(res, 400, 'Bad piece size.');
      upClean(); fs.mkdirSync(upDir(), {recursive:true});
      const st = storageInfo(); if (st.free != null && st.free < size + 200 * 1048576) return sendErr(res, 507, `The server is almost out of disk space (${mbText(st.free)} free), so this ${mbText(size)} file cannot be stored. Ask whoever runs the server to free up disk space, then try again.`);
      const id = 'up_' + crypto.randomBytes(12).toString('hex'), pieces = Math.ceil(size / piece);
      const fd = fs.openSync(upPart(id), 'w'); fs.ftruncateSync(fd, size); fs.closeSync(fd);
      upWrite(id, {uid:me.uid, name:String(b.name || 'file').slice(0, 200), type:String(b.type || 'application/octet-stream').split(';')[0].slice(0, 100), size, piece, pieces, got:[], touched:Date.now()});
      return send(res, 200, {id, piece, pieces});
    }
    if (p === '/api/upload/piece' || p === '/api/upload/finish' || p === '/api/upload/abort') {
      const id = String(url.searchParams.get('id') || ''), u = upRead(id);
      if (!u || u.uid !== me.uid) return sendErr(res, 404, 'This upload was not found. Please choose the file again.');
      if (p === '/api/upload/abort') { upDrop(id); return send(res, 200, {ok:true}); }
      if (p === '/api/upload/piece') {
        // One request carries 'count' consecutive pieces (default 1): the browser sends small requests on slow
        // connections, so each finishes well inside proxy time limits, and larger ones on fast connections
        const i = Number(url.searchParams.get('index')), n = Number(url.searchParams.get('count') || 1);
        if (!Number.isInteger(i) || i < 0 || i >= u.pieces || !Number.isInteger(n) || n < 1 || i + n > u.pieces || n * u.piece > PIECE_MAX) return sendErr(res, 400, 'Bad piece number.');
        const want = Math.min(u.size, (i + n) * u.piece) - i * u.piece, body = await readBody(req, PIECE_MAX);
        if (body.length !== want) return sendErr(res, 400, `Pieces ${i + 1}–${i + n} have ${body.length} bytes; expected ${want}.`);
        const fd = fs.openSync(upPart(id), 'r+'); try { fs.writeSync(fd, body, 0, body.length, i * u.piece); } finally { fs.closeSync(fd); }
        const now = upRead(id) || u; for (let k = i; k < i + n; k++) if (!now.got.includes(k)) now.got.push(k); now.touched = Date.now(); upWrite(id, now); // read again: other pieces may have landed meanwhile
        return send(res, 200, {received:now.got.length, pieces:now.pieces});
      }
      const missing = []; for (let i = 0; i < u.pieces; i++) if (!u.got.includes(i)) missing.push(i + 1);
      if (missing.length) return sendErr(res, 400, `The upload is missing ${missing.length} piece${missing.length === 1 ? '' : 's'}.`);
      const fid = 'f_' + crypto.randomBytes(10).toString('hex');
      fs.renameSync(upPart(id), store.filePath(fid)); fs.rmSync(upMeta(id), {force:true});
      const f = runOp(me.uid, 'registerFile', {id:fid, name:u.name, type:u.type, size:u.size});
      return send(res, 200, {result:f, state:viewFor(me.uid)});
    }
    if (p === '/api/upload') {
      const name = String(url.searchParams.get('name') || 'file').slice(0, 200);
      const type = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].slice(0, 100);
      // Stream the upload straight to disk, so large SCORM packages and videos do not fill memory
      const id = 'f_' + crypto.randomBytes(10).toString('hex'), fp = store.filePath(id);
      const size = await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(fp); let n = 0, failed = false;
        const fail = e => { if (failed) return; failed = true; out.destroy(); fs.rm(fp, {force:true}, () => {}); reject(e); };
        req.on('data', c => { n += c.length; if (n > MAX_UPLOAD) { fail(Object.assign(new Error(`The file is larger than ${Math.round(MAX_UPLOAD / 1048576)} MB.`), {status:413})); req.destroy(); } });
        req.on('error', fail); out.on('error', fail); out.on('finish', () => { if (!failed) resolve(n); });
        req.pipe(out);
      });
      if (!size) { fs.rmSync(fp, {force:true}); return sendErr(res, 400, 'The file is empty.'); }
      const f = runOp(me.uid, 'registerFile', {id, name, type, size});
      return send(res, 200, {result:f, state:viewFor(me.uid)});
    }
    if (p === '/api/admin/test-email') {
      const b = await readJSON(req); const u = S.users.find(x => x.id === me.uid);
      if (!Core.H(S, me.uid).has('site:config')) return sendErr(res, 403, 'Not allowed.');
      const cfg = S.site.email; if (!cfg.host) return sendErr(res, 400, 'Save the SMTP settings first.');
      try { const body = `Hi ${u.firstname},\n\nThis is a test email from ${S.site.name}. If you can read this, email delivery works.`;
        await sendMail(cfg, {to:b.to || u.email, toName:'', subject:`Test email from ${S.site.name}`, body, html:Core._.emailLayoutFor(S, `Test email from ${S.site.name}`, body)}); return send(res, 200, {ok:true}); }
      catch (er) { const tried = /\b535\b|BadCredentials|not accepted|authentication failed/i.test(er.message) ? ` (Tried username "${cfg.user || '(empty)'}" with a ${String(cfg.pass || '').length}-character password. A Google app password is 16 letters.)` : '';
        return sendErr(res, 400, `Sending failed: ${er.message}${smtpHint(cfg, er.message)}${tried}`); }
    }
    if (p === '/api/admin/test-ldap') {
      const b = await readJSON(req); if (!Core.H(S, me.uid).has('site:config')) return sendErr(res, 403, 'Not allowed.');
      const L = S.site.ldap; const r = await ldap.bind(L.url, L.bindDn.replace('{username}', ldap.escapeDn(String(b.username || ''))), String(b.password || ''));
      return r.ok ? send(res, 200, {ok:true}) : sendErr(res, 400, r.error);
    }
    return sendErr(res, 404, 'Not found.');
  } catch (er) {
    const status = er.status || 500;
    if (status >= 500) console.error(er);
    return sendErr(res, status, status >= 500 ? 'Something went wrong on the server.' : er.message);
  }
}

const server = http.createServer(handle);
let timers = [];
server.on('listening', () => { runTick(); timers = [setInterval(runTick, 5 * 60e3), setInterval(() => syncHRSheet().catch(() => {}), 5 * 60e3), setInterval(deliverMail, 30e3), setInterval(() => store.purgeSessions(), 3600e3)]; timers.forEach(t => t.unref()); });
server.on('close', () => timers.forEach(clearInterval));
if (require.main === module) {
  server.listen(PORT, HOST, () => console.log(`NB Academy running at http://localhost:${PORT}  (data: ${DATA})`));
  const stop = () => { try { store.save(S); } catch (x) {} process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
module.exports = {server, getState:() => S, runTick, syncHRSheet, setDueAtStart, makeHRAtStart, addCertificateAtStart, linkedinFollowUpAtStart, moveHRLearnersAtStart, setTeamsAtStart, certDesignAtStart, deleteCoursesAtStart, addBadgeAtStart, openCoursesAtStart, restoreCoursesAtStart, keepCourseAtStart, setNamesAtStart, markCompletedAtStart, hrDueAtStart, hrRemindAtStart, mailPause:(v, reset) => (v === undefined ? mailPauseUntil : (mailPauseUntil = v, reset ? (mailPauses = 0) : 0, mailPauseUntil)), deliverMail, removeAccounts, unenrolLearner, mergeCoursesAtStart, removeDemoData, _store:() => store};
