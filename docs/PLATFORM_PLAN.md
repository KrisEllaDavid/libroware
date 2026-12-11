# Libroware: Platform Plan (v3)

Libroware is moving from a single-university app to a **library platform that any institution
installs in its own datacenter**. Students and staff use it as a web app (installable PWA) over
the school's LAN. The previous roadmap is in `UPGRADES.md`; that work has shipped and this plan
builds on it.

> Status: **approved**, 2026-12-08. Decisions **[D1]**–**[D4]** are in §10.

---

## 1. Target

| | |
|---|---|
| **Delivery** | One Docker Compose stack (database, API, web server) installed on a VM in the institution's datacenter, with its storage. |
| **Tenancy** | **One institution per installation.** Each school gets its own instance, database and files. Nothing is shared between schools, which keeps their data separate and the code simple. |
| **Access** | Browsers on the campus LAN (phones, tablets, desktops) at one address, e.g. `https://library.univ-x.cm`. |
| **Install on devices** | PWA. Android/desktop Chrome show an install prompt; iOS shows "Share, then Add to Home Screen" instructions. |
| **First run** | A setup wizard identifies the institution (name, logo, colours, rules), and that branding is applied throughout the app. |
| **Data** | Admin imports students (Excel/CSV/PDF), the book catalogue (Excel/CSV) and e-books (PDF/EPUB files) from the UI. |
| **UI** | shadcn/ui components, with responsive layouts for mobile, tablet and desktop, each suited to the role using it. |

### What "work like ESIGNpreps" means here

Borrowed from `../esignprep`:

- **Single-origin stack.** The nginx container serves the SPA and reverse-proxies `/graphql`,
  `/files` and `/api` to the API, so the client uses relative paths, with no CORS setup and no
  per-environment API URL.
- **Container setup.** Compose stack, healthchecks, migrations run on boot (`prisma migrate deploy`),
  non-root API image, named volumes, a production overlay, and config that refuses to start
  when a secret is missing.
- **Private file storage.** Files are streamed behind an authorization check with range requests
  and short-lived tokens, with optional per-user watermarks on PDFs. Cloudinary is kept as an
  optional driver.
- **App shell.** shadcn/ui (new-york style, lucide icons, sonner toasts), `useInstall` hook,
  service worker (`sw.js`) caching only the app shell, update flow, PDF viewer (pdf.js).
- **Verification scripts.** `scripts/*-check.mjs` run against a live stack.

Not borrowed: payments (NotchPay), paid offers and entitlements.

From `../Tok/tokFrontend`: the **web/mobile parity** rule (every feature ships on every screen
size in the same batch, through shared components), self-hosted fonts and **no third-party
requests at load**, and the service-worker versioning discipline.

---

## 2. Constraints of a datacenter LAN

These shape every phase:

1. **Assume no internet access.** The app used to call `ui-avatars.com` (avatars),
   `fontshare.com` (fonts), `cdn.jsdelivr.net` (image-compression worker) and `openlibrary.org`
   (ISBN lookup). On an isolated LAN these break silently. Done in Phase 0: fonts are self-hosted,
   avatars are locally rendered initials, photos compress without the CDN worker, and ISBN lookup
   is optional "online enrichment" that times out with a clear message. Remaining: covers found
   by ISBN lookup are still remote OpenLibrary URLs (Phase 3 downloads them into storage).
2. **PWA install and service workers need HTTPS.** Browsers only allow them on `https://` or
   `localhost`. `http://192.168.x.x` can open the app, but it will **never** show an install
   prompt or work offline. See **[D1]**.
3. **Email is often missing.** Imported students may have no email and the server may have no
   SMTP. Account activation must work without email (§6.3).
4. **Updates and backups are the institution's job.** That needs simple `install`, `update`,
   `backup` and `restore` scripts, plus an offline image bundle for VMs with no internet
   access at all.

---

## 3. Phase 0: Stabilise the foundation

Before building on it:

- [x] **Fix migration drift.** `schema.prisma` defines `Fine`, `Reservation`, `AuditLog`,
      `deletedAt`, `Review.userId` and more, with no migration for them. Write one catch-up migration.
      `Review.userId NOT NULL` needs a backfill step if any deployed database has reviews.
- [x] Commit the local-dev fixes: dotenv loaded first (`backend/src/index.js`), Vite proxy in
      network mode.
- [x] Stop committing `backend/generated/prisma`. It was stale; generate it at install/build instead.
- [x] Fix the `express-rate-limit` IPv6 key warning and apply the limiter to `login`.
- [x] Remove internet dependencies (see §2.1).
- [x] Add a `/health` endpoint, then a first `scripts/smoke-check.mjs` (login, catalogue, borrow, return).
- [x] Security and correctness fixes found during the conversion: self-promotion to ADMIN through
      `updateUser`, password change without the current password, loans/fines/reservations readable
      by other users, late returns never fined, reviewers' emails public, a race on the last copy,
      dates serialised as unparseable epoch strings (now a `DateTime` scalar), unescaped names in emails.
- [x] Frontend typechecks again: hand-written stubs had replaced the real Apollo and React Router
      types (33 errors); the frontend image now runs `tsc` before building.
- [x] Convert the backend to TypeScript **[D2]** (tsc build, typed Prisma client, Dockerfile modelled on esignprep's).
- [x] Remove Capacitor (`android/`, `capacitor.config.ts`, `@capacitor/*`, `cap:*` and `android:*` scripts) **[D3]**.
- [x] Dependencies with published vulnerabilities updated (2026-12-11). Backend: sharp 0.35
      (flaws in its image libraries, reachable through uploaded photos, covers and logos),
      nodemailer 10, Express and the rest within range. The Prisma CLI's config loader gets
      fixed `effect` and `deepmerge-ts` through `overrides` until a Prisma 6 release has them.
      Frontend: React Router 7, i18next 27, Vite 7.3; cssnano is gone (Vite minifies the CSS
      itself). Left: `@graphql-tools/utils`, held below its fix by Apollo Server (the flaw is in
      a function nothing here calls), and electron-builder's packaging tools, already at their
      latest. The smoke check makes its test passwords for each run instead of writing them in
      the code.
- [x] Screens download on demand (2026-12-11). The sign-in screen needs 639 KB of script
      (200 KB gzipped) instead of 1.6 MB (480 KB): each page and admin tab comes the first time
      it is opened, so a member never downloads the staff screens and the charts come with the
      dashboard. React, Apollo and i18n sit in files of their own, which browsers keep across
      updates. A page opened before an update reloads once to reach the new version; a screen
      that still cannot be downloaded says so and offers a reload. Also fixed: the live-updates
      stream closes when a page is left, so a page kept for Back no longer holds one of the six
      connections a browser allows per server over plain HTTP (after a few reloads, screens
      waited for their data); the QR label sheet sits above the tabs, and prints (it printed a
      blank page).

## 4. Phase 1: The installable appliance

Operator guide: [deploy/README.md](../deploy/README.md).

- [x] Compose stack `db` + `api` + `web` + `backup` (+ `acme` with Let's Encrypt). nginx serves
      the app and the API on one origin: `/api/*`, `/graphql`, `/files/`, `/health`, PWA headers,
      SPA fallback, 600 MB upload limit. The API accepts requests from its own pages under any
      name or LAN address (Origin matched against Host), so no origin list needs maintaining.
- [x] **Storage location.** Everything under `DATA_DIR` (default `/srv/libroware`): `db/`,
      `storage/` (`STORAGE_ROOT`, owned by uid 1001, checked at API boot), `backups/`, `certs/`,
      `acme/`. Postgres uses ICU collation, so French titles sort correctly.
- [x] HTTPS per **[D1]**: `deploy/cert.sh` with Let's Encrypt over DNS-01 (acme.sh, provider API,
      auto-renewal; nginx reloads when the files change), manual TXT, imported certificate, or
      self-signed. Port 80 redirects to HTTPS; HSTS only with a trusted certificate.
      *Let's Encrypt itself is untested: it needs a real domain and DNS API credentials.*
- [x] `install.sh`: checks Docker, asks the questions (or takes flags), generates secrets into
      `.env`, loads or pulls images, starts the stack, sets up the certificate and creates the
      first administrator. The **setup code** is generated into `.env` now; printing it moves to
      Phase 2 with the wizard that uses it.
- [x] `update.sh` (backup, replace scripts, load or pull images, restart; migrations on boot,
      rollback instructions on failure), `backup.sh` / `restore.sh` (`pg_dump` plus storage archive;
      a pre-restore backup first), nightly backup container with retention.
- [x] `.github/workflows/release.yml`: on a `v*` tag, builds the images, installs the offline bundle
      on the runner and checks it, then pushes to GHCR and attaches both bundles to a release.
      **New GHCR packages are private**: make `libroware-api` and `libroware-web` public (or use
      the offline bundle) so schools can pull them.

Tested on 2026-12-09 from an offline bundle in a Linux container driving Docker: install, the
smoke check (21/21) over HTTPS through nginx, backup, restore and undoing a restore, certificate
import (and refusal of a mismatched key), update to a new version, and the nightly schedule.

## 5. Phase 2: Setup wizard and branding

**First run.** While no institution is configured, the setup wizard replaces the app. On a fresh
install it asks for the **setup code** printed by `install.sh`, so nobody else on the LAN can claim
the instance first, and creates the first administrator. On an install upgraded from a version
without it, the existing administrators sign in and fill in the rest. Once finished, it locks
permanently.

Wizard steps:

1. **Identity.** Full name, short name, type (university, school, institute), address, contact,
   **logo**, primary and accent colours (with a contrast check), default language (fr/en).
2. **Library rules.** Loan period, maximum loans and renewals per **patron category**
   (student, staff, teacher), reservation hold time, and **whether to charge late fines at all**;
   if so, the daily rate and currency (XAF default).
3. **Academic structure** (can be skipped). Faculties, departments, programmes and levels,
   used by student import and reports.
4. **Administrator account.**
5. **Review and finish.**

**Branding inside the app [D5].** The app is Libroware: its name, logo, icons, page title and
installed-app name never change. Each install belongs to an institution, whose **logo and
colours** appear inside it: the logo and name beside Libroware's mark in the header and on the
sign-in page, the name under Libroware on the splash, and the colours across buttons, links,
the header and charts (CSS variables built from the two colours). Later: emails, QR labels,
printed credential slips, PDF watermark. Everything stays editable in **Settings**. The
hardcoded "Congo-Cameroon Interstate University" text is removed.

**Fines are optional.** Many institutions don't charge them. With fines off (the default for a
new install), late returns record no fine, and the app shows nothing about them: no Fines tabs,
totals, badges, fine notices or "late fee" wording in emails. Fines already recorded are kept and
reappear if fines are switched back on. An existing install that has fines keeps them on.

Progress:

- [x] `Institution` settings row (one per install) with a public `institution` query; library
      rules (`finesEnabled`, daily rate, currency, reservation hold hours) editable by admins in
      **Admin → Settings** through `updateLibraryRules`, and audited. Replaces the in-memory fine
      rate and `FINE_RATE_PER_DAY`.
- [x] Setup wizard and setup code: `setupStatus`, `verifySetupCode` (throttled, 10 tries per
      15 minutes per address), `completeSetup` (locks the row, so two wizards cannot both finish);
      `install.sh` prints the code instead of creating an administrator. Identity, contact details,
      colours (with a contrast warning), default language and library rules; the same fields
      under **Admin → Settings**. Tested in Chrome on a fresh install and on an upgraded one.
- [x] Branding: colour ramps generated from the two colours at runtime (Tailwind reads CSS
      variables, so every `emerald`/`purple` class follows them, charts and artwork included);
      logo upload (PNG, JPEG, WebP, SVG; stored as a trimmed PNG with `sharp`, never served
      as uploaded) in the wizard and in **Settings**; the institution's logo and name beside
      Libroware's in the header and on the sign-in page; `/manifest.webmanifest` served by the
      API (Libroware's name and icons, the institution's theme colour and language).
- [x] Member records (2026-12-09). Each person has a **category** (student, teacher, staff,
      visitor; their role still decides what they can do) and a record: photo, names, gender,
      nationality, email, phone; for students the matricule (required, unique, upper-case), class
      and field of study; for teachers and staff a matricule, department and position; for
      visitors their organisation and ID document number. Fields outside the category stay
      empty. Librarians keep members' records and admins everyone's; a member may change their
      own phone, not their record, and other members never see it. **Admin → Users** lists,
      filters by category and searches by name, matricule or phone; each record opens read-only
      with an Edit button. Photos are kept on the server (cropped square, re-encoded), so they
      work without Cloudinary; the checkout shows them to the desk.
- [x] Loan rules per category (2026-12-09): loan period, books at once and renewals for each
      member category, set in the wizard and under **Settings → Library rules** (defaults:
      students 14 days, 3 books, 1 renewal; teachers 30/10/2; staff 21/5/1; visitors 7/1/0;
      0 books closes borrowing to a group). Requests waiting for approval count towards the
      limit, and nobody goes over it, the desk included. Members choose a return date within
      their period and renew from **My Books** while the loan is not overdue and nobody is
      waiting for the book; the desk can renew or extend any loan, and its extensions count as
      renewals. The desk's checkout starts from the member's period and shows how many books
      they hold.
- [x] Academic structure (2026-12-09): faculties (or schools), departments and programmes as a
      tree, and an ordered list of levels (with LMD and secondary presets). An optional wizard
      step, and a card under **Settings**; both edit a draft that is saved in one go. Members
      link to it: a student to a programme and a level, a teacher or staff member to a
      department, picked from lists in the member form ("not in the list" keeps free text).
      Renaming a unit renames it on every record; removing one keeps its name as text on the
      records filed under it.

## 6. Phase 3 & 4: Storage, e-books and imports

### 6.1 Storage drivers
A `StorageDriver` interface (`put`, `getStream(range)`, `delete`, `stat`) with three drivers:
- **`local`** (default): files under `STORAGE_ROOT`.
- **`cloudinary`**: the existing integration, kept and moved behind the interface.
- **`s3`** (later): S3-compatible storage such as MinIO, for datacenters that run object storage.

A `File` table records `driver`, `key`, `mime`, `size` and `sha256`. Covers, avatars, logos and
e-book files all go through it. Switching drivers is a setting, and existing files keep the
driver they were stored with.

Remote cover URLs (from the OpenLibrary lookup, or existing Cloudinary covers) are fetched once
when internet is available and stored through the active driver, so the catalogue never depends
on an outside host at read time.

### 6.2 E-books
- `Book.format`: `PHYSICAL | DIGITAL | BOTH`. A digital book has one or more files (PDF first,
  EPUB next).
- **Reader in the app.** PDF via pdf.js (esignprep's `PdfViewer`), EPUB via epub.js. Files
  stream behind the auth check with short-lived tokens and range requests, so large books open
  quickly.
- **Per-book access policy:** read online only, or downloadable; optional watermark with the
  reader's name and ID number. Reading progress and bookmarks are saved.
- Large uploads stream to disk instead of being held in memory (esignprep's upload pattern).

### 6.3 Import centre (admin)
One flow for every import: **upload → detect columns → map columns (mapping saved for next
time) → preview with per-row errors → dry run → run as a background job with progress →
downloadable report** (created, updated, skipped, errors).

- **Students and staff.** Excel/CSV, plus **PDF on a best-effort basis**. PDF tables come out
  messy, so a PDF import always lands in the editable preview grid before anything is saved.
  Records are matched on **student ID** (`matricule`), falling back to email, so re-importing
  updates people instead of duplicating them. Fields: student ID, names, email
  (optional), phone, faculty/department/level, patron category, card expiry.
- **Logging in without email.** Login works with matricule or email. Default passwords follow the rule chosen at import **[D4]**.
- **Year rollover.** Importing the new year's list can mark students who are missing from it
  as inactive, after the admin confirms. Nothing is deleted.
- **Book catalogue.** Excel/CSV, matched on ISBN.
- **E-books in bulk.** A ZIP of files plus a spreadsheet linking each filename to its metadata
  (or ISBN).
- **Exports** of every list (CSV/XLSX).

Progress:

- [x] Storage drivers (2026-12-09). `StoredFile` rows (driver, key, type, size, SHA-256) for
      covers, photos and the logo, served at `/files/<id>` with range requests, ETags and
      year-long caching (a new upload gets a new id, so an address never changes meaning).
      Drivers: `local` (default) and `cloudinary` (private raw assets, always read back
      through the API, so browsers never call Cloudinary); `s3` is still to come.
      **Settings → Files and storage** chooses where new files go (Cloudinary only when the
      server has `CLOUDINARY_URL`), shows what is stored, and lists images still at outside
      addresses. Those (ISBN-lookup covers, older Cloudinary uploads) are copied in a few
      seconds after a book is saved, every 30 minutes, or on request; a one-pixel placeholder
      or a 404 clears the address, while a failure retries later (so a captive portal's page
      clears nothing). Photos and a logo stored by earlier versions are adopted at start-up
      where they are. Files nothing points at are removed after a day. The Cloudinary driver
      has not yet been run against a real Cloudinary account.
- [x] E-books, PDF (2026-12-09). A book is print, e-book or both (`Book.format`); an
      e-book only has no copies, and cannot be borrowed or reserved. Staff upload one PDF per
      book or per volume from the book form (up to 200 MB each, streamed to disk, checked for
      a real PDF and refused if it is password-locked), name each file, and choose whether
      readers may download it and whether each copy carries the reader's name. Members open
      it from the catalogue in a pdf.js reader (`/read/<file>`) that loads by range request
      (a 3 MB book opened on about 330 KB), with page jump, zoom, rotation, fold-out pages
      fitted to the screen, a volume switcher, bookmarks, a download button when allowed,
      and their place saved and offered under **Continue reading** on their dashboard. Files
      stream through `/files/<id>` with a link signed for that reader (12 hours to read, 10
      minutes to download), and access is checked again on every request. A watermarked book
      is stamped once per reader (name and matricule across each page, the institution and
      reader in the footer) and the copy cached for 30 days. EPUB is next.
- [x] Live updates (2026-12-09). A change shows on every open screen allowed to see it,
      within a moment and without a reload: a new photo in the nav on the member's other
      devices and in the staff member list, a desk checkout on the borrower's dashboard, a
      request on the desk's bell. Every write is noted by the Prisma extension in `db.ts`;
      a request's notes are published on `GET /events` (a text/event-stream, one per
      visible tab) once its response is done, so any transaction in it has committed. Staff
      hear of every change, members of the catalogue and settings and of their own records;
      an event names only the kinds of record that changed, and the screen refetches what it
      shows through the usual access checks. What a query writes as it reads (marking loans
      overdue), and writes that changed nothing, are not announced, so screens cannot loop.
      A hidden tab lets its stream go after 15 s and catches up when shown; others' changes
      are spread over a second so a busy desk does not have every phone ask at once. The
      signed-in user now comes from the server through the Apollo cache instead of a copy
      saved at login, which is why a new profile photo used to stay old in the nav. Settings
      drafts follow the saved values but never overwrite unsaved edits. nginx passes
      `/api/events` unbuffered.
- [x] Roles checked on every request; Requests & loans; History (2026-12-09). The session
      token now only says who signed in: role and deletion are read from the account on
      each request, the upload route and the live stream included, so a librarian made a
      member loses staff access at once with the same session, and a deleted account's
      session and open streams stop (a changed account is rechecked on the streams).
      The desk page is now "Requests & loans": the requests waiting for approval always
      show, oldest first, and say where requests come from when there are none; the tab
      carries an amber count, and the dashboard says when requests wait, with a link.
      Loans on the desk are searched and paged on the server (`borrows(statuses, search,
      order)`), overdue ones included, which the old list missed. "Borrow history" became
      "History", with two views: Loans (filter by requests, on loan, overdue, returned) and
      Reading (`readingHistory`: who read which e-book and volume, page reached, when they
      started and last read; staff only; `ReadingProgress.startedAt` added). Both pages,
      their dialogs and the pager are in French too. The admin tab now follows the address,
      so links, Back and reload land on the right tab.
- [x] E-books, EPUB (2026-12-09). Staff upload EPUBs beside PDFs, in the same place and
      under the same 200 MB limit. An upload is checked by opening its container and package
      (fflate and fast-xml-parser, reading only those small files). It is refused if it is not
      an EPUB (415), if it is damaged, or if a publisher's DRM locks it (`rights.xml`, or
      anything in `encryption.xml` beyond font obfuscation) (422). It has no page count. A
      watermarked EPUB is stamped per reader: a line with the institution, reader and matricule
      at the top and foot of every chapter (pinned to the foot of each page in a fixed-layout
      book), repacked as a valid EPUB ("mimetype" first and stored). The copy is cached like
      the PDFs and is what downloads, as `.epub`. The reader (`/read/<file>`) loads epub.js in
      its own chunk (about 108 KB gzipped, fetched only when an EPUB is opened). It downloads
      the file with a progress bar and lays it out in pages: two side by side from 800 px,
      chapters in sandboxed frames with scripts off. Pages turn with the arrows, the arrow
      keys, a swipe or a tap near an edge. There is a contents panel (nested entries,
      current chapter marked) and a text size from 80 % to 200 %, kept per browser. The
      app's dark theme recolours the text (fixed-layout pages keep their paper). Places are
      CFIs, checked by the server. Percentages are estimated from the chapter until the book
      has been measured in the background; the measurements are kept in the browser.
      Bookmarks take their chapter's name and show how far through they are. **Continue
      reading** and reading history show a percentage for EPUBs. Also: the closed side
      panel and the phone menu no longer cast a shadow at the screen's edge, and can no longer
      be reached with Tab while closed. If a book's watermark setting is changed after readers
      started it, their saved places shift by one block (the stamp line counts in CFIs).
- [x] Accounts for the import centre (2026-12-10), the groundwork for importing member lists.
      **Email is optional**: an account needs an email or a matricule, and keeps one (a
      change that would leave neither is refused, a category change that drops the
      matricule included). **Sign-in takes either** [D4]: anything with "@" is an email
      (exact first, then ignoring case), anything else a matricule (case and spaces
      ignored). The form reads "Email or matricule"; older clients sending `email` still
      work. A wrong password still gets one message for both; past the password, an
      inactive account or a lapsed first password is told why. **First passwords lapse**:
      a password set by staff (new account or reset) must be changed at first sign-in, and
      stops working after `Institution.initialPasswordDays` (default 30, 1 to 365, in
      **Settings → Library rules → Accounts**) if it never is; the member's own password has
      no deadline. The member form says how long, and the record shows the date to staff.
      **Accounts can be switched off** (`User.inactiveAt`, `setUserInactive`): staff who
      keep the record switch it off or back on from the record, never their own. It is
      signed out at once (open screens included), cannot sign in, and the desk cannot lend
      to it or approve its requests. Nothing is deleted. The member list shows active
      accounts by default; an Active / Inactive / Everyone filter appears once any account
      is switched off, and inactive ones carry a tag. Where an email was shown (the menu,
      lists, the recycle bin, fines, the audit log), the matricule stands in. Reviews now
      say whether the reader wrote them (`Review.mine`) instead of being matched by email.
      Emails are skipped for members without an address.
- [x] Import centre: member lists (2026-12-10). A new admin tab, **Import**, takes an Excel
      or CSV list (up to 10 MB, 10,000 rows, 60 columns; `POST /api/imports/members`). CSV
      in UTF-8 or Windows-1252, with commas or semicolons, is recognised. The file is
      kept with its `ImportJob`, so the admin can pick another sheet or the line that
      holds the headings (guessed past title lines, shown with the sheet's own line
      numbers). Each column is matched to a field from its heading. A choice the admin
      corrects is remembered for the next list (`ImportColumn`). Before anything is saved,
      every row shows what it will do (add, update, already up to date, problem, left out),
      with the reason for each problem. Problems include a missing name, no matricule or
      email to sign in with, a duplicate in the list, an email held by someone else, a
      staff account, and a member in the recycle bin. Rows are matched on matricule, then
      email. The admin can correct a row
      or leave it out; corrections change the import, not the file. **First passwords**
      [D4] are random, made from characters that read cleanly off paper, or follow a rule
      built from {MATRICULE} {LASTNAME} {FIRSTNAME} {INITIALS} {BIRTHYEAR} {YEAR}
      {RANDOM4}. A rule is shown with an example and a warning when it is the same for
      everyone, guessable by classmates, or only weak. Members added must change their
      password at first sign-in, and it lapses like any other first password. The run is a
      background job in the API, in batches of 25, with progress on screen. A run cut short
      by a restart carries on from where it stopped, and the same list run again changes
      nothing. The **year rollover** asks for confirmation, shows who it would switch off,
      and only switches off students missing from the list; nothing is deleted. A member it
      switched off comes back with the next list that names them. Afterwards: counts, a
      report of every row (filterable), and the report and first passwords as Excel or CSV
      (semicolons and a BOM in French). There are also **printable slips**: eight per A4
      page, with the logo, name, matricule, password, sign-in address and expiry date. The
      passwords are kept encrypted (AES-256-GCM, key derived from `JWT_SECRET`) only until
      they have all lapsed, or until the admin forgets them sooner. They never reach the
      browser's saved cache. PDF member lists, books, e-books in bulk and exports are next.
- [x] Import centre: the book catalogue (2026-12-11). The Import tab now asks what a list
      holds, members or books (`POST /api/imports/books`), and offers the last choice
      first. A book list goes through the same steps as a members list: sheet and heading
      line, columns matched from their headings (ISBN, title, subtitle, authors,
      categories, year, pages, copies, description) and remembered per kind, every row
      checked before anything is saved, corrections, a background run and a report. Books
      are matched on **ISBN**. An ISBN-10 and its ISBN-13 are the same book, however either
      is written (hyphens, spaces, "ISBN", a leading zero the spreadsheet dropped). A last
      digit that does not check is a warning. Authors are read as lists name them
      ("Achebe, Chinua; Soyinka, Wole", "BÂ Mariama", "Collectif" for none). They are
      matched to the catalogue's however the name is ordered, accented or capitalised, and
      categories by name. Those the catalogue lacks are added once, with the first book
      that names them, and the check lists them. A book already there is updated with
      what the row says: an empty cell changes nothing, and authors and categories are
      added, never taken away. A changed title is flagged, in case the ISBN is wrong.
      Options: each row is a **title** (with its copies) or **one copy** (an inventory
      register, whose rows with the same ISBN are counted), and the copies are the
      library's **total** or **new copies to add**. A list cannot leave the library fewer
      copies than are on loan, and a run that meets loans made since the check leaves that
      book as it was. An e-book only that gains copies becomes print and e-book. Problems
      include a missing or malformed ISBN, a new book without a title or year, a duplicate
      in the list, and a book in the recycle bin. A book's **page count** is now optional
      (migration `books_import`): stock lists rarely give one, and the book form no longer
      requires it. Books without an ISBN cannot be imported. PDF member lists, e-books in
      bulk and exports are next.
- [x] Import centre: e-books in bulk (2026-12-11). The Import tab's third kind takes a ZIP of
      PDF and EPUB files, up to 4 GB, with its list beside it or inside it
      (`POST /api/imports/ebooks`). Without a list, one is made from the files: an EPUB's
      own title, authors, year, ISBN and description, an ISBN in a file name, else a title
      from the name. It can be completed row by row, or downloaded (Excel or CSV), filled
      in a spreadsheet and sent back in its place. Each row names a file, found however
      the name is written (with or without its folder or extension, a Windows path, other
      accents or capitals); when several files share a name, the row must give the
      folder. Books are matched on ISBN, as in the catalogue import, and rows with the same
      ISBN are volumes of one book, each with its label ("Tome 2"); the first row
      describes the book. A new book becomes an e-book with the import's options (read in
      the app only, or download too; each copy marked with the reader's name). A printed
      book becomes print and e-book, and a book without a page count takes its PDF's.
      Files the list leaves out are named before the run, a file the book already has is
      not stored twice (same SHA-256), and a book holds 20 files at most. Problems include
      a row without a file, a file the ZIP lacks, one named by two rows, a file that is
      not a PDF or EPUB, encrypted in the ZIP, or over 200 MB. A PDF or EPUB locked by a
      password or a publisher's DRM is found during the run and reported. The ZIP is read
      from disk through its directory (ZIP64; names from Windows tools in the old DOS
      code page), never whole in memory. The API checks for room first (twice the ZIP plus
      256 MB free). Nginx streams this one upload with a 4.2 GB limit, and the API waits up
      to two hours for it over slow Wi-Fi. The ZIP is kept under `imports/` in storage
      until the run is over, the import is discarded, or the six-hourly sweep finds it
      without a pending import. The report gives each row's file. Migration `ebooks_import`
      (`EBOOKS` kind, `ImportJob.listName`). E-books without an ISBN cannot be imported,
      and a list made from the files does not read a PDF's own title or author. PDF
      member lists and exports are next.

## 6A. Reading in the library without borrowing

Decided 2026-12-11, to be built once section 6 is finished (e-books in bulk, PDF member
lists, exports) and before section 7. A member who spends two hours reading in the hall
uses the library as much as one who borrows. Today only loans and e-books read in the app
are recorded, so this activity is invisible.

- **Who records it.** The member asks the librarian, who finds the book(s) on the shelf.
  Then either the member (from their phone) or the librarian or admin (at the desk) records
  the book(s) to be read in the library. Each book can be found by name, by scanning its
  barcode or QR label, or by typing its ISBN, with as little typing as possible.
- **Approval.** A member's request waits for the desk, and approving it is the moment the
  books are handed over. Staff recording it is approved at once.
- **Everything a loan touches follows.** Copies being read are off the shelf and cannot be
  lent until they are handed back at the desk. Each reading has a start and an end, so the
  time spent is known. It appears on the desk (requests waiting, readings in progress), on
  the member's dashboard and history, and in History beside loans and e-book reading. It
  also counts in the dashboard's activity summary and in exports and reports, and goes out
  in live updates. Readings still open at closing time are flagged for the desk.

## 7. Phase 5: UI rebuild (shadcn, responsive per role)

- Adopt shadcn/ui as esignprep does (`components.json`, new-york style, Radix, lucide, sonner)
  and replace the hand-made `components/ui/*` one screen at a time.
- Breakpoints: **mobile** < 640 px, **tablet** 640–1024 px, **desktop** ≥ 1024 px. Each feature
  ships on all three in the same batch (Tok's parity rule).

| Role | Primary device | Layout |
|---|---|---|
| **Student / staff** | phone | Bottom tab bar (Home, Catalogue, My books, E-books, Profile). Sidebar on tablet and desktop. |
| **Librarian** | tablet at the desk | **Circulation desk** screen: scan a student card or book QR with the camera, then check out, return or renew in a couple of taps. Desktop works too. |
| **Admin** | desktop | Sidebar plus data tables (sort, filter, bulk actions); import centre, settings, reports. Usable on tablet. |

- Plain and simple: no decorative animation, no AI features. Dark mode and fr/en remain.
- The Electron server-URL settings screen is shown only inside Electron, never in the web app.
  On first launch the desktop app asks for the institution's server address; the hardcoded
  `REMOTE_URL` (an old public IP in `frontend/src/config/api.ts`) goes away.

## 8. Phase 6: PWA

- Dynamic manifest (§5) and a `sw.js` modelled on esignprep's: cache the app shell only, **never**
  `/graphql` or `/files`, a new version waits and swaps while the app is in the background, and
  the version number is bumped on every change.
- `useInstall` (ported from esignprep): an **install prompt on the first visit**, which on Android
  and desktop opens the native install dialog and on iOS opens a sheet with the
  Share → Add to Home Screen steps. "Not now" is remembered.
- The existing offline banner and offline mutation queue are kept.

## 9. Later improvements

In rough priority order:
- **Copy-level tracking.** Each physical copy gets its own barcode, shelf location and condition,
  replacing the current `quantity`/`available` counters. Real circulation and inventory need it.
- Printable **library cards** with a QR code; batch printing after an import.
- Reports (loans per faculty, most-read titles, overdue) with CSV/PDF export.
- In-app notifications for "your reservation is ready", where email is not configured.
- Public catalogue that can be browsed without logging in (a setting).
- LDAP / Active Directory sign-in for institutions that already have a directory.
- Multiple branches (campuses) within one institution.

## 10. Decisions

Settled 2026-12-08.

- **[D1] HTTPS: the institution's domain + Let's Encrypt.** The school points a name (e.g.
  `library.univ-x.cm`) at the VM's LAN IP in its DNS. The installer obtains a trusted certificate
  through a **DNS-01 challenge**, so the VM never needs to be reachable from the internet, and
  renews it automatically. Every phone trusts it with nothing to install. Requirement for the
  institution: a domain it controls, with API access to its DNS provider (or manual TXT records).
- **[D2] The backend becomes TypeScript** (as esignprep's is), converted in Phase 0 before the
  big feature work.
- **[D3] Capacitor is removed** (the PWA covers phones and tablets). **Electron is kept** as the
  PC version; it loads the institution's server URL. Chrome and Edge can also install the PWA on
  a PC, which may make Electron optional later.
- **[D4] Students log in with their matricule** (email optional). At import, the admin sets the
  **default password rule**: random by default, or a pattern built from tokens such as
  `{MATRICULE}`, `{LASTNAME}`, `{FIRSTNAME}`, `{INITIALS}`, `{BIRTHYEAR}`, `{YEAR}`,
  `{RANDOM4}`. A pattern made only of public details (matricule, names) is guessable by
  classmates, so the UI warns when a pattern has no random or private part. Safeguards: the
  password must be changed at first login, it **expires** after a configurable number of days
  if unused, and logins are rate-limited. Credentials can be printed as branded slips or
  exported to CSV for distribution.

- **[D5] Libroware stays Libroware** (settled 2026-12-09). The app's name and logo are never
  replaced; an install belongs to an institution, which adds its own logo and colours inside
  the app, shown beside Libroware's.

## 11. How we work

- One phase at a time, each ending with the stack running from an empty database and the check
  scripts passing.
- Schema changes only through Prisma migrations.
- Every feature ships on mobile, tablet and desktop in the same batch.
- This file is updated as decisions are made and items ship.
