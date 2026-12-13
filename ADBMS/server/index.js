import express from 'express';
import cors from 'cors';
import mysql from 'mysql2/promise';
import crypto from 'crypto';
import 'dotenv/config';

const PORT = process.env.PORT || 3001;
const DAY = 86400000;

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'campus_ride_db',
  dateStrings: true,
  connectionLimit: 10
});

const hash = (pw, salt = crypto.randomBytes(8).toString('hex')) =>
  salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const check = (pw, stored) => {
  const [s] = String(stored || '').split(':');
  if (!s) return false;
  return hash(pw, s) === stored;
};
const q = async (sql, p = []) => (await pool.query(sql, p))[0];
const need = (ok, msg) => { if (!ok) throw new Error(msg); };
const str = (v, d = '') => {
  if (v === undefined || v === null) return d;
  const t = String(v).trim();
  return t === '' ? d : t;
};
const num = (v, d = null) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const bool = v => v === true || v === 1 || v === '1' || v === 'true';

/* ---------------------------------------------------------------- sessions */
// Stateless HMAC tokens. Secret is stable across restarts unless APP_SECRET is set.
const SECRET = process.env.APP_SECRET ||
  crypto.createHash('sha256').update(`${process.env.DB_PASSWORD || ''}|${process.env.DB_NAME || 'campus_ride_db'}|campusride`).digest('hex');
const b64 = s => Buffer.from(s).toString('base64url');
const signToken = (uid, days = 7) => {
  const body = b64(JSON.stringify({ uid, exp: Date.now() + days * DAY }));
  return body + '.' + crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
};
const readToken = t => {
  const [body, sig] = str(t).split('.');
  if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
};

const auth = async (req, res, next) => {
  try {
    const p = readToken(str(req.headers.authorization).replace(/^Bearer\s+/i, ''));
    if (!p) return res.status(401).json({ error: 'Session expired. Please log in again.' });
    const [u] = await q('SELECT student_id, full_name, email, is_admin FROM students WHERE student_id=?', [p.uid]);
    if (!u) return res.status(401).json({ error: 'Session expired. Please log in again.' });
    req.user = { id: u.student_id, name: u.full_name, email: u.email, isAdmin: !!u.is_admin };
    next();
  } catch (e) {
    res.status(500).json({ error: 'Could not verify session: ' + e.message });
  }
};
const adminOnly = (req, res, next) =>
  req.user.isAdmin ? next() : res.status(403).json({ error: 'Administrator access required.' });
// Students may only touch their own records
const selfOrAdmin = (req, res, next) =>
  req.user.isAdmin || Number(req.params.id) === req.user.id
    ? next()
    : res.status(403).json({ error: 'You can only view your own records.' });

/* ------------------------------------------------------------------ audit */
const audit = async (user, action, entity, id, detail) => {
  try {
    await q('INSERT INTO audit_log(admin_id,action,entity,entity_id,detail) VALUES(?,?,?,?,?)',
      [user ? user.id : null, action, entity, id === undefined || id === null ? null : String(id),
        detail === undefined || detail === null ? null : String(detail).slice(0, 255)]);
  } catch (e) { console.error('audit failed:', e.message); }
};

/* --------------------------------------------------------- error handling */
const h = fn => (req, res) => fn(req, res).catch(e => {
  const m = e.sqlMessage || e.message || 'Request failed';
  const map = {
    ER_DUP_ENTRY: 'That record already exists (duplicate value)',
    ER_CHECK_CONSTRAINT_VIOLATED: 'Value is outside the range allowed by a CHECK constraint',
    ER_NO_REFERENCED_ROW_2: 'Related record does not exist',
    ER_ROW_IS_REFERENCED_2: 'Cannot delete: other records still reference it',
    ER_SIGNAL_EXCEPTION: m,
    ER_TRUNCATED_WRONG_VALUE: 'A date or time value is not in the right format',
    ER_WRONG_VALUE: 'A date or time value is not in the right format'
  };
  const out = e.code === 'ER_DUP_ENTRY' && /roll_number/i.test(e.message)
    ? 'That roll number is already registered'
    : e.code === 'ER_DUP_ENTRY' && /email/i.test(e.message)
      ? 'That email is already registered'
      : e.code === 'ER_DUP_ENTRY' && /bus_no/i.test(e.message)
        ? 'That bus number already exists'
        : e.code === 'ER_DUP_ENTRY' && /license_no/i.test(e.message)
          ? 'That licence number already exists'
          : map[e.code] || m;
  res.status(400).json({ error: out });
});

const pg = req => {
  const page = Math.max(1, num(req.query.page, 1));
  const size = Math.min(200, Math.max(5, num(req.query.size, 20)));
  return { page, size, off: (page - 1) * size };
};
const pack = (rows, total, { page, size }) =>
  ({ rows, total, page, size, pages: Math.max(1, Math.ceil(total / size)) });

const app = express();
app.use(cors(), express.json());

/* ================================================================== AUTH */
// simple brute-force guard: 5 failed attempts per email per 15 minutes
const misses = new Map();
const locked = email => (misses.get(email) || []).filter(t => t > Date.now() - 15 * 60000).length >= 5;
const miss = email => {
  const a = (misses.get(email) || []).filter(t => t > Date.now() - 15 * 60000);
  a.push(Date.now()); misses.set(email, a);
};

app.post('/api/auth/register', h(async (req, res) => {
  const { name, roll, dept, year, email, phone, password } = req.body;
  need(str(name) && str(roll) && str(email) && str(password), 'Name, roll number, email and password are required');
  need(str(password).length >= 6, 'Password must be at least 6 characters');
  need(/^\S+@\S+\.\S+$/.test(str(email)), 'Please enter a valid email address');
  const y = num(year, 1);
  need(y >= 1 && y <= 6, 'Year of study must be between 1 and 6');
  const r = await q(
    'INSERT INTO students(full_name,roll_number,department,study_year,email,phone,password_hash) VALUES(?,?,?,?,?,?,?)',
    [str(name), str(roll), str(dept) || null, y, str(email), str(phone) || null, hash(str(password))]);
  const user = { id: r.insertId, name: str(name), isAdmin: false };
  await audit({ id: r.insertId }, 'register', 'student', r.insertId, `Self registration for ${str(roll)}`);
  res.json({ ...user, token: signToken(r.insertId) });
}));

app.post('/api/auth/login', h(async (req, res) => {
  const email = str(req.body.email).toLowerCase();
  need(!locked(email), 'Too many failed attempts. Try again in 15 minutes.');
  const [u] = await q('SELECT student_id, full_name, password_hash, is_admin FROM students WHERE LOWER(email)=?', [email]);
  if (!u || !check(str(req.body.password), u.password_hash)) {
    miss(email);
    throw new Error('Email or password is incorrect');
  }
  misses.delete(email);
  const user = { id: u.student_id, name: u.full_name, isAdmin: !!u.is_admin };
  if (user.isAdmin) await audit(user, 'login', 'auth', user.id, `Admin signed in from ${req.ip}`);
  res.json({ ...user, token: signToken(user.id) });
}));

/* --- dedicated administrator portal ------------------------------------- */
app.post('/api/auth/admin/register', h(async (req, res) => {
  const { name, email, phone, password } = req.body;
  need(str(name) && str(email) && str(password), 'Name, email and password are required');
  need(str(password).length >= 6, 'Password must be at least 6 characters');
  need(/^\S+@\S+\.\S+$/.test(str(email)), 'Please enter a valid email address');
  const roll = 'ADMIN-' + Date.now().toString(36).toUpperCase();
  const r = await q(
    'INSERT INTO students(full_name,roll_number,department,study_year,email,phone,password_hash,is_admin) VALUES(?,?,?,?,?,?,?,1)',
    [str(name), roll, 'Administration', 1, str(email), str(phone) || null, hash(str(password))]);
  const user = { id: r.insertId, name: str(name), isAdmin: true };
  await audit({ id: r.insertId }, 'register', 'admin', r.insertId, `Admin registration ${str(email)}`);
  res.json({ ...user, token: signToken(r.insertId) });
}));

app.post('/api/auth/admin/login', h(async (req, res) => {
  const email = str(req.body.email).toLowerCase();
  need(!locked(email), 'Too many failed attempts. Try again in 15 minutes.');
  const [u] = await q('SELECT student_id, full_name, password_hash, is_admin FROM students WHERE LOWER(email)=?', [email]);
  if (!u || !check(str(req.body.password), u.password_hash)) {
    miss(email);
    throw new Error('Email or password is incorrect');
  }
  if (!u.is_admin) throw new Error('This account does not have administrator access.');
  misses.delete(email);
  const user = { id: u.student_id, name: u.full_name, isAdmin: true };
  await audit(user, 'login', 'auth', user.id, `Admin signed in from ${req.ip}`);
  res.json({ ...user, token: signToken(user.id) });
}));

app.get('/api/me', auth, h(async (req, res) => res.json(req.user)));

/* ============================================== PUBLIC / STUDENT ROUTES */
app.get('/api/buses', h(async (_req, res) => res.json(await q(
  `SELECT b.bus_id, b.bus_no, b.capacity, b.state, d.full_name AS driver,
          CONCAT(r.origin,' to ',r.destination) AS route, fn_bus_occupancy(b.bus_id) AS occupancy
   FROM buses b LEFT JOIN drivers d ON d.driver_id=b.driver_id LEFT JOIN routes r ON r.route_id=b.route_id
   ORDER BY b.bus_no`))));

app.get('/api/schedules', h(async (_req, res) => res.json(await q(
  `SELECT s.schedule_id, b.bus_no, s.leg, TIME_FORMAT(s.departs,'%H:%i') AS departs, TIME_FORMAT(s.arrives,'%H:%i') AS arrives
   FROM schedules s JOIN buses b ON b.bus_id=s.bus_id ORDER BY s.departs`))));

// Registration status + today's boarding (one bus per student per day)
app.get('/api/students/:id/registration', auth, selfOrAdmin, h(async (req, res) => {
  const [r] = await q('SELECT status, registered_on FROM registrations WHERE student_id=?', [req.params.id]);
  const [t] = await q(
    `SELECT x.boarding_id, x.bus_id, x.boarded_at, b.bus_no,
            (SELECT TIME_FORMAT(s.departs,'%H:%i') FROM schedules s WHERE s.bus_id=b.bus_id
             ORDER BY ABS(TIME_TO_SEC(s.departs)-TIME_TO_SEC(TIME(x.boarded_at))) ASC LIMIT 1) AS departs,
            (SELECT TIME_FORMAT(s.arrives,'%H:%i') FROM schedules s WHERE s.bus_id=b.bus_id
             ORDER BY ABS(TIME_TO_SEC(s.departs)-TIME_TO_SEC(TIME(x.boarded_at))) ASC LIMIT 1) AS arrives
     FROM boardings x JOIN buses b ON b.bus_id=x.bus_id
     WHERE x.student_id=? AND DATE(x.boarded_at)=CURDATE()
     ORDER BY x.boarded_at DESC LIMIT 1`, [req.params.id]);
  res.json({ ...(r || { status: 'None' }), today: t || null });
}));

app.post('/api/registrations', auth, h(async (req, res) => {
  const studentId = num(req.body.studentId);
  need(req.user.isAdmin || studentId === req.user.id, 'You can only buy a pass for yourself.');
  const [rows] = await pool.query('CALL sp_register_student(?,?)', [studentId, req.body.amount]);
  await audit(req.user, 'register_pass', 'registration', studentId, `Amount ${num(req.body.amount, 0)}`);
  res.json(rows[0]);
}));

app.get('/api/students/:id/boardings', auth, selfOrAdmin, h(async (req, res) => res.json(await q(
  `SELECT x.boarded_at, b.bus_no FROM boardings x JOIN buses b ON b.bus_id=x.bus_id
   WHERE x.student_id=? ORDER BY x.boarded_at DESC LIMIT 20`, [req.params.id]))));

// Board a bus — the database trigger enforces pass, capacity and one-bus-per-day
app.post('/api/boardings', auth, h(async (req, res) => {
  const studentId = num(req.body.studentId);
  const busId = num(req.body.busId);
  need(req.user.isAdmin || studentId === req.user.id, 'You can only record your own boarding.');
  need(busId, 'Choose a bus');
  const [today] = await q(
    `SELECT b.bus_no FROM boardings x JOIN buses b ON b.bus_id=x.bus_id
     WHERE x.student_id=? AND DATE(x.boarded_at)=CURDATE() LIMIT 1`, [studentId]);
  if (today) throw new Error(`You have already boarded bus ${today.bus_no} today. One bus per student per day.`);
  await q('INSERT INTO boardings(student_id,bus_id) VALUES(?,?)', [studentId, busId]);
  await audit(req.user, 'board', 'boarding', busId, `Student ${studentId}`);
  res.json({ ok: true });
}));

/* ======================================================== ADMIN API ==== */
const admin = express.Router();
admin.use(auth, adminOnly);

/* --- overview / insights ------------------------------------------------ */
admin.get('/overview', h(async (_req, res) => {
  const [stats] = await q(
    `SELECT (SELECT COUNT(*) FROM students WHERE is_admin=0) AS students,
            (SELECT COUNT(*) FROM students WHERE is_admin=1) AS admins,
            (SELECT COUNT(*) FROM v_registered_students) AS registered,
            (SELECT COUNT(*) FROM registrations WHERE status='Pending') AS pending,
            (SELECT IFNULL(SUM(amount),0) FROM payments) AS revenue,
            (SELECT IFNULL(SUM(amount),0) FROM payments WHERE DATE(paid_on)=CURDATE()) AS revenue_today,
            (SELECT COUNT(*) FROM boardings WHERE DATE(boarded_at)=CURDATE()) AS boardings_today,
            (SELECT COUNT(*) FROM boardings) AS boardings_total,
            (SELECT COUNT(*) FROM buses) AS buses,
            (SELECT COUNT(*) FROM buses WHERE state IN ('Started','Travelling')) AS buses_running,
            (SELECT COUNT(*) FROM drivers) AS drivers,
            (SELECT COUNT(*) FROM routes) AS routes`);

  const revenueByMonth = await q(
    `SELECT DATE_FORMAT(paid_on,'%Y-%m') AS month, DATE_FORMAT(paid_on,'%b %Y') AS label, SUM(amount) AS total
     FROM payments WHERE paid_on >= DATE_SUB(CURDATE(), INTERVAL 6 MONTH)
     GROUP BY month, label ORDER BY month`);

  const boardingsByBus = await q(
    `SELECT b.bus_no AS label, COUNT(*) AS value, b.capacity
     FROM boardings x JOIN buses b ON b.bus_id=x.bus_id
     GROUP BY b.bus_no, b.capacity ORDER BY value DESC LIMIT 8`);

  const todayByBus = await q(
    `SELECT b.bus_no AS label, COUNT(*) AS value, b.capacity
     FROM boardings x JOIN buses b ON b.bus_id=x.bus_id
     WHERE DATE(x.boarded_at)=CURDATE()
     GROUP BY b.bus_no, b.capacity ORDER BY value DESC`);

  const departments = await q(
    `SELECT IFNULL(NULLIF(department,''),'Unassigned') AS label, COUNT(*) AS value
     FROM students WHERE is_admin=0 GROUP BY label ORDER BY value DESC LIMIT 8`);

  const recent = await q(
    `SELECT x.boarded_at, s.full_name, s.roll_number, b.bus_no, b.state
     FROM boardings x JOIN students s ON s.student_id=x.student_id JOIN buses b ON b.bus_id=x.bus_id
     ORDER BY x.boarded_at DESC LIMIT 12`);

  const unregistered = await q(
    `SELECT s.student_id, s.full_name, s.roll_number, department,
            (SELECT COUNT(*) FROM boardings b WHERE b.student_id=s.student_id) AS rides
     FROM students s
     WHERE s.is_admin=0 AND s.student_id NOT IN (SELECT student_id FROM registrations WHERE status='Registered')
     ORDER BY s.full_name LIMIT 25`);

  const pending = await q(
    `SELECT r.registration_id, r.registered_on, s.full_name, s.roll_number, s.email
     FROM registrations r JOIN students s ON s.student_id=r.student_id
     WHERE r.status='Pending' ORDER BY r.registered_on LIMIT 25`);

  const usage = await q(
    `SELECT b.bus_no, COUNT(*) AS trips FROM boardings x JOIN buses b ON b.bus_id=x.bus_id
     GROUP BY b.bus_no HAVING COUNT(*) >= 1 ORDER BY trips DESC`);

  const alerts = [];
  const full = await q(
    `SELECT b.bus_no, b.capacity, fn_bus_occupancy(b.bus_id) AS occ FROM buses b
     WHERE fn_bus_occupancy(b.bus_id) >= b.capacity`);
  full.forEach(b => alerts.push({ level: 'danger', text: `${b.bus_no} is full (${b.occ}/${b.capacity} seats today)` }));
  const noDriver = await q('SELECT bus_no FROM buses WHERE driver_id IS NULL');
  noDriver.forEach(b => alerts.push({ level: 'warn', text: `${b.bus_no} has no driver assigned` }));
  if (stats.pending > 0) alerts.push({ level: 'warn', text: `${stats.pending} pass request(s) waiting for approval` });
  if (!alerts.length) alerts.push({ level: 'ok', text: 'Everything is running normally' });

  res.json({ stats, revenueByMonth, boardingsByBus, todayByBus, departments, recent, unregistered, pending, usage, alerts });
}));

/* --- students ----------------------------------------------------------- */
const studentSelect = `
  SELECT s.student_id, s.full_name, s.roll_number, s.department, s.study_year, s.email, s.phone, s.is_admin,
         IFNULL(r.status,'None') AS pass_status, r.registered_on,
         IFNULL(p.paid,0) AS paid, IFNULL(b.rides,0) AS rides,
         IFNULL(t.today_bus,'') AS today_bus,
         IFNULL(b.last_rided,'') AS last_rided
  FROM students s
  LEFT JOIN registrations r ON r.student_id=s.student_id
  LEFT JOIN (SELECT registration_id, SUM(amount) paid FROM payments GROUP BY registration_id) p
         ON p.registration_id=r.registration_id
  LEFT JOIN (SELECT student_id, COUNT(*) rides, MAX(boarded_at) last_rided FROM boardings GROUP BY student_id) b
         ON b.student_id=s.student_id
  LEFT JOIN (SELECT x.student_id, MAX(bu.bus_no) today_bus FROM boardings x JOIN buses bu ON bu.bus_id=x.bus_id
             WHERE DATE(x.boarded_at)=CURDATE() GROUP BY x.student_id) t ON t.student_id=s.student_id`;

admin.get('/students', h(async (req, res) => {
  const { page, size, off } = pg(req);
  const s = '%' + str(req.query.search) + '%';
  const args = [];
  let where = '';
  if (str(req.query.search)) {
    where += ' WHERE s.full_name LIKE ? OR s.roll_number LIKE ? OR s.email LIKE ? OR s.phone LIKE ?';
    args.push(s, s, s, s);
  }
  const f = str(req.query.filter) || 'all';
  const add = sql => { where += (where ? ' AND ' : ' WHERE ') + sql; };
  if (f === 'admins') add('s.is_admin=1');
  if (f === 'students') add('s.is_admin=0');
  if (f === 'active') add("r.status='Registered'");
  if (f === 'nopass') add("(r.status IS NULL OR r.status<>'Registered')");
  if (f === 'boarded') add("t.today_bus<>''");
  if (f === 'pending') add("r.status='Pending'");

  const rows = await q(studentSelect + where + ' ORDER BY s.is_admin DESC, s.full_name LIMIT ' + off + ',' + size, args);
  const [{ total }] = await q(
    `SELECT COUNT(*) total FROM students s
     LEFT JOIN registrations r ON r.student_id=s.student_id
     LEFT JOIN (SELECT x.student_id, MAX(bu.bus_no) today_bus FROM boardings x JOIN buses bu ON bu.bus_id=x.bus_id
                WHERE DATE(x.boarded_at)=CURDATE() GROUP BY x.student_id) t ON t.student_id=s.student_id` + where, args);
  res.json(pack(rows, total, { page, size }));
}));

admin.post('/students', h(async (req, res) => {
  const b = req.body;
  need(str(b.full_name) && str(b.roll_number) && str(b.email), 'Name, roll number and email are required');
  need(str(b.password || '').length >= 6, 'Password must be at least 6 characters');
  need(/^\S+@\S+\.\S+$/.test(str(b.email)), 'Please enter a valid email address');
  const y = num(b.study_year, 1);
  need(y >= 1 && y <= 6, 'Year of study must be between 1 and 6');
  const r = await q(
    'INSERT INTO students(full_name,roll_number,department,study_year,email,phone,password_hash,is_admin) VALUES(?,?,?,?,?,?,?,?)',
    [str(b.full_name), str(b.roll_number), str(b.department) || null, y, str(b.email), str(b.phone) || null,
      hash(str(b.password)), bool(b.is_admin) ? 1 : 0]);
  await audit(req.user, 'create', 'student', r.insertId, `${str(b.roll_number)} ${str(b.full_name)}`);
  res.json({ id: r.insertId });
}));

admin.put('/students/:id', h(async (req, res) => {
  const id = num(req.params.id);
  const b = req.body;
  const [old] = await q('SELECT * FROM students WHERE student_id=?', [id]);
  need(old, 'Student not found');
  const y = num(b.study_year, old.study_year);
  need(y >= 1 && y <= 6, 'Year of study must be between 1 and 6');
  if (b.email) need(/^\S+@\S+\.\S+$/.test(str(b.email)), 'Please enter a valid email address');
  await q(
    `UPDATE students SET full_name=?, roll_number=?, department=?, study_year=?, email=?, phone=? WHERE student_id=?`,
    [str(b.full_name, old.full_name) || old.full_name, str(b.roll_number, old.roll_number) || old.roll_number,
      b.department !== undefined ? (str(b.department) || null) : old.department, y,
      str(b.email, old.email) || old.email, b.phone !== undefined ? (str(b.phone) || null) : old.phone, id]);
  if (str(b.password)) {
    need(str(b.password).length >= 6, 'Password must be at least 6 characters');
    await q('UPDATE students SET password_hash=? WHERE student_id=?', [hash(str(b.password)), id]);
    await audit(req.user, 'password_reset', 'student', id, old.roll_number);
  }
  await audit(req.user, 'update', 'student', id, `${old.roll_number} profile updated`);
  res.json({ ok: true });
}));

admin.put('/students/:id/role', h(async (req, res) => {
  const id = num(req.params.id);
  const makeAdmin = bool(req.body.isAdmin);
  const [old] = await q('SELECT student_id, roll_number, is_admin FROM students WHERE student_id=?', [id]);
  need(old, 'Student not found');
  if (!makeAdmin && id === req.user.id) throw new Error('You cannot remove your own admin rights.');
  if (!makeAdmin) {
    const [{ n }] = await q('SELECT COUNT(*) n FROM students WHERE is_admin=1');
    need(n > 1, 'At least one administrator must remain.');
  }
  await q('UPDATE students SET is_admin=? WHERE student_id=?', [makeAdmin ? 1 : 0, id]);
  await audit(req.user, 'role_change', 'student', id, `${old.roll_number} -> ${makeAdmin ? 'administrator' : 'student'}`);
  res.json({ ok: true, isAdmin: makeAdmin });
}));

admin.delete('/students/:id', h(async (req, res) => {
  const id = num(req.params.id);
  need(id !== req.user.id, 'You cannot delete your own account.');
  const [old] = await q('SELECT student_id, full_name, roll_number, is_admin FROM students WHERE student_id=?', [id]);
  need(old, 'Student not found');
  if (old.is_admin) {
    const [{ n }] = await q('SELECT COUNT(*) n FROM students WHERE is_admin=1');
    need(n > 1, 'The last administrator cannot be deleted.');
  }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM boardings WHERE student_id=?', [id]);
    await conn.query('DELETE FROM registrations WHERE student_id=?', [id]);
    await conn.query('DELETE FROM students WHERE student_id=?', [id]);
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally { conn.release(); }
  await audit(req.user, 'delete', 'student', id, `${old.roll_number} ${old.full_name}`);
  res.json({ ok: true });
}));

/* --- buses -------------------------------------------------------------- */
const busSelect = `
  SELECT b.bus_id, b.bus_no, b.capacity, b.state, b.updated_at,
         b.driver_id, b.route_id, d.full_name AS driver, d.phone AS driver_phone,
         CONCAT(r.origin,' to ',r.destination) AS route,
         fn_bus_occupancy(b.bus_id) AS occupancy,
         (SELECT COUNT(*) FROM schedules s WHERE s.bus_id=b.bus_id) AS legs
  FROM buses b LEFT JOIN drivers d ON d.driver_id=b.driver_id LEFT JOIN routes r ON r.route_id=b.route_id`;

admin.get('/buses', h(async (req, res) => res.json(await q(busSelect + ' ORDER BY b.bus_no'))));

admin.post('/buses', h(async (req, res) => {
  const b = req.body;
  need(str(b.bus_no), 'Bus number is required');
  const cap = num(b.capacity);
  need(cap > 0, 'Capacity must be greater than 0');
  const r = await q('INSERT INTO buses(bus_no,capacity,driver_id,route_id,state) VALUES(?,?,?,?,?)',
    [str(b.bus_no), cap, num(b.driver_id) || null, num(b.route_id) || null, str(b.state) || 'Ready']);
  await audit(req.user, 'create', 'bus', r.insertId, `${str(b.bus_no)} capacity ${cap}`);
  res.json({ id: r.insertId });
}));

admin.put('/buses/:id', h(async (req, res) => {
  const id = num(req.params.id);
  const b = req.body;
  const [old] = await q('SELECT * FROM buses WHERE bus_id=?', [id]);
  need(old, 'Bus not found');
  const cap = num(b.capacity, old.capacity);
  need(cap > 0, 'Capacity must be greater than 0');
  await q('UPDATE buses SET bus_no=?, capacity=?, driver_id=?, route_id=?, state=? WHERE bus_id=?',
    [str(b.bus_no, old.bus_no) || old.bus_no, cap, num(b.driver_id) || null, num(b.route_id) || null,
      str(b.state, old.state) || old.state, id]);
  await audit(req.user, 'update', 'bus', id, str(b.bus_no, old.bus_no));
  res.json({ ok: true });
}));

admin.put('/buses/:id/status', h(async (req, res) => {
  const id = num(req.params.id);
  const state = str(req.body.state);
  const ok = ['Ready', 'Started', 'Travelling', 'Returning'];
  need(ok.includes(state), 'State must be one of ' + ok.join(', '));
  const [old] = await q('SELECT bus_no, state FROM buses WHERE bus_id=?', [id]);
  need(old, 'Bus not found');
  await q('UPDATE buses SET state=? WHERE bus_id=?', [state, id]);
  await audit(req.user, 'status_change', 'bus', id, `${old.bus_no}: ${old.state} -> ${state}`);
  res.json({ ok: true });
}));

admin.delete('/buses/:id', h(async (req, res) => {
  const id = num(req.params.id);
  const [old] = await q('SELECT bus_no FROM buses WHERE bus_id=?', [id]);
  need(old, 'Bus not found');
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM schedules WHERE bus_id=?', [id]);
    await conn.query('DELETE FROM boardings WHERE bus_id=?', [id]);
    await conn.query('DELETE FROM buses WHERE bus_id=?', [id]);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  await audit(req.user, 'delete', 'bus', id, old.bus_no);
  res.json({ ok: true });
}));

// Cancel a scheduled bus: clears its timetable and returns it to Ready.
admin.post('/buses/:id/cancel', h(async (req, res) => {
  const id = num(req.params.id);
  const [old] = await q('SELECT bus_no FROM buses WHERE bus_id=?', [id]);
  need(old, 'Bus not found');
  const [{ legs }] = await q('SELECT COUNT(*) AS legs FROM schedules WHERE bus_id=?', [id]);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM schedules WHERE bus_id=?', [id]);
    await conn.query("UPDATE buses SET state='Ready' WHERE bus_id=?", [id]);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  await audit(req.user, 'cancel', 'bus', id, `${old.bus_no}: ${legs} scheduled leg(s) cancelled`);
  res.json({ ok: true, cancelled: legs });
}));

/* --- drivers ------------------------------------------------------------ */
admin.get('/drivers', h(async (_req, res) => res.json(await q(
  `SELECT d.*, (SELECT GROUP_CONCAT(b.bus_no) FROM buses b WHERE b.driver_id=d.driver_id) AS buses
   FROM drivers d ORDER BY d.full_name`))));

admin.post('/drivers', h(async (req, res) => {
  const b = req.body;
  need(str(b.full_name) && str(b.license_no), 'Name and licence number are required');
  const r = await q('INSERT INTO drivers(full_name,license_no,phone) VALUES(?,?,?)',
    [str(b.full_name), str(b.license_no), str(b.phone) || null]);
  await audit(req.user, 'create', 'driver', r.insertId, str(b.full_name));
  res.json({ id: r.insertId });
}));

admin.put('/drivers/:id', h(async (req, res) => {
  const id = num(req.params.id);
  const [old] = await q('SELECT * FROM drivers WHERE driver_id=?', [id]);
  need(old, 'Driver not found');
  await q('UPDATE drivers SET full_name=?, license_no=?, phone=? WHERE driver_id=?',
    [str(req.body.full_name, old.full_name) || old.full_name,
      str(req.body.license_no, old.license_no) || old.license_no,
      req.body.phone !== undefined ? (str(req.body.phone) || null) : old.phone, id]);
  await audit(req.user, 'update', 'driver', id, str(req.body.full_name, old.full_name));
  res.json({ ok: true });
}));

admin.delete('/drivers/:id', h(async (req, res) => {
  const id = num(req.params.id);
  const [old] = await q('SELECT full_name FROM drivers WHERE driver_id=?', [id]);
  need(old, 'Driver not found');
  await q('UPDATE buses SET driver_id=NULL WHERE driver_id=?', [id]);
  await q('DELETE FROM drivers WHERE driver_id=?', [id]);
  await audit(req.user, 'delete', 'driver', id, old.full_name);
  res.json({ ok: true });
}));

/* --- routes ------------------------------------------------------------- */
admin.get('/routes', h(async (_req, res) => res.json(await q(
  `SELECT r.*, (SELECT COUNT(*) FROM buses b WHERE b.route_id=r.route_id) AS buses,
          (SELECT COUNT(*) FROM schedules s JOIN buses b ON b.bus_id=s.bus_id WHERE b.route_id=r.route_id) AS legs
   FROM routes r ORDER BY r.origin, r.destination`))));

admin.post('/routes', h(async (req, res) => {
  const b = req.body;
  const d = num(b.distance_km);
  need(str(b.origin) && str(b.destination), 'Origin and destination are required');
  need(d > 0, 'Distance must be greater than 0');
  const r = await q('INSERT INTO routes(origin,destination,distance_km) VALUES(?,?,?)',
    [str(b.origin), str(b.destination), d]);
  await audit(req.user, 'create', 'route', r.insertId, `${str(b.origin)} -> ${str(b.destination)}`);
  res.json({ id: r.insertId });
}));

admin.put('/routes/:id', h(async (req, res) => {
  const id = num(req.params.id);
  const [old] = await q('SELECT * FROM routes WHERE route_id=?', [id]);
  need(old, 'Route not found');
  const d = num(req.body.distance_km, old.distance_km);
  need(d > 0, 'Distance must be greater than 0');
  await q('UPDATE routes SET origin=?, destination=?, distance_km=? WHERE route_id=?',
    [str(req.body.origin, old.origin) || old.origin, str(req.body.destination, old.destination) || old.destination, d, id]);
  await audit(req.user, 'update', 'route', id, `${str(req.body.origin, old.origin)} -> ${str(req.body.destination, old.destination)}`);
  res.json({ ok: true });
}));

admin.delete('/routes/:id', h(async (req, res) => {
  const id = num(req.params.id);
  const [old] = await q('SELECT origin, destination FROM routes WHERE route_id=?', [id]);
  need(old, 'Route not found');
  await q('UPDATE buses SET route_id=NULL WHERE route_id=?', [id]);
  await q('DELETE FROM routes WHERE route_id=?', [id]);
  await audit(req.user, 'delete', 'route', id, `${old.origin} -> ${old.destination}`);
  res.json({ ok: true });
}));

/* --- timetable ---------------------------------------------------------- */
admin.get('/schedules', h(async (_req, res) => res.json(await q(
  `SELECT s.schedule_id, s.bus_id, b.bus_no, s.leg, s.departs, s.arrives,
          TIME_FORMAT(s.departs,'%H:%i') AS departs_hm, TIME_FORMAT(s.arrives,'%H:%i') AS arrives_hm
   FROM schedules s JOIN buses b ON b.bus_id=s.bus_id ORDER BY s.departs`))));

admin.post('/schedules', h(async (req, res) => {
  const b = req.body;
  const busId = num(b.bus_id);
  need(busId, 'Choose a bus');
  need(['Central to Airport', 'Airport to Central'].includes(str(b.leg)), 'Choose a direction');
  need(str(b.departs) && str(b.arrives), 'Departure and arrival times are required');
  const r = await q('INSERT INTO schedules(bus_id,leg,departs,arrives) VALUES(?,?,?,?)',
    [busId, str(b.leg), str(b.departs), str(b.arrives)]);
  await audit(req.user, 'create', 'schedule', r.insertId, `${str(b.leg)} at ${str(b.departs)}`);
  res.json({ id: r.insertId });
}));

admin.put('/schedules/:id', h(async (req, res) => {
  const id = num(req.params.id);
  const [old] = await q('SELECT * FROM schedules WHERE schedule_id=?', [id]);
  need(old, 'Schedule not found');
  await q('UPDATE schedules SET bus_id=?, leg=?, departs=?, arrives=? WHERE schedule_id=?',
    [num(req.body.bus_id, old.bus_id), str(req.body.leg, old.leg) || old.leg,
      str(req.body.departs, old.departs) || old.departs, str(req.body.arrives, old.arrives) || old.arrives, id]);
  await audit(req.user, 'update', 'schedule', id, `${str(req.body.leg, old.leg)} ${str(req.body.departs, old.departs)}`);
  res.json({ ok: true });
}));

admin.delete('/schedules/:id', h(async (req, res) => {
  const id = num(req.params.id);
  const [old] = await q('SELECT leg, departs FROM schedules WHERE schedule_id=?', [id]);
  need(old, 'Schedule not found');
  await q('DELETE FROM schedules WHERE schedule_id=?', [id]);
  await audit(req.user, 'delete', 'schedule', id, `${old.leg} ${old.departs}`);
  res.json({ ok: true });
}));

/* --- passes & payments -------------------------------------------------- */
admin.get('/passes', h(async (req, res) => {
  const { page, size, off } = pg(req);
  const s = '%' + str(req.query.search) + '%';
  const args = [];
  let where = '';
  if (str(req.query.search)) {
    where = ' WHERE s.full_name LIKE ? OR s.roll_number LIKE ? OR s.email LIKE ?';
    args.push(s, s, s);
  }
  const st = str(req.query.status);
  if (st) { where += (where ? ' AND ' : ' WHERE ') + 'r.status=?'; args.push(st); }

  const rows = await q(
    `SELECT r.registration_id, r.registered_on, r.status, s.student_id, s.full_name, s.roll_number, s.email, s.department,
            IFNULL(p.paid,0) AS paid, IFNULL(p.n,0) AS payments, IFNULL(x.rides,0) AS rides
     FROM registrations r
     JOIN students s ON s.student_id=r.student_id
     LEFT JOIN (SELECT registration_id, SUM(amount) paid, COUNT(*) n FROM payments GROUP BY registration_id) p
            ON p.registration_id=r.registration_id
     LEFT JOIN (SELECT student_id, COUNT(*) rides FROM boardings GROUP BY student_id) x ON x.student_id=s.student_id
     ${where} ORDER BY FIELD(r.status,'Pending','Registered','Cancelled'), r.registered_on DESC
     LIMIT ${off},${size}`, args);
  const [{ total }] = await q(
    `SELECT COUNT(*) total FROM registrations r JOIN students s ON s.student_id=r.student_id ${where}`, args);
  const [money] = await q(
    `SELECT IFNULL(SUM(p.amount),0) AS total,
            IFNULL(SUM(CASE WHEN DATE(p.paid_on)=CURDATE() THEN p.amount ELSE 0 END),0) AS today
     FROM payments p
     JOIN registrations r ON r.registration_id=p.registration_id
     JOIN students s ON s.student_id=r.student_id ${where}`, args);
  res.json({ ...pack(rows, total, { page, size }), money });
}));

admin.put('/passes/:id/status', h(async (req, res) => {
  const id = num(req.params.id);
  const status = str(req.body.status);
  need(['Pending', 'Registered', 'Cancelled'].includes(status), 'Unknown status');
  const [old] = await q(
    `SELECT r.status, s.roll_number, s.full_name FROM registrations r JOIN students s ON s.student_id=r.student_id
     WHERE r.registration_id=?`, [id]);
  need(old, 'Registration not found');
  await q('UPDATE registrations SET status=? WHERE registration_id=?', [status, id]);
  await audit(req.user, 'status_change', 'registration', id, `${old.roll_number}: ${old.status} -> ${status}`);
  res.json({ ok: true });
}));

admin.post('/passes/:id/payments', h(async (req, res) => {
  const id = num(req.params.id);
  const amount = num(req.body.amount);
  need(amount > 0, 'Amount must be greater than 0');
  const [old] = await q(
    `SELECT r.status, s.roll_number FROM registrations r JOIN students s ON s.student_id=r.student_id
     WHERE r.registration_id=?`, [id]);
  need(old, 'Registration not found');
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('INSERT INTO payments(registration_id, amount) VALUES(?,?)', [id, amount]);
    if (old.status !== 'Registered') await conn.query("UPDATE registrations SET status='Registered' WHERE registration_id=?", [id]);
    await conn.commit();
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
  await audit(req.user, 'payment', 'registration', id, `₹${amount} for ${old.roll_number}`);
  res.json({ ok: true });
}));

admin.delete('/passes/:id', h(async (req, res) => {
  const id = num(req.params.id);
  const [old] = await q(
    `SELECT s.roll_number, s.full_name FROM registrations r JOIN students s ON s.student_id=r.student_id
     WHERE r.registration_id=?`, [id]);
  need(old, 'Registration not found');
  await q('DELETE FROM registrations WHERE registration_id=?', [id]);
  await audit(req.user, 'delete', 'registration', id, `${old.roll_number} pass removed`);
  res.json({ ok: true });
}));

/* --- boarding log ------------------------------------------------------- */
admin.get('/boardings', h(async (req, res) => {
  const { page, size, off } = pg(req);
  const args = [];
  let where = '';
  if (str(req.query.date)) { where = ' WHERE DATE(x.boarded_at)=?'; args.push(str(req.query.date)); }
  if (num(req.query.bus_id)) { where += (where ? ' AND ' : ' WHERE ') + 'x.bus_id=?'; args.push(num(req.query.bus_id)); }
  const s = '%' + str(req.query.search) + '%';
  if (str(req.query.search)) {
    where += (where ? ' AND ' : ' WHERE ') + '(s.full_name LIKE ? OR s.roll_number LIKE ? OR b.bus_no LIKE ?)';
    args.push(s, s, s);
  }
  const rows = await q(
    `SELECT x.boarding_id, x.boarded_at, s.full_name, s.roll_number, s.department, b.bus_no, b.state, b.capacity
     FROM boardings x JOIN students s ON s.student_id=x.student_id JOIN buses b ON b.bus_id=x.bus_id
     ${where} ORDER BY x.boarded_at DESC LIMIT ${off},${size}`, args);
  const [{ total }] = await q(
    `SELECT COUNT(*) total FROM boardings x JOIN students s ON s.student_id=x.student_id JOIN buses b ON b.bus_id=x.bus_id ${where}`, args);
  const [today] = await q(
    `SELECT COUNT(*) n, COUNT(DISTINCT student_id) people FROM boardings WHERE DATE(boarded_at)=CURDATE()`);
  res.json({ ...pack(rows, total, { page, size }), today });
}));

admin.post('/boardings', h(async (req, res) => {
  const studentId = num(req.body.student_id);
  const busId = num(req.body.bus_id);
  need(studentId && busId, 'Choose a student and a bus');
  const [t] = await q(
    `SELECT b.bus_no FROM boardings x JOIN buses b ON b.bus_id=x.bus_id
     WHERE x.student_id=? AND DATE(x.boarded_at)=CURDATE() LIMIT 1`, [studentId]);
  if (t) throw new Error(`That student already boarded bus ${t.bus_no} today. Delete today's entry first if it is a mistake.`);
  await q('INSERT INTO boardings(student_id,bus_id) VALUES(?,?)', [studentId, busId]);
  await audit(req.user, 'create', 'boarding', studentId, `Student ${studentId} -> bus ${busId}`);
  res.json({ ok: true });
}));

admin.delete('/boardings/:id', h(async (req, res) => {
  const id = num(req.params.id);
  const [old] = await q(
    `SELECT x.boarding_id, s.roll_number, b.bus_no, x.boarded_at FROM boardings x
     JOIN students s ON s.student_id=x.student_id JOIN buses b ON b.bus_id=x.bus_id WHERE x.boarding_id=?`, [id]);
  need(old, 'Boarding record not found');
  await q('DELETE FROM boardings WHERE boarding_id=?', [id]);
  await audit(req.user, 'delete', 'boarding', id, `${old.roll_number} / ${old.bus_no} @ ${old.boarded_at}`);
  res.json({ ok: true });
}));

/* --- audit trail -------------------------------------------------------- */
admin.get('/audit', h(async (req, res) => {
  const { page, size, off } = pg(req);
  const args = [];
  let where = '';
  if (str(req.query.action)) { where = ' WHERE a.action=?'; args.push(str(req.query.action)); }
  if (str(req.query.entity)) { where += (where ? ' AND ' : ' WHERE ') + 'a.entity=?'; args.push(str(req.query.entity)); }
  const rows = await q(
    `SELECT a.*, IFNULL(s.full_name,'(deleted admin)') AS admin_name
     FROM audit_log a LEFT JOIN students s ON s.student_id=a.admin_id
     ${where} ORDER BY a.logged_at DESC, a.log_id DESC LIMIT ${off},${size}`, args);
  const [{ total }] = await q(`SELECT COUNT(*) total FROM audit_log a ${where}`, args);
  const actions = await q('SELECT action, COUNT(*) n FROM audit_log GROUP BY action ORDER BY n DESC');
  res.json({ ...pack(rows, total, { page, size }), actions });
}));

/* --- profile, password, health ----------------------------------------- */
admin.put('/profile', h(async (req, res) => {
  const { name, email, phone } = req.body;
  need(str(name), 'Name is required');
  need(/^\S+@\S+\.\S+$/.test(str(email)), 'Please enter a valid email address');
  await q('UPDATE students SET full_name=?, email=?, phone=? WHERE student_id=?',
    [str(name), str(email), str(phone) || null, req.user.id]);
  await audit(req.user, 'update', 'profile', req.user.id, `Email set to ${str(email)}`);
  res.json({ ok: true, name: str(name) });
}));

admin.put('/password', h(async (req, res) => {
  const [u] = await q('SELECT password_hash FROM students WHERE student_id=?', [req.user.id]);
  need(check(str(req.body.current), u.password_hash), 'Current password is incorrect');
  need(str(req.body.next).length >= 6, 'New password must be at least 6 characters');
  await q('UPDATE students SET password_hash=? WHERE student_id=?', [hash(str(req.body.next)), req.user.id]);
  await audit(req.user, 'password_reset', 'profile', req.user.id, 'Own password changed');
  res.json({ ok: true });
}));

admin.get('/health', h(async (_req, res) => {
  const [v] = await q('SELECT VERSION() AS version');
  const [counts] = await q(
    `SELECT (SELECT COUNT(*) FROM students) students, (SELECT COUNT(*) FROM buses) buses,
            (SELECT COUNT(*) FROM drivers) drivers, (SELECT COUNT(*) FROM routes) routes,
            (SELECT COUNT(*) FROM schedules) schedules, (SELECT COUNT(*) FROM registrations) registrations,
            (SELECT COUNT(*) FROM payments) payments, (SELECT COUNT(*) FROM boardings) boardings,
            (SELECT COUNT(*) FROM audit_log) audit`);
  let rules = { oneBusPerDay: false, trigger: false, view: false, procedure: false, function: false };
  try {
    const [idx] = await q("SHOW INDEX FROM boardings WHERE Key_name='idx_one_bus_per_day'");
    rules.oneBusPerDay = idx.length > 0;
    const [tr] = await q("SHOW TRIGGERS LIKE 'boardings'");
    rules.trigger = tr.length > 0;
    const [vw] = await q("SHOW FULL TABLES WHERE Table_type='VIEW'");
    rules.view = vw.length > 0;
    const [fn] = await q("SELECT ROUTINE_NAME FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=? AND ROUTINE_TYPE='FUNCTION'", [process.env.DB_NAME || 'campus_ride_db']);
    rules.function = fn.length > 0;
    const [pr] = await q("SELECT ROUTINE_NAME FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=? AND ROUTINE_TYPE='PROCEDURE'", [process.env.DB_NAME || 'campus_ride_db']);
    rules.procedure = pr.length > 0;
  } catch { /* rule check is informational only */ }
  res.json({
    version: v.version,
    uptime: Math.round(process.uptime()),
    node: process.version,
    counts,
    rules,
    defaultPassFee: 1500,
    busStates: ['Ready', 'Started', 'Travelling', 'Returning']
  });
}));

app.use('/api/admin', admin);

/* legacy path kept so older clients keep working */
app.put('/api/buses/:id/status', auth, adminOnly, h(async (req, res) => {
  const state = str(req.body.state);
  need(['Ready', 'Started', 'Travelling', 'Returning'].includes(state), 'Unknown state');
  await q('UPDATE buses SET state=? WHERE bus_id=?', [state, num(req.params.id)]);
  res.json({ ok: true });
}));

/* unknown API route -> JSON (never the default HTML 404) */
app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found. Restart the server if you just added a route.' }));

/* ============================================================ BOOTSTRAP */
const migrations = async () => {
  // audit trail table (also present in database/schema.sql for fresh installs)
  await q(`CREATE TABLE IF NOT EXISTS audit_log (
    log_id INT AUTO_INCREMENT PRIMARY KEY,
    admin_id INT,
    action VARCHAR(60) NOT NULL,
    entity VARCHAR(40) NOT NULL,
    entity_id VARCHAR(40),
    detail VARCHAR(255),
    logged_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_audit_when (logged_at),
    FOREIGN KEY (admin_id) REFERENCES students(student_id) ON DELETE SET NULL
  )`);

  // one bus per student per day
  try {
    await q('CREATE UNIQUE INDEX idx_one_bus_per_day ON boardings (student_id, (DATE(boarded_at)))');
    console.log('Migration: added one-bus-per-day unique key on boardings');
  } catch (e) {
    if (!/duplicate key name/i.test(e.message)) console.warn('Migration (one-bus-per-day):', e.message);
  }

  // trigger re-created so older databases pick up the newest business rules
  await q('DROP TRIGGER IF EXISTS trg_boarding_rules');
  await q(`CREATE TRIGGER trg_boarding_rules BEFORE INSERT ON boardings FOR EACH ROW
    BEGIN
      DECLARE v_today INT DEFAULT 0;
      DECLARE v_msg VARCHAR(165);
      IF NOT EXISTS (SELECT 1 FROM registrations WHERE student_id = NEW.student_id AND status = 'Registered') THEN
        SET v_msg = 'Get a bus pass before boarding';
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
      END IF;
      IF fn_bus_occupancy(NEW.bus_id) >= (SELECT capacity FROM buses WHERE bus_id = NEW.bus_id) THEN
        SET v_msg = 'This bus is full';
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
      END IF;
      SELECT COUNT(*) INTO v_today FROM boardings
        WHERE student_id = NEW.student_id AND DATE(boarded_at) = CURDATE();
      IF v_today > 0 THEN
        SELECT CONCAT('You have already boarded bus ', bu.bus_no, ' today. One bus per student per day.')
          INTO v_msg
          FROM boardings x JOIN buses bu ON bu.bus_id = x.bus_id
          WHERE x.student_id = NEW.student_id AND DATE(x.boarded_at) = CURDATE()
          ORDER BY x.boarded_at DESC LIMIT 1;
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = v_msg;
      END IF;
    END`);
};

// Creates the admin login on first start: admin@campus.edu / admin123
const bootstrap = async () => {
  try {
    await migrations();
    const found = await q("SELECT 1 FROM students WHERE email='admin@campus.edu'");
    if (!found.length) await q(
      "INSERT INTO students(full_name,roll_number,department,study_year,email,phone,password_hash,is_admin) VALUES('Transport Office','ADMIN','Administration',1,'admin@campus.edu','0000000000',?,1)",
      [hash('admin123')]);
    console.log('Database ready (migrations applied, admin login ensured)');
  } catch (e) {
    console.error('Database not ready:', e.message);
  }
};

app.listen(PORT, () => console.log('CampusRide API on http://localhost:' + PORT));
bootstrap();
