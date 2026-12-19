// Avatars: 16 built-in illustrated characters, uploaded photos, or initials.

const BGS = [
  ['#b8a4ff', '#7c6ae6'], ['#f0a6ca', '#c9729f'], ['#7dd3fc', '#4f8fd6'], ['#86efac', '#3fae78'],
  ['#fcd34d', '#e59a3b'], ['#c4b5fd', '#f0a6ca'], ['#a5b4fc', '#5eead4'], ['#fda4af', '#b8a4ff'],
];
const SKIN = ['#ffe0c7', '#f5c6a0', '#d9a074', '#a8704a', '#7a4f33'];
const HAIR = ['#2b2140', '#5a3825', '#e3b04b', '#c75b7a', '#f4f1ff', '#3f3a7a'];

function face(i) {
  const [b1, b2] = BGS[i % BGS.length];
  const skin = SKIN[(i * 3) % SKIN.length];
  const hair = HAIR[(i * 5 + 1) % HAIR.length];
  const style = i % 4;
  const eyes = Math.floor(i / 4) % 3;
  const hairBack = [
    `<path d="M22 58c0-22 12-34 28-34s28 12 28 34v20H22z" fill="${hair}"/>`,           // long
    `<circle cx="50" cy="20" r="11" fill="${hair}"/>`,                                     // bun
    '',                                                                                    // short
    `<g fill="${hair}"><circle cx="27" cy="44" r="10"/><circle cx="73" cy="44" r="10"/><circle cx="30" cy="60" r="9"/><circle cx="70" cy="60" r="9"/></g>`, // curly
  ][style];
  const hairFront = [
    `<path d="M27 48c2-14 11-22 23-22s21 8 23 22c-9-7-17-9-23-12-6 3-14 5-23 12z" fill="${hair}"/>`,
    `<path d="M28 46c3-12 11-18 22-18s19 6 22 18c-8-4-15-6-22-6s-14 2-22 6z" fill="${hair}"/>`,
    `<path d="M27 46l4-10 6 5 5-8 6 6 6-7 5 7 6-5 5 8 3 4c-8-3-16-4-23-4s-15 1-23 4z" fill="${hair}"/>`,
    `<g fill="${hair}"><circle cx="34" cy="34" r="9"/><circle cx="46" cy="29" r="9"/><circle cx="58" cy="30" r="9"/><circle cx="68" cy="37" r="8"/></g>`,
  ][style];
  const eyesSvg = [
    '<circle cx="42" cy="54" r="3.2" fill="#231c38"/><circle cx="58" cy="54" r="3.2" fill="#231c38"/><circle cx="43" cy="53" r="1" fill="#fff"/><circle cx="59" cy="53" r="1" fill="#fff"/>',
    '<path d="M38 55q4-5 8 0M54 55q4-5 8 0" stroke="#231c38" stroke-width="2.6" fill="none" stroke-linecap="round"/>',
    '<path d="M38 54h8M54 54h8" stroke="#231c38" stroke-width="2.6" stroke-linecap="round"/>',
  ][eyes];
  const mouth = i % 2 ? '<path d="M44 64q6 6 12 0" stroke="#7a2e4a" stroke-width="2.4" fill="none" stroke-linecap="round"/>'
                      : '<path d="M45 63q5 5 10 0z" fill="#7a2e4a"/>';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${b1}"/><stop offset="1" stop-color="${b2}"/></linearGradient></defs>
<rect width="100" height="100" fill="url(#g)"/>${hairBack}
<path d="M30 100c0-14 9-22 20-22s20 8 20 22z" fill="#2a2342" opacity=".85"/>
<rect x="45" y="68" width="10" height="12" rx="4" fill="${skin}"/>
<circle cx="50" cy="52" r="22" fill="${skin}"/>${hairFront}${eyesSvg}
<circle cx="37" cy="61" r="3.5" fill="#ff8fb1" opacity=".45"/><circle cx="63" cy="61" r="3.5" fill="#ff8fb1" opacity=".45"/>${mouth}</svg>`;
}

export const PRESETS = Array.from({ length: 16 }, (_, i) => ({
  id: `preset:${i}`,
  src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(face(i)),
}));

export function avatarSrc(avatar) {
  if (!avatar) return null;
  if (avatar.startsWith('preset:')) return PRESETS[+avatar.slice(7)]?.src || null;
  if (avatar.startsWith('data:image/')) return avatar;
  return null;
}

export function Avatar({ user, size = 32, ring, className = '', title }) {
  if (!user) return null;
  const src = avatarSrc(user.avatar);
  const style = { width: size, height: size, '--c': user.color || '#b8a4ff', fontSize: size * 0.42 };
  return (
    <span className={`avatar ${ring ? 'ring' : ''} ${className}`} style={style} title={title ?? user.username}>
      {src ? <img src={src} alt="" draggable="false" /> : (user.username || '?')[0].toUpperCase()}
    </span>
  );
}

// Shrink a chosen photo to a centred 192×192 JPEG so it is small enough to
// store in PostgreSQL and send to every collaborator.
export function photoToAvatar(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return reject(new Error('Please choose a JPG, PNG or WebP image.'));
    if (file.size > 15 * 1024 * 1024) return reject(new Error('That image is over 15 MB.'));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const S = 192, side = Math.min(img.width, img.height);
      const c = document.createElement('canvas');
      c.width = c.height = S;
      c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, S, S);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image.')); };
    img.src = url;
  });
}
