import { decodeImage, decodeMimeType } from '../../shared/image';

const maxImportBytes = 16 * 1024 * 1024;
const maxImageDimension = 16_384;
const maxImagePixels = 32 * 1024 * 1024;

export function validateFeedbackImage(image: HTMLImageElement): HTMLImageElement {
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!width || !height || width > maxImageDimension || height > maxImageDimension
      || width * height > maxImagePixels) {
    throw new Error('Image dimensions are outside the supported range.');
  }
  return image;
}

async function matchesImageHeader(file: File, type: string): Promise<boolean> {
  // Chrome can decode a different raster format than the declared MIME.
  const header = String.fromCharCode(...new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  switch (type) {
    case 'image/png':
      return header.startsWith('\x89PNG\r\n\x1a\n');
    case 'image/jpeg':
      return header.startsWith('\xff\xd8\xff');
    case 'image/webp':
      return header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP';
    case 'image/gif':
      return header.startsWith('GIF87a') || header.startsWith('GIF89a');
    default:
      return false;
  }
}

export async function importFeedbackImage(file: File): Promise<HTMLImageElement> {
  const type = decodeMimeType(file);
  if (!type || file.size > maxImportBytes || !await matchesImageHeader(file, type)) {
    throw new Error('Unsupported feedback image.');
  }
  const imageUrl = URL.createObjectURL(type === file.type ? file : file.slice(0, file.size, type));
  try {
    return validateFeedbackImage(await decodeImage(imageUrl));
  } finally {
    URL.revokeObjectURL(imageUrl);
  }
}
