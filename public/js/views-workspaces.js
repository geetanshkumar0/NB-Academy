/* NB Academy front end · Team Lead workspace, Trainer workspace, approvals, analytics, assignment */
'use strict';

function distBar(sm) {
  const parts = [['completed', 'Completed', 'var(--ok)'], ['inprogress', 'In progress', 'var(--brand)'], ['notstarted', 'Not started', 'var(--line)'], ['overdue', 'Overdue', 'var(--bad)']];
  const t = sm.total || 1;
  return `<div class="dist" role="img" aria-label="${parts.map(([k, l]) => `${l} ${sm[k]}`).join(', ')}">${parts.map(([k, l, col]) => sm[k] ? `<i style="width:${sm[k] / t * 100}%;background:${col}" title="${l}: ${sm[k]}"></i>` : '').join('')}</div>
    <div class="legend">${parts.map(([k, l, col]) => `<span><i style="background:${col}"></i>${l} <b class="num">${sm[k]}</b></span>`).join('')}</div>`;
}
function kpis(sm, extra = []) {
  return `<div class="stats">${[['Completion rate', fmtPct(sm.completionRate)], ['Learners', sm.learners], ['Assignments', sm.total], ['Overdue', sm.overdue], ['At risk', sm.atRisk], ['Training hours', sm.creditHours.toFixed(1)], ['Time spent', fmtH(sm.hours)], ...extra].map(([l, v]) => `<div class="stat"><b>${v}</b><span class="muted small">${l}</span></div>`).join('')}</div>`;
}
function rowTable(rows, opts = {}) {
  return `<div class="tw"><table><thead><tr>${opts.select ? '<th><span class="sr">Select</span></th>' : ''}<th>Learner</th><th>Course</th><th>Status</th><th>Progress</th><th>Due</th><th class="n">Score</th><th>Risk</th><th>Last login</th>${opts.actions ? '<th></th>' : ''}</tr></thead><tbody id="${opts.id || 'rtab'}">
    ${rows.map(r => `<tr data-s="${esc((fullname(r.u) + ' ' + r.c.shortname + ' ' + r.c.fullname + ' ' + r.status).toLowerCase())}">${opts.select ? `<td><input type="checkbox" class="rsel" data-u="${r.u.id}" data-c="${r.c.id}" aria-label="Select ${esc(fullname(r.u))}"></td>` : ''}
      <td><div class="row" style="flex-wrap:nowrap">${avatar(r.u, 26)}<span><button class="link" data-go="record" data-id="${r.u.id}">${esc(fullname(r.u))}</button><br><span class="muted small">${esc(r.u.department || '')}</span></span></div></td>
      <td class="small"><b>${esc(r.c.shortname)}</b><br><span class="muted">${esc(r.c.fullname)}</span></td><td>${statusChip(r.status)}</td><td style="min-width:120px">${progressBar(r.progress)}</td>
      <td class="small">${r.due ? fmtDate(r.due) : '–'}</td><td class="n">${fmtPct(r.total)}</td><td class="small">${r.atRisk ? `<span class="chip ${r.status === 'overdue' ? 'bad' : 'warn'}">${esc(r.riskWhy)}</span>` : ''}</td><td class="small muted">${ago(r.u.lastLogin)}</td>
      ${opts.actions ? `<td>${r.status !== 'completed' ? `<button class="btn sm" data-act="nudge" data-u="${r.u.id}" data-c="${r.c.id}">Remind</button>` : ''}</td>` : ''}</tr>`).join('') || `<tr><td colspan="10" class="empty">${opts.empty || 'Nothing to show.'}</td></tr>`}
    </tbody></table></div>`;
}

/* ---------- Team Lead workspace ---------- */
VIEWS.team = () => {
  if (!h.isTeamLead()) return notFound('The Team Lead workspace is for people mapped as team leads of a cohort.');
  const cohorts = h.cohortsLed(); const t = ui.team;
  if (!cohorts.length) return `${phead([['Team workspace']], 'Team workspace')}<div class="card empty">No team is mapped to you yet. An administrator maps team leads to cohorts in Site administration › Cohorts and mapping, or on your profile under Personas.</div>`;
  if (t.cohort && !cohorts.some(c => c.id === t.cohort)) t.cohort = '';
  const members = new Set(t.cohort ? cohorts.find(c => c.id === t.cohort).members : h.teamMembers());
  let rows = C.learnerRows(S, h, {users:members});
  const sm = C.summarize(rows);
  const courses = [...new Map(rows.map(r => [r.c.id, r.c])).values()];
  if (t.course) rows = rows.filter(r => r.c.id === t.course);
  if (t.filter === 'atrisk') rows = rows.filter(r => r.atRisk); else if (t.filter !== 'all') rows = rows.filter(r => r.status === t.filter);
  rows.sort((a, b) => (b.atRisk - a.atRisk) || ((a.due || 9e15) - (b.due || 9e15)));
  const perCourse = courses.map(c => { const rr = C.learnerRows(S, h, {users:members, courses:new Set([c.id])}); return {c, s:C.summarize(rr)}; });
  const perMember = [...members].map(id => h.user(id)).filter(Boolean).map(u => { const rr = C.learnerRows(S, h, {users:new Set([u.id])}); return {u, s:C.summarize(rr)}; });
  return `${phead([['Team workspace']], 'Team workspace')}
    <div class="spread" style="margin-bottom:16px"><div class="row"><label class="row small">Cohort <select id="teamcohort" class="sel-sm">${['<option value="">All my cohorts</option>', ...cohorts.map(c => `<option value="${c.id}" ${t.cohort === c.id ? 'selected' : ''}>${esc(c.name)} (${c.members.length})</option>`)].join('')}</select></label></div>
      <span class="muted small">${h.seesAll() ? 'You see every cohort.' : 'You see only the cohorts mapped to you.'} Team leads cannot create courses, manage users or assign courses.</span></div>
    ${kpis(sm)}<div class="card" style="margin:16px 0 22px">${distBar(sm)}</div>
    <div class="spread" style="margin-bottom:10px"><h2>Team progress</h2><div class="row">
      <select id="teamfilter" class="sel-sm" aria-label="Filter">${[['all', 'All'], ['atrisk', 'At risk'], ['overdue', 'Overdue'], ['inprogress', 'In progress'], ['notstarted', 'Not started'], ['completed', 'Completed']].map(([k, l]) => `<option value="${k}" ${t.filter === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select id="teamcourse" class="sel-sm" aria-label="Course"><option value="">All courses</option>${courses.map(c => `<option value="${c.id}" ${t.course === c.id ? 'selected' : ''}>${esc(c.shortname)}</option>`).join('')}</select>
      <input type="search" data-filter="#teamtab" placeholder="Search" aria-label="Search team" style="max-width:180px">
      <button class="btn sm primary" data-act="nudgeSelected">Remind selected</button></div></div>
    ${rowTable(rows, {select:true, actions:true, id:'teamtab', empty:'No one matches this filter.'})}
    <div class="dash" style="margin-top:24px"><section class="stack"><h2>By course</h2><div class="tw"><table><thead><tr><th>Course</th><th class="n">Assigned</th><th class="n">Completed</th><th class="n">Overdue</th><th class="n">Completion</th><th class="n">Avg days to complete</th></tr></thead><tbody>
      ${perCourse.map(({c, s}) => `<tr><td>${esc(c.fullname)}</td><td class="n">${s.total}</td><td class="n">${s.completed}</td><td class="n">${s.overdue}</td><td class="n">${fmtPct(s.completionRate)}</td><td class="n">${s.avgDays == null ? '–' : s.avgDays.toFixed(1)}</td></tr>`).join('')}</tbody></table></div></section>
      <section class="stack"><h2>By team member</h2><div class="tw"><table><thead><tr><th>Member</th><th class="n">Done</th><th class="n">Hours</th></tr></thead><tbody>${perMember.map(({u, s}) => `<tr><td><button class="link" data-go="record" data-id="${u.id}">${esc(fullname(u))}</button>${s.overdue ? ` <span class="chip bad">${s.overdue} overdue</span>` : ''}</td><td class="n">${s.completed}/${s.total}</td><td class="n">${s.creditHours.toFixed(1)}</td></tr>`).join('')}</tbody></table></div></section></div>`;
};

/* ---------- Trainer workspace ---------- */
VIEWS.trainer = () => {
  // The super administrator sees every active course here; trainers see the courses tagged to them
  const cids = h.seesAll() ? S.courses.filter(c => c.status !== 'archived' && !c.hr).map(c => c.id) : S.enrol.filter(e => e.userId === S.me && ['trainer', 'editingteacher', 'teacher'].includes(e.role)).map(e => e.courseId).filter(id => h.course(id));
  if (!h.isTrainer()) return notFound('The Trainer workspace is for people with the Trainer persona.');
  const queue = cids.flatMap(cid => h.courseMods(cid).filter(m => (m.type === 'assign' || m.type === 'quiz') && h.needsGrading(m)).map(m => ({m, n:h.needsGrading(m), c:h.course(cid)})));
  const sessions = cids.flatMap(cid => h.courseMods(cid).filter(m => m.type === 'live' && m.start && m.start + (m.duration || 60) * 6e4 > now() - 7 * D).map(m => ({m, c:h.course(cid)}))).sort((a, b) => a.m.start - b.m.start);
  const overdue = C.learnerRows(S, h, {courses:new Set(cids)}).filter(r => r.status === 'overdue');
  const myCohorts = h.seesAll() ? S.cohorts : h.cohortsTrained();
  return `${phead([['Trainer workspace']], 'Trainer workspace')}
    <div class="spread" style="margin-bottom:16px"><span class="muted small">${h.seesAll() ? 'You see every active course and cohort here.' : 'Courses and cohorts tagged to you.'} Trainers deliver and assess; administrators create and edit course content.</span><button class="btn primary" data-act="assignModal">Assign training</button></div>
    <h2 style="margin-bottom:10px">${h.seesAll() ? 'All courses' : 'My courses'}</h2>
    <div class="tw" style="margin-bottom:24px"><table><thead><tr><th>Course</th><th class="n">Enrolled</th><th class="n">Completed</th><th class="n">Completion</th><th class="n">Overdue</th><th class="n">Avg days to complete</th><th class="n">Avg grade</th><th></th></tr></thead><tbody>
    ${cids.length ? '' : '<tr><td colspan="8" class="muted">No courses are tagged to you as a trainer yet. An administrator can add them on your profile under Personas.</td></tr>'}${cids.map(cid => { const c = h.course(cid), rr = C.learnerRows(S, h, {courses:new Set([cid])}), s = C.summarize(rr); const tot = rr.map(r => r.total).filter(x => x != null);
      return `<tr><td><button class="link" data-go="course" data-id="${c.id}">${esc(c.fullname)}</button><br><span class="muted small mono">${esc(c.shortname)}</span></td><td class="n">${s.total}</td><td class="n">${s.completed}</td><td class="n">${fmtPct(s.completionRate)}</td><td class="n">${s.overdue ? `<span style="color:var(--bad)">${s.overdue}</span>` : 0}</td><td class="n">${s.avgDays == null ? '–' : s.avgDays.toFixed(1)}</td><td class="n">${tot.length ? fmtPct(tot.reduce((a, b) => a + b, 0) / tot.length) : '–'}</td>
        <td><div class="tools"><button class="btn sm" data-go="creports" data-id="${c.id}">Analytics</button>${h.has('course:assign', c.id) && c.status === 'published' ? `<button class="btn sm" data-act="assignModal" data-kind="course" data-id="${c.id}">Assign</button>` : ''}</div></td></tr>`; }).join('')}</tbody></table></div>
    <div class="dash"><div class="stack" style="gap:22px">
      <section class="block"><header><h2>Grading queue</h2><span class="chip ${queue.length ? 'warn' : 'ok'}">${queue.reduce((a, b) => a + b.n, 0)} to grade</span></header><div class="tl">${queue.map(x => `<div class="tl-item"><span class="tl-time"></span>${icon(x.m.type, 'sm')}<div class="t"><button class="link" data-go="mod" data-id="${x.m.id}">${esc(x.m.name)}</button><div class="muted small">${esc(x.c.shortname)} · ${x.n} ${x.m.type === 'quiz' ? 'essay attempt' : 'submission'}${x.n > 1 ? 's' : ''}</div></div><div class="act"><button class="btn sm primary" data-go="mod" data-id="${x.m.id}">Grade</button></div></div>`).join('') || '<div class="empty">Nothing waiting to be graded.</div>'}</div></section>
      <section class="stack"><h2>Overdue learners in my courses</h2>${rowTable(overdue, {actions:true, id:'trover', empty:'No overdue learners.'})}<p class="muted small">Overdue courses are locked. Learners request access and an administrator approves it with a new due date.</p></section>
    </div><aside class="stack" style="gap:20px">
      <section class="block"><header><h3>Live sessions</h3></header><div class="bb stack" style="gap:12px">${sessions.map(x => `<div class="row" style="flex-wrap:nowrap;align-items:flex-start">${icon('live', 'sm')}<div><button class="link" data-go="mod" data-id="${x.m.id}">${esc(x.m.name)}</button><div class="muted small">${fmtDate(x.m.start)} · ${x.m.mode === 'ilt' ? 'In person' : 'Online'} · ${x.m.registered || 0} registered</div></div></div>`).join('') || '<p class="muted small">No upcoming sessions.</p>'}</div></section>
      <section class="block"><header><h3>${h.seesAll() ? 'All cohorts' : 'My cohorts'}</h3></header><div class="bb stack" style="gap:10px">${myCohorts.map(c => `<div><b>${esc(c.name)}</b><div class="muted small">${c.members.length} members · ${c.members.slice(0, 4).map(id => esc(h.user(id)?.firstname || '')).join(', ')}${c.members.length > 4 ? '…' : ''}</div></div>`).join('') || '<p class="muted small">No cohorts mapped to you.</p>'}</div></section></aside></div>`;
};

/* ---------- Assign training (trainers within scope; administrators globally) ---------- */
function assignForm(kind, id) {
  const global = h.has('course:assign', null);
  const courses = S.courses.filter(c => !c.hr && c.status === 'published' && (global || h.has('course:assign', c.id)));
  const paths = S.paths.filter(p => global || p.courses.every(cid => h.has('course:assign', cid)));
  const scope = h.trainerScope();
  const learners = S.users.filter(u => !u.suspended && (!u.admin || u.builtinAdmin || u.personas?.includes('learner')) && (global || scope.has(u.id)));
  const cohorts = S.cohorts.filter(c => global || c.trainers.includes(S.me));
  const k = kind || 'course';
  openModal('Assign training', `<form data-form="assign" class="stack">
    <div class="fgrid"><div class="field"><label for="ak">What</label><select id="ak" name="kind"><option value="course" ${k === 'course' ? 'selected' : ''}>Course</option>${paths.length ? `<option value="path" ${k === 'path' ? 'selected' : ''}>Learning path</option>` : ''}</select></div>
      <div class="field"><label for="aid">Choose</label><select id="aid" name="id">${courses.map(c => `<option value="${c.id}" data-k="course" ${k === 'course' && id === c.id ? 'selected' : ''}>${esc(c.shortname)} · ${esc(c.fullname)}</option>`).join('')}${paths.map(p => `<option value="${p.id}" data-k="path" ${k === 'path' && id === p.id ? 'selected' : ''}>Path · ${esc(p.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="adue">Due date</label><input id="adue" name="due" type="date" value="${toDateInput(now() + 14 * D)}" min="${toDateInput(now() + D)}"></div>
      <label class="check" style="align-self:end;padding-bottom:10px"><input type="checkbox" name="mandatory" checked> Mandatory</label></div>
    ${cohorts.length ? `<div class="field"><span class="lbl">Cohorts</span>${picker('cohorts', cohorts.map(c => [c.id, c.name, `${c.members.length} members`]), [], {placeholder:'Search cohorts'})}</div>` : ''}
    <div class="field"><span class="lbl">Learners${global ? '' : ' in your scope'}</span>${picker('users', learners.map(u => [u.id, fullname(u), [u.department, u.email].filter(Boolean).join(' · ')]), [], {placeholder:'Search learners'})}</div>
    <p class="muted small">Learners get an in-app notification and an email. Overdue courses lock automatically after the due date.</p>
    <p class="err" id="asserr" hidden></p><div class="mfoot"><button class="btn" type="button" data-act="closeModal">Cancel</button><button class="btn primary" type="submit">Assign</button></div></form>`, true);
}

/* ---------- Approvals: overdue access requests ---------- */
VIEWS.approvals = (p) => {
  if (!h.has('access:approve')) return notFound();
  const tab = p.tab || 'pending';
  const list = S.accessRequests.filter(r => tab === 'pending' ? r.status === 'pending' : r.status !== 'pending').sort((a, b) => b.time - a.time);
  return `${phead([['Approvals']], 'Overdue access requests')}
    <nav class="tabs"><button class="tab ${tab === 'pending' ? 'on' : ''}" data-go="approvals" data-tab="pending">Pending <span class="chip">${S.accessRequests.filter(r => r.status === 'pending').length}</span></button><button class="tab ${tab === 'done' ? 'on' : ''}" data-go="approvals" data-tab="done">Decided</button></nav>
    <div class="stack">${list.map(r => { const u = h.user(r.userId), c = h.course(r.courseId), e = c && h.enrolOf(c.id, r.userId);
      return `<article class="card stack" style="gap:10px"><div class="spread"><div class="row">${avatar(u, 36)}<div><b>${esc(fullname(u))}</b><div class="muted small">${esc(u?.department || '')} · requested ${ago(r.time)}</div></div></div>${r.status === 'pending' ? '<span class="chip warn">Pending</span>' : r.status === 'approved' ? '<span class="chip ok">Approved</span>' : '<span class="chip bad">Rejected</span>'}</div>
        <div class="fgrid"><div><span class="eyebrow">Course</span><div><b>${esc(c?.fullname || '')}</b> <span class="muted small mono">${esc(c?.shortname || '')}</span></div></div><div><span class="eyebrow">Progress kept</span><div>${c ? progressBar(h.progress(c.id, r.userId)) : ''}</div></div>
          <div><span class="eyebrow">Original due date</span><div>${fmtDate(e?.due && r.status === 'pending' ? e.due : r.newDue ? null : e?.due)}</div></div><div><span class="eyebrow">Earlier extensions</span><div>${e?.extensions || 0}</div></div></div>
        <div><span class="eyebrow">Justification</span><p style="white-space:pre-wrap">${esc(r.reason)}</p></div>
        ${r.status === 'pending' ? `<form data-form="decideAccess" class="fgrid" style="border-top:1px solid var(--line);padding-top:12px"><input type="hidden" name="id" value="${r.id}">
          <div class="field"><label for="nd${r.id}">New due date (if approved)</label><input id="nd${r.id}" name="due" type="date" value="${toDateInput(now() + 7 * D)}" min="${toDateInput(now() + D)}"></div>
          <div class="field"><label for="rm${r.id}">Remarks</label><input id="rm${r.id}" name="remarks" type="text" placeholder="Required when rejecting"></div>
          <div class="row full"><button class="btn primary" type="submit" name="decision" value="approve">Approve and unlock</button><button class="btn danger" type="submit" name="decision" value="reject">Reject</button></div></form>`
        : `<p class="small muted">${r.status === 'approved' ? `Approved by ${esc(fullname(r.decidedBy))} on ${fmtDate(r.decidedAt)}. New due date ${fmtDate(r.newDue)}.` : `Rejected by ${esc(fullname(r.decidedBy))} on ${fmtDate(r.decidedAt)}.`}${r.remarks ? ` Remarks: ${esc(r.remarks)}` : ''}</p>`}</article>`; }).join('') || `<div class="card empty">${tab === 'pending' ? 'No requests are waiting.' : 'No decided requests yet.'}</div>`}</div>`;
};

/* ---------- Global analytics with drill-down ---------- */
VIEWS.analytics = () => {
  if (!h.has('analytics:site') && !h.isAdmin()) return currentMode() === 'admin' && h.has('access:approve') ? VIEWS.approvals({}) : notFound();
  const a = ui.ana;
  let rows = C.learnerRows(S, h, {department:a.department || null, courses:a.course ? new Set([a.course]) : null});
  const all = C.summarize(rows);
  const learners = S.users.filter(u => !u.admin && !u.hrTemp);
  const active = learners.filter(u => u.lastLogin && now() - u.lastLogin < 30 * D).length;
  const certs = S.certIssued.filter(c => !c.expires || c.expires > now());
  const expiring = certs.filter(c => c.expires && c.expires > now() && c.expires - now() < 60 * D).length;
  const depts = [...new Set(S.users.filter(u => !u.hrTemp).map(u => u.department).filter(Boolean))].sort();
  const grp = ['department', 'trainer', 'course', 'learner'].includes(a.group) ? a.group : 'department';
  const keyOf = {department:r => r.u.department || '(no team)', course:r => `${r.c.shortname} · ${r.c.fullname}`, learner:r => fullname(r.u),
    trainer:r => h.teachers(r.c.id).map(t => fullname(t)).join(', ') || '(no trainer)'}[grp];
  const groups = new Map(); for (const r of rows) { const k = keyOf(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const table = [...groups.entries()].map(([k, rr]) => ({k, s:C.summarize(rr)})).sort((x, y) => y.s.total - x.s.total);
  return `${phead([['Analytics']], 'Platform analytics')}
    <div class="stats" style="margin-bottom:16px">${[['Users', learners.length], ['Active in last 30 days', active], ['Assignments', all.total], ['Completion rate', fmtPct(all.completionRate)], ['Overdue', all.overdue], ['Certificates valid', certs.length], ['Expiring in 60 days', expiring], ['Training hours', all.creditHours.toFixed(1)]].map(([l, v]) => `<div class="stat"><b>${v}</b><span class="muted small">${l}</span></div>`).join('')}</div>
    <div class="card" style="margin-bottom:20px">${distBar(all)}</div>
    <div class="spread" style="margin-bottom:12px"><div class="row">
      <label class="row small">Group by <select id="anagroup" class="sel-sm">${[['department', 'Team'], ['trainer', 'Trainer'], ['course', 'Course'], ['learner', 'Individual learner']].map(([k, l]) => `<option value="${k}" ${grp === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <select id="anadept" class="sel-sm" aria-label="Team"><option value="">All teams</option>${depts.map(x => `<option ${a.department === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      <select id="anacourse" class="sel-sm" aria-label="Course"><option value="">All courses</option>${S.courses.filter(c => !c.hr).map(c => `<option value="${c.id}" ${a.course === c.id ? 'selected' : ''}>${esc(c.shortname)}</option>`).join('')}</select></div>
      <button class="btn sm" data-act="exportAnalytics">Export CSV</button></div>
    <div class="tw" style="margin-bottom:24px"><table><thead><tr><th>${{department:'Team', trainer:'Trainer', course:'Course', learner:'Learner'}[grp]}</th><th class="n">Learners</th><th class="n">Assignments</th><th class="n">Completed</th><th class="n">In progress</th><th class="n">Not started</th><th class="n">Overdue</th><th>Completion</th><th class="n">Hours</th></tr></thead><tbody>
      ${table.map(({k, s}) => `<tr><td>${grp === 'learner' ? `<button class="link" data-go="record" data-id="${groups.get(k)[0].u.id}">${esc(k)}</button>` : esc(k)}</td><td class="n">${s.learners}</td><td class="n">${s.total}</td><td class="n">${s.completed}</td><td class="n">${s.inprogress}</td><td class="n">${s.notstarted}</td><td class="n">${s.overdue ? `<b style="color:var(--bad)">${s.overdue}</b>` : 0}</td><td style="min-width:140px"><div class="prog"><div class="bar"><i style="width:${s.completionRate}%"></i></div><span class="num">${fmtPct(s.completionRate)}</span></div></td><td class="n">${s.creditHours.toFixed(1)}</td></tr>`).join('') || '<tr><td colspan="9" class="empty">No data for this filter.</td></tr>'}
    </tbody>${table.length > 1 ? (t => `<tfoot><tr class="total"><th scope="row">Total</th><td class="n">${t.learners}</td><td class="n">${t.total}</td><td class="n">${t.completed}</td><td class="n">${t.inprogress}</td><td class="n">${t.notstarted}</td><td class="n">${t.overdue ? `<span style="color:var(--bad)">${t.overdue}</span>` : 0}</td><td style="min-width:140px"><div class="prog"><div class="bar"><i style="width:${t.completionRate}%"></i></div><span class="num">${fmtPct(t.completionRate)}</span></div></td><td class="n">${t.creditHours.toFixed(1)}</td></tr></tfoot>`)(C.summarize(rows)) : ''}</table></div>
    <h2 style="margin-bottom:10px">Individual detail</h2>${rowTable(rows.sort((x, y) => (y.atRisk - x.atRisk) || x.u.firstname.localeCompare(y.u.firstname)), {id:'anarows'})}`;
};

/* ---------- Course group chats ---------- */
VIEWS.chats = (p) => {
  const c = h.course(p.id); if (!c || !h.canView(c.id)) return notFound();
  const manage = h.canManageChats(c.id), chats = (S.chats || []).filter(x => x.courseId === c.id);
  const last = id => (S.chatMessages || []).filter(m => m.chatId === id).reduce((a, b) => !a || b.time > a.time ? b : a, null);
  return courseShell(c, 'chats', `<div class="spread" style="margin-bottom:14px"><p class="muted small" style="max-width:640px">Group chats for this course. ${manage ? 'As a trainer or administrator you can create chats for everyone in the course or for chosen people, and read every chat here.' : 'You see the chats you are a member of.'}</p>${manage && c.status !== 'archived' ? `<button class="btn primary" data-act="newChat" data-cid="${c.id}">New group chat</button>` : ''}</div>
    ${chats.length ? `<div class="tw"><table><thead><tr><th>Chat</th><th>Members</th><th>Last message</th><th></th></tr></thead><tbody>${chats.map(x => { const m = last(x.id), n = (x.memberIds || h.chatMembers(x)).length, un = h.inChat(x) ? h.chatUnread(x) : 0;
      return `<tr><td><b>${esc(x.name)}</b>${un ? ` <span class="chip brand">${un} new</span>` : ''}<br><span class="muted small">Created by ${esc(h.fullname(x.createdBy))} · ${fmtDate(x.created)}</span></td><td class="small">${n} ${x.mode === 'course' ? '<span class="muted">· everyone in the course</span>' : ''}</td><td class="small">${m ? `${esc(h.user(m.from)?.firstname || 'Former user')}: ${esc(m.text.length > 60 ? m.text.slice(0, 60) + '…' : m.text)}<br><span class="muted">${ago(m.time)}</span>` : '<span class="muted">No messages yet</span>'}</td>
        <td><div class="tools"><button class="btn sm primary" data-go="messages" data-id="chat:${x.id}">Open</button>${manage ? `<button class="btn sm" data-act="editChat" data-id="${x.id}">Manage</button>` : ''}</div></td></tr>`; }).join('')}</tbody></table></div>`
      : `<div class="card empty">${manage ? 'No group chats yet. Create one for everyone in the course, or for a smaller group.' : 'You are not in any group chat for this course yet.'}</div>`}`);
};
function chatForm(cid, chat) {
  const c = h.course(cid), v = chat || {name:`${c.fullname} · group chat`, mode:'course', members:[]};
  const people = h.enrolled(cid).map(x => x.u).filter(u => u && u.id !== S.me && !u.suspended);
  openModal(chat ? 'Manage group chat' : 'New group chat', `<form data-form="chat" class="stack"><input type="hidden" name="cid" value="${cid}"><input type="hidden" name="id" value="${chat ? chat.id : ''}">
    <div class="field"><label for="chn">Chat name</label><input id="chn" name="name" type="text" value="${esc(v.name)}" required maxlength="120"></div>
    <div class="field"><span class="lbl">Who is in it</span>
      <label class="check"><input type="radio" name="mode" value="course" ${v.mode !== 'custom' ? 'checked' : ''}> <span>Everyone in the course <span class="muted small">(${people.length + 1} people; people enrolled later join automatically)</span></span></label>
      <label class="check"><input type="radio" name="mode" value="custom" ${v.mode === 'custom' ? 'checked' : ''}> <span>Only the people I choose</span></label></div>
    <div class="field" data-chatpick ${v.mode === 'custom' ? '' : 'hidden'}><span class="lbl">Members</span>${picker('members', people.map(u => [u.id, fullname(u), roleName(h.enrolOf(cid, u.id)?.role)]), v.members || [], {placeholder:'Search people in this course'})}<span class="hint">You are always included.</span></div>
    <p class="muted small">Trainers of this course and administrators can read every group chat in it.</p>
    <p class="err" id="cherr" hidden></p>
    <div class="mfoot">${chat ? `<button class="btn ghost danger" type="button" data-act="deleteChat" data-id="${chat.id}" style="margin-right:auto">Delete chat</button>` : ''}<button class="btn" type="button" data-act="closeModal">Cancel</button><button class="btn primary" type="submit">${chat ? 'Save changes' : 'Create chat'}</button></div></form>`, true);
}

/* ---------- Live sessions tab: scheduled by administrators for any registered users, outside courses ---------- */
const canScheduleSessions = () => !!me()?.admin || h.has('site:config');
const sessEndT = s => s.start + (s.duration || 60) * 6e4;
const sessWhere = s => s.mode === 'ilt' ? `In person · ${esc(s.location || '')}` : s.mode === 'vilt' ? 'Online · outside meeting link' : 'Online · video room in NB Academy';
const sessState = s => s.cancelled ? '<span class="chip bad">Cancelled</span>' : now() > sessEndT(s) ? '<span class="chip">Finished</span>' : now() >= s.start ? '<span class="chip ok">Happening now</span>' : `<span class="chip brand">In ${dur(s.start - now())}</span>`;
const sessAttended = s => Object.values(s.attendance || {}).filter(a => a.status === 'present' || a.status === 'late').length;
VIEWS.sessions = () => {
  const admin = canScheduleSessions(), all = (S.sessions || []).slice().sort((a, b) => a.start - b.start);
  const up = all.filter(s => !s.cancelled && sessEndT(s) >= now()), past = all.filter(s => s.cancelled || sessEndT(s) < now()).reverse();
  const row = s => `<tr><td><button class="link" data-go="session" data-id="${s.id}"><b>${esc(s.name)}</b></button><div class="muted small">${sessWhere(s)}</div></td><td class="small">${fmtDate(s.start)}<div class="muted">${s.duration || 60} min</div></td>
    <td class="n">${admin ? (s.invitees || []).length : s.invitedCount}</td>${admin ? `<td class="n">${sessAttended(s)}</td>` : `<td>${s.mine?.status ? `<span class="chip ok">${s.mine.status === 'late' ? 'Attended (late)' : s.mine.status === 'absent' ? 'Absent' : 'Attended'}</span>` : ''}</td>`}<td>${sessState(s)}</td></tr>`;
  const table = (list, empty) => list.length ? `<div class="tw"><table><thead><tr><th>Session</th><th>When</th><th class="n">Invited</th>${admin ? '<th class="n">Attended</th>' : '<th>You</th>'}<th>Status</th></tr></thead><tbody>${list.map(row).join('')}</tbody></table></div>` : `<div class="card muted">${empty}</div>`;
  return `${phead([['Live sessions']], 'Live sessions', admin ? '<button class="btn primary" data-go="sessionEdit">＋ Schedule a live session</button>' : '')}
    <h2 style="margin:4px 0 10px">Upcoming</h2>${table(up, admin ? 'No sessions scheduled. Use "Schedule a live session" to invite people.' : 'You have no upcoming live sessions.')}
    <h2 style="margin:24px 0 10px">Past and cancelled</h2>${table(past, 'None yet.')}`;
};
VIEWS.session = p => {
  const s = (S.sessions || []).find(x => x.id === p.id); if (!s) return notFound();
  const admin = canScheduleSessions(), past = now() > sessEndT(s), room = s.mode === 'room';
  const open = room && !s.cancelled && now() >= s.start - (admin ? 60 : 15) * 6e4 && now() <= sessEndT(s) + (admin ? 120 : 30) * 6e4;
  const join = s.cancelled || past && !open ? '' : room ? (open ? `<button class="btn primary" data-act="sessJoin" data-id="${s.id}">▶ Join the session</button>` : `<button class="btn" disabled>Join opens ${admin ? 60 : 15} min before the start</button>`)
    : s.mode === 'vilt' && s.link ? `<a class="btn primary" href="${esc(s.link)}" target="_blank" rel="noopener">Join the meeting ↗</a>` : '';
  let html = `${phead([['Live sessions', 'sessions'], [s.name]], s.name, admin && !s.cancelled ? `<div class="row"><button class="btn" data-go="sessionEdit" data-id="${s.id}">Edit</button><button class="btn danger" data-act="sessCancel" data-id="${s.id}">Cancel session</button></div>` : '')}
    <div class="card stack" style="max-width:760px"><div class="fgrid">
      <div><span class="eyebrow">When</span><div><b>${fmtDate(s.start)}</b><br><span class="muted small">${s.duration || 60} minutes</span></div></div>
      <div><span class="eyebrow">Where</span><div>${s.mode === 'ilt' ? esc(s.location || '') : s.mode === 'vilt' ? (s.link ? `<a href="${esc(s.link)}" target="_blank" rel="noopener">Meeting link ↗</a>` : 'Link to follow') : `Video room in NB Academy${S.site.meetings?.ready ? '' : ' <span class="muted small">(not set up yet)</span>'}`}</div></div>
      <div><span class="eyebrow">Status</span><div>${sessState(s)}</div></div>
      <div><span class="eyebrow">Invited</span><div>${admin ? (s.invitees || []).length : s.invitedCount} ${(admin ? (s.invitees || []).length : s.invitedCount) === 1 ? 'person' : 'people'}</div></div></div>
      ${s.description ? `<div class="prose">${esc(s.description).replace(/\n/g, '<br>')}</div>` : ''}
      ${join ? `<div class="row">${join}</div>` : ''}
      ${room && !admin && !s.cancelled ? '<p class="muted small">Joining from here records your attendance.</p>' : ''}</div>`;
  if (admin) {
    const people = (s.invitees || []).map(id => h.user(id)).filter(Boolean).sort((a, b) => fullname(a).localeCompare(fullname(b)));
    html += `<section class="stack" style="margin-top:22px;max-width:960px"><div class="spread"><h2>Attendance</h2><span class="muted small">${sessAttended(s)} of ${people.length} attended</span></div>
      <form data-form="sessAttendance" class="stack"><input type="hidden" name="id" value="${s.id}"><div class="tw"><table><thead><tr><th>Person</th><th>Email</th><th>Team</th><th>Joined</th><th>Attendance</th></tr></thead><tbody>
      ${people.map(u => { const a = s.attendance?.[u.id] || {}; return `<tr><td>${esc(fullname(u))}</td><td class="small">${esc(u.email || '')}</td><td class="small">${esc(u.department || '')}</td><td class="small">${a.joinedAt ? fmtShort(a.joinedAt) : '–'}</td>
        <td><select name="att:${u.id}" class="sel-sm" aria-label="Attendance for ${esc(fullname(u))}">${[['', '—'], ['present', 'Present'], ['late', 'Late'], ['absent', 'Absent']].map(([v, l]) => `<option value="${v}" ${(a.status || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td></tr>`; }).join('')}
      </tbody></table></div><div class="row"><button class="btn primary" type="submit">Save attendance</button><button class="btn" type="button" data-act="sessExport" data-id="${s.id}">Export CSV</button></div></form></section>`;
  }
  return html;
};
/* Schedule or edit: details, then pick people from everyone registered, filtered by course, team or a search */
VIEWS.sessionEdit = p => {
  if (!canScheduleSessions()) return notFound();
  const s = p.id ? (S.sessions || []).find(x => x.id === p.id) : null; if (p.id && !s) return notFound();
  const v = s || {mode:'room', duration:60, start:Math.ceil((now() + D) / 36e5) * 36e5}, sel = new Set(s?.invitees || []);
  const users = S.users.filter(u => !u.suspended || sel.has(u.id)).sort((a, b) => fullname(a).localeCompare(fullname(b)));
  const coursesOf = {}; for (const e of S.enrol) (coursesOf[e.userId] ||= []).push(e.courseId);
  const courses = S.courses.filter(c => c.status !== 'archived' && !c.hr).sort((a, b) => a.fullname.localeCompare(b.fullname)), teams = [...new Set(users.map(u => u.department).filter(Boolean))].sort();
  const ready = S.site.meetings?.ready;
  return `${phead([['Live sessions', 'sessions'], [s ? 'Edit' : 'Schedule']], s ? `Edit: ${s.name}` : 'Schedule a live session')}
  <form data-form="session" class="stack" style="max-width:980px">${s ? `<input type="hidden" name="id" value="${s.id}">` : ''}
    <section class="card stack"><h2>Details</h2><div class="fgrid">
      <div class="field full"><label for="ss-name">Title</label><input id="ss-name" name="name" type="text" required maxlength="200" value="${esc(v.name || '')}" placeholder="e.g. Legal process walkthrough"></div>
      <div class="field"><label for="ss-start">Date and time</label><input id="ss-start" name="start" type="datetime-local" required value="${toInput(v.start)}"></div>
      <div class="field"><label for="ss-dur">Duration (minutes)</label><input id="ss-dur" name="duration" type="number" min="5" max="600" value="${v.duration || 60}"></div>
      <div class="field"><label for="ss-mode">Where</label><select id="ss-mode" name="mode"><option value="room" ${v.mode === 'room' ? 'selected' : ''}>Online in NB Academy (video room)</option><option value="vilt" ${v.mode === 'vilt' ? 'selected' : ''}>Online, with an outside meeting link</option><option value="ilt" ${v.mode === 'ilt' ? 'selected' : ''}>In person</option></select>
        ${ready ? '' : '<span class="hint">Video rooms need the meeting server (Site administration › Email, sign-in and meetings). You can still schedule and invite now.</span>'}</div>
      <div class="field" data-smode="vilt" ${v.mode === 'vilt' ? '' : 'hidden'}><label for="ss-link">Meeting link</label><input id="ss-link" name="link" type="url" placeholder="https://" value="${esc(v.link || '')}"></div>
      <div class="field" data-smode="ilt" ${v.mode === 'ilt' ? '' : 'hidden'}><label for="ss-loc">Location</label><input id="ss-loc" name="location" type="text" value="${esc(v.location || '')}"></div>
      <div class="field full"><label for="ss-desc">Description (optional, included in the invitation)</label><textarea id="ss-desc" name="description" rows="3">${esc(v.description || '')}</textarea></div></div></section>
    <section class="card stack"><div class="spread"><h2>Invite people</h2><b id="sp-count" class="small">${sel.size} selected</b></div>
      <div class="row" style="flex-wrap:wrap;gap:8px">
        <input type="search" id="sp-q" placeholder="Search name or email" aria-label="Search people" style="flex:1;min-width:200px">
        <select id="sp-course" class="sel-sm" aria-label="Filter by course"><option value="">All registered users</option>${courses.map(c => `<option value="${c.id}">${esc(c.shortname)} · ${esc(c.fullname)}</option>`).join('')}</select>
        <select id="sp-team" class="sel-sm" aria-label="Filter by team"><option value="">All teams</option>${teams.map(t => `<option>${esc(t)}</option>`).join('')}</select>
        <label class="check small"><input type="checkbox" id="sp-only"> Selected only</label></div>
      <div class="row small"><button type="button" class="btn sm" data-act="spAll">Select all shown (<span id="sp-shown">${users.length}</span>)</button><button type="button" class="btn sm ghost" data-act="spNone">Clear shown</button></div>
      <div class="sp-list" id="sp-list">${users.map(u => `<label class="sp-row" data-s="${esc((fullname(u) + ' ' + (u.email || '') + ' ' + (u.username || '')).toLowerCase())}" data-c=" ${(coursesOf[u.id] || []).join(' ')} " data-t="${esc(u.department || '')}">
        <input type="checkbox" name="invitee" value="${u.id}" ${sel.has(u.id) ? 'checked' : ''}><span class="sp-name">${esc(fullname(u))}${u.suspended ? ' <span class="chip bad">Inactive</span>' : ''}</span><span class="sp-mail muted">${esc(u.email || '')}</span><span class="sp-team muted">${esc(u.department || '')}</span></label>`).join('') || '<div class="empty">No users yet.</div>'}
        <div class="empty" id="sp-none" hidden>No one matches these filters.</div></div>
      <p class="muted small" style="margin:0">Invitations are emailed from NB Academy's email address when you save, with a link to this session. People you add later get an invitation; people you remove get a cancellation; changing the time or place emails everyone an update.</p></section>
    <span class="err" id="sesserr" hidden></span>
    <div class="row"><button class="btn primary" type="submit">${s ? 'Save and notify changes' : 'Schedule and send invitations'}</button><button class="btn ghost" type="button" data-go="${s ? 'session' : 'sessions'}" ${s ? `data-id="${s.id}"` : ''}>Cancel</button></div></form>`;
};

/* ---------- HR Courses (HRBPs, administrators; content moderators build) ---------- */
const HR_STATUS = {notstarted:['Not started', ''], inprogress:['In progress', 'brand'], completed:['Completed', 'ok'], overdue:['Not completed by due date', 'bad']};
const hrD = t => t ? new Date(t).toLocaleDateString('en-IN', {day:'numeric', month:'short', ...(new Date(t).getFullYear() !== new Date().getFullYear() ? {year:'numeric'} : {})}) : '–';
const hrChip = st => `<span class="chip ${HR_STATUS[st]?.[1] || ''}">${HR_STATUS[st]?.[0] || st}</span>`;
function hrTabs(on, actions = '') {
  return `<div class="spread" style="align-items:flex-end;gap:12px;flex-wrap:wrap;margin-bottom:18px">${h.hrAccess() ? `<nav class="tabs" aria-label="HR" style="margin:0;flex:1"><button class="tab ${on === 'courses' ? 'on' : ''}" data-go="hrcourses">Courses</button><button class="tab ${on === 'people' ? 'on' : ''}" data-go="hrpeople">Participants</button><button class="tab ${on === 'analytics' ? 'on' : ''}" data-go="hranalytics">HR Analytics</button><button class="tab ${on === 'sheet' ? 'on' : ''}" data-go="hrsheet">Google Sheet</button></nav>` : '<span></span>'}<div class="row" style="gap:8px">${actions}</div></div>`;
}
// Google Sheet sync: the sheet HR keeps (Emp ID | Emp Email | Full Name | Business Unit (team) | Date Of Joining | Course Name), read every 5 minutes
const hrWhen = t => t ? `${hrD(t)}, ${fmtTime(t)}` : '';
function hrSheetResult(r) {
  const list = (title, xs, f) => xs.length ? `<div><b>${title} (${xs.length})</b><div class="tw" style="margin-top:6px;max-height:240px;overflow:auto"><table><tbody>${xs.slice(0, 200).map(f).join('')}</tbody></table></div></div>` : '';
  return `<div class="stack">${r.first ? `<p class="card" style="padding:10px 14px;margin:0">First read: the <b>${r.recorded}</b> row${r.recorded === 1 ? '' : 's'} already in the sheet ${r.recorded === 1 ? 'is' : 'are'} recorded and not assigned. Rows added from now on are assigned.</p>` : ''}
    <p class="muted" style="margin:0">${r.rows} row${r.rows === 1 ? '' : 's'} in the sheet · ${r.already} already assigned before</p>
    ${list(r.assigned ? 'Assigned now' : 'Would be assigned', r.assigned?.length ? r.assigned : r.assign || [], x => `<tr><td class="small">Row ${x.row}</td><td>${esc(x.name || '')}<br><span class="muted small">${esc(x.who)}</span></td><td class="small">${esc(x.course)}</td></tr>`)}
    ${list('Waiting for the joining date', r.waiting || [], x => `<tr><td class="small">Row ${x.row}</td><td class="small">${esc(x.who)}</td><td class="small">${esc(x.course)}</td><td class="small">${esc(x.on)}</td></tr>`)}
    ${list('Not assigned', r.problems || [], x => `<tr><td class="small">Row ${x.row}</td><td class="small">${esc(x.who || '')}</td><td class="small err" style="display:table-cell">${esc(x.why)}</td></tr>`)}
    ${!(r.assigned?.length || r.assign?.length || r.waiting?.length || r.problems?.length || r.first) ? '<p style="margin:0">Nothing new to assign.</p>' : ''}</div>`;
}
VIEWS.hrsheet = () => {
  if (!h.hrAccess()) return notFound('The HR Google Sheet is for HRBPs and administrators.');
  return `${phead([['HR Courses', 'hrcourses'], ['Google Sheet']], 'HR Courses').replace('</h1>', ` ${BETA}</h1>`)}${hrTabs('sheet')}${hrSheetPanel()}`;
};
// Shared by HR Courses › Google Sheet and Site administration › HR Google Sheet
function hrSheetPanel() {
  const cfg = S.site.hrSheet || {}, acct = S.hrSheetAccount, L = cfg.last, srv = B.server;
  const link = cfg.sheetId ? `https://docs.google.com/spreadsheets/d/${cfg.sheetId}/edit` : '';
  return `${srv ? '' : '<p class="card" style="padding:10px 14px">The Google Sheet sync runs on the server. In this preview you can see the page, but it cannot read a sheet.</p>'}
    <p class="muted" style="margin-top:0;max-width:75ch">Keep one private Google Sheet of joiners. Every 5 minutes ${esc(S.site.name)} reads it and assigns each new row's course, exactly as if an HRBP had assigned it: email, 7 days, reminders and a temporary account for people new to ${esc(S.site.name)}. Each person gets each course once.</p>
    <div class="dash"><div class="stack">
    ${cfg.sheetId ? `<section class="block"><header><h2>Sync</h2><div class="tools">${cfg.on ? '<span class="chip ok">On</span>' : '<span class="chip">Off</span>'}</div></header><div class="bb stack" style="gap:10px">
      <p style="margin:0"><a href="${link}" target="_blank" rel="noopener">Open the sheet</a>${cfg.tab ? ` · tab <b>${esc(cfg.tab)}</b>` : ' · first tab'} · set up by ${esc(cfg.byName || '')} · ${cfg.doneCount || 0} assignment${cfg.doneCount === 1 ? '' : 's'} made from it</p>
      ${L ? `<p class="small" style="margin:0">Last read ${hrWhen(L.time)}${L.error ? '' : `: ${L.rows} rows, <b>${L.assigned}</b> assigned${L.waiting ? `, ${L.waiting} waiting for their joining date` : ''}${L.recorded ? `, ${L.recorded} already there recorded` : ''}${L.problems?.length ? `, <span class="err" style="display:inline">${L.problems.length} not assigned</span>` : ''}`}.</p>` : `<p class="small muted" style="margin:0">Not read yet. ${cfg.started ? '' : 'The first read only records the rows already in the sheet.'}</p>`}
      ${L?.error ? `<p class="err" style="display:block;margin:0">${esc(L.error)}</p>` : ''}
      ${L?.problems?.length && !L.error ? `<details><summary class="small">Rows not assigned (${L.problems.length})</summary><ul class="small" style="margin:6px 0 0;padding-left:18px">${L.problems.map(x => `<li>Row ${x.row}${x.who ? ` (${esc(x.who)})` : ''}: ${esc(x.why)}</li>`).join('')}</ul><p class="small muted">Fix the row in the sheet; it is tried again once it changes.</p></details>` : ''}
      <div class="row">${cfg.on ? `<button class="btn primary" data-act="hrSheetRun" ${srv ? '' : 'disabled'}>Read now</button>` : ''}<button class="btn" data-act="hrSheetCheck" ${srv ? '' : 'disabled'}>Check (no changes)</button><button class="btn ghost" data-act="hrSheetOn" data-on="${cfg.on ? '' : '1'}">${cfg.on ? 'Switch off' : 'Switch on'}</button></div>
    </div></section>` : ''}
    <section class="block"><header><h2>1. Google service account</h2></header><div class="bb stack" style="gap:10px">
      ${acct ? `<p style="margin:0">Share the sheet with this address as <b>Viewer</b> (Share › add people). It is the only way ${esc(S.site.name)} can read it; the sheet stays private.</p>
        <div class="row"><code class="mono" id="gsaemail" style="padding:6px 10px;background:var(--surface-2);border-radius:8px">${esc(acct)}</code><button class="btn sm" data-act="copyText" data-t="gsaemail">Copy</button></div>
        ${h.isAdmin() || h.has('site:config') ? `<p class="small muted" style="margin:0">Replace the key: <input type="file" accept=".json,application/json" data-gkey="1" aria-label="New key file"> · <button class="link danger" data-act="gkeyRemove">Remove the key</button></p>` : ''}`
      : h.isAdmin() || h.has('site:config') ? `<p style="margin:0">${esc(S.site.name)} reads the sheet with a Google <b>service account</b>, a robot Google account of your company. Once, in <a href="https://console.cloud.google.com/" target="_blank" rel="noopener">Google Cloud Console</a>:</p>
        <ol class="small" style="margin:0;padding-left:18px"><li>Create or pick a project, then <b>APIs &amp; Services › Library › Google Sheets API › Enable</b>.</li><li><b>IAM &amp; Admin › Service accounts › Create service account</b> (any name, e.g. nb-academy-sheets; no roles needed).</li><li>Open it › <b>Keys › Add key › Create new key › JSON</b>. A .json file downloads.</li><li>Choose that file here:</li></ol>
        <div class="field"><label for="gkey">Service account key (.json)</label><input id="gkey" type="file" accept=".json,application/json" data-gkey="1" ${srv ? '' : 'disabled'}><span class="hint">Kept on the server only; never shown again. If your organisation blocks key creation, your Google Workspace admin can allow it for this project.</span></div>`
      : '<p style="margin:0">An administrator needs to add the Google service account key on this page first.</p>'}
    </div></section>
    <section class="block"><header><h2>2. The sheet</h2></header><div class="bb">
      <form data-form="hrSheet" class="stack">
        <div class="field"><label for="hss">Link of the Google Sheet</label><input id="hss" name="sheet" type="url" value="${esc(link)}" placeholder="https://docs.google.com/spreadsheets/d/…" required></div>
        <div class="field"><label for="hst">Tab name (optional)</label><input id="hst" name="tab" type="text" value="${esc(cfg.tab || '')}" placeholder="Leave empty for the first tab" style="max-width:280px"></div>
        <label class="check"><input type="checkbox" name="existing"> <span>Also assign the rows already in the sheet${cfg.sheetId ? ' (only when you change to a different sheet)' : ''}. Otherwise they are recorded and only new rows are assigned.</span></label>
        <p class="err" id="hserr" role="alert" hidden></p><div><button class="btn primary" type="submit" ${acct || !srv ? '' : 'disabled'}>${cfg.sheetId ? 'Save' : 'Save and switch on'}</button></div>
      </form></div></section>
    </div><div class="stack">
    <section class="block"><header><h2>Sheet format</h2></header><div class="bb small stack" style="gap:8px">
      <p style="margin:0">A header row with these titles (any order):</p>
      <table><tbody><tr><td><b>Emp ID</b></td><td>Kept on the account.</td></tr><tr><td><b>Emp Email</b></td><td>Required. One course per person is assigned once.</td></tr><tr><td><b>Full Name</b></td><td>Required for people new to ${esc(S.site.name)}.</td></tr><tr><td><b>Business Unit</b></td><td>The person's team. A team not on ${esc(S.site.name)} yet is added; an existing person's team is updated to match.</td></tr><tr><td><b>Date Of Joining</b></td><td>The course is assigned on this day (today or earlier: straight away). Empty: straight away.</td></tr><tr><td><b>Course Name</b></td><td>Required. The HR course's full or short name; several separated by commas.</td></tr></tbody></table>
      <p class="muted" style="margin:0">HR courses: ${S.courses.filter(c => c.hr && c.status === 'published').map(c => `${esc(c.fullname)} (${esc(c.shortname)})`).join(', ') || 'none published yet'}.</p>
    </div></section></div></div>`;
}
VIEWS.hrcourses = () => {
  if (!h.hrSees()) return notFound('HR Courses are for HRBPs, administrators and content moderators.');
  const build = h.isAdmin() || h.isModerator(), assign = h.hrAccess();
  const cs = S.courses.filter(c => c.hr && c.status !== 'archived' && (build || c.status !== 'draft')).sort((a, b) => a.fullname.localeCompare(b.fullname));
  const rows = C.learnerRows(S, h, {hr:true});
  return `${phead([['HR Courses']], 'HR Courses').replace('</h1>', ` ${BETA}</h1>`)}
    ${hrTabs('courses', `${build ? '<button class="btn" data-act="newCourse" data-hr="1">+ New HR course</button>' : ''}${assign && cs.some(c => c.status === 'published') ? '<button class="btn primary" data-act="hrAssign">Assign HR course</button>' : ''}`)}
    <p class="muted" style="margin-top:0;max-width:75ch">Mandatory courses for every employee, kept apart from the other courses and reports. HRBPs assign them by name and email: people new to ${esc(S.site.name)} get a temporary account, everyone gets <b>7 days</b>, reminders 2 days and 1 day before, and a certificate when they finish. Temporary accounts are switched off after the due date; their records stay.</p>
    <div class="tw"><table><thead><tr><th>Course</th><th class="n">Assigned</th><th class="n">Completed</th><th class="n">In progress</th><th class="n">Not started</th><th class="n">Not completed by due date</th><th></th></tr></thead><tbody>
    ${cs.map(c => { const rr = rows.filter(r => r.c.id === c.id), n = st => rr.filter(r => r.status === st).length;
      return `<tr><td><button class="link" data-go="course" data-id="${c.id}"><b>${esc(c.fullname)}</b></button><br><span class="mono muted small">${esc(c.shortname)}</span>${c.status === 'draft' ? ' <span class="chip warn">Draft: publish it to assign</span>' : ''}</td>
        <td class="n">${rr.length}</td><td class="n">${n('completed')}</td><td class="n">${n('inprogress')}</td><td class="n">${n('notstarted')}</td><td class="n">${n('overdue') ? `<span class="chip bad">${n('overdue')}</span>` : 0}</td>
        <td><div class="tools">${assign && c.status === 'published' ? `<button class="btn sm" data-act="hrAssign" data-id="${c.id}">Assign</button>` : ''}${rr.length && assign ? `<button class="btn sm ghost" data-act="hraCourse" data-id="${c.id}">People</button>` : ''}${h.canEdit(c.id) ? `<button class="btn sm ghost" data-go="csettings" data-id="${c.id}">Settings</button>` : ''}</div></td></tr>`; }).join('')
      || `<tr><td colspan="7" class="empty">${build ? 'No HR courses yet. Create one with <b>+ New HR course</b>, or tick <b>HR course</b> in an existing course\'s settings.' : 'No HR courses yet. Administrators and content moderators create them.'}</td></tr>`}
    </tbody></table></div>`;
};
/* HR Participants: everyone assigned at least one HR course, one row per person, to take out people who have left */
VIEWS.hrpeople = () => {
  if (!h.hrAccess()) return notFound('HR Participants are for HRBPs and administrators.');
  const f = ui.hrp ||= {q:'', course:'', kind:''}, q = f.q.trim().toLowerCase();
  const by = new Map(); for (const r of C.learnerRows(S, h, {hr:true})) { const x = by.get(r.u.id) || by.set(r.u.id, {u:r.u, rows:[]}).get(r.u.id); x.rows.push(r); }
  const all = [...by.values()].sort((a, b) => fullname(a.u).localeCompare(fullname(b.u)));
  const list = all.filter(x => (!f.course || x.rows.some(r => r.c.id === f.course)) && (!f.kind || (f.kind === 'temp' ? !!x.u.hrTemp : !x.u.hrTemp))
    && (!q || `${fullname(x.u)} ${x.u.email || ''} ${x.u.empId || ''} ${x.u.department || ''}`.toLowerCase().includes(q)));
  const cs = S.courses.filter(c => c.hr).sort((a, b) => a.fullname.localeCompare(b.fullname));
  ui.hrpList = list.map(x => x.u.id);
  return `${phead([['HR Courses', 'hrcourses'], ['Participants']], 'HR Courses').replace('</h1>', ` ${BETA}</h1>`)}
    ${hrTabs('people', '<button class="btn danger" data-act="hrRemoveSel" id="hrp-rm" disabled>Remove selected</button>')}
    <p class="muted" style="margin-top:0;max-width:80ch">Everyone assigned an HR course. When someone leaves the company, remove them: they are taken out of every HR course, get no more reminders, and a temporary account is made inactive. Their records stay in the audit log.</p>
    <div class="row" style="gap:10px;margin-bottom:14px"><input type="search" class="sel-sm" id="hrp-q" placeholder="Search name, email, Emp ID or team" value="${esc(f.q)}" style="min-width:280px">
      <select class="sel-sm" data-change="hrpFilter" data-k="course"><option value="">All HR courses</option>${cs.map(c => `<option value="${c.id}" ${f.course === c.id ? 'selected' : ''}>${esc(c.fullname)}</option>`).join('')}</select>
      <select class="sel-sm" data-change="hrpFilter" data-k="kind"><option value="">All accounts</option><option value="temp" ${f.kind === 'temp' ? 'selected' : ''}>Temporary accounts</option><option value="emp" ${f.kind === 'emp' ? 'selected' : ''}>Employee accounts</option></select>
      <span class="muted small">${list.length} of ${all.length} ${all.length === 1 ? 'person' : 'people'}</span></div>
    <div class="tw"><table><thead><tr><th style="width:34px"><input type="checkbox" id="hrp-all" aria-label="Select everyone shown"></th><th>Person</th><th>Emp ID</th><th>Team</th><th>Date of joining</th><th>Account</th><th>HR courses</th><th></th></tr></thead><tbody>
    ${list.slice(0, 1000).map(({u, rows}) => `<tr><td><input type="checkbox" class="hrp-cb" value="${u.id}" aria-label="Select ${esc(fullname(u))}"></td>
      <td><b>${esc(fullname(u))}</b><br><span class="muted small">${esc(u.email || '')}</span></td><td class="mono small">${esc(u.empId || '—')}</td><td class="small">${esc(u.department || '—')}</td><td class="small">${esc(u.doj || '—')}</td>
      <td>${u.suspended ? '<span class="chip">Inactive</span>' : u.hrTemp ? '<span class="chip warn">Temporary</span>' : '<span class="chip">Employee</span>'}</td>
      <td>${rows.map(r => `<span class="chip ${HR_STATUS[r.status]?.[1] || ''}" title="${esc(HR_STATUS[r.status]?.[0] || '')}${r.e.due ? ' · due ' + esc(hrD(r.e.due)) : ''}">${esc(r.c.shortname)} · ${esc(HR_STATUS[r.status]?.[0] || r.status)}</span>`).join(' ')}</td>
      <td><div class="tools">${rows.some(r => r.status !== 'completed') ? `<button class="btn sm" data-act="markDone" data-u="${u.id}">Mark completed</button>` : ''}<button class="btn sm danger" data-act="hrRemoveOne" data-id="${u.id}">Remove</button></div></td></tr>`).join('') || `<tr><td colspan="8" class="empty">${all.length ? 'Nobody matches these filters.' : 'Nobody has been assigned an HR course yet.'}</td></tr>`}
    </tbody></table></div>${list.length > 1000 ? `<p class="muted small">Showing the first 1,000. Search or filter to find others.</p>` : ''}`;
};
// HR Analytics and its download share these filters: course, status, assigned by, team, account kind, date of joining from/to
const dojNum = v => v ? Number(String(v).replace(/-/g, '')) || null : null;
function hraRows(all, f) {
  const from = dojNum(f.dojFrom), to = dojNum(f.dojTo);
  return all.filter(r => { const d = C.sheetDay(r.u.doj);
    return (!f.course || r.c.id === f.course) && (!f.status || r.status === f.status) && (!f.by || r.e.assignedBy === f.by) && (!f.team || (r.u.department || '') === f.team) && (!f.kind || (f.kind === 'temp' ? !!r.u.hrTemp : !r.u.hrTemp))
      && (!from || (d && d >= from)) && (!to || (d && d <= to)); })
    .sort((a, b) => (b.e.assignedAt || 0) - (a.e.assignedAt || 0));
}
function hraFilterOptions(all) {
  return {courses:S.courses.filter(c => c.hr).sort((a, b) => a.fullname.localeCompare(b.fullname)).map(c => [c.id, c.fullname]), statuses:Object.entries(HR_STATUS).map(([k, [l]]) => [k, l]),
    bys:[...new Set(all.map(r => r.e.assignedBy).filter(Boolean))].map(id => h.user(id)).filter(Boolean).map(u => [u.id, fullname(u)]), teams:[...new Set(all.map(r => r.u.department).filter(Boolean))].sort().map(t => [t, t])};
}
VIEWS.hranalytics = () => {
  if (!h.hrAccess()) return notFound('HR Analytics are for HRBPs and administrators.');
  const f = ui.hra || (ui.hra = {});
  const all = C.learnerRows(S, h, {hr:true}), hrCourses = S.courses.filter(c => c.hr).sort((a, b) => a.fullname.localeCompare(b.fullname));
  const bys = [...new Set(all.map(r => r.e.assignedBy).filter(Boolean))].map(id => h.user(id)).filter(Boolean);
  const teams = [...new Set(all.map(r => r.u.department).filter(Boolean))].sort();
  const rows = hraRows(all, f);
  const sm = C.summarize(rows), certs = rows.filter(r => hrCert(r)).length;
  const sel = (k, label, opts) => `<select class="sel-sm" data-change="hraFilter" data-k="${k}" aria-label="${label}"><option value="">${label}</option>${opts.map(([v, l]) => `<option value="${esc(v)}" ${f[k] === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  return `${phead([['HR Analytics']], 'HR Analytics').replace('</h1>', ` ${BETA}</h1>`)}
    ${hrTabs('analytics', '<button class="btn" data-act="exportHR">Download Excel (CSV)</button>')}
    <div class="row" style="margin-bottom:14px;gap:8px;flex-wrap:wrap">${sel('course', 'All HR courses', hrCourses.map(c => [c.id, c.fullname]))}${sel('status', 'Any status', Object.entries(HR_STATUS).map(([k, [l]]) => [k, l]))}${sel('by', 'Assigned by anyone', bys.map(u => [u.id, fullname(u)]))}${sel('team', 'All teams', teams.map(t => [t, t]))}${sel('kind', 'All accounts', [['temp', 'Temporary accounts'], ['perm', 'Permanent accounts']])}
      <label class="row small" style="gap:6px">Joined <input type="date" class="sel-sm" data-change="hraFilter" data-k="dojFrom" value="${esc(f.dojFrom || '')}" aria-label="Joined from"> to <input type="date" class="sel-sm" data-change="hraFilter" data-k="dojTo" value="${esc(f.dojTo || '')}" aria-label="Joined to"></label>
      ${Object.values(f).some(Boolean) ? '<button class="btn sm ghost" data-act="hraClear">Clear filters</button>' : ''}</div>
    <div class="stats" style="margin-bottom:16px">${[['Assigned', sm.total], ['Completed', sm.completed], ['Completion rate', fmtPct(sm.completionRate)], ['In progress', sm.inprogress], ['Not started', sm.notstarted], ['Not completed by due date', sm.overdue], ['Certificates issued', certs]].map(([l, v]) => `<div class="stat"><span class="lbl">${l}</span><b class="num">${v}</b></div>`).join('')}</div>
    <div class="card" style="margin-bottom:20px">${distBar(sm).replace('>Overdue <', '>Not completed by due date <')}</div>
    <div class="spread" style="margin-bottom:10px"><h2 style="margin:0">People</h2><input type="search" data-filter="#hralist" placeholder="Search name, email or course" aria-label="Search people" style="max-width:280px"></div>
    <div class="tw"><table><thead><tr><th>Person</th><th>Course</th><th>Status</th><th>Assigned</th><th>Due</th><th>Completed</th><th class="n">Score</th><th>Certificate</th><th>Account</th></tr></thead><tbody id="hralist">
    ${rows.map(r => { const ci = hrCert(r), by = h.user(r.e.assignedBy);
      return `<tr data-s="${esc((fullname(r.u) + ' ' + r.u.email + ' ' + r.c.fullname + ' ' + r.c.shortname).toLowerCase())}"><td><b>${esc(fullname(r.u))}</b><br><span class="muted small">${esc(r.u.email)}${r.u.department ? ` · ${esc(r.u.department)}` : ''}${r.u.doj ? `<br>Joined ${esc(r.u.doj)}` : ''}${r.u.empId ? ` · ${esc(r.u.empId)}` : ''}</span></td>
        <td class="small"><b>${esc(r.c.shortname)}</b><br><span class="muted">${esc(r.c.fullname)}</span></td><td style="white-space:nowrap">${hrChip(r.status)}${r.status !== 'completed' ? `<br><span class="muted small">${r.progress}% done</span>` : ''}</td>
        <td class="small" style="white-space:nowrap">${hrD(r.e.assignedAt)}${by ? `<br><span class="muted">by ${esc(fullname(by))}</span>` : ''}</td><td class="small" style="white-space:nowrap">${hrD(r.due)}</td><td class="small" style="white-space:nowrap">${hrD(r.completedAt)}</td>
        <td class="n">${fmtPct(r.total)}</td><td class="small mono">${ci ? esc(ci.code) : '–'}</td>
        <td class="small" style="white-space:nowrap">${r.u.hrTemp ? `<span class="chip ${r.u.suspended ? '' : 'warn'}">Temporary</span><br><span class="muted">${r.u.suspended ? 'Access ended' : `Until ${hrD(r.u.hrUntil || r.due)}`}</span>` : '<span class="chip">Permanent</span>'}</td></tr>`; }).join('')
      || `<tr><td colspan="9" class="empty">${all.length ? 'Nobody matches these filters.' : 'No HR courses have been assigned yet.'}</td></tr>`}
    </tbody></table></div>`;
};
function hrCert(r) { const ids = new Set(h.courseMods(r.c.id).filter(m => m.type === 'certificate').map(m => m.id)); return S.certIssued.filter(x => x.userId === r.u.id && ids.has(x.cmid) && !x.archived).sort((a, b) => b.time - a.time)[0] || null; }
