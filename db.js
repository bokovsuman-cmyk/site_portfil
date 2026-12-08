const Database = require('better-sqlite3'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(path.join(DATA, 'uploads'), { recursive: true });

const db = new Database(path.join(DATA, 'site.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS photos(id INTEGER PRIMARY KEY, file TEXT NOT NULL, w INT, h INT, title TEXT DEFAULT '', visible INT DEFAULT 1, pos INT DEFAULT 0, created INT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS tokens(hash TEXT PRIMARY KEY, exp INT);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, exp INT);
CREATE TABLE IF NOT EXISTS albums(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
`);

if (!db.prepare('PRAGMA table_info(photos)').all().some(c => c.name === 'album_id')) db.exec('ALTER TABLE photos ADD COLUMN album_id INT');

const DEFAULTS = { name: 'Имя Фамилия', subtitle: 'Фотография', footer: '© 2026', rowHeight: '300', gap: '8', theme: 'auto',
  bgOn: '0', bg: '#fafaf8', bg2On: '0', bg2: '#e9e4da', angle: '160', fgOn: '0', fg: '#1a1a19',
  grain: '0', grainSize: '100', vig: '0', vigSize: '45', bright: '100', contrast: '100', sat: '100', gray: '0' };
for (const k in DEFAULTS) db.prepare('INSERT OR IGNORE INTO settings VALUES(?,?)').run(k, DEFAULTS[k]);

db.DATA = DATA;
db.sha = s => crypto.createHash('sha256').update(s).digest('hex');
module.exports = db;
