/**
 * GraphQL schema. Kept as a TypeScript module so the compiled build carries it
 * (tsc does not copy .graphql files into dist/).
 */

export const typeDefs = /* GraphQL */ `#graphql
"An ISO-8601 date-time string."
scalar DateTime

type User {
  id: ID!
  "Optional: members imported from a list often sign in with their matricule instead."
  email: String
  firstName: String!
  lastName: String!
  role: Role!
  "The photo's address: /files/<id> once stored here."
  profilePicture: String
  requiresPasswordChange: Boolean
  "Staff only: when a password set by the library stops working, if it is still unchanged."
  passwordExpiresAt: DateTime
  "Set while the account is inactive: it cannot sign in or borrow. Seen by the person and staff."
  inactiveAt: DateTime
  "Who they are to the institution. Their role decides what they can do."
  category: MemberCategory!
  # The record below is shown to the person and to library staff; other members get null.
  "Student or staff ID."
  matricule: String
  gender: Gender
  "ISO 3166-1 alpha-2 code, e.g. CM."
  nationality: String
  phone: String
  "Students: class or level, e.g. L2 or Terminale C."
  level: String
  "Students."
  fieldOfStudy: String
  "Teachers and staff."
  department: String
  "Teachers and staff: title or job."
  position: String
  "Visitors: the school, company or organisation they come from."
  organisation: String
  "Visitors: the number on the identity document they showed."
  idNumber: String
  "Where they belong in the academic structure: a student's programme, a teacher's department."
  unit: AcademicUnit
  "Students: their level in the academic structure."
  academicLevel: AcademicLevel
  "The loan rules of their category."
  loanRule: LoanRule!
  borrowedBooks: [Borrow!]!
  createdAt: DateTime!
  updatedAt: DateTime!
  deletedAt: DateTime
  activeBorrowCount: Int!
  "Books out or waiting for approval: what loanRule.maxLoans limits."
  heldLoanCount: Int!
  overdueBorrowCount: Int!
  outstandingFines: Float!
}

enum Role {
  USER
  LIBRARIAN
  ADMIN
}

enum MemberCategory {
  STUDENT
  TEACHER
  STAFF
  VISITOR
}

enum Gender {
  FEMALE
  MALE
}

"Record fields whose earlier values are offered while typing."
enum MemberTextField {
  LEVEL
  FIELD_OF_STUDY
  DEPARTMENT
  POSITION
  ORGANISATION
}

"Print copies, an e-book, or both."
enum BookFormat {
  PHYSICAL
  DIGITAL
  BOTH
}

"What readers may do with a book's e-book."
enum EbookAccess {
  "Read in the app only."
  ONLINE
  "Read in the app, or download a copy."
  DOWNLOAD
}

enum EbookFormat {
  PDF
  EPUB
}

"One file of a book's e-book: the whole book, or a volume of it."
type EbookFile {
  id: ID!
  book: Book!
  format: EbookFormat!
  "Shown to readers when a book has several files, e.g. Volume 2."
  label: String
  "The name it was uploaded under. Library staff only."
  fileName: String
  "PDFs only: an EPUB reflows to the screen, so it has no fixed pages."
  pageCount: Int
  "In bytes."
  size: Float!
  createdAt: DateTime!
  "Where the signed-in reader is in it."
  myProgress: ReadingProgress
  myBookmarks: [Bookmark!]!
}

type ReadingProgress {
  ebookFile: EbookFile!
  "Who is reading. Library staff see everyone's (reading history); members only their own."
  user: User!
  "A page number in a PDF; a CFI, epubcfi(...), in an EPUB."
  position: String!
  "How far through, from 0 to 1."
  fraction: Float!
  "When this reader first opened the file."
  startedAt: DateTime!
  "When they last moved on in it."
  updatedAt: DateTime!
}

"How a list of loans is sorted."
enum BorrowOrder {
  "Most recent first (the default)."
  NEWEST
  "Oldest first: requests in the order they came in."
  OLDEST
  "Earliest due first: the most overdue at the top."
  DUE
}

type Bookmark {
  id: ID!
  "A page number in a PDF; a CFI, epubcfi(...), in an EPUB."
  position: String!
  label: String!
  createdAt: DateTime!
}

"""
A link that streams an e-book file to the reader who opened it. It works for
12 hours for reading, 10 minutes for a download, and is checked again on every
request.
"""
type EbookLink {
  url: String!
  expiresAt: DateTime!
}

type Book {
  id: ID!
  title: String!
  isbn: String!
  description: String
  publishedAt: DateTime!
  """
  The cover's address: /files/<id> once stored here, or an outside address
  (from ISBN lookup) until the server copies it in.
  """
  coverImage: String
  "Not known for every book (stock lists rarely give it)."
  pageCount: Int
  format: BookFormat!
  "Print copies; 0 for an e-book only."
  quantity: Int!
  available: Int!
  ebookAccess: EbookAccess!
  "Every page (PDF) or chapter (EPUB) of the e-book carries the reader's name and ID number."
  watermark: Boolean!
  "Oldest first."
  ebooks: [EbookFile!]!
  authors: [Author!]!
  categories: [Category!]!
  borrows: [Borrow!]!
  reviews: [Review!]!
  createdAt: DateTime!
  updatedAt: DateTime!
  deletedAt: DateTime
}

type Author {
  id: ID!
  name: String!
  books: [Book!]!
  createdAt: DateTime!
  updatedAt: DateTime!
}

type Category {
  id: ID!
  name: String!
  description: String
  books: [Book!]!
  createdAt: DateTime!
  updatedAt: DateTime!
}

type Borrow {
  id: ID!
  user: User!
  book: Book!
  borrowedAt: DateTime!
  dueDate: DateTime!
  returnedAt: DateTime
  status: BorrowStatus!
  note: String
  fine: Fine
  "Times the due date was pushed back."
  renewals: Int!
  createdAt: DateTime!
  updatedAt: DateTime!
}

enum BorrowStatus {
  PENDING_APPROVAL
  BORROWED
  RETURNED
  OVERDUE
}

enum NotificationType {
  BORROW_REQUEST
  BORROW_APPROVED
  BORROW_REJECTED
  OVERDUE_REMINDER
  RESERVATION_READY
  FINE_ISSUED
}

type Notification {
  id:        ID!
  userId:    ID!
  type:      NotificationType!
  title:     String!
  message:   String!
  read:      Boolean!
  link:      String
  createdAt: DateTime!
}

type Fine {
  id: ID!
  borrowId: ID!
  userId: ID!
  amount: Float!
  dailyRate: Float!
  daysOverdue: Int!
  waived: Boolean!
  waivedAt: DateTime
  paidAt: DateTime
  borrow: Borrow!
  createdAt: DateTime!
  updatedAt: DateTime!
}

enum InstitutionType {
  UNIVERSITY
  SCHOOL
  INSTITUTE
  OTHER
}

"""
The institution this install belongs to: its identity, branding and library
rules. Readable without signing in, so the sign-in page can show the name and
colours.
"""
type Institution {
  "False until the setup wizard has been completed."
  configured: Boolean!
  name: String!
  shortName: String
  type: InstitutionType!
  address: String
  email: String
  phone: String
  website: String
  "The logo, trimmed, at most 512 px across. Null until one is uploaded."
  logoUrl: String
  primaryColor: String!
  accentColor: String!
  defaultLanguage: String!
  "When false, no fines are recorded and the app hides everything about them."
  finesEnabled: Boolean!
  fineRatePerDay: Float!
  "ISO 4217 code, e.g. XAF."
  currency: String!
  "How long a reserved copy is held for pickup once it becomes available."
  reservationHoldHours: Int!
  "Days a password set by the library keeps working if it is not changed."
  initialPasswordDays: Int!
  "One per member category, students first."
  loanRules: [LoanRule!]!
}

input LibraryRulesInput {
  finesEnabled: Boolean
  fineRatePerDay: Float
  currency: String
  reservationHoldHours: Int
  initialPasswordDays: Int
  "Categories left out keep their rules."
  loanRules: [LoanRuleInput!]
}

"How long, how many and how often a category of member may borrow."
type LoanRule {
  category: MemberCategory!
  "Days from checkout or renewal to the due date."
  loanDays: Int!
  "Books held at once, requests waiting for approval included. 0: none."
  maxLoans: Int!
  "Times one loan may be renewed."
  maxRenewals: Int!
}

input LoanRuleInput {
  category: MemberCategory!
  loanDays: Int!
  maxLoans: Int!
  maxRenewals: Int!
}

"Who the institution is. Optional fields left out are kept; blank ones are cleared."
input InstitutionProfileInput {
  name: String!
  shortName: String
  type: InstitutionType
  address: String
  email: String
  phone: String
  website: String
  "Hex colour, #RRGGBB."
  primaryColor: String
  accentColor: String
  "fr or en."
  defaultLanguage: String
}

"Where first-run setup stands. Public, so the app knows to show the wizard."
type SetupStatus {
  configured: Boolean!
  "No administrator exists yet: the wizard asks for the setup code and creates one."
  needsAdmin: Boolean!
}

input SetupAdminInput {
  firstName: String!
  lastName: String!
  email: String!
  password: String!
}

input CompleteSetupInput {
  "Required while no administrator exists."
  setupCode: String
  profile: InstitutionProfileInput!
  rules: LibraryRulesInput!
  "Required while no administrator exists; ignored otherwise."
  admin: SetupAdminInput
  "Left out: no structure yet (it can be entered later in Settings)."
  structure: AcademicStructureInput
}

enum UnitKind {
  FACULTY
  DEPARTMENT
  PROGRAMME
}

"A faculty (or school), department or programme."
type AcademicUnit {
  id: ID!
  kind: UnitKind!
  name: String!
  code: String
  parentId: ID
  "Names from the top of the tree down to this unit."
  path: [String!]!
  "Members linked to it (not counting those under it)."
  memberCount: Int!
}

"A level or class, e.g. L2 or Terminale."
type AcademicLevel {
  id: ID!
  name: String!
  memberCount: Int!
}

"Where a stored file's bytes are kept."
enum StorageDriver {
  "Under the storage folder on this server."
  LOCAL
  "Cloudinary, when the server has CLOUDINARY_URL."
  CLOUDINARY
}

type StorageUsage {
  driver: StorageDriver!
  files: Int!
  bytes: Float!
}

type StorageStatus {
  "Where new files are stored. Files already stored stay where they are."
  driver: StorageDriver!
  "The drivers this server can store new files with."
  available: [StorageDriver!]!
  "Stored files, per driver that holds any."
  usage: [StorageUsage!]!
  "Covers and photos still at an outside address, waiting to be copied here."
  remoteImages: Int!
}

type CopyRemoteResult {
  copied: Int!
  "Addresses that no longer give an image, and were cleared."
  dropped: Int!
  "Addresses that could not be read this time; they are tried again later."
  failed: Int!
  remaining: Int!
  "The run stopped because outside hosts could not be reached."
  offline: Boolean!
}

type AcademicStructure {
  "Parents before children within each branch; in the order they were entered."
  units: [AcademicUnit!]!
  "In order, lowest first."
  levels: [AcademicLevel!]!
}

input AcademicUnitInput {
  "Names the unit within this input, so children can refer to a new parent."
  key: String!
  "Set for a unit already saved."
  id: ID
  kind: UnitKind!
  name: String!
  code: String
  "The key of the unit it belongs to; left out at the top."
  parentKey: String
}

input AcademicLevelInput {
  id: ID
  name: String!
}

"The whole structure: what is left out is deleted (its members keep the name as text)."
input AcademicStructureInput {
  units: [AcademicUnitInput!]!
  "In order, lowest first."
  levels: [AcademicLevelInput!]!
}

type SetupResult {
  institution: Institution!
  "Set when setup created the first administrator, who is now signed in."
  auth: AuthPayload
}

type Reservation {
  id: ID!
  user: User!
  book: Book!
  status: ReservationStatus!
  expiresAt: DateTime!
  createdAt: DateTime!
  updatedAt: DateTime!
}

enum ReservationStatus {
  PENDING
  FULFILLED
  CANCELLED
  EXPIRED
}

type Review {
  id: ID!
  book: Book!
  "The signed-in person's own review."
  mine: Boolean!
  "Empty except to the author and staff, and for authors with no email."
  userEmail: String!
  userName: String!
  rating: Int!
  comment: String
  createdAt: DateTime!
  updatedAt: DateTime!
}

type DashboardStats {
  totalBooks:        Int!
  availableBooks:    Int!
  borrowedBooks:     Int!
  overdueBooks:      Int!
  totalUsers:        Int!
  activeUsers:       Int!
  totalBorrows:      Int!
  borrowsThisMonth:  Int!
  totalReservations: Int!
  outstandingFines:  Float!
  collectedFines:    Float!
  waivedFines:       Float!
}

type MonthPoint {
  month:   String!
  borrows: Int!
  returns: Int!
}

type BookBorrowStat {
  bookId: ID!
  title:  String!
  count:  Int!
}

type CategoryBorrowStat {
  category: String!
  count:    Int!
}

input UserCreateInput {
  "Optional when there is a matricule to sign in with. Self-registration requires one."
  email: String
  password: String!
  firstName: String!
  lastName: String!
  role: Role
  profilePicture: String
  requiresPasswordChange: Boolean
  category: MemberCategory
  "Required for students."
  matricule: String
  gender: Gender
  nationality: String
  phone: String
  level: String
  fieldOfStudy: String
  department: String
  position: String
  organisation: String
  idNumber: String
  "A unit of the academic structure (not for visitors); replaces the free-text field of study or department."
  unitId: ID
  "Students: a level of the academic structure; replaces the free-text level."
  levelId: ID
}

"Fields left out are kept; null or blank ones are cleared."
input UserUpdateInput {
  email: String
  password: String
  "Required to change your own password, except for the forced change at first login."
  currentPassword: String
  firstName: String
  lastName: String
  role: Role
  "Only null, to remove the photo; photos are set with uploadProfilePicture."
  profilePicture: String
  requiresPasswordChange: Boolean
  "Library staff only."
  category: MemberCategory
  matricule: String
  gender: Gender
  nationality: String
  "The person may change their own."
  phone: String
  level: String
  fieldOfStudy: String
  department: String
  position: String
  organisation: String
  idNumber: String
  "A unit of the academic structure (not for visitors); replaces the free-text field of study or department."
  unitId: ID
  "Students: a level of the academic structure; replaces the free-text level."
  levelId: ID
}

input BookCreateInput {
  title: String!
  isbn: String!
  description: String
  publishedAt: String!
  coverImage: String
  pageCount: Int
  "Ignored for an e-book only, which has no copies."
  quantity: Int!
  format: BookFormat
  ebookAccess: EbookAccess
  watermark: Boolean
  authorIds: [ID!]
  categoryIds: [ID!]
}

input BookUpdateInput {
  title: String
  isbn: String
  description: String
  publishedAt: String
  coverImage: String
  "Null clears it."
  pageCount: Int
  "Copies on loan stay on loan: a change adds to or takes from those on the shelf."
  quantity: Int
  available: Int
  format: BookFormat
  ebookAccess: EbookAccess
  watermark: Boolean
  authorIds: [ID!]
  categoryIds: [ID!]
}

input AuthorCreateInput {
  name: String!
}

input AuthorUpdateInput {
  name: String
}

input CategoryCreateInput {
  name: String!
  description: String
}

input CategoryUpdateInput {
  name: String
  description: String
}

input BorrowCreateInput {
  userId: ID!
  bookId: ID!
  dueDate: String!
  note: String
}

input BorrowUpdateInput {
  returnedAt: String
  status: BorrowStatus
  dueDate: String
}

input ReviewCreateInput {
  bookId: ID!
  rating: Int!
  comment: String
}

input ReviewUpdateInput {
  rating: Int
  comment: String
}

input LoginInput {
  "An email or a matricule."
  identifier: String
  "Older clients: the same as identifier."
  email: String
  password: String!
}

enum MemberStatus {
  ACTIVE
  INACTIVE
}

type AuthPayload {
  token: String!
  user: User!
}

type Query {
  # User queries
  me: User
  user(id: ID!): User
  "Search matches names, email, matricule and phone."
  users(skip: Int, take: Int, search: String, category: MemberCategory, status: MemberStatus): [User!]!
  memberFieldValues(field: MemberTextField!): [String!]!
  usersCount(search: String, category: MemberCategory, status: MemberStatus): Int!
  "Library staff."
  academicStructure: AcademicStructure!
  "Admins."
  storageStatus: StorageStatus!
  "An e-book file the signed-in person may read."
  ebookFile(id: ID!): EbookFile
  "The signed-in reader's e-books, most recently read first."
  continueReading(take: Int): [ReadingProgress!]!
  """
  Library staff: who has read which e-book, most recent first. \`search\`
  matches the title and the reader's name, email or matricule.
  """
  readingHistory(search: String, skip: Int, take: Int): [ReadingProgress!]!
  readingHistoryCount(search: String): Int!

  # Book queries
  book(id: ID!): Book
  bookByIsbn(isbn: String!): Book
  books(skip: Int, take: Int, searchTitle: String): [Book!]!
  booksCount(searchTitle: String): Int!
  booksByAuthor(authorId: ID!, skip: Int, take: Int): [Book!]!
  booksByCategory(categoryId: ID!, skip: Int, take: Int): [Book!]!

  # Author queries
  author(id: ID!): Author
  authors(skip: Int, take: Int, searchName: String): [Author!]!

  # Category queries
  category(id: ID!): Category
  categories(skip: Int, take: Int): [Category!]!

  # Borrow queries
  borrow(id: ID!): Borrow
  """
  Library staff. \`statuses\` takes several at once (on loan: BORROWED and
  OVERDUE); \`search\` matches the book's title and the member's name, email or
  matricule, every word somewhere.
  """
  borrows(
    skip: Int
    take: Int
    status: BorrowStatus
    statuses: [BorrowStatus!]
    search: String
    order: BorrowOrder
  ): [Borrow!]!
  borrowsCount(status: BorrowStatus, statuses: [BorrowStatus!], search: String): Int!
  userBorrows(userId: ID!, status: BorrowStatus, skip: Int, take: Int): [Borrow!]!
  overdueBorrows: [Borrow!]!

  # Review queries
  review(id: ID!): Review
  bookReviews(bookId: ID!, skip: Int, take: Int): [Review!]!

  # Deleted records (admin only)
  deletedUsers(skip: Int, take: Int): [User!]!
  deletedBooks(skip: Int, take: Int): [Book!]!

  # Audit log (admin only)
  auditLogs(skip: Int, take: Int, model: String, action: String, userId: ID): [AuditLog!]!
  auditLogCount(model: String, action: String, userId: ID): Int!

  # Analytics
  dashboardStats: DashboardStats!
  borrowTrends(months: Int): [MonthPoint!]!
  topBorrowedBooks(take: Int): [BookBorrowStat!]!
  categoryBorrowStats: [CategoryBorrowStat!]!

  # Notification queries
  notifications(skip: Int, take: Int, unreadOnly: Boolean): [Notification!]!
  unreadNotificationsCount: Int!

  # Institution settings (public)
  institution: Institution!
  setupStatus: SetupStatus!

  # Fine queries
  fine(borrowId: ID!): Fine
  userFines(userId: ID!, skip: Int, take: Int): [Fine!]!
  allFines(skip: Int, take: Int, waived: Boolean): [Fine!]!

  # Reservation queries
  reservation(id: ID!): Reservation
  userReservations(userId: ID!, skip: Int, take: Int): [Reservation!]!
  bookReservations(bookId: ID!, skip: Int, take: Int): [Reservation!]!
}

type Mutation {
  # Auth mutations
  signup(input: UserCreateInput!): AuthPayload!
  login(input: LoginInput!): AuthPayload!
  logout: Boolean!

  # User mutations
  createUser(input: UserCreateInput!): User!
  updateUser(id: ID!, input: UserUpdateInput!): User!
  deleteUser(id: ID!): User!
  uploadProfilePicture(userId: ID!, imageData: String!): UploadResponse!
  uploadFile(file: String!, type: UploadType!, id: ID!): UploadResponse!

  # Book mutations
  createBook(input: BookCreateInput!): Book!
  updateBook(id: ID!, input: BookUpdateInput!): Book!
  deleteBook(id: ID!): Book!

  # Author mutations
  createAuthor(input: AuthorCreateInput!): Author!
  updateAuthor(id: ID!, input: AuthorUpdateInput!): Author!
  deleteAuthor(id: ID!): Author!

  # Category mutations
  createCategory(input: CategoryCreateInput!): Category!
  updateCategory(id: ID!, input: CategoryUpdateInput!): Category!
  deleteCategory(id: ID!): Category!

  # Borrow mutations
  createBorrow(input: BorrowCreateInput!): Borrow!
  updateBorrow(id: ID!, input: BorrowUpdateInput!): Borrow!
  "Pushes the due date back by the borrower's loan period, within their category's renewals."
  renewBorrow(id: ID!): Borrow!
  returnBook(id: ID!): Borrow!
  approveBorrow(id: ID!): Borrow!
  rejectBorrow(id: ID!, reason: String): Boolean!
  cancelBorrowRequest(id: ID!): Boolean!

  # Notification mutations
  markNotificationRead(id: ID!): Notification!
  markAllNotificationsRead: Boolean!

  # Review mutations
  createReview(input: ReviewCreateInput!): Review!
  updateReview(id: ID!, input: ReviewUpdateInput!): Review!
  deleteReview(id: ID!): Review!

  # Restore / hard-delete (admin only)
  "Library staff: an inactive account cannot sign in or borrow; its history is kept."
  setUserInactive(id: ID!, inactive: Boolean!): User!
  restoreUser(id: ID!): User!
  hardDeleteUser(id: ID!): User!
  restoreBook(id: ID!): Book!
  hardDeleteBook(id: ID!): Book!

  # First-run setup (setup code, or an admin session on an upgraded install)
  verifySetupCode(code: String!): Boolean!
  completeSetup(input: CompleteSetupInput!): SetupResult!

  # Institution settings (admin only)
  updateInstitutionProfile(input: InstitutionProfileInput!): Institution!
  "A PNG, JPEG, WebP or SVG image as a data URL, 5 MB at most. Stored as a PNG."
  uploadLogo(imageData: String!): Institution!
  removeLogo: Institution!
  updateLibraryRules(input: LibraryRulesInput!): Institution!
  "Admins. Replaces the whole academic structure."
  saveAcademicStructure(input: AcademicStructureInput!): AcademicStructure!
  "Admins. Where new files are stored."
  setStorageDriver(driver: StorageDriver!): StorageStatus!
  "Admins. Copies covers and photos at outside addresses now, instead of waiting for the next run."
  copyRemoteImages: CopyRemoteResult!

  # E-books (files are added with POST /uploads/ebooks/<book id>)
  "A link to read the file, or to download it when the book allows."
  openEbook(id: ID!, download: Boolean): EbookLink!
  saveReadingProgress(ebookFileId: ID!, position: String!, fraction: Float!): ReadingProgress!
  addBookmark(ebookFileId: ID!, position: String!, label: String!): Bookmark!
  removeBookmark(id: ID!): Boolean!
  "Library staff."
  updateEbookFile(id: ID!, label: String): EbookFile!
  "Library staff. Readers' progress and bookmarks in it go too."
  removeEbookFile(id: ID!): Book!

  # Fine mutations
  waiveFine(borrowId: ID!): Fine!
  markFinePaid(borrowId: ID!): Fine!

  # Reservation mutations
  createReservation(bookId: ID!): Reservation!
  cancelReservation(id: ID!): Reservation!
}

type AuditLog {
  id:        ID!
  model:     String!
  action:    String!
  recordId:  String!
  userId:    ID
  user:      User
  createdAt: DateTime!
}

type UploadResponse {
  success: Boolean!
  message: String!
  url: String
  user: User
  book: Book
}

enum UploadType {
  PROFILE_PICTURE
  BOOK_COVER
}

# ── Import centre (admins only) ──────────────────────────────────────────────

enum ImportKind {
  MEMBERS
  "The book catalogue, matched on ISBN."
  BOOKS
  "E-book files from a ZIP, with a list naming each file's book."
  EBOOKS
}

enum ImportStatus {
  "Uploaded: columns being mapped and rows checked. Nothing written yet."
  DRAFT
  RUNNING
  DONE
  "Stopped part-way: starting it again carries on from where it stopped."
  FAILED
}

"What a row will do, as the check (dry run) sees it."
enum ImportOutcome {
  CREATE
  UPDATE
  UNCHANGED
  ERROR
  EXCLUDED
}

"What a row did, once run."
enum ImportResult {
  CREATED
  UPDATED
  UNCHANGED
  EXCLUDED
  FAILED
}

enum PasswordMode {
  RANDOM
  PATTERN
}

enum MessageSeverity {
  ERROR
  WARNING
  INFO
}

"A list being imported, from upload to report."
type ImportJob {
  id: ID!
  kind: ImportKind!
  status: ImportStatus!
  fileName: String!
  sheetNames: [String!]!
  sheet: Int!
  "Where the headings are: an index into topRows."
  headerRow: Int!
  "The first rows of the sheet as read (empty lines left out), to show where the headings are."
  topRows: [[String!]!]!
  "Each of topRows' line in the sheet, as the spreadsheet numbers them."
  topLines: [Int!]!
  columns: [ImportColumn!]!
  "Rows below the headings."
  rowCount: Int!
  excludedCount: Int!
  "A members import's options (null for others)."
  options: MemberImportOptions
  "A books import's options (null for others)."
  bookOptions: BookImportOptions
  "An e-books import's options (null for others)."
  ebookOptions: EbookImportOptions
  "An e-books import's ZIP and list (null for others)."
  archive: ImportArchive
  total: Int!
  processed: Int!
  created: Int!
  updated: Int!
  "Already up to date, or left out."
  skipped: Int!
  failed: Int!
  "Students switched off by the year rollover."
  deactivated: Int!
  "Whether first passwords are kept to print or export."
  hasCredentials: Boolean!
  error: String
  createdBy: User
  createdAt: DateTime!
  startedAt: DateTime
  finishedAt: DateTime
}

type ImportColumn {
  index: Int!
  "A, B, C... as in the spreadsheet."
  letter: String!
  heading: String!
  "The field this column fills, or null when it is left out."
  field: String
  "A few values from the column."
  samples: [String!]!
}

type MemberImportOptions {
  "For rows that do not say."
  category: MemberCategory!
  passwordMode: PasswordMode!
  "Parts: {MATRICULE} {LASTNAME} {FIRSTNAME} {INITIALS} {BIRTHYEAR} {YEAR} {RANDOM4}."
  passwordPattern: String!
  "Switch off the students missing from this list."
  rollover: Boolean!
}

input MemberImportOptionsInput {
  category: MemberCategory!
  passwordMode: PasswordMode!
  passwordPattern: String!
  rollover: Boolean!
}

"What a row of a book list is."
enum BookRowsAre {
  "A title, with its number of copies."
  TITLES
  "One copy, as in an inventory register: rows with the same ISBN are counted."
  COPIES
}

"What the copies a book list gives are."
enum BookCopiesMode {
  "How many the library holds."
  TOTAL
  "How many it has just received: added to those it has."
  ADD
}

type BookImportOptions {
  rowsAre: BookRowsAre!
  copies: BookCopiesMode!
}

input BookImportOptionsInput {
  rowsAre: BookRowsAre!
  copies: BookCopiesMode!
}

"The ZIP of an e-books import, kept on the server until the import has run."
type ImportArchive {
  name: String!
  "In bytes; null once the ZIP is no longer on the server."
  size: Float
  "The PDF and EPUB files in it; null once the ZIP is no longer on the server."
  files: Int
  "The list's name, beside the ZIP or in it; null when the list was made from the files."
  list: String
}

"For books that get their first e-book file from the import; others keep their own."
type EbookImportOptions {
  access: EbookAccess!
  "Stamp each reader's copy with their name and ID number."
  watermark: Boolean!
}

input EbookImportOptionsInput {
  access: EbookAccess!
  watermark: Boolean!
}

"The check before an import runs (a dry run): nothing is written."
type ImportPreview {
  create: Int!
  update: Int!
  unchanged: Int!
  error: Int!
  excluded: Int!
  "With a password rule: SAME_FOR_ALL, GUESSABLE or WEAK when it is easy to guess."
  passwordStrength: String
  "What the rule gives for the first person to be added."
  passwordExample: String
  "Students the rollover would switch off."
  rolloverCount: Int!
  rolloverSample: [User!]!
  rows(outcome: ImportOutcome, skip: Int, take: Int): [ImportRow!]!
  rowsCount(outcome: ImportOutcome): Int!
  "E-books: PDF and EPUB files of the ZIP that no row names (the first 200)."
  unlistedFiles: [String!]!
  unlistedCount: Int!
}

type ImportRow {
  "Index into the list's rows."
  index: Int!
  "The row's line in the sheet."
  line: Int!
  outcome: ImportOutcome!
  "Every cell of the row, as read (with corrections)."
  cells: [String!]!
  "Members: who the row is (null for books)."
  firstName: String
  lastName: String
  matricule: String
  email: String
  category: MemberCategory
  "The member this row matched."
  memberId: ID
  "Books: the book the row is (null for members)."
  book: ImportBookRow
  "For an update: the fields that change."
  changes: [String!]!
  messages: [ImportMessage!]!
}

type ImportBookRow {
  "The row's title, or the catalogue's when the row has none."
  title: String!
  isbn: String
  authors: [String!]!
  categories: [String!]!
  "The copies the book will have."
  copies: Int
  "The book this row matched."
  bookId: ID
  "E-books: the file's path in the ZIP, once found."
  file: String
  "E-books: what readers see the file as, e.g. Volume 2."
  label: String
}

type ImportMessage {
  field: String
  severity: MessageSeverity!
  "Stable, for the screen to put in the admin's language."
  code: String!
  "In English."
  text: String!
  value: String
}

type ImportReportRow {
  index: Int!
  line: Int!
  result: ImportResult!
  "The member's name, or the book's title."
  name: String!
  matricule: String
  email: String
  memberId: ID
  bookId: ID
  isbn: String
  "The book's authors, as the row names them."
  authors: String
  "E-books: the file's path in the ZIP."
  file: String
  code: String
  text: String
  "What the reason names: another row's line, someone's name."
  value: String
}

"A first password still unused, for a slip."
type ImportCredential {
  memberId: ID!
  firstName: String!
  lastName: String!
  matricule: String
  email: String
  category: MemberCategory!
  "Their programme or department, and level, as the record has them."
  unit: String
  level: String
  password: String!
  expiresAt: DateTime
}

input ImportCellInput {
  column: Int!
  value: String!
}

extend type Query {
  "Imports, latest first."
  importJobs(take: Int): [ImportJob!]!
  importJob(id: ID!): ImportJob
  importPreview(id: ID!): ImportPreview!
  importReport(id: ID!, result: ImportResult, skip: Int, take: Int): [ImportReportRow!]!
  "First passwords that still work (not yet changed, not lapsed)."
  importCredentials(id: ID!): [ImportCredential!]!
}

extend type Mutation {
  "Reads another sheet, or takes the headings from another row (found as on upload when left out). Corrections are lost."
  chooseImportSheet(id: ID!, sheet: Int!, headerRow: Int): ImportJob!
  "Which field each column fills (null: left out), and the import's options (options for members, bookOptions for books, ebookOptions for e-books)."
  mapImportColumns(
    id: ID!
    mapping: [String]!
    options: MemberImportOptionsInput
    bookOptions: BookImportOptionsInput
    ebookOptions: EbookImportOptionsInput
  ): ImportJob!
  "Corrects cells of a row, or leaves the row out (or back in)."
  editImportRow(id: ID!, index: Int!, cells: [ImportCellInput!], excluded: Boolean): ImportJob!
  "Runs the import in the background (or carries on one that stopped)."
  startImport(id: ID!, confirmRollover: Boolean): ImportJob!
  "Forgets the first passwords kept for slips. The passwords still work."
  forgetImportCredentials(id: ID!): ImportJob!
  "Deletes the import (not the members or books it added)."
  deleteImport(id: ID!): Boolean!
}
`;
