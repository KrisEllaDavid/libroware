import { gql } from '@apollo/client';
import { ACADEMIC_STRUCTURE_FIELDS, BOOK_FORMAT_FIELDS, INSTITUTION_FIELDS, MEMBER_RECORD_FIELDS, STORAGE_STATUS_FIELDS } from './queries';

// User Mutations
export const CREATE_USER = gql`
  mutation CreateUser($input: UserCreateInput!) {
    createUser(input: $input) {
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
      ...MemberRecordFields
    }
  }
  ${MEMBER_RECORD_FIELDS}
`;

export const UPDATE_USER = gql`
  mutation UpdateUser($id: ID!, $input: UserUpdateInput!) {
    updateUser(id: $id, input: $input) {
      id
      email
      firstName
      lastName
      role
      profilePicture
      requiresPasswordChange
      passwordExpiresAt
      inactiveAt
      ...MemberRecordFields
    }
  }
  ${MEMBER_RECORD_FIELDS}
`;

export const DELETE_USER = gql`
  mutation DeleteUser($id: ID!) {
    deleteUser(id: $id) {
      id
    }
  }
`;

/** Switches an account off (no sign-in, no loans) or back on. Nothing is deleted. */
export const SET_USER_INACTIVE = gql`
  mutation SetUserInactive($id: ID!, $inactive: Boolean!) {
    setUserInactive(id: $id, inactive: $inactive) {
      id
      inactiveAt
    }
  }
`;

export const UPLOAD_PROFILE_PICTURE = gql`
  mutation UploadProfilePicture($userId: ID!, $imageData: String!) {
    uploadProfilePicture(userId: $userId, imageData: $imageData) {
      success
      message
      user {
        id
        email
        firstName
        lastName
        role
        profilePicture
      }
    }
  }
`;

// After UPLOAD_PROFILE_PICTURE mutation

export const UPLOAD_FILE = gql`
  mutation UploadFile($file: String!, $type: UploadType!, $id: ID!) {
    uploadFile(file: $file, type: $type, id: $id) {
      success
      message
      url
      user {
        id
        profilePicture
      }
      book {
        id
        coverImage
      }
    }
  }
`;

// Book Mutations
export const CREATE_BOOK = gql`
  mutation CreateBook($input: BookCreateInput!) {
    createBook(input: $input) {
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

export const UPDATE_BOOK = gql`
  mutation UpdateBook($id: ID!, $input: BookUpdateInput!) {
    updateBook(id: $id, input: $input) {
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

export const DELETE_BOOK = gql`
  mutation DeleteBook($id: ID!) {
    deleteBook(id: $id) {
      id
    }
  }
`;

// Author Mutations
export const CREATE_AUTHOR = gql`
  mutation CreateAuthor($input: AuthorCreateInput!) {
    createAuthor(input: $input) {
      id
      name
    }
  }
`;

export const UPDATE_AUTHOR = gql`
  mutation UpdateAuthor($id: ID!, $input: AuthorUpdateInput!) {
    updateAuthor(id: $id, input: $input) {
      id
      name
    }
  }
`;

export const DELETE_AUTHOR = gql`
  mutation DeleteAuthor($id: ID!) {
    deleteAuthor(id: $id) {
      id
    }
  }
`;

// Category Mutations
export const CREATE_CATEGORY = gql`
  mutation CreateCategory($input: CategoryCreateInput!) {
    createCategory(input: $input) {
      id
      name
      description
    }
  }
`;

export const UPDATE_CATEGORY = gql`
  mutation UpdateCategory($id: ID!, $input: CategoryUpdateInput!) {
    updateCategory(id: $id, input: $input) {
      id
      name
      description
    }
  }
`;

export const DELETE_CATEGORY = gql`
  mutation DeleteCategory($id: ID!) {
    deleteCategory(id: $id) {
      id
    }
  }
`;

// Borrow Mutations
export const CREATE_BORROW = gql`
  mutation CreateBorrow($input: BorrowCreateInput!) {
    createBorrow(input: $input) {
      id
      user {
        id
        firstName
        lastName
      }
      book {
        id
        title
      }
      borrowedAt
      dueDate
      note
      status
    }
  }
`;

export const SAVE_ACADEMIC_STRUCTURE = gql`
  mutation SaveAcademicStructure($input: AcademicStructureInput!) {
    saveAcademicStructure(input: $input) { ...AcademicStructureFields }
  }
  ${ACADEMIC_STRUCTURE_FIELDS}
`;

export const SET_STORAGE_DRIVER = gql`
  mutation SetStorageDriver($driver: StorageDriver!) {
    setStorageDriver(driver: $driver) { ...StorageStatusFields }
  }
  ${STORAGE_STATUS_FIELDS}
`;

export const COPY_REMOTE_IMAGES = gql`
  mutation CopyRemoteImages {
    copyRemoteImages { copied dropped failed remaining offline }
  }
`;

export const RENEW_BORROW = gql`
  mutation RenewBorrow($id: ID!) {
    renewBorrow(id: $id) { id dueDate status renewals }
  }
`;

export const UPDATE_BORROW = gql`
  mutation UpdateBorrow($id: ID!, $input: BorrowUpdateInput!) {
    updateBorrow(id: $id, input: $input) {
      id
      status
      returnedAt
    }
  }
`;

export const RETURN_BOOK = gql`
  mutation ReturnBook($id: ID!) {
    returnBook(id: $id) {
      id
      status
      returnedAt
    }
  }
`;

// Restore / hard-delete mutations
export const RESTORE_USER = gql`
  mutation RestoreUser($id: ID!) { restoreUser(id: $id) { id email firstName lastName deletedAt } }
`;
export const HARD_DELETE_USER = gql`
  mutation HardDeleteUser($id: ID!) { hardDeleteUser(id: $id) { id email } }
`;
export const RESTORE_BOOK = gql`
  mutation RestoreBook($id: ID!) { restoreBook(id: $id) { id title isbn deletedAt } }
`;
export const HARD_DELETE_BOOK = gql`
  mutation HardDeleteBook($id: ID!) { hardDeleteBook(id: $id) { id title } }
`;

// Fine Mutations
export const WAIVE_FINE = gql`
  mutation WaiveFine($borrowId: ID!) {
    waiveFine(borrowId: $borrowId) {
      id borrowId waived waivedAt amount daysOverdue
    }
  }
`;

export const MARK_FINE_PAID = gql`
  mutation MarkFinePaid($borrowId: ID!) {
    markFinePaid(borrowId: $borrowId) {
      id borrowId paidAt amount daysOverdue waived
    }
  }
`;

// First-run setup
export const VERIFY_SETUP_CODE = gql`
  mutation VerifySetupCode($code: String!) {
    verifySetupCode(code: $code)
  }
`;

export const COMPLETE_SETUP = gql`
  mutation CompleteSetup($input: CompleteSetupInput!) {
    completeSetup(input: $input) {
      institution { ...InstitutionFields }
      auth {
        token
        user { id email firstName lastName role profilePicture requiresPasswordChange }
      }
    }
  }
  ${INSTITUTION_FIELDS}
`;

// Institution settings (admin only)
export const UPDATE_INSTITUTION_PROFILE = gql`
  mutation UpdateInstitutionProfile($input: InstitutionProfileInput!) {
    updateInstitutionProfile(input: $input) { ...InstitutionFields }
  }
  ${INSTITUTION_FIELDS}
`;

export const UPLOAD_LOGO = gql`
  mutation UploadLogo($imageData: String!) {
    uploadLogo(imageData: $imageData) { ...InstitutionFields }
  }
  ${INSTITUTION_FIELDS}
`;

export const REMOVE_LOGO = gql`
  mutation RemoveLogo {
    removeLogo { ...InstitutionFields }
  }
  ${INSTITUTION_FIELDS}
`;

export const UPDATE_LIBRARY_RULES = gql`
  mutation UpdateLibraryRules($input: LibraryRulesInput!) {
    updateLibraryRules(input: $input) { ...InstitutionFields }
  }
  ${INSTITUTION_FIELDS}
`;

// Reservation Mutations
export const CREATE_RESERVATION = gql`
  mutation CreateReservation($bookId: ID!) {
    createReservation(bookId: $bookId) {
      id
      status
      expiresAt
      book { id title coverImage authors { name } }
    }
  }
`;

export const CANCEL_RESERVATION = gql`
  mutation CancelReservation($id: ID!) {
    cancelReservation(id: $id) {
      id status
    }
  }
`;

// Review Mutations
export const CREATE_REVIEW = gql`
  mutation CreateReview($input: ReviewCreateInput!) {
    createReview(input: $input) {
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

export const UPDATE_REVIEW = gql`
  mutation UpdateReview($id: ID!, $input: ReviewUpdateInput!) {
    updateReview(id: $id, input: $input) {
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

export const DELETE_REVIEW = gql`
  mutation DeleteReview($id: ID!) {
    deleteReview(id: $id) {
      id
    }
  }
`;

// Borrow Approval Mutations
export const APPROVE_BORROW = gql`
  mutation ApproveBorrow($id: ID!) {
    approveBorrow(id: $id) {
      id status dueDate
      user { id firstName lastName }
      book { id title }
    }
  }
`;

export const REJECT_BORROW = gql`
  mutation RejectBorrow($id: ID!, $reason: String) {
    rejectBorrow(id: $id, reason: $reason)
  }
`;

export const CANCEL_BORROW_REQUEST = gql`
  mutation CancelBorrowRequest($id: ID!) {
    cancelBorrowRequest(id: $id)
  }
`;

// Notification Mutations
export const MARK_NOTIFICATION_READ = gql`
  mutation MarkNotificationRead($id: ID!) {
    markNotificationRead(id: $id) {
      id read
    }
  }
`;

export const MARK_ALL_NOTIFICATIONS_READ = gql`
  mutation MarkAllNotificationsRead {
    markAllNotificationsRead
  }
`;

// Auth Mutations
export const LOGIN = gql`
  mutation Login($input: LoginInput!) {
    login(input: $input) {
      token
      user {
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
  }
`;

export const LOGOUT = gql`
  mutation Logout {
    logout
  }
`;

// E-books

/** A link that streams the file to this reader: inline to read, or as a download. */
export const OPEN_EBOOK = gql`
  mutation OpenEbook($id: ID!, $download: Boolean) {
    openEbook(id: $id, download: $download) {
      url
      expiresAt
    }
  }
`;

export const SAVE_READING_PROGRESS = gql`
  mutation SaveReadingProgress($ebookFileId: ID!, $position: String!, $fraction: Float!) {
    saveReadingProgress(ebookFileId: $ebookFileId, position: $position, fraction: $fraction) {
      position
      fraction
      updatedAt
    }
  }
`;

export const ADD_BOOKMARK = gql`
  mutation AddBookmark($ebookFileId: ID!, $position: String!, $label: String!) {
    addBookmark(ebookFileId: $ebookFileId, position: $position, label: $label) {
      id
      position
      label
      createdAt
    }
  }
`;

export const REMOVE_BOOKMARK = gql`
  mutation RemoveBookmark($id: ID!) {
    removeBookmark(id: $id)
  }
`;

export const UPDATE_EBOOK_FILE = gql`
  mutation UpdateEbookFile($id: ID!, $label: String) {
    updateEbookFile(id: $id, label: $label) {
      id
      label
    }
  }
`;

export const REMOVE_EBOOK_FILE = gql`
  mutation RemoveEbookFile($id: ID!) {
    removeEbookFile(id: $id) {
      id
      ...BookFormatFields
    }
  }
  ${BOOK_FORMAT_FIELDS}
`;
