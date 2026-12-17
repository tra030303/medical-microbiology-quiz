const BASE = new URL('../', import.meta.url);
const SESSION_KEY = 'immunote.access.session.v1';
const form = document.querySelector('#access-form');
const input = document.querySelector('#access-password');
const button = document.querySelector('#access-submit');
const error = document.querySelector('#access-error');
const status = document.querySelector('#access-status');
let started = false;
let configPromise;

function bytes(value) {
  const string = atob(value);
  return Uint8Array.from(string, char => char.charCodeAt(0));
}
function base64(value) {
  return btoa(String.fromCharCode(...new Uint8Array(value)));
}
function forgetSession() {
  try { sessionStorage.removeItem(SESSION_KEY); } catch {}
}
function readSession(build) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    return saved?.build === build && typeof saved.key === 'string' && bytes(saved.key).length === 32 ? saved.key : null;
  } catch { return null; }
}
function saveSession(build, rawKey) {
  try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ build, key: base64(rawKey) })); } catch {}
}
async function configuration() {
  return configPromise ||= fetch(new URL('access/config.json', BASE), { cache: 'no-store' }).then(async response => {
    if (!response.ok) throw new Error('network');
    const config = await response.json();
    if (config.version !== 1 || config.kdf !== 'PBKDF2-SHA256' || config.iterations < 100000 || config.iterations > 2000000 || bytes(config.salt).length !== 16) throw new Error('configuration');
    return config;
  }).catch(error => { configPromise = null; throw error; });
}
async function derive(password, config) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', salt: bytes(config.salt), iterations: config.iterations, hash: 'SHA-256' }, material, 256);
}
async function aesKey(rawKey) {
  return crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
}
async function decrypt(key, path, logicalName) {
  if (!/^payloads\/[a-f0-9]{64}\.bin$/.test(path)) throw new Error('configuration');
  const response = await fetch(new URL(path, BASE), { cache: 'default' });
  if (!response.ok) throw new Error('network');
  const envelope = new Uint8Array(await response.arrayBuffer());
  if (envelope.length < 29) throw new Error('configuration');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: envelope.subarray(0, 12), additionalData: new TextEncoder().encode('immunote:v1:' + logicalName), tagLength: 128 }, key, envelope.subarray(12));
  const stream = new Blob([plain]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}
function lock() {
  forgetSession();
  location.reload();
}
function installLockButtons() {
  const icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/></svg>';
  const top = document.querySelector('.topbar-right');
  if (top) {
    const node = document.createElement('button');
    node.type = 'button'; node.className = 'button secondary small access-lock-top';
    node.innerHTML = icon + '잠금'; node.setAttribute('aria-label', '사이트 잠금'); node.addEventListener('click', lock);
    top.prepend(node);
  }
  const bottom = document.querySelector('.sidebar-bottom');
  if (bottom) {
    const node = document.createElement('button');
    node.type = 'button'; node.className = 'sidebar-backup'; node.textContent = '학습 공간 잠금'; node.addEventListener('click', lock);
    bottom.append(node);
  }
}
async function showApp(key, manifest) {
  if (started) return;
  const packs = new Map();
  globalThis.__immunoteVault = Object.freeze({
    loadImagePack(name) {
      if (!/^(?:scan-packs|question-image-packs)\/part-\d+\.js$/.test(name) || !manifest.images[name]) return Promise.reject(new Error('Invalid image pack'));
      if (!packs.has(name)) packs.set(name, (async () => {
        const text = await decrypt(key, manifest.images[name], 'image:' + name);
        const url = URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
        try { return await import(url); }
        finally { URL.revokeObjectURL(url); }
      })().catch(error => { packs.delete(name); throw error; }));
      return packs.get(name);
    },
  });
  status.textContent = '학습 공간을 열고 있어요.';
  const app = await decrypt(key, manifest.app, 'app');
  await Promise.all(manifest.styles.map(href => new Promise((resolve, reject) => {
    const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = new URL(href, BASE);
    link.onload = resolve; link.onerror = () => reject(new Error('network')); document.head.append(link);
  })));
  const original = new DOMParser().parseFromString(manifest.html, 'text/html');
  for (const script of original.querySelectorAll('script')) script.remove();
  started = true;
  document.body.replaceChildren(...Array.from(original.body.childNodes));
  document.body.classList.remove('access-locked');
  document.title = original.title;
  const url = URL.createObjectURL(new Blob([app], { type: 'text/javascript' }));
  try {
    await import(url);
    installLockButtons();
  } catch (error) {
    forgetSession();
    const warning = document.createElement('div'); warning.className = 'access-unlock-notice'; warning.setAttribute('role', 'alert');
    warning.textContent = '학습 공간을 열지 못했어요. 새로고침 후 다시 시도해 주세요.';
    document.body.prepend(warning);
    throw error;
  } finally { URL.revokeObjectURL(url); }
}
async function unlock(rawKey, config) {
  const key = await aesKey(rawKey);
  const manifest = JSON.parse(await decrypt(key, config.manifest, 'manifest'));
  if (manifest.version !== 1 || typeof manifest.app !== 'string' || !Array.isArray(manifest.styles) || typeof manifest.html !== 'string') throw new Error('configuration');
  saveSession(config.build, rawKey);
  input.value = '';
  await showApp(key, manifest);
}
function busy(value) {
  input.disabled = value; button.disabled = value;
  form.setAttribute('aria-busy', String(value));
  button.firstChild.textContent = value ? '확인하고 있어요 ' : '학습 공간 열기 ';
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (button.disabled || started) return;
  error.textContent = ''; input.removeAttribute('aria-invalid'); busy(true);
  try {
    const config = await configuration();
    const rawKey = await derive(input.value, config);
    await unlock(rawKey, config);
  } catch (cause) {
    forgetSession();
    if (!started) {
      error.textContent = cause.name === 'OperationError' ? '비밀번호가 맞지 않아요. 다시 확인해 주세요.' : '자료를 불러오지 못했어요. 연결을 확인하고 다시 시도해 주세요.';
      input.setAttribute('aria-invalid', 'true'); status.textContent = ''; input.value = '';
    }
  } finally {
    busy(false);
    if (!started) input.focus();
  }
});

if (!globalThis.crypto?.subtle || typeof DecompressionStream === 'undefined') {
  error.textContent = '최신 브라우저의 보안 연결(HTTPS)에서 열어주세요.';
  button.disabled = true;
} else {
  try {
    const config = await configuration();
    const saved = readSession(config.build);
    if (saved) {
      busy(true);
      try { await unlock(bytes(saved), config); }
      catch { forgetSession(); }
      finally { busy(false); }
    }
  } catch { /* The form can retry a temporary network failure. */ }
  if (!started) input.focus();
}
