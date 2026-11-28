// Marks an UploadedFile row as an AI Chat document (Phase 1 adds no database column, so the marker
// rides on the row's stored MIME type as a parameter, e.g. "application/pdf; nexus-purpose=ai-assistant").
//
// Why the MIME type and not the file name: the MIME type is never client-controlled. Every
// UploadedFile row is written by the server from its own allow-list — UploadService.save() stores
// validateUpload()'s rule.mime (a fixed constant per extension) and AiFilesService stores that same
// value plus this suffix — so no upload route can create an ordinary row that carries the marker,
// and no AI route can select, read or delete an ordinary attachment (they all filter on it).
// The file name, by contrast, comes from the multipart upload and could be chosen by the client.
//
// Nothing else interprets UploadedFile.mimeType: downloads derive the served Content-Type from the
// file's own bytes and extension (sendStoredFile), so the suffix never reaches a browser.

export const AI_FILE_MIME_SUFFIX = '; nexus-purpose=ai-assistant';

export const markAiFileMime = (mimeType: string): string => `${mimeType}${AI_FILE_MIME_SUFFIX}`;

export const isAiFileMime = (mimeType: string | null | undefined): boolean =>
  typeof mimeType === 'string' && mimeType.endsWith(AI_FILE_MIME_SUFFIX);

/** The plain MIME type of a stored row (marker removed). */
export const baseFileMime = (mimeType: string): string =>
  isAiFileMime(mimeType) ? mimeType.slice(0, -AI_FILE_MIME_SUFFIX.length) : mimeType;
