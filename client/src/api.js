export const auth = {
  get token() { return localStorage.getItem('syncpad.token'); },
  get user() {
    try { return JSON.parse(localStorage.getItem('syncpad.user')); } catch { return null; }
  },
  save({ token, user }) {
    localStorage.setItem('syncpad.token', token);
    localStorage.setItem('syncpad.user', JSON.stringify(user));
  },
  clear() {
    localStorage.removeItem('syncpad.token');
    localStorage.removeItem('syncpad.user');
  },
};

export async function api(path, { method, body } = {}) {
  const res = await fetch('/api' + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: {
      'Content-Type': 'application/json',
      ...(auth.token ? { Authorization: 'Bearer ' + auth.token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { auth.clear(); location.hash = '#/login'; }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

export const UPLOAD_ACCEPT = '.docx,.pdf,.txt,.md,.markdown,.html,.htm,.rtf,.csv,.json,.log';
export const MAX_UPLOAD_MB = 20;

// Send a file from the user's device; the server reads it and returns HTML.
export async function convertFile(file) {
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) throw new Error(`That file is over ${MAX_UPLOAD_MB} MB.`);
  const res = await fetch('/api/convert', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
      Authorization: 'Bearer ' + auth.token,
    },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || (res.status === 413 ? `That file is over ${MAX_UPLOAD_MB} MB.` : 'Upload failed'));
  return data;
}

export const EXPORTS = [
  { id: 'pdf', label: 'PDF document', ext: '.pdf' },
  { id: 'docx', label: 'Word document', ext: '.docx' },
  { id: 'md', label: 'Markdown', ext: '.md' },
  { id: 'txt', label: 'Plain text', ext: '.txt' },
  { id: 'html', label: 'Web page', ext: '.html' },
  { id: 'rtf', label: 'Rich Text', ext: '.rtf' },
];

// Download the document in another format and save it on this device.
export async function downloadDoc(docId, format, fallbackName) {
  const res = await fetch(`/api/docs/${docId}/export?format=${format}`, {
    headers: { Authorization: 'Bearer ' + auth.token },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Download failed');
  }
  const cd = res.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)/) || cd.match(/filename="([^"]+)"/);
  const name = m ? decodeURIComponent(m[1]) : `${fallbackName || 'document'}.${format}`;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return name;
}

export const wsUrl = () =>
  `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?token=${encodeURIComponent(auth.token)}`;
