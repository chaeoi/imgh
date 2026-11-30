export const MAX_IMAGES = 10;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export function isMultipart(contentType) {
  return /^multipart\/form-data(?:\s*;|\s*$)/i.test(contentType);
}

export function uploadBodyLimit(contentType) {
  // Multipart boundaries and headers are outside the image byte limit.
  return MAX_UPLOAD_BYTES + (isMultipart(contentType) ? 64 * 1024 : 0);
}
