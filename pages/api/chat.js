import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "../../lib/supabase";
import { MODEL_VOICE, MODEL_FAST, MODEL_PREMIUM } from "../../lib/models";

// Default Next.js body limit (1mb) is too small for photo-analysis requests (Ask Nora, plate
// photo). The client already resizes images before upload, but this raises the ceiling as a
// second layer, so an unresized or unusually large request still gets a real answer from
// Anthropic instead of tripping Next.js's own body-size rejection.
export const config = { api: { bodyParser: { sizeLimit: "8mb" } } };

const ALLOWED_MODELS = [MODEL_VOICE, MODEL_FAST, MODEL_PREMIUM];

// Limita zilnica per-utilizator, doar pentru functiile care pot fi apelate repetitiv de un
// singur user (Ask Nora, analiza foto). Celelalte apeluri prin acest proxy (brief My Day,
// Boost, Ritual, traduceri etc.) nu trimit "feature", deci nu sunt limitate.
const DAILY_LIMITS = { ask_nora: 20, plate_photo: 15 };

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "ANTHROPIC_API_KEY is not configured" });
  }

  const { feature, ...anthropicBody } = req.body || {};

  if (!ALLOWED_MODELS.includes(anthropicBody.model)) {
    return res.status(400).json({ error: "Model not allowed" });
  }

  if (feature && DAILY_LIMITS[feature]) {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!token) return res.status(401).json({ error: "Missing access token" });

    const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
    const { data: userData, error: authError } = await anon.auth.getUser(token);
    if (authError || !userData?.user) return res.status(401).json({ error: "Invalid session" });

    const userId = userData.user.id;
    const usageDate = new Date().toISOString().slice(0, 10);
    const admin = supabaseAdmin();
    const { data: row } = await admin
      .from("ai_usage_daily")
      .select("count")
      .eq("user_id", userId)
      .eq("feature", feature)
      .eq("usage_date", usageDate)
      .maybeSingle();

    const currentCount = row?.count || 0;
    if (currentCount >= DAILY_LIMITS[feature]) {
      return res.status(429).json({ limitReached: true });
    }

    await admin.from("ai_usage_daily").upsert(
      { user_id: userId, feature, usage_date: usageDate, count: currentCount + 1, updated_at: new Date().toISOString() },
      { onConflict: "user_id,feature,usage_date" }
    );
  }

  // MODEL_VOICE (sonnet-5-5) porneste adaptive thinking implicit, iar tokenii de gandire se scad
  // din max_tokens — la bugetele mici folosite in aplicatie (100-400), gandirea consuma tot
  // bugetul si raspunsul iese gol. "between_tools" opreste gandirea prealabila si pastreaza
  // comportamentul dinainte de migrare (tot bugetul merge in text).
  // MODEL_FAST (haiku-5-5) NU porneste thinking implicit (0 thinking tokens) si NU suporta deloc
  // "between_tools" (400 error) — nu se atinge. MODEL_PREMIUM (opus-5-5) nu e folosit inca
  // nicaieri in aplicatie — las-o pe comportamentul lui implicit, nu ghici un fix pentru el acum.
  const body = (!anthropicBody.thinking && anthropicBody.model === MODEL_VOICE)
    ? { ...anthropicBody, thinking: { type: "between_tools" } }
    : anthropicBody;

  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
    });

    const data = await response.json();
    if (!response.ok) {
      console.error("Anthropic API error:", response.status, JSON.stringify(data));
    }
    return res.status(response.status).json(data);
  } catch (err) {
    console.error("Proxy fetch error:", err);
    return res.status(500).json({ error: "Failed to reach Anthropic API" });
  }
}
