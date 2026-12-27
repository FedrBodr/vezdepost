// iPhone cameras record QuickTime (MOV). It is converted to MP4 on our own
// CPU, so its caps are tighter than what a ready MP4 upload is allowed.
export const QUICKTIME_MIME = 'video/quicktime';
export const QUICKTIME_MAX_BYTES = 500 * 1024 * 1024;
export const QUICKTIME_MAX_SECONDS = 5 * 60;
// The conversion takes time by the pixel. This is two minutes of 4K at 60 fps
// or four at 30 fps (61, as phones write 60.02 fps and the like); any 1080p
// up to 60 fps fits for the whole five minutes
export const QUICKTIME_MAX_PIXELS = 3840 * 2160 * 61 * 120;
