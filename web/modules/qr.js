// === QR codes ===

import QRCode from "qrcode";

/** A QR code as SVG, dark on white so it scans against the dark theme. */
export function qrSvg(text) {
  return QRCode.toString(text, {
    type: "svg",
    margin: 1,
    color: { dark: "#0a0a0a", light: "#ffffff" },
  });
}
