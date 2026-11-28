import { headers } from "next/headers";
import { fromDatabase, supabaseAdmin, throwDatabaseError } from "@/lib/supabase-admin";

export async function GET() {
  const requestHeaders = await headers();
  const practiceCode = requestHeaders.get("x-practice-code");
  if (!practiceCode || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(practiceCode)) {
    return new Response("Invalid practice URL.", { status: 400 });
  }
  const { data, error } = await supabaseAdmin()
    .from("organizations")
    .select("name")
    .eq("slug", practiceCode)
    .maybeSingle();
  throwDatabaseError(error);
  if (!data) return new Response("Practice not found.", { status: 404 });

  const { name } = fromDatabase<{ name: string }>(data);
  const prefix = requestHeaders.get("x-practice-subdomain") === "1" ? "" : `/practice/${practiceCode}`;
  const appPath = `${prefix}/clients-onboarding`;
  return Response.json({
    id: appPath,
    name: "Clientelle",
    short_name: "Clientelle",
    description: `Register clients and their pets with ${name}.`,
    start_url: appPath,
    scope: appPath,
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
    background_color: "#f4f1ea",
    theme_color: "#143d26",
    orientation: "portrait",
    icons: [
      { src: "/pwa-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/pwa-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  }, {
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
