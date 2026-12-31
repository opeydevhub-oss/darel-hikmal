# Darel Hikmah Portal — audit and repair log

**Audit date:** 31 December 2026  
**Repository:** `opeydevhub-oss/darel-hikmal`

## Completed repairs

### Test data and school records
- Archived the three test student records instead of deleting them.
- Disabled the archived student test logins and the separate test parent login.
- Changed the current genuine pupil's admission number to `DHIA/2026/001`; the next generated number is `DHIA/2026/002`.
- Updated the CBT student directory to match the official admission number and marked the archived test pupil inactive.
- Reversed the test payment of **₦50,000** and archived its associated fee record. It no longer counts as a recorded payment, active invoice, fee total or student balance. The payment reversal remains in the financial audit trail; the accounting record was not hard-deleted.

### Portal and server-side code
- Removed the duplicate protected-session check on dashboard startup.
- Replaced the free-text administrator-promotion field with a dropdown of verified active student/staff accounts. This prevents staff numbers such as `00125` being sent where Supabase expects a profile UUID.
- Excluded archived pupils from parent approval, parent dashboard child lists, fee selection and active fee totals.
- Added server-side checks preventing parents from being approved or linked to archived pupils.
- Restricted admin promotion to active student or staff records.
- Improved admin settings error handling so account lookup and preference-save failures are visible.
- Replaced silent CBT result fallbacks with an explicit service notice while keeping the rest of the student or parent dashboard available.
- Kept reversed payments out of payment history and active balances.
- Tightened parent and staff row-level security helper functions to require active linked profiles; parent access also checks that the pupil is not archived.
- Optimized row-level security policy expressions to evaluate `auth.uid()` once per statement instead of once per row.

### CBT and examinations
- Deployed CBT API version 24 with automatic exam-state synchronization. Scheduled exams open when their start time arrives; open or scheduled exams close after their end time; only unfinished attempts are marked expired.
- CBT student-session tokens are checked against the current active student directory on every API request. Tokens for archived pupils are revoked and rejected. Three outstanding CBT sessions belonging to the archived test pupil were revoked.
- Closed the already-expired open/scheduled exams and preserved submitted attempts, scores and released results.
- Deployed parent-management function version 3 so new parent links cannot be created for inactive or archived pupils, while old links can still be removed.
- Backed up the deployed CBT API under `supabase-cbt/functions/cbt-api/index.ts`.

## Verification performed

- All 14 JavaScript files pass syntax compilation.
- Inline JavaScript on the portal pages passes syntax compilation.
- Checked 16 site pages and 423 local asset references; no missing local references were found.
- Compared CBT action names used by the admin, staff and shared portal scripts with the deployed CBT API; no missing actions were found.
- The recent CBT Edge Function log window showed no failed HTTP requests.
- Live database checks confirm one active pupil, three archived test pupil records, no active fee records, no recorded payments and one reversed test payment.
- Migration files were saved to the repository for the approval, parent/staff RLS and RLS query-plan changes.

## Remaining checks and known advisories

- A real browser sign-in and click-through test was not performed in this audit. The account credentials were not used to impersonate a user. Test the published admin, staff, parent and student flows in the browser before school-wide use.
- The custom domain could not be fetched by the external page checker during this audit. Confirm GitHub Pages/custom-domain publishing has picked up the latest commits.
- Supabase still reports **Leaked Password Protection Disabled**. This is a project-level Auth setting and could not be changed through the available project-management connection.
- Supabase reports multiple permissive policies on some tables because administrator access and role-specific access policies overlap. These were left intact rather than risk changing school access rules. Review and consolidate them only with a full policy-by-policy access test.
- Several SECURITY DEFINER helper functions are intentionally executable by authenticated users for RLS checks and controlled portal actions. Their admin, profile, parent and staff checks were reviewed; do not revoke them blindly.

## Important data-handling note

Financial payment records are append-only for auditability. Reversing a test payment removes it from the recorded-payment total and active balance calculations, while retaining the reversal entry for traceability.

### Student account lifecycle additions — 31 December 2026
- Added a student-facing **Account & password** section. Students can change their password after signing in by confirming their current password and entering a new one. The school admission number and login email are not changed by password changes.
- The admin pupil list now offers **Reset password**. It reuses the existing student account; it does not create another account. The server verifies an active administrator and an active, non-archived student before issuing a new password. It aligns any legacy login-email mismatch with the student's permanent admission number.
- The admission number is now read-only in the standard pupil edit form because it is the student's permanent login identifier.
- Added **Archive student** in the pupil edit dialog. Archiving disables the student's portal profile and Auth sign-in, ends active class enrolments, and synchronizes the CBT directory. It uses the existing soft-archive pattern with deleted_at; academic, attendance, examination, fee, payment and parent-link history is retained rather than hard-deleted.
- Deployed student-login-reset version 4 and student-archive version 1, both with JWT verification enabled and administrator checks in the function.
- JavaScript syntax checks passed for portal.js, portal-data.js and the new student-settings.js module. Actual student password change, admin reset and pupil archive still require a real authenticated browser test before the school relies on them.
- The pupil DHIA/2026/001 still has the legacy Auth email ending 003. The next admin password reset for this pupil will align the email to the permanent admission number 001 and issue a fresh password. A direct SQL email edit was rejected by Supabase because the Auth email column is generated; no database email values were changed by that failed attempt.


### Staff account lifecycle — 31 December 2026
- Added **Remove staff access** to the administrator's staff-record editor. The action is confirmed before it runs and removes the staff member from the active staff list after a successful refresh.
- Deployed the admin-only `staff-archive` Edge Function (version 1, JWT verification enabled). It verifies the caller is an active administrator, prevents an administrator from removing their own account, disables the linked staff profile, bans Auth sign-in, and marks the staff row inactive. It never hard-deletes the staff or profile record.
- Historical teaching assignments, attendance, results, lesson plans, lesson notes, assignments and other staff-linked records remain intact. Current admin class/teacher views filter out inactive staff, and CBT teacher-assignment synchronization removes inactive staff from the current-session CBT assignment directory.
- The legacy `PortalData.deleteStaff` helper now routes to the soft-archive workflow instead of issuing a destructive database delete.
- Staff records were not removed as part of deploying this feature. Existing staff accounts remain unchanged until an administrator deliberately confirms removal in the portal.
- JavaScript syntax checks and deployment-state checks passed. The authenticated end-to-end click test remains pending; test with an authorised admin account before relying on this workflow.
