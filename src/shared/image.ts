export function decodeMimeType(file: Blob): string | null {
  const type = file.type.toLowerCase();
  if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(type)) return type;
  if ((!type || type === 'application/octet-stream') && 'name' in file && typeof file.name === 'string') {
    if (/\.png$/i.test(file.name)) return 'image/png';
    if (/\.jpe?g$/i.test(file.name)) return 'image/jpeg';
    if (/\.webp$/i.test(file.name)) return 'image/webp';
    if (/\.gif$/i.test(file.name)) return 'image/gif';
  }
  return null;
}

export async function decodeImage(source: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

export async function writePngToClipboard(blob: Blob | Promise<Blob>): Promise<void> {
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
    }
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
