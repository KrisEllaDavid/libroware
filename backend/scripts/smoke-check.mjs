/**
 * Smoke check: the core loan cycle and the access rules, against a running API.
 *
 *   ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/smoke-check.mjs
 *   API_URL defaults to http://localhost:4000/graphql
 *
 * Creates two member accounts and one book, exercises them, then deletes them.
 * It switches fines off and on to test both, then puts the library rules back.
 * Without a logo set, it uploads one and removes it again; an institution's own
 * logo is left alone.
 * It also needs DATABASE_URL (read from .env) to backdate one loan, which is
 * the only way to test a late return without waiting for a real due date.
 * Development and staging databases only.
 *
 * Each run spends 21 of the 100 wrong passwords one address may send per
 * 15 minutes; after four quick runs, restart the API to reset the count.
 */

import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const API_URL = process.env.API_URL ?? "http://localhost:4000/graphql";
const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
if (!ADMIN_EMAIL || !ADMIN_PASSWORD) {
  console.error("Set ADMIN_EMAIL and ADMIN_PASSWORD (an ADMIN account on this API).");
  process.exit(2);
}

const prisma = new PrismaClient();
const results = [];
let failed = 0;

function check(name, ok, detail = "") {
  results.push(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `\n      ${detail}` : ""}`);
  if (!ok) failed++;
}

/** Runs one GraphQL operation. Returns { data, errors }. */
async function gql(query, variables = {}, token = null) {
  const res = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "apollo-require-preflight": "true",
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ query, variables }),
  });
  return res.json();
}

const code = (r) => r.errors?.[0]?.extensions?.code;
const message = (r) => r.errors?.[0]?.message ?? "";

async function login(email, password) {
  const r = await gql(
    `mutation Login($i: LoginInput!) { login(input: $i) { token user { id role } } }`,
    { i: { email, password } },
  );
  if (!r.data) throw new Error(`login failed for ${email}: ${message(r)}`);
  return r.data.login;
}

const stamp = Date.now();
const created = { users: [], books: [], restoreRules: null, removeLogo: null };

async function main() {
  const health = await fetch(API_URL.replace(/\/graphql$/, "/health")).then((r) => r.json());
  check("/health reports ok", health.status === "ok", JSON.stringify(health));

  const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  check("admin can log in", admin.user.role === "ADMIN");

  const wrong = await gql(
    `mutation Login($i: LoginInput!) { login(input: $i) { token } }`,
    { i: { email: ADMIN_EMAIL, password: "definitely-not-it" } },
  );
  check("wrong password gives a generic message", message(wrong) === "Invalid email or password", message(wrong));

  // Guesses at one account, sent without the operation name the old limiter looked for.
  const ghost = { email: `nobody-${stamp}@check.local`, password: "a-guess" };
  let guess;
  for (let n = 0; n < 21; n++) {
    guess = await gql(`mutation { login(input: { email: "${ghost.email}", password: "${ghost.password}" }) { token } }`);
  }
  check("repeated wrong passwords are throttled, whatever the operation is called", code(guess) === "TOO_MANY_REQUESTS", JSON.stringify(guess));

  // ── Two members and a one-copy book ──────────────────────────────────────
  const memberPw = "Member-Pass-1";
  const makeMember = async (n) => {
    const r = await gql(
      `mutation C($i: UserCreateInput!) { createUser(input: $i) { id } }`,
      { i: { email: `smoke-${n}-${stamp}@check.local`, password: memberPw, firstName: "Smoke", lastName: `M${n}`, requiresPasswordChange: false } },
      admin.token,
    );
    if (!r.data) throw new Error(`createUser failed: ${message(r)}`);
    created.users.push(r.data.createUser.id);
    return { id: r.data.createUser.id, email: `smoke-${n}-${stamp}@check.local` };
  };
  const m1 = await makeMember(1);
  const m2 = await makeMember(2);
  const s1 = await login(m1.email, memberPw);
  const s2 = await login(m2.email, memberPw);

  const bookRes = await gql(
    `mutation B($i: BookCreateInput!) { createBook(input: $i) { id available } }`,
    { i: { title: `Smoke Book ${stamp}`, isbn: `SMOKE${stamp}`, publishedAt: "2020-01-01", pageCount: 10, quantity: 1 } },
    admin.token,
  );
  const bookId = bookRes.data?.createBook.id;
  if (bookId) created.books.push(bookId);
  check("staff can create a book", !!bookId, message(bookRes));

  // ── Privilege escalation ─────────────────────────────────────────────────
  const escalate = await gql(
    `mutation U($id: ID!) { updateUser(id: $id, input: { role: ADMIN }) { role } }`,
    { id: m1.id },
    s1.token,
  );
  const m1Row = await prisma.user.findUnique({ where: { id: m1.id } });
  check("a member cannot make themselves ADMIN", code(escalate) === "FORBIDDEN" && m1Row.role === "USER", JSON.stringify(escalate));

  const adminSelf = await gql(
    `mutation U($id: ID!) { updateUser(id: $id, input: { role: USER }) { role } }`,
    { id: admin.user.id },
    admin.token,
  );
  check("an admin cannot change their own role", !!adminSelf.errors, JSON.stringify(adminSelf));

  // ── Password change needs the current password ───────────────────────────
  const noCurrent = await gql(
    `mutation U($id: ID!) { updateUser(id: $id, input: { password: "New-Pass-123" }) { id } }`,
    { id: m1.id },
    s1.token,
  );
  check("changing your password requires the current one", message(noCurrent) === "Current password is incorrect", message(noCurrent));

  const withCurrent = await gql(
    `mutation U($id: ID!) { updateUser(id: $id, input: { password: "New-Pass-123", currentPassword: "${memberPw}" }) { id } }`,
    { id: m1.id },
    s1.token,
  );
  check("...and works with it", !!withCurrent.data, message(withCurrent));

  // ── Library rules: public to read, admin-only to change ──────────────────
  const rulesQuery = `{ institution { configured name finesEnabled fineRatePerDay currency } }`;
  const publicRules = await gql(rulesQuery);
  check("the institution's settings are readable signed out", typeof publicRules.data?.institution?.finesEnabled === "boolean", JSON.stringify(publicRules));
  const original = publicRules.data.institution;
  const setRules = (input, token = admin.token) =>
    gql(`mutation U($i: LibraryRulesInput!) { updateLibraryRules(input: $i) { finesEnabled fineRatePerDay } }`, { i: input }, token);
  created.restoreRules = () => setRules({ finesEnabled: original.finesEnabled, fineRatePerDay: original.fineRatePerDay });

  const status = await gql(`{ setupStatus { configured needsAdmin } }`);
  check("setup status is readable signed out", typeof status.data?.setupStatus?.configured === "boolean", JSON.stringify(status));
  const memberSetup = await gql(
    `mutation C($i: CompleteSetupInput!) { completeSetup(input: $i) { institution { name } } }`,
    { i: { profile: { name: "Hijacked" }, rules: {} } },
    s1.token,
  );
  check("a member cannot run the setup wizard", code(memberSetup) === "FORBIDDEN", JSON.stringify(memberSetup));
  const memberProfile = await gql(`mutation { updateInstitutionProfile(input: { name: "Hijacked" }) { name } }`, {}, s1.token);
  check("a member cannot rename the institution", code(memberProfile) === "FORBIDDEN", JSON.stringify(memberProfile));

  const memberRules = await setRules({ finesEnabled: true }, s1.token);
  check("a member cannot change the library rules", code(memberRules) === "FORBIDDEN", JSON.stringify(memberRules));
  const badRate = await setRules({ fineRatePerDay: -5 });
  check("a negative daily fine is refused", code(badRate) === "BAD_USER_INPUT", JSON.stringify(badRate));

  // ── Logo: admin-only, stored as a trimmed PNG ────────────────────────────
  const origin = API_URL.replace(/\/graphql$/, "");
  // A disc off-centre on a wide canvas, with a script that must never reach a browser.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><script>alert(1)</script><circle cx="40" cy="40" r="30" fill="#1F4E8C"/></svg>`;
  const svgData = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  const uploadLogo = (imageData, token = admin.token) =>
    gql(`mutation L($d: String!) { uploadLogo(imageData: $d) { logoUrl } }`, { d: imageData }, token);

  const memberLogo = await uploadLogo(svgData, s1.token);
  check("a member cannot change the logo", code(memberLogo) === "FORBIDDEN", JSON.stringify(memberLogo));
  const junk = await uploadLogo(`data:image/png;base64,${Buffer.from("not an image").toString("base64")}`);
  check("a file that is not an image is refused as a logo", code(junk) === "BAD_USER_INPUT", JSON.stringify(junk));

  const hadLogo = (await gql(`{ institution { logoUrl } }`)).data?.institution?.logoUrl;
  if (hadLogo) {
    results.push("SKIP  logo upload (this institution has its own logo, which is left alone)");
  } else {
    created.removeLogo = () => gql(`mutation { removeLogo { logoUrl } }`, {}, admin.token);
    const up = await uploadLogo(svgData);
    const urls = up.data?.uploadLogo;
    const logo = urls ? await fetch(origin + urls.logoUrl) : null;
    const png = logo?.ok ? Buffer.from(await logo.arrayBuffer()) : Buffer.alloc(0);
    const isPng = logo?.headers.get("content-type") === "image/png" && png.subarray(1, 4).toString() === "PNG";
    check("an SVG logo is served only as a PNG", isPng, JSON.stringify({ upload: up, status: logo?.status }));
    // PNG header: width at byte 16, height at 20. Trimmed to the disc, it is square.
    check("the logo is trimmed to its content", isPng && png.readUInt32BE(16) === png.readUInt32BE(20), isPng ? `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}` : "");

    // The installed app stays Libroware: the logo is the institution's, not the app's.
    const manifest = await fetch(`${origin}/manifest.webmanifest`).then((r) => r.json());
    check(
      "the app manifest keeps Libroware's name and icons, in the institution's colour",
      manifest.name === "Libroware" &&
        /^#[0-9A-F]{6}$/.test(manifest.theme_color) &&
        manifest.icons?.every((i) => !i.src.startsWith("/files/")),
      JSON.stringify(manifest),
    );

    const removed = await created.removeLogo();
    created.removeLogo = null;
    const gone = urls ? (await fetch(origin + urls.logoUrl)).status : 0;
    check("removing the logo deletes its files", removed.data?.removeLogo?.logoUrl === null && gone === 404, JSON.stringify({ removed, gone }));
  }

  // ── Loans: access rules, late fines, reservations ────────────────────────
  const due = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const loan = await gql(
    `mutation L($i: BorrowCreateInput!) { createBorrow(input: $i) { id status } }`,
    { i: { userId: m1.id, bookId, dueDate: due } },
    admin.token,
  );
  const loanId = loan.data?.createBorrow.id;
  check("staff checkout is immediate", loan.data?.createBorrow.status === "BORROWED", message(loan));

  const anon = await gql(`query B($id: ID!) { borrow(id: $id) { id } }`, { id: loanId });
  check("a loan is not readable signed out", code(anon) === "UNAUTHENTICATED", JSON.stringify(anon));

  const other = await gql(`query B($id: ID!) { borrow(id: $id) { id user { email } } }`, { id: loanId }, s2.token);
  check("a member cannot read another member's loan", code(other) === "FORBIDDEN", JSON.stringify(other));

  const own = await gql(`query B($id: ID!) { borrow(id: $id) { id } }`, { id: loanId }, s1.token);
  check("the borrower can read their loan", own.data?.borrow?.id === loanId, message(own));

  const reserve = await gql(`mutation R($b: ID!) { createReservation(bookId: $b) { id } }`, { b: bookId }, s2.token);
  check("a member can reserve a book with no copy left", !!reserve.data, message(reserve));

  // Pretend the loan was due 3 days ago, then return it with fines switched off.
  const backdate = (id) =>
    prisma.borrow.update({ where: { id }, data: { dueDate: new Date(Date.now() - 3 * 86_400_000 + 60_000) } });
  await setRules({ finesEnabled: false });
  await backdate(loanId);
  const ret = await gql(`mutation R($id: ID!) { returnBook(id: $id) { status } }`, { id: loanId }, s1.token);
  check("the borrower can return the book", ret.data?.returnBook.status === "RETURNED", message(ret));

  const noFine = await prisma.fine.findUnique({ where: { borrowId: loanId } });
  check("with fines off, a late return records no fine", noFine === null, JSON.stringify(noFine));

  const resv = await prisma.reservation.findFirst({ where: { bookId, userId: m2.id } });
  check("the returned copy goes to the first reservation", resv?.status === "FULFILLED", resv?.status);

  // The same late return with fines on, at a known rate.
  await setRules({ finesEnabled: true, fineRatePerDay: 250 });
  const loan2 = await gql(
    `mutation L($i: BorrowCreateInput!) { createBorrow(input: $i) { id } }`,
    { i: { userId: m1.id, bookId, dueDate: due } },
    admin.token,
  );
  const loan2Id = loan2.data?.createBorrow.id;
  await backdate(loan2Id);
  await gql(`mutation R($id: ID!) { returnBook(id: $id) { status } }`, { id: loan2Id }, s1.token);

  const fine = await gql(`query F($b: ID!) { fine(borrowId: $b) { daysOverdue amount dailyRate } }`, { b: loan2Id }, s1.token);
  const f = fine.data?.fine;
  check("with fines on, a late return records a fine at the set rate", f?.daysOverdue === 3 && f.dailyRate === 250 && f.amount === 750, JSON.stringify(fine));

  const otherFine = await gql(`query F($b: ID!) { fine(borrowId: $b) { amount } }`, { b: loan2Id }, s2.token);
  check("a member cannot read another member's fine", code(otherFine) === "FORBIDDEN", JSON.stringify(otherFine));

  // Switching fines off again hides the fine notice and the amount owed.
  const owedQuery = `query M($id: ID!) { user(id: $id) { outstandingFines } notifications { type } }`;
  const owedOn = await gql(owedQuery, { id: m1.id }, s1.token);
  await setRules({ finesEnabled: false });
  const owedOff = await gql(owedQuery, { id: m1.id }, s1.token);
  const hasFineNotice = (r) => !!r.data?.notifications.some((n) => n.type === "FINE_ISSUED");
  check(
    "with fines off, members see no amount owed and no fine notice",
    owedOn.data?.user.outstandingFines === 750 && hasFineNotice(owedOn) &&
      owedOff.data?.user.outstandingFines === 0 && !hasFineNotice(owedOff),
    JSON.stringify({ owedOn, owedOff }),
  );

  // ── Reviews: public, but not their authors' email addresses ──────────────
  await gql(
    `mutation C($i: ReviewCreateInput!) { createReview(input: $i) { id } }`,
    { i: { bookId, rating: 4, comment: "smoke" } },
    s1.token,
  );
  const q = `query R($b: ID!) { bookReviews(bookId: $b) { userEmail } }`;
  const seenByOther = await gql(q, { b: bookId }, s2.token);
  const seenByAuthor = await gql(q, { b: bookId }, s1.token);
  check(
    "review emails are hidden from other members",
    seenByOther.data?.bookReviews[0]?.userEmail === "" && seenByAuthor.data?.bookReviews[0]?.userEmail === m1.email,
    JSON.stringify({ seenByOther, seenByAuthor }),
  );

  // ── Two checkouts racing for the last copy ───────────────────────────────
  const race = await Promise.all(
    [m1.id, m2.id].map((userId) =>
      gql(
        `mutation L($i: BorrowCreateInput!) { createBorrow(input: $i) { id } }`,
        { i: { userId, bookId, dueDate: due } },
        admin.token,
      ),
    ),
  );
  const wins = race.filter((r) => r.data).length;
  const book = await prisma.book.findUnique({ where: { id: bookId } });
  check("only one of two simultaneous checkouts gets the last copy", wins === 1 && book.available === 0, JSON.stringify({ wins, available: book.available }));

  // ── The same loan returned twice at once (double tap, offline replay) ────
  const raceLoan = race.find((r) => r.data)?.data.createBorrow.id;
  const returns = await Promise.all(
    [1, 2].map(() => gql(`mutation R($id: ID!) { returnBook(id: $id) { id } }`, { id: raceLoan }, admin.token)),
  );
  const returned = returns.filter((r) => r.data).length;
  const after = await prisma.book.findUnique({ where: { id: bookId } });
  check(
    "returning one loan twice at once puts one copy back",
    returned === 1 && after.available === 1 && returns.some((r) => message(r) === "Book is already returned"),
    JSON.stringify({ returned, available: after.available, errors: returns.map(message) }),
  );
}

async function cleanup() {
  // Through the API, which caches the settings.
  if (created.restoreRules) await created.restoreRules();
  if (created.removeLogo) await created.removeLogo();
  // Direct deletes: the checks above are what is being tested, not deletion.
  for (const id of created.users) {
    await prisma.notification.deleteMany({ where: { userId: id } });
    await prisma.fine.deleteMany({ where: { userId: id } });
    await prisma.reservation.deleteMany({ where: { userId: id } });
    await prisma.review.deleteMany({ where: { userId: id } });
    await prisma.borrow.deleteMany({ where: { userId: id } });
  }
  await prisma.book.deleteMany({ where: { id: { in: created.books } } });
  await prisma.user.deleteMany({ where: { id: { in: created.users } } });
}

try {
  await main();
} catch (err) {
  check("smoke check ran to the end", false, err.stack ?? String(err));
} finally {
  await cleanup().catch((err) => console.error("cleanup failed:", err.message));
  await prisma.$disconnect();
}

console.log(results.join("\n"));
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
