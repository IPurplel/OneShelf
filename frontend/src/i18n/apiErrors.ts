import { ApiError } from "@/api/client";
import type { Language, StringKey } from "./strings";

/** What can go wrong with an account or its password. */
const ACCOUNT_MESSAGES: Record<string, StringKey> = {
  MANAGER_PASSWORD_REQUIRED: "error.code.managerPasswordRequired",
  SETUP_FIRST: "error.code.setupFirst",
  WRONG_PASSWORD: "error.code.wrongPassword",
  TOO_MANY_ATTEMPTS: "error.code.tooManyAttempts",
  MANAGER_REQUIRED: "error.code.managerRequired",
  SIGN_UP_CLOSED: "error.code.signUpClosed",
  PROFILE_NOT_FOUND: "error.code.accountNotFound",
  NAME_TAKEN: "error.code.nameTaken",
  LAST_MANAGER: "error.code.lastManager",
  PROFILE_LIMIT: "error.code.accountLimit",
  PROFILE_CHANGED: "error.code.accountChanged",
  PROFILE_REQUIRED: "error.code.accountRequired",
  ALREADY_SET_UP: "error.code.alreadySetUp",
  INVALID_PROFILE: "error.code.invalidAccount",
  INVALID_PASSWORD: "error.code.invalidPassword",
};

/**
 * A failed request in words a reader can act on: what happened, what OneShelf kept safe, what to do.
 * Each stable error code the interface can receive has its own sentence in both languages.
 */
const MESSAGES: Record<string, StringKey> = {
  ...ACCOUNT_MESSAGES,
  BACKUP_FAILED: "error.backupFailed",
  BACKUP_NOT_FOUND: "error.code.backupNotFound",
  BACKUP_FILE_GONE: "error.code.backupFileGone",
  BACKUP_UNREADABLE: "error.backupUnreadable",
  RESTORE_REFUSED: "error.restoreRefused",
  ROOT_REJECTED: "error.storageRejected",
  STORAGE_REJECTED: "error.storageRejected",
  EXPORT_REFUSED: "error.exportRefused",
  IMPORT_REJECTED: "error.importRejected",
  UNSUPPORTED_FILE: "error.unsupportedFile",
  INSTALL_REJECTED: "error.sourceRejected",
  DOWNLOAD_REQUIRED: "error.downloadRequired",
  SOURCE_FAILED: "error.code.sourceFailed",
  RATE_LIMITED: "error.code.rateLimited",
  SESSION_REQUIRED: "error.code.sessionRequired",
  SOURCE_UNAVAILABLE: "error.code.sourceUnavailable",
  UNIT_NOT_FOUND: "error.code.unitNotFound",
  WORK_NOT_FOUND: "error.code.workNotFound",
  TRACK_NOT_FOUND: "error.code.trackNotFound",
  LISTING_NOT_FOUND: "error.code.listingNotFound",
  UNDO_EXPIRED: "error.code.undoExpired",
  NOT_A_DIRECTORY: "error.code.notADirectory",
  TAG_EXISTS: "error.code.tagExists",
  NO_STORAGE_LOCATION: "error.code.noStorage",
  CANNOT_ENQUEUE: "error.code.cannotEnqueue",
  FILE_NOT_AVAILABLE: "error.code.fileNotAvailable",
  PAGES_NOT_AVAILABLE: "error.code.pagesNotAvailable",
  PAGE_NOT_FOUND: "error.code.pagesNotAvailable",
  TEXT_NOT_AVAILABLE: "error.code.pagesNotAvailable",
  STALE_PROGRESS: "error.code.staleProgress",
  FILE_TOO_LARGE: "error.code.fileTooLarge",
  PACKAGE_TOO_LARGE: "error.code.fileTooLarge",
  INVALID_PACKAGE: "error.sourceRejected",
  REVIEW_REJECTED: "error.sourceRejected",
  REGISTRY_UNAVAILABLE: "error.code.registryUnavailable",
  REGISTRY_NOT_CONFIGURED: "error.code.registryUnavailable",
  UNSUPPORTED_URL: "error.code.unsupportedUrl",
  INVALID_NETWORK: "error.code.invalidNetwork",
  INVALID_HOSTNAME: "error.code.invalidHostname",
  SIGN_IN_FAILED: "error.code.signInFailed",
  PASSKEY_ERROR: "error.code.signInFailed",
  LAN_REQUIRED: "error.code.lanRequired",
  REGISTRATION_NOT_AUTHORIZED: "error.code.lanRequired",
  SERVER_ERROR: "error.code.serverError",
  DISCOVERY_FAILED: "error.code.siteUnreadable",
  LOGIN_UNAVAILABLE: "error.code.loginUnavailable",
  NOT_FOLLOWED: "error.code.notFollowed",
  PERMANENT_DOWNLOAD_NOTICE_REQUIRED: "error.code.downloadNotice",
  MIGRATION_REFUSED: "error.code.migrationRefused",
  REMAP_REFUSED: "error.code.migrationRefused",
};

/** Failures of a source where "try again in a moment" would send the reader the wrong way. */
const SOURCE_FAILURES: Record<string, StringKey> = {
  transport: "error.source.transport",
  access_refused: "error.source.refused",
};

/**
 * Codes whose English server text is engine wording ("parser_failure: …", "No reading unit by that id."):
 * these read from the interface's own sentence in English too. Every other English error keeps the
 * server's message, which is already written for a person and often names the exact item.
 */
const ENGLISH_TOO = new Set(["SOURCE_FAILED", "RATE_LIMITED", "SESSION_REQUIRED", "SOURCE_UNAVAILABLE",
  "UNIT_NOT_FOUND", "UNDO_EXPIRED", "NOT_A_DIRECTORY", "TAG_EXISTS", "STALE_PROGRESS", "SERVER_ERROR", "EXPORT_REFUSED", "ROOT_REJECTED",
  "STORAGE_REJECTED", "INVALID_NETWORK", "INVALID_HOSTNAME", ...Object.keys(ACCOUNT_MESSAGES)]);

/** Why a site could not be looked at. */
const SITE_FAILURES: Record<string, StringKey> = {
  transport: "error.code.siteSilent",
  not_allowed: "error.code.siteNotAllowed",
  not_an_address: "error.code.notAnAddress",
};

/** Why a folder cannot take copied files, or the library. */
const FOLDER_FAILURES: Record<string, StringKey> = {
  folder_missing: "error.code.folderMissing",
  folder_closed: "error.code.folderClosed",
  folder_overlaps: "error.code.folderOverlaps",
  folder_used: "error.code.folderUsed",
  destination_missing: "error.code.folderMissing",
  destination_closed: "error.code.folderClosed",
  destination_full: "error.code.folderFull",
};

/** One code, several reasons: what the answer adds decides which sentence helps. */
function precise(error: ApiError): StringKey | undefined {
  if (error.code === "SOURCE_FAILED") return SOURCE_FAILURES[error.category ?? ""];
  if (error.code === "DISCOVERY_FAILED") return SITE_FAILURES[error.category ?? ""];
  if (["EXPORT_REFUSED", "ROOT_REJECTED", "STORAGE_REJECTED"].includes(error.code)) return FOLDER_FAILURES[error.category ?? ""];
  if (error.code === "WRONG_PASSWORD" && error.detail.locked === true) return "error.code.accountLocked";
  if (error.code === "WRONG_PASSWORD" && error.detail.own_password_required === true) return "error.code.ownPasswordRequired";
  return undefined;
}

export function apiErrorText(error: unknown, language: Language,
                             t: (key: StringKey) => string): string {
  if (!(error instanceof ApiError)) return t("state.offline");
  const key = precise(error) ?? MESSAGES[error.code];
  if (language === "en") return key && ENGLISH_TOO.has(error.code) ? t(key) : error.message;
  return t(key ?? "state.requestFailed");
}
