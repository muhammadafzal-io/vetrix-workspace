// The largest request body the app accepts. Vercel refuses bodies over
// 4.5 MB before our code runs, so forms check against this first and keep a
// margin for the other form fields.
export const REQUEST_BODY_MAX_BYTES = 4 * 1024 * 1024;

export const formatMb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
