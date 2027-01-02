# Example HR portal

A small, dependency-free Node server that shows the whole integration with the Trade Ethiopia attendance system.
Copy what you need into the real HR portal. The full guide is [docs/HR-PORTAL-INTEGRATION.md](../../docs/HR-PORTAL-INTEGRATION.md).

| What | Where in `server.js` |
|---|---|
| Call the read-only API from the server, with the key | `attendance()`, `home()` |
| Ask for a one-time sign-on link (60 s) | `signOnLink()` |
| Show Attendance inside the portal (iframe) | `attendancePage()` |
| Fresh link when the attendance session ends (`te:session-expired`) | the `message` listener, `/attendance/link` |
| Open Attendance in a new tab instead | `/attendance/new-tab` |
| Sign the person out of Attendance when they leave the portal | `/logout` |

## Run it

1. Node 20.6 or newer.
2. Ask IT for a key with the scopes `employees:read`, `attendance:read` and `sso:create` (attendance system, IT, API keys).
3. Ask IT to enter `http://127.0.0.1:5600` as the HR portal address on the same page. Without it the browser refuses the iframe.
4. `cp .env.example .env`, then fill in `ATTENDANCE_URL` and `ATTENDANCE_API_KEY`.
5. `npm start` and open http://127.0.0.1:5600.
6. Log in with the employee number of someone in the attendance system, then open **Attendance**.

The login here is pretend (type an employee number). In the real portal the person is already logged in, and the
portal's server knows their employee number in the attendance system.

## Keep in mind

- The key stays on the server. Never put it in a page, in JavaScript sent to the browser, or in a mobile app.
- Ask for a new sign-on link each time the Attendance page opens. A link works once and only for 60 seconds.
- Check `event.origin` on every `message` from the iframe.
