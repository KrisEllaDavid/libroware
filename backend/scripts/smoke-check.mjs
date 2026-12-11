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
 * The import centre checks run a year rollover, which switches off every
 * active student missing from the list; the ones this script did not create
 * are switched back on at the end.
 *
 * Covers are fetched from a small image server this script starts on
 * 127.0.0.1, standing in for OpenLibrary.
 *
 * Each run spends 23 of the 100 wrong passwords one address may send per
 * 15 minutes; after four quick runs, restart the API to reset the count.
 */

import "dotenv/config";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { inflateSync } from "node:zlib";
import { PrismaClient } from "@prisma/client";
import { XMLValidator } from "fast-xml-parser";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { PDFDocument, StandardFonts } from "pdf-lib";
import sharp from "sharp";
import * as XLSX from "xlsx";

// Test passwords are made for each run, never written in the code.
const aPassword = () => randomBytes(12).toString("base64url");
const ownPw = aPassword();
const newPw = aPassword();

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
const STORED = /^\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const message = (r) => r.errors?.[0]?.message ?? "";

async function login(email, password) {
  const r = await gql(
    `mutation Login($i: LoginInput!) { login(input: $i) { token user { id role } } }`,
    { i: { email, password } },
  );
  if (!r.data) throw new Error(`login failed for ${email}: ${message(r)}`);
  return r.data.login;
}

/**
 * Opens the live-update stream as one session. `next(test)` waits for the
 * first event, not yet taken, that passes the test (or for none, after `ms`).
 */
async function listen(token) {
  const controller = new AbortController();
  const res = await fetch(API_URL.replace(/\/graphql$/, "/events"), {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: controller.signal,
  });
  const events = [];
  let wake = () => {};
  let ended = !res.ok;
  if (res.ok) {
    (async () => {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let end;
          while ((end = buffer.indexOf("\n\n")) >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const event = /^event: (.*)$/m.exec(block)?.[1];
            const data = /^data: (.*)$/m.exec(block)?.[1];
            if (event) events.push({ event, ...(data ? JSON.parse(data) : {}) });
            wake();
          }
        }
      } catch {
        // Closed by the check.
      }
      ended = true;
      wake();
    })();
  }
  let taken = 0;
  const next = async (test, ms = 3000) => {
    const until = Date.now() + ms;
    for (;;) {
      const i = events.findIndex((e, n) => n >= taken && test(e));
      if (i >= 0) {
        const seen = events.slice(taken, i + 1);
        taken = i + 1;
        return { hit: events[i], seen };
      }
      if (Date.now() >= until) return { hit: null, seen: events.slice(taken) };
      await new Promise((r) => {
        wake = r;
        setTimeout(r, 100);
      });
    }
  };
  /** Whether the server has closed the stream, waiting up to `ms` for it. */
  const closes = async (ms = 3000) => {
    const until = Date.now() + ms;
    while (!ended && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    return ended;
  };
  return { status: res.status, next, closes, close: () => controller.abort() };
}

const stamp = Date.now();
const created = {
  users: [],
  books: [],
  restoreRules: null,
  removeLogo: null,
  restoreStructure: null,
  imageServer: null,
  imports: [],
  rollover: null,
  importColumns: null,
  authorsBefore: null,
  categoriesBefore: null,
  removeEbookImports: null,
};

/** A small PDF with `pages` pages; `locked` marks it encrypted, as a publisher's would be. */
async function makePdf(pages, locked = false) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) pdf.addPage([400, 600]).drawText(`Smoke page ${i}`, { x: 40, y: 540, size: 18, font });
  if (locked) pdf.context.trailerInfo.Encrypt = pdf.context.register(pdf.context.obj({ Filter: "Standard", V: 1, R: 2 }));
  return Buffer.from(await pdf.save());
}

/**
 * A small EPUB 3: a contents page and two chapters, one under a percent-encoded
 * accented name, and a picture. `encryption` lists a chapter as encrypted with
 * that algorithm; `fixed` makes it a fixed-layout book; `container: false`
 * leaves out META-INF/container.xml; `isbn` and `creator` go in its metadata.
 */
async function makeEpub({ encryption, fixed = false, container = true, isbn, creator } = {}) {
  const chapter = (title) =>
    strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head>` +
        `<body class="c"><h1>${title}</h1><p>Il était une fois, au bord du fleuve.</p></body></html>`,
    );
  const picture = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#ffffff" } }).png().toBuffer();
  const files = {
    mimetype: [strToU8("application/epub+zip"), { level: 0 }],
    "OEBPS/content.opf": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">` +
        `<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${isbn ? `urn:isbn:${isbn}` : `smoke-${stamp}`}</dc:identifier><dc:title>Smoke</dc:title><dc:language>fr</dc:language>` +
        (creator ? `<dc:creator>${creator}</dc:creator><dc:date>1954</dc:date>` : "") +
        (fixed ? `<meta property="rendition:layout">pre-paginated</meta>` : "") +
        `</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>` +
        `<item id="c1" href="Text/chap%C3%A9-1.xhtml" media-type="application/xhtml+xml"/>` +
        `<item id="c2" href="Text/chap2.xhtml" media-type="application/xhtml+xml"/>` +
        `<item id="pic" href="Images/pic.png" media-type="image/png"/></manifest>` +
        `<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
    ),
    "OEBPS/nav.xhtml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>` +
        `<body><nav epub:type="toc"><ol><li><a href="Text/chap%C3%A9-1.xhtml">Un</a></li><li><a href="Text/chap2.xhtml">Deux</a></li></ol></nav></body></html>`,
    ),
    "OEBPS/Text/chapé-1.xhtml": chapter("Un"),
    "OEBPS/Text/chap2.xhtml": chapter("Deux"),
    "OEBPS/Images/pic.png": [picture, { level: 0 }],
  };
  if (container) {
    files["META-INF/container.xml"] = strToU8(
      `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">` +
        `<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    );
  }
  if (encryption) {
    files["META-INF/encryption.xml"] = strToU8(
      `<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">` +
        `<enc:EncryptedData><enc:EncryptionMethod Algorithm="${encryption}"/>` +
        `<enc:CipherData><enc:CipherReference URI="OEBPS/Text/chap2.xhtml"/></enc:CipherData></enc:EncryptedData></encryption>`,
    );
  }
  return Buffer.from(zipSync(files));
}

/** A ZIP's entries, by name, read as fflate reads them (names fixed up as the server does). */
function unzipEpub(bytes) {
  const out = {};
  for (const [name, data] of Object.entries(unzipSync(new Uint8Array(bytes)))) {
    const utf8 = Buffer.from(name, "latin1").toString("utf8");
    out[/[\u0080-ÿ]/.test(name) && !utf8.includes("�") ? utf8 : name] = data;
  }
  return out;
}

/** Whether any content stream of the PDF draws `text` (as pdf-lib writes it: hex, deflated). */
function drawsText(pdf, text) {
  const hex = Buffer.from(text, "latin1").toString("hex").toUpperCase();
  const raw = pdf.toString("latin1");
  for (const m of raw.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    const end = raw.indexOf("endstream", start);
    try {
      if (inflateSync(pdf.subarray(start, end)).toString("latin1").toUpperCase().includes(hex)) return true;
    } catch {
      // Not deflated, or not a stream worth reading.
    }
  }
  return false;
}

/** Stands in for OpenLibrary: a cover, a one-pixel "no cover" image, a missing one and a web page. */
async function startImageServer() {
  const cover = await sharp({ create: { width: 300, height: 450, channels: 3, background: "#2e86c1" } }).png().toBuffer();
  const pixel = await sharp({ create: { width: 1, height: 1, channels: 3, background: "#ffffff" } }).gif().toBuffer();
  const server = createServer((req, res) => {
    if (req.url?.startsWith("/cover.png")) res.writeHead(200, { "Content-Type": "image/png" }).end(cover);
    else if (req.url === "/pixel.gif") res.writeHead(200, { "Content-Type": "image/gif" }).end(pixel);
    else if (req.url === "/page") res.writeHead(200, { "Content-Type": "text/html" }).end("<h1>Sign in to the Wi-Fi</h1>");
    else res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  created.imageServer = server;
  return `http://127.0.0.1:${server.address().port}`;
}

async function main() {
  const health = await fetch(API_URL.replace(/\/graphql$/, "/health")).then((r) => r.json());
  check("/health reports ok", health.status === "ok", JSON.stringify(health));

  const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  check("admin can log in", admin.user.role === "ADMIN");

  const wrong = await gql(
    `mutation Login($i: LoginInput!) { login(input: $i) { token } }`,
    { i: { email: ADMIN_EMAIL, password: aPassword() } },
  );
  check("wrong password gives a generic message", message(wrong) === "Invalid email, matricule or password", message(wrong));

  // Guesses at one account, sent without the operation name the old limiter looked for.
  const ghost = { email: `nobody-${stamp}@check.local`, password: aPassword() };
  let guess;
  for (let n = 0; n < 21; n++) {
    guess = await gql(`mutation { login(input: { email: "${ghost.email}", password: "${ghost.password}" }) { token } }`);
  }
  check("repeated wrong passwords are throttled, whatever the operation is called", code(guess) === "TOO_MANY_REQUESTS", JSON.stringify(guess));

  // ── Two members and a one-copy book ──────────────────────────────────────
  const memberPw = aPassword();
  const makeMember = async (n) => {
    const r = await gql(
      `mutation C($i: UserCreateInput!) { createUser(input: $i) { id } }`,
      {
        i: {
          email: `smoke-${n}-${stamp}@check.local`,
          password: memberPw,
          firstName: "Smoke",
          lastName: `M${n}`,
          matricule: `SMK${n}-${stamp}`,
          requiresPasswordChange: false,
        },
      },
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

  // ── Live updates: each change reaches the screens allowed to show it ─────
  const signedOut = await listen(null);
  check("the live-update stream needs a session", signedOut.status === 401, String(signedOut.status));

  const desk = await listen(admin.token);
  const borrower = await listen(s1.token);
  const others = await listen(s2.token);
  try {
    const ready = await Promise.all([desk, borrower, others].map((l) => l.next((e) => e.event === "ready")));
    check("a signed-in tab gets a live-update stream", ready.every((r) => r.hit), JSON.stringify(ready));

    const has = (model) => (e) => e.event === "change" && e.models.includes(model);
    await gql(
      `mutation U($id: ID!, $i: UserUpdateInput!) { updateUser(id: $id, input: $i) { id } }`,
      { id: m1.id, i: { firstName: "Smoke" } },
      s1.token,
    );
    const ownProfile = await borrower.next(has("User"));
    const deskProfile = await desk.next(has("User"));
    check(
      "a member's own change reaches their other screens, and the desk's",
      ownProfile.hit?.mine === true && !!deskProfile.hit,
      JSON.stringify({ ownProfile, deskProfile }),
    );

    const liveBook = await gql(
      `mutation B($i: BookCreateInput!) { createBook(input: $i) { id } }`,
      { i: { title: `Smoke Live ${stamp}`, isbn: `SMOKELIVE${stamp}`, publishedAt: "2020-01-01", pageCount: 10, quantity: 1 } },
      admin.token,
    );
    const liveBookId = liveBook.data?.createBook.id;
    if (liveBookId) created.books.push(liveBookId);
    const newBook = await others.next(has("Book"));
    check(
      "a new book reaches every member's catalogue, spread out rather than all at once",
      newBook.hit?.mine === false,
      JSON.stringify(newBook),
    );

    // A desk checkout writes in a transaction, through the same extension.
    const liveLoan = await gql(
      `mutation L($i: BorrowCreateInput!) { createBorrow(input: $i) { id } }`,
      { i: { userId: m1.id, bookId: liveBookId, dueDate: new Date(Date.now() + 7 * 86_400_000).toISOString() } },
      admin.token,
    );
    const ownLoan = await borrower.next(has("Borrow"));
    const otherLoan = await others.next(has("Book"));
    const private_ = ["User", "Borrow", "Notification"];
    const leaked = [...newBook.seen, ...otherLoan.seen].filter(
      (e) => e.event === "change" && e.models.some((m) => private_.includes(m)),
    );
    check(
      "a loan reaches the borrower at once, and other members only as a change to the catalogue",
      !!liveLoan.data && ownLoan.hit?.mine === true && ownLoan.hit.models.includes("Book") && !!otherLoan.hit && leaked.length === 0,
      JSON.stringify({ liveLoan, ownLoan, otherLoan, leaked }),
    );

    // Reading her loans marks a late one overdue: bookkeeping, not announced.
    // Announcing it would loop (refetch → read → write → announce → refetch).
    await prisma.borrow.update({ where: { id: liveLoan.data?.createBorrow.id }, data: { dueDate: new Date(Date.now() - 86_400_000) } });
    const read = await gql(
      `query B($u: ID!) { userBorrows(userId: $u) { id status } }`,
      { u: m1.id },
      s1.token,
    );
    const flipped = read.data?.userBorrows.some((b) => b.id === liveLoan.data?.createBorrow.id && b.status === "OVERDUE");
    const echo = await borrower.next((e) => e.event === "change", 1500);
    check("what a query writes as it reads is not announced, so screens cannot loop", flipped && !echo.hit, JSON.stringify({ read, echo }));

    await gql(`mutation R($id: ID!) { returnBook(id: $id) { status } }`, { id: liveLoan.data?.createBorrow.id }, admin.token);
  } finally {
    for (const l of [desk, borrower, others]) l.close();
  }

  // ── Member records: kept by staff, private from other members ────────────
  const createUser = (input, token = admin.token) =>
    gql(`mutation C($i: UserCreateInput!) { createUser(input: $i) { id matricule category } }`, { i: input }, token);
  const updateUser = (id, input, token = admin.token) =>
    gql(
      `mutation U($id: ID!, $i: UserUpdateInput!) { updateUser(id: $id, input: $i) {
         id category matricule level fieldOfStudy phone nationality gender organisation idNumber profilePicture } }`,
      { id, i: input },
      token,
    );
  const libEmail = `smoke-lib-${stamp}@check.local`;
  const libRes = await createUser({
    email: libEmail, password: memberPw, firstName: "Smoke", lastName: "Librarian",
    role: "LIBRARIAN", category: "STAFF", requiresPasswordChange: false,
  });
  if (!libRes.data) throw new Error(`creating a librarian failed: ${message(libRes)}`);
  created.users.push(libRes.data.createUser.id);
  const lib = await login(libEmail, memberPw);

  const noMatricule = await createUser({ email: `smoke-x-${stamp}@check.local`, password: memberPw, firstName: "No", lastName: "Matricule" });
  if (noMatricule.data) created.users.push(noMatricule.data.createUser.id);
  check("a student cannot be created without a matricule", code(noMatricule) === "BAD_USER_INPUT", JSON.stringify(noMatricule));
  const dupe = await createUser({ email: `smoke-d-${stamp}@check.local`, password: memberPw, firstName: "Dup", lastName: "Licate", matricule: ` smk1-${stamp} ` });
  if (dupe.data) created.users.push(dupe.data.createUser.id);
  check("matricules are unique, whatever the case and spacing", code(dupe) === "BAD_USER_INPUT", JSON.stringify(dupe));

  const libStaff = await createUser({ email: `smoke-l2-${stamp}@check.local`, password: memberPw, firstName: "Not", lastName: "Allowed", role: "LIBRARIAN" }, lib.token);
  if (libStaff.data) created.users.push(libStaff.data.createUser.id);
  check("a librarian cannot create staff accounts", code(libStaff) === "FORBIDDEN", JSON.stringify(libStaff));
  const libEdit = await updateUser(m1.id, { level: " L2 ", fieldOfStudy: "Informatique", phone: "+237 699  00 11 22", nationality: "cm", gender: "FEMALE" }, lib.token);
  const rec = libEdit.data?.updateUser;
  check(
    "a librarian can edit a member's record",
    rec?.level === "L2" && rec.fieldOfStudy === "Informatique" && rec.phone === "+237 699 00 11 22" && rec.nationality === "CM",
    JSON.stringify(libEdit),
  );
  const libOnAdmin = await updateUser(admin.user.id, { phone: "+237 600 00 00 00" }, lib.token);
  check("a librarian cannot edit another staff account", code(libOnAdmin) === "FORBIDDEN", JSON.stringify(libOnAdmin));

  const ownPhone = await updateUser(m1.id, { phone: "699 11 22 33" }, s1.token);
  check("a member can change their own phone", ownPhone.data?.updateUser.phone === "699 11 22 33", JSON.stringify(ownPhone));
  const ownMatricule = await updateUser(m1.id, { matricule: "FAKE-1" }, s1.token);
  check("...but not their own matricule", code(ownMatricule) === "FORBIDDEN", JSON.stringify(ownMatricule));
  const peek = await gql(`query P($id: ID!) { user(id: $id) { firstName matricule phone level } }`, { id: m1.id }, s2.token);
  const seen = peek.data?.user;
  check("other members cannot see someone's record", seen?.firstName === "Smoke" && seen.matricule === null && seen.phone === null && seen.level === null, JSON.stringify(peek));

  const byMatricule = await gql(`query S($s: String) { users(search: $s, take: 5) { id } }`, { s: `smk1-${stamp}` }, lib.token);
  check("staff find a member by matricule", byMatricule.data?.users.some((u) => u.id === m1.id), JSON.stringify(byMatricule));
  const byName = await gql(`query S($s: String) { users(search: $s, take: 5) { id } }`, { s: "M2 smoke" }, lib.token);
  check("...and by first and last name together", byName.data?.users.some((u) => u.id === m2.id), JSON.stringify(byName));

  const photo = await sharp({ create: { width: 120, height: 80, channels: 3, background: "#c0392b" } }).png().toBuffer();
  const up = await gql(
    `mutation P($id: ID!, $d: String!) { uploadProfilePicture(userId: $id, imageData: $d) { url } }`,
    { id: m1.id, d: `data:image/png;base64,${photo.toString("base64")}` },
    lib.token,
  );
  const photoUrl = up.data?.uploadProfilePicture.url;
  const served = photoUrl ? await fetch(API_URL.replace(/\/graphql$/, "") + photoUrl) : null;
  const jpeg = served?.ok ? await sharp(Buffer.from(await served.arrayBuffer())).metadata() : null;
  check(
    "a photo is stored on this server, cropped square",
    STORED.test(photoUrl ?? "") && jpeg?.format === "jpeg" && jpeg.width === 400 && jpeg.height === 400,
    JSON.stringify({ up, status: served?.status, jpeg: jpeg && { f: jpeg.format, w: jpeg.width, h: jpeg.height } }),
  );
  const noPhoto = await updateUser(m1.id, { profilePicture: null }, lib.token);
  const photoGone = photoUrl ? (await fetch(API_URL.replace(/\/graphql$/, "") + photoUrl)).status : 0;
  check("removing the photo deletes it", noPhoto.data?.updateUser.profilePicture === null && photoGone === 404, JSON.stringify({ noPhoto, photoGone }));

  const visitor = await updateUser(m2.id, { category: "VISITOR", organisation: "Lycée de Test", idNumber: "CNI 123", level: "L1" });
  const v = visitor.data?.updateUser;
  check(
    "a record keeps only the fields of its category",
    v?.category === "VISITOR" && v.organisation === "Lycée de Test" && v.matricule === null && v.level === null,
    JSON.stringify(visitor),
  );

  // ── Academic structure: admins shape it, members link to it ──────────────
  const structureFields = `units { id kind name code parentId path memberCount } levels { id name memberCount }`;
  const saveStructure = (input, token = admin.token) =>
    gql(`mutation S($i: AcademicStructureInput!) { saveAcademicStructure(input: $i) { ${structureFields} } }`, { i: input }, token);
  const asInput = (s) => ({
    units: s.units.map((u) => ({ key: u.id, id: u.id, kind: u.kind, name: u.name, code: u.code, parentKey: u.parentId })),
    levels: s.levels.map((l) => ({ id: l.id, name: l.name })),
  });
  const structureRead = await gql(`{ academicStructure { ${structureFields} } }`, {}, admin.token);
  const before = structureRead.data?.academicStructure;
  if (!before) throw new Error(`academicStructure failed: ${message(structureRead)}`);
  created.restoreStructure = () => saveStructure(asInput(before));

  const memberStructure = await gql(`{ academicStructure { units { id } } }`, {}, s1.token);
  check("a member cannot read the academic structure", code(memberStructure) === "FORBIDDEN", JSON.stringify(memberStructure));
  const libStructure = await saveStructure(asInput(before), lib.token);
  check("a librarian cannot change the academic structure", code(libStructure) === "FORBIDDEN", JSON.stringify(libStructure));
  const nested = await saveStructure({
    units: [
      { key: "p", kind: "PROGRAMME", name: `Smoke P ${stamp}` },
      { key: "c", kind: "PROGRAMME", name: `Smoke C ${stamp}`, parentKey: "p" },
    ],
    levels: [],
  });
  check("nothing can go under a programme", code(nested) === "BAD_USER_INPUT", JSON.stringify(nested));
  const twins = await saveStructure({
    units: [
      { key: "f", kind: "FACULTY", name: `Smoke F ${stamp}` },
      { key: "a", kind: "DEPARTMENT", name: "Informatique", parentKey: "f" },
      { key: "b", kind: "DEPARTMENT", name: "informatique", parentKey: "f" },
    ],
    levels: [],
  });
  check("two units with the same name cannot share a parent", code(twins) === "BAD_USER_INPUT", JSON.stringify(twins));

  const base = asInput(before);
  const faculty = `Smoke Faculté ${stamp}`;
  const grown = await saveStructure({
    units: [
      ...base.units,
      { key: "f", kind: "FACULTY", name: faculty, code: `SF${stamp}` },
      { key: "d", kind: "DEPARTMENT", name: "Smoke Informatique", parentKey: "f" },
      { key: "p", kind: "PROGRAMME", name: "Smoke Licence", parentKey: "d" },
    ],
    levels: [...base.levels, { name: `SMK-L1-${stamp}` }, { name: `SMK-L2-${stamp}` }],
  });
  const programme = grown.data?.saveAcademicStructure.units.find((u) => u.name === "Smoke Licence" && u.path[0] === faculty);
  const level = grown.data?.saveAcademicStructure.levels.find((l) => l.name === `SMK-L2-${stamp}`);
  check(
    "an admin can enter faculties, departments, programmes and levels",
    programme?.path.join(" > ") === `${faculty} > Smoke Informatique > Smoke Licence` && !!level,
    JSON.stringify(grown),
  );

  const linkQuery = `query U($id: ID!) { user(id: $id) { fieldOfStudy level unit { id name path } academicLevel { name } } }`;
  const linked = await updateUser(m1.id, { unitId: programme?.id, levelId: level?.id, fieldOfStudy: "ignored" }, lib.token);
  const seenLinked = (await gql(linkQuery, { id: m1.id }, lib.token)).data?.user;
  check(
    "a student can be linked to a programme and a level",
    !!linked.data && seenLinked?.unit?.id === programme?.id && seenLinked.academicLevel?.name === level?.name &&
      seenLinked.fieldOfStudy === null,
    JSON.stringify({ linked, seenLinked }),
  );
  const peekLinked = (await gql(linkQuery, { id: m1.id }, s2.token)).data?.user;
  check("other members cannot see where someone studies", peekLinked?.unit === null && peekLinked.academicLevel === null, JSON.stringify(peekLinked));
  const badLink = await updateUser(m1.id, { unitId: "00000000-0000-0000-0000-000000000000" }, lib.token);
  check("a link to a unit that does not exist is refused", code(badLink) === "BAD_USER_INPUT", JSON.stringify(badLink));

  const current = asInput(grown.data.saveAcademicStructure);
  const renamed = await saveStructure({
    ...current,
    units: current.units.map((u) => (u.id === programme.id ? { ...u, name: "Smoke Licence Informatique" } : u)),
  });
  const afterRename = (await gql(linkQuery, { id: m1.id }, lib.token)).data?.user;
  check(
    "renaming a programme renames it on its members' records",
    !!renamed.data && afterRename?.unit?.name === "Smoke Licence Informatique" &&
      renamed.data.saveAcademicStructure.units.find((u) => u.id === programme.id)?.memberCount === 1,
    JSON.stringify({ renamed: message(renamed), afterRename }),
  );
  const pruned = await saveStructure({
    units: current.units.filter((u) => u.id !== programme.id),
    levels: current.levels.filter((l) => l.id !== level.id),
  });
  const afterPrune = (await gql(linkQuery, { id: m1.id }, lib.token)).data?.user;
  check(
    "removing a programme or level keeps its name on its members' records",
    !!pruned.data && afterPrune?.unit === null && afterPrune.academicLevel === null &&
      afterPrune.fieldOfStudy === "Smoke Licence Informatique" && afterPrune.level === level.name,
    JSON.stringify({ pruned: message(pruned), afterPrune }),
  );

  const bookRes = await gql(
    `mutation B($i: BookCreateInput!) { createBook(input: $i) { id available } }`,
    { i: { title: `Smoke Book ${stamp}`, isbn: `SMOKE${stamp}`, publishedAt: "2020-01-01", pageCount: 10, quantity: 1 } },
    admin.token,
  );
  const bookId = bookRes.data?.createBook.id;
  if (bookId) created.books.push(bookId);
  check("staff can create a book", !!bookId, message(bookRes));

  // ── Stored files: covers, served by id, copied in from outside addresses ─
  const origin = API_URL.replace(/\/graphql$/, "");
  const coverOf = async (id) => (await gql(`query B($id: ID!) { book(id: $id) { coverImage } }`, { id }, admin.token)).data?.book?.coverImage;
  const setCoverUrl = (coverImage, token = lib.token) =>
    gql(`mutation U($id: ID!, $i: BookUpdateInput!) { updateBook(id: $id, input: $i) { coverImage } }`, { id: bookId, i: { coverImage } }, token);
  const uploadCover = (image) =>
    gql(
      `mutation C($f: String!, $id: ID!) { uploadFile(file: $f, type: BOOK_COVER, id: $id) { url } }`,
      { f: `data:image/png;base64,${image.toString("base64")}`, id: bookId },
      lib.token,
    );

  const tall = await sharp({ create: { width: 1000, height: 2000, channels: 4, background: { r: 30, g: 80, b: 140, alpha: 0.5 } } }).png().toBuffer();
  const coverUp = await uploadCover(tall);
  const coverUrl = coverUp.data?.uploadFile.url;
  const coverRes = coverUrl ? await fetch(origin + coverUrl) : null;
  const coverBytes = coverRes?.ok ? Buffer.from(await coverRes.arrayBuffer()) : Buffer.alloc(0);
  const coverMeta = coverBytes.length ? await sharp(coverBytes).metadata() : null;
  check(
    "an uploaded cover is stored here and served as a JPEG within 800×1200",
    STORED.test(coverUrl ?? "") && (await coverOf(bookId)) === coverUrl &&
      coverMeta?.format === "jpeg" && coverMeta.width === 600 && coverMeta.height === 1200,
    JSON.stringify({ coverUp, status: coverRes?.status, meta: coverMeta && [coverMeta.format, coverMeta.width, coverMeta.height] }),
  );
  check(
    "a stored file is cached for good and cannot be sniffed as another type",
    /immutable/.test(coverRes?.headers.get("cache-control") ?? "") && coverRes?.headers.get("x-content-type-options") === "nosniff",
    JSON.stringify(Object.fromEntries(coverRes?.headers ?? [])),
  );
  const part = coverUrl ? await fetch(origin + coverUrl, { headers: { Range: "bytes=10-19" } }) : null;
  const partBytes = part ? Buffer.from(await part.arrayBuffer()) : Buffer.alloc(0);
  check(
    "a range of a stored file is served on its own",
    part?.status === 206 && part.headers.get("content-range") === `bytes 10-19/${coverBytes.length}` && partBytes.equals(coverBytes.subarray(10, 20)),
    JSON.stringify({ status: part?.status, range: part?.headers.get("content-range") }),
  );
  const past = coverUrl ? await fetch(origin + coverUrl, { headers: { Range: `bytes=${coverBytes.length}-` } }) : null;
  const unchanged = coverUrl ? await fetch(origin + coverUrl, { headers: { "If-None-Match": coverRes?.headers.get("etag") ?? "" } }) : null;
  check("...a range past the end is refused, and an unchanged file is not sent twice", past?.status === 416 && unchanged?.status === 304, JSON.stringify({ past: past?.status, unchanged: unchanged?.status }));

  const sameCover = await setCoverUrl(coverUrl);
  check("saving the book form with its cover unchanged keeps the cover", sameCover.data?.updateBook.coverImage === coverUrl, JSON.stringify(sameCover));
  const badCover = await setCoverUrl("javascript:alert(1)");
  check("a cover address that is not http(s) is refused", code(badCover) === "BAD_USER_INPUT", JSON.stringify(badCover));

  const secondUp = await uploadCover(await sharp({ create: { width: 200, height: 300, channels: 3, background: "#16a085" } }).png().toBuffer());
  const secondUrl = secondUp.data?.uploadFile.url;
  const oldGone = coverUrl ? (await fetch(origin + coverUrl)).status : 0;
  check("a new cover replaces the old one, which is deleted", STORED.test(secondUrl ?? "") && secondUrl !== coverUrl && oldGone === 404, JSON.stringify({ secondUp, oldGone }));

  const images = await startImageServer();
  const copyNow = (token = admin.token) =>
    gql(`mutation { copyRemoteImages { copied dropped failed remaining offline } }`, {}, token);
  const remote = `${images}/cover.png?isbn=${stamp}`;
  const toRemote = await setCoverUrl(remote);
  const secondGone = secondUrl ? (await fetch(origin + secondUrl)).status : 0;
  check("a cover found by ISBN lookup is kept as its address at first", toRemote.data?.updateBook.coverImage === remote && secondGone === 404, JSON.stringify({ toRemote, secondGone }));
  const libCopy = await copyNow(lib.token);
  check("only an admin starts copying outside images", code(libCopy) === "FORBIDDEN", JSON.stringify(libCopy));
  const copyRun = await copyNow();
  const copiedUrl = await coverOf(bookId);
  const copiedRes = STORED.test(copiedUrl ?? "") ? await fetch(origin + copiedUrl) : null;
  check(
    "an outside cover is copied into storage",
    !!copyRun.data && copiedRes?.status === 200 && copiedRes.headers.get("content-type") === "image/jpeg",
    JSON.stringify({ copyRun, copiedUrl }),
  );

  await setCoverUrl(`${images}/pixel.gif`);
  await copyNow();
  const afterPixel = await coverOf(bookId);
  await setCoverUrl(`${images}/missing.jpg`);
  await copyNow();
  const afterMissing = await coverOf(bookId);
  check("a one-pixel placeholder or a missing image is not kept as a cover", afterPixel === null && afterMissing === null, JSON.stringify({ afterPixel, afterMissing }));
  await setCoverUrl(`${images}/page`);
  const pageRun = await copyNow();
  const afterPage = await coverOf(bookId);
  check(
    "a web page in place of an image (a captive portal) is tried again later, not cleared",
    afterPage === `${images}/page` && pageRun.data?.copyRemoteImages.failed >= 1,
    JSON.stringify({ pageRun, afterPage }),
  );
  const noCover = await setCoverUrl(null);
  check("a cover can be removed", noCover.data?.updateBook.coverImage === null, JSON.stringify(noCover));

  const libStorage = await gql(`{ storageStatus { driver } }`, {}, lib.token);
  check("only an admin sees the storage settings", code(libStorage) === "FORBIDDEN", JSON.stringify(libStorage));
  const storage = await gql(`{ storageStatus { driver available usage { driver files bytes } remoteImages } }`, {}, admin.token);
  const st = storage.data?.storageStatus;
  check(
    "the storage settings show the driver and what is stored",
    st?.available.includes("LOCAL") && st.available.includes(st.driver) && st.usage.some((u) => u.files > 0 && u.bytes > 0),
    JSON.stringify(storage),
  );
  if (st && !st.available.includes("CLOUDINARY")) {
    const noCloud = await gql(`mutation { setStorageDriver(driver: CLOUDINARY) { driver } }`, {}, admin.token);
    check("Cloudinary cannot be chosen when the server has no CLOUDINARY_URL", code(noCloud) === "BAD_USER_INPUT", JSON.stringify(noCloud));
  }

  // ── E-books: upload, links, stamped copies, progress and bookmarks ───────
  {
    const bookFields = `id format quantity available ebookAccess watermark ebooks { id format label fileName pageCount size }`;
    const digitalRes = await gql(
      `mutation B($i: BookCreateInput!) { createBook(input: $i) { ${bookFields} } }`,
      { i: { title: `Smoke E-book ${stamp}`, isbn: `SMOKEE${stamp}`, publishedAt: "2020-01-01", pageCount: 3, quantity: 4, format: "DIGITAL" } },
      lib.token,
    );
    const digital = digitalRes.data?.createBook;
    if (digital) created.books.push(digital.id);
    check(
      "an e-book only has no copies, is read online only and stamped by default",
      digital?.format === "DIGITAL" && digital.quantity === 0 && digital.available === 0 && digital.ebookAccess === "ONLINE" && digital.watermark === true,
      JSON.stringify(digitalRes),
    );
    const borrowDigital = await gql(
      `mutation L($i: BorrowCreateInput!) { createBorrow(input: $i) { id } }`,
      { i: { userId: m1.id, bookId: digital?.id, dueDate: new Date(Date.now() + 3 * 86_400_000).toISOString() } },
      s1.token,
    );
    const reserveDigital = await gql(`mutation R($id: ID!) { createReservation(bookId: $id) { id } }`, { id: digital?.id }, s1.token);
    check(
      "an e-book only cannot be borrowed or reserved",
      code(borrowDigital) === "BAD_USER_INPUT" && code(reserveDigital) === "BAD_USER_INPUT",
      JSON.stringify({ borrowDigital, reserveDigital }),
    );

    const upload = async (bookId, bytes, token, name = "Smoke Book.pdf", label) => {
      const form = new FormData();
      if (label) form.set("label", label);
      form.set("file", new Blob([bytes], { type: "application/pdf" }), name);
      const res = await fetch(`${origin}/uploads/ebooks/${bookId}`, {
        method: "POST",
        body: form,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    const uploadedPdf = await makePdf(3);
    const anon = await upload(digital?.id, uploadedPdf, null);
    const byMember = await upload(digital?.id, uploadedPdf, s1.token);
    check("only library staff can upload an e-book", anon.status === 401 && byMember.status === 403, JSON.stringify({ anon, byMember }));
    const notPdf = await upload(digital?.id, Buffer.from("PK\x03\x04 not a book"), lib.token, "book.pdf");
    const locked = await upload(digital?.id, await makePdf(1, true), lib.token);
    const onPrint = await upload(bookId, uploadedPdf, lib.token);
    check(
      "a file that is not a PDF, a locked PDF, or a printed book's upload is refused",
      notPdf.status === 415 && locked.status === 422 && /locked/.test(locked.body?.error ?? "") && onPrint.status === 400,
      JSON.stringify({ notPdf, locked, onPrint }),
    );
    const uploaded = await upload(digital?.id, uploadedPdf, lib.token, "Tome 1 – Été.pdf", "Volume 1");
    const ebookList = (await gql(`query B($id: ID!) { book(id: $id) { ${bookFields} } }`, { id: digital?.id }, lib.token)).data?.book?.ebooks ?? [];
    const entry = ebookList[0];
    check(
      "an uploaded PDF is listed with its pages, size, label and name",
      uploaded.status === 201 && ebookList.length === 1 && entry.pageCount === 3 && entry.size === uploadedPdf.length &&
        entry.label === "Volume 1" && entry.fileName === "Tome 1 – Été.pdf",
      JSON.stringify({ uploaded, ebookList }),
    );
    const memberView = (await gql(`query B($id: ID!) { book(id: $id) { ebooks { fileName } } }`, { id: digital?.id }, s1.token)).data?.book?.ebooks;
    check("members do not see the uploaded file's name", memberView?.[0]?.fileName === null, JSON.stringify(memberView));

    const open = (token, download = false, id = entry?.id) =>
      gql(`mutation O($id: ID!, $d: Boolean) { openEbook(id: $id, download: $d) { url expiresAt } }`, { id, d: download }, token);
    const opened = await open(s1.token);
    const readUrl = opened.data?.openEbook.url;
    const readRes = readUrl ? await fetch(origin + readUrl) : null;
    const readBytes = readRes?.ok ? Buffer.from(await readRes.arrayBuffer()) : Buffer.alloc(0);
    const readPages = readBytes.length ? (await PDFDocument.load(readBytes)).getPageCount() : 0;
    check(
      "a member reads their own stamped copy, with their name and ID number on it",
      readRes?.status === 200 && readPages === 3 && !readBytes.equals(uploadedPdf) &&
        drawsText(readBytes, `SMK1-${stamp}`) && drawsText(readBytes, "Smoke M1") &&
        /no-store/.test(readRes.headers.get("cache-control") ?? "") && readRes.headers.get("content-disposition") === "inline",
      JSON.stringify({ opened, status: readRes?.status, pages: readPages, headers: Object.fromEntries(readRes?.headers ?? []) }),
    );
    const readPart = readUrl ? await fetch(origin + readUrl, { headers: { Range: "bytes=0-15" } }) : null;
    check(
      "a stamped copy is served in ranges, so a large book opens at once",
      readPart?.status === 206 && readPart.headers.get("content-range") === `bytes 0-15/${readBytes.length}`,
      JSON.stringify({ status: readPart?.status, range: readPart?.headers.get("content-range") }),
    );
    const otherReader = await open(s2.token);
    const otherBytes = otherReader.data ? Buffer.from(await (await fetch(origin + otherReader.data.openEbook.url)).arrayBuffer()) : Buffer.alloc(0);
    check("another member's copy carries their name instead", drawsText(otherBytes, m2.email) && !drawsText(otherBytes, `SMK1-${stamp}`), "");

    const fileId = readUrl?.split("?")[0].split("/").pop();
    const noToken = fileId ? (await fetch(`${origin}/files/${fileId}`)).status : 0;
    const forged = readUrl ? (await fetch(origin + readUrl.replace(/token=(.)/, (_, c) => `token=${c === "a" ? "b" : "a"}`))).status : 0;
    const elsewhere = readUrl && coverUrl ? (await fetch(origin + secondUrl + "?" + readUrl.split("?")[1])).status : 0;
    check("an e-book cannot be fetched without its link, with a forged one, or with another file's", noToken === 403 && forged === 403 && elsewhere !== 200, JSON.stringify({ noToken, forged, elsewhere }));
    const sessionAsLink = fileId ? (await fetch(`${origin}/files/${fileId}?token=${encodeURIComponent(s1.token)}`)).status : 0;
    check("...and a session token is not a reading link", sessionAsLink === 403, String(sessionAsLink));

    const onlineOnly = await open(s1.token, true);
    check("a book read online only cannot be downloaded", code(onlineOnly) === "FORBIDDEN", JSON.stringify(onlineOnly));
    const setBook = (input, token = lib.token) =>
      gql(`mutation U($id: ID!, $i: BookUpdateInput!) { updateBook(id: $id, input: $i) { ${bookFields} } }`, { id: digital?.id, i: input }, token);
    await setBook({ ebookAccess: "DOWNLOAD", watermark: false });
    const dl = await open(s1.token, true);
    const dlRes = dl.data ? await fetch(origin + dl.data.openEbook.url) : null;
    const dlBytes = dlRes?.ok ? Buffer.from(await dlRes.arrayBuffer()) : Buffer.alloc(0);
    check(
      "a downloadable book downloads as a named attachment; unstamped, it is the file as uploaded",
      dlRes?.status === 200 && dlBytes.equals(uploadedPdf) &&
        /^attachment; filename="Smoke E-book \d+ - Volume 1\.pdf"; filename\*=UTF-8''/.test(dlRes.headers.get("content-disposition") ?? ""),
      JSON.stringify({ dl, status: dlRes?.status, disposition: dlRes?.headers.get("content-disposition") }),
    );
    const readAsDownload = readUrl ? (await fetch(origin + readUrl)).headers.get("content-disposition") : null;
    check("a reading link never turns into a download", readAsDownload === "inline", String(readAsDownload));

    const progress = (position, fraction, token = s1.token) =>
      gql(
        `mutation P($id: ID!, $p: String!, $f: Float!) { saveReadingProgress(ebookFileId: $id, position: $p, fraction: $f) { position fraction } }`,
        { id: entry?.id, p: position, f: fraction },
        token,
      );
    await progress("2", 0.5);
    const pastEnd = await progress("9", 1);
    const mine = (await gql(`query E($id: ID!) { ebookFile(id: $id) { myProgress { position fraction } } }`, { id: entry?.id }, s1.token)).data?.ebookFile;
    const theirs = (await gql(`query E($id: ID!) { ebookFile(id: $id) { myProgress { position } } }`, { id: entry?.id }, s2.token)).data?.ebookFile;
    const shelfOfMine = (await gql(`{ continueReading { position ebookFile { id book { title } } } }`, {}, s1.token)).data?.continueReading;
    check(
      "reading progress is kept per reader, within the book's pages, and listed to continue",
      mine?.myProgress?.position === "2" && mine.myProgress.fraction === 0.5 && code(pastEnd) === "BAD_USER_INPUT" &&
        theirs?.myProgress === null && shelfOfMine?.[0]?.ebookFile.id === entry?.id,
      JSON.stringify({ mine, pastEnd: code(pastEnd), theirs, shelfOfMine }),
    );
    const reading = (token) =>
      gql(
        `query H($s: String) { readingHistory(search: $s) { position fraction startedAt updatedAt user { id } ebookFile { id } }
           readingHistoryCount(search: $s) }`,
        { s: m1.email },
        token,
      );
    const deskReading = await reading(lib.token);
    const readerReading = await reading(s1.token);
    const row = deskReading.data?.readingHistory[0];
    check(
      "staff see who read which e-book, how far and since when; members cannot",
      deskReading.data?.readingHistory.length === 1 && deskReading.data.readingHistoryCount === 1 &&
        row.user.id === m1.id && row.ebookFile.id === entry?.id && row.position === "2" &&
        new Date(row.startedAt) <= new Date(row.updatedAt) && code(readerReading) === "FORBIDDEN",
      JSON.stringify({ deskReading, readerReading }),
    );
    const mark = await gql(
      `mutation B($id: ID!) { addBookmark(ebookFileId: $id, position: "3", label: "  Chapter 2  ") { id label position } }`,
      { id: entry?.id },
      s1.token,
    );
    const markId = mark.data?.addBookmark.id;
    const stolen = await gql(`mutation R($id: ID!) { removeBookmark(id: $id) }`, { id: markId }, s2.token);
    const marks = (await gql(`query E($id: ID!) { ebookFile(id: $id) { myBookmarks { id label position } } }`, { id: entry?.id }, s1.token)).data?.ebookFile?.myBookmarks;
    const unmarked = await gql(`mutation R($id: ID!) { removeBookmark(id: $id) }`, { id: markId }, s1.token);
    check(
      "a reader's bookmarks are theirs alone to see and remove",
      mark.data?.addBookmark.label === "Chapter 2" && stolen.data?.removeBookmark === false && marks?.length === 1 && unmarked.data?.removeBookmark === true,
      JSON.stringify({ mark, stolen, marks, unmarked }),
    );

    // ── EPUB: checked by its package, stamped per chapter, placed by CFI ──
    {
      const removeFile = (id) => gql(`mutation R($id: ID!) { removeEbookFile(id: $id) { id } }`, { id }, lib.token);
      const notEpub = await upload(digital?.id, Buffer.from(zipSync({ "hello.txt": strToU8("not a book") })), lib.token, "book.epub");
      const drm = await upload(digital?.id, await makeEpub({ encryption: "http://www.w3.org/2001/04/xmlenc#aes128-cbc" }), lib.token, "drm.epub");
      const broken = await upload(digital?.id, await makeEpub({ container: false }), lib.token, "broken.epub");
      check(
        "a ZIP that is not an EPUB, a DRM-locked EPUB, or one with no container is refused",
        notEpub.status === 415 && drm.status === 422 && /DRM/.test(drm.body?.error ?? "") && broken.status === 422,
        JSON.stringify({ notEpub, drm, broken }),
      );
      const fonts = await upload(digital?.id, await makeEpub({ encryption: "http://www.idpf.org/2008/embedding" }), lib.token, "fonts.epub");
      check("an EPUB whose only encryption is font obfuscation is taken", fonts.status === 201 && fonts.body?.format === "EPUB", JSON.stringify(fonts));
      if (fonts.body?.id) await removeFile(fonts.body.id);

      const epubBytes = await makeEpub();
      const epubUp = await upload(digital?.id, epubBytes, lib.token, "Le Été.epub", "Volume 2");
      const listed = (await gql(`query B($id: ID!) { book(id: $id) { ${bookFields} } }`, { id: digital?.id }, lib.token)).data?.book?.ebooks ?? [];
      const epubEntry = listed.find((e) => e.id === epubUp.body?.id);
      check(
        "an uploaded EPUB is listed as one, with no page count",
        epubUp.status === 201 && epubUp.body.format === "EPUB" && epubUp.body.pageCount === null &&
          epubEntry?.format === "EPUB" && epubEntry.pageCount === null && epubEntry.label === "Volume 2" && epubEntry.size === epubBytes.length,
        JSON.stringify({ epubUp, listed }),
      );

      await setBook({ watermark: true });
      const epubLink = (await open(s1.token, false, epubEntry?.id)).data?.openEbook.url;
      const epubRes = epubLink ? await fetch(origin + epubLink) : null;
      const stamped = epubRes?.ok ? Buffer.from(await epubRes.arrayBuffer()) : Buffer.alloc(0);
      let copy = {};
      try {
        copy = unzipEpub(stamped);
      } catch {
        // Reported below.
      }
      const chapterText = (name) => (copy[name] ? strFromU8(copy[name]) : "");
      const first = chapterText("OEBPS/Text/chapé-1.xhtml");
      const second = chapterText("OEBPS/Text/chap2.xhtml");
      const stampCount = (text) => text.split('class="libroware-copy"').length - 1;
      const sourceFiles = unzipEpub(epubBytes);
      check(
        "a member reads their own stamped EPUB: each chapter opens and ends with their name and ID number",
        epubRes?.status === 200 && epubRes.headers.get("content-type") === "application/epub+zip" &&
          stampCount(first) === 2 && stampCount(second) === 2 && first.includes(`SMK1-${stamp}`) && first.includes("Smoke M1") &&
          XMLValidator.validate(first) === true && XMLValidator.validate(second) === true &&
          !chapterText("OEBPS/nav.xhtml").includes("libroware-copy") &&
          Buffer.from(copy["OEBPS/Images/pic.png"] ?? []).equals(Buffer.from(sourceFiles["OEBPS/Images/pic.png"])),
        JSON.stringify({ status: epubRes?.status, type: epubRes?.headers.get("content-type"), names: Object.keys(copy), first: first.slice(0, 600) }),
      );
      check(
        "...and is still an EPUB: \"mimetype\" first and uncompressed",
        stamped.length > 64 && stamped.readUInt32LE(0) === 0x04034b50 && stamped.readUInt16LE(8) === 0 &&
          stamped.toString("latin1", 30, 38) === "mimetype" &&
          stamped.toString("latin1", 38 + stamped.readUInt16LE(28), 58 + stamped.readUInt16LE(28)) === "application/epub+zip",
        stamped.subarray(0, 64).toString("latin1"),
      );
      const theirEpubLink = (await open(s2.token, false, epubEntry?.id)).data?.openEbook.url;
      const theirCopy = theirEpubLink ? unzipEpub(Buffer.from(await (await fetch(origin + theirEpubLink)).arrayBuffer())) : {};
      const theirChapter = theirCopy["OEBPS/Text/chap2.xhtml"] ? strFromU8(theirCopy["OEBPS/Text/chap2.xhtml"]) : "";
      check("another member's EPUB carries their name instead", theirChapter.includes(m2.email) && !theirChapter.includes(`SMK1-${stamp}`), theirChapter.slice(0, 600));

      const epubDl = (await open(s1.token, true, epubEntry?.id)).data?.openEbook.url;
      const epubDlRes = epubDl ? await fetch(origin + epubDl) : null;
      const epubDlBytes = epubDlRes?.ok ? Buffer.from(await epubDlRes.arrayBuffer()) : Buffer.alloc(0);
      check(
        "a downloaded EPUB is the reader's stamped copy, named .epub",
        epubDlRes?.status === 200 && epubDlBytes.equals(stamped) &&
          /^attachment; filename="Smoke E-book \d+ - Volume 2\.epub"/.test(epubDlRes.headers.get("content-disposition") ?? ""),
        JSON.stringify({ status: epubDlRes?.status, disposition: epubDlRes?.headers.get("content-disposition") }),
      );

      const fixedUp = await upload(digital?.id, await makeEpub({ fixed: true }), lib.token, "fixed.epub");
      const fixedLink = fixedUp.body?.id ? (await open(s1.token, false, fixedUp.body.id)).data?.openEbook.url : null;
      const fixedCopy = fixedLink ? unzipEpub(Buffer.from(await (await fetch(origin + fixedLink)).arrayBuffer())) : {};
      const fixedChapter = fixedCopy["OEBPS/Text/chap2.xhtml"] ? strFromU8(fixedCopy["OEBPS/Text/chap2.xhtml"]) : "";
      check(
        "a fixed-layout EPUB is stamped once, at the foot of each page",
        stampCount(fixedChapter) === 1 && /position:absolute;[^"]*bottom:/.test(fixedChapter),
        fixedChapter.slice(0, 800),
      );
      if (fixedUp.body?.id) await removeFile(fixedUp.body.id);

      const place = (position, token = s1.token) =>
        gql(
          `mutation P($id: ID!, $p: String!, $f: Float!) { saveReadingProgress(ebookFileId: $id, position: $p, fraction: $f) { position fraction } }`,
          { id: epubEntry?.id, p: position, f: 0.3 },
          token,
        );
      const cfi = "epubcfi(/6/4!/4/2/1:12)";
      const atCfi = await place(cfi);
      const asPage = await place("2");
      const junk = await place("epubcfi(/6/4!/4/2/1:12");
      const epubMark = await gql(
        `mutation B($id: ID!, $p: String!) { addBookmark(ebookFileId: $id, position: $p, label: "Deux") { position } }`,
        { id: epubEntry?.id, p: cfi },
        s1.token,
      );
      check(
        "a place in an EPUB is a CFI: saved and bookmarked as one; a page number or a broken CFI is refused",
        atCfi.data?.saveReadingProgress.position === cfi && code(asPage) === "BAD_USER_INPUT" && code(junk) === "BAD_USER_INPUT" &&
          epubMark.data?.addBookmark.position === cfi,
        JSON.stringify({ atCfi, asPage: code(asPage), junk: code(junk), epubMark }),
      );

      await setBook({ watermark: false });
      if (epubEntry) await removeFile(epubEntry.id);
    }

    const toPrint = await setBook({ format: "PHYSICAL", quantity: 1 });
    check("a book with e-book files cannot become print only", code(toPrint) === "BAD_USER_INPUT", JSON.stringify(toPrint));
    const both = await setBook({ format: "BOTH", quantity: 2 });
    check("an e-book can gain printed copies", both.data?.updateBook.format === "BOTH" && both.data.updateBook.quantity === 2 && both.data.updateBook.available === 2, JSON.stringify(both));
    const lent = await gql(
      `mutation L($i: BorrowCreateInput!) { createBorrow(input: $i) { id } }`,
      { i: { userId: m1.id, bookId: digital?.id, dueDate: new Date(Date.now() + 3 * 86_400_000).toISOString() } },
      lib.token,
    );
    const more = await setBook({ quantity: 3 });
    const tooFew = await setBook({ format: "DIGITAL" });
    check(
      "adding a copy puts it on the shelf, and copies on loan keep a book in print",
      !!lent.data && more.data?.updateBook.quantity === 3 && more.data.updateBook.available === 2 && code(tooFew) === "BAD_USER_INPUT",
      JSON.stringify({ lent: message(lent), more, tooFew }),
    );
    if (lent.data) await gql(`mutation R($id: ID!) { returnBook(id: $id) { id } }`, { id: lent.data.createBorrow.id }, lib.token);

    await gql(`mutation D($id: ID!) { deleteBook(id: $id) { id } }`, { id: digital?.id }, lib.token);
    const afterDelete = readUrl ? (await fetch(origin + readUrl)).status : 0;
    check("a link stops working as soon as its book is withdrawn", afterDelete === 403, String(afterDelete));
    await gql(`mutation R($id: ID!) { restoreBook(id: $id) { id } }`, { id: digital?.id }, admin.token);
    const removed = await gql(`mutation R($id: ID!) { removeEbookFile(id: $id) { ebooks { id } } }`, { id: entry?.id }, lib.token);
    const fileGone = await prisma.storedFile.findUnique({ where: { id: fileId ?? "" } });
    check(
      "removing an e-book file deletes it, with readers' progress and bookmarks",
      removed.data?.removeEbookFile.ebooks.length === 0 && fileGone === null && (await prisma.readingProgress.count({ where: { ebookFileId: entry?.id } })) === 0,
      JSON.stringify({ removed, fileGone }),
    );
  }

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

  // ── A role change or a deletion applies to sessions already open ─────────
  // The token says who signed in; what they may do is read from the account
  // on every request, so nobody keeps powers taken away from them.
  const setRole = (id, role) =>
    gql(`mutation U($id: ID!, $r: Role!) { updateUser(id: $id, input: { role: $r }) { role } }`, { id, r: role }, admin.token);
  const staffOnly = () => gql(`{ borrowsCount(status: PENDING_APPROVAL) }`, {}, lib.token);
  const libStream = await listen(lib.token);
  /** Lets events in flight arrive, then sets them all aside. */
  const drain = async (stream, ms = 500) => {
    await stream.next(() => false, ms);
    while ((await stream.next(() => true, 0)).hit);
  };
  try {
    await libStream.next((e) => e.event === "ready");
    const asStaff = await staffOnly();
    const demotedTo = await setRole(lib.user.id, "USER");
    const asMember = await staffOnly();
    check(
      "a librarian made a member loses staff access at once, with the same session",
      typeof asStaff.data?.borrowsCount === "number" && demotedTo.data?.updateUser.role === "USER" && code(asMember) === "FORBIDDEN",
      JSON.stringify({ asStaff, demotedTo, asMember }),
    );
    // Their open screen stops hearing about other members' records...
    await drain(libStream);
    await updateUser(m2.id, { phone: "699 00 00 01" });
    const hidden = await libStream.next((e) => e.event === "change", 1500);
    // ...and hears about them again once the role is given back.
    await setRole(lib.user.id, "LIBRARIAN");
    const asStaffAgain = await staffOnly();
    await drain(libStream);
    await updateUser(m2.id, { phone: "699 00 00 02" });
    const shown = await libStream.next((e) => e.event === "change" && e.models.includes("User"), 3000);
    check(
      "...their open screens stop receiving staff updates, and a role given back applies at once too",
      hidden.hit === null && typeof asStaffAgain.data?.borrowsCount === "number" && !!shown.hit,
      JSON.stringify({ hidden, asStaffAgain, shown }),
    );
  } finally {
    libStream.close();
  }

  const m3 = await makeMember(3);
  const s3 = await login(m3.email, memberPw);
  const goneStream = await listen(s3.token);
  await goneStream.next((e) => e.event === "ready");
  const alive = await gql(`{ continueReading { position } }`, {}, s3.token);
  await gql(`mutation D($id: ID!) { deleteUser(id: $id) { id } }`, { id: m3.id }, admin.token);
  const gone = await gql(`{ continueReading { position } }`, {}, s3.token);
  const streamClosed = await goneStream.closes();
  goneStream.close();
  const reopened = await listen(s3.token);
  reopened.close();
  check(
    "a deleted account's session stops working at once, its open screens included",
    Array.isArray(alive.data?.continueReading) && code(gone) === "UNAUTHENTICATED" && streamClosed && reopened.status === 401,
    JSON.stringify({ alive, gone, streamClosed, reopened: reopened.status }),
  );

  // ── Accounts without an email, and accounts switched off ─────────────────
  // Members imported from a list often have only a matricule, and sign in with it.
  const signIn = (identifier, password) =>
    gql(`mutation L($i: LoginInput!) { login(input: $i) { token user { id email } } }`, { i: { identifier, password } });
  const bareMatricule = `SMKB-${stamp}`;
  const bare = await gql(
    `mutation C($i: UserCreateInput!) { createUser(input: $i) { id email matricule } }`,
    { i: { password: memberPw, firstName: "Smoke", lastName: "Bare", matricule: bareMatricule, requiresPasswordChange: false } },
    admin.token,
  );
  const bareId = bare.data?.createUser.id;
  if (!bareId) throw new Error(`creating a member without an email failed: ${message(bare)}`);
  created.users.push(bareId);
  check("a member can be created with a matricule and no email", bare.data.createUser.email === null, JSON.stringify(bare));
  const byMatriculeLogin = await signIn(` ${bareMatricule.toLowerCase().replace("-", " -")} `, memberPw);
  check(
    "they sign in with their matricule, whatever its case and spacing",
    byMatriculeLogin.data?.login.user.id === bareId,
    JSON.stringify(byMatriculeLogin),
  );
  const byEmailCase = await signIn(m1.email.toUpperCase(), memberPw);
  check("...and others with their email, whatever its case", byEmailCase.data?.login.user.id === m1.id, JSON.stringify(byEmailCase));
  const nothing = await createUser({ category: "VISITOR", password: memberPw, firstName: "No", lastName: "Login" });
  if (nothing.data) created.users.push(nothing.data.createUser.id);
  check("an account needs an email or a matricule", code(nothing) === "BAD_USER_INPUT", JSON.stringify(nothing));
  // m2 is a visitor by now: no matricule, so the email is all they sign in with.
  const dropEmail = await updateUser(m2.id, { email: null });
  const strand = await updateUser(bareId, { category: "VISITOR" });
  check(
    "...and keeps one: a change that would leave neither is refused",
    code(dropEmail) === "BAD_USER_INPUT" && code(strand) === "BAD_USER_INPUT",
    JSON.stringify({ dropEmail, strand }),
  );

  const setInactive = (id, inactive, token = admin.token) =>
    gql(
      `mutation S($id: ID!, $x: Boolean!) { setUserInactive(id: $id, inactive: $x) { id inactiveAt } }`,
      { id, x: inactive },
      token,
    );
  const byMember = await setInactive(m2.id, true, s1.token);
  const libOnStaff = await setInactive(admin.user.id, true, lib.token);
  check(
    "members cannot switch accounts off, nor librarians staff ones",
    code(byMember) === "FORBIDDEN" && code(libOnStaff) === "FORBIDDEN",
    JSON.stringify({ byMember, libOnStaff }),
  );
  const selfOff = await setInactive(admin.user.id, true);
  check("nobody switches off their own account", code(selfOff) === "BAD_USER_INPUT", JSON.stringify(selfOff));

  const bareSession = byMatriculeLogin.data.login.token;
  const bareStream = await listen(bareSession);
  await bareStream.next((e) => e.event === "ready");
  const off = await setInactive(bareId, true, lib.token);
  const afterOff = await gql(`{ continueReading { position } }`, {}, bareSession);
  const offClosed = await bareStream.closes();
  bareStream.close();
  check(
    "switching an account off ends its sessions at once, open screens included",
    !!off.data?.setUserInactive.inactiveAt && code(afterOff) === "UNAUTHENTICATED" && offClosed,
    JSON.stringify({ off, afterOff, offClosed }),
  );
  const offLogin = await signIn(bareMatricule, memberPw);
  check("...it cannot sign in, and is told why once the password is right", !offLogin.data && /inactive/.test(message(offLogin)), message(offLogin));
  const offLoan = await gql(
    `mutation L($i: BorrowCreateInput!) { createBorrow(input: $i) { id } }`,
    { i: { userId: bareId, bookId, dueDate: new Date(Date.now() + 7 * 86_400_000).toISOString() } },
    admin.token,
  );
  check("...and the desk cannot lend to it", !offLoan.data && /inactive/.test(message(offLoan)), JSON.stringify(offLoan));
  const listed = (status) =>
    gql(
      `query U($s: String, $st: MemberStatus) { users(search: $s, status: $st, take: 5) { id inactiveAt } usersCount(search: $s, status: $st) }`,
      { s: bareMatricule, st: status },
      lib.token,
    );
  const [activeOnes, inactiveOnes, everyone] = await Promise.all([listed("ACTIVE"), listed("INACTIVE"), listed(null)]);
  check(
    "staff list active and inactive accounts apart",
    activeOnes.data?.usersCount === 0 &&
      inactiveOnes.data?.usersCount === 1 &&
      inactiveOnes.data.users[0].id === bareId &&
      everyone.data?.usersCount === 1,
    JSON.stringify({ activeOnes, inactiveOnes, everyone }),
  );
  const on = await setInactive(bareId, false, lib.token);
  const onLogin = await signIn(bareMatricule, memberPw);
  check(
    "switched back on, the account signs in again",
    on.data?.setUserInactive.inactiveAt === null && !!onLogin.data?.login.token,
    JSON.stringify({ on, onLogin: message(onLogin) }),
  );

  // A password the library sets must be changed, and stops working if it never is.
  const passwordDays = (await gql(`{ institution { initialPasswordDays } }`)).data?.institution.initialPasswordDays;
  const firstPw = aPassword();
  const issue = () =>
    gql(
      `mutation U($id: ID!, $i: UserUpdateInput!) { updateUser(id: $id, input: $i) { requiresPasswordChange passwordExpiresAt } }`,
      { id: bareId, i: { password: firstPw } },
      lib.token,
    );
  const issued = await issue();
  const lastsDays = (Date.parse(issued.data?.updateUser.passwordExpiresAt ?? "") - Date.now()) / 86_400_000;
  check(
    "a password set by staff must be changed, and lapses after the days the library chose",
    issued.data?.updateUser.requiresPasswordChange === true && Math.abs(lastsDays - passwordDays) < 0.01,
    JSON.stringify({ issued, passwordDays }),
  );
  await prisma.user.update({ where: { id: bareId }, data: { passwordExpiresAt: new Date(Date.now() - 60_000) } });
  const lapsed = await signIn(bareMatricule, firstPw);
  check("...past that date it no longer signs in, and says why", !lapsed.data && /expired/.test(message(lapsed)), message(lapsed));
  await issue();
  const fresh = await signIn(bareMatricule, firstPw);
  const changed = fresh.data
    ? await gql(
        `mutation U($id: ID!) { updateUser(id: $id, input: { password: "${ownPw}" }) { requiresPasswordChange } }`,
        { id: bareId },
        fresh.data.login.token,
      )
    : null;
  const bareRow = await prisma.user.findUnique({ where: { id: bareId }, select: { passwordExpiresAt: true } });
  check(
    "...a new one from the library works, and the member's own password has no deadline",
    !!fresh.data && changed?.data?.updateUser.requiresPasswordChange === false && bareRow.passwordExpiresAt === null,
    JSON.stringify({ fresh: message(fresh), changed, bareRow }),
  );

  // ── Password change needs the current password ───────────────────────────
  const noCurrent = await gql(
    `mutation U($id: ID!) { updateUser(id: $id, input: { password: "${newPw}" }) { id } }`,
    { id: m1.id },
    s1.token,
  );
  check("changing your password requires the current one", message(noCurrent) === "Current password is incorrect", message(noCurrent));

  const withCurrent = await gql(
    `mutation U($id: ID!) { updateUser(id: $id, input: { password: "${newPw}", currentPassword: "${memberPw}" }) { id } }`,
    { id: m1.id },
    s1.token,
  );
  check("...and works with it", !!withCurrent.data, message(withCurrent));

  // ── Library rules: public to read, admin-only to change ──────────────────
  const rulesQuery = `{ institution { configured name finesEnabled fineRatePerDay currency initialPasswordDays
    loanRules { category loanDays maxLoans maxRenewals } } }`;
  const publicRules = await gql(rulesQuery);
  check("the institution's settings are readable signed out", typeof publicRules.data?.institution?.finesEnabled === "boolean", JSON.stringify(publicRules));
  const original = publicRules.data.institution;
  const setRules = (input, token = admin.token) =>
    gql(
      `mutation U($i: LibraryRulesInput!) { updateLibraryRules(input: $i) {
         finesEnabled fineRatePerDay initialPasswordDays loanRules { category loanDays maxLoans maxRenewals } } }`,
      { i: input },
      token,
    );
  created.restoreRules = () =>
    setRules({
      finesEnabled: original.finesEnabled,
      fineRatePerDay: original.fineRatePerDay,
      initialPasswordDays: original.initialPasswordDays,
      loanRules: original.loanRules,
    });
  check(
    "every member category has loan rules",
    ["STUDENT", "TEACHER", "STAFF", "VISITOR"].every((c) => original.loanRules?.some((r) => r.category === c)),
    JSON.stringify(original.loanRules),
  );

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
  const badLoan = await setRules({ loanRules: [{ category: "STUDENT", loanDays: 0, maxLoans: 3, maxRenewals: 1 }] });
  check("a loan period of zero days is refused", code(badLoan) === "BAD_USER_INPUT", JSON.stringify(badLoan));
  const [noDays, tooManyDays] = await Promise.all([setRules({ initialPasswordDays: 0 }), setRules({ initialPasswordDays: 366 })]);
  const fortyFive = await setRules({ initialPasswordDays: 45 });
  check(
    "first passwords last 1 to 365 days, as the admin sets",
    code(noDays) === "BAD_USER_INPUT" && code(tooManyDays) === "BAD_USER_INPUT" && fortyFive.data?.updateLibraryRules.initialPasswordDays === 45,
    JSON.stringify({ noDays, tooManyDays, fortyFive }),
  );

  // ── Logo: admin-only, stored as a trimmed PNG ────────────────────────────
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
  const q = `query R($b: ID!) { bookReviews(bookId: $b) { userEmail mine } }`;
  const seenByOther = await gql(q, { b: bookId }, s2.token);
  const seenByAuthor = await gql(q, { b: bookId }, s1.token);
  check(
    "review emails are hidden from other members",
    seenByOther.data?.bookReviews[0]?.userEmail === "" && seenByAuthor.data?.bookReviews[0]?.userEmail === m1.email,
    JSON.stringify({ seenByOther, seenByAuthor }),
  );
  // Members without an email still find their own review.
  check(
    "a review says whether the reader wrote it",
    seenByAuthor.data?.bookReviews[0]?.mine === true && seenByOther.data?.bookReviews[0]?.mine === false,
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

  // ── Loan rules: period, books at once, renewals ──────────────────────────
  // m1 is a student; m2 became a visitor above.
  const rule = (category, loanDays, maxLoans, maxRenewals) => ({ category, loanDays, maxLoans, maxRenewals });
  const withRules = (...changed) =>
    original.loanRules.map((r) => changed.find((c) => c.category === r.category) ?? rule(r.category, r.loanDays, r.maxLoans, r.maxRenewals));
  const rulesSet = await setRules({ loanRules: withRules(rule("STUDENT", 10, 2, 1)) });
  check(
    "an admin can change a category's loan rules",
    rulesSet.data?.updateLibraryRules.loanRules.some((r) => r.category === "STUDENT" && r.loanDays === 10 && r.maxLoans === 2),
    JSON.stringify(rulesSet),
  );

  const makeBook = async (n, quantity) => {
    const r = await gql(
      `mutation B($i: BookCreateInput!) { createBook(input: $i) { id } }`,
      { i: { title: `Smoke Loans ${n} ${stamp}`, isbn: `SMOKE${n}${stamp}`, publishedAt: "2020-01-01", pageCount: 10, quantity } },
      admin.token,
    );
    if (!r.data) throw new Error(`createBook failed: ${message(r)}`);
    created.books.push(r.data.createBook.id);
    return r.data.createBook.id;
  };
  const shelf = await makeBook("A", 5);
  const single = await makeBook("C", 1);
  const borrow = (userId, bookId, days, token) =>
    gql(
      `mutation L($i: BorrowCreateInput!) { createBorrow(input: $i) { id status dueDate } }`,
      { i: { userId, bookId, dueDate: new Date(Date.now() + days * 86_400_000).toISOString() } },
      token,
    );
  const renew = (id, token) => gql(`mutation R($id: ID!) { renewBorrow(id: $id) { id dueDate renewals status } }`, { id }, token);

  const tooLong = await borrow(m1.id, shelf, 13, s1.token);
  check("a member cannot ask for longer than their loan period", code(tooLong) === "BAD_USER_INPUT", JSON.stringify(tooLong));

  const asked = await borrow(m1.id, shelf, 10, s1.token);
  const loanA = asked.data?.createBorrow;
  check("...but can within it", loanA?.status === "PENDING_APPROVAL", JSON.stringify(asked));
  await gql(`mutation A($id: ID!) { approveBorrow(id: $id) { id } }`, { id: loanA?.id }, admin.token);

  const deskLoan = await borrow(m1.id, single, 7, admin.token);
  const loanC = deskLoan.data?.createBorrow;
  const third = await borrow(m1.id, shelf, 5, s1.token);
  check(
    "a member cannot hold more books than their category allows",
    loanC?.status === "BORROWED" && code(third) === "BAD_USER_INPUT",
    JSON.stringify({ deskLoan, third }),
  );
  const deskThird = await borrow(m1.id, shelf, 5, admin.token);
  check("...and the desk cannot lend them more either", code(deskThird) === "BAD_USER_INPUT", JSON.stringify(deskThird));
  const held = await gql(`query U($id: ID!) { user(id: $id) { heldLoanCount loanRule { maxLoans } } }`, { id: m1.id }, s1.token);
  check(
    "members see how many books they hold against their limit",
    held.data?.user.heldLoanCount === 2 && held.data.user.loanRule.maxLoans === 2,
    JSON.stringify(held),
  );

  const renewed = await renew(loanA?.id, s1.token);
  const gained = (new Date(renewed.data?.renewBorrow.dueDate) - new Date(loanA?.dueDate)) / 86_400_000;
  check(
    "a member can renew their loan by one loan period",
    renewed.data?.renewBorrow.renewals === 1 && gained >= 10 && gained < 11,
    JSON.stringify({ renewed, gained }),
  );
  const again = await renew(loanA?.id, s1.token);
  check("...only as many times as their category allows", code(again) === "BAD_USER_INPUT", JSON.stringify(again));
  const notTheirs = await renew(loanA?.id, s2.token);
  check("a member cannot renew someone else's loan", code(notTheirs) === "FORBIDDEN", JSON.stringify(notTheirs));

  await gql(`mutation R($b: ID!) { createReservation(bookId: $b) { id } }`, { b: single }, s2.token);
  const waited = await renew(loanC?.id, s1.token);
  check("a member cannot renew a book someone is waiting for", code(waited) === "BAD_USER_INPUT", JSON.stringify(waited));

  const deskRenew = await renew(loanC?.id, admin.token);
  const deskExtend = await gql(
    `mutation U($id: ID!, $i: BorrowUpdateInput!) { updateBorrow(id: $id, input: $i) { renewals } }`,
    { id: loanC?.id, i: { dueDate: new Date(Date.now() + 40 * 86_400_000).toISOString() } },
    admin.token,
  );
  check(
    "the desk can renew any loan, and its extensions count as renewals",
    deskRenew.data?.renewBorrow.renewals === 1 && deskExtend.data?.updateBorrow.renewals === 2,
    JSON.stringify({ deskRenew, deskExtend }),
  );

  await prisma.borrow.update({ where: { id: loanA.id }, data: { dueDate: new Date(Date.now() - 86_400_000) } });
  await setRules({ loanRules: withRules(rule("STUDENT", 10, 2, 5)) });
  const late = await renew(loanA?.id, s1.token);
  check("a member cannot renew an overdue loan", code(late) === "BAD_USER_INPUT" && /overdue/.test(message(late)), JSON.stringify(late));

  await setRules({ loanRules: withRules(rule("VISITOR", 7, 0, 0)) });
  const closed = await borrow(m2.id, shelf, 3, admin.token);
  check("a category with no books allowed cannot borrow at all", code(closed) === "BAD_USER_INPUT", JSON.stringify(closed));

  // ── The desk's lists: searched and sorted on the server ──────────────────
  const loansOf = (vars, token = lib.token) =>
    gql(
      `query B($s: String, $st: [BorrowStatus!], $o: BorrowOrder) {
         borrows(search: $s, statuses: $st, order: $o, take: 50) { id status borrowedAt dueDate user { id } }
         borrowsCount(search: $s, statuses: $st) }`,
      vars,
      token,
    );
  // Every word has to match: a first name and an address, across fields.
  const out = await loansOf({ s: `smoke ${m1.email}`, st: ["BORROWED", "OVERDUE"], o: "DUE" });
  check(
    "staff find a member's loans by name and address, latest due date last, overdue ones marked",
    out.data?.borrows.map((b) => b.id).join() === [loanA?.id, loanC?.id].join() &&
      out.data.borrows[0].status === "OVERDUE" && out.data.borrowsCount === 2,
    JSON.stringify(out),
  );
  const oldest = await loansOf({ s: m1.email, o: "OLDEST" });
  const times = oldest.data?.borrows.map((b) => new Date(b.borrowedAt).getTime()) ?? [];
  const nobody = await loansOf({ s: `${m1.email} ${m2.email}` });
  const asMember = await loansOf({ s: m1.email }, s1.token);
  check(
    "...oldest first when asked, nothing when the words match no single loan, and members are refused",
    times.length >= 2 && times.every((t, i) => i === 0 || times[i - 1] <= t) &&
      oldest.data.borrowsCount === times.length && nobody.data?.borrows.length === 0 && code(asMember) === "FORBIDDEN",
    JSON.stringify({ oldest, nobody, asMember }),
  );
  // ── Import centre: a list of members, checked, run and reported ──────────
  // The run includes a year rollover, which switches off every active student
  // missing from the list; cleanup switches the ones this check did not create
  // back on. Column headings learnt here are forgotten secondStart.
  created.importColumns = await prisma.importColumn.findMany();
  const IMPORTS = API_URL.replace(/\/graphql$/, "/imports");
  const uploadList = async (bytes, name, token = admin.token) => {
    const form = new FormData();
    form.append("file", new Blob([bytes]), name);
    const res = await fetch(`${IMPORTS}/members`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
    const body = await res.json().catch(() => ({}));
    if (body.id) created.imports.push(body.id);
    return { status: res.status, ...body };
  };
  const fetchImportFile = (path, token = admin.token) => fetch(`${IMPORTS}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const JOB = `id status sheet headerRow sheetNames rowCount excludedCount total processed created updated skipped failed deactivated
    hasCredentials error columns { index letter heading field samples } options { category passwordMode passwordPattern rollover }`;
  const getImport = (id, token = admin.token) => gql(`query J($id: ID!) { importJob(id: $id) { ${JOB} } }`, { id }, token);
  const PREVIEW = `create update unchanged error excluded passwordStrength passwordExample rolloverCount rolloverSample { id }
    rows { index line outcome firstName lastName matricule email changes messages { severity code value } }`;
  const previewImport = (id) => gql(`query P($id: ID!) { importPreview(id: $id) { ${PREVIEW} } }`, { id }, admin.token);
  const mapColumns = (id, mapping, options) =>
    gql(
      `mutation M($id: ID!, $m: [String]!, $o: MemberImportOptionsInput!) { mapImportColumns(id: $id, mapping: $m, options: $o) { id } }`,
      { id, m: mapping, o: options },
      admin.token,
    );
  const editRow = (id, index, change) =>
    gql(
      `mutation E($id: ID!, $n: Int!, $c: [ImportCellInput!], $x: Boolean) { editImportRow(id: $id, index: $n, cells: $c, excluded: $x) { excludedCount } }`,
      { id, n: index, c: change.cells ?? null, x: change.excluded ?? null },
      admin.token,
    );
  const startRun = (id, confirmRollover) =>
    gql(`mutation S($id: ID!, $c: Boolean) { startImport(id: $id, confirmRollover: $c) { status } }`, { id, c: confirmRollover }, admin.token);
  const waitForImport = async (id) => {
    for (let i = 0; i < 150; i++) {
      const job = (await getImport(id)).data?.importJob;
      if (job?.status !== "RUNNING") return job;
      await new Promise((r) => setTimeout(r, 200));
    }
    return null;
  };
  const credentialsOf = async (id) =>
    (await gql(`query C($id: ID!) { importCredentials(id: $id) { memberId matricule password expiresAt } }`, { id }, admin.token)).data
      ?.importCredentials;

  // A student the list leaves out (the rollover switches them off), and one
  // switched off last year who is back on it.
  const importStudent = async (suffix, lastName) => {
    const r = await gql(
      `mutation C($i: UserCreateInput!) { createUser(input: $i) { id } }`,
      { i: { password: memberPw, firstName: "Smoke", lastName, matricule: `IMP${stamp}-${suffix}`, requiresPasswordChange: false } },
      admin.token,
    );
    if (!r.data) throw new Error(`createUser failed: ${message(r)}`);
    created.users.push(r.data.createUser.id);
    return r.data.createUser.id;
  };
  const leaverId = await importStudent("L", "Leaver");
  const returningId = await importStudent("R", "Back");
  await setInactive(returningId, true);
  const listed1 = await prisma.user.findUnique({ where: { id: m1.id }, select: { matricule: true, firstName: true, lastName: true, phone: true } });

  // As lists come: a notes sheet, then the list under a title, names in one column.
  const listRows = [
    ["N°", "Matricule", "Noms et Prénoms", "Sexe", "Filière", "Niveau", "Téléphone", "Date de naissance", "E-mail", "Provenance"],
    [1, `IMP${stamp}-A`, "NKOULOU Aïcha Marie", "F", "Informatique", "L2", "", "2004-03-12", "", "Cameroun"],
    [2, listed1.matricule, `${listed1.lastName} ${listed1.firstName}`, "", "", "", "699 22 33 44", "", "", ""],
    [3, `IMP${stamp}-C`, "OWONO PAUL ERIC", "M", "", "", "", "", `Owono-${stamp}@Check.local`, ""],
    [4, `IMP${stamp}-A`, "ATANGANA Paul", "M", "", "", "", "", "", ""],
    [5, "", "Fotso Brice", "M", "", "", "", "", "not-an-email", ""],
    [6, "", "Librarian Desk", "", "", "", "", "", libEmail, ""],
    [7, `IMP${stamp}-R`, "Back Smoke", "", "", "", "", "", "", ""],
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Notes"], ["Liste reçue du secrétariat"]]), "Notes");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["UNIVERSITÉ DE TEST"], ["Liste des étudiants, L2"], [], ...listRows]), "L2 INFO");
  const listBytes = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });

  const libUpload = await uploadList(listBytes, "liste.xlsx", lib.token);
  const libJobs = await gql(`{ importJobs { id } }`, {}, lib.token);
  const notList = await uploadList(await sharp({ create: { width: 4, height: 4, channels: 3, background: "#000" } }).png().toBuffer(), "photo.xlsx");
  check(
    "only admins import lists, and a file that is not a list is refused",
    libUpload.status === 403 && code(libJobs) === "FORBIDDEN" && notList.status === 422 && !!notList.error,
    JSON.stringify({ libUpload, libJobs, notList }),
  );

  const uploaded = await uploadList(listBytes, "liste L2 Informatique.xlsx");
  const importId = uploaded.id;
  const job = (await getImport(importId)).data?.importJob;
  const fields = job?.columns.map((c) => c.field);
  check(
    "an uploaded list is read from its biggest sheet, below its title, columns matched to fields",
    uploaded.status === 201 &&
      job.sheet === 1 &&
      job.headerRow === 2 &&
      job.rowCount === 7 &&
      JSON.stringify(fields) ===
        JSON.stringify([null, "MATRICULE", "FULL_NAME", "GENDER", "UNIT", "LEVEL", "PHONE", "BIRTH_DATE", "EMAIL", null]),
    JSON.stringify({ uploaded, job }),
  );

  const first = (await previewImport(importId)).data?.importPreview;
  const row = (i) => first?.rows.find((r) => r.index === i);
  const has = (r, severity, c, value) => r?.messages.some((m) => m.severity === severity && m.code === c && (value === undefined || m.value === value));
  check(
    "the check (nothing written) says what each row will do",
    first?.create === 2 && first.update === 2 && first.error === 3 && first.rolloverCount === 0,
    JSON.stringify(first),
  );
  check(
    "names in one column are split, the surname in capitals, and a name all in capitals is calmed",
    row(0)?.line === 5 &&
      row(0).lastName === "NKOULOU" &&
      row(0).firstName === "Aïcha Marie" &&
      row(2)?.lastName === "OWONO" &&
      row(2).firstName === "Paul Eric" &&
      row(2).email === `owono-${stamp}@check.local`,
    JSON.stringify([row(0), row(2)]),
  );
  check(
    "a member already there is matched by matricule, and only what differs is updated",
    row(1)?.outcome === "UPDATE" && JSON.stringify(row(1).changes) === '["PHONE"]',
    JSON.stringify(row(1)),
  );
  check(
    "a student switched off is switched back on by the import",
    row(6)?.outcome === "UPDATE" && has(row(6), "INFO", "REACTIVATE"),
    JSON.stringify(row(6)),
  );
  check(
    "rows that cannot be imported say why: twice in the list, not an email, a staff account",
    has(row(3), "ERROR", "DUPLICATE_IN_LIST", "5") && has(row(4), "ERROR", "EMAIL_INVALID") && has(row(5), "ERROR", "STAFF_ACCOUNT"),
    JSON.stringify([row(3), row(4), row(5)]),
  );

  const fixed = await editRow(importId, 3, { cells: [{ column: 1, value: `IMP${stamp}-D` }] });
  const left = await editRow(importId, 4, { excluded: true });
  const longCell = await editRow(importId, 3, { cells: [{ column: 2, value: "x".repeat(301) }] });
  const afterEdit = (await previewImport(importId)).data?.importPreview;
  check(
    "a row is corrected or left out before the import runs",
    !!fixed.data &&
      left.data?.editImportRow.excludedCount === 1 &&
      code(longCell) === "BAD_USER_INPUT" &&
      afterEdit?.create === 3 &&
      afterEdit.excluded === 1 &&
      afterEdit.error === 1,
    JSON.stringify({ fixed, left, longCell, afterEdit }),
  );

  const mapping = [...fields.slice(0, 9), "NATIONALITY"];
  const options = (passwordMode, passwordPattern, rollover = false) => ({ category: "STUDENT", passwordMode, passwordPattern, rollover });
  const unknownPart = await mapColumns(importId, mapping, options("PATTERN", "{MATRICULE}{NOPE}"));
  const twice = await mapColumns(importId, [...mapping.slice(0, 9), "EMAIL"], options("RANDOM", "{MATRICULE}-{RANDOM4}"));
  check(
    "a password rule with an unknown part, or two columns for one field, are refused",
    code(unknownPart) === "BAD_USER_INPUT" && code(twice) === "BAD_USER_INPUT",
    JSON.stringify({ unknownPart, twice }),
  );
  await mapColumns(importId, mapping, options("PATTERN", "{MATRICULE}"));
  const guessable = (await previewImport(importId)).data?.importPreview;
  await mapColumns(importId, mapping, options("PATTERN", "{INITIALS}-{RANDOM4}"));
  const short = (await previewImport(importId)).data?.importPreview;
  check(
    "a password rule others could guess is flagged, and one too short stops the rows it would apply to",
    guessable?.passwordStrength === "GUESSABLE" &&
      guessable.passwordExample === `IMP${stamp}-A` &&
      short?.create === 0 &&
      short.rows.filter((r) => has(r, "ERROR", "PASSWORD_TOO_SHORT")).length === 3,
    JSON.stringify({ guessable, short }),
  );

  // The rollover, checked: every active student but the ones on the list.
  const activeStudents = { category: "STUDENT", role: "USER", deletedAt: null, inactiveAt: null };
  const activeBefore = await prisma.user.findMany({ where: activeStudents, select: { id: true } });
  created.rollover = activeBefore.map((u) => u.id).filter((id) => id !== leaverId);
  await mapColumns(importId, mapping, options("RANDOM", "{MATRICULE}-{RANDOM4}", true));
  const planned = (await previewImport(importId)).data?.importPreview;
  const expectedOff = activeBefore.filter((u) => u.id !== m1.id).length;
  check(
    "the year rollover first says how many students it would switch off",
    planned?.passwordStrength === null &&
      planned.rolloverCount === expectedOff &&
      planned.rolloverSample.some((u) => u.id === leaverId) &&
      !planned.rolloverSample.some((u) => u.id === m1.id),
    JSON.stringify({ planned, expectedOff }),
  );

  const leaverSession = (await signIn(`IMP${stamp}-L`, memberPw)).data?.login.token;
  const leaverStream = await listen(leaverSession);
  await leaverStream.next((e) => e.event === "ready");
  const unconfirmed = await startRun(importId, false);
  const started = await startRun(importId, true);
  const secondStart = await startRun(importId, true);
  check(
    "the rollover runs only once confirmed, and one import runs at a time",
    code(unconfirmed) === "BAD_USER_INPUT" && started.data?.startImport.status === "RUNNING" && code(secondStart) === "BAD_USER_INPUT",
    JSON.stringify({ unconfirmed, started, secondStart }),
  );
  const done = await waitForImport(importId);
  check(
    "the import runs in the background and counts what it did",
    done?.status === "DONE" &&
      done.processed === 7 &&
      done.created === 3 &&
      done.updated === 2 &&
      done.skipped === 1 &&
      done.failed === 1 &&
      done.deactivated === expectedOff &&
      done.hasCredentials === true,
    JSON.stringify(done),
  );

  const added = await prisma.user.findMany({
    where: { matricule: { in: [`IMP${stamp}-A`, `IMP${stamp}-C`, `IMP${stamp}-D`] } },
    orderBy: { matricule: "asc" },
  });
  // The rules check above changed the number of days (put back at the end).
  const daysNow = (await gql(`{ institution { initialPasswordDays } }`)).data?.institution.initialPasswordDays;
  const addedDays = added.map((u) => (u.passwordExpiresAt - Date.now()) / 86_400_000);
  check(
    "members added must change their first password, which lapses like any other",
    added.length === 3 &&
      added.every((u) => u.requiresPasswordChange && u.role === "USER" && u.category === "STUDENT") &&
      addedDays.every((d) => Math.abs(d - daysNow) < 0.01) &&
      added[0].nationality === "CM" &&
      added[0].gender === "FEMALE" &&
      added[1].email === `owono-${stamp}@check.local`,
    JSON.stringify({ added, daysNow }),
  );
  const [m1After, returning, leaver] = await Promise.all(
    [m1.id, returningId, leaverId].map((id) => prisma.user.findUnique({ where: { id }, select: { phone: true, inactiveAt: true } })),
  );
  const leaverClosed = await leaverStream.closes(5000);
  leaverStream.close();
  check(
    "members on the list are updated or switched back on; students missing from it are switched off at once",
    m1After.phone !== listed1.phone && /699/.test(m1After.phone) && returning.inactiveAt === null && !!leaver.inactiveAt && leaverClosed,
    JSON.stringify({ m1After, returning, leaver, leaverClosed }),
  );

  const slips = await credentialsOf(importId);
  const slipA = slips?.find((c) => c.matricule === `IMP${stamp}-A`);
  const firstSignIn = slipA ? await signIn(slipA.matricule, slipA.password) : null;
  const ownChosen = firstSignIn?.data
    ? await gql(
        `mutation U($id: ID!) { updateUser(id: $id, input: { password: "${ownPw}" }) { requiresPasswordChange } }`,
        { id: firstSignIn.data.login.user.id },
        firstSignIn.data.login.token,
      )
    : null;
  const slipsAfter = await credentialsOf(importId);
  check(
    "first passwords are kept for slips, sign in, and drop off the list once changed",
    slips?.length === 3 &&
      slips.every((c) => /^[a-z2-9]{4}-[a-z2-9]{4}$/.test(c.password) && !!c.expiresAt) &&
      !!firstSignIn?.data &&
      ownChosen?.data?.updateUser.requiresPasswordChange === false &&
      slipsAfter?.length === 2 &&
      !slipsAfter.some((c) => c.matricule === `IMP${stamp}-A`),
    JSON.stringify({ slips, firstSignIn, ownChosen, slipsAfter }),
  );

  const failedRows = await gql(
    `query R($id: ID!) { all: importReport(id: $id) { index } failed: importReport(id: $id, result: FAILED) { line result code } }`,
    { id: importId },
    admin.token,
  );
  check(
    "the report lists every row, and says why a row was not imported",
    failedRows.data?.all.length === 7 &&
      failedRows.data.failed.length === 1 &&
      failedRows.data.failed[0].line === 10 &&
      failedRows.data.failed[0].code === "STAFF_ACCOUNT",
    JSON.stringify(failedRows),
  );
  const reportXlsx = await fetchImportFile(`${importId}/report`);
  const reportSheet = XLSX.read(Buffer.from(await reportXlsx.arrayBuffer()));
  const reportTable = XLSX.utils.sheet_to_json(reportSheet.Sheets[reportSheet.SheetNames[0]], { header: 1 });
  const reportCsv = await fetchImportFile(`${importId}/report?format=csv&lang=fr`);
  // Read as bytes: text() would drop the BOM this checks for.
  const reportText = Buffer.from(await reportCsv.arrayBuffer()).toString("utf8");
  const slipsCsv = await (await fetchImportFile(`${importId}/credentials?format=csv`)).text();
  const libReport = await fetchImportFile(`${importId}/report`, lib.token);
  check(
    "the report and the first passwords download as Excel or CSV (French with semicolons), for admins only",
    reportXlsx.status === 200 &&
      JSON.stringify(reportTable[0]) === '["Line","Name","Matricule","Email","Result","Details"]' &&
      reportTable.length === 8 &&
      reportTable.some((r) => r[0] === 10 && r[4] === "Not imported") &&
      /attachment; filename="import-report-\d{4}-\d{2}-\d{2}\.xlsx"/.test(reportXlsx.headers.get("content-disposition")) &&
      reportCsv.headers.get("content-type").startsWith("text/csv") &&
      reportText.startsWith("﻿Ligne;Nom;Matricule;E-mail;Résultat;Détails") &&
      reportText.includes("Non importé") &&
      slipsAfter.every((c) => slipsCsv.includes(c.password)) &&
      !slipsCsv.includes(slipA?.password ?? "-") &&
      libReport.status === 403,
    JSON.stringify({ reportTable, reportText, slipsCsv, libReport: libReport.status }),
  );

  const rerun = await startRun(importId, true);
  const same = await uploadList(listBytes, "liste L2 Informatique.xlsx");
  const sameJob = (await getImport(same.id)).data?.importJob;
  const samePreview = (await previewImport(same.id)).data?.importPreview;
  const nothingToDo = await startRun(same.id, false);
  check(
    "an import runs once; the same list again changes nothing, and is not started",
    code(rerun) === "BAD_USER_INPUT" &&
      sameJob?.columns[9].field === "NATIONALITY" &&
      samePreview?.create === 0 &&
      samePreview.update === 0 &&
      samePreview.unchanged === 4 &&
      code(nothingToDo) === "BAD_USER_INPUT",
    JSON.stringify({ rerun, sameJob, samePreview, nothingToDo }),
  );

  // A CSV from older software: Windows-1252, semicolons, a heading only this
  // library uses (learnt from the import above).
  const csv = `Provenance;Matricule;Nom;Prénom\r\nGabon;IMP${stamp}-Y;ESSOMBA;Hélène\r\nTchad;IMP${stamp}-Z;ABENA;Noël\r\n`;
  const fromCsv = await uploadList(Buffer.from(csv, "latin1"), "liste.csv");
  const csvJob = (await getImport(fromCsv.id)).data?.importJob;
  check(
    "a CSV in Windows-1252 with semicolons is read, and headings mapped before are remembered",
    fromCsv.status === 201 &&
      JSON.stringify(csvJob?.columns.map((c) => c.field)) === '["NATIONALITY","MATRICULE","LAST_NAME","FIRST_NAME"]' &&
      csvJob.columns[3].samples.includes("Hélène"),
    JSON.stringify({ fromCsv, csvJob }),
  );
  // As if the server had stopped after the first row: started secondStart, it carries on.
  await prisma.importJob.update({
    where: { id: fromCsv.id },
    data: {
      status: "FAILED",
      processed: 1,
      created: 1,
      startedAt: new Date(),
      report: [{ index: 0, result: "CREATED", memberId: null, name: "Hélène ESSOMBA", matricule: `IMP${stamp}-Y`, email: null }],
    },
  });
  const resumed = await startRun(fromCsv.id, false);
  const resumedJob = await waitForImport(fromCsv.id);
  const resumedRows = await prisma.user.findMany({ where: { matricule: { in: [`IMP${stamp}-Y`, `IMP${stamp}-Z`] } }, select: { matricule: true } });
  check(
    "an import cut short carries on from where it stopped, without doing rows twice",
    resumed.data?.startImport.status === "RUNNING" &&
      resumedJob?.status === "DONE" &&
      resumedJob.processed === 2 &&
      resumedJob.created === 2 &&
      resumedRows.length === 1 &&
      resumedRows[0].matricule === `IMP${stamp}-Z`,
    JSON.stringify({ resumed, resumedJob, resumedRows }),
  );

  const forgot = await gql(`mutation F($id: ID!) { forgetImportCredentials(id: $id) { hasCredentials } }`, { id: importId }, admin.token);
  const forgotten = await credentialsOf(importId);
  const deleted = await gql(`mutation D($id: ID!) { deleteImport(id: $id) }`, { id: importId }, admin.token);
  const deletedJob = await getImport(importId);
  check(
    "first passwords can be forgotten, and an import deleted (its members stay)",
    forgot.data?.forgetImportCredentials.hasCredentials === false &&
      forgotten?.length === 0 &&
      deleted.data?.deleteImport === true &&
      deletedJob.data?.importJob === null &&
      (await prisma.user.count({ where: { id: { in: added.map((u) => u.id) } } })) === 3,
    JSON.stringify({ forgot, forgotten, deleted, deletedJob }),
  );

  // ── Import centre: the book catalogue, matched on ISBN ───────────────────
  {
    // ISBNs made for this run (an ISBN-10 and the same book's ISBN-13 are one
    // book); the authors and categories the list adds are removed at cleanup.
    created.authorsBefore = new Set((await prisma.author.findMany({ select: { id: true } })).map((a) => a.id));
    created.categoriesBefore = new Set((await prisma.category.findMany({ select: { id: true } })).map((c) => c.id));
    const isbn10 = (nine) => {
      const digit = (11 - ([...nine].reduce((s, c, i) => s + (10 - i) * Number(c), 0) % 11)) % 11;
      return nine + (digit === 10 ? "X" : String(digit));
    };
    const isbn13 = (twelve) => twelve + String((10 - ([...twelve].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
    const body = (n) => `${n}${String(stamp).slice(-8)}`;
    const uploadBooks = async (bytes, name, token = admin.token) => {
      const form = new FormData();
      form.append("file", new Blob([bytes]), name);
      const res = await fetch(`${IMPORTS}/books`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
      const r = await res.json().catch(() => ({}));
      if (r.id) created.imports.push(r.id);
      return { status: res.status, ...r };
    };
    const BOOK_JOB = `id kind status headerRow rowCount processed created updated skipped failed options { category }
      bookOptions { rowsAre copies } columns { field }`;
    const getBookImport = (id) => gql(`query J($id: ID!) { importJob(id: $id) { ${BOOK_JOB} } }`, { id }, admin.token);
    const previewBooks = async (id) =>
      (
        await gql(
          `query P($id: ID!) { importPreview(id: $id) { create update unchanged error excluded
            rows { index line outcome changes book { title isbn authors categories copies bookId } messages { severity code value } } } }`,
          { id },
          admin.token,
        )
      ).data?.importPreview;
    const mapBooks = (id, mapping, bookOptions) =>
      gql(
        `mutation M($id: ID!, $m: [String]!, $b: BookImportOptionsInput) { mapImportColumns(id: $id, mapping: $m, bookOptions: $b) { id } }`,
        { id, m: mapping, b: bookOptions },
        admin.token,
      );
    const bookList = (rows) => {
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["BIBLIOTHÈQUE DU LYCÉE"], ["Inventaire 2026"], [], ...rows]), "Inventaire");
      return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
    };
    const bookByIsbn = async (isbn) =>
      prisma.book.findUnique({ where: { isbn }, include: { authors: { orderBy: { name: "asc" } }, categories: { orderBy: { name: "asc" } } } });

    // In the catalogue already: one stored as an ISBN-10 with 2 copies (and no
    // page count, which a book may now lack); one with 3 copies, 2 of them out;
    // one in the recycle bin.
    const shelved10 = isbn10(body(1));
    const makeShelved = async (title, isbn, quantity) => {
      const r = await gql(
        `mutation B($i: BookCreateInput!) { createBook(input: $i) { id pageCount } }`,
        { i: { title, isbn, publishedAt: "2001-01-01", quantity } },
        admin.token,
      );
      if (!r.data) throw new Error(`createBook failed: ${message(r)}`);
      created.books.push(r.data.createBook.id);
      return r.data.createBook;
    };
    const shelved = await makeShelved(`Smoke Shelved ${stamp}`, shelved10, 2);
    const lentIsbn = isbn13(`978${body(2)}`);
    const lent = await makeShelved(`Smoke Lent ${stamp}`, lentIsbn, 3);
    await prisma.book.update({ where: { id: lent.id }, data: { available: 1 } });
    const binnedIsbn = isbn13(`978${body(3)}`);
    const binned = await makeShelved(`Smoke Binned ${stamp}`, binnedIsbn, 1);
    await gql(`mutation D($id: ID!) { deleteBook(id: $id) { id } }`, { id: binned.id }, admin.token);
    const pagesCleared = await gql(
      `mutation U($id: ID!, $i: BookUpdateInput!) { updateBook(id: $id, input: $i) { pageCount } }`,
      { id: lent.id, i: { pageCount: 12 } },
      admin.token,
    );
    const pagesBack = await gql(
      `mutation U($id: ID!, $i: BookUpdateInput!) { updateBook(id: $id, input: $i) { pageCount } }`,
      { id: lent.id, i: { pageCount: null } },
      admin.token,
    );
    check(
      "a book's page count can be left out, set, and cleared",
      shelved.pageCount === null && pagesCleared.data?.updateBook.pageCount === 12 && pagesBack.data?.updateBook.pageCount === null,
      JSON.stringify({ shelved, pagesCleared, pagesBack }),
    );

    const newIsbn = isbn13(`978${body(4)}`);
    const hyphened = `${newIsbn.slice(0, 3)}-${newIsbn.slice(3, 4)}-${newIsbn.slice(4, 7)}-${newIsbn.slice(7, 12)}-${newIsbn[12]}`;
    // Written in the sheet as a number: one leading zero, and no X check digit.
    const zeroLed = [..."123456789"].map((d) => isbn10(`0${d}${body(5).slice(2)}`)).find((isbn) => !isbn.endsWith("X"));
    const noYearIsbn = isbn13(`979${body(6)}`);
    const offIsbn = (() => {
      const right = isbn13(`978${body(7)}`);
      return right.slice(0, 12) + String((Number(right[12]) + 1) % 10);
    })();
    const shelved13 = isbn13(`978${body(1)}`);
    const bookRows = [
      ["N°", "ISBN", "Titre", "Auteur(s)", "Éditeur", "Année d'édition", "Pages", "Nbre d'exemplaires", "Rayon"],
      [1, hyphened, `Le monde s'effondre ${stamp}`, "ACHEBE Chinua", "Présence Africaine", "1958", "209 p.", "3", `Roman${stamp}; Littérature africaine ${stamp}`],
      [2, shelved13, `smoke shelved ${stamp}`, "Bâ, Mariama", "", "2001", "150", "4", `roman${stamp}`],
      [3, Number(zeroLed), `Smoke Zero ${stamp}`, "Mariama Bâ et Aminata Sow Fall", "", "©1999", "", "", ""],
      [4, newIsbn, `Le monde s'effondre ${stamp}`, "", "", "1958", "", "1", ""],
      [5, "", "No ISBN", "", "", "2000", "", "1", ""],
      [6, "12345", "Bad ISBN", "", "", "2000", "", "1", ""],
      [7, noYearIsbn, "No year", "Collectif", "", "", "", "2", ""],
      [8, offIsbn, `Smoke Off ${stamp}`, "", "", "2010-05-03", "xii, 300 p.", "2 ex.", ""],
      [9, lentIsbn, "", "", "", "", "", "1", ""],
      [10, binnedIsbn, "", "", "", "", "", "5", ""],
    ];
    const bookBytes = bookList(bookRows);

    const libBooks = await uploadBooks(bookBytes, "inventaire.xlsx", lib.token);
    const booksUp = await uploadBooks(bookBytes, "inventaire.xlsx");
    const booksJob = (await getBookImport(booksUp.id)).data?.importJob;
    check(
      "a book list is read below its title rows, its columns matched to book fields",
      libBooks.status === 403 &&
        booksUp.status === 201 &&
        booksJob?.kind === "BOOKS" &&
        booksJob.headerRow === 2 &&
        booksJob.rowCount === 10 &&
        booksJob.options === null &&
        booksJob.bookOptions?.rowsAre === "TITLES" &&
        booksJob.bookOptions.copies === "TOTAL" &&
        JSON.stringify(booksJob.columns.map((c) => c.field)) ===
          JSON.stringify([null, "ISBN", "TITLE", "AUTHORS", null, "PUBLISHED", "PAGES", "COPIES", "CATEGORIES"]),
      JSON.stringify({ libBooks, booksUp, booksJob }),
    );

    const plan = await previewBooks(booksUp.id);
    const at = (line) => plan?.rows.find((r) => r.line === line + 4);
    const says = (r, severity, c, value) => !!r?.messages.some((m) => m.severity === severity && m.code === c && (value === undefined || m.value === value));
    check(
      "the check matches books on ISBN however it is written, and says what each row will do",
      plan?.create === 3 &&
        plan.update === 1 &&
        plan.error === 6 &&
        at(1)?.outcome === "CREATE" && at(1).book.isbn === newIsbn && at(1).book.copies === 3 &&
        JSON.stringify(at(1).book.authors) === JSON.stringify(["Chinua Achebe"]) &&
        at(2)?.outcome === "UPDATE" && at(2).book.bookId === shelved.id &&
        JSON.stringify(at(2).changes) === JSON.stringify(["PAGES", "AUTHORS", "CATEGORIES", "COPIES"]) &&
        at(3)?.outcome === "CREATE" && at(3).book.isbn === zeroLed && says(at(3), "INFO", "ISBN_PADDED", zeroLed) &&
        JSON.stringify(at(3).book.authors) === JSON.stringify(["Mariama Bâ", "Aminata Sow Fall"]) &&
        says(at(4), "ERROR", "DUPLICATE_IN_LIST", "5") &&
        says(at(5), "ERROR", "ISBN_MISSING") &&
        says(at(6), "ERROR", "ISBN_INVALID", "12345") &&
        says(at(7), "ERROR", "PUBLISHED_MISSING") &&
        at(8)?.outcome === "CREATE" && says(at(8), "WARNING", "ISBN_CHECK") &&
        says(at(9), "ERROR", "COPIES_ON_LOAN", "2") &&
        says(at(10), "ERROR", "BOOK_IN_RECYCLE_BIN", `Smoke Binned ${stamp}`),
      JSON.stringify(plan),
    );

    const mapping = booksJob.columns.map((c) => c.field);
    await mapBooks(booksUp.id, mapping, { rowsAre: "COPIES", copies: "TOTAL" });
    const asCopies = await previewBooks(booksUp.id);
    const copyRow = (line) => asCopies?.rows.find((r) => r.line === line + 4);
    check(
      "as an inventory register, rows with the same ISBN are counted as copies",
      copyRow(1)?.outcome === "CREATE" && copyRow(1).book.copies === 2 && says(copyRow(1), "INFO", "COPIES_COUNTED", "2") &&
        copyRow(4)?.outcome === "UNCHANGED" && says(copyRow(4), "INFO", "COPY_OF_LINE", "5") &&
        copyRow(2)?.book.copies === 1,
      JSON.stringify(asCopies),
    );
    await mapBooks(booksUp.id, mapping, { rowsAre: "TITLES", copies: "TOTAL" });
    await editRow(booksUp.id, 3, { excluded: true });

    const bookStart = await gql(`mutation S($id: ID!) { startImport(id: $id) { status } }`, { id: booksUp.id }, admin.token);
    let booksDone = null;
    for (let i = 0; i < 150; i++) {
      booksDone = (await getBookImport(booksUp.id)).data?.importJob;
      if (booksDone?.status !== "RUNNING") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const bookReport = (
      await gql(`query R($id: ID!) { importReport(id: $id, take: 50) { line result bookId isbn authors code } }`, { id: booksUp.id }, admin.token)
    ).data?.importReport;
    created.books.push(...(bookReport ?? []).filter((r) => r.result === "CREATED").map((r) => r.bookId));
    const fresh = await bookByIsbn(newIsbn);
    const zero = await bookByIsbn(zeroLed);
    const updated = await prisma.book.findUnique({ where: { id: shelved.id }, include: { authors: true, categories: true } });
    const shelfCategory = await prisma.category.findMany({ where: { name: { contains: `oman${stamp}`, mode: "insensitive" } } });
    check(
      "the run adds and updates books, with their authors and categories, each added to the catalogue once",
      bookStart.data?.startImport.status === "RUNNING" &&
        booksDone?.status === "DONE" &&
        booksDone.created === 3 && booksDone.updated === 1 && booksDone.failed === 5 && booksDone.skipped === 1 &&
        fresh?.quantity === 3 && fresh.available === 3 && fresh.pageCount === 209 && fresh.format === "PHYSICAL" &&
        fresh.publishedAt.getUTCFullYear() === 1958 &&
        fresh.authors.map((a) => a.name).join() === "Chinua Achebe" &&
        fresh.categories.length === 2 &&
        zero?.authors.length === 2 && zero.pageCount === null &&
        updated?.quantity === 4 && updated.available === 4 && updated.pageCount === 150 && updated.title === `Smoke Shelved ${stamp}` &&
        updated.authors.map((a) => a.name).join() === "Mariama Bâ" &&
        shelfCategory.length === 1 && updated.categories[0]?.id === shelfCategory[0].id &&
        zero.authors.find((a) => a.name === "Mariama Bâ")?.id === updated.authors[0]?.id,
      JSON.stringify({ bookStart, booksDone, bookReport, fresh, zero, updated, shelfCategory }),
    );

    const bookCsv = await (await fetchImportFile(`${booksUp.id}/report?format=csv&lang=fr`)).text();
    const again = await uploadBooks(bookBytes, "inventaire.xlsx");
    const againPlan = await previewBooks(again.id);
    check(
      "the report names books by title and ISBN, and the same list again finds nothing to add",
      bookCsv.includes("Ligne;Titre;ISBN;Auteurs;Résultat;Détails") &&
        bookCsv.includes("Pas d'ISBN : les livres sont reconnus par leur ISBN.") &&
        bookCsv.includes(`${newIsbn};Chinua Achebe;Ajouté`) &&
        againPlan?.create === 0 && againPlan.update === 0 &&
        againPlan.rows.find((r) => r.line === 5)?.book.bookId === fresh?.id,
      JSON.stringify({ bookCsv, againPlan }),
    );

    // Copies just received: added to those the library has.
    const arrivals = await uploadBooks(
      bookList([["ISBN", "Titre", "Exemplaires"], [newIsbn, "", "2"], [shelved10, "", "1"]]),
      "arrivages.xlsx",
    );
    await mapBooks(arrivals.id, ["ISBN", "TITLE", "COPIES"], { rowsAre: "TITLES", copies: "ADD" });
    const arrivalsPlan = await previewBooks(arrivals.id);
    await gql(`mutation S($id: ID!) { startImport(id: $id) { status } }`, { id: arrivals.id }, admin.token);
    for (let i = 0; i < 150; i++) {
      if ((await getBookImport(arrivals.id)).data?.importJob?.status !== "RUNNING") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const freshAfter = await prisma.book.findUnique({ where: { isbn: newIsbn } });
    const shelvedAfter = await prisma.book.findUnique({ where: { id: shelved.id } });
    check(
      "copies just received are added to those the library holds",
      arrivalsPlan?.update === 2 &&
        freshAfter?.quantity === 5 && freshAfter.available === 5 &&
        shelvedAfter?.quantity === 5 && shelvedAfter.available === 5,
      JSON.stringify({ arrivalsPlan, freshAfter, shelvedAfter }),
    );

    // ── E-books in bulk: a ZIP of PDF and EPUB files, and a list ───────────
    {
      const tomes = isbn13(`978${body(8)}`);
      const essay = isbn13(`978${body(9)}`);
      const locked = isbn13(`979${body(8)}`);
      const absent = isbn13(`979${body(9)}`);
      const unlisted = isbn13(`979${body(5)}`);
      const ebookImports = [];
      created.removeEbookImports = async () => {
        const books = await prisma.book.findMany({
          where: { isbn: { in: [tomes, essay, locked, absent, unlisted, shelved10] } },
          select: { id: true, ebooks: { select: { id: true } } },
        });
        for (const book of books) {
          for (const file of book.ebooks) await gql(`mutation R($id: ID!) { removeEbookFile(id: $id) { id } }`, { id: file.id }, admin.token);
        }
        created.books.push(...books.map((b) => b.id));
        for (const id of ebookImports) await gql(`mutation D($id: ID!) { deleteImport(id: $id) }`, { id }, admin.token);
      };
      const zip = Buffer.from(
        zipSync({
          "Romans/Tome 1.pdf": await makePdf(3),
          "Romans/Tome 2.pdf": await makePdf(2),
          "Shelved.pdf": await makePdf(4),
          "Essais/Nations nègres.epub": await makeEpub({ isbn: essay, creator: "DIOP Cheikh Anta" }),
          "Verrouillé.pdf": await makePdf(1, true),
          [`Extra/${unlisted}.pdf`]: await makePdf(1),
          "__MACOSX/Romans/._Tome 1.pdf": strToU8("resource fork"),
          "Lisez-moi.txt": strToU8("Les livres numériques du CDI."),
        }),
      );
      const ebookList = (rows) => {
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), "Liste");
        return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
      };
      const list = ebookList([
        ["Fichier", "ISBN", "Titre", "Auteur", "Année", "Tome"],
        ["tome 1", tomes, `Smoke Tomes ${stamp}`, "SOW FALL Aminata", "1979", "Tome 1"],
        ["Romans\\Tome 2.pdf", tomes, "", "", "", "Tome 2"],
        ["Shelved.pdf", shelved13, "", "", "", ""],
        ["Nations nègres.epub", essay, `Smoke Nations ${stamp}`, "Cheikh Anta Diop", "1954", ""],
        ["Verrouillé.pdf", locked, `Smoke Locked ${stamp}`, "", "2020", ""],
        ["absent.pdf", absent, `Smoke Absent ${stamp}`, "", "2020", ""],
        ["Shelved.pdf", "", "", "", "", ""],
        ["Lisez-moi.txt", "", "", "", "", ""],
      ]);
      const uploadEbooks = async ({ archive = zip, list: sent, lang = "en", token = admin.token, name = "cdi.zip" } = {}) => {
        const form = new FormData();
        form.append("lang", lang);
        form.append("archive", new Blob([archive]), name);
        if (sent) form.append("list", new Blob([sent.bytes]), sent.name);
        const res = await fetch(`${IMPORTS}/ebooks`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
        const r = await res.json().catch(() => ({}));
        if (r.id) {
          created.imports.push(r.id);
          ebookImports.push(r.id);
        }
        return { status: res.status, ...r };
      };
      const EBOOK_JOB = `id kind status rowCount created updated skipped failed options { category } ebookOptions { access watermark }
        archive { name size files list } columns { field }`;
      const getEbookImport = (id) => gql(`query J($id: ID!) { importJob(id: $id) { ${EBOOK_JOB} } }`, { id }, admin.token);
      const previewEbooks = async (id) =>
        (
          await gql(
            `query P($id: ID!) { importPreview(id: $id) { create update unchanged error unlistedFiles unlistedCount
              rows { index line outcome changes book { title isbn authors bookId file label } messages { severity code value } } } }`,
            { id },
            admin.token,
          )
        ).data?.importPreview;
      const room = async (size) => (await fetchImportFile(`ebooks/room?size=${size}`)).json();
      const replaceList = async (id, bytes, name) => {
        const form = new FormData();
        form.append("file", new Blob([bytes]), name);
        return (await fetch(`${IMPORTS}/${id}/list`, { method: "POST", headers: { Authorization: `Bearer ${admin.token}` }, body: form })).status;
      };

      const libZip = await uploadEbooks({ list: { bytes: list, name: "liste.xlsx" }, token: lib.token });
      const notZip = await uploadEbooks({ archive: list, name: "liste.zip" });
      const fits = await room(10_000_000);
      const tooBig = await room(5 * 1024 ** 3);
      check(
        "only an admin sends e-books; a ZIP is checked for room and for PDF or EPUB files before it is kept",
        libZip.status === 403 && notZip.status === 422 && fits.enough === true && tooBig.enough === false && !!tooBig.error,
        JSON.stringify({ libZip, notZip, fits, tooBig }),
      );

      const up = await uploadEbooks({ list: { bytes: list, name: "liste.xlsx" } });
      const job = (await getEbookImport(up.id)).data?.importJob;
      check(
        "a ZIP and its list are kept together, the list's columns matched to e-book fields",
        up.status === 201 &&
          job?.kind === "EBOOKS" && job.rowCount === 8 && job.options === null &&
          job.ebookOptions?.access === "ONLINE" && job.ebookOptions.watermark === true &&
          job.archive?.name === "cdi.zip" && job.archive.files === 6 && job.archive.list === "liste.xlsx" && job.archive.size === zip.length &&
          JSON.stringify(job.columns.map((c) => c.field)) === JSON.stringify(["FILE", "ISBN", "TITLE", "AUTHORS", "PUBLISHED", "LABEL"]),
        JSON.stringify({ up, job }),
      );

      const plan = await previewEbooks(up.id);
      const row = (line) => plan?.rows.find((r) => r.line === line);
      const says = (r, severity, c, value) => !!r?.messages.some((m) => m.severity === severity && m.code === c && (value === undefined || m.value === value));
      check(
        "each row finds its file however the name is written; rows with one ISBN are volumes of one book",
        plan?.create === 4 && plan.update === 1 && plan.error === 3 &&
          row(2)?.outcome === "CREATE" && row(2).book.file === "Romans/Tome 1.pdf" && row(2).changes.length === 0 &&
          JSON.stringify(row(2).book.authors) === JSON.stringify(["Aminata Sow Fall"]) &&
          row(3)?.outcome === "CREATE" && row(3).book.file === "Romans/Tome 2.pdf" && row(3).book.label === "Tome 2" &&
          says(row(3), "INFO", "VOLUME_OF_LINE", "2") &&
          row(4)?.outcome === "UPDATE" && row(4).book.bookId === shelved.id && JSON.stringify(row(4).changes) === JSON.stringify(["FILE"]) &&
          says(row(4), "INFO", "BECOMES_BOTH") &&
          row(5)?.outcome === "CREATE" && row(5).book.file === "Essais/Nations nègres.epub" &&
          says(row(7), "ERROR", "FILE_NOT_FOUND", "absent.pdf") &&
          says(row(8), "ERROR", "FILE_IN_OTHER_ROW", "4") &&
          says(row(9), "ERROR", "FILE_NOT_EBOOK", "Lisez-moi.txt") &&
          plan.unlistedCount === 1 && JSON.stringify(plan.unlistedFiles) === JSON.stringify([`Extra/${unlisted}.pdf`]),
        JSON.stringify(plan),
      );

      const mapping = job.columns.map((c) => c.field);
      const noOptions = await gql(
        `mutation M($id: ID!, $m: [String]!) { mapImportColumns(id: $id, mapping: $m) { id } }`,
        { id: up.id, m: mapping },
        admin.token,
      );
      await gql(
        `mutation M($id: ID!, $m: [String]!, $e: EbookImportOptionsInput) { mapImportColumns(id: $id, mapping: $m, ebookOptions: $e) { id } }`,
        { id: up.id, m: mapping, e: { access: "DOWNLOAD", watermark: false } },
        admin.token,
      );
      const start = await gql(`mutation S($id: ID!) { startImport(id: $id) { status } }`, { id: up.id }, admin.token);
      let done = null;
      for (let i = 0; i < 150; i++) {
        done = (await getEbookImport(up.id)).data?.importJob;
        if (done?.status !== "RUNNING") break;
        await new Promise((r) => setTimeout(r, 200));
      }
      const report = (
        await gql(`query R($id: ID!) { importReport(id: $id, take: 50) { line result bookId isbn file code } }`, { id: up.id }, admin.token)
      ).data?.importReport;
      const withFiles = (isbn) =>
        prisma.book.findUnique({ where: { isbn }, include: { authors: true, ebooks: { orderBy: { createdAt: "asc" }, include: { file: true } } } });
      const volumes = await withFiles(tomes);
      const essayBook = await withFiles(essay);
      const printed = await prisma.book.findUnique({ where: { id: shelved.id }, include: { ebooks: true } });
      check(
        "the run stores each file with its book: new books are e-books, a printed one becomes both",
        !!code(noOptions) && start.data?.startImport.status === "RUNNING" &&
          done?.status === "DONE" && done.created === 3 && done.updated === 1 && done.failed === 4 && done.skipped === 0 &&
          report?.find((r) => r.line === 3)?.result === "CREATED" &&
          volumes?.format === "DIGITAL" && volumes.quantity === 0 && volumes.ebookAccess === "DOWNLOAD" && volumes.watermark === false &&
          volumes.pageCount === 3 && volumes.ebooks.map((e) => e.label).join() === "Tome 1,Tome 2" &&
          volumes.ebooks.every((e) => e.format === "PDF" && e.file.size > 0) &&
          volumes.authors.map((a) => a.name).join() === "Aminata Sow Fall" &&
          essayBook?.ebooks[0]?.format === "EPUB" && essayBook.ebooks[0].fileName === "Nations nègres.epub" &&
          printed?.format === "BOTH" && printed.quantity === 5 && printed.pageCount === 150 && printed.ebooks.length === 1 &&
          printed.ebookAccess === "DOWNLOAD",
        JSON.stringify({ noOptions: message(noOptions), start, done, report, volumes, essayBook, printed }),
      );

      const csv = await (await fetchImportFile(`${up.id}/report?format=csv&lang=fr`)).text();
      check(
        "a locked PDF is not imported, the report names each row's file, and the ZIP goes once the run is over",
        report?.find((r) => r.line === 6)?.code === "FILE_PROTECTED" &&
          (await prisma.book.findUnique({ where: { isbn: locked } })) === null &&
          csv.includes("Ligne;Titre;ISBN;Fichier;Résultat;Détails") && csv.includes(`${tomes};Romans/Tome 2.pdf;Ajouté`) &&
          done?.archive?.size === null && done.archive.files === null,
        JSON.stringify({ csv, archive: done?.archive }),
      );

      const again = await uploadEbooks({ list: { bytes: list, name: "liste.xlsx" } });
      const againPlan = await previewEbooks(again.id);
      const againRow = (line) => againPlan?.rows.find((r) => r.line === line);
      const replaceDone = await replaceList(up.id, list, "liste.xlsx");
      const replaceOther = await replaceList(booksUp.id, list, "liste.xlsx");
      await gql(`mutation D($id: ID!) { deleteImport(id: $id) }`, { id: again.id }, admin.token);
      check(
        "the same ZIP again finds the files already there; a list cannot be swapped once a run started",
        againPlan?.update === 0 && againPlan.create === 1 &&
          [2, 3, 4, 5].every((line) => againRow(line)?.outcome === "UNCHANGED") &&
          says(againRow(2), "INFO", "FILE_ALREADY_THERE") && says(againRow(4), "INFO", "FILE_ALREADY_THERE") &&
          replaceDone === 409 && replaceOther === 400,
        JSON.stringify({ againPlan, replaceDone, replaceOther }),
      );

      // A ZIP alone: the list is made from the files, to complete and send back.
      const alone = await uploadEbooks({ lang: "fr" });
      const made = (await getEbookImport(alone.id)).data?.importJob;
      const madePlan = await previewEbooks(alone.id);
      const madeCsv = await (await fetchImportFile(`${alone.id}/list?format=csv&lang=fr`)).text();
      const byFile = (name) => madePlan?.rows.find((r) => r.book.file === name);
      check(
        "a ZIP alone gets a list made from its files: an EPUB's own metadata, an ISBN in a file name",
        alone.status === 201 && made?.archive?.list === null && made.rowCount === 6 &&
          JSON.stringify(made.columns.map((c) => c.field)) === JSON.stringify(["FILE", "ISBN", "TITLE", "AUTHORS", "PUBLISHED", "CATEGORIES", "DESCRIPTION"]) &&
          byFile("Essais/Nations nègres.epub")?.book.isbn === essay &&
          JSON.stringify(byFile("Essais/Nations nègres.epub").book.authors) === JSON.stringify(["Cheikh Anta Diop"]) &&
          byFile(`Extra/${unlisted}.pdf`)?.book.isbn === unlisted &&
          madeCsv.includes("Fichier;ISBN;Titre;Auteurs;Année;Catégories;Description") &&
          madeCsv.indexOf("Romans/Tome 1.pdf") < madeCsv.indexOf("Romans/Tome 2.pdf"),
        JSON.stringify({ made, madePlan, madeCsv }),
      );

      const swapped = await replaceList(alone.id, Buffer.from(`Fichier;ISBN\r\n${unlisted}.pdf;${unlisted}\r\n`, "latin1"), "petite.csv");
      const swappedJob = (await getEbookImport(alone.id)).data?.importJob;
      const swappedPlan = await previewEbooks(alone.id);
      check(
        "another list replaces the made one, and the files it leaves out are counted",
        swapped === 200 && swappedJob?.archive?.list === "petite.csv" && swappedJob.rowCount === 1 &&
          swappedPlan?.rows[0]?.book.file === `Extra/${unlisted}.pdf` && swappedPlan.unlistedCount === 5,
        JSON.stringify({ swapped, swappedJob, swappedPlan }),
      );
    }
  }
}

async function cleanup() {
  // Through the API, which caches the settings.
  if (created.restoreRules) await created.restoreRules();
  if (created.restoreStructure) await created.restoreStructure();
  if (created.removeLogo) await created.removeLogo();
  created.imageServer?.close();
  // The import centre: its jobs, the headings it learnt, the students its
  // rollover switched off, and the members it added (found by matricule, in
  // case a run stopped before the check could note them). E-book files and
  // ZIPs go through the API, which deletes their bytes too.
  if (created.removeEbookImports) await created.removeEbookImports();
  if (created.imports.length) await prisma.importJob.deleteMany({ where: { id: { in: created.imports } } });
  if (created.rollover) await prisma.user.updateMany({ where: { id: { in: created.rollover } }, data: { inactiveAt: null } });
  if (created.importColumns) {
    await prisma.importColumn.deleteMany({});
    await prisma.importColumn.createMany({ data: created.importColumns });
  }
  const imported = await prisma.user.findMany({ where: { matricule: { startsWith: `IMP${stamp}-` } }, select: { id: true } });
  created.users.push(...imported.map((u) => u.id));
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
  // The authors and categories the book import added, now without books.
  if (created.authorsBefore) {
    await prisma.author.deleteMany({ where: { id: { notIn: [...created.authorsBefore] }, books: { none: {} } } });
  }
  if (created.categoriesBefore) {
    await prisma.category.deleteMany({ where: { id: { notIn: [...created.categoriesBefore] }, books: { none: {} } } });
  }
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
