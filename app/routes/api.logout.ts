import { redirect } from "react-router";
import type { Route } from "./+types/api.logout";
import { clearCookie } from "~/lib/auth";

export async function action({ request }: Route.ActionArgs) {
  if (request.headers.get("sec-fetch-site") !== "same-origin") {
    return Response.json({ error: "Same-origin required." }, { status: 403 });
  }
  return redirect("/login", { headers: { "set-cookie": clearCookie(request) } });
}
