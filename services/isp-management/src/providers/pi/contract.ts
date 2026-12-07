/**
 * Every PI path and parameter this adapter uses. Paths are the ones the PI web
 * app itself calls (read from its public client bundle). `verified: false`
 * means the path exists but its query-parameter names and response shape have
 * not been observed against a live, authenticated response.
 *
 * Verified on 2026-12-07 from the server (deploy/pi-discover.mjs): the list is
 * searched with `username`, and the per-subscriber calls take `username`.
 *
 * `pageSize` was read off the panel's own call (`/api/users?pageIndex=1&pageSize=10&
 * sortField=username&sortOrder=asc&usersFilter=my&status=0`).
 */
export const PI_CONTRACT = {
  usersList: { path: "/api/users", searchParam: "username", sizeParam: "pageSize", verified: true },
  userGet: { path: "/api/user/", idParam: "username", verified: true },
  userOverview: { path: "/api/user/overview/", idParam: "username", verified: true },
  userInvoices: { path: "/api/user/invoices/", idParam: "username", verified: true },
  userRefills: { path: "/api/user/refills", idParam: "id", verified: false },
  sessionsList: { path: "/api/sessions/list", userParam: "username", verified: true },
  stats: { path: "/api/getstats", verified: false },
} as const;
