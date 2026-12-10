import { gql } from '@apollo/client';

// Audit log queries
export const GET_AUDIT_LOGS = gql`
  query GetAuditLogs($skip: Int, $take: Int, $model: String, $action: String, $userId: ID) {
    auditLogs(skip: $skip, take: $take, model: $model, action: $action, userId: $userId) {
      id model action recordId userId createdAt
      user { id firstName lastName email matricule }
    }
    auditLogCount(model: $model, action: $action, userId: $userId)
  }
`;

// Deleted records queries
export const GET_DELETED_USERS = gql`
  query GetDeletedUsers($skip: Int, $take: Int) {
    deletedUsers(skip: $skip, take: $take) {
      id email matricule firstName lastName role deletedAt createdAt
    }
  }
`;

export const GET_DELETED_BOOKS = gql`
  query GetDeletedBooks($skip: Int, $take: Int) {
    deletedBooks(skip: $skip, take: $take) {
      id title isbn deletedAt createdAt
      authors { name }
      categories { name }
    }
  }
`;

// Analytics Queries
export const GET_DASHBOARD_STATS = gql`
  query GetDashboardStats {
    dashboardStats {
      totalBooks availableBooks borrowedBooks overdueBooks
      totalUsers activeUsers
      totalBorrows borrowsThisMonth
      totalReservations
      outstandingFines collectedFines waivedFines
    }
  }
`;

export const GET_BORROW_TRENDS = gql`
  query GetBorrowTrends($months: Int) {
    borrowTrends(months: $months) { month borrows returns }
  }
`;

export const GET_TOP_BORROWED_BOOKS = gql`
  query GetTopBorrowedBooks($take: Int) {
    topBorrowedBooks(take: $take) { bookId title count }
  }
`;

export const GET_CATEGORY_BORROW_STATS = gql`
  query GetCategoryBorrowStats {
    categoryBorrowStats { category count }
  }
`;

// Fine Queries
export const GET_USER_FINES = gql`
  query GetUserFines($userId: ID!, $skip: Int, $take: Int) {
    userFines(userId: $userId, skip: $skip, take: $take) {
      id borrowId userId amount dailyRate daysOverdue waived waivedAt paidAt createdAt
      borrow { id dueDate returnedAt book { id title } }
    }
  }
`;

export const GET_ALL_FINES = gql`
  query GetAllFines($skip: Int, $take: Int, $waived: Boolean) {
    allFines(skip: $skip, take: $take, waived: $waived) {
      id borrowId userId amount dailyRate daysOverdue waived waivedAt paidAt createdAt
      borrow { id dueDate returnedAt user { id firstName lastName email matricule } book { id title } }
    }
  }
`;

// Institution settings (public: the sign-in page needs the name and colours)
export const INSTITUTION_FIELDS = gql`
  fragment InstitutionFields on Institution {
    configured name shortName type address email phone website logoUrl
    primaryColor accentColor defaultLanguage
    finesEnabled fineRatePerDay currency reservationHoldHours initialPasswordDays
    loanRules { category loanDays maxLoans maxRenewals }
  }
`;

export const GET_INSTITUTION = gql`
  query GetInstitution {
    institution { ...InstitutionFields }
  }
  ${INSTITUTION_FIELDS}
`;

export const GET_SETUP_STATUS = gql`
  query GetSetupStatus {
    setupStatus { configured needsAdmin }
  }
`;

// Reservation Queries
export const GET_USER_RESERVATIONS = gql`
  query GetUserReservations($userId: ID!, $skip: Int, $take: Int) {
    userReservations(userId: $userId, skip: $skip, take: $take) {
      id status expiresAt createdAt
      book { id title coverImage authors { name } available }
    }
  }
`;

export const GET_BOOK_RESERVATIONS = gql`
  query GetBookReservations($bookId: ID!, $skip: Int, $take: Int) {
    bookReservations(bookId: $bookId, skip: $skip, take: $take) {
      id status expiresAt createdAt
      user { id firstName lastName email }
    }
  }
`;

// User Queries

/** The record the library keeps about a person (see MemberRecord). */
export const MEMBER_RECORD_FIELDS = gql`
  fragment MemberRecordFields on User {
    category matricule gender nationality phone
    level fieldOfStudy department position organisation idNumber
    unit { id kind name path }
    academicLevel { id name }
  }
`;

export const ACADEMIC_STRUCTURE_FIELDS = gql`
  fragment AcademicStructureFields on AcademicStructure {
    units { id kind name code parentId path memberCount }
    levels { id name memberCount }
  }
`;

/** Library staff only. */
export const GET_ACADEMIC_STRUCTURE = gql`
  query GetAcademicStructure {
    academicStructure { ...AcademicStructureFields }
  }
  ${ACADEMIC_STRUCTURE_FIELDS}
`;

export const STORAGE_STATUS_FIELDS = gql`
  fragment StorageStatusFields on StorageStatus {
    driver
    available
    usage { driver files bytes }
    remoteImages
  }
`;

/** Admins only. */
export const GET_STORAGE_STATUS = gql`
  query GetStorageStatus {
    storageStatus { ...StorageStatusFields }
  }
  ${STORAGE_STATUS_FIELDS}
`;

export const GET_USERS = gql`
  query GetUsers($skip: Int, $take: Int, $search: String, $category: MemberCategory, $status: MemberStatus) {
    usersCount(search: $search, category: $category, status: $status)
    # Whether to offer the status filter at all.
    inactiveCount: usersCount(status: INACTIVE)
    users(skip: $skip, take: $take, search: $search, category: $category, status: $status) {
      id
      email
      firstName
      lastName
      role
      profilePicture
      requiresPasswordChange
      passwordExpiresAt
      inactiveAt
      createdAt
      activeBorrowCount
      overdueBorrowCount
      outstandingFines
      ...MemberRecordFields
    }
  }
  ${MEMBER_RECORD_FIELDS}
`;

/** Values already used for a record field, offered while typing. */
export const GET_MEMBER_FIELD_VALUES = gql`
  query GetMemberFieldValues($field: MemberTextField!) {
    memberFieldValues(field: $field)
  }
`;

// Lightweight member lookup used by the front-desk checkout flow
export const SEARCH_MEMBERS = gql`
  query SearchMembers($search: String, $take: Int) {
    users(search: $search, take: $take) {
      id
      firstName
      lastName
      email
      matricule
      profilePicture
      overdueBorrowCount
      outstandingFines
      category
      heldLoanCount
      loanRule { category loanDays maxLoans maxRenewals }
    }
  }
`;

/** A member's loan rule, and how many books they hold against it. */
export const GET_LOAN_ALLOWANCE = gql`
  query GetLoanAllowance($id: ID!) {
    user(id: $id) {
      id
      category
      heldLoanCount
      loanRule { category loanDays maxLoans maxRenewals }
    }
  }
`;

/** The signed-in user's own account, as the nav and the session show it. */
export const CURRENT_USER = gql`
  query CurrentUser($id: ID!) {
    user(id: $id) {
      id
      email
      matricule
      firstName
      lastName
      role
      profilePicture
      requiresPasswordChange
    }
  }
`;

export const GET_USER = gql`
  query GetUser($id: ID!) {
    user(id: $id) {
      id
      email
      firstName
      lastName
      role
      profilePicture
      requiresPasswordChange
      passwordExpiresAt
      inactiveAt
      createdAt
      updatedAt
      ...MemberRecordFields
      borrowedBooks {
        id
        book {
          title
        }
        borrowedAt
        dueDate
        status
      }
    }
  }
  ${MEMBER_RECORD_FIELDS}
`;

// Book Queries

/** How a book is held, and its e-book files as staff see them. */
export const BOOK_FORMAT_FIELDS = gql`
  fragment BookFormatFields on Book {
    format
    ebookAccess
    watermark
    ebooks {
      id
      format
      label
      fileName
      pageCount
      size
      createdAt
    }
  }
`;

export const GET_BOOKS = gql`
  query GetBooks($skip: Int, $take: Int, $searchTitle: String) {
    booksCount(searchTitle: $searchTitle)
    books(skip: $skip, take: $take, searchTitle: $searchTitle) {
      id
      title
      isbn
      description
      publishedAt
      coverImage
      pageCount
      quantity
      available
      authors {
        id
        name
      }
      categories {
        id
        name
      }
      ...BookFormatFields
    }
  }
  ${BOOK_FORMAT_FIELDS}
`;

export const GET_BOOK_BY_ISBN = gql`
  query GetBookByIsbn($isbn: String!) {
    bookByIsbn(isbn: $isbn) {
      id
      title
    }
  }
`;

export const GET_BOOK_BY_ISBN_FULL = gql`
  query GetBookByIsbnFull($isbn: String!) {
    bookByIsbn(isbn: $isbn) {
      id
      title
      isbn
      description
      quantity
      available
      coverImage
      format
      ebooks { id label }
      authors { id name }
      categories { id name }
    }
  }
`;

export const GET_NOTIFICATIONS = gql`
  query GetNotifications($skip: Int, $take: Int, $unreadOnly: Boolean) {
    notifications(skip: $skip, take: $take, unreadOnly: $unreadOnly) {
      id userId type title message read link createdAt
    }
  }
`;

export const GET_UNREAD_NOTIFICATIONS_COUNT = gql`
  query GetUnreadNotificationsCount {
    unreadNotificationsCount
  }
`;

export const GET_BOOK = gql`
  query GetBook($id: ID!) {
    book(id: $id) {
      id
      title
      isbn
      description
      publishedAt
      coverImage
      pageCount
      quantity
      available
      authors {
        id
        name
      }
      categories {
        id
        name
      }
      reviews {
        id
        rating
        comment
        userName
        createdAt
      }
    }
  }
`;

// Author Queries
export const GET_AUTHORS = gql`
  query GetAuthors($skip: Int, $take: Int, $searchName: String) {
    authors(skip: $skip, take: $take, searchName: $searchName) {
      id
      name
      createdAt
    }
  }
`;

export const GET_AUTHOR = gql`
  query GetAuthor($id: ID!) {
    author(id: $id) {
      id
      name
      books {
        id
        title
        coverImage
      }
    }
  }
`;

// Category Queries
export const GET_CATEGORIES = gql`
  query GetCategories($skip: Int, $take: Int) {
    categories(skip: $skip, take: $take) {
      id
      name
      description
    }
  }
`;

export const GET_CATEGORY = gql`
  query GetCategory($id: ID!) {
    category(id: $id) {
      id
      name
      description
      books {
        id
        title
        coverImage
      }
    }
  }
`;

// Borrow Queries
export const GET_BORROWS = gql`
  query GetBorrows($skip: Int, $take: Int, $status: BorrowStatus) {
    borrowsCount(status: $status)
    borrows(skip: $skip, take: $take, status: $status) {
      id
      user {
        id
        firstName
        lastName
        email
      }
      book {
        id
        title
        isbn
        authors {
          id
          name
        }
        coverImage
      }
      borrowedAt
      dueDate
      returnedAt
      status
    }
  }
`;

export const USER_BORROWS = gql`
  query UserBorrows($userId: ID!) {
    userBorrows(userId: $userId) {
      id
      book {
        id
        title
        isbn
        authors {
          id
          name
        }
        categories {
          id
          name
        }
        coverImage
      }
      borrowedAt
      dueDate
      returnedAt
      status
    }
  }
`;

export const GET_OVERDUE_BORROWS = gql`
  query GetOverdueBorrows {
    overdueBorrows {
      id
      user {
        id
        firstName
        lastName
        email
      }
      book {
        id
        title
      }
      borrowedAt
      dueDate
      status
    }
  }
`;

// Review queries
export const BOOK_REVIEWS = gql`
  query BookReviews($bookId: ID!, $skip: Int, $take: Int) {
    bookReviews(bookId: $bookId, skip: $skip, take: $take) {
      id
      mine
      userName
      rating
      comment
      createdAt
      updatedAt
    }
  }
`;

// E-books

/** One e-book file, with where the reader is in it and their bookmarks. */
export const GET_EBOOK_FILE = gql`
  query GetEbookFile($id: ID!) {
    ebookFile(id: $id) {
      id
      format
      label
      pageCount
      myProgress {
        position
        fraction
        updatedAt
      }
      myBookmarks {
        id
        position
        label
        createdAt
      }
      book {
        id
        title
        coverImage
        format
        ebookAccess
        watermark
        authors {
          id
          name
        }
        ebooks {
          id
          label
          pageCount
        }
      }
    }
  }
`;

/** The e-books the signed-in reader has open, most recent first. */
export const CONTINUE_READING = gql`
  query ContinueReading($take: Int) {
    continueReading(take: $take) {
      position
      fraction
      updatedAt
      ebookFile {
        id
        format
        label
        pageCount
        book {
          id
          title
          coverImage
          authors {
            id
            name
          }
        }
      }
    }
  }
`;

/** A book's format and e-book files, for the staff book form. */
export const GET_BOOK_EBOOKS = gql`
  query GetBookEbooks($id: ID!) {
    book(id: $id) {
      id
      ...BookFormatFields
    }
  }
  ${BOOK_FORMAT_FIELDS}
`;

/** Borrow requests waiting for a member of staff to approve or decline them. */
export const PENDING_REQUEST_COUNT = gql`
  query PendingRequestCount {
    borrowsCount(status: PENDING_APPROVAL)
  }
`;
