#!/usr/bin/env node
// Passwords and derived keys are supplied only at runtime and never written to the site.
import { readFile, writeFile, readdir, mkdir, copyFile, stat } from 'node:fs/promises';
import { resolve, join, dirname, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, pbkdf2Sync, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const ITERATIONS = 600000;
const TEXT_EXTENSIONS = new Set(['.js', '.mjs', '.html', '.css', '.md', '.txt', '.svg', '.json']);
const IMAGE_PACK = /^data\/(scan-packs|question-image-packs)\/(part-\d+\.js)$/;
const args = process.argv.slice(2);
const mode = args.shift();
const options = {};
for (let i = 0; i < args.length; i += 2) {
  if (!args[i].startsWith('--') || !args[i + 1]) throw new Error('Invalid arguments');
  options[args[i].slice(2)] = resolve(args[i + 1]);
}
const password = process.env.IMMUNOTE_PASSWORD;
function ensure(condition, message) { if (!condition) throw new Error(message); }
async function exists(path) { try { await stat(path); return true; } catch { return false; } }
async function list(root, prefix = '') {
  const result = [];
  for (const entry of (await readdir(join(root, prefix), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (['.git', 'node_modules', 'outputs', 'access', 'payloads'].includes(entry.name)) continue;
    const path = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) result.push(...await list(root, path));
    else if (entry.isFile()) result.push(path);
  }
  return result;
}
async function put(root, path, content) {
  ensure(!path.startsWith('/') && !path.split('/').includes('..') && !path.includes('\\'), 'Invalid source path');
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content);
}
function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function aad(name) { return Buffer.from('immunote:v1:' + name); }
async function emptyOutput(path) {
  ensure(path, 'An output directory is required');
  ensure(!(await exists(path)) || (await readdir(path)).length === 0, 'Output must be a new or empty directory');
}
async function seal(root, key, content, name) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(name));
  const body = Buffer.concat([cipher.update(gzipSync(content, { level: 9 })), cipher.final()]);
  const envelope = Buffer.concat([iv, body, cipher.getAuthTag()]);
  const path = 'payloads/' + digest(envelope) + '.bin';
  await put(root, path, envelope);
  return path;
}
async function open(root, key, path, name) {
  ensure(/^payloads\/[a-f0-9]{64}\.bin$/.test(path), 'Invalid encrypted file path');
  const envelope = await readFile(join(root, path));
  ensure(envelope.length >= 29, 'Invalid encrypted file');
  const decipher = createDecipheriv('aes-256-gcm', key, envelope.subarray(0, 12));
  decipher.setAAD(aad(name));
  decipher.setAuthTag(envelope.subarray(-16));
  const content = Buffer.concat([decipher.update(envelope.subarray(12, -16)), decipher.final()]);
  return gunzipSync(content, { maxOutputLength: 96 * 1024 * 1024 });
}
async function pack(source, out) {
  ensure(source && out && source !== out && !out.startsWith(source + '/'), 'Choose separate source and output directories');
  await emptyOutput(out);
  const esbuildModule = await import(process.env.IMMUNOTE_ESBUILD || 'esbuild');
  const build = esbuildModule.build || esbuildModule.default?.build;
  ensure(build, 'Install esbuild@0.25.10 or set IMMUNOTE_ESBUILD to its main.js');
  const sourceFiles = await list(source);
  ensure(sourceFiles.includes('src/app.js') && sourceFiles.includes('index.html'), 'The source must be an unlocked Immunote site');
  const sourceArchive = {}, images = {}, publicFiles = [];
  const salt = randomBytes(16), key = pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256');
  let patchedAssets = false;
  const result = await build({
    absWorkingDir: source, entryPoints: ['src/app.js'], outfile: 'app.mjs', bundle: true,
    format: 'esm', platform: 'browser', target: ['es2022'], minify: true, splitting: false,
    write: false, sourcemap: false, legalComments: 'none', metafile: true,
    plugins: [{ name: 'encrypted-question-images', setup(build) {
      build.onLoad({ filter: /[/\\]src[/\\]assets\.js$/ }, async ({ path }) => {
        const original = await readFile(path, 'utf8');
        const needle = "import('../data/' + directory + '/' + pack)";
        ensure(original.includes(needle), 'Review the image loader before building');
        patchedAssets = true;
        return { contents: original.replace(needle, 'globalThis.__immunoteVault.loadImagePack(key)'), loader: 'js' };
      });
    } }],
  });
  ensure(patchedAssets && result.outputFiles.length === 1, 'Unexpected bundle output');
  const bundle = result.outputFiles[0].contents;
  ensure(!Object.keys(result.metafile.inputs).some(path => IMAGE_PACK.test(path)), 'Images must stay lazy');
  for (const path of sourceFiles) {
    const content = await readFile(join(source, path));
    const image = path.match(IMAGE_PACK);
    if (image) {
      const name = image[1] + '/' + image[2];
      images[name] = await seal(out, key, content, 'image:' + name);
    } else if (!path.endsWith('.woff2')) {
      const text = content.toString('utf8');
      ensure(Buffer.from(text).equals(content), 'Unsupported binary source: ' + path);
      sourceArchive[path] = text;
    }
    if (path === 'favicon.svg' || /(?:\.css|\.woff2)$/.test(path) || path === 'src/Pretendard-LICENSE.txt') {
      await put(out, path, content);
      publicFiles.push(path);
    }
  }
  const html = await readFile(join(source, 'index.html'), 'utf8');
  const styles = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g)].map(match => match[1]);
  ensure(styles.length >= 1 && styles.every(path => /^\.\/src\/[a-z-]+\.css$/.test(path)), 'Review page styles before building');
  const manifest = { version: 1, html, styles, images, publicFiles,
    app: await seal(out, key, bundle, 'app'),
    source: await seal(out, key, Buffer.from(JSON.stringify(sourceArchive)), 'source'),
  };
  const manifestPath = await seal(out, key, Buffer.from(JSON.stringify(manifest)), 'manifest');
  const config = { version: 1, kdf: 'PBKDF2-SHA256', iterations: ITERATIONS, salt: salt.toString('base64'), manifest: manifestPath, build: manifestPath.slice(9, 33) };
  await put(out, 'access/config.json', JSON.stringify(config, null, 2) + '\n');
  for (const name of ['gate.js', 'gate.css', 'build.mjs', 'index.template.html']) await put(out, 'access/' + name, await readFile(join(HERE, name)));
  await put(out, 'index.html', await readFile(join(HERE, 'index.template.html')));
  await put(out, '.nojekyll', '');
  await put(out, 'README.md', '# 면역노트 · 비밀번호 보호 배포\n\n사이트: https://tra030303.github.io/medical-microbiology-quiz/immunote/\n\n학습 앱·문제·해설·그림과 편집 원본은 비밀번호로 암호화합니다. 비밀번호는 저장소에 기록하지 않습니다. 잠금 해제는 현재 탭의 sessionStorage에 파생 키를 보관하며, 잠금 버튼은 이 키만 지우고 기존 학습 기록은 유지합니다.\n\n이 변경은 현재 배포를 보호합니다. 이전에 공개된 GitHub 커밋·복사본까지 비공개로 만들지는 않습니다.\n\n## 이후 업데이트\n\nNode.js와 esbuild@0.25.10을 사용합니다. 비밀번호를 환경 변수 IMMUNOTE_PASSWORD로 제공한 뒤 access/build.mjs의 unpack 명령으로 별도 작업 폴더에 복원합니다. 강의 자료를 반영하고 pack 명령으로 새 배포 폴더를 만듭니다. IMMUNOTE_ESBUILD에는 필요하면 esbuild/lib/main.js의 절대 경로를 지정합니다.\n\n    node immunote/access/build.mjs unpack --site immunote --out /workspace/immunote-work\n    node immunote/access/build.mjs pack --source /workspace/immunote-work --out /workspace/immunote-publish\n\n암호화한 배포 폴더 전체로 immunote/를 교체합니다. 원본 문제 모듈·그림·복원한 편집 파일을 함께 공개하지 않습니다. 루트의 기존 미생물학 사이트는 유지합니다. 원래 편집 안내 CHAT_UPDATES.md는 암호화한 원본에 포함됩니다.\n\nGitHub Pages 반영 후에는 해당 커밋 SHA의 build·report-build-status·deploy가 모두 성공했는지 확인합니다. 파일 업로드만으로 게시 완료로 판단하지 않습니다. 자동 배포가 시작되지 않으면 연결된 GitHub 계정의 게시 작업으로 새 배포를 실행하고 동일한 암호화 결과가 배포되었는지 확인합니다.\n');
  const report = { sourceFiles: sourceFiles.length, archivedTextFiles: Object.keys(sourceArchive).length, encryptedImagePacks: Object.keys(images).length, bundleBytes: bundle.length, build: config.build };
  await writeFile(join(dirname(out), 'immunote-build-report.json'), JSON.stringify(report, null, 2) + '\n');
  key.fill(0);
  console.log(JSON.stringify(report));
}
async function unpack(site, out) {
  ensure(site && out && site !== out && !out.startsWith(site + '/'), 'Choose a separate restore directory');
  await emptyOutput(out);
  const config = JSON.parse(await readFile(join(site, 'access/config.json'), 'utf8'));
  ensure(config.version === 1 && config.kdf === 'PBKDF2-SHA256' && config.iterations >= 100000 && config.iterations <= 2000000, 'Unsupported encryption configuration');
  const key = pbkdf2Sync(password, Buffer.from(config.salt, 'base64'), config.iterations, 32, 'sha256');
  const manifest = JSON.parse(await open(site, key, config.manifest, 'manifest'));
  const archive = JSON.parse(await open(site, key, manifest.source, 'source'));
  ensure(manifest.version === 1, 'Unsupported encrypted source');
  let count = 0;
  for (const [path, text] of Object.entries(archive)) { ensure(typeof text === 'string', 'Invalid source text'); await put(out, path, text); count++; }
  for (const [name, path] of Object.entries(manifest.images)) {
    ensure(/^(?:scan-packs|question-image-packs)\/part-\d+\.js$/.test(name), 'Invalid image source path');
    await put(out, 'data/' + name, await open(site, key, path, 'image:' + name)); count++;
  }
  for (const path of manifest.publicFiles) {
    if (Object.hasOwn(archive, path)) continue;
    ensure(/^src\/[A-Za-z0-9_.-]+\.woff2$/.test(path), 'Unexpected binary asset');
    await put(out, path, await readFile(join(site, path))); count++;
  }
  key.fill(0);
  console.log(JSON.stringify({ restoredFiles: count }));
}
try {
  ensure(password, 'Set IMMUNOTE_PASSWORD in the environment; do not put it in source files');
  if (mode === 'pack') await pack(options.source, options.out);
  else if (mode === 'unpack') await unpack(options.site, options.out);
  else throw new Error('Use pack --source DIR --out DIR or unpack --site DIR --out DIR');
} catch (error) {
  console.error('Immunote password build: ' + error.message);
  process.exitCode = 1;
}
