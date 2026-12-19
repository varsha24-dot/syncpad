// Registers everything the rich-text editor understands: fonts, sizes,
// alignment, line spacing and live remote cursors.
import Quill from 'quill';
import QuillCursors from 'quill-cursors';
import 'quill/dist/quill.snow.css';

const Parchment = Quill.import('parchment');

// keep in sync with server/src/files.js FONTS
export const FONTS = [
  { key: 'inter', label: 'Inter' },
  { key: 'roboto', label: 'Roboto' },
  { key: 'poppins', label: 'Poppins' },
  { key: 'montserrat', label: 'Montserrat' },
  { key: 'oswald', label: 'Oswald' },
  { key: 'arial', label: 'Arial' },
  { key: 'lora', label: 'Lora' },
  { key: 'merriweather', label: 'Merriweather' },
  { key: 'playfair', label: 'Playfair Display' },
  { key: 'times', label: 'Times New Roman' },
  { key: 'mono', label: 'JetBrains Mono' },
  { key: 'caveat', label: 'Caveat' },
];
export const SIZES = ['10px', '12px', '14px', '18px', '20px', '24px', '28px', '32px', '40px', '48px', '64px'];
export const LINE_HEIGHTS = ['1', '1.15', '1.5', '2', '2.5'];

export const COLORS = [
  '#000000', '#434343', '#666666', '#999999', '#cccccc', '#ffffff',
  '#7c3aed', '#9b87f5', '#b8a4ff', '#ddd6fe', '#f0a6ca', '#db2777',
  '#dc2626', '#ea580c', '#d97706', '#facc15', '#65a30d', '#16a34a',
  '#0d9488', '#0891b2', '#2563eb', '#1e3a8a', '#4c1d95', '#831843',
];
export const HIGHLIGHTS = [
  '#fef08a', '#fde68a', '#fed7aa', '#fecaca', '#fbcfe8', '#f5d0fe',
  '#ddd6fe', '#c7d2fe', '#bfdbfe', '#a5f3fc', '#bbf7d0', '#d9f99d',
  '#ede9fe', '#f3f4f6', '#e5e7eb', '#1f2937', '#4c1d95', '#7c3aed',
];

let done = false;
export function setupQuill() {
  if (done) return Quill;
  done = true;

  const Font = Quill.import('formats/font');
  Font.whitelist = FONTS.map((f) => f.key);
  Quill.register(Font, true);

  const Size = Quill.import('attributors/style/size');
  Size.whitelist = SIZES;
  Quill.register(Size, true);

  Quill.register(Quill.import('attributors/style/align'), true);
  Quill.register(Quill.import('attributors/style/color'), true);
  Quill.register(Quill.import('attributors/style/background'), true);

  const LineHeight = new Parchment.StyleAttributor('lineheight', 'line-height', {
    scope: Parchment.Scope.BLOCK,
    whitelist: LINE_HEIGHTS,
  });
  Quill.register({ 'formats/lineheight': LineHeight }, true);

  Quill.register('modules/cursors', QuillCursors);
  return Quill;
}

// Remote cursor look: avatar bubble + name that shows while they type
export const CURSOR_TEMPLATE = `
  <span class="ql-cursor-selections"></span>
  <span class="ql-cursor-caret-container"><span class="ql-cursor-caret"></span></span>
  <div class="ql-cursor-flag">
    <span class="ql-cursor-av"></span>
    <small class="ql-cursor-name"></small>
    <span class="ql-cursor-dots"><i></i><i></i><i></i></span>
    <span class="ql-cursor-flag-flap"></span>
  </div>`;

// Shrink pasted / uploaded pictures so documents stay quick to sync
export function compressImage(file, max = 1600) {
  return new Promise((resolve, reject) => {
    if (!/^image\//.test(file.type)) return reject(new Error('Please choose an image file.'));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      const ctx = c.getContext('2d');
      const png = file.type === 'image/png' || file.type === 'image/gif';
      if (!png) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      let out = c.toDataURL(png ? 'image/png' : 'image/jpeg', 0.86);
      if (out.length > 2_500_000) out = c.toDataURL('image/jpeg', 0.8); // big PNGs → JPEG
      resolve(out);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image.')); };
    img.src = url;
  });
}

// Turn HTML (from an uploaded file) into rich-text content
export function htmlToDelta(html) {
  setupQuill();
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-9999px;top:0;width:800px';
  document.body.appendChild(host);
  try {
    const q = new Quill(host, { theme: null });
    const delta = q.clipboard.convert({ html });
    q.setContents(delta, 'silent'); // normalises it into a valid document
    return q.getContents();
  } finally {
    host.remove();
  }
}
