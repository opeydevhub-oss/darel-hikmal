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

async function syncCbt(token: string, sessionId: string | null): Promise<string | null> {
  if (!sessionId) return null;
  try {
    const response = await fetch(CBT_URL, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        apikey: CBT_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action: "admin.sync_teacher_assignments",
        session_id: sessionId,
      }),
    });
    const body = await response.json();
    if (!response.ok) {
      return body.error || "CBT teacher access could not be synchronized.";
    }
    return null;
  } catch {
    return "CBT teacher access could not be synchronized. Retry the removal action to refresh CBT assignments.";
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return reply(405, { error: "Use POST." });

  try {
    if (!SERVICE_KEY) fail(500, "Staff access removal is not configured.");
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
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
    const actorResult = await service.from("profiles")
      .select("id,role,is_active")
      .eq("id", auth.data.user.id)
      .maybeSingle();
    if (actorResult.error || !actorResult.data ||
        actorResult.data.role !== "admin" || actorResult.data.is_active !== true) {
      fail(403, "Only an active school administrator can remove staff access.");
    }

    const body = await req.json();
    const staffId = String(body.staff_id || "").trim();
    const sessionId = body.session_id ? String(body.session_id).trim() : null;
    if (!staffId) fail(400, "Choose a staff record first.");

    const staffResult = await service.from("staff")
      .select("id,profile_id,staff_no,full_name,status")
      .eq("id", staffId)
      .maybeSingle();
    if (staffResult.error) fail(500, "Could not verify the staff record.");
    const staff = staffResult.data;
    if (!staff) fail(404, "The staff record could not be found.");
    if (staff.profile_id && staff.profile_id === actorResult.data.id) {
      fail(409, "You cannot remove access from your own administrator session.");
    }

    let profile: any = null;
    if (staff.profile_id) {
      const profileResult = await service.from("profiles")
        .select("id,role,is_active,disabled_at")
        .eq("id", staff.profile_id)
        .maybeSingle();
      if (profileResult.error || !profileResult.data) {
        fail(409, "The staff record is linked to a missing portal profile. Review the account before removing access.");
      }
      profile = profileResult.data;
      if (profile.role !== "staff") {
        fail(409, "This staff record is not linked to a staff portal account.");
      }
    }

    const now = new Date().toISOString();
    const staffWasActive = staff.status === "active";
    const profileWasActive = Boolean(profile && profile.is_active);
    const previousDisabledAt = profile ? profile.disabled_at : null;

    // Disable the profile first so active-profile checks block staff API and RLS access.
    if (profileWasActive) {
      const profileUpdate = await service.from("profiles")
        .update({ is_active: false, disabled_at: now, updated_at: now })
        .eq("id", profile.id)
        .eq("is_active", true)
        .select("id")
        .maybeSingle();
      if (profileUpdate.error || !profileUpdate.data) {
        fail(500, "Could not disable the staff portal profile. No staff record was changed.");
      }
    }

    if (staffWasActive) {
      const staffUpdate = await service.from("staff")
        .update({ status: "inactive", updated_at: now })
        .eq("id", staff.id)
        .eq("status", "active")
        .select("id")
        .maybeSingle();
      if (staffUpdate.error || !staffUpdate.data) {
        if (profileWasActive) {
          await service.from("profiles").update({
            is_active: true,
            disabled_at: previousDisabledAt,
            updated_at: new Date().toISOString(),
          }).eq("id", profile.id);
        }
        fail(500, "Could not update the staff record. The profile change was rolled back.");
      }
    }

    if (profile) {
      const authBan = await service.auth.admin.updateUserById(profile.id, {
        ban_duration: "876000h",
      });
      if (authBan.error) {
        if (staffWasActive) {
          await service.from("staff").update({
            status: staff.status,
            updated_at: new Date().toISOString(),
          }).eq("id", staff.id);
        }
        if (profileWasActive) {
          await service.from("profiles").update({
            is_active: true,
            disabled_at: previousDisabledAt,
            updated_at: new Date().toISOString(),
          }).eq("id", profile.id);
        }
        fail(500, "The staff login could not be disabled. The school record changes were rolled back.");
      }
    }

    // Teaching assignments are retained as historical records. CBT sync filters
    // inactive staff and removes their active-session CBT teacher assignments.
    const cbtWarning = await syncCbt(token, sessionId);
    return reply(200, {
      data: {
        staff_id: staff.id,
        staff_no: staff.staff_no,
        full_name: staff.full_name,
        archived: true,
        portal_access_disabled: true,
        auth_login_banned: Boolean(profile),
        teaching_history_preserved: true,
        cbt_synced: !cbtWarning,
        cbt_warning: cbtWarning,
      },
    });
  } catch (error) {
    const status = Number((error as any)?.status) || 500;
    return reply(status, { error: (error as Error).message || "Staff access removal failed." });
  }
});
