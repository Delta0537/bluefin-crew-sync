// Admin-only "invite user by email".
// The service-role key never reaches the client bundle: it lives in this
// function's env (Supabase function secret) and is only used after the caller
// has been independently verified as an admin via public.has_role.
import { createClient } from "npm:@supabase/supabase-js@2";

const APP_ROLES = ["admin", "manager", "viewer"] as const;
type AppRole = (typeof APP_ROLES)[number];

// Simple RFC-ish shape check; real deliverability is Supabase/SMTP's problem.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json(405, { error: "Method not allowed" });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json(500, { error: "Function is missing required configuration." });
  }

  // Resolve the caller from their JWT; never trust identity from the body.
  const authHeader = req.headers.get("Authorization") ?? "";
  const callerClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const {
    data: { user: caller },
    error: callerErr,
  } = await callerClient.auth.getUser();
  if (callerErr || !caller) {
    return json(401, { error: "Not signed in." });
  }

  // has_role is SECURITY DEFINER and executable by authenticated users only.
  const { data: isAdmin, error: roleErr } = await callerClient.rpc("has_role", {
    _user_id: caller.id,
    _role: "admin",
  });
  if (roleErr) {
    return json(500, { error: "Could not verify permissions." });
  }
  if (!isAdmin) {
    return json(403, { error: "Only admins can invite users." });
  }

  let body: { email?: unknown; role?: unknown };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "Body must be JSON." });
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!EMAIL_RE.test(email)) {
    return json(400, { error: "Enter a valid email address." });
  }
  const role: AppRole = (body.role ?? "viewer") as AppRole;
  if (!APP_ROLES.includes(role)) {
    return json(400, { error: "Role must be admin, manager, or viewer." });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const appUrl = (Deno.env.get("APP_URL") ?? "https://bluefin-schedule.up.railway.app").replace(
    /\/+$/,
    "",
  );
  const { data: invited, error: inviteErr } = await adminClient.auth.admin.inviteUserByEmail(
    email,
    { redirectTo: `${appUrl}/accept-invite` },
  );
  if (inviteErr) {
    const msg = inviteErr.message ?? "";
    if (/already.*(registered|exists|been invited)/i.test(msg)) {
      return json(409, { error: "A user with that email already exists or was already invited." });
    }
    if (/rate limit|too many/i.test(msg)) {
      return json(429, { error: "Email rate limit reached. Try again in a few minutes." });
    }
    console.error("inviteUserByEmail failed:", msg);
    return json(502, { error: "Could not send the invitation email." });
  }

  // handle_new_user() already seeded profiles + a 'viewer' role row; layer the
  // chosen role on top. UNIQUE(user_id, role) makes this idempotent.
  const invitedId = invited.user.id;
  if (role !== "viewer") {
    const { error: roleInsErr } = await adminClient
      .from("user_roles")
      .upsert({ user_id: invitedId, role }, { onConflict: "user_id,role", ignoreDuplicates: true });
    if (roleInsErr) {
      console.error("user_roles upsert failed:", roleInsErr.message);
      return json(200, {
        ok: true,
        warning: "Invitation sent, but assigning the role failed — set it in Settings → Users.",
      });
    }
  }
  const { error: profileErr } = await adminClient
    .from("profiles")
    .upsert({ user_id: invitedId, email }, { onConflict: "user_id", ignoreDuplicates: true });
  if (profileErr) {
    console.error("profiles upsert failed:", profileErr.message);
  }

  return json(200, { ok: true });
});
