import { createClient } from "npm:@supabase/supabase-js@2";

const CBT_URL = "https://gyrucocuozyhlnzgkzvd.supabase.co";
const SCHOOL_URL = "https://sqqdadbfkvsenyeahlaq.supabase.co";
const SCHOOL_KEY = "sb_publishable_XYEuz4Ur5u1oV6Xl3EAj9A_b2GbB2vG";

function secretKey(): string {
  const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (raw) {
    const values = JSON.parse(raw);
    if (values.default) return values.default;
  }
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  throw new Error("Missing server key");
}
const cbt = createClient(CBT_URL, secretKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type, x-cbt-student-session",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};
function response(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers });
}
function problem(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}
type Actor = { id: string; role: string; school: any; exam_id?: string; session_id?: string };

async function digestSessionToken(token: string) {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(raw)).map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function actor(req: Request): Promise<Actor> {
  const studentToken = req.headers.get("x-cbt-student-session") || "";
  if (studentToken) {
    const tokenHash = await digestSessionToken(studentToken);
    const session = await cbt.from("cbt_student_sessions")
      .select("id,profile_id,school_student_id,exam_id,expires_at")
      .eq("token_hash", tokenHash).is("revoked_at", null)
      .gt("expires_at", new Date().toISOString()).maybeSingle();
    if (session.error || !session.data) problem(401, "Your examination session has expired. Enter your student number and examination PIN again.");

    // A long-lived examination token must not survive a school-side archive or
    // deactivation. Re-check the private CBT directory on every API request.
    const eligibility = await cbt.from("cbt_student_directory")
      .select("school_student_id")
      .eq("school_student_id", session.data.school_student_id)
      .eq("profile_id", session.data.profile_id)
      .eq("student_status", "active")
      .maybeSingle();
    if (eligibility.error) problem(500, "Could not verify your current student access.");
    if (!eligibility.data) {
      await cbt.from("cbt_student_sessions")
        .update({ revoked_at: new Date().toISOString() })
        .eq("id", session.data.id)
        .is("revoked_at", null);
      problem(403, "This student account is no longer active. Contact the school office.");
    }

    return {
      id: session.data.profile_id, role: "student", school: null,
      exam_id: session.data.exam_id, session_id: session.data.id,
    };
  }

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token || token === req.headers.get("Authorization")) problem(401, "Sign in through the school portal first.");
  const school = createClient(SCHOOL_URL, SCHOOL_KEY, {
    global: { headers: { Authorization: "Bearer " + token } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const auth = await school.auth.getUser(token);
  if (auth.error || !auth.data.user) problem(401, "Your school login has expired. Sign in again.");
  const profile = await school.rpc("cbt_actor_context");
  const actorProfile = Array.isArray(profile.data) ? profile.data[0] : null;
  if (profile.error || !actorProfile || actorProfile.id !== auth.data.user.id || actorProfile.is_active !== true) {
    problem(403, "This school account is not active.");
  }
  return { id: auth.data.user.id, role: actorProfile.role, school };
}
function admin(a: Actor) {
  if (a.role !== "admin") problem(403, "Administrator permission is required.");
}
async function roleFor(profileId: string) {
  const r = await cbt.from("cbt_staff_roles").select("staff_role")
    .eq("profile_id", profileId).is("revoked_at", null).maybeSingle();
  if (r.error) problem(500, "Could not verify staff permissions.");
  return r.data?.staff_role || null;
}
async function getExam(id: string) {
  const r = await cbt.from("cbt_exams").select("*").eq("id", id).maybeSingle();
  if (r.error) problem(500, "Could not load the examination.");
  if (!r.data) problem(404, "Examination not found.");
  return r.data;
}

/**
 * Reconcile time-based examination states whenever a portal dashboard,
 * examination list, or PIN sign-in is requested. This keeps expired exams
 * from remaining "open" forever when no administrator is online to close them.
 */
async function synchronizeExamStatuses() {
  const now = new Date().toISOString();

  const opened = await cbt.from("cbt_exams")
    .update({ status: "open", updated_at: now })
    .eq("status", "scheduled")
    .lte("starts_at", now)
    .gt("ends_at", now);
  if (opened.error) problem(500, "Could not refresh scheduled examination statuses.");

  const expired = await cbt.from("cbt_exams")
    .select("id")
    .in("status", ["scheduled", "open"])
    .lt("ends_at", now);
  if (expired.error) problem(500, "Could not check for expired examinations.");

  const examIds = (expired.data || []).map((exam: any) => exam.id).filter(Boolean);
  if (!examIds.length) return { opened: true, closed: 0 };

  const attempts = await cbt.from("cbt_attempts")
    .update({ status: "expired", submitted_at: now })
    .in("exam_id", examIds)
    .eq("status", "in_progress");
  if (attempts.error) problem(500, "Could not expire unfinished examination attempts.");

  const closed = await cbt.from("cbt_exams")
    .update({ status: "closed", updated_at: now })
    .in("id", examIds)
    .in("status", ["scheduled", "open"]);
  if (closed.error) problem(500, "Could not close expired examinations.");

  return { opened: true, closed: examIds.length };
}
async function requireTeacherAssignment(a: Actor, classId: string, subjectId: string, sessionId: string) {
  if (a.role === "admin") return;
  if (a.role !== "staff" || await roleFor(a.id) !== "teacher") problem(403, "Teacher permission is required.");
  if (!classId || !subjectId || !sessionId) {
    problem(403, "A subject-specific teaching assignment is required to manage this examination.");
  }
  const r = await cbt.from("cbt_teacher_assignments").select("id")
    .eq("profile_id", a.id).eq("class_id", classId)
    .eq("subject_id", subjectId).eq("session_id", sessionId).maybeSingle();
  if (r.error || !r.data) problem(403, "You are not assigned to this subject and class for the selected academic session.");

  const schoolAssignment = await a.school.from("teaching_assignments")
    .select("id,staff:staff!inner(profile_id,status)")
    .eq("class_id", classId).eq("subject_id", subjectId).eq("session_id", sessionId)
    .eq("staff.profile_id", a.id).eq("staff.status", "active").limit(1).maybeSingle();
  if (schoolAssignment.error || !schoolAssignment.data) {
    problem(403, "Your current school subject assignment does not allow this examination action.");
  }
}
async function requireTeacher(a: Actor, exam: any) {
  await requireTeacherAssignment(a, exam.class_id, exam.subject_id, exam.session_id);
}
async function logEvent(actorId: string, event: string, examId: string | null = null,
  targetId: string | null = null, metadata: Record<string, unknown> = {}) {
  const r = await cbt.from("cbt_audit_events").insert({
    actor_profile_id: actorId, event_type: event, exam_id: examId,
    target_profile_id: targetId, metadata,
  });
  if (r.error) console.error("Audit event failed:", r.error.message);
}
async function paged(factory: (from: number, to: number) => PromiseLike<any>) {
  const rows: any[] = [];
  for (let offset = 0; offset < 10000; offset += 500) {
    const r = await factory(offset, offset + 499);
    if (r.error) problem(500, "Could not read school records for CBT.");
    rows.push(...(r.data || []));
    if ((r.data || []).length < 500) return rows;
  }
  problem(413, "Student directory is too large for a single sync.");
}

async function dashboard(a: Actor) {
  admin(a);
  await synchronizeExamStatuses();
  const [classes, subjects, sessions, staff, exams] = await Promise.all([
    a.school.from("classes").select("id,name,level,arm").order("name"),
    a.school.from("subjects").select("id,name,code").eq("is_active", true).order("name"),
    a.school.from("academic_sessions").select("id,name,is_current").order("start_date", { ascending: false }),
    a.school.from("staff").select("profile_id,staff_no,full_name,job_title,status").eq("status", "active").order("full_name"),
    cbt.from("cbt_exams").select("id,title,class_id,subject_id,session_id,starts_at,ends_at,duration_minutes,status")
      .order("starts_at", { ascending: false }).limit(100),
  ]);
  for (const r of [classes, subjects, sessions, staff, exams]) if (r.error) problem(500, "Could not load CBT administration data.");
  return { classes: classes.data || [], subjects: subjects.data || [], sessions: sessions.data || [],
    staff: staff.data || [], exams: exams.data || [] };
}

async function syncStudents(a: Actor) {
  admin(a);
  const [students, enrolments] = await Promise.all([
    paged((from, to) => a.school.from("students").select("id,profile_id,admission_no,first_name,middle_name,last_name,status,deleted_at")
      .order("id").range(from, to)),
    paged((from, to) => a.school.from("enrolments").select("student_id,class_id,session_id,status")
      .order("student_id").range(from, to)),
  ]);
  const profileIds = [...new Set(students.map((s: any) => s.profile_id).filter(Boolean))];
  const profiles: any[] = [];
  for (let i = 0; i < profileIds.length; i += 500) {
    const r = await a.school.from("profiles").select("id,is_active").in("id", profileIds.slice(i, i + 500));
    if (r.error) problem(500, "Could not verify student account status.");
    profiles.push(...(r.data || []));
  }
  const activeProfiles = new Set(profiles.filter((p) => p.is_active).map((p) => p.id));
  const byId = new Map(students.map((s: any) => [s.id, s]));
  const records = enrolments.flatMap((e: any) => {
    const s: any = byId.get(e.student_id);
    if (!s?.profile_id) return [];
    const isActive = s.status === "active" && !s.deleted_at && e.status === "active" && activeProfiles.has(s.profile_id);
    return [{
      school_student_id: s.id, profile_id: s.profile_id, admission_no: s.admission_no,
      first_name: s.first_name, middle_name: s.middle_name, last_name: s.last_name, class_id: e.class_id,
      session_id: e.session_id, student_status: isActive ? "active" : "inactive",
      synced_at: new Date().toISOString(),
    }];
  });
  for (let i = 0; i < records.length; i += 500) {
    const r = await cbt.from("cbt_student_directory").upsert(records.slice(i, i + 500),
      { onConflict: "school_student_id,class_id,session_id" });
    if (r.error) problem(500, "Could not update the private CBT student directory.");
  }
  await logEvent(a.id, "student_directory_synced", null, null, { records: records.length });
  return { synced: records.length };
}

async function syncClassStudents(a: Actor, b: any) {
  const classId = String(b.class_id || "");
  const sessionId = String(b.session_id || "");
  if (!classId || !sessionId) problem(400, "A class and academic session are required.");
  if (a.role !== "admin") {
    if (a.role !== "staff") problem(403, "Teacher permission is required.");
    const assignment = await a.school.from("teaching_assignments")
      .select("id,staff:staff!inner(profile_id,status)")
      .eq("class_id", classId).eq("session_id", sessionId)
      .eq("staff.profile_id", a.id).eq("staff.status", "active")
      .limit(1).maybeSingle();
    if (assignment.error || !assignment.data) {
      problem(403, "You are not assigned to this class for the selected academic session.");
    }
  }

  const enrolments = await a.school.from("enrolments")
    .select("student_id,class_id,session_id,status,students!inner(id,profile_id,admission_no,first_name,middle_name,last_name,status,deleted_at)")
    .eq("class_id", classId).eq("session_id", sessionId);
  if (enrolments.error) problem(500, "Could not read the enrolled students for CBT.");

  const records = (enrolments.data || []).map((row: any) => {
    const student = row.students;
    const active = row.status === "active" && student.status === "active" && !student.deleted_at && !!student.profile_id;
    return {
      school_student_id: student.id, profile_id: student.profile_id,
      admission_no: student.admission_no, first_name: student.first_name,
      middle_name: student.middle_name, last_name: student.last_name,
      class_id: row.class_id, session_id: row.session_id,
      student_status: active ? "active" : "inactive", synced_at: new Date().toISOString(),
    };
  }).filter((row: any) => !!row.profile_id);

  for (let i = 0; i < records.length; i += 500) {
    const saved = await cbt.from("cbt_student_directory").upsert(records.slice(i, i + 500),
      { onConflict: "school_student_id,class_id,session_id" });
    if (saved.error) problem(500, "Could not update the CBT student directory.");
  }
  await logEvent(a.id, "class_student_directory_synced", null, null,
    { class_id: classId, session_id: sessionId, records: records.length });
  return { synced: records.length };
}

async function syncTeacherAssignments(a: Actor, b: any) {
  admin(a);
  const sessionId = String(b.session_id || "");
  if (!sessionId) problem(400, "A current academic session is required.");
  const source = await a.school.from("teaching_assignments")
    .select("staff_id,class_id,subject_id,session_id,is_class_teacher,staff:staff!inner(profile_id,status)")
    .eq("session_id", sessionId).eq("staff.status", "active");
  if (source.error) problem(500, "Could not read school teaching assignments.");

  const assignments = (source.data || []).filter((row: any) => row.staff?.profile_id);
  const profileIds = [...new Set(assignments.map((row: any) => row.staff.profile_id))];
  if (profileIds.length) {
    const profiles = await a.school.rpc("cbt_admin_teacher_profiles", { p_profile_ids: profileIds });
    if (profiles.error) problem(500, "Could not verify teacher accounts.");
    const active = new Set((profiles.data || []).filter((p: any) => p.role === "staff" && p.is_active).map((p: any) => p.id));
    const valid = assignments.filter((row: any) => active.has(row.staff.profile_id));
    const teacherIds = [...new Set(valid.map((row: any) => row.staff.profile_id))];

    for (const profileId of teacherIds) {
      const role = await cbt.from("cbt_staff_roles").upsert({
        profile_id: profileId, staff_role: "teacher", granted_by: a.id, revoked_at: null,
      }, { onConflict: "profile_id" });
      if (role.error) problem(500, "Could not enable teacher access in CBT.");
    }

    const records = valid.map((row: any) => ({
      profile_id: row.staff.profile_id, class_id: row.class_id, subject_id: row.subject_id,
      session_id: row.session_id, assigned_by: a.id,
    }));
    for (let i = 0; i < records.length; i += 500) {
      const saved = await cbt.from("cbt_teacher_assignments").upsert(records.slice(i, i + 500),
        { onConflict: "profile_id,class_id,subject_id,session_id" });
      if (saved.error) problem(500, "Could not sync teacher class and subject assignments to CBT.");
    }

    const existing = await cbt.from("cbt_teacher_assignments").select("id,profile_id,class_id,subject_id")
      .eq("session_id", sessionId);
    if (existing.error) problem(500, "Could not verify existing CBT teacher assignments.");
    const keys = new Set(records.map((row: any) => [row.profile_id,row.class_id,row.subject_id].join(":")));
    const staleIds = (existing.data || []).filter((row: any) =>
      !keys.has([row.profile_id,row.class_id,row.subject_id].join(":"))).map((row: any) => row.id);
    for (let i = 0; i < staleIds.length; i += 500) {
      const removed = await cbt.from("cbt_teacher_assignments").delete().in("id", staleIds.slice(i, i + 500));
      if (removed.error) problem(500, "Could not remove outdated CBT teacher assignments.");
    }
    await logEvent(a.id, "teacher_assignments_synced", null, null, { session_id: sessionId, assignments: records.length });
    return { synced: records.length, teachers: teacherIds.length };
  }

  const existing = await cbt.from("cbt_teacher_assignments").select("id").eq("session_id", sessionId);
  if (existing.error) problem(500, "Could not verify existing CBT teacher assignments.");
  const ids = (existing.data || []).map((row: any) => row.id);
  for (let i = 0; i < ids.length; i += 500) {
    const removed = await cbt.from("cbt_teacher_assignments").delete().in("id", ids.slice(i, i + 500));
    if (removed.error) problem(500, "Could not remove outdated CBT teacher assignments.");
  }
  await logEvent(a.id, "teacher_assignments_synced", null, null, { session_id: sessionId, assignments: 0 });
  return { synced: 0, teachers: 0 };
}

async function createExam(a: Actor, b: any) {
  if (a.role === "admin") admin(a);
  const title = String(b.title || "").trim();
  const classId = String(b.class_id || "");
  const subjectId = String(b.subject_id || "");
  const sessionId = String(b.session_id || "");
  const start = new Date(b.starts_at);
  const end = new Date(b.ends_at);
  const duration = Number(b.duration_minutes);
  if (title.length < 3 || title.length > 180) problem(400, "Enter a title between 3 and 180 characters.");
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) problem(400, "Choose valid examination start and end times.");
  if (!Number.isInteger(duration) || duration < 1 || duration > 300) problem(400, "Duration must be 1 to 300 minutes.");
  if (start.getTime() <= Date.now() || end.getTime() <= Date.now()) problem(400, "Choose a future examination start and end time.");
  const [cl, sub, session] = await Promise.all([
    a.school.from("classes").select("id").eq("id", classId).maybeSingle(),
    a.school.from("subjects").select("id").eq("id", subjectId).eq("is_active", true).maybeSingle(),
    a.school.from("academic_sessions").select("id").eq("id", sessionId).maybeSingle(),
  ]);
  if (cl.error || sub.error || session.error) problem(500, "Could not validate the selected school records.");
  if (!cl.data || !sub.data || !session.data) problem(400, "Select a valid class, subject and academic session.");
  await requireTeacherAssignment(a, classId, subjectId, sessionId);
  const r = await cbt.from("cbt_exams").insert({
    title, instructions: String(b.instructions || "").slice(0, 5000),
    class_id: classId, subject_id: subjectId, session_id: sessionId,
    starts_at: start.toISOString(), ends_at: end.toISOString(),
    duration_minutes: duration, created_by: a.id,
  }).select("id,title,class_id,subject_id,session_id,status,starts_at,ends_at,duration_minutes").single();
  if (r.error) problem(500, "Could not create the examination.");
  await logEvent(a.id, "exam_created", r.data.id);
  return r.data;
}

async function scheduleExam(a: Actor, b: any) {
  const exam = await getExam(String(b.exam_id || ""));
  await requireTeacher(a, exam);
  if (exam.status !== "draft") problem(409, "Only a draft examination can be scheduled.");
  const [count,] = await Promise.all([
    cbt.from("cbt_questions").select("id", { count: "exact", head: true }).eq("exam_id", exam.id),
  ]);
  if (count.error) problem(500, "Could not verify examination questions.");
  if (!count.count) problem(400, "Add at least one question before scheduling.");
  if (new Date(exam.starts_at) <= new Date() || new Date(exam.ends_at) <= new Date()) problem(400, "The examination must be scheduled for the future.");
  const r = await cbt.from("cbt_exams").update({
    status: "scheduled", scheduled_by: a.id, scheduled_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("id", exam.id).select("id,title,status,starts_at,ends_at").single();
  if (r.error) problem(500, "Could not schedule the examination.");
  await logEvent(a.id, "exam_scheduled", exam.id);
  return r.data;
}

async function assignStaff(a: Actor, b: any) {
  admin(a);
  const id = String(b.profile_id || "");
  const role = b.staff_role;
  if (!id || !["teacher", "invigilator"].includes(role)) problem(400, "Choose an active school staff member and a CBT role.");
  const [p, s] = await Promise.all([
    a.school.from("profiles").select("id,role,is_active").eq("id", id).maybeSingle(),
    a.school.from("staff").select("id,status").eq("profile_id", id).maybeSingle(),
  ]);
  if (p.error || s.error) problem(500, "Could not verify the staff account.");
  if (!p.data || p.data.role !== "staff" || !p.data.is_active || !s.data || s.data.status !== "active") {
    problem(400, "That is not an active school staff account.");
  }
  if (role === "teacher") {
    const link = await a.school.from("teaching_assignments").select("id").eq("staff_id", s.data.id)
      .eq("class_id", b.class_id).eq("subject_id", b.subject_id).eq("session_id", b.session_id).maybeSingle();
    if (link.error) problem(500, "Could not verify the teacher's class assignment.");
    if (!link.data) problem(400, "This teacher is not assigned to that class and subject in the school records.");
    const grant = await cbt.from("cbt_staff_roles").upsert({
      profile_id: id, staff_role: "teacher", granted_by: a.id, revoked_at: null,
    }, { onConflict: "profile_id" });
    if (grant.error) problem(500, "Could not grant teacher access.");
    const assign = await cbt.from("cbt_teacher_assignments").upsert({
      profile_id: id, class_id: b.class_id, subject_id: b.subject_id,
      session_id: b.session_id, assigned_by: a.id,
    }, { onConflict: "profile_id,class_id,subject_id,session_id" });
    if (assign.error) problem(500, "Could not save the teaching assignment.");
  } else {
    const exam = await getExam(String(b.exam_id || ""));
    const grant = await cbt.from("cbt_staff_roles").upsert({
      profile_id: id, staff_role: "invigilator", granted_by: a.id, revoked_at: null,
    }, { onConflict: "profile_id" });
    if (grant.error) problem(500, "Could not grant invigilator access.");
    const assign = await cbt.from("cbt_invigilator_assignments").upsert({
      exam_id: exam.id, profile_id: id, assigned_by: a.id,
    }, { onConflict: "exam_id,profile_id" });
    if (assign.error) problem(500, "Could not assign the invigilator to the examination.");
  }
  await logEvent(a.id, "staff_assigned", b.exam_id || null, id, { role });
  return { assigned: true, profile_id: id, role };
}

async function saveQuestion(a: Actor, b: any) {
  const exam = await getExam(String(b.exam_id || ""));
  await requireTeacher(a, exam);
  if (exam.status !== "draft") problem(409, "Questions can only be edited while the examination is a draft.");
  const type = b.question_type;
  const prompt = String(b.prompt || "").trim();
  const marks = Number(b.marks);
  const position = Number(b.position);
  if (!["mcq", "true_false", "short_answer"].includes(type)) problem(400, "Choose a supported question type.");
  if (!prompt || prompt.length > 5000 || !Number.isInteger(position) || position < 1 ||
      !Number.isFinite(marks) || marks <= 0 || marks > 100) problem(400, "Check the question text, position and marks.");
  let options = Array.isArray(b.options) ? b.options : [];
  if (type === "mcq") {
    if (options.length < 2 || options.length > 8 ||
        options.some((o: any) => typeof o.label !== "string" || typeof o.value !== "string") ||
        !options.some((o: any) => o.value === b.answer_key)) problem(400, "MCQs need 2–8 labelled options and one valid correct option.");
  } else if (type === "true_false") {
    options = [{ label: "True", value: "true" }, { label: "False", value: "false" }];
    if (!["true", "false", true, false].includes(b.answer_key)) problem(400, "Choose True or False as the answer.");
  } else options = [];
  const payload = {
    exam_id: exam.id, position, question_type: type, prompt, options,
    answer_key: type === "short_answer" ? (b.answer_key || {}) : String(b.answer_key), marks,
  };
  const r = b.question_id
    ? await cbt.from("cbt_questions").update(payload).eq("id", b.question_id).eq("exam_id", exam.id)
      .select("id,position,question_type,prompt,options,answer_key,marks").single()
    : await cbt.from("cbt_questions").insert(payload)
      .select("id,position,question_type,prompt,options,marks").single();
  if (r.error) problem(500, "Could not save the question. Check that its position is unique.");
  await logEvent(a.id, "question_saved", exam.id, null, { question_id: r.data.id });
  return r.data;
}


async function listQuestions(a: Actor, b: any) {
  const exam = await getExam(String(b.exam_id || ""));
  await requireTeacher(a, exam);
  const r = await cbt.from("cbt_questions")
    .select("id,position,question_type,prompt,options,answer_key,marks")
    .eq("exam_id", exam.id).order("position");
  if (r.error) problem(500, "Could not load examination questions.");
  return { questions: r.data || [] };
}

async function staffDashboard(a: Actor) {
  if (a.role !== "staff") problem(403, "School staff sign-in is required.");
  await synchronizeExamStatuses();
  const staffRole = await roleFor(a.id);
  if (!staffRole) problem(403, "The administrator has not assigned a CBT staff role to your account.");
  if (staffRole === "teacher") {
    const assignmentResult = await cbt.from("cbt_teacher_assignments")
      .select("class_id,subject_id,session_id").eq("profile_id", a.id);
    if (assignmentResult.error) problem(500, "Could not load your teaching assignments.");
    const rows = (assignmentResult.data || []).filter((row: any) =>
      !!row.class_id && !!row.subject_id && !!row.session_id);
    const uniqueRows = Array.from(new Map(rows.map((row: any) =>
      [[row.class_id, row.subject_id, row.session_id].join(":"), row])).values());
    if (!uniqueRows.length) return { staff_role: staffRole, assignments: [], exams: [] };

    const classIds = [...new Set(uniqueRows.map((row: any) => row.class_id))];
    const subjectIds = [...new Set(uniqueRows.map((row: any) => row.subject_id))];
    const sessionIds = [...new Set(uniqueRows.map((row: any) => row.session_id))];
    const [classes, subjects, sessions, exams] = await Promise.all([
      a.school.from("classes").select("id,name,level,arm").in("id", classIds),
      a.school.from("subjects").select("id,name,code").in("id", subjectIds),
      a.school.from("academic_sessions").select("id,name,is_current").in("id", sessionIds),
      cbt.from("cbt_exams").select("id,title,class_id,subject_id,session_id,starts_at,ends_at,duration_minutes,status")
        .in("class_id", classIds).in("subject_id", subjectIds).in("session_id", sessionIds)
        .order("starts_at", { ascending: false }),
    ]);
    for (const result of [classes, subjects, sessions, exams]) {
      if (result.error) problem(500, "Could not load your CBT assignments and examinations.");
    }
    const classMap = new Map((classes.data || []).map((item: any) => [item.id, item]));
    const subjectMap = new Map((subjects.data || []).map((item: any) => [item.id, item]));
    const sessionMap = new Map((sessions.data || []).map((item: any) => [item.id, item]));
    const assignmentOptions = uniqueRows.map((row: any) => {
      const classRow: any = classMap.get(row.class_id);
      const subjectRow: any = subjectMap.get(row.subject_id);
      const sessionRow: any = sessionMap.get(row.session_id);
      return {
        class_id: row.class_id, subject_id: row.subject_id, session_id: row.session_id,
        class_name: classRow?.name || "Assigned class",
        subject_name: subjectRow?.name || "Assigned subject",
        session_name: sessionRow?.name || "Academic session",
        label: [subjectRow?.name, classRow?.name, sessionRow?.name].filter(Boolean).join(" · "),
      };
    });
    const allowed = (exams.data || []).filter((exam: any) =>
      uniqueRows.some((row: any) => row.class_id === exam.class_id &&
        row.subject_id === exam.subject_id && row.session_id === exam.session_id));
    return { staff_role: staffRole, assignments: assignmentOptions, exams: allowed };
  }
  const assignments = await cbt.from("cbt_invigilator_assignments")
    .select("exam_id").eq("profile_id", a.id);
  if (assignments.error) problem(500, "Could not load your invigilation assignments.");
  const ids = [...new Set((assignments.data || []).map((x: any) => x.exam_id))];
  if (!ids.length) return { staff_role: staffRole, assignments: [], exams: [] };
  const exams = await cbt.from("cbt_exams")
    .select("id,title,class_id,subject_id,session_id,starts_at,ends_at,duration_minutes,status")
    .in("id", ids).order("starts_at", { ascending: false });
  if (exams.error) problem(500, "Could not load your examinations.");
  return { staff_role: staffRole, assignments: [], exams: exams.data || [] };
}
function randomPin() {
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  return String(10000000 + (values[0] % 90000000));
}
async function digestPin(examId: string, pin: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secretKey()),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const raw = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(examId + ":" + pin));
  return Array.from(new Uint8Array(raw)).map((x) => x.toString(16).padStart(2, "0")).join("");
}
function safeEqual(x: string, y: string) {
  if (x.length !== y.length) return false;
  let n = 0;
  for (let i = 0; i < x.length; i++) n |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return n === 0;
}
async function generatePin(a: Actor, b: any) {
  const exam = await getExam(String(b.exam_id || ""));
  await requireTeacher(a, exam);
  if (!["scheduled", "open"].includes(exam.status)) problem(409, "Schedule the examination before generating its PIN.");
  const pin = randomPin();
  const now = new Date().toISOString();
  const sessions = await cbt.from("cbt_student_sessions").update({ revoked_at: now })
    .eq("exam_id", exam.id).is("revoked_at", null);
  if (sessions.error) problem(500, "Could not refresh existing student examination sessions.");
  const old = await cbt.from("cbt_exam_pins").update({ revoked_at: now })
    .eq("exam_id", exam.id).is("revoked_at", null);
  if (old.error) problem(500, "Could not rotate the previous PIN.");
  const saved = await cbt.from("cbt_exam_pins").insert({
    exam_id: exam.id, pin_hash: await digestPin(exam.id, pin),
    created_by: a.id, expires_at: exam.ends_at,
  });
  if (saved.error) problem(500, "Could not generate the examination PIN.");
  await logEvent(a.id, "exam_pin_generated", exam.id);
  return { pin, expires_at: exam.ends_at, note: "Share this examination PIN with the assigned invigilator. Students use their student number and this PIN on the separate CBT portal. The PIN expires at the scheduled end time." };
}

async function verifyStudent(a: Actor, b: any) {
  if (a.role !== "staff" || await roleFor(a.id) !== "invigilator") problem(403, "Invigilator permission is required.");
  const exam = await getExam(String(b.exam_id || ""));
  const assignment = await cbt.from("cbt_invigilator_assignments").select("id")
    .eq("exam_id", exam.id).eq("profile_id", a.id).maybeSingle();
  if (assignment.error || !assignment.data) problem(403, "You are not assigned to this examination.");
  const now = Date.now();
  if (!["scheduled", "open"].includes(exam.status) ||
      now < new Date(exam.starts_at).getTime() || now > new Date(exam.ends_at).getTime()) {
    problem(409, "Student PIN authorization is available only during the examination window.");
  }
  const recent = await cbt.from("cbt_pin_attempts").select("id")
    .eq("exam_id", exam.id).eq("invigilator_profile_id", a.id).eq("success", false)
    .gte("attempted_at", new Date(now - 600000).toISOString());
  if (recent.error) problem(500, "Could not check PIN attempt limits.");
  if ((recent.data || []).length >= 5) problem(429, "Too many failed attempts. Contact the administrator.");

  const admission = String(b.admission_no || "").trim();
  const student = await cbt.from("cbt_student_directory")
    .select("school_student_id,profile_id,admission_no,first_name,middle_name,last_name")
    .eq("admission_no", admission).eq("class_id", exam.class_id)
    .eq("session_id", exam.session_id).eq("student_status", "active").maybeSingle();
  if (student.error) problem(500, "Could not search the private student directory.");
  if (!student.data?.profile_id) problem(404, "No active student with that admission number was found in this class.");

  const pinRow = await cbt.from("cbt_exam_pins").select("pin_hash,expires_at")
    .eq("exam_id", exam.id).is("revoked_at", null).maybeSingle();
  if (pinRow.error) problem(500, "Could not verify the examination PIN.");
  let valid = false;
  if (pinRow.data && new Date(pinRow.data.expires_at).getTime() > now && /^\d{8}$/.test(String(b.pin || ""))) {
    valid = safeEqual(await digestPin(exam.id, String(b.pin)), pinRow.data.pin_hash);
  }
  await cbt.from("cbt_pin_attempts").insert({ exam_id: exam.id, invigilator_profile_id: a.id, success: valid });
  if (!valid) problem(401, "The PIN is incorrect or expired.");

  const authorized = await cbt.from("cbt_exam_authorizations").upsert({
    exam_id: exam.id, school_student_id: student.data.school_student_id,
    student_profile_id: student.data.profile_id, invigilator_profile_id: a.id,
    authorization_method: "invigilator",
  }, { onConflict: "exam_id,student_profile_id" });
  if (authorized.error) problem(500, "PIN accepted, but student authorization could not be saved.");
  await logEvent(a.id, "student_authorized", exam.id, student.data.profile_id,
    { admission_no: student.data.admission_no });
  return { authorized: true, student: {
    name: [student.data.first_name, student.data.middle_name, student.data.last_name].filter(Boolean).join(" "), admission_no: student.data.admission_no,
  } };
}

async function studentVerifyPin(a: Actor, b: any) {
  if (a.role !== "student") problem(403, "Student sign-in is required.");
  const exam = await getExam(String(b.exam_id || ""));
  if (a.exam_id && a.exam_id !== exam.id) problem(403, "This session is not authorized for that examination.");
  const now = Date.now();
  if (!["scheduled", "open"].includes(exam.status) ||
      now < new Date(exam.starts_at).getTime() || now > new Date(exam.ends_at).getTime()) {
    problem(409, "This examination is not currently open.");
  }

  const student = await cbt.from("cbt_student_directory")
    .select("school_student_id,profile_id,admission_no,first_name,middle_name,last_name")
    .eq("profile_id", a.id).eq("class_id", exam.class_id)
    .eq("session_id", exam.session_id).eq("student_status", "active").maybeSingle();
  if (student.error) problem(500, "Could not verify your student record.");
  if (!student.data?.profile_id) problem(403, "You are not enrolled in this examination class.");

  const recent = await cbt.from("cbt_pin_attempts").select("id")
    .eq("exam_id", exam.id).eq("student_profile_id", a.id).eq("success", false)
    .gte("attempted_at", new Date(now - 600000).toISOString());
  if (recent.error) problem(500, "Could not check examination PIN attempt limits.");
  if ((recent.data || []).length >= 5) problem(429, "Too many incorrect PIN attempts. Contact your teacher.");

  const pinRow = await cbt.from("cbt_exam_pins").select("pin_hash,expires_at")
    .eq("exam_id", exam.id).is("revoked_at", null).maybeSingle();
  if (pinRow.error) problem(500, "Could not verify the examination PIN.");
  let valid = false;
  if (pinRow.data && new Date(pinRow.data.expires_at).getTime() > now &&
      /^\d{8}$/.test(String(b.pin || ""))) {
    valid = safeEqual(await digestPin(exam.id, String(b.pin)), pinRow.data.pin_hash);
  }

  const attempt = await cbt.from("cbt_pin_attempts").insert({
    exam_id: exam.id, student_profile_id: a.id, success: valid,
  });
  if (attempt.error) problem(500, "Could not record the PIN verification attempt.");
  if (!valid) problem(401, "The examination PIN is incorrect or has expired.");

  const authorized = await cbt.from("cbt_exam_authorizations").upsert({
    exam_id: exam.id,
    school_student_id: student.data.school_student_id,
    student_profile_id: a.id,
    invigilator_profile_id: null,
    authorization_method: "student_pin",
  }, { onConflict: "exam_id,student_profile_id" });
  if (authorized.error) problem(500, "PIN accepted, but examination access could not be saved.");

  await logEvent(a.id, "student_authorized_by_pin", exam.id, a.id, {
    admission_no: student.data.admission_no,
  });
  return {
    authorized: true,
    admission_no: student.data.admission_no,
    student_name: [student.data.first_name, student.data.middle_name, student.data.last_name]
      .filter(Boolean).join(" "),
  };
}


async function studentPinLogin(b: any) {
  const admission = String(b.admission_no || "").trim().toUpperCase();
  const pin = String(b.pin || "").trim();
  if (!admission || admission.length > 40 || !/^\d{8}$/.test(pin)) {
    problem(400, "Enter your student number and the 8-digit examination PIN.");
  }

  await synchronizeExamStatuses();
  const directory = await cbt.from("cbt_student_directory")
    .select("school_student_id,profile_id,admission_no,first_name,middle_name,last_name,class_id,session_id")
    .eq("admission_no", admission).eq("student_status", "active");
  if (directory.error) problem(500, "Could not verify the student number.");
  if (!(directory.data || []).length) problem(404, "Student number not found or not active.");

  const now = Date.now();
  let eligibleExams = 0;
  let rateLimited = false;

  for (const student of directory.data || []) {
    if (!student.profile_id) continue;
    const exams = await cbt.from("cbt_exams")
      .select("id,title,class_id,subject_id,session_id,starts_at,ends_at,duration_minutes,status")
      .eq("class_id", student.class_id).eq("session_id", student.session_id)
      .in("status", ["scheduled", "open"]);
    if (exams.error) problem(500, "Could not load the student's examination schedule.");

    for (const exam of exams.data || []) {
      if (now < new Date(exam.starts_at).getTime() || now > new Date(exam.ends_at).getTime()) continue;
      eligibleExams += 1;

      const recent = await cbt.from("cbt_pin_attempts").select("id")
        .eq("exam_id", exam.id).eq("student_profile_id", student.profile_id).eq("success", false)
        .gte("attempted_at", new Date(now - 600000).toISOString());
      if (recent.error) problem(500, "Could not check examination PIN attempt limits.");
      if ((recent.data || []).length >= 5) {
        rateLimited = true;
        continue;
      }

      const pinRow = await cbt.from("cbt_exam_pins").select("pin_hash,expires_at")
        .eq("exam_id", exam.id).is("revoked_at", null).maybeSingle();
      if (pinRow.error) problem(500, "Could not verify the examination PIN.");
      const valid = !!pinRow.data &&
        new Date(pinRow.data.expires_at).getTime() > now &&
        safeEqual(await digestPin(exam.id, pin), pinRow.data.pin_hash);

      const attemptLog = await cbt.from("cbt_pin_attempts").insert({
        exam_id: exam.id, student_profile_id: student.profile_id, success: valid,
      });
      if (attemptLog.error) problem(500, "Could not record the PIN verification attempt.");
      if (!valid) continue;

      const authorized = await cbt.from("cbt_exam_authorizations").upsert({
        exam_id: exam.id, school_student_id: student.school_student_id,
        student_profile_id: student.profile_id, invigilator_profile_id: null,
        authorization_method: "student_pin",
      }, { onConflict: "exam_id,student_profile_id" });
      if (authorized.error) problem(500, "PIN accepted, but examination access could not be saved.");

      const revokedSessions = await cbt.from("cbt_student_sessions")
        .update({ revoked_at: new Date(now).toISOString() })
        .eq("profile_id", student.profile_id).eq("exam_id", exam.id).is("revoked_at", null);
      if (revokedSessions.error) problem(500, "Could not refresh the previous examination session.");

      const sessionToken = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
      const tokenHash = await digestSessionToken(sessionToken);
      const expiresAt = new Date(new Date(exam.ends_at).getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
      const session = await cbt.from("cbt_student_sessions").insert({
        token_hash: tokenHash, profile_id: student.profile_id,
        school_student_id: student.school_student_id, exam_id: exam.id,
        expires_at: expiresAt,
      });
      if (session.error) problem(500, "PIN accepted, but a secure examination session could not be created.");

      await logEvent(student.profile_id, "student_pin_login", exam.id, student.profile_id, {
        admission_no: admission,
      });
      return {
        session_token: sessionToken,
        expires_at: expiresAt,
        student: {
          admission_no: admission,
          full_name: [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" "),
        },
        exam: { id: exam.id, title: exam.title, starts_at: exam.starts_at, ends_at: exam.ends_at },
      };
    }
  }

  if (!eligibleExams) problem(409, "There is no examination open for this student number right now.");
  if (rateLimited) problem(429, "Too many incorrect PIN attempts. Contact your teacher or the school office.");
  problem(401, "The examination PIN is incorrect or has expired.");
}

async function endStudentSession(a: Actor) {
  if (a.role !== "student" || !a.session_id) problem(403, "A valid examination session is required.");
  const result = await cbt.from("cbt_student_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", a.session_id).is("revoked_at", null);
  if (result.error) problem(500, "Could not end the examination session.");
  return { signed_out: true };
}

async function studentExams(a: Actor) {
  if (a.role !== "student") problem(403, "Student sign-in is required.");
  await synchronizeExamStatuses();
  const directory = await cbt.from("cbt_student_directory")
    .select("school_student_id,profile_id,admission_no,first_name,middle_name,last_name,class_id,session_id")
    .eq("profile_id", a.id).eq("student_status", "active");
  if (directory.error) problem(500, "Could not load your examination eligibility.");
  const examsById = new Map<string, any>();
  for (const pair of directory.data || []) {
    const result = await cbt.from("cbt_exams")
      .select("id,title,instructions,class_id,subject_id,session_id,starts_at,ends_at,duration_minutes,status")
      .eq("class_id", pair.class_id).eq("session_id", pair.session_id)
      .in("status", ["scheduled", "open", "closed", "released"])
      .order("starts_at", { ascending: false });
    if (result.error) problem(500, "Could not load available examinations.");
    for (const exam of result.data || []) examsById.set(exam.id, exam);
  }
  if (a.exam_id) {
    for (const id of Array.from(examsById.keys())) {
      if (id !== a.exam_id) examsById.delete(id);
    }
    if (!examsById.has(a.exam_id)) problem(403, "This session is not valid for the selected examination.");
  }
  const [attempts, authorizations] = await Promise.all([
    cbt.from("cbt_attempts")
      .select("exam_id,status,score,max_score,requires_manual_review,submitted_at")
      .eq("student_profile_id", a.id),
    cbt.from("cbt_exam_authorizations").select("exam_id").eq("student_profile_id", a.id),
  ]);
  if (attempts.error || authorizations.error) problem(500, "Could not load your examination history and access status.");
  const authorizedExamIds = new Set((authorizations.data || []).map((row: any) => row.exam_id));
  const examMap = examsById;
  const visibleAttempts = (attempts.data || []).filter((item: any) =>
    !a.exam_id || item.exam_id === a.exam_id);
  const attemptRows = visibleAttempts.map((item: any) => {
    const exam = examMap.get(item.exam_id);
    const released = exam?.status === "released";
    return {
      exam_id: item.exam_id,
      status: item.status,
      score: released ? item.score : null,
      max_score: released ? item.max_score : null,
      requires_manual_review: item.requires_manual_review,
      submitted_at: item.submitted_at,
      results_released: released,
    };
  });
  const studentRecord = (directory.data || []).find((row: any) =>
    !a.exam_id || (examMap.get(a.exam_id) &&
      row.class_id === examMap.get(a.exam_id).class_id &&
      row.session_id === examMap.get(a.exam_id).session_id));
  return {
    student: studentRecord ? {
      admission_no: studentRecord.admission_no,
      full_name: [studentRecord.first_name, studentRecord.middle_name, studentRecord.last_name].filter(Boolean).join(" "),
    } : null,
    exams: Array.from(examMap.values()).map((exam: any) => Object.assign({}, exam, {
      authorized: authorizedExamIds.has(exam.id),
    })).sort((x: any, y: any) =>
      new Date(x.starts_at).getTime() - new Date(y.starts_at).getTime()),
    attempts: attemptRows,
  };
}
async function startAttempt(a: Actor, b: any) {
  if (a.role !== "student") problem(403, "Student sign-in is required.");
  const exam = await getExam(String(b.exam_id || ""));
  if (a.exam_id && a.exam_id !== exam.id) problem(403, "This session is not authorized for that examination.");
  const now = Date.now();
  if (!["scheduled", "open"].includes(exam.status) ||
      now < new Date(exam.starts_at).getTime() || now > new Date(exam.ends_at).getTime()) {
    problem(409, "This examination is not currently open.");
  }
  const student = await cbt.from("cbt_student_directory").select("school_student_id")
    .eq("profile_id", a.id).eq("class_id", exam.class_id)
    .eq("session_id", exam.session_id).eq("student_status", "active").maybeSingle();
  if (student.error || !student.data) problem(403, "You are not enrolled in this examination class.");
  const auth = await cbt.from("cbt_exam_authorizations").select("id")
    .eq("exam_id", exam.id).eq("student_profile_id", a.id).maybeSingle();
  if (auth.error || !auth.data) problem(403, "Enter the examination PIN to authorize access to this examination.");

  let attempt = await cbt.from("cbt_attempts").select("id,status,expires_at,started_at,answers")
    .eq("exam_id", exam.id).eq("student_profile_id", a.id).maybeSingle();
  if (attempt.error) problem(500, "Could not check your existing attempt.");
  if (attempt.data && attempt.data.status !== "in_progress") problem(409, "An attempt has already been completed or expired.");
  if (!attempt.data) {
    const expires = new Date(Math.min(now + exam.duration_minutes * 60000, new Date(exam.ends_at).getTime())).toISOString();
    attempt = await cbt.from("cbt_attempts").insert({
      exam_id: exam.id, school_student_id: student.data.school_student_id,
      student_profile_id: a.id, expires_at: expires,
    }).select("id,status,expires_at,started_at,answers").single();
    if (attempt.error) problem(500, "Could not start your examination.");
  }
  if (exam.status === "scheduled") {
    await cbt.from("cbt_exams").update({ status: "open", updated_at: new Date().toISOString() })
      .eq("id", exam.id).eq("status", "scheduled");
  }
  const questions = await cbt.from("cbt_questions")
    .select("id,position,question_type,prompt,options,marks").eq("exam_id", exam.id).order("position");
  if (questions.error) problem(500, "Could not load the questions.");
  return { attempt: attempt.data, exam: { id: exam.id, title: exam.title,
    instructions: exam.instructions, duration_minutes: exam.duration_minutes },
    questions: questions.data || [] };
}

async function saveAnswers(a: Actor, b: any) {
  if (a.role !== "student") problem(403, "Student sign-in is required.");
  const r = await cbt.from("cbt_attempts").select("*").eq("id", String(b.attempt_id || ""))
    .eq("student_profile_id", a.id).maybeSingle();
  if (r.error || !r.data) problem(404, "Examination attempt not found.");
  const attempt = r.data;
  if (a.exam_id && a.exam_id !== attempt.exam_id) problem(403, "This session is not authorized for that examination.");
  if (attempt.status !== "in_progress") problem(409, "This attempt is no longer editable.");
  if (Date.now() > new Date(attempt.expires_at).getTime()) problem(409, "The examination time has ended.");
  const input = b.answers;
  if (!input || typeof input !== "object" || Array.isArray(input) || JSON.stringify(input).length > 50000) {
    problem(400, "Answers are not in a valid format.");
  }
  const questions = await cbt.from("cbt_questions").select("id").eq("exam_id", attempt.exam_id);
  if (questions.error) problem(500, "Could not validate answer references.");
  const allowed = new Set((questions.data || []).map((q: any) => q.id));
  for (const [id, answer] of Object.entries(input)) {
    if (!allowed.has(id)) problem(400, "An answer refers to a question outside this examination.");
    if (!(typeof answer === "string" && answer.length <= 3000) && typeof answer !== "boolean") {
      problem(400, "One answer has an unsupported format.");
    }
  }
  const merged = { ...(attempt.answers || {}), ...input };
  const saved = await cbt.from("cbt_attempts").update({ answers: merged })
    .eq("id", attempt.id).eq("status", "in_progress");
  if (saved.error) problem(500, "Could not save your answers.");
  return { saved: true };
}

function normalized(value: unknown) {
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value ?? "").trim().toLowerCase();
}
async function submitAttempt(a: Actor, b: any) {
  if (a.role !== "student") problem(403, "Student sign-in is required.");
  const r = await cbt.from("cbt_attempts").select("*").eq("id", String(b.attempt_id || ""))
    .eq("student_profile_id", a.id).maybeSingle();
  if (r.error || !r.data) problem(404, "Examination attempt not found.");
  const attempt = r.data;
  if (a.exam_id && a.exam_id !== attempt.exam_id) problem(403, "This session is not authorized for that examination.");
  if (attempt.status === "submitted") return {
    submitted: true,
    requires_manual_review: attempt.requires_manual_review,
    results_released: false,
  };
  if (attempt.status !== "in_progress") problem(409, "This attempt is no longer available.");
  const questions = await cbt.from("cbt_questions").select("id,question_type,answer_key,marks")
    .eq("exam_id", attempt.exam_id);
  if (questions.error) problem(500, "Could not mark the examination.");
  let objectiveScore = 0;
  let max = 0;
  let review = false;
  for (const q of questions.data || []) {
    max += Number(q.marks);
    if (q.question_type === "short_answer") review = true;
    else if (normalized((attempt.answers || {})[q.id]) === normalized(q.answer_key)) {
      objectiveScore += Number(q.marks);
    }
  }
  const update = await cbt.from("cbt_attempts").update({
    status: "submitted",
    score: objectiveScore,
    objective_score: objectiveScore,
    manual_score: 0,
    max_score: max,
    requires_manual_review: review,
    submitted_at: new Date().toISOString(),
  }).eq("id", attempt.id).eq("status", "in_progress");
  if (update.error) problem(500, "Could not submit the examination.");
  await logEvent(a.id, "attempt_submitted", attempt.exam_id);
  return { submitted: true, requires_manual_review: review, results_released: false };
}
async function closeExam(a: Actor, b: any) {
  const exam = await getExam(String(b.exam_id || ""));
  await requireTeacher(a, exam);
  if (exam.status !== "open" && exam.status !== "scheduled") {
    problem(409, "Only an open or scheduled examination can be closed.");
  }
  if (Date.now() < new Date(exam.ends_at).getTime()) {
    problem(409, "The scheduled end time has not been reached.");
  }
  const now = new Date().toISOString();
  const expired = await cbt.from("cbt_attempts").update({
    status: "expired", submitted_at: now,
  }).eq("exam_id", exam.id).eq("status", "in_progress");
  if (expired.error) problem(500, "Could not expire unfinished attempts.");
  const updated = await cbt.from("cbt_exams").update({
    status: "closed", updated_at: now,
  }).eq("id", exam.id).select("id,title,status").single();
  if (updated.error) problem(500, "Could not close the examination.");
  await logEvent(a.id, "exam_closed", exam.id);
  return updated.data;
}

async function releaseResults(a: Actor, b: any) {
  admin(a);
  const exam = await getExam(String(b.exam_id || ""));
  if (exam.status !== "closed" && exam.status !== "released") {
    problem(409, "Close the examination before releasing results.");
  }
  const pending = await cbt.from("cbt_attempts").select("id", { count: "exact", head: true })
    .eq("exam_id", exam.id).eq("status", "submitted").eq("requires_manual_review", true);
  if (pending.error) problem(500, "Could not verify manual marking status.");
  if ((pending.count || 0) > 0) problem(409, "Some submitted answers still require teacher marking.");
  const reports = await cbt.from("cbt_audit_events").select("id")
    .eq("exam_id", exam.id).eq("event_type", "teacher_review_submitted").limit(1);
  if (reports.error) problem(500, "Could not verify the teacher review report.");
  if (!(reports.data || []).length) problem(409, "A teacher must submit the review report before results can be released.");
  const updated = await cbt.from("cbt_exams").update({
    status: "released", updated_at: new Date().toISOString(),
  }).eq("id", exam.id).select("id,title,status").single();
  if (updated.error) problem(500, "Could not release examination results.");
  await logEvent(a.id, "results_released", exam.id);
  return updated.data;
}

async function manualReviews(a: Actor, b: any) {
  const exam = await getExam(String(b.exam_id || ""));
  await requireTeacher(a, exam);
  const questions = await cbt.from("cbt_questions")
    .select("id,position,prompt,marks").eq("exam_id", exam.id)
    .eq("question_type", "short_answer").order("position");
  if (questions.error) problem(500, "Could not load written questions.");
  const attempts = await cbt.from("cbt_attempts")
    .select("id,school_student_id,student_profile_id,answers,status")
    .eq("exam_id", exam.id).eq("status", "submitted").eq("requires_manual_review", true);
  if (attempts.error) problem(500, "Could not load responses awaiting marking.");
  const studentIds = [...new Set((attempts.data || []).map((x: any) => x.school_student_id))];
  const directory = studentIds.length
    ? await cbt.from("cbt_student_directory")
        .select("school_student_id,admission_no,first_name,middle_name,last_name")
        .in("school_student_id", studentIds)
    : { data: [], error: null };
  if (directory.error) problem(500, "Could not load student details.");
  const studentMap = new Map((directory.data || []).map((x: any) => [x.school_student_id, x]));
  const grades = await cbt.from("cbt_manual_grades")
    .select("attempt_id,question_id,score,feedback")
    .in("attempt_id", (attempts.data || []).map((x: any) => x.id));
  if (grades.error) problem(500, "Could not load saved marks.");
  const gradeMap = new Map((grades.data || []).map((x: any) => [x.attempt_id + ":" + x.question_id, x]));
  return {
    questions: questions.data || [],
    responses: (attempts.data || []).map((attempt: any) => {
      const student: any = studentMap.get(attempt.school_student_id);
      return {
        attempt_id: attempt.id,
        student_name: student ? [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" ") : "Student",
        admission_no: student?.admission_no || "",
        answers: (questions.data || []).map((question: any) => {
          const grade: any = gradeMap.get(attempt.id + ":" + question.id);
          return {
            question_id: question.id,
            prompt: question.prompt,
            marks: question.marks,
            answer: String((attempt.answers || {})[question.id] || ""),
            score: grade?.score ?? "",
            feedback: grade?.feedback ?? "",
          };
        }),
      };
    }),
  };
}

async function gradeResponse(a: Actor, b: any) {
  if (a.role !== "staff" || await roleFor(a.id) !== "teacher") {
    problem(403, "Teacher permission is required.");
  }
  const attemptId = String(b.attempt_id || "");
  const questionId = String(b.question_id || "");
  const attempt = await cbt.from("cbt_attempts").select("*").eq("id", attemptId).maybeSingle();
  if (attempt.error || !attempt.data || attempt.data.status !== "submitted") {
    problem(404, "Submitted examination response not found.");
  }
  const exam = await getExam(attempt.data.exam_id);
  await requireTeacher(a, exam);
  if (exam.status === "released") problem(409, "Results have already been released; marking is locked.");
  const question = await cbt.from("cbt_questions")
    .select("id,question_type,marks").eq("id", questionId).eq("exam_id", exam.id).maybeSingle();
  if (question.error || !question.data || question.data.question_type !== "short_answer") {
    problem(400, "This is not a written-response question for the selected examination.");
  }
  const score = Number(b.score);
  if (!Number.isFinite(score) || score < 0 || score > Number(question.data.marks)) {
    problem(400, "The mark must be between zero and the question's maximum marks.");
  }
  const saved = await cbt.from("cbt_manual_grades").upsert({
    attempt_id: attemptId,
    question_id: questionId,
    graded_by: a.id,
    score,
    feedback: String(b.feedback || "").slice(0, 1000),
    graded_at: new Date().toISOString(),
  }, { onConflict: "attempt_id,question_id" });
  if (saved.error) problem(500, "Could not save the written-response mark.");

  const allShort = await cbt.from("cbt_questions").select("id")
    .eq("exam_id", exam.id).eq("question_type", "short_answer");
  const marks = await cbt.from("cbt_manual_grades").select("question_id,score")
    .eq("attempt_id", attemptId);
  if (allShort.error || marks.error) problem(500, "Could not verify marking completion.");
  const markedIds = new Set((marks.data || []).map((x: any) => x.question_id));
  const complete = (allShort.data || []).every((q: any) => markedIds.has(q.id));
  const manualScore = (marks.data || []).reduce((sum: number, x: any) => sum + Number(x.score), 0);
  const objectiveScore = Number(attempt.data.objective_score ?? attempt.data.score ?? 0);
  const updated = await cbt.from("cbt_attempts").update({
    manual_score: manualScore,
    score: objectiveScore + manualScore,
    requires_manual_review: !complete,
  }).eq("id", attemptId);
  if (updated.error) problem(500, "Could not update the attempt's overall score.");
  await logEvent(a.id, "written_response_graded", exam.id, attempt.data.student_profile_id,
    { attempt_id: attemptId, question_id: questionId, score, complete });
  return { saved: true, complete, manual_score: manualScore };
}


async function examReview(a: Actor, b: any) {
  if (a.role !== "staff" || await roleFor(a.id) !== "teacher") problem(403, "Teacher permission is required.");
  const exam = await getExam(String(b.exam_id || ""));
  await requireTeacher(a, exam);
  const attempts = await cbt.from("cbt_attempts")
    .select("school_student_id,status,score,max_score,objective_score,manual_score,requires_manual_review,submitted_at")
    .eq("exam_id", exam.id).in("status", ["submitted", "expired"])
    .order("submitted_at", { ascending: false });
  if (attempts.error) problem(500, "Could not load marked examination attempts.");
  const ids = [...new Set((attempts.data || []).map((x: any) => x.school_student_id))];
  const directory = ids.length ? await cbt.from("cbt_student_directory")
    .select("school_student_id,admission_no,first_name,last_name").in("school_student_id", ids)
    : { data: [], error: null };
  if (directory.error) problem(500, "Could not load student details for the review.");
  const names = new Map((directory.data || []).map((x: any) => [x.school_student_id, x]));
  return { results: (attempts.data || []).map((attempt: any) => {
    const student: any = names.get(attempt.school_student_id);
    return Object.assign({}, attempt, {
      student_name: student ? student.first_name + " " + student.last_name : "Student",
      admission_no: student?.admission_no || "",
    });
  }) };
}

async function submitReviewReport(a: Actor, b: any) {
  if (a.role !== "staff" || await roleFor(a.id) !== "teacher") problem(403, "Teacher permission is required.");
  const exam = await getExam(String(b.exam_id || ""));
  await requireTeacher(a, exam);
  if (exam.status !== "closed") problem(409, "The examination must be closed before submitting the review report.");
  const pending = await cbt.from("cbt_attempts").select("id", { count: "exact", head: true })
    .eq("exam_id", exam.id).eq("status", "submitted").eq("requires_manual_review", true);
  if (pending.error) problem(500, "Could not verify written-answer marking.");
  if ((pending.count || 0) > 0) problem(409, "Complete all written-answer marking before submitting the review report.");
  const submitted = await cbt.from("cbt_attempts").select("id", { count: "exact", head: true })
    .eq("exam_id", exam.id).in("status", ["submitted", "expired"]);
  if (submitted.error) problem(500, "Could not count examination attempts.");
  const saved = await cbt.from("cbt_audit_events").insert({
    actor_profile_id: a.id, event_type: "teacher_review_submitted", exam_id: exam.id,
    metadata: { attempts_reviewed: submitted.count || 0, note: String(b.note || "").trim().slice(0, 1500) },
  }).select("created_at").single();
  if (saved.error) problem(500, "Could not submit the teacher review report.");
  return { submitted: true, submitted_at: saved.data.created_at };
}

async function reviewReports(a: Actor, b: any) {
  admin(a);
  const exam = await getExam(String(b.exam_id || ""));
  const r = await cbt.from("cbt_audit_events").select("actor_profile_id,created_at,metadata")
    .eq("exam_id", exam.id).eq("event_type", "teacher_review_submitted")
    .order("created_at", { ascending: false });
  if (r.error) problem(500, "Could not load teacher review reports.");
  return { reports: r.data || [] };
}

async function results(a: Actor, b: any) {
  admin(a);
  const exam = await getExam(String(b.exam_id || ""));
  const r = await cbt.from("cbt_attempts")
    .select("school_student_id,student_profile_id,status,score,max_score,requires_manual_review,started_at,submitted_at")
    .eq("exam_id", exam.id).order("submitted_at", { ascending: false });
  if (r.error) problem(500, "Could not load examination results.");
  const ids = [...new Set((r.data || []).map((x: any) => x.school_student_id))];
  const directory = ids.length
    ? await cbt.from("cbt_student_directory")
        .select("school_student_id,admission_no,first_name,last_name")
        .in("school_student_id", ids)
    : { data: [], error: null };
  if (directory.error) problem(500, "Could not load student names for the results.");
  const students = new Map((directory.data || []).map((x: any) => [x.school_student_id, x]));
  return {
    results: (r.data || []).map((attempt: any) => {
      const student: any = students.get(attempt.school_student_id);
      return Object.assign({}, attempt, {
        student_name: student ? student.first_name + " " + student.last_name : "Student",
        admission_no: student ? student.admission_no : "",
      });
    }),
    exam_status: exam.status,
  };
}

async function releasedPortalResults(a: Actor) {
  if (a.role !== "student" && a.role !== "parent") {
    problem(403, "Student or parent sign-in is required.");
  }

  let studentIds: string[] = [];
  if (a.role === "student") {
    const student = await a.school.from("students").select("id")
      .eq("profile_id", a.id).eq("status", "active").is("deleted_at", null).maybeSingle();
    if (student.error || !student.data) problem(403, "Your active student record could not be verified.");
    studentIds = [student.data.id];
  } else {
    const parent = await a.school.from("parents").select("id")
      .eq("profile_id", a.id).eq("status", "active").maybeSingle();
    if (parent.error || !parent.data) problem(403, "Your active parent record could not be verified.");
    const links = await a.school.from("parent_students").select("student_id")
      .eq("parent_id", parent.data.id);
    if (links.error) problem(500, "Could not verify your linked children.");
    studentIds = [...new Set((links.data || []).map((row: any) => row.student_id).filter(Boolean))];
  }
  if (!studentIds.length) return { results: [] };

  const directory = await cbt.from("cbt_student_directory")
    .select("school_student_id,profile_id,first_name,middle_name,last_name,class_id,session_id")
    .in("school_student_id", studentIds).eq("student_status", "active");
  if (directory.error) problem(500, "Could not load the linked student examination records.");
  const profiles = [...new Set((directory.data || []).map((row: any) => row.profile_id).filter(Boolean))];
  if (!profiles.length) return { results: [] };

  const exams = await cbt.from("cbt_exams")
    .select("id,title,class_id,subject_id,session_id,status,updated_at")
    .eq("status", "released").order("updated_at", { ascending: false });
  if (exams.error) problem(500, "Could not load released examinations.");
  const eligibleExams = (exams.data || []).filter((exam: any) =>
    (directory.data || []).some((student: any) =>
      student.class_id === exam.class_id && student.session_id === exam.session_id));
  const examMap = new Map(eligibleExams.map((exam: any) => [exam.id, exam]));
  if (!examMap.size) return { results: [] };

  const attempts = await cbt.from("cbt_attempts")
    .select("exam_id,school_student_id,student_profile_id,status,score,max_score,submitted_at,requires_manual_review")
    .in("student_profile_id", profiles).eq("status", "submitted")
    .eq("requires_manual_review", false).order("submitted_at", { ascending: false });
  if (attempts.error) problem(500, "Could not load released student scores.");

  const visible = (attempts.data || []).filter((attempt: any) => examMap.has(attempt.exam_id));
  const subjectIds = [...new Set(visible.map((attempt: any) => examMap.get(attempt.exam_id).subject_id).filter(Boolean))];
  const sessionIds = [...new Set(visible.map((attempt: any) => examMap.get(attempt.exam_id).session_id).filter(Boolean))];
  const [subjects, sessions] = await Promise.all([
    subjectIds.length ? a.school.from("subjects").select("id,name").in("id", subjectIds) : Promise.resolve({ data: [], error: null }),
    sessionIds.length ? a.school.from("academic_sessions").select("id,name").in("id", sessionIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (subjects.error || sessions.error) problem(500, "Could not load examination subject and session names.");
  const subjectMap = new Map((subjects.data || []).map((row: any) => [row.id, row.name]));
  const sessionMap = new Map((sessions.data || []).map((row: any) => [row.id, row.name]));
  const studentMap = new Map((directory.data || []).map((row: any) => [row.school_student_id, row]));

  return {
    results: visible.map((attempt: any) => {
      const exam: any = examMap.get(attempt.exam_id);
      const student: any = studentMap.get(attempt.school_student_id);
      return {
        exam_id: attempt.exam_id,
        exam_title: exam.title,
        student_name: student ? [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" ") : "Student",
        subject_name: subjectMap.get(exam.subject_id) || "Subject",
        session_name: sessionMap.get(exam.session_id) || "Academic session",
        score: attempt.score,
        max_score: attempt.max_score,
        submitted_at: attempt.submitted_at,
        released_at: exam.updated_at,
      };
    }),
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return response(405, { error: "Use POST." });
  try {
    const body = await req.json();
    if (String(body.action || "") === "student.pin_login") {
      const data = await studentPinLogin(body);
      return response(200, { data });
    }
    const a = await actor(req);
    let data: unknown;
    switch (String(body.action || "")) {
      case "admin.dashboard": data = await dashboard(a); break;
      case "admin.sync_students": data = await syncStudents(a); break;
      case "staff.sync_class_students": data = await syncClassStudents(a, body); break;
      case "admin.sync_teacher_assignments": data = await syncTeacherAssignments(a, body); break;
      case "admin.create_exam": data = await createExam(a, body); break;
      case "staff.create_exam": data = await createExam(a, body); break;
      case "admin.schedule_exam": data = await scheduleExam(a, body); break;
      case "staff.schedule_exam": data = await scheduleExam(a, body); break;
      case "admin.close_exam": data = await closeExam(a, body); break;
      case "staff.close_exam": data = await closeExam(a, body); break;
      case "admin.release_results": data = await releaseResults(a, body); break;
      case "admin.assign_staff": data = await assignStaff(a, body); break;
      case "admin.save_question": data = await saveQuestion(a, body); break;
      case "staff.save_question": data = await saveQuestion(a, body); break;
      case "admin.questions": data = await listQuestions(a, body); break;
      case "staff.questions": data = await listQuestions(a, body); break;
      case "staff.dashboard": data = await staffDashboard(a); break;
      case "staff.manual_reviews": data = await manualReviews(a, body); break;
      case "staff.grade_response": data = await gradeResponse(a, body); break;
      case "staff.exam_review": data = await examReview(a, body); break;
      case "staff.submit_review_report": data = await submitReviewReport(a, body); break;
      case "admin.review_reports": data = await reviewReports(a, body); break;
      case "staff.generate_pin": data = await generatePin(a, body); break;
      case "admin.results": data = await results(a, body); break;
      case "invigilator.verify_student": data = await verifyStudent(a, body); break;
      case "student.verify_pin": data = await studentVerifyPin(a, body); break;
      case "student.end_session": data = await endStudentSession(a); break;
      case "student.list_exams": data = await studentExams(a); break;
      case "student.released_results":
      case "parent.released_results": data = await releasedPortalResults(a); break;
      case "student.start_attempt": data = await startAttempt(a, body); break;
      case "student.save_answers": data = await saveAnswers(a, body); break;
      case "student.submit_attempt": data = await submitAttempt(a, body); break;
      default: problem(400, "Unknown CBT action.");
    }
    return response(200, { data });
  } catch (error) {
    const status = Number((error as any)?.status) || 500;
    if (status >= 500) console.error("CBT API error:", error);
    return response(status, { error: status >= 500 ? "The CBT service could not complete this request." : (error as Error).message });
  }
});
