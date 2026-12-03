/**
 * Client-side image compression and resize helper.
 * Converts uploaded images (PNG/JPEG/WebP) to lightweight WebP before uploading
 * to Supabase Storage so cached egress stays minimal.
 */
export interface CompressImageOptions {
  maxWidth?: number;
  quality?: number;
}

export async function compressImageToWebP(
  file: File,
  options: CompressImageOptions = {}
): Promise<Blob> {
  const { maxWidth = 1200, quality = 0.82 } = options;

  if (typeof window === "undefined" || typeof document === "undefined") {
    return file;
  }

  return new Promise((resolve) => {
    const img = new Image();
    const reader = new FileReader();

    reader.onload = (e) => {
      img.src = e.target?.result as string;
    };

    reader.onerror = () => resolve(file);

    img.onload = () => {
      let { width, height } = img;

      if (width > maxWidth) {
        height = Math.round((height * maxWidth) / width);
        width = maxWidth;
      }

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(file);
        return;
      }

      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          resolve(blob || file);
        },
        "image/webp",
        quality
      );
    };

    img.onerror = () => resolve(file);
    reader.readAsDataURL(file);
  });
}
