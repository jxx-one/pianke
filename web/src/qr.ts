import { renderSVG } from 'uqr';

/** 生成二维码 SVG（纯前端，不依赖外部服务，符合 CSP） */
export function qrSvg(text: string, pixelSize = 5): string {
  return renderSVG(text, {
    ecc: 'M',
    border: 2,
    pixelSize,
    blackColor: '#111827',
    whiteColor: '#ffffff',
  });
}
