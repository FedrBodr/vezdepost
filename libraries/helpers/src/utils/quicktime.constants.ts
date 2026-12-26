// iPhone cameras record QuickTime (MOV). It is converted to MP4 on our own
// CPU, so its caps are tighter than what a ready MP4 upload is allowed.
export const QUICKTIME_MIME = 'video/quicktime';
export const QUICKTIME_MAX_BYTES = 500 * 1024 * 1024;
export const QUICKTIME_MAX_SECONDS = 5 * 60;
