import { createClient } from "npm:@supabase/supabase-js@2";

const URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
  (() => {
    const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
    if (!raw) return "";
    try { return JSON.parse(raw).default || ""; } catch { return ""; }
  })();

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers });
}
function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}
function makePassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$";
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(bytes, (value) => alphabet[value % alphabet.length]).join("");
}
function studentEmail(studentNo: string) {
  const slug = studentNo.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return "dhia-" + slug + "@students.darelhikmah.school";
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });

  try {
    if (!SERVICE_KEY) fail(500, "Student login recovery is not configured.");
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\\s+/i, "");
    if (!token) fail(401, "Sign in to the school portal first.");

    const publicClient = createClient(URL, ANON_KEY, {
      global: { headers: { Authorization: "Bearer " + token } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const auth = await publicClient.auth.getUser(token);
    if (auth.error || !auth.data.user) fail(401, "Your school session has expired. Sign in again.");

    const service = createClient(URL, SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const actor = await service.from("profiles").select("id,role,is_active")
      .eq("id", auth.data.user.id).maybeSingle();
    if (actor.error || !actor.data || actor.data.role !== "admin" || actor.data.is_active !== true) {
      fail(403, "Only an active school administrator can reset student logins.");
    }

    const body = await req.json();
    const studentId = String(body.student_id || "").trim();
    if (!studentId) fail(400, "Choose a student record to reset.");

    const studentResult = await service.from("students")
      .select("id,profile_id,admission_no,first_name,middle_name,last_name,status,deleted_at")
      .eq("id", studentId).is("deleted_at", null).maybeSingle();
    if (studentResult.error) fail(500, "Could not verify the student record.");
    const student = studentResult.data;
    if (!student || student.status !== "active" || !student.profile_id) {
      fail(404, "This active student account could not be found.");
    }

    const profileResult = await service.from("profiles")
      .select("id,email,role,is_active")
      .eq("id", student.profile_id).maybeSingle();
    if (profileResult.error || !profileResult.data) fail(404, "The student's portal profile could not be found.");
    const profile = profileResult.data;
    if (profile.role !== "student" || profile.is_active !== true) {
      fail(409, "This student's portal profile is not active.");
    }

    const loginEmail = studentEmail(student.admission_no);
    const duplicate = await service.from("profiles").select("id")
      .eq("email", loginEmail).neq("id", profile.id).limit(1).maybeSingle();
    if (duplicate.error) fail(500, "Could not verify whether the student login email is available.");
    if (duplicate.data) fail(409, "The login email generated from this admission number is already assigned to another profile. Ask the administrator to resolve the duplicate before resetting.");

    const password = makePassword();
    const previousEmail = profile.email;

    // Keep the profile's contact/login email in step with the canonical student login.
    const profileUpdate = await service.from("profiles")
      .update({ email: loginEmail, updated_at: new Date().toISOString() })
      .eq("id", profile.id).select("id").maybeSingle();
    if (profileUpdate.error || !profileUpdate.data) {
      fail(500, "Could not update the student's profile email.");
    }

    // This privileged operation runs only after the administrator and student are verified.
    const authUpdate = await service.auth.admin.updateUserById(profile.id, {
      email: loginEmail,
      password,
      email_confirm: true,
    });
    if (authUpdate.error) {
      if (previousEmail) {
        await service.from("profiles").update({
          email: previousEmail,
          updated_at: new Date().toISOString(),
        }).eq("id", profile.id);
      }
      fail(409, authUpdate.error.message || "Supabase Auth could not update this student's login.");
    }

    const fullName = [student.first_name, student.middle_name, student.last_name].filter(Boolean).join(" ");
    return reply(200, {
      data: {
        student_id: student.id,
        student_number: student.admission_no,
        full_name: fullName,
        login_email: loginEmail,
        initial_password: password,
      },
    });
  } catch (error) {
    const status = Number((error as any)?.status) || 500;
    return reply(status, { error: (error as Error).message || "Student login reset failed." });
  }
});
