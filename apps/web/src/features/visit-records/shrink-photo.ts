// Shrinks a photo in the browser before upload, because the host refuses
// request bodies over 4.5 MB (Vercel) and phone photos are often 4-12 MB.
// The server resizes to maxEdge anyway, so nothing visible is lost. Drawing
// on a canvas also drops the location data (EXIF); the server strips it too.

/** The photo to upload: the original when it already fits, otherwise a JPEG that does. */
export async function shrinkPhoto(file: File, limits: { maxEdge: number; maxBytes: number }): Promise<File> {
  if (file.size <= limits.maxBytes) return file;
  // "from-image" keeps portrait phone photos upright.
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, limits.maxEdge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser can't resize photos.");
    ctx.fillStyle = "#fff"; // transparent PNG areas become white, not black
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.88, 0.8, 0.7, 0.6]) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= limits.maxBytes) {
        return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg", lastModified: file.lastModified });
      }
    }
    throw new Error("This photo is still too large after shrinking. Try a smaller photo.");
  } finally {
    bitmap.close();
  }
}
