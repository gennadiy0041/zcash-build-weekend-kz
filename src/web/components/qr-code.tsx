import QRCode from 'qrcode';
import { useMemo } from 'react';

/** Draws a QR code as one SVG path. The code stays dark on white in both themes, so phones read it. */
export function QrCode({ value, label }: { value: string; label: string }) {
  const { size, path } = useMemo(() => {
    const { modules } = QRCode.create(value, { errorCorrectionLevel: 'L' });
    let drawing = '';
    for (let row = 0; row < modules.size; row += 1) {
      for (let column = 0; column < modules.size; column += 1) {
        if (modules.get(row, column)) drawing += `M${column} ${row}h1v1h-1z`;
      }
    }
    return { size: modules.size, path: drawing };
  }, [value]);
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <path d={path} fill="currentColor" />
    </svg>
  );
}
