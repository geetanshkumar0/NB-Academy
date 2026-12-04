/*
 * Site administrator accounts managed by the server configuration.
 *
 * ADMINS: every time the server starts, each address is made a site administrator.
 *  - If no account has this email, one is created with the starting password (Welcome@1, or
 *    NB_DEFAULT_PASSWORD if set), which must be changed at first sign-in. A "set your password"
 *    link is also emailed and printed to the server console.
 *  - If such an account exists but has never been signed in to, it is given the starting password once.
 *  - If an account already has this email, it is given administrator access and reactivated.
 *  These accounts cannot be deleted, suspended or have administrator access removed in the app.
 *  More addresses can be added without editing this file: NB_SITE_ADMINS="a@company.com,b@company.com"
 *
 * REMOVE: accounts (by username or email) that are deleted ONCE, at the next start after they are added here, if they exist
 *  (recorded in S.site.accountsRemoved). An account created again later (for example assigned an HR course) is kept.
 *  Their enrolments, roles and cohort mappings go too; their past posts and grades show as
 *  "Former user", and the deletion is recorded in the audit log. Accounts listed in ADMINS are
 *  never removed. Not applied when the server runs with --demo. Override with NB_REMOVE_ACCOUNTS="user1,user2@company.com" (empty = remove none).
 *
 * UNENROL_LEARNER: accounts (by username or email) removed from every course they are enrolled in AS A LEARNER,
 *  once: the next start-up does it and records it (S.site.learnerUnenrolled), so later enrolments are kept.
 *  Trainer, editing and other roles stay. Progress, attempts and grades are kept (as with "Remove from course").
 *  Each removal is recorded in the audit log. Not applied when the server runs with --demo.
 */
'use strict';
module.exports = {
  admins: [
    'geetansh.kumar@nobroker.in',
  ],
  remove: [
    'admin',                          // the "Admin User" account from the demo data or a first install
    'rohit.chakrabarti@nobroker.in',
    'gaurav.garg@nobroker.in',
  ],
  // Once at start-up: move learners with their progress from a course (e.g. a copy) into another, by full name or short name,
  // after a database backup in data/backups/. Same as course Settings › "Move learners from another course".
  mergeCourses: [
    {from:'CPMS Tenant Search - NHT (new)', into:'CPMS Tenant Search - NHT'},   // requested 21 Nov 2026
  ],
  // Once at start-up: give everyone enrolled as a learner in a course (by full or short name) this due date, end of that day (India time).
  // Same as Participants › Due date for each person: reminders start again and an overdue lock is lifted. Every course of that
  // name that is not archived. Each entry runs once; add `run:2` (3, …) to apply the same date again to everyone enrolled by then.
  setDue: [
    {course:'Google Sheets - Basics', due:'2026-12-17'},             // requested 2 Dec 2026
    {course:'Google Sheets - Basics', due:'2026-12-17', run:2},     // again 2 Dec 2026 evening: everyone enrolled by then
  ],
  // Once at start-up: make a course an HR course (shows under HR Courses), by full or short name; its learners stay with their progress.
  makeHR: [
    'PoSH Comprehensive V2',          // requested 4 Dec 2026 (short name "PoSH Comprehensive - Employee")
  ],
  // Once at start-up: add a "Certificate of completion" (issued automatically on completion) to every course of that name;
  // learners who already completed it get their certificate at once.
  addCertificate: [
    'Google Sheets - Basics',         // requested 4 Dec 2026
  ],
  // Once at start-up: email everyone holding a certificate of that course a short follow-up with the "Add to LinkedIn profile"
  // button (skipped for those whose certificate email already had it).
  linkedinFollowUp: [
    'Google Sheets - Basics',         // requested 4 Dec 2026
  ],
  // Once at start-up: HR learners assigned to the wrong course move to the right one (exact short names), which becomes a
  // published, visible HR course; old links redirect; people moved or assigned the right course since `since` get the new link.
  moveHRLearners: [
    {from:'PoSH Comprehensive - Employee', into:'PoSH Comprehensive V2', since:'2026-12-04'},   // requested 4 Dec 2026
  ],
  unenrolLearner: [
    'geetansh.kumar@nobroker.in',     // requested 10 Nov 2026
  ],
};
