import { formatNumber } from '@/i18n/format';

export const MB = 1_000_000; // 1 MB = 1,000,000 bytes (as email providers count)

// "820 B", "412 KB", "1,2 MB" / "1.2 MB", "1 MB" (1 KB = 1000 bytes, as the limits)
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < MB) return `${Math.round(bytes / 1000)} KB`;
  if (bytes % MB === 0) return `${bytes / MB} MB`;
  return `${formatNumber(bytes / MB, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
}
