import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import readline from 'readline';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(PROJECT_ROOT, 'assets');
const TEMPLATES_DIR = path.join(PROJECT_ROOT, 'templates');
const STARTER_SCENES = path.join(TEMPLATES_DIR, 'scenes.starter.json');
const SCENES_JSON = path.join(PROJECT_ROOT, 'scenes.json');
const SCENES_JS = path.join(PROJECT_ROOT, 'scenes.js');
const INDEX_HTML = path.join(PROJECT_ROOT, 'index.html');

const MEDIA_EXTS = new Set([
  'mp4', 'webm', 'mov', 'mkv',
  'jpg', 'jpeg', 'png', 'webp',
  'wav', 'mp3', 'm4a', 'aac', 'ogg', 'flac',
]);

const DELETABLE_TARGETS = [
  'output.mp4',
  'output_hq.mp4',
  'renders',
  'preview_snapshots',
  '.hyperframes',
  '.thumbnails',
  '.waveform-cache',
];

const PROTECTED_SUBDIRS = new Set(['sfx', 'voices']);

const report = {
  moved: 0,
  deleted: 0,
  restored: 0,
  skipped: 0,
  findings: [],
};

function log(...args) {
  console.log(...args);
}

function nowTag() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function askConfirm(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(`${question} (y/N): `, (ans) => {
      rl.close();
      resolve(ans.trim().toLowerCase() === 'y' || ans.trim().toLowerCase() === 'yes');
    });
  });
}

function isWithinRoot(target) {
  const resolved = path.resolve(target);
  return resolved === PROJECT_ROOT || resolved.startsWith(PROJECT_ROOT + path.sep);
}

function moveToQuarantine(srcPath, quarantineBase, subfolder) {
  const destDir = path.join(quarantineBase, subfolder);
  ensureDir(destDir);
  const destPath = path.join(destDir, path.basename(srcPath));
  let finalDest = destPath;
  if (fs.existsSync(finalDest)) {
    finalDest = path.join(destDir, `${nowTag()}_${path.basename(srcPath)}`);
  }
  fs.renameSync(srcPath, finalDest);
  report.moved += 1;
  return finalDest;
}

function deletePath(target) {
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
    report.deleted += 1;
  } else {
    report.skipped += 1;
  }
}

function parseArgs(argv) {
  const opts = { apply: false, yes: false, quarantineDir: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opts.apply = true;
    else if (a === '--yes') opts.yes = true;
    else if (a === '--quarantine-dir' && argv[i + 1]) {
      opts.quarantineDir = argv[++i];
    }
  }
  return opts;
}
function buildPlan() {
  const plan = { delete: [], move: [], restore: [], findings: [] };

  for (const name of DELETABLE_TARGETS) {
    const target = path.join(PROJECT_ROOT, name);
    if (!isWithinRoot(target)) continue;
    if (fs.existsSync(target)) {
      plan.delete.push({ type: 'output-cache', path: target, display: name });
    } else {
      plan.delete.push({ type: 'output-cache', path: target, display: name, absent: true });
    }
  }

  if (fs.existsSync(ASSETS_DIR)) {
    const entries = fs.readdirSync(ASSETS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(ASSETS_DIR, entry.name);
      try {
        const stat = fs.lstatSync(full);
        if (stat.isSymbolicLink()) {
          plan.findings.push({ path: full, reason: 'symlink (tidak diikuti, dilewati)' });
          report.skipped += 1;
          continue;
        }
        if (stat.isDirectory()) {
          if (PROTECTED_SUBDIRS.has(entry.name)) {
            continue;
          }
          plan.findings.push({ path: full, reason: 'subfolder assets (tidak dibersihkan secara otomatis)' });
          report.skipped += 1;
          continue;
        }
        const ext = path.extname(entry.name).toLowerCase().replace(/^\./, '');
        if (MEDIA_EXTS.has(ext)) {
          plan.move.push({
            type: 'project-asset',
            src: full,
            destSubfolder: 'assets',
            display: `assets/${entry.name}`,
          });
        } else {
          plan.findings.push({ path: full, reason: 'ekstensi tidak dikenal (tidak dihapus)' });
          report.skipped += 1;
        }
      } catch (err) {
        plan.findings.push({ path: full, reason: `tidak dapat dibaca: ${err.message}` });
        report.skipped += 1;
      }
    }
  }

  for (const cfg of [SCENES_JSON, SCENES_JS]) {
    if (fs.existsSync(cfg)) {
      plan.move.push({
        type: 'project-config',
        src: cfg,
        destSubfolder: 'config',
        display: path.relative(PROJECT_ROOT, cfg),
      });
    }
  }
  plan.restore.push({ type: 'scenes-json', path: SCENES_JSON, display: 'scenes.json' });
  plan.restore.push({ type: 'scenes-js', path: SCENES_JS, display: 'scenes.js' });
  plan.restore.push({ type: 'index-html', path: INDEX_HTML, display: 'index.html (audio-wrapper & default-scenes-data)' });

  return plan;
}

function printPlan(plan) {
  log('\n==================================================================');
  log('Rencana clean:project (DRY-RUN - belum mengubah berkas apa pun)');
  log('==================================================================\n');

  let total = 0;

  log('Akan DIPINDAHKAN ke karantina (aset & konfigurasi proyek lama):');
  if (plan.move.length === 0) log('  (tidak ada)');
  for (const item of plan.move) {
    log(`  [pindah] ${item.display}`);
    total += 1;
  }

  log('\nAkan DIHAPUS (output & cache yang dapat dibuat ulang):');
  for (const item of plan.delete) {
    if (item.absent) {
      log(`  [lewat - tidak ada] ${item.display}`);
    } else {
      log(`  [hapus] ${item.display}`);
      total += 1;
    }
  }

  log('\nAkan DIPULIHKAN ke kondisi starter template:');
  for (const item of plan.restore) {
    log(`  [kembalikan] ${item.display}`);
    total += 1;
  }

  if (plan.findings.length > 0) {
    log('\nTemuan (dilaporkan, tidak diproses):');
    for (const f of plan.findings) {
      log(`  [temuan] ${path.relative(PROJECT_ROOT, f.path)} -> ${f.reason}`);
    }
  }

  log(`\nTotal item dalam rencana: ${total}`);
  log('Ketik `npm run clean:project -- --apply` untuk menjalankan pembersihan.');
  log('------------------------------------------------------------------\n');
}

function readStarterScenes() {
  if (!fs.existsSync(STARTER_SCENES)) {
    throw new Error(`Baseline starter tidak ditemukan: ${STARTER_SCENES}`);
  }
  const raw = fs.readFileSync(STARTER_SCENES, 'utf8');
  JSON.parse(raw);
  return raw;
}

function restoreScenesJson(starterRaw) {
  fs.writeFileSync(SCENES_JSON, starterRaw.trimEnd() + '\n', 'utf8');
  report.restored += 1;
}

function restoreScenesJs(starterRaw) {
  fs.writeFileSync(SCENES_JS, `window.SCENES_DATA = ${starterRaw.trimEnd()};\n`, 'utf8');
  report.restored += 1;
}

function restoreIndexHtml(quarantineBase) {
  if (!fs.existsSync(INDEX_HTML)) {
    report.skipped += 1;
    return;
  }
  // Baca konten asli terlebih dahulu sebelum file dipindahkan ke karantina.
  let cleaned = fs.readFileSync(INDEX_HTML, 'utf8');

  // Cadangkan versi asli ke karantina.
  moveToQuarantine(INDEX_HTML, quarantineBase, 'config');

  const audioWrapperRegex = /(<div\b[^>]*\bid="audio-wrapper"[^>]*>)([\s\S]*?)(<\/div>)/i;
  if (audioWrapperRegex.test(cleaned)) {
    cleaned = cleaned.replace(audioWrapperRegex, '$1\n  <!-- Audio elemen (di-stamp oleh sync.js) -->\n</div>');
  }

  const defaultDataRegex = /(<script\b[^>]*\bid="default-scenes-data"[^>]*>)([\s\S]*?)(<\/script>)/i;
  if (defaultDataRegex.test(cleaned)) {
    cleaned = cleaned.replace(defaultDataRegex, '$1\n{\n  "project": {},\n  "scenes": []\n}\n</script>');
  }

  fs.writeFileSync(INDEX_HTML, cleaned, 'utf8');
  report.restored += 1;
}
async function run() {
  const opts = parseArgs(process.argv.slice(2));

  let quarantineBase = opts.quarantineDir;
  if (!quarantineBase) {
    quarantineBase = path.join(
      path.dirname(PROJECT_ROOT),
      `${path.basename(PROJECT_ROOT)}-quarantine-${nowTag()}`
    );
  }
  if (isWithinRoot(quarantineBase)) {
    throw new Error('Direktori karantina tidak boleh berada di dalam root project.');
  }

  const plan = buildPlan();
  printPlan(plan);

  if (!opts.apply) {
    log('Mode default: dry-run. Tidak ada berkas yang diubah, dipindahkan, atau dihapus.');
    log('Gunakan --apply untuk melaksanakan pembersihan.');
    return;
  }

  if (!opts.yes) {
    const ok = await askConfirm('Lanjutkan pembersihan? Semua item di atas akan dieksekusi');
    if (!ok) {
      log('Dibatalkan oleh pengguna. Tidak ada berkas yang diubah.');
      return;
    }
  }

  log('\n=> Menjalankan pembersihan...');
  ensureDir(quarantineBase);
  log(`   Lokasi karantina: ${quarantineBase}`);

  for (const item of plan.move) {
    if (item.type === 'project-asset') {
      moveToQuarantine(item.src, quarantineBase, 'assets');
    } else if (item.type === 'project-config') {
      moveToQuarantine(item.src, quarantineBase, 'config');
    }
    log(`   [pindah] ${item.display} -> karantina`);
  }

  for (const item of plan.delete) {
    if (item.absent) continue;
    deletePath(item.path);
    log(`   [hapus] ${item.display}`);
  }

  const starterRaw = readStarterScenes();
  restoreScenesJson(starterRaw);
  log(`   [kembalikan] scenes.json`);
  restoreScenesJs(starterRaw);
  log(`   [kembalikan] scenes.js`);
  restoreIndexHtml(quarantineBase);
  log(`   [kembalikan] index.html`);

  log('\n==================================================================');
  log('Ringkasan clean:project');
  log('==================================================================');
  log(`  Dipindahkan ke karantina : ${report.moved} item`);
  log(`  Dihapus                  : ${report.deleted} item`);
  log(`  Dikembalikan ke starter  : ${report.restored} item`);
  log(`  Dilewati / tidak ada     : ${report.skipped} item`);
  log(`  Lokasi karantina         : ${quarantineBase}`);
  log('------------------------------------------------------------------');
  log('Catatan: Tidak ada operasi Git (commit/add/reset/push) yang dijalankan.');
  log('         Jika ada berkas yang sebelumnya dilacak Git lalu dipindahkan,');
  log('         tinjau dan commit secara manual sesuai kebijakan repositori.');
  log('         Selanjutnya isi scenes.json dengan proyek baru lalu jalankan `npm run sync`.\n');
}

run().catch((err) => {
  console.error('[clean:project] ERROR:', err.message);
  process.exit(1);
});
