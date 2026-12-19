import { index, route, type RouteConfig } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("login", "routes/login.tsx"),
  route("api/logout", "routes/api.logout.ts"),
  route("api/draft", "routes/api.draft.ts"),
  route("api/state", "routes/api.state.ts"),
  route("api/instagram", "routes/api.instagram.ts"),
  route("api/instagram/send", "routes/api.instagram.send.ts"),
  route("api/instagram/status", "routes/api.instagram.status.ts"),
  route("api/instagram/simulate", "routes/api.instagram.simulate.ts"),
] satisfies RouteConfig;
