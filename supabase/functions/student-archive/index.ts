import { createClient } from "npm:@supabase/supabase-js@2";

const URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
  (() => {
    const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
    if (!raw) return "";
    try { return JSON.parse(raw).default || ""; } catch { return ""; }
  })();

const CBT_URL = "https://gyrucocuozyhlnzgkzvd.supabase.co/functions/v1/cbt-api";
const CBT_KEY = "sb_publishable_tIWx7KNFDaAUEw2xQnJ3cQ_zwTPQ4eT";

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

async function syncCbt(token: string): Promise<string | null> {
  try {
    const response = await fetch(CBT_URL, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        apikey: CBT_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "admin.sync_students" }),
    });
    const body = await response.json();
    if (!response.ok) return body.error || "CBT student access could not be synchronized.";
    return null;
  } catch {
    return "CBT student access could not be synchronized. Retry the archive action to refresh the CBT directory.";
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });

  try {
    if (!SERVICE_KEY) fail(500, "Student archive is not configured.");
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
      fail(403, "Only an active school administrator can archive student records.");
    }

    const body = await req.json();
    const studentId = String(body.student_id || "").trim();
    if (!studentId) fail(400, "Choose a student record to archive.");

    const studentResult = await service.from("students")
      .select("id,profile_id,admission_no,first_name,middle_name,last_name,status,deleted_at")
      .eq("id", studentId).maybeSingle();
    if (studentResult.error) fail(500, "Could not verify the student record.");
    const student = studentResult.data;
    if (!student || !student.profile_id) fail(404, "The student record could not be found.");

    const profileResult = await service.from("profiles")
      .select("id,role,is_active,disabled_at")
      .eq("id", student.profile_id).maybeSingle();
    if (profileResult.error || !profileResult.data || profileResult.data.role !== "student") {
      fail(409, "This record is not linked to a student login profile.");
    }
    const profile = profileResult.data;

    if (!student.deleted_at) {
      if (!profile.is_active) fail(409, "This student's login is already disabled. Review the account before archiving.");

      const now = new Date().toISOString();
      const enrolmentsResult = await service.from("enrolments")
        .select("id").eq("student_id", student.id).eq("status", "active");
      if (enrolmentsResult.error) fail(500, "Could not verify the student's active class enrolments.");
      const activeEnrolmentIds = (enrolmentsResult.data || []).map((row: any) => row.id);

      const studentUpdate = await service.from("students")
        .update({ status: "withdrawn", deleted_at: now, updated_at: now })
        .eq("id", student.id).is("deleted_at", null).select("id").maybeSingle();
      if (studentUpdate.error || !studentUpdate.data) {
        fail(409, "The student record changed while it was being archived. Refresh and try again.");
      }

      if (activeEnrolmentIds.length) {
        const enrolmentUpdate = await service.from("enrolments")
          .update({ status: "withdrawn" }).in("id", activeEnrolmentIds);
        if (enrolmentUpdate.error) {
          await service.from("students").update({
            status: student.status, deleted_at: null, updated_at: new Date().toISOString(),
          }).eq("id", student.id);
          fail(500, "The student record could not be archived because class enrolments could not be closed.");
        }
      }

      const profileUpdate = await service.from("profiles")
        .update({ is_active: false, disabled_at: now, updated_at: now })
        .eq("id", profile.id).eq("is_active", true).select("id").maybeSingle();
      if (profileUpdate.error || !profileUpdate.data) {
        if (activeEnrolmentIds.length) {
          await service.from("enrolments").update({ status: "active" }).in("id", activeEnrolmentIds);
        }
        await service.from("students").update({
          status: student.status, deleted_at: null, updated_at: new Date().toISOString(),
        }).eq("id", student.id);
        fail(500, "The student's login profile could not be disabled. No student history was deleted.");
      }

      const authBan = await service.auth.admin.updateUserById(profile.id, {
        ban_duration: "876000h",
      });
      if (authBan.error) {
        await service.from("profiles").update({
          is_active: profile.is_active,
          disabled_at: profile.disabled_at,
          updated_at: new Date().toISOString(),
        }).eq("id", profile.id);
        if (activeEnrolmentIds.length) {
          await service.from("enrolments").update({ status: "active" }).in("id", activeEnrolmentIds);
        }
        await service.from("students").update({
          status: student.status, deleted_at: null, updated_at: new Date().toISOString(),
        }).eq("id", student.id);
        fail(500, "The student's sign-in could not be disabled, so the archive was rolled back.");
      }
    }

    // Idempotent: if already archived, repeat this sync to repair a previous CBT sync warning.
    const cbtWarning = await syncCbt(token);
    return reply(200, {
      data: {
        student_id: student.id,
        student_number: student.admission_no,
        archived: true,
        login_disabled: true,
        history_preserved: true,
        cbt_synced: !cbtWarning,
        cbt_warning: cbtWarning,
      },
    });
  } catch (error) {
    const status = Number((error as any)?.status) || 500;
    return reply(status, { error: (error as Error).message || "Student archive failed." });
  }
});
