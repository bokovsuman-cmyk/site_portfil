const crypto = require('crypto'), db = require('./db');

if (process.argv[2] === 'revoke') {
  db.prepare('DELETE FROM sessions').run();
  db.prepare('DELETE FROM tokens').run();
  console.log('Все входы админа закрыты.');
  process.exit();
}

const token = crypto.randomBytes(32).toString('hex');
db.prepare('INSERT INTO tokens VALUES(?,?)').run(db.sha(token), Date.now() + 10 * 60 * 1000);
const base = (process.env.SITE_URL || 'http://localhost:' + (process.env.PORT || 3000)).replace(/\/$/, '');
console.log(`\nСсылка для входа в админку (10 минут, одноразовая):\n\n  ${base}/admin/login?token=${token}\n`);
