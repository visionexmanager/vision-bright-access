# RADIUS and the PI integration

## What is known
PI/Proradius manages RADIUS (it has NAS management, `restart-radius`, FUP/quota counters, session lists, and
the permission `console.disconnect_users`). Which RADIUS server and database sit under it is **unknown** — it
cannot be seen from the browser side, so this service does not talk to RADIUS or its database at all. It
talks to PI's API only, which keeps PI's billing/expiry/provisioning logic the single source of truth.

## `RadiusProvider` (src/providers/types.ts)
`getUser`, `getUserStatus`, `getActiveSessions`, `enableUser`, `disableUser`, `disconnectSession`.
`authenticateUser` and `updateUser` are deliberately **not** present — nothing supports them.

| Method | PI call | State |
| --- | --- | --- |
| getUser / getUserStatus | `GET /api/user/` + `GET /api/sessions/list` | paths known; params/shape **unverified** |
| getActiveSessions | `GET /api/sessions/list` | unverified; NAS addresses are dropped in the mapper |
| enableUser / disableUser / disconnectSession | `POST /api/user/bulk/actions/` (inactivate / disconnect permission names known) | **payload unknown → NotSupported** until a template is supplied |

## Server-side connectivity check
`.github/workflows/isp-pi-check.yml` (manual, main only) runs `src/pi-check.ts` on the server as one fixed `sudo -n node` command. It reads `/etc/visionex-isp/isp.env` itself (must be a regular file, root-owned, mode 0600/0400; parsed, never executed), then reports only `<label>: PASS|FAIL|SKIP`: env file, PI base URL, route (DNS, TCP/tunnel), token endpoint, authentication and, if requested, a GET-only probe of the 7 read endpoints against `PI_TEST_USERNAME`. Credentials, TOTP code and token stay in that process's memory; the runner drops any output line outside the vocabulary and discards stderr. Shapes (key names and types) are written only to `PI_PROBE_SHAPES_FILE`, never logged.

## Closing the gaps
1. **Shapes:** `PI_BASE_URL=… PI_USERNAME=… PI_PASSWORD=… npm run pi:probe -- <test-username>` prints the
   *structure* of each read response (keys and types, no values). Adjust `src/providers/pi/mapper.ts` and the
   parameter names in `PI_CONTRACT` (`provider.ts`), then add the shape to the tests.
2. **Writes:** perform the action once in the PI UI on a **test account** with browser dev tools open, and
   record the request (method, path, JSON body). Save as the file named by `PI_ACTIONS_FILE`:

```json
{
  "DISABLE": { "method": "POST", "path": "/api/user/bulk/actions/", "body": { "op": "<captured>", "ids": [{ "username": "$username" }] } },
  "ENABLE":  { "method": "POST", "path": "/api/user/bulk/actions/", "body": { "op": "<captured>", "ids": [{ "username": "$username" }] } }
}
```

   **Observed body shape** (2026-10-28, PI V5.22.0): Reset MAC, clicked once on an offline customer, sends
   `{"op":"resetmac","ids":[{"username":"<name>"}]}`; opening Renew sends the check
   `{"op":"renewcheck","ids":[{"username":"<name>"}]}`. The field is `op` (not `action`) and `ids` is a list of
   `{username}` objects. The `op` values for enable/disable and the charging `renew` body were **not** captured,
   so they stay `<captured>` placeholders and writes remain NotSupported.

   Only `$username` and `$customerId` are substituted; `path` must start with `/api/`; unknown keys are rejected.
   The file is operator-supplied configuration (keep it outside Git if it contains anything account-specific).

## Request bodies, read from the panel's script (2026-12-08)

Read from the public script of a signed-in panel page; no action was clicked, so
none of these has been sent by us unless the desk says it works. All go to
`POST /api/user/bulk/actions/` as `{"op": ..., ...}` unless noted. `u` is one username.

| Action | Preview (changes nothing) | Change | Money |
| --- | --- | --- | --- |
| Renew | `renewcheck`, `ids:[{username:u}]` | `renew`, `ids:[{username:u, service:<service_id>}]` | charged |
| Change service | `checkchangeservice`, `username:u, service:<service_id>` | `changeservice`, `data:{username:u, service:<number>}` | charged or refunded |
| Reset FUP | `checkresetfup`, `ids:[{username:u}]` | `resetfup`, `ids:[{username:u}]` | charged |
| Add days | `checkadddays`, `data:{username:u, days}` | `adddays`, `data:{username:u, days}` | charged |
| Suspend or activate | none | `inactive`, `ids:[{username:u}]` | none seen |
| Reset MAC, disconnect | none | `resetmac` / `disconnect`, `ids:[{username:u}]` | none seen |
| Refill, add-on | lists under `/api/user/get_refill_service/`, `get_addon_packages/` | `refill` / `addon`, `data:{username:u, period}` (add-on also `auto_renew`) | charged |
| Rename | none | `rename`, `username, "old-username"` | none seen |

- `renewcheck` answers `body.data[]` with `username, service_id, price, freetime_price,
  static_price, addon_price, servicename`, and `services[]` when the account has
  expired and a service has to be chosen. The charge is the sum of the four prices.
- The renewal dialog offers `services[]` as a choice and renews on the chosen
  `service_id`, at that entry's `price` and `freetime_price`. A running account has no
  such list: its plans come from `GET /api/user/services/` and are changed with
  `changeservice`. The panel sends `service` as text in `checkchangeservice` and as a
  number in `changeservice`.
- Refill: `GET /api/user/get_refill_service/?username=` lists `{id, quotagb,
  price}`; bought with `{op:"refill", data:{username, period:<id>}}`.
- Add-on: `GET /api/user/get_addon_packages/?username=` lists `{id, name, period,
  price}`, `GET /api/user/addons/?username=` what the account has
  (`package_id, expiry_date, auto_renew`); bought with `{op:"addon",
  data:{username, period:<id>, auto_renew}}`, `auto_renew` left as it was. Done
  only when the add-on's end date then shows or moves.
- New user: `GET /api/user/` with no username gave no plans (2026-12-08), so the
  desk lists them from `GET /api/user/services/` of a running account, and posts the required fields with the form's defaults. A 4xx is a refusal.
- Add days: the desk sends the list form with one account (`ids:[{username, days}]`),
  whose check answers `body.data[]` and `body.total`. It is called done only when the
  account's end date has moved.
- `checkchangeservice` answers `body` with `price, freetime_price, pending_refills,
  current_period_price, pending_refills_price`; a negative total is refunded to the reseller.
- `inactive` is a **toggle**: an active user is blocked and disconnected, a blocked one is
  re-activated. The list shows a deactivated user with `status: "grey"` (list filter
  `status=4`), so read it before sending. `system_blocked` is a different thing.
- New user: `POST /api/user/` with the form's fields; required are `username, password,
  confirm-password, name`, and `service` is the chosen plan.

## Safety properties
* A record is accepted only if it is the one requested (id or username matches).
* Status that cannot be recognised is `UNKNOWN`; the action engine refuses to act on `UNKNOWN`.
* Every write is verified by a fresh read-back; a PI success response alone is not trusted.
* Writes are blocked unless `ENABLE_RADIUS_WRITE` **and** the specific flag are on **and** the kill switch is off.
* `TERMINATE` is never executed (no provider method; flag off).
