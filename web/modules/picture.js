// === Pictures picked in the browser ===
//
// Scaling a photo down before it is uploaded. On its own, so a small page
// (/lag) can use it without carrying the whole admin view.

/** Logos are scaled down to this before upload — plenty for a header and an icon. */
const LOGO_MAX_PX = 512;

/** Scale an image down in the browser, so a photo straight off a phone is fine to pick. */
export async function resize(file) {
  const bitmap = await decode(file).catch(() => {
    throw new Error("Bilden gick inte att läsa. Välj en PNG eller JPG.");
  });
  const scale = Math.min(1, LOGO_MAX_PX / Math.max(bitmap.width || bitmap.naturalWidth, bitmap.height || bitmap.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round((bitmap.width || bitmap.naturalWidth) * scale);
  canvas.height = Math.round((bitmap.height || bitmap.naturalHeight) * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/**
 * A picture for a sponsor page (#224): at most `maxPx` on the longer side, a
 * JPEG on a white background, so a phone photo of a flyer stays well under 2 MB.
 */
export async function resizePhoto(file, maxPx = 1600) {
  const bitmap = await decode(file).catch(() => {
    throw new Error("Bilden gick inte att läsa. Välj en PNG, JPG eller WebP.");
  });
  const w = bitmap.width || bitmap.naturalWidth;
  const h = bitmap.height || bitmap.naturalHeight;
  const scale = Math.min(1, maxPx / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const g = canvas.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.85);
}

/** createImageBitmap where it works, an <img> otherwise (older Safari, HEIC). */
export async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try { return await createImageBitmap(file); } catch { /* fall through */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}
