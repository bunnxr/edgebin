// Image uploads: into the note where pasted, as a link in code, or copied to the clipboard elsewhere.
import { $, S, api, canUpload, copy, fmtSize, h, toast, uploadCap } from './core.js';
import { ED } from './render.js';
import { TERM } from './terminal.js';

export const uploadImage = (f, name) => api('upload?name=' + encodeURIComponent(name), { method: 'POST', body: f, headers: { 'content-type': f.type } });

export async function uploadFiles(files) {
  if (!canUpload()) {
    TERM.open();
    return TERM.print('upload: login required', 'err');
  }
  if (ED?.kind === 'note' && ED.editable) return ED.insertFiles(files);
  for (const f of files) {
    if (!f.type.startsWith('image/')) { toast(`${f.name}: not an image`, 'err'); continue; }
    if (f.size > uploadCap() * 1048576) { toast(`${f.name}: larger than ${uploadCap()} MB`, 'err'); continue; }
    const name = f.name && f.name !== 'image.png' ? f.name : `paste-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.png`;
    try {
      const r = await uploadImage(f, name);
      if (ED?.kind === 'code' && ED.editable) {
        ED.insertText(r.url);
        toast(`uploaded ${name} · link inserted`, 'ok');
      } else {
        await copy(r.url, 'uploaded · link copied');
        TERM.print([h('span', { class: 'ok' }, 'uploaded '), h('a', { href: r.path, target: '_blank' }, r.url), h('span', { class: 'dim' }, `  ${fmtSize(r.size)}  ·  ${r.markdown}`)]);
      }
      S.images = null;
    } catch (e) {
      toast(`upload failed: ${e.message}`, 'err');
    }
  }
}

export async function getImages(force = false) {
  if (!S.token) return [];
  if (!force && S.images) return S.images;
  try { S.images = (await api('images')).images; } catch (e) { toast(e.message, 'err'); S.images = []; }
  return S.images;
}

export function useImage(img) {
  const md = `![${img.name.replace(/\.[a-z0-9]+$/i, '')}](${img.path})`;
  if (ED?.kind === 'note' && ED.editable) {
    fetch(img.path).then((r) => r.blob()).then((blob) => ED.insertFiles([new File([blob], img.name, { type: blob.type })])).catch(() => copy(md, 'markdown copied'));
  } else if (ED?.kind === 'code' && ED.editable) ED.insertText(location.origin + img.path);
  else copy(md, 'markdown copied');
}
