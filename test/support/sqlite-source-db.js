import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** قاعدة SQLite مدمجة في Node: لا تحتاج خادم قاعدة بيانات منفصل. */
export function openDb(file) {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  migrate(db);
  db.prepare("INSERT OR IGNORE INTO settings (`key`,value) VALUES (?,?)").run("order_number_seq", "0");
  return db;
}

/** كل هجرة تُنفَّذ مرة واحدة بالترتيب. أضف هجرات جديدة في نهاية المصفوفة فقط. */
const MIGRATIONS = [
`
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','supervisor','accountant','follower','warehouse','technician','partner')),
  disabled INTEGER NOT NULL DEFAULT 0,
  must_change_password INTEGER NOT NULL DEFAULT 1,
  phone TEXT,
  base_salary REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  ip TEXT
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE brands (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, product_type TEXT, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE models (id INTEGER PRIMARY KEY AUTOINCREMENT, brand_id INTEGER NOT NULL REFERENCES brands(id) ON DELETE CASCADE, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, UNIQUE(brand_id, name));
CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number INTEGER NOT NULL UNIQUE,
  external_id TEXT,
  customer_name TEXT NOT NULL,
  phone1 TEXT, phone2 TEXT, email TEXT,
  address TEXT, location_url TEXT,
  product_type TEXT,
  visit_type TEXT NOT NULL DEFAULT 'maintenance' CHECK (visit_type IN ('installation','maintenance')),
  brand TEXT, model TEXT, serial_number TEXT, serial_key TEXT,
  status TEXT NOT NULL DEFAULT 'new',
  assigned_to INTEGER REFERENCES accounts(id),
  assigned_at TEXT,
  scheduled_for TEXT,
  schedule_note TEXT,
  notes TEXT,
  created_by INTEGER REFERENCES accounts(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  opened_at TEXT
);
CREATE INDEX orders_status ON orders(status);
CREATE INDEX orders_assigned ON orders(assigned_to, status);
CREATE INDEX orders_serial ON orders(serial_key);
CREATE INDEX orders_phone ON orders(phone1);
CREATE TABLE visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  technician_id INTEGER NOT NULL REFERENCES accounts(id),
  status TEXT NOT NULL,
  brand TEXT, model TEXT, serial_number TEXT,
  report TEXT NOT NULL DEFAULT '',
  parts_json TEXT,
  parts_cost REAL NOT NULL DEFAULT 0,
  customer_charge REAL NOT NULL DEFAULT 0,
  is_repeat INTEGER NOT NULL DEFAULT 0,
  postpone_reason TEXT,
  rescheduled_for TEXT,
  customer_rating INTEGER, customer_feedback TEXT, feedback_token TEXT UNIQUE,
  submitted_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX visits_order ON visits(order_id);
CREATE TABLE visit_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visit_id INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'after_repair',
  file_name TEXT NOT NULL, mime TEXT NOT NULL, path TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE visit_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  visit_id INTEGER NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL, author_id INTEGER NOT NULL, author_role TEXT NOT NULL, body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER, visit_id INTEGER, actor_id INTEGER, actor_role TEXT,
  type TEXT NOT NULL, from_status TEXT, to_status TEXT, details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX events_order ON events(order_id);
`
,
`
ALTER TABLE visits ADD COLUMN tech_price REAL NOT NULL DEFAULT 0;
ALTER TABLE visits ADD COLUMN company_price REAL NOT NULL DEFAULT 0;
ALTER TABLE visits ADD COLUMN repeat_deduction REAL NOT NULL DEFAULT 0;
CREATE INDEX visits_submitted ON visits(submitted_at);
CREATE INDEX visits_status ON visits(status);

CREATE TABLE pricing (key TEXT PRIMARY KEY, value REAL NOT NULL DEFAULT 0);

CREATE TABLE wh_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, sku TEXT, unit TEXT NOT NULL DEFAULT 'قطعة',
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0), min_quantity INTEGER NOT NULL DEFAULT 0, unit_price REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE wh_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, visit_id INTEGER, technician_id INTEGER NOT NULL REFERENCES accounts(id),
  kind TEXT NOT NULL CHECK (kind IN ('spare_part','custody')), report TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','partially_issued','issued','rejected','closed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX wh_requests_status ON wh_requests(status);
CREATE TABLE wh_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT, request_id INTEGER NOT NULL REFERENCES wh_requests(id) ON DELETE CASCADE,
  item_name TEXT NOT NULL, requested_qty INTEGER NOT NULL DEFAULT 1, issued_qty INTEGER NOT NULL DEFAULT 0, missing_qty INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE custody (
  id INTEGER PRIMARY KEY AUTOINCREMENT, technician_id INTEGER NOT NULL REFERENCES accounts(id), item_name TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0), unit TEXT NOT NULL DEFAULT 'قطعة', updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(technician_id, item_name)
);
CREATE TABLE waste (
  id INTEGER PRIMARY KEY AUTOINCREMENT, technician_id INTEGER NOT NULL REFERENCES accounts(id), order_id INTEGER, visit_id INTEGER,
  item_name TEXT NOT NULL, quantity INTEGER NOT NULL, returned_qty INTEGER NOT NULL DEFAULT 0, unit TEXT NOT NULL DEFAULT 'قطعة', notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE issue_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, request_id INTEGER, order_id INTEGER, visit_id INTEGER, technician_id INTEGER NOT NULL,
  item_name TEXT NOT NULL, quantity INTEGER NOT NULL, returned_qty INTEGER NOT NULL DEFAULT 0, unit_price REAL NOT NULL DEFAULT 0, total_cost REAL NOT NULL DEFAULT 0,
  actor_id INTEGER, kind TEXT NOT NULL DEFAULT 'issue', issued_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, amount REAL NOT NULL CHECK (amount > 0), category TEXT NOT NULL DEFAULT 'عام', notes TEXT, created_by INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE cash_tx (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('income','expense','advance','withdrawal')), title TEXT NOT NULL, amount REAL NOT NULL CHECK (amount > 0), notes TEXT, account_id INTEGER NOT NULL, related_user_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE advances (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES accounts(id), amount REAL NOT NULL CHECK (amount > 0), purpose TEXT NOT NULL, notes TEXT, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')), reviewed_by INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), reviewed_at TEXT);
CREATE TABLE deductions (id INTEGER PRIMARY KEY AUTOINCREMENT, technician_id INTEGER NOT NULL REFERENCES accounts(id), amount REAL NOT NULL CHECK (amount > 0), reason TEXT NOT NULL, created_by INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, entity TEXT NOT NULL, entity_id INTEGER, amount REAL, details TEXT NOT NULL, actor_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, recipient_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, type TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, read_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX notifications_rcpt ON notifications(recipient_id, read_at);

CREATE TABLE complaints (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, visit_id INTEGER, technician_id INTEGER, created_by INTEGER NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('technician_conduct','issue_unresolved','customer_request','other')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','closed')),
  priority TEXT NOT NULL DEFAULT 'high' CHECK (priority IN ('critical','high','normal')),
  needs_new_visit INTEGER NOT NULL DEFAULT 0, description TEXT NOT NULL, resolution TEXT, follow_up_date TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE complaint_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, complaint_id INTEGER NOT NULL REFERENCES complaints(id) ON DELETE CASCADE, author_id INTEGER NOT NULL, author_role TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));

CREATE TABLE invoice_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, visit_id INTEGER NOT NULL, order_id INTEGER NOT NULL, channel TEXT NOT NULL CHECK (channel IN ('email','whatsapp','print')), recipient TEXT, actor_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE serial_guides (id INTEGER PRIMARY KEY AUTOINCREMENT, brand_id INTEGER NOT NULL REFERENCES brands(id) ON DELETE CASCADE, title TEXT NOT NULL, note TEXT, image_path TEXT, mime TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
`,
`
ALTER TABLE accounts ADD COLUMN perms TEXT;
`
,
`
ALTER TABLE visits ADD COLUMN global_visit_number TEXT;
ALTER TABLE visits ADD COLUMN customer_signature_absent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE visits ADD COLUMN customer_signature_reason TEXT;
CREATE INDEX visits_global_number ON visits(global_visit_number);
CREATE TABLE serial_ai_examples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_id INTEGER NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  model_id INTEGER REFERENCES models(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  image_path TEXT NOT NULL,
  mime TEXT NOT NULL,
  brand_example TEXT NOT NULL,
  model_example TEXT NOT NULL,
  serial_example TEXT NOT NULL,
  regions_json TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`
,
`
ALTER TABLE orders ADD COLUMN global_visit_number TEXT;
CREATE INDEX orders_global_visit_number ON orders(global_visit_number);
`
,`
ALTER TABLE accounts ADD COLUMN avatar_path TEXT;
ALTER TABLE accounts ADD COLUMN avatar_mime TEXT;
CREATE TABLE chat_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('direct','group')),
  title TEXT,
  created_by INTEGER NOT NULL REFERENCES accounts(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE chat_participants (
  conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  last_delivered_message_id INTEGER NOT NULL DEFAULT 0,
  last_read_message_id INTEGER NOT NULL DEFAULT 0,
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (conversation_id,account_id)
);
CREATE TABLE chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES accounts(id),
  body TEXT,
  attachment_path TEXT,
  attachment_name TEXT,
  attachment_mime TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX chat_conversations_updated ON chat_conversations(updated_at);
CREATE INDEX chat_participants_account ON chat_participants(account_id,conversation_id);
CREATE INDEX chat_messages_conversation ON chat_messages(conversation_id,id);
`
 ,`
ALTER TABLE chat_messages ADD COLUMN deleted_at TEXT;
CREATE INDEX chat_messages_deleted ON chat_messages(deleted_at);
`
 ,`
ALTER TABLE chat_messages ADD COLUMN reply_to_id INTEGER;
ALTER TABLE chat_messages ADD COLUMN edited_at TEXT;
ALTER TABLE chat_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE chat_messages ADD COLUMN forwarded INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_messages ADD COLUMN attachment_size INTEGER;
ALTER TABLE chat_messages ADD COLUMN duration_ms INTEGER;
ALTER TABLE chat_participants ADD COLUMN member_role TEXT NOT NULL DEFAULT 'member';
ALTER TABLE chat_participants ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_participants ADD COLUMN muted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_participants ADD COLUMN cleared_before_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE chat_conversations ADD COLUMN description TEXT;
ALTER TABLE chat_conversations ADD COLUMN avatar_path TEXT;
ALTER TABLE chat_conversations ADD COLUMN avatar_mime TEXT;
CREATE TABLE chat_message_hides (
  message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id,account_id)
);
CREATE TABLE chat_reactions (
  message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (message_id,account_id)
);
CREATE INDEX chat_messages_reply ON chat_messages(reply_to_id);
`,
`
CREATE TABLE device_dates (
  serial_key TEXT NOT NULL PRIMARY KEY,
  serial_number TEXT,
  install_date TEXT,
  purchase_date TEXT,
  created_by INTEGER,
  updated_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
ALTER TABLE visits ADD COLUMN install_date TEXT;
ALTER TABLE visits ADD COLUMN purchase_date TEXT;
`,
`
ALTER TABLE brands ADD COLUMN logo_path TEXT;
ALTER TABLE brands ADD COLUMN logo_mime TEXT;
`
];

function migrate(db) {
  db.exec("CREATE TABLE IF NOT EXISTS _migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
  const done = new Set(db.prepare("SELECT id FROM _migrations").all().map(r => r.id));
  MIGRATIONS.forEach((sql, i) => {
    if (done.has(i + 1)) return;
    db.exec("BEGIN");
    try { db.exec(sql); db.prepare("INSERT INTO _migrations (id) VALUES (?)").run(i + 1); db.exec("COMMIT"); }
    catch (e) { db.exec("ROLLBACK"); throw e; }
  });
}

export const tx = (db, fn) => { db.exec("BEGIN IMMEDIATE"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } };
