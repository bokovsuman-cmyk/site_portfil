const express = require('express'), multer = require('multer'), IS = require('image-size');
const sizeOf = typeof IS === 'function' ? IS : IS.imageSize; // работает и с image-size 1.x, и с 2.x и новее
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const db = require('./db');

const PORT = process.env.PORT || 3000;
const SECURE = (process.env.SITE_URL || '').startsWith('https');
const SESSION_MS = 12 * 3600 * 1000;
const UP = path.join(db.DATA, 'uploads');
const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif': '.avif' };

db.prepare('DELETE FROM sessions WHERE exp<?').run(Date.now());
db.prepare('DELETE FROM tokens WHERE exp<?').run(Date.now());

/* ---------- доступ админа ---------- */
const sid = req => (/(?:^|; )sid=([a-f0-9]{64})/.exec(req.headers.cookie || '') || [])[1];
const authed = req => { const s = sid(req); return !!s && !!db.prepare('SELECT 1 FROM sessions WHERE id=? AND exp>?').get(db.sha(s), Date.now()); };
const guard = (req, res, next) => authed(req) ? next() : res.sendStatus(404);

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }); next(); });
app.use(express.json({ limit: '100kb' }));

// Вход только по одноразовой ссылке, которую создаёт команда `npm run admin` на сервере
app.get('/admin/login', (req, res, next) => {
  const r = db.prepare('DELETE FROM tokens WHERE hash=? AND exp>?').run(db.sha(String(req.query.token || '')), Date.now());
  if (!r.changes) return next(); // для чужих — обычная 404
  const id = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions VALUES(?,?)').run(db.sha(id), Date.now() + SESSION_MS);
  res.set('Set-Cookie', `sid=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${SECURE ? '; Secure' : ''}`);
  res.redirect('/admin');
});
app.get('/admin', (req, res, next) => authed(req) ? res.sendFile(path.join(__dirname, 'views', 'admin.html')) : next());
app.post('/admin/logout', guard, (req, res) => {
  db.prepare('DELETE FROM sessions WHERE id=?').run(db.sha(sid(req)));
  res.set('Set-Cookie', 'sid=; Path=/; Max-Age=0').json({ ok: 1 });
});

/* ---------- публичное API ---------- */
const settings = () => {
  const s = Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(r => [r.key, r.value]));
  for (const k in SPEC) if (Array.isArray(SPEC[k]) && typeof SPEC[k][0] === 'number') s[k] = +s[k];
  return s;
};
const photo = r => ({ id: r.id, src: '/uploads/' + r.file, ar: r.w / r.h, w: r.w, h: r.h, title: r.title, visible: !!r.visible, album: r.album_id });

app.get('/api/site', (req, res) => {
  res.set('Cache-Control', 'no-store').json({
    settings: settings(),
    albums: db.prepare('SELECT id,name FROM albums ORDER BY id').all(),
    photos: db.prepare('SELECT * FROM photos WHERE visible=1 ORDER BY pos,id').all().map(photo)
  });
});

/* ---------- API админа ---------- */
const upload = multer({
  storage: multer.diskStorage({ destination: UP, filename: (q, f, cb) => cb(null, crypto.randomBytes(12).toString('hex') + EXT[f.mimetype]) }),
  fileFilter: (q, f, cb) => cb(null, !!EXT[f.mimetype]),
  limits: { fileSize: 30 * 1024 * 1024 }
});

app.get('/api/admin/photos', guard, (req, res) => {
  res.set('Cache-Control', 'no-store').json(db.prepare('SELECT * FROM photos ORDER BY pos,id').all().map(photo));
});

app.post('/api/admin/photos', guard, upload.array('files', 50), (req, res) => {
  const ins = db.prepare('INSERT INTO photos(file,w,h,pos,created,album_id) VALUES(?,?,?,(SELECT COALESCE(MIN(pos),0)-1 FROM photos),?,?)');
  const alb = +(req.body && req.body.album) || null;
  let added = 0;
  for (const f of [...(req.files || [])].reverse()) {
    try {
      let { width: w, height: h, orientation: o } = sizeOf(fs.readFileSync(f.path));
      if (o >= 5) [w, h] = [h, w]; // фото с поворотом в EXIF
      ins.run(f.filename, w, h, Date.now(), alb); added++;
    } catch { fs.unlink(f.path, () => {}); }
  }
  res.json({ added });
});

app.patch('/api/admin/photos/:id', guard, (req, res) => {
  const { title, visible } = req.body || {};
  if (typeof title === 'string') db.prepare('UPDATE photos SET title=? WHERE id=?').run(title.slice(0, 200), req.params.id);
  if (typeof visible === 'boolean') db.prepare('UPDATE photos SET visible=? WHERE id=?').run(+visible, req.params.id);
  res.json({ ok: 1 });
});

app.delete('/api/admin/photos/:id', guard, (req, res) => {
  const r = db.prepare('SELECT file FROM photos WHERE id=?').get(req.params.id);
  if (r) { db.prepare('DELETE FROM photos WHERE id=?').run(req.params.id); fs.unlink(path.join(UP, r.file), () => {}); }
  res.json({ ok: 1 });
});

app.post('/api/admin/order', guard, (req, res) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger);
  const ps = db.prepare(`SELECT pos FROM photos WHERE id IN (${ids.map(() => '?').join()}) ORDER BY pos`).all(...ids).map(r => r.pos);
  const u = db.prepare('UPDATE photos SET pos=? WHERE id=?');
  db.transaction(() => ids.forEach((id, i) => u.run(ps[i] ?? i, id)))();
  res.json({ ok: 1 });
});

const COLOR = /^#[0-9a-f]{6}$/i;
const SPEC = { name: 's', subtitle: 's', footer: 's', bg: 'c', bg2: 'c', fg: 'c', bgOn: 'b', bg2On: 'b', fgOn: 'b',
  theme: ['auto', 'light', 'dark'], rowHeight: [120, 600], gap: [0, 32], angle: [0, 360], grain: [0, 100], grainSize: [50, 300],
  vig: [-100, 100], vigSize: [0, 100], bright: [50, 150], contrast: [50, 150], sat: [0, 200], gray: [0, 100] };
const clean = (sp, v) => {
  if (sp === 's') return typeof v === 'string' ? v.slice(0, 200) : null;
  if (sp === 'c') return COLOR.test(v) ? v : null;
  if (sp === 'b') return (v === true || v === 1 || v === '1') ? '1' : '0';
  if (typeof sp[0] === 'string') return sp.includes(v) ? v : null;
  const n = Math.round(+v); return Number.isFinite(n) ? String(Math.min(sp[1], Math.max(sp[0], n))) : null;
};
app.put('/api/admin/settings', guard, (req, res) => {
  const b = req.body || {}, put = db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)');
  for (const k in SPEC) if (k in b) { const v = clean(SPEC[k], b[k]); if (v !== null) put.run(k, v); }
  res.json({ ok: 1 });
});

/* ---------- вкладки (альбомы) ---------- */
const albumName = req => String((req.body || {}).name || '').trim().slice(0, 60);
app.post('/api/admin/albums', guard, (req, res) => {
  const name = albumName(req); if (!name) return res.sendStatus(400);
  res.json({ id: db.prepare('INSERT INTO albums(name) VALUES(?)').run(name).lastInsertRowid });
});
app.patch('/api/admin/albums/:id', guard, (req, res) => {
  const name = albumName(req); if (name) db.prepare('UPDATE albums SET name=? WHERE id=?').run(name, req.params.id);
  res.json({ ok: 1 });
});
app.delete('/api/admin/albums/:id', guard, (req, res) => {
  db.prepare('UPDATE photos SET album_id=NULL WHERE album_id=?').run(req.params.id);
  db.prepare('DELETE FROM albums WHERE id=?').run(req.params.id);
  res.json({ ok: 1 });
});

/* ---------- массовые действия с фото ---------- */
app.post('/api/admin/bulk', guard, (req, res) => {
  const { action, album } = req.body || {};
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(Number.isInteger);
  if (!ids.length) return res.json({ ok: 1 });
  const q = ids.map(() => '?').join();
  if (action === 'delete') {
    const rows = db.prepare(`SELECT file FROM photos WHERE id IN (${q})`).all(...ids);
    db.prepare(`DELETE FROM photos WHERE id IN (${q})`).run(...ids);
    rows.forEach(r => fs.unlink(path.join(UP, r.file), () => {}));
  } else if (action === 'move') {
    db.prepare(`UPDATE photos SET album_id=? WHERE id IN (${q})`).run(album ? +album : null, ...ids);
  } else if (action === 'hide' || action === 'show') {
    db.prepare(`UPDATE photos SET visible=? WHERE id IN (${q})`).run(+(action === 'show'), ...ids);
  }
  res.json({ ok: 1 });
});

/* ---------- файлы ---------- */
app.use('/uploads', express.static(UP, { maxAge: '30d', immutable: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.listen(PORT, () => console.log(`Сайт запущен: http://localhost:${PORT}`));
