# Connecting the HR portal to the attendance system

For the developers of the Trade Ethiopia HR portal. The attendance system offers two things:

1. **A read-only API** at `/api/v1`, for data: employees, departments, day-by-day attendance, monthly summaries, leave and exceptions.
2. **The attendance screens inside the portal** (an "Attendance" section), with **single sign-on**: a person already logged in to the portal opens Attendance without logging in again.

A working example is in [`examples/hr-portal-demo/`](../examples/hr-portal-demo/). The reference for every field is at **`<attendance address>/api/docs`**, and the OpenAPI file is at `/api/v1/openapi.json`.

In the examples below, `https://attendance.example` stands for the attendance system's address. Today that is `https://attendance-tracking-dusky.vercel.app`; IT will confirm the final address.

---

## 1. What we need from you, and what you get

| You tell IT | Why |
|---|---|
| The portal's **website address**, e.g. `https://hr.tradeethiopia.com`. Only the start: https, the name, and a port if there is one. No path. | Browsers show the attendance screens inside the portal only if this address is listed. Until then the iframe is refused. |
| The portal **server's outgoing IP address(es)** (optional but recommended) | The key can be limited to these addresses. |
| Which **scopes** you need (table below) | A key can do only what its scopes allow. |
| How the portal knows each person's **employee number** in the attendance system | Single sign-on and the `employee_no` filter use it. |

IT makes the key in the attendance system (IT → **API keys** → New key) and sets the address on the same page. You receive:

- **The API key**, e.g. `te_live_Ab12Cd…`. It is shown to IT **once**; the attendance system keeps only a hash. Store it in a server setting such as `ATTENDANCE_API_KEY`. If it is lost, IT makes a new one and revokes the old one.
- The attendance system's address.

| Scope | Allows |
|---|---|
| `employees:read` | `/employees`, `/departments` |
| `attendance:read` | `/attendance`, `/attendance/today` |
| `leave:read` | `/leave` |
| `exceptions:read` | `/exceptions` |
| `reports:read` | `/summary` |
| `sso:create` | `/sso/session`, `/sso/logout` (single sign-on) |

`/health` works with any valid key.

---

## 2. Rules for every call

- **Server to server only.** Send the key as `Authorization: Bearer te_live_…`. A call from a web page is refused (`403 browser_not_allowed`), and no CORS headers are sent. The key must never reach a browser or a mobile app.
- **HTTPS only.** The key goes in a header, never in the address.
- **Rate limit: 60 calls a minute per key.** After that the answer is `429 rate_limited` with `Retry-After: 60`. Refused calls do not count.
- **Every call is logged** for 90 days: time, path (without the query), answer, IP address and duration. IT sees the log for each key.
- **Times** are ISO 8601 in Ethiopian time, e.g. `2026-12-30T08:47:12+03:00`. **Dates** are `YYYY-MM-DD`.
- **Lists are paginated**: `?page=1&per_page=50` (at most 200). Each answer has `pagination: { page, per_page, total, total_pages }`.
- **Errors** always look like this:

  ```json
  { "error": { "code": "missing_scope", "message": "This key may not do this: it needs the scope \"leave:read\". Ask IT to make a key with it." } }
  ```

  Act on `code`; show or log `message`.

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `invalid_parameter`, `range_too_long`, `invalid_json` | A parameter is wrong; the message says which. |
| 401 | `missing_key`, `invalid_key`, `key_revoked` | No key, an unknown key, or a revoked key. |
| 403 | `missing_scope`, `ip_not_allowed`, `browser_not_allowed` | The key may not do this, may not be used from this address, or the call came from a browser. |
| 403 | `employee_inactive`, `login_disabled` | Single sign-on was refused for this person. |
| 404 | `unknown_employee`, `not_found` | No such employee number, or no such address. |
| 429 | `rate_limited` | More than 60 calls in a minute. |
| 500 | `internal_error` | A problem on the attendance server. Try again later; if it persists, tell IT. |

---

## 3. Endpoints

Base address: `https://attendance.example/api/v1`.

| Method and path | Scope | What it returns |
|---|---|---|
| `GET /health` | any | Status, API version, server time, and the key's name and scopes. Use it to test a new key. |
| `GET /employees` | employees:read | People. Filters: `active=true` (the default), `false` or `all`; `department_id`; `employee_no`; `search`. |
| `GET /departments` | employees:read | Departments, with their supervisor and number of active people. |
| `GET /attendance?from=&to=` | attendance:read | One row **per person per day**, at most **93 days** per call. Filters: `department_id`, `employee_no`. |
| `GET /attendance/today` | attendance:read | Today for everyone, with counts per status. |
| `GET /summary?month=YYYY-MM` | reports:read | Monthly totals per person: the figures of Reports → Monthly activity. |
| `GET /leave` | leave:read | Leave requests. Filters: `from`/`to` (overlap), `status` (`pending`, `approved`, `rejected`, `cancelled`, `all`), `employee_no`. |
| `GET /exceptions` | exceptions:read | Days HR checks (missing punches, conflicting punches…). Filters: `from`, `to`, `status` (`open`, `review`, `held`, `resolved`, `all`), `kind`, `employee_no`. |
| `POST /sso/session` | sso:create | A one-time sign-on link; see section 4. |
| `POST /sso/logout` | sso:create | Ends the sessions the portal opened for a person. |

### One attendance row

The figures are calculated exactly as the attendance system's own reports calculate them: same schedule, grace minutes, breaks, holidays and leave.

```json
{
  "date": "2026-12-30",
  "employee": { "id": 12, "employee_no": "1042", "full_name": "Hana Tesfaye", "department": "Sales" },
  "status": "late", "status_label": "Late", "working_day": true, "holiday": null,
  "check_in": "2026-12-30T09:05:41+03:00", "break_out": "2026-12-30T12:31:02+03:00",
  "break_in": "2026-12-30T13:29:55+03:00", "check_out": "2026-12-30T17:36:10+03:00",
  "worked_min": 451, "late_min": 20, "early_leave_min": 0, "break_min": 59, "long_break_min": 0,
  "overtime_min": 0, "overtime_approved_min": 0, "leave_type": null, "leave_part": 0,
  "exception": null, "set_by_hr": false, "provisional": false
}
```

- `status`: `present`, `late`, `half_day`, `absent`, `leave`, `holiday`, `extra` (worked on a day off), `not_in` (today, not arrived yet), `off`, `upcoming`, `not_employed`, `no_data`.
- `exception`: `null`, or `{ flag, label, status }`, e.g. `{ "flag": "missing_out", "label": "No check-out recorded", "status": "pending" }`.
- `set_by_hr`: HR corrected or entered this day by hand.
- `provisional`: the day is not stored yet (the nightly job stores it); it was worked out now with the same rules and may still change.
- `long_break_min`: the minutes by which the break went over the allowed length.

### Examples

**curl**

```bash
curl "https://attendance.example/api/v1/attendance?from=2026-12-01&to=2026-12-31&employee_no=1042" \
  -H "Authorization: Bearer $ATTENDANCE_API_KEY"
```

**JavaScript (Node 18 or newer, no packages)**

```js
const BASE = 'https://attendance.example/api/v1';
const KEY = process.env.ATTENDANCE_API_KEY;

async function attendanceApi(path) {
  const r = await fetch(BASE + path, { headers: { Authorization: `Bearer ${KEY}` } });
  const body = await r.json();
  if (!r.ok) throw Object.assign(new Error(body.error.message), { code: body.error.code, status: r.status });
  return body;
}

// Every page of a list.
async function all(path) {
  const rows = [];
  for (let page = 1; ; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const r = await attendanceApi(`${path}${sep}page=${page}&per_page=200`);
    rows.push(...r.data);
    if (page >= r.pagination.total_pages) return rows;
  }
}

const december = await all('/attendance?from=2026-12-01&to=2026-12-31&department_id=3');
```

**PHP (cURL extension)**

```php
<?php
function attendance_api(string $path): array {
    $ch = curl_init('https://attendance.example/api/v1' . $path);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . getenv('ATTENDANCE_API_KEY')],
        CURLOPT_TIMEOUT => 20,
    ]);
    $body = json_decode(curl_exec($ch), true);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if ($status !== 200) {
        throw new RuntimeException($body['error']['code'] . ': ' . $body['error']['message'], $status);
    }
    return $body;
}

$today = attendance_api('/attendance/today?per_page=200');
foreach ($today['data'] as $row) {
    echo $row['employee']['full_name'] . ': ' . $row['status_label'] . PHP_EOL;
}
```

---

## 4. Single sign-on

```
Browser              HR portal server                         Attendance system
   │  opens "Attendance"   │                                         │
   │──────────────────────>│  POST /api/v1/sso/session               │
   │                       │  { employee_no, mode, theme }  ───────> │  checks key + person
   │                       │  <─────── { url } (one use, 60 s)        │
   │  iframe src = url  (or a new tab)                               │
   │────────────────────────────────────────────────────────────────>│  logs the person in,
   │                                                                  │  with THEIR role there
```

1. The person is logged in to the portal. The portal's **server** calls `POST /api/v1/sso/session` with their employee number.
2. The answer has a `url`. It works **once**, within **60 seconds**. Use it right away; never store it or reuse it.
3. The browser opens the URL, either in the iframe or in a new tab. The attendance system logs the person in with **the role they have in the attendance system** (employee, supervisor, HR…). The portal cannot choose or raise a role.
4. Refused when the employee number is unknown (`404 unknown_employee`), the person is not active (`403 employee_inactive`) or their login is switched off (`403 login_disabled`). These checks run again when the link is opened.

Every link and every login is recorded in the attendance system's **Change history**. IT sees the sessions on the **Monitor** page as "inside the HR portal" or "from the HR portal".

**Request**

```json
POST /api/v1/sso/session
{ "employee_no": "1042", "mode": "embed", "theme": "light", "return_to": "/attendance" }
```

- `mode`: `embed` (inside the portal's iframe; the default) or `tab` (a new browser tab).
- `theme` (optional): `light` or `dark`, to match the portal.
- `return_to` (optional): the attendance page to open, e.g. `/attendance` (My attendance), `/leave`, `/team`, `/reports`.

**Answer**

```json
{ "data": { "url": "https://attendance.example/embed/sso?theme=light#code=Q2x…", "mode": "embed",
  "expires_in": 60, "expires_at": "2026-12-30T10:16:00+03:00",
  "employee": { "employee_no": "1042", "full_name": "Hana Tesfaye" } } }
```

The one-time code comes after `#`. Browsers never send that part to any server, so it does not appear in server logs or in `Referer` headers.

### Server example: Node (Express)

```js
app.get('/attendance', requirePortalLogin, async (req, res) => {
  const r = await fetch('https://attendance.example/api/v1/sso/session', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.ATTENDANCE_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ employee_no: req.user.employeeNo, mode: 'embed', theme: req.user.theme }),
  });
  const body = await r.json();
  if (!r.ok) return res.status(502).render('attendance-unavailable', { message: body.error.message });
  res.render('attendance', { src: body.data.url });   // <iframe src="{{src}}">
});
```

### Server example: PHP

```php
<?php
$ch = curl_init('https://attendance.example/api/v1/sso/session');
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_POST => true,
    CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . getenv('ATTENDANCE_API_KEY'), 'Content-Type: application/json'],
    CURLOPT_POSTFIELDS => json_encode(['employee_no' => $currentUser->employeeNo, 'mode' => 'embed']),
]);
$body = json_decode(curl_exec($ch), true);
$ok = curl_getinfo($ch, CURLINFO_HTTP_CODE) === 200;
curl_close($ch);
$src = $ok ? $body['data']['url'] : null;
?>
<?php if ($src): ?>
  <iframe src="<?= htmlspecialchars($src) ?>" title="Attendance" style="width:100%;height:calc(100vh - 64px);border:0" allow="geolocation"></iframe>
<?php else: ?>
  <p>Attendance is not available: <?= htmlspecialchars($body['error']['message'] ?? 'unknown error') ?></p>
<?php endif; ?>
```

### The iframe

```html
<iframe id="attendance" src="URL_FROM_SSO_SESSION" title="Attendance"
        style="width:100%;height:calc(100vh - 64px);border:0" allow="geolocation"></iframe>
<script>
  const ATTENDANCE_ORIGIN = 'https://attendance.example';
  window.addEventListener('message', async (e) => {
    if (e.origin !== ATTENDANCE_ORIGIN || e.data?.source !== 'trade-ethiopia-attendance') return;
    if (e.data.type === 'te:session-expired') {
      // The attendance session ended (after 2 hours, or IT signed the person out): get a fresh link from your server.
      const r = await fetch('/attendance/link', { method: 'POST' });
      document.getElementById('attendance').src = (await r.json()).url;
    }
    if (e.data.type === 'te:logout') { /* the person clicked "Log out" inside Attendance */ }
  });
</script>
```

- Inside the portal the attendance screens have **no sidebar and no logo**, just a compact menu row. The layout adapts to narrow screens.
- `allow="geolocation"` is needed only if people use the phone check-in inside the portal.
- Do not add `sandbox` to the iframe unless it includes at least `allow-scripts allow-same-origin allow-forms allow-downloads allow-popups`.
- Messages sent by the iframe: `{ source: 'trade-ethiopia-attendance', type }`, where `type` is `te:ready` (loaded and signed in), `te:session-expired` or `te:logout`. The messages contain no personal data.

### Opening in a new tab instead

Ask for `mode: "tab"` and send the browser to the URL (a link with `target="_blank"` to a portal address that answers with a redirect). The person then uses the normal attendance website in that tab, with its usual login cookie. Use this:

- as a button next to the iframe ("Open in a new tab"), for people who prefer a full window;
- as the fallback if a browser or a company policy blocks the iframe.

```js
app.get('/attendance/new-tab', requirePortalLogin, async (req, res) => {
  const r = await fetch('https://attendance.example/api/v1/sso/session', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.ATTENDANCE_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ employee_no: req.user.employeeNo, mode: 'tab' }),
  });
  const body = await r.json();
  res.set('Cache-Control', 'no-store').redirect(body.data.url);
});
```

### Logging out

When a person logs out of the portal, also sign them out of the attendance system:

```bash
curl -X POST "https://attendance.example/api/v1/sso/logout" \
  -H "Authorization: Bearer $ATTENDANCE_API_KEY" -H "Content-Type: application/json" \
  -d '{"employee_no":"1042"}'
```

This ends every session the portal opened for that person, in the iframe and in tabs. Sessions they opened with their own password on the normal website are not affected.

### Why a token inside the iframe, and a cookie in a tab

Current browsers block or partition cookies for a site shown inside another site (Safari and Firefox by default, and Chrome depending on its settings). A login cookie therefore cannot work reliably in the iframe. Inside the portal the attendance screens use a **short-lived token** instead:

- it lasts 2 hours, after which the iframe sends `te:session-expired` and the portal opens a fresh link;
- it is kept for that browser tab only (`sessionStorage`) and is gone when the tab closes;
- the attendance pages allow only their own scripts, which protects the token.

In a new tab the attendance system is not inside another site, so it uses its usual login cookie (HttpOnly, SameSite=Strict), exactly as when someone logs in with a password.

---

## 5. Troubleshooting

| What you see | Cause and fix |
|---|---|
| The iframe is blank, or the browser says it "refused to connect" | The portal's address is not set on the API keys page, or it does not match exactly (https, host name, port). The browser console names the blocked address. |
| "This sign-in link has expired or was already used" | The link was older than 60 seconds or had already been opened (for example after a page reload). Ask for a new link every time the page opens. |
| `401 key_revoked` | IT revoked the key. Ask IT for a new one. |
| `403 ip_not_allowed` | The key is limited to other IP addresses. Give IT the server's real outgoing address; behind NAT or a proxy it may differ from what you expect. |
| `403 browser_not_allowed` | The call came from a web page. Make it from the portal's server. |
| `403 missing_scope` | The key lacks the scope named in the message. IT must make a new key with it; scopes cannot be changed on an existing key. |
| `403 employee_inactive` / `login_disabled` | The person is not active, or their login is switched off, in the attendance system. HR or IT decides. |
| `404 unknown_employee` | The employee number is not in the attendance system. Check how the portal maps people. |
| `429 rate_limited` | More than 60 calls a minute. Wait for `Retry-After`; for bulk loads use `per_page=200`. |
| `400 range_too_long` | Ask for attendance in blocks of at most 93 days. |
| The person sees "Your attendance session has ended" inside the iframe | Their 2 hours ran out, or IT signed them out. Handle `te:session-expired` by loading a fresh link. |
| Downloads (Excel, PDF) do nothing inside the iframe | A `sandbox` attribute without `allow-downloads`. |

Contact: the attendance system's IT administrator. When you report a problem, include the time, the endpoint, the HTTP status and the error `code`. Never send the key itself.
