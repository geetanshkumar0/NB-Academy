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
  // Finished (4 Dec 2026): learners now handled by keepCourse below.
  moveHRLearners: [],
  setTeams: [   // requested 4 Dec 2026: Google Sheets - Basics learners (by email); teams not on the site yet are added
    {team:'HomeStore', emails:[
      'priya.meti@nobroker.in',
      'masipalli.roshni@nobroker.in',
      'punith.muniyan@nobroker.in',
      'navya.chandrika@nobroker.in',
      'shaik.yasmin1@nobroker.in',
      'upparapalli.mounika@nobroker.in',
      'dharan.akash@nobroker.in',
      'chaithra.n@nobroker.in',
      'shaik.jasmeen@nobroker.in',
      'noor.ayesha@nobroker.in',
      'suhana.nasiruddin@nobroker.in',
      'kella.bhagya@nobroker.in',
      'manisha.sharma@nobroker.in',
      'nikita.nikhare@nobroker.in',
      'heena.urshiya@nobroker.in',
      'akhila.r@nobroker.in',
      'khushmin.gauhar@nobroker.in',
      'ruksana.3@nobroker.in',
      'srinidhi.s@nobroker.in',
      'devaraju.1@nobroker.in',
      'gourang.naik@nobroker.in',
      'shaik.akbar@nobroker.in',
      'necose.abraham@nobroker.in',
      'khwaja.nizamuddin@nobroker.in',
      'raghavendra.g@nobroker.in',
      'siddam.likhith@nobroker.in',
      'prasoon.verma@nobroker.in',
      'danish.ali@nobroker.in',
      'sowmya.cn5@nobroker.in',
      'shivani.raikwar@nobroker.in',
      'sabiur.rahaman@nobroker.in',
      'raziya.shaikh@nobroker.in',
      'kuderu.thousif@nobroker.in',
      'syeda.fatima@nobroker.in',
      'rohan.dey@nobroker.in',
    ]},
    {team:'NRI Sales', emails:[
      'gayathri.nagarajan@nobroker.in',
      'lakkireddy.lakshmi@nobroker.in',
      'mathumitha.a@nobroker.in',
      'bangaru.prasanna@nobroker.in',
      's.bhavitha@nobroker.in',
      'anshuman.kumar@nobroker.in',
      'hareesh.v@nobroker.in',
      'sai.prabhash@nobroker.in',
      'sucharitha.s@nobroker.in',
      'shivam.mittal@nobroker.in',
      'mamatha.a@nobroker.in',
      'kavitha.m@nobroker.in',
      'devarakonda.madhusai@nobroker.in',
      'swarupa.jadhav@nobroker.in',
      'gandhodi.bharath@nobroker.in',
      'deepak.s8@nobroker.in',
      'vishnu.vardhan@nobroker.in',
      'perimidi.sai@nobroker.in',
      'muralikrishna.challa@nobroker.in',
      'arjun.kp@nobroker.in',
      'guru.indreswara@nobroker.in',
      'nagesha.tn@nobroker.in',
      'bayannagaru.meghana@nobroker.in',
    ]},
    {team:'Tenant Sales', emails:[
      'anjali.singh@nobroker.in',
      'ankit.kumar13@nobroker.in',
      'pravin.pandi5@nobroker.in',
      'abdul.fardeen@nobroker.in',
      'n.petrishia.margaret@nobroker.in',
      'vasu.shukla@nobroker.in',
      'poojja.s@nobroker.in',
      'zakir.ashraf@nobroker.in',
      'janani.a@nobroker.in',
      'vannamathi.balasubramaniyam@nobroker.in',
      'riya.chhetri@nobroker.in',
      'eshita.neogi2@nobroker.in',
      'dheeraj.kumar1@nobroker.in',
      'manjunath.l4@nobroker.in',
      'aritra.chaudhury@nobroker.in',
      'imran.laskar@nobroker.in',
      'mahesh.kumar3@nobroker.in',
      'shubham.kumar9@nobroker.in',
      'gunjan.mishra@nobroker.in',
      'karthik.b@nobroker.in',
      'tanu.thakur@nobroker.in',
      'anish.sharma@nobroker.in',
      'shakeela.kk@nobroker.in',
      'rohit.prasad@nobroker.in',
      'p.sunil@nobroker.in',
      'vinay.m@nobroker.in',
      'minal.bhimraj@nobroker.in',
      'akila.a@nobroker.in',
      'shaik.umraah@nobroker.in',
      'saqulain.6@nobroker.in',
    ]},
    {team:'Tenant Servicing', emails:[
      'parimi.vamsikrishna@nobroker.in',
      'pragada.laxmipathi@nobroker.in',
      'sundaravel.g@nobroker.in',
      'noortaj.kazi@nobroker.in',
      'suhel.khan@nobroker.in',
      'naimath.nisha@nobroker.in',
      'radhika.basavaraj@nobroker.in',
      'rishav.raj@nobroker.in',
      'rasool.akbar@nobroker.in',
      'praveen.5@nobroker.in',
      'chandini.r@nobroker.in',
      'imakulin.w@nobroker.in',
      'v.priya@nobroker.in',
      'vignesh.g@nobroker.in',
      'mohan.palempalli@nobroker.in',
      'bhanu.prakash11@nobroker.in',
      'gulafsha.parween@nobroker.in',
      'isharath.jahan@nobroker.in',
      'shibam.roy@nobroker.in',
      'arun.kumar4@nobroker.in',
      'hasya.c@nobroker.in',
      'sowndarya.1@nobroker.in',
      'shobha.v@nobroker.in',
      'aditya.raj2@nobroker.in',
      'sachin.nayak@nobroker.in',
      'kruthika.n@nobroker.in',
      'beerappa.6@nobroker.in',
      'jeevan.a@nobroker.in',
    ]},
    {team:'Field Monetisation', emails:[
      'maruthi.v2@nobroker.in',
      'shankarappa.d@nobroker.in',
      'vinayaka.t@nobroker.in',
      'kumara.c@nobroker.in',
      'mohammed.saad2@nobroker.in',
      'sudarshan.v@nobroker.in',
      'g.vishnu@nobroker.in',
      'manoj.sv@nobroker.in',
      'suhas.vs@nobroker.in',
      'praveen.bidari@nobroker.in',
      'praveen.kn@nobroker.in',
      'veeranna.c@nobroker.in',
      'deena.gopalan@nobroker.in',
      'prasanth.d@nobroker.in',
      'sankara.pandian6@nobroker.in',
      'akshay.helgaonkar@nobroker.in',
      'chintan.dherai@nobroker.in',
      'sachin.khandagle@nobroker.in',
      'vikas.mahadev@nobroker.in',
      'soham.dhende@nobroker.in',
    ]},
    {team:'Commercial sales', emails:[
      'suchana.br@nobroker.in',
      'anjna.muniya@nobroker.in',
      'priya.s@nobroker.in',
      'chaithra.s@nobroker.in',
      'rajendra.m@nobroker.in',
      'aarveti.avinash@nobroker.in',
      'ganesh.bhadurgi@nobroker.in',
      'sanuwar.sk@nobroker.in',
      'sujit.chakraborty@nobroker.in',
      'bikash.kumar7@nobroker.in',
      'premsagar.panchal@nobroker.in',
      'rashmi.ranjita@nobroker.in',
      'prajwal.5@nobroker.in',
      'saba.bisti@nobroker.in',
      'rohit.pawar@nobroker.in',
      's.bhavana@nobroker.in',
      'ahmed.ashraf@nobroker.in',
      'sunil.kumar15@nobroker.in',
    ]},
    {team:'Commercial sales', emails:['roopa.5@nobroker.in']},   // Roopa's correct email, 4 Dec 2026
  ],
  // Once at start-up: certificate design for a course (classic, modern, minimal or glass); same as course Settings › Certificate design.
  certDesign: [
    {course:'Google Sheets - Basics', template:'glass'},   // requested 4 Dec 2026: Glass in #FB3753 and white
    {course:'PoSH Comprehensive V2', template:'elite', text:'In recognition of successfully completing the training on the Prevention of Sexual Harassment (PoSH) at the Workplace, and for the commitment to a safe and respectful workplace for everyone.', name:'PoSH Comprehensive - Employee'},   // 5 Dec 2026: NoBroker navy-and-gold format; certificate shows the name 'PoSH Comprehensive - Employee'
  ],
  // Once at start-up: delete a course for good (backup first). Refused, and noted in the audit log, if it holds learner records.
  deleteCourses: [],   // c491b49e912ae is the course to KEEP (PoSH Comprehensive V2); see keepCourse
  // Once at start-up: keep one copy of a course (by id) and drop the other (by short name): learners who were in the dropped
  // copy (now or in today's backups) are enrolled in the kept one, which becomes a published, visible HR course; the dropped
  // copy's links open the kept one; the dropped copy is deleted (archived if it has learner records); those put back are emailed.
  keepCourse: [
    {keep:'c491b49e912ae', drop:'PoSH Comprehensive - Employee', run:1},   // 4 Dec 2026, 6 pm
  ],
  // Once at start-up: a badge earned by completing the course (found by exact short name, else full name); people who already
  // completed it get it at once. `art` is built-in artwork from public/js/base.js (BADGE_ART).
  addBadge: [
    {course:'PoSH Comprehensive V2', name:'PoSH Certified', art:'posh-certified', description:'Completed the PoSH (Prevention of Sexual Harassment) course.'},   // requested 4 Dec 2026, design A
  ],
  // Once at start-up: make courses published and visible to their learners (full or short name); the audit log says what
  // changed and who still cannot open it and why.
  openCourses: [
    {course:'PoSH Comprehensive V2', run:1},   // 4 Dec 2026, 5:40 pm: learners still could not see it
  ],
  // Once at start-up: correct a person's full name by email.
  setNames: [
    {email:'preetham.kumari@nobroker.in', fullname:'Preetham Kumari'},   // 4 Dec 2026
  ],
  // Once at start-up: mark a learner's course as completed (all activities done; certificate and badges issued as usual);
  // fullScore:true also sets every graded activity (quiz, SCORM…) to 100%.
  markCompleted: [
    {email:'heena.mirza@nobroker.in', course:'PoSH Comprehensive V2'},   // 5 Dec 2026
    {email:'bala.subrahmanyam@nobroker.in', course:'PoSH Comprehensive V2', fullScore:true},   // 5 Dec 2026, every graded activity at 100%
    {email:'tanya.chugh@nobroker.in', course:'PoSH Comprehensive V2', fullScore:true},   // 5 Dec 2026, every graded activity at 100%
  ],
  // Once at start-up: new due date (India time) for every learner of an HR course who has not finished; each gets the
  // 'HR course due date changed' email.
  hrDue: [
    {course:'PoSH Comprehensive V2', due:'2026-12-05T19:00'},   // 5 Dec 2026, 4:43 pm: due today 7 PM IST
    {course:'PoSH Comprehensive V2', due:'2026-12-07T19:00'},   // 5 Dec 2026, 7:14 pm: deadline crossed, extended to 7 Dec 7 PM IST (unfinished learners emailed)
  ],
  // Once at start-up: a reminder with the due date and time to every learner of an HR course who has not finished.
  hrRemind: [
    {course:'PoSH Comprehensive V2', run:1},   // 5 Dec 2026, 5:57 pm: due today 7 PM IST
  ],
  unenrolLearner: [
    'geetansh.kumar@nobroker.in',     // requested 10 Nov 2026
  ],
};
