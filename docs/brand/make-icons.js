// Generates the app icons from the mark of the launch animation (src/components/splash-overlay.tsx)
// and the main gradient #4A5CF0 → #8B6CF0: the launcher icons are the mark in the gradient on white,
// the splash glyph and the favicon the white mark on the gradient. Needs @resvg/resvg-js (not a
// dependency of the app) and sharp (a devDependency):
//   npm install --no-save @resvg/resvg-js && node docs/brand/make-icons.js <output folder>
// then copy the PNGs into assets/images/. The .svg files next to this script are the sources.
const fs = require('fs');
const path = require('path');
const { Resvg } = require('@resvg/resvg-js');
const sharp = require('sharp');

const OUT = process.argv[2];
const A = '#4A5CF0', B = '#8B6CF0';
// Mark of the launch animation (src/components/splash-overlay.tsx), view box 172 196 680 630
const VB = { x: 172, y: 196, w: 680, h: 630 };
const HAND = 'M212 670 L262 670 C300 636 336 597 392 597 L586 597 A35 35 0 0 1 586 667 L506 667 A19 19 0 0 0 506 705 L630 705 L776 604 A38 38 0 0 1 822 666 L684 776 C656 800 626 815 590 815 L212 815 A30 30 0 0 1 182 785 L182 700 A30 30 0 0 1 212 670 Z';
const DOC = 'M428 220 L578 220 L638 280 L638 490 Q638 520 608 520 L428 520 Q398 520 398 490 L398 250 Q398 220 428 220 Z';
const FOLD = 'M578 220 L578 262 Q578 280 596 280 L638 280 Z';
const LINES = '<rect x="446" y="334" width="146" height="22" rx="11"/><rect x="446" y="390" width="112" height="22" rx="11"/>';

// color: lines tinted like the animation (gradient end at 55 % on white); cutout: one-color mark;
// shape: the mark as a mask (fold at 55 %), for gradientMark(); lines: the two lines alone, white
function mark(style) {
  if (style === 'shape') {
    return `<path fill="#fff" d="${HAND}"/>
    <g transform="rotate(-5 518 370)"><path fill="#fff" d="${DOC}"/><path fill="#fff" fill-opacity="0.55" d="${FOLD}"/></g>`;
  }
  if (style === 'lines') {
    return `<g transform="rotate(-5 518 370)"><g fill="#FFFFFF">${LINES}</g></g>`;
  }
  if (style === 'cutout') {
    return `<defs><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024">
      <rect x="0" y="0" width="1024" height="1024" fill="#000"/>
      <path fill="#fff" d="${HAND}"/>
      <g transform="rotate(-5 518 370)"><path fill="#fff" d="${DOC}"/><path fill="#fff" d="${FOLD}"/><g fill="#000">${LINES}</g></g>
    </mask></defs><rect x="0" y="0" width="1024" height="1024" fill="#FFFFFF" mask="url(#m)"/>`;
  }
  return `<path fill="#FFFFFF" d="${HAND}"/>
    <g transform="rotate(-5 518 370)"><path fill="#FFFFFF" d="${DOC}"/><path fill="#FFFFFF" fill-opacity="0.55" d="${FOLD}"/><g fill="${B}" fill-opacity="0.55">${LINES}</g></g>`;
}

const gradient = `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${A}"/><stop offset="1" stop-color="${B}"/></linearGradient></defs>`;

// The mark placed on a size×size canvas: width share `share`, centered
function placed(size, share, style) {
  const scale = (size * share) / VB.w;
  const tx = (size - VB.w * scale) / 2 - VB.x * scale;
  const ty = (size - VB.h * scale) / 2 - VB.y * scale;
  return `<g transform="translate(${tx} ${ty}) scale(${scale})">${mark(style)}</g>`;
}

function render(file, svg, size) {
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
  fs.writeFileSync(path.join(OUT, file), png);
  fs.writeFileSync(path.join(OUT, file.replace('.png', '.svg')), svg);
}
// The mark in the gradient: the gradient spans the whole 1024 canvas (like a full-bleed background)
// and shows only through the mark, so the mark gets the part of it that lies under it; white lines
// painted on top (not cut out, so no seam on a transparent canvas)
function gradientMark(share) {
  return `${gradient}<defs><mask id="mi" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024">${placed(1024, share, 'shape')}</mask></defs>
  <rect width="1024" height="1024" fill="url(#g)" mask="url(#mi)"/>${placed(1024, share, 'lines')}`;
}

const svg = (w, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;

// iOS / store icon: opaque white, mark in the gradient at 64 %. iOS rejects icons with an alpha
// channel: flattened on white and saved as RGB (below, after the synchronous renders)
render('logo-icon.png', svg(1024, 1024, `<rect width="1024" height="1024" fill="#FFFFFF"/>${gradientMark(0.64)}`), 1024);
// Android adaptive icon (108 dp canvas, 66 dp safe circle): white background, mark in the gradient
// at 47 % on a transparent foreground so it stays inside the circle
render('android-icon-background.png', svg(1024, 1024, `<rect width="1024" height="1024" fill="#FFFFFF"/>`), 1024);
render('android-icon-foreground.png', svg(1024, 1024, gradientMark(0.47)), 1024);
render('android-icon-monochrome.png', svg(1024, 1024, placed(1024, 0.47, 'cutout')), 1024);
// Glyph alone (splash, LogoMark): the view box of the mark, 712 px wide
render('logo-glyph.png', `<svg xmlns="http://www.w3.org/2000/svg" width="712" height="${Math.round(712 * VB.h / VB.w)}" viewBox="${VB.x} ${VB.y} ${VB.w} ${VB.h}">${mark('color')}</svg>`, 712);
// Notification small icon: white one-color mark, 96 px with padding
render('notification-icon.png', svg(1024, 1024, placed(1024, 0.84, 'cutout')), 96);
// Web favicon: rounded gradient square
render('favicon.png', svg(1024, 1024, `${gradient}<rect width="1024" height="1024" rx="228" fill="url(#g)"/>${placed(1024, 0.64, 'color')}`), 48);
// logo-icon.png without an alpha channel
const iconFile = path.join(OUT, 'logo-icon.png');
sharp(fs.readFileSync(iconFile))
  .flatten({ background: '#FFFFFF' })
  .removeAlpha()
  .png()
  .toBuffer()
  .then((png) => {
    fs.writeFileSync(iconFile, png);
    console.log('ok');
  });
