export interface Category {
  id: string;
  name: string;
  description: string | null;
}

export interface Author {
  id: string;
  name: string;
  createdAt?: string;
}

export interface Book {
  id: string;
  title: string;
  isbn: string;
  description: string | null;
  publishedAt: string;
  coverImage: string | null;
  /** Not known for every book. */
  pageCount: number | null;
  quantity: number;
  available: number;
  authors: Author[];
  categories: Category[];
  format?: BookFormat;
  ebookAccess?: EbookAccess;
  watermark?: boolean;
  ebooks?: EbookFile[];
}

/** Printed copies, an e-book, or both. */
export type BookFormat = 'PHYSICAL' | 'DIGITAL' | 'BOTH';
/** Whether readers may download a copy, or only read it in the app. */
export type EbookAccess = 'ONLINE' | 'DOWNLOAD';

/** One file of a book's e-book: the whole book, or one volume of it. */
export interface EbookFile {
  id: string;
  format: 'PDF' | 'EPUB';
  /** Shown to readers when a book has several files, e.g. Volume 2. */
  label: string | null;
  /** The name it was uploaded under. Staff only; null for members. */
  fileName?: string | null;
  pageCount: number | null;
  /** In bytes. */
  size?: number;
  createdAt?: string;
  myProgress?: ReadingProgress | null;
  myBookmarks?: Bookmark[];
}

export interface ReadingProgress {
  /** A page number in a PDF; a CFI, epubcfi(...), in an EPUB. */
  position: string;
  /** How far through, 0 to 1. */
  fraction: number;
  updatedAt: string;
  ebookFile?: EbookFile & { book: Pick<Book, 'id' | 'title' | 'coverImage' | 'authors'> };
}

export interface Bookmark {
  id: string;
  position: string;
  label: string;
  createdAt: string;
}

export type Role = 'USER' | 'LIBRARIAN' | 'ADMIN';

/** Who someone is to the institution; their role decides what they can do. */
export type MemberCategory = 'STUDENT' | 'TEACHER' | 'STAFF' | 'VISITOR';
export type Gender = 'FEMALE' | 'MALE';

/**
 * The record the library keeps about a person. Shown to them and to staff;
 * for anyone else the API returns null.
 */
export interface MemberRecord {
  category: MemberCategory;
  matricule?: string | null;
  gender?: Gender | null;
  /** ISO 3166-1 alpha-2, e.g. CM. */
  nationality?: string | null;
  phone?: string | null;
  /** Students: class or level. */
  level?: string | null;
  fieldOfStudy?: string | null;
  department?: string | null;
  position?: string | null;
  organisation?: string | null;
  idNumber?: string | null;
  /** Where they belong in the academic structure; replaces fieldOfStudy or department. */
  unit?: Pick<AcademicUnit, 'id' | 'kind' | 'name' | 'path'> | null;
  /** Students: their level in the academic structure; replaces level. */
  academicLevel?: Pick<AcademicLevel, 'id' | 'name'> | null;
}

export type UnitKind = 'FACULTY' | 'DEPARTMENT' | 'PROGRAMME';

/** A faculty (or school), department or programme. */
export interface AcademicUnit {
  id: string;
  kind: UnitKind;
  name: string;
  code: string | null;
  parentId: string | null;
  /** Names from the top of the tree down to this unit. */
  path: string[];
  memberCount: number;
}

export interface AcademicLevel {
  id: string;
  name: string;
  memberCount: number;
}

export interface AcademicStructure {
  units: AcademicUnit[];
  /** In order, lowest first. */
  levels: AcademicLevel[];
}

export interface User extends Partial<MemberRecord> {
  id: string;
  /** Members imported from a list may have none: they sign in with their matricule. */
  email: string | null;
  firstName: string;
  lastName: string;
  role: Role;
  profilePicture?: string;
  createdAt: string;
  requiresPasswordChange?: boolean;
  /** When a password set by the library stops working if never changed (staff view only). */
  passwordExpiresAt?: string | null;
  /** Set while the account is switched off: no sign-in, no loans. */
  inactiveAt?: string | null;
  activeBorrowCount?: number;
  overdueBorrowCount?: number;
  outstandingFines?: number;
}

export type InstitutionType = 'UNIVERSITY' | 'SCHOOL' | 'INSTITUTE' | 'OTHER';

/** The institution this install belongs to: identity, branding, library rules. */
export interface Institution {
  configured: boolean;
  name: string;
  shortName: string | null;
  type: InstitutionType;
  address: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  /** A path on the API's origin: pass it through assetUrl(). */
  logoUrl: string | null;
  primaryColor: string;
  accentColor: string;
  defaultLanguage: string;
  finesEnabled: boolean;
  fineRatePerDay: number;
  /** ISO 4217 code, e.g. XAF. */
  currency: string;
  reservationHoldHours: number;
  /** How long a password set by the library works if the member never changes it. */
  initialPasswordDays: number;
  /** One per member category, in the order students, teachers, staff, visitors. */
  loanRules: LoanRule[];
}

/** How long, how many and how often a member category may borrow. */
export interface LoanRule {
  category: MemberCategory;
  loanDays: number;
  maxLoans: number;
  maxRenewals: number;
}

/** Where a stored file's bytes are kept. */
export type StorageDriver = 'LOCAL' | 'CLOUDINARY';

export interface StorageStatus {
  /** Where new files are stored. */
  driver: StorageDriver;
  /** The drivers this server can store new files with. */
  available: StorageDriver[];
  usage: { driver: StorageDriver; files: number; bytes: number }[];
  /** Covers and photos still at an outside address. */
  remoteImages: number;
}

export interface CopyRemoteResult {
  copied: number;
  dropped: number;
  failed: number;
  remaining: number;
  offline: boolean;
}

export type NotificationType =
  | 'BORROW_REQUEST'
  | 'BORROW_APPROVED'
  | 'BORROW_REJECTED'
  | 'OVERDUE_REMINDER'
  | 'RESERVATION_READY'
  | 'FINE_ISSUED';

export interface Notification {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  read: boolean;
  link: string | null;
  createdAt: string;
}