import { Form, redirect, useActionData } from "react-router";
import { Zap } from "lucide-react";
import type { Route } from "./+types/login";
import { createToken, isAuthenticated, sessionCookie, verifyPassword } from "~/lib/auth";

export function meta() {
  return [{ title: "Sign in — InstaMind AI" }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
  if (await isAuthenticated(request, context.cloudflare.env)) return redirect("/");
  return null;
}

export async function action({ request, context }: Route.ActionArgs) {
  if (request.headers.get("sec-fetch-site") !== "same-origin") {
    return { error: "Invalid request. Please try again." };
  }
  const form = await request.formData();
  const password = String(form.get("password") ?? "");
  if (!password || !(await verifyPassword(password, context.cloudflare.env))) {
    return { error: "Incorrect password." };
  }
  const token = await createToken(context.cloudflare.env);
  return redirect("/", { headers: { "set-cookie": sessionCookie(token, request) } });
}

export default function Login() {
  const data = useActionData<{ error?: string }>();
  return (
    <div className="login-wrap">
      <div className="login-card">
        <div className="brand"><div className="brandicon"><Zap size={21} fill="currentColor" /></div><div><strong>instamind<span>.</span></strong><small>YOUR AI COMPANION</small></div></div>
        <h1>Welcome back<span className="green">.</span></h1>
        <p>Sign in to open your private workspace. Your conversations and settings stay on your own account.</p>
        {data?.error && <div className="login-error">{data.error}</div>}
        <Form method="post">
          <label className="label">PASSWORD</label>
          <input className="field" type="password" name="password" autoComplete="current-password" autoFocus required />
          <button className="lime-btn wide" type="submit">Sign in</button>
        </Form>
      </div>
    </div>
  );
}
