// Runs the tests as if it were another day: FAKE_NOW=2026-12-31T10:00:00+03:00 node --env-file=.env test/run.js hr.js
// run.js loads this file into the test server and into the test (NODE_OPTIONS --import), so both agree on the date.
// The clock keeps ticking from that moment. Only JavaScript time moves: the database's now() stays real, which is
// fine for these checks because the system takes "today" from JavaScript (util.js today()).
const target = Date.parse(process.env.FAKE_NOW || '');
if (Number.isNaN(target)) throw new Error('FAKE_NOW must be a date and time, for example 2026-12-31T10:00:00+03:00');
const RealDate = Date, offset = target - RealDate.now();
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
}
globalThis.Date = FakeDate;
