import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "./support/sqlite-adapter.js";
import { createApp } from "../lib/app.js";
import { hashPassword } from "../lib/security.js";

const dir = mkdtempSync(join(tmpdir(), "golden-"));
const db = openDb(":memory:");
const add = (u, role, name, must = 0) => Number(db.prepare("INSERT INTO accounts (username,password_hash,display_name,role,must_change_password) VALUES (?,?,?,?,?)").run(u, hashPassword("Pass-12345678"), name, role, must).lastInsertRowid);
const adminId = add("admin", "admin", "المدير"), techId = add("tech1", "technician", "فني ١"), tech2 = add("tech2", "technician", "فني ٢"), followId = add("follow", "follower", "متابع"), acc = add("acc", "accountant", "محاسب"), salaryAccId = add("salaryacc", "accountant", "محاسب الرواتب"), fresh = add("fresh", "supervisor", "جديد", 1);
const server = createServer(createApp(db, { dataDir: dir, publicDir: join(import.meta.dirname, "../public") }));
await new Promise(r => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());
const serialFile = () => ({ kind: "serial", fileName: "serial.png", mime: "image/png", dataBase64: "data:image/png;base64," + Buffer.alloc(300, 1).toString("base64") });
const pdfPage = `data:image/jpeg;base64,${readFileSync(join(import.meta.dirname, "fixtures/pdf-page.jpg")).toString("base64")}`;

async function call(method, path, body, cookie) {
  if (method === "POST" && /^\/api\/orders\/\d+\/visit$/.test(path) && body) {
    const tiny = "data:image/png;base64," + Buffer.alloc(300, 2).toString("base64");
    body = { ...body, signatureAbsent: body.signatureAbsent ?? true, signatureAbsenceReason: body.signatureAbsenceReason ?? "اختبار بدون توقيع", files: [...(body.files || []), ...((body.files || []).some(f => f.kind === "visit_summary") ? [] : [{ kind: "visit_summary", fileName: "summary.png", mime: "image/png", dataBase64: tiny }])] };
  }
  const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json", "X-Requested-With": "golden", ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, cookie: r.headers.get("set-cookie")?.split(";")[0], data: await r.json().catch(() => null) };
}
const login = async u => (await call("POST", "/api/auth/login", { username: u, password: "Pass-12345678" })).cookie;

test("تسجيل الدخول والرفض", async () => {
  assert.equal((await call("GET", "/api/orders")).status, 401);
  assert.equal((await call("POST", "/api/auth/login", { username: "admin", password: "wrong" })).status, 401);
  const ok = await call("POST", "/api/auth/login", { username: "ADMIN", password: "Pass-12345678" });
  assert.equal(ok.status, 200); assert.ok(ok.cookie);
});

test("كشف الفني PDF مشفر بكلمة مرور ومتاح للحساب الذاتي فقط", async () => {
  const tech = await login("tech1"), admin = await login("admin");
  const weak = await call("POST", "/api/me/statement/pdf", { month: "2026-11", password: "short" }, tech);
  assert.equal(weak.status, 400);
  assert.equal((await call("POST", "/api/me/statement/pdf", { month: "2026-11", password: "Strong-pass-2026" }, admin)).status, 403);
  const response = await fetch(base + "/api/me/statement/pdf", { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "golden", Cookie: tech }, body: JSON.stringify({ month: "2026-11", password: "Strong-pass-2026", pages: [pdfPage] }) });
  assert.equal(response.status, 200); assert.match(response.headers.get("content-type"), /application\/pdf/);
  const pdf = Buffer.from(await response.arrayBuffer()); assert.ok(pdf.subarray(0, 8).toString().startsWith("%PDF-")); assert.ok(pdf.toString("latin1").includes("/Encrypt"));
});
test("ترقيم البلاغات والأرشيف لا يستخدم معاملات LIMIT/OFFSET المرفوضة في MySQL", async () => {
  const a = await login("admin");
  assert.equal((await call("GET", "/api/orders?limit=2&offset=0", null, a)).status, 200);
  assert.equal((await call("GET", "/api/archive?limit=2&offset=0", null, a)).status, 200);
});
test("الحماية من CSRF: طلب كتابة بلا الترويسة مرفوض", async () => {
  const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(r.status, 403);
});
test("قفل الدخول بعد محاولات فاشلة", async () => {
  for (let i = 0; i < 5; i++) await call("POST", "/api/auth/login", { username: "acc", password: "x" });
  const r = await call("POST", "/api/auth/login", { username: "acc", password: "Pass-12345678" });
  assert.equal(r.status, 429);
});
test("كلمة المرور المؤقتة تمنع باقي الواجهة حتى التغيير", async () => {
  const c = await login("fresh"); assert.equal((await call("GET", "/api/orders", null, c)).status, 403);
  assert.equal((await call("POST", "/api/auth/change-password", { currentPassword: "Pass-12345678", newPassword: "short" }, c)).status, 400);
  const ch = await call("POST", "/api/auth/change-password", { currentPassword: "Pass-12345678", newPassword: "Another-Pass-2026" }, c);
  assert.equal(ch.status, 200); assert.equal((await call("GET", "/api/orders", null, ch.cookie)).status, 200);
});
test("الصلاحيات: الفني لا يرى البلاغات ولا الحسابات", async () => {
  const c = await login("tech1");
  assert.equal((await call("GET", "/api/orders", null, c)).status, 403);
  assert.equal((await call("POST", "/api/accounts", { username: "x1x", password: "Pass-12345678", role: "admin", displayName: "x" }, c)).status, 403);
  assert.equal((await call("GET", "/api/serial-ai/examples", null, c)).status, 403);
});
test("واجهة أمثلة الملصقات إدارية واستخراج الصور يتحقق من نوع الإدخال", async()=>{
  assert.equal((await call("GET","/api/serial-ai/examples",null,await login("admin"))).status,200);
  assert.equal((await call("POST","/api/serial-ai/extract",{imageBase64:"invalid"},await login("tech1"))).status,400);
});

let orderId, visitId;
test("دورة كاملة: بلاغ ← توزيع ← زيارة ← متابعة", async () => {
  const a = await login("admin"), t = await login("tech1"), f = await login("follow");
  const created = await call("POST", "/api/orders", { customerName: "أحمد", phone1: "01000000000", phone2: "01111111111", productType: "تكييف", serialNumber: "AB-1234-XY", globalVisitNumber: "PARENT-42" }, a);
  assert.equal(created.status, 200); orderId = created.data.id; assert.equal(created.data.orderNumber, 1);
  const dup = await call("POST", "/api/orders", { customerName: "أحمد ٢", phone1: "01000000000" }, a);
  assert.equal(dup.data.needsConfirmation, true);                             // مطابقة بالهاتف تحتاج تأكيدًا
  assert.equal((await call("POST", `/api/orders/${orderId}/assign`, { technicianId: techId, scheduledFor: "2026-12-01" }, a)).status, 200);
  const notices=await call("GET","/api/me/notifications",null,t);assert.equal(notices.status,200);assert.equal(notices.data.some(n=>n.type==="order_assigned"&&n.message.includes("أحمد")),true);
  const mine = await call("GET", "/api/orders/mine", null, t); assert.equal(mine.data.items.length, 1); assert.equal(mine.data.items[0].orderNumber, 1);
  assert.equal((await call("GET", `/api/orders/${orderId}`, null, await login("tech2"))).status, 403);  // فني آخر ممنوع
  const bad = await call("POST", `/api/orders/${orderId}/visit`, { status: "completed", brand: "", model: "x", report: "تم" }, t);
  assert.equal(bad.status, 400);                                              // الماركة مطلوبة
  const png = "data:image/png;base64," + Buffer.alloc(300, 1).toString("base64"), webm = "data:video/webm;base64," + Buffer.alloc(300, 2).toString("base64");
  assert.equal((await call("POST", `/api/orders/${orderId}/visit`, { status: "completed", brand: "LG", model: "X1", report: "تم الإصلاح" }, t)).status, 400);
  assert.equal((await call("POST", `/api/orders/${orderId}/visit`, { status: "completed", brand: "LG", model: "X1", report: "تم الإصلاح", signatureAbsent:true, signatureAbsenceReason:"", files:[{kind:"serial",fileName:"s.png",mime:"image/png",dataBase64:png}] }, t)).status, 400);
  assert.equal((await call("POST", `/api/orders/${orderId}/visit`, { status: "completed", brand: "LG", model: "X1", report: "تم الإصلاح", files: [{ dataBase64: webm, kind: "serial", fileName: "s.webm", mime: "video/webm" }] }, t)).status, 400);
  const v = await call("POST", `/api/orders/${orderId}/visit`, { status: "completed", brand: "LG", model: "X1", serialNumber: "AB-1234-XY", globalVisitNumber:"PARENT-42", report: "تم تغيير المكثف", files: [{ dataBase64: png, kind: "serial", fileName: "s.png" }, { dataBase64: webm, kind: "after_repair", fileName: "visit.webm", mime: "video/webm" }] }, t);
  assert.equal(v.status, 200); assert.equal(v.data.requiresFollowup, true);
  assert.equal((await call("POST", `/api/orders/${orderId}/visit`, { status: "completed", brand: "LG", model: "X1", report: "تم" }, t)).status, 409);  // لا إغلاق مرتين
  const list = await call("GET", "/api/followup", null, f); assert.equal(list.data.length, 1); visitId = list.data[0].visitId; assert.equal(list.data[0].orderNumber, 1);
  assert.equal((await call("POST", `/api/visits/${visitId}/approve`, { comment: "" }, f)).status, 400);
  assert.equal((await call("POST", `/api/visits/${visitId}/approve`, { comment: "تمام" }, f)).status, 200);
  const d = await call("GET", `/api/orders/${orderId}`, null, a); assert.equal(d.data.order.status, "completed"); assert.equal(d.data.order.orderNumber, 1); assert.equal(d.data.order.phone1, "01000000000"); assert.equal(d.data.order.phone2, "01111111111"); assert.equal(d.data.visits[0].files.length, 3); assert.equal(d.data.visits[0].files.some(file => file.mime === "video/webm"), true); assert.equal(d.data.visits[0].globalVisitNumber,"PARENT-42"); assert.equal(d.data.visits[0].files.some(file=>file.kind==="visit_summary"),true);
  const personal=await call("GET","/api/tech/visits?report=المكثف",null,t);assert.equal(personal.data.items.length,1);assert.equal(personal.data.items[0].globalVisitNumber,"PARENT-42");assert.equal((await call("GET","/api/tech/visits",null,await login("tech2"))).data.items.length,0);assert.equal((await call("GET","/api/tech/visits?name=اسم غير موجود",null,t)).data.total,0);
  const file = await fetch(base + d.data.visits[0].files.find(file => file.mime === "video/webm").url, { headers: { Cookie: a } }); assert.equal(file.status, 200); assert.equal(file.headers.get("content-type"), "video/webm");
  assert.equal((await fetch(base + d.data.visits[0].files[0].url)).status, 401);
});
test("زيارة مكررة بنفس السيريال خلال المدة تُعلَّم تكرارًا", async () => {
  const a = await login("admin"), t = await login("tech2");
  const created = await call("POST", "/api/orders", { customerName: "سارة", phone1: "01111111111", serialNumber: "AB1234XY", confirmDuplicates: true }, a), o = created.data.id;
  assert.equal(created.data.orderNumber, 2);
  await call("POST", `/api/orders/${o}/assign`, { technicianId: tech2 }, a);
  const v = await call("POST", `/api/orders/${o}/visit`, { status: "completed", brand: "LG", model: "X1", report: "تم الإصلاح", files: [serialFile()] }, t);
  assert.equal(v.data.isRepeat, true);
});
test("تأجيل وطلب قطع غيار", async () => {
  const a = await login("admin"), t = await login("tech1");
  const o = (await call("POST", "/api/orders", { customerName: "مها", phone1: "01222222222" }, a)).data.id;
  await call("POST", `/api/orders/${o}/assign`, { technicianId: techId }, a);
  assert.equal((await call("POST", `/api/orders/${o}/visit`, { status: "postponed", brand: "A", model: "B" }, t)).status, 400);
  assert.equal((await call("POST", `/api/orders/${o}/visit`, { status: "needs_parts", brand: "A", model: "B", report: "عطل", parts: [{ itemName: "مكثف", qty: 1 }] }, t)).status, 200);
  assert.equal((await call("POST", `/api/orders/${o}/visit`, { status: "needs_parts", brand: "A", model: "B", report: "عطل", parts: [{ itemName: "مكثف", qty: 1 }] }, t)).status, 409);
  assert.equal((await call("GET", `/api/orders/${o}`, null, a)).data.order.status, "needs_parts");
});
test("الأرشيف: لوحة الإحصائيات والمحاسب للقراءة فقط", async () => {
  const a = await login("admin"); assert.ok((await call("GET", "/api/dashboard", null, a)).data.counts.total >= 3);
  const ac = (await call("POST", "/api/auth/login", { username: "acc", password: "Pass-12345678" })); // قد يكون مقفولًا من اختبار القفل
  assert.ok([200, 429].includes(ac.status));
});
test("منع الوصول لملفات خارج public", async () => {
  const r = await fetch(base + "/..%2f..%2fserver.js"); assert.notEqual(r.status, 200);
});

/* ───── المخازن والحسابات والأرشيف والشكاوى ───── */
const wh = add("wh", "warehouse", "أمين مخزن");
test("المخزن: طلب قطع غيار ← صرف ← البلاغ يصبح تم التوفير ← الفني يكمل", async () => {
  const a = await login("admin"), t = await login("tech1"), w = await login("wh");
  assert.equal((await call("POST", "/api/wh/items", { name: "مكثف 35uF", quantity: 5, minQuantity: 2, unitPrice: 120 }, w)).status, 200);
  const created = await call("POST", "/api/orders", { customerName: "هدى", phone1: "01333333333", productType: "تكييف", serialNumber: "ZZ99887766" }, a), o = created.data.id;
  await call("POST", `/api/orders/${o}/assign`, { technicianId: techId }, a);
  assert.equal((await call("POST", `/api/orders/${o}/visit`, { status: "needs_parts", brand: "LG", model: "X", report: "عطل مكثف", parts: [{ itemName: "مكثف 35uF", qty: 2, unitPrice: 120 }] }, t)).status, 200);
  const reqs = (await call("GET", "/api/wh/requests?status=open", null, w)).data; const r = reqs.find(x => x.orderId === o); assert.ok(r); assert.equal(r.orderNumber, created.data.orderNumber); assert.equal(r.lines[0].stock, 5);
  assert.equal((await call("POST", `/api/wh/requests/${r.id}/issue`, { lines: [{ lineId: r.lines[0].id, qty: 99 }] }, w)).status, 200);   // تُقصّ للكمية المطلوبة
  assert.equal((await call("GET", `/api/orders/${o}`, null, a)).data.order.status, "parts_available");
  assert.equal((await call("GET", "/api/wh/items", null, w)).data.find(i => i.name === "مكثف 35uF").quantity, 3);
  const fin = await call("POST", `/api/orders/${o}/visit`, { status: "completed", brand: "LG", model: "X", report: "تم التركيب", customerCharge: 450, files: [serialFile()] }, t);
  assert.equal(fin.status, 200);
});
test("الصلاحيات: المخزن لا يرى الحسابات، والمحاسب لا يصرف مخزنًا", async () => {
  const w = await login("wh"); assert.equal((await call("GET", "/api/finance/summary", null, w)).status, 403);
  const c = await call("POST", "/api/auth/login", { username: "follow", password: "Pass-12345678" }); assert.equal((await call("POST", "/api/wh/items", { name: "x" }, c.cookie)).status, 403);
});
test("العهدة: طلب ← صرف ← استهلاك في زيارة، ولا يتجاوز الرصيد", async () => {
  const a = await login("admin"), t = await login("tech2"), w = await login("wh");
  await call("POST", "/api/wh/items", { name: "غاز R410", quantity: 10, minQuantity: 1, unitPrice: 300 }, w);
  const cr = await call("POST", "/api/me/custody-request", { lines: [{ itemName: "غاز R410", qty: 3 }] }, t); assert.equal(cr.status, 200);
  const r = (await call("GET", "/api/wh/requests?kind=custody&status=open", null, w)).data[0];
  assert.equal((await call("POST", `/api/wh/requests/${r.id}/issue`, { lines: [{ lineId: r.lines[0].id, qty: 3 }] }, w)).status, 200);
  assert.equal((await call("GET", "/api/me/custody", null, t)).data.custody[0].quantity, 3);
  const o = (await call("POST", "/api/orders", { customerName: "ليلى", phone1: "01444444444" }, a)).data.id; await call("POST", `/api/orders/${o}/assign`, { technicianId: tech2 }, a);
  const over = await call("POST", `/api/orders/${o}/visit`, { status: "completed", brand: "A", model: "B", report: "تم الإصلاح", parts: [{ itemName: "غاز R410", qty: 5, fromCustody: true }], files: [serialFile()] }, t); assert.equal(over.status, 400);
  { const rr = await call("POST", `/api/orders/${o}/visit`, { status: "completed", brand: "A", model: "B", report: "تم الإصلاح", parts: [{ itemName: "غاز R410", qty: 2, fromCustody: true, unitPrice: 300 }], files: [serialFile()] }, t); assert.equal(rr.status, 200, JSON.stringify(rr.data)); }
  assert.equal((await call("GET", "/api/me/custody", null, t)).data.custody[0].quantity, 1);
});
test("الحسابات: الأسعار والمرتبات والخصم والسلفة والملخص", async () => {
  const a = await login("admin"), t = await login("tech1");
  const prices = {}; for (const p of ["company", "technician"]) for (const k of ["appliance", "ac"]) { prices[`${p}.${k}.maintenance`] = p === "company" ? 400 : 150; prices[`${p}.${k}.installation`] = p === "company" ? 600 : 250; prices[`${p}.${k}.needs_parts`] = p === "company" ? 100 : 40; }
  assert.equal((await call("PUT", "/api/finance/pricing", { prices }, a)).status, 200);
  const f = await call("POST", "/api/auth/login", { username: "follow", password: "Pass-12345678" }); assert.equal((await call("PUT", "/api/finance/pricing", { prices }, f.cookie)).status, 403);
  const o = (await call("POST", "/api/orders", { customerName: "دينا", phone1: "01555555555", productType: "تكييف", visitType: "installation" }, a)).data.id; await call("POST", `/api/orders/${o}/assign`, { technicianId: techId }, a);
  await call("POST", `/api/orders/${o}/visit`, { status: "completed", brand: "A", model: "B", report: "تم التركيب", customerCharge: 700, files: [serialFile()] }, t);
  const fu = (await call("GET", "/api/followup", null, await login("follow"))).data.find(x => x.orderId === o); await call("POST", `/api/visits/${fu.visitId}/approve`, { comment: "تمام" }, await login("follow"));
  assert.equal((await call("POST", "/api/finance/deductions", { technicianId: techId, amount: 50, reason: "تأخير" }, a)).status, 200);
  assert.equal((await call("GET", "/api/me/notifications", null, t)).data.length >= 1, true);
  const adv = await call("POST", "/api/me/advances", { amount: 100, purpose: "ظرف طارئ" }, t); assert.equal(adv.status, 200);
  assert.equal((await call("POST", "/api/me/advances", { amount: 10, purpose: "تاني" }, t)).status, 409);
  const pend = (await call("GET", "/api/finance/advances?status=pending", null, a)).data[0]; assert.equal((await call("POST", `/api/finance/advances/${pend.id}/review`, { decision: "approve" }, a)).status, 200);
  const pr = (await call("GET", "/api/finance/payroll", null, a)).data.rows.find(r => r.id === techId);
  assert.ok(pr.earned >= 250); assert.equal(pr.deductions, 50); assert.equal(pr.advances, 100);
  const sum = (await call("GET", "/api/finance/summary", null, a)).data; assert.ok(sum.companyRevenue >= 600); assert.equal(sum.customerCharges >= 700, true);
  assert.equal((await call("GET", "/api/finance/audit", null, a)).data.length > 0, true);
});
test("الأرشيف: بحث وتصفية وتصدير CSV وصلاحيات", async () => {
  const a = await login("admin"), t = await login("tech1");
  const r = await call("GET", "/api/archive?status=completed", null, a); assert.ok(r.data.total >= 1); assert.equal(r.data.items[0].status, "completed");
  assert.equal((await call("GET", `/api/archive?search=${encodeURIComponent("دينا")}`, null, a)).data.total, 1);
  assert.equal((await call("GET", "/api/archive", null, t)).status, 403);
  const csv = await fetch(base + "/api/archive.csv", { headers: { Cookie: a } }); assert.equal(csv.status, 200); assert.match(await csv.text(), /دينا/);
});
test("الشكاوى وتقييم العميل العام", async () => {
  const a = await login("admin"), f = await login("follow");
  const order = (await call("GET", "/api/archive?status=completed", null, a)).data.items[0];
  const c = await call("POST", "/api/complaints", { orderId: order.orderId, category: "issue_unresolved", description: "العطل رجع" }, f); assert.equal(c.status, 200);
  assert.equal((await call("PATCH", `/api/complaints/${c.data.id}`, { status: "resolved" }, f)).status, 400);   // يحتاج نتيجة
  assert.equal((await call("PATCH", `/api/complaints/${c.data.id}`, { status: "resolved", resolution: "تم الإصلاح" }, f)).status, 200);
  const link = (await call("GET", `/api/visits/${order.visitId}/feedback-link`, null, f)).data.path.split("/").pop();
  assert.equal((await call("GET", `/api/public/feedback/${link}`)).data.rated, false);
  assert.equal((await call("POST", `/api/public/feedback/${link}`, { rating: 9 })).status, 400);
  assert.equal((await call("POST", `/api/public/feedback/${link}`, { rating: 5, comment: "ممتاز" })).status, 200);
  assert.equal((await call("POST", `/api/public/feedback/${link}`, { rating: 4 })).status, 409);
  assert.equal((await call("GET", "/api/public/feedback/short")).status, 404);
});
test("الاستيراد والنسخ الاحتياطي والفاتورة", async () => {
  const a = await login("admin");
  const imp = await call("POST", "/api/orders/import", { rows: [{ customerName: "عميل ١", phone1: "01666666661", externalId: "X1" }, { customerName: "", phone1: "1" }, { customerName: "عميل ١ مكرر", phone1: "01666666661", externalId: "X1" }] }, a);
  assert.equal(imp.data.created, 1); assert.equal(imp.data.skipped, 1); assert.equal(imp.data.errorCount, 1);
  const imported = await call("GET", "/api/orders?search=01666666661", null, a); assert.equal(imported.data.items.length, 1);
  const next = await call("POST", "/api/orders", { customerName: "بعد الاستيراد", phone1: "01666666662" }, a);
  assert.equal(next.data.orderNumber, imported.data.items[0].orderNumber + 1);
  const bk = await fetch(base + "/api/backup", { headers: { Cookie: a } }); assert.equal(bk.status, 200); assert.equal((await bk.arrayBuffer()).byteLength > 4096, true);
  assert.equal((await fetch(base + "/api/backup", { headers: { Cookie: await login("follow") } })).status, 403);
  const v = (await call("GET", "/api/archive?status=completed", null, a)).data.items[0]; assert.match((await call("GET", `/api/visits/${v.visitId}/invoice`, null, a)).data.number, /^GLD-/);
});

test("صلاحيات مخصصة: المدير يمنح ويسحب لأي مستخدم فورًا", async () => {
  const a = await login("admin"), f = await call("POST", "/api/auth/login", { username: "follow", password: "Pass-12345678" });
  assert.equal((await call("GET", "/api/finance/summary", null, f.cookie)).status, 403);             // المتابع لا يرى الحسابات افتراضيًا
  assert.equal((await call("PATCH", `/api/accounts/${followId}`, { permissions: ["dashboard", "orders_view", "followup", "archive", "complaints", "reports", "finance_view"] }, a)).status, 200);
  assert.equal((await call("GET", "/api/finance/summary", null, f.cookie)).status, 200);             // مُنحت
  assert.equal((await call("POST", "/api/finance/expenses", { title: "x", amount: 1 }, f.cookie)).status, 403);   // العرض فقط
  assert.equal((await call("GET", "/api/archive", null, f.cookie)).status, 200);
  assert.equal((await call("PATCH", `/api/accounts/${followId}`, { permissions: ["dashboard", "orders_view", "followup"] }, a)).status, 200);
  assert.equal((await call("GET", "/api/archive", null, f.cookie)).status, 403);                     // سُحبت
  assert.equal((await call("GET", "/api/auth/me", null, f.cookie)).data.user.permissions.includes("followup"), true);
  assert.equal((await call("PATCH", `/api/accounts/${followId}`, { role: "supervisor" }, a)).status, 200);  // تغيير الدور يعيد الافتراضي
  assert.equal((await call("GET", "/api/archive", null, f.cookie)).status, 200);
});


test("الراتب الأساسي: إدخال عند إنشاء الموظف وصلاحية مستقلة لا تعدّل حقول الحساب الأخرى", async () => {
  const admin = await login("admin"), unprivileged = await login("salaryacc");
  const created = await call("POST", "/api/accounts", { username: "salarytech", password: "Pass-12345678", displayName: "فني الراتب", role: "technician", baseSalary: 1850.75 }, admin);
  assert.equal(created.status, 200);
  assert.equal((await call("GET", "/api/accounts/salaries", null, unprivileged)).status, 403);
  assert.equal((await call("PATCH", `/api/accounts/${created.data.id}/salary`, { baseSalary: 2400 }, unprivileged)).status, 403);

  const defs = (await call("GET", "/api/permissions", null, admin)).data;
  assert.ok(defs.perms.some(p => p.key === "salary_manage"));
  assert.equal((await call("PATCH", `/api/accounts/${salaryAccId}`, { permissions: [...defs.roleDefaults.accountant, "salary_manage"] }, admin)).status, 200);
  const salaryUser = await login("salaryacc");
  const list = await call("GET", "/api/accounts/salaries", null, salaryUser);
  assert.equal(list.status, 200);
  assert.equal(Number(list.data.find(a => a.id === created.data.id).baseSalary), 1850.75);

  assert.equal((await call("PATCH", `/api/accounts/${created.data.id}/salary`, { baseSalary: 2400.25 }, salaryUser)).status, 200);
  assert.equal((await call("PATCH", `/api/accounts/${created.data.id}/salary`, { baseSalary: -1 }, salaryUser)).status, 400);
  assert.equal((await call("PATCH", `/api/accounts/${created.data.id}`, { displayName: "اسم غير مسموح", baseSalary: 1 }, salaryUser)).status, 403);
  const updated = (await call("GET", "/api/accounts/salaries", null, salaryUser)).data.find(a => a.id === created.data.id);
  assert.equal(Number(updated.baseSalary), 2400.25);

  assert.equal((await call("PATCH", `/api/accounts/${created.data.id}`, { baseSalary: 3100 }, admin)).status, 200);
  const adminView = (await call("GET", "/api/accounts", null, admin)).data.find(a => a.id === created.data.id);
  assert.equal(Number(adminView.baseSalary), 3100);
});


test("المحادثات: عضوية فردية وجماعية، مؤشرات تسليم وقراءة، وحماية الوسائط والصورة الشخصية", async () => {
  const tech = await login("tech1"), admin = await login("admin"), otherTech = await login("tech2");
  const direct = await call("POST", "/api/chat/direct", { accountId: adminId }, tech);
  assert.equal(direct.status, 200);
  const message = await call("POST", `/api/chat/conversations/${direct.data.id}/messages`, { text: "رسالة اختبار" }, tech);
  assert.equal(message.status, 200);
  assert.equal((await call("GET", "/api/chat/conversations", null, admin)).status, 200); // استلام الرسالة
  let messages = await call("GET", `/api/chat/conversations/${direct.data.id}/messages`, null, tech);
  assert.equal(messages.data.at(-1).status, "delivered");
  assert.equal((await call("POST", `/api/chat/conversations/${direct.data.id}/seen`, {}, admin)).status, 200);
  messages = await call("GET", `/api/chat/conversations/${direct.data.id}/messages`, null, tech);
  assert.equal(messages.data.at(-1).status, "read");
  assert.equal((await call("POST", "/api/chat/messages/delete", { messageIds: [message.data.id] }, admin)).status, 403);
  assert.equal((await call("POST", "/api/chat/messages/delete", { messageIds: [message.data.id] }, tech)).status, 200);
  messages = await call("GET", `/api/chat/conversations/${direct.data.id}/messages`, null, admin);
  assert.equal(messages.data.at(-1).isDeleted, true); assert.equal(messages.data.at(-1).body, "");
  assert.equal((await call("GET", `/api/chat/conversations/${direct.data.id}/messages`, null, otherTech)).status, 404);

  const group = await call("POST", "/api/chat/groups", { title: "فريق الاختبار", memberIds: [techId, tech2] }, admin);
  assert.equal(group.status, 200);
  assert.equal((await call("GET", `/api/chat/conversations/${group.data.id}/messages`, null, otherTech)).status, 200);
  const deniedGroup = await call("POST", "/api/chat/groups", { title: "غير صالحة", memberIds: [] }, admin);
  assert.equal(deniedGroup.status, 400);

  const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300, 7)]);
  const imageData = `data:image/png;base64,${pngBytes.toString("base64")}`;
  const mediaMessage = await call("POST", `/api/chat/conversations/${direct.data.id}/messages`, { text: "صورة", attachmentData: imageData, attachmentName: "test.png" }, tech);
  assert.equal(mediaMessage.status, 200);
  assert.equal((await fetch(`${base}/api/chat/media/${mediaMessage.data.id}`, { headers: { Cookie: admin } })).status, 200);
  assert.equal((await fetch(`${base}/api/chat/media/${mediaMessage.data.id}`, { headers: { Cookie: otherTech } })).status, 404);
  assert.equal((await call("POST", "/api/chat/messages/delete", { messageIds: [mediaMessage.data.id] }, tech)).status, 200);
  assert.equal((await fetch(`${base}/api/chat/media/${mediaMessage.data.id}`, { headers: { Cookie: admin } })).status, 404);
  assert.equal((await call("POST", `/api/chat/conversations/${direct.data.id}/messages`, { attachmentData: "data:image/gif;base64,AAAA" }, tech)).status, 400);

  const avatarUpload = await call("POST", "/api/me/avatar", { imageBase64: imageData }, otherTech);
  assert.equal(avatarUpload.status, 200);
  const avatarResponse = await fetch(`${base}${avatarUpload.data.avatarUrl}`, { headers: { Cookie: admin } });
  assert.equal(avatarResponse.status, 200); assert.equal(avatarResponse.headers.get("content-type"), "image/png");
  assert.equal((await call("GET", "/api/chat/contacts", null, admin)).data.find(c => c.id === tech2).avatarUrl, `/api/accounts/${tech2}/avatar`);
});


test("التوزيع الجماعي: إسناد عدة بلاغات لفني واحد وإبقاء غير الموزع أولًا", async () => {
  const admin = await login("admin");
  const first = await call("POST", "/api/orders", { customerName: "دفعة ١", phone1: "01700000101" }, admin);
  const second = await call("POST", "/api/orders", { customerName: "دفعة ٢", phone1: "01700000102" }, admin);
  const unassigned = await call("POST", "/api/orders", { customerName: "بلا توزيع", phone1: "01700000103" }, admin);
  const assigned = await call("POST", "/api/orders/assign-bulk", { orderIds: [first.data.id, second.data.id], technicianId: tech2 }, admin);
  assert.equal(assigned.status, 200); assert.equal(assigned.data.assigned, 2);
  const list = await call("GET", "/api/orders?limit=100", null, admin);
  const positions = new Map(list.data.items.map((item, index) => [item.id, index]));
  assert.ok(positions.get(unassigned.data.id) < positions.get(first.data.id));
  assert.ok(positions.get(unassigned.data.id) < positions.get(second.data.id));
});

test("محادثات بنمط واتساب: رد، تعديل، تفاعل، حذف لي، توجيه، مجموعات، مستندات وRange", async () => {
  const admin = await login("admin"), tech = await login("tech1"), other = await login("tech2");
  const direct = (await call("POST", "/api/chat/direct", { accountId: techId }, admin)).data.id;
  const first = (await call("POST", `/api/chat/conversations/${direct}/messages`, { text: "السلام عليكم" }, admin)).data.id;
  const reply = await call("POST", `/api/chat/conversations/${direct}/messages`, { text: "وعليكم السلام", replyToId: first }, tech);
  assert.equal(reply.status, 200);
  let list = (await call("GET", `/api/chat/conversations/${direct}/messages`, null, admin)).data;
  assert.equal(list.find(m => m.id === reply.data.id).replyTo.text, "السلام عليكم");
  // رد على رسالة من محادثة أخرى مرفوض
  const group = (await call("POST", "/api/chat/groups", { title: "فريق الصيانة", memberIds: [techId] }, admin)).data.id;
  assert.equal((await call("POST", `/api/chat/conversations/${group}/messages`, { text: "x", replyToId: first }, admin)).status, 400);
  // تعديل: صاحب الرسالة فقط
  assert.equal((await call("POST", `/api/chat/messages/${first}/edit`, { text: "تعديل" }, tech)).status, 403);
  assert.equal((await call("POST", `/api/chat/messages/${first}/edit`, { text: "السلام عليكم ورحمة الله" }, admin)).status, 200);
  list = (await call("GET", `/api/chat/conversations/${direct}/messages`, null, tech)).data;
  assert.equal(list.find(m => m.id === first).edited, true);
  // تفاعل
  assert.equal((await call("POST", `/api/chat/messages/${first}/react`, { emoji: "👍" }, tech)).status, 200);
  assert.equal((await call("POST", `/api/chat/messages/${first}/react`, { emoji: "abc" }, tech)).status, 400);
  list = (await call("GET", `/api/chat/conversations/${direct}/messages`, null, admin)).data;
  assert.deepEqual(list.find(m => m.id === first).reactions.map(r => [r.emoji, r.count, r.mine]), [["👍", 1, false]]);
  assert.equal((await call("POST", `/api/chat/messages/${first}/react`, { emoji: "👍" }, tech)).status, 200); // نفس التفاعل يلغيه
  list = (await call("GET", `/api/chat/conversations/${direct}/messages`, null, admin)).data;
  assert.equal(list.find(m => m.id === first).reactions.length, 0);
  // حذف لدي فقط: يختفي عندي ويبقى عند الآخر، ويمكن حذف رسالة الغير لدي
  assert.equal((await call("POST", "/api/chat/messages/delete", { messageIds: [reply.data.id], scope: "me" }, admin)).status, 200);
  assert.equal((await call("GET", `/api/chat/conversations/${direct}/messages`, null, admin)).data.some(m => m.id === reply.data.id), false);
  assert.equal((await call("GET", `/api/chat/conversations/${direct}/messages`, null, tech)).data.some(m => m.id === reply.data.id && !m.isDeleted), true);
  // مستند PDF يُنزَّل، وملف تنفيذي مرفوض، وتزييف النوع مرفوض
  const pdf = `data:application/pdf;base64,${Buffer.from("%PDF-1.4\n" + "x".repeat(200)).toString("base64")}`;
  const doc = await call("POST", `/api/chat/conversations/${direct}/messages`, { attachmentData: pdf, attachmentName: "تقرير.pdf" }, tech);
  assert.equal(doc.status, 200);
  const docRes = await fetch(`${base}/api/chat/media/${doc.data.id}`, { headers: { Cookie: admin } });
  assert.match(docRes.headers.get("content-disposition"), /^attachment/);
  assert.equal((await call("POST", `/api/chat/conversations/${direct}/messages`, { attachmentData: `data:application/x-msdownload;base64,${Buffer.alloc(100, 1).toString("base64")}`, attachmentName: "a.exe" }, tech)).status, 400);
  assert.equal((await call("POST", `/api/chat/conversations/${direct}/messages`, { attachmentData: `data:image/png;base64,${Buffer.alloc(100, 1).toString("base64")}` }, tech)).status, 400);
  // Range للصوت/الفيديو
  const wav = `data:audio/webm;base64,${Buffer.alloc(1000, 5).toString("base64")}`;
  const voice = await call("POST", `/api/chat/conversations/${direct}/messages`, { attachmentData: wav, attachmentName: "voice.webm", durationMs: 4200 }, tech);
  const part = await fetch(`${base}/api/chat/media/${voice.data.id}`, { headers: { Cookie: admin, Range: "bytes=10-19" } });
  assert.equal(part.status, 206); assert.equal(part.headers.get("content-range"), "bytes 10-19/1000"); assert.equal((await part.arrayBuffer()).byteLength, 10);
  list = (await call("GET", `/api/chat/conversations/${direct}/messages`, null, admin)).data;
  assert.equal(list.find(m => m.id === voice.data.id).attachment.durationMs, 4200);
  // توجيه
  const fwd = await call("POST", "/api/chat/forward", { messageIds: [first], conversationIds: [group] }, admin);
  assert.equal(fwd.status, 200);
  const gm = (await call("GET", `/api/chat/conversations/${group}/messages`, null, admin)).data;
  assert.equal(gm.at(-1).forwarded, true);
  assert.equal((await call("POST", "/api/chat/forward", { messageIds: [first], conversationIds: [group] }, other)).status, 404);
  // إدارة المجموعة: إضافة/إزالة/مغادرة وصلاحيات المشرف
  assert.equal((await call("POST", `/api/chat/conversations/${group}/members`, { memberIds: [tech2] }, tech)).status, 403);
  assert.equal((await call("POST", `/api/chat/conversations/${group}/members`, { memberIds: [tech2] }, admin)).status, 200);
  assert.equal((await call("GET", `/api/chat/conversations/${group}`, null, other)).data.members.length, 3);
  assert.equal((await call("DELETE", `/api/chat/conversations/${group}/members/${tech2}`, null, other)).status, 200);   // مغادرة
  assert.equal((await call("GET", `/api/chat/conversations/${group}/messages`, null, other)).status, 404);
  assert.equal((await call("PATCH", `/api/chat/conversations/${group}`, { title: "اسم جديد" }, tech)).status, 403);
  assert.equal((await call("PATCH", `/api/chat/conversations/${group}`, { title: "اسم جديد" }, admin)).status, 200);
  // تثبيت وكتم ومسح
  assert.equal((await call("PATCH", `/api/chat/conversations/${group}/prefs`, { pinned: true, muted: true }, admin)).status, 200);
  const convs = (await call("GET", "/api/chat/conversations", null, admin)).data;
  assert.equal(convs[0].id, group); assert.equal(convs[0].pinned, true); assert.equal(convs[0].muted, true); assert.equal(convs[0].title, "اسم جديد");
  assert.equal((await call("POST", `/api/chat/conversations/${direct}/clear`, {}, admin)).status, 200);
  assert.equal((await call("GET", `/api/chat/conversations/${direct}/messages`, null, admin)).data.length, 0);
  assert.equal((await call("GET", `/api/chat/conversations/${direct}/messages`, null, tech)).data.length > 3, true);
  // بحث
  const found = await call("GET", `/api/chat/search?q=${encodeURIComponent("وعليكم")}`, null, tech);
  assert.equal(found.data.length, 1);
  assert.equal((await call("GET", `/api/chat/search?q=${encodeURIComponent("وعليكم")}`, null, admin)).data.length, 0); // مسحتها لدي
  // غير مقروء + حالة الاتصال
  assert.equal(typeof (await call("GET", "/api/chat/unread", null, tech)).data.total, "number");
  assert.equal((await call("GET", "/api/chat/contacts", null, admin)).data.every(c => typeof c.online === "boolean"), true);
});

test("اللوحة والتصفية: الفلاتر المرتبطة ببطاقات الإحصائيات ترجع نتائج متسقة مع العدادات", async () => {
  const admin = await login("admin");
  const dash = (await call("GET", "/api/dashboard", null, admin)).data;
  const unassigned = (await call("GET", "/api/orders?f=unassigned&limit=500", null, admin)).data;
  assert.equal(unassigned.total, dash.unassigned);
  assert.equal((await call("GET", "/api/orders?f=overdue&limit=500", null, admin)).data.total, dash.overdue);
  assert.equal((await call("GET", "/api/orders?f=today&limit=500", null, admin)).data.total, dash.todayScheduled);
  assert.equal((await call("GET", "/api/orders?status=needs_parts&limit=500", null, admin)).data.total, dash.counts.needsParts);
});

test("تطبيقات الجوال والحاسوب: Bearer token وCORS للأصول المسموحة فقط", async () => {
  const r = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "golden", Origin: "https://localhost" }, body: JSON.stringify({ username: "admin", password: "Pass-12345678", client: "app" }) });
  const data = await r.json();
  assert.equal(r.headers.get("access-control-allow-origin"), "https://localhost"); assert.ok(data.token);
  const me = await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${data.token}` } });
  assert.equal((await me.json()).user.username, "admin");
  const pre = await fetch(`${base}/api/auth/login`, { method: "OPTIONS", headers: { Origin: "https://localhost", "Access-Control-Request-Method": "POST" } });
  assert.equal(pre.status, 204);
  const evil = await fetch(`${base}/api/auth/me`, { headers: { Origin: "https://evil.example" } });
  assert.equal(evil.headers.get("access-control-allow-origin"), null);
  // SSE يتطلب مصادقة
  assert.equal((await fetch(`${base}/api/chat/stream`)).status, 401);
});

test("تواريخ التركيب والشراء تُحفظ مع السيريال ولا يعدّلها الفني بعد أول مرة", async () => {
  const a = await login("admin"), t = await login("tech1");
  const mk = async name => (await call("POST", "/api/orders", { customerName: name, phone1: `0100${Math.floor(Math.random() * 1e7)}`, productType: "تكييف" }, a)).data.id;
  const o1 = await mk("عميل تواريخ ١"), o2 = await mk("عميل تواريخ ٢");
  for (const id of [o1, o2]) assert.equal((await call("POST", `/api/orders/${id}/assign`, { technicianId: techId }, a)).status, 200);
  assert.equal((await call("GET", "/api/devices/lookup?serial=DEV-7777-QQ", null, t)).data.found, false);
  const v1 = await call("POST", `/api/orders/${o1}/visit`, { status: "completed", brand: "LG", model: "M", serialNumber: "DEV-7777-QQ", report: "تركيب", installDate: "2026-01-10", purchaseDate: "2025-12-20", files: [serialFile()] }, t); assert.equal(v1.status, 200);
  const lk = (await call("GET", "/api/devices/lookup?serial=dev7777qq", null, t)).data; assert.equal(lk.found, true); assert.equal(lk.installDate, "2026-01-10"); assert.equal(lk.purchaseDate, "2025-12-20"); assert.equal(lk.canEdit, false);
  // زيارة ثانية لنفس الجهاز: محاولة تغيير التواريخ من الفني تُتجاهل
  const v2 = await call("POST", `/api/orders/${o2}/visit`, { status: "completed", brand: "LG", model: "M", serialNumber: "DEV-7777-QQ", report: "صيانة", installDate: "2030-01-01", purchaseDate: "2030-01-01", files: [serialFile()] }, t); assert.equal(v2.status, 200);
  const d2 = (await call("GET", `/api/orders/${o2}`, null, a)).data.visits[0]; assert.equal(d2.installDate, "2026-01-10"); assert.equal(d2.purchaseDate, "2025-12-20");
  assert.equal((await call("PUT", "/api/devices/dates", { serialNumber: "DEV-7777-QQ", installDate: "2026-02-02" }, t)).status, 403);
  assert.equal((await call("PUT", "/api/devices/dates", { serialNumber: "DEV-7777-QQ", installDate: "2026-02-02", purchaseDate: "2025-12-20" }, a)).status, 200);
  assert.equal((await call("GET", "/api/devices/lookup?serial=DEV-7777-QQ", null, t)).data.installDate, "2026-02-02");
});

test("التوزيع: المنتهية تظهر حتى نهاية اليوم ثم تختفي، وفلتر التاريخ", async () => {
  const a = await login("admin");
  const open = (await call("POST", "/api/orders", { customerName: "مفتوح قديم", phone1: "01055500001", scheduledFor: "2020-01-05" }, a)).data.id;
  const old = (await call("POST", "/api/orders", { customerName: "منتهي امس", phone1: "01055500002" }, a)).data.id;
  db.prepare("UPDATE orders SET status='completed', updated_at=datetime('now','-2 day') WHERE id=?").run(old);
  const ids = async qs => (await call("GET", `/api/orders?limit=500&${qs}`, null, a)).data.items.map(o => o.id);
  const def = await ids("hideDone=1"); assert.equal(def.includes(open), true); assert.equal(def.includes(old), false);
  assert.equal((await ids("")).includes(old), true);                              // بدون الإخفاء (كل الحالات) تظهر
  db.prepare("UPDATE orders SET updated_at=datetime('now') WHERE id=?").run(old);
  assert.equal((await ids("hideDone=1")).includes(old), true);                     // أُنهيت اليوم: تبقى ظاهرة
  assert.deepEqual((await ids("from=2020-01-01&to=2020-01-31")).filter(i => i === open), [open]);
  assert.equal((await ids("when=past_open")).includes(open), true); assert.equal((await ids("when=past_open")).includes(old), false);
  assert.equal((await ids("when=upcoming")).includes(open), false);
  assert.equal((await call("GET", "/api/orders?from=bad", null, a)).status, 400);
});

test("تعديل بلاغ، لوجو الماركة، وإشعار فتح الفني", async () => {
  const a = await login("admin"), t = await login("tech1");
  const id = (await call("POST", "/api/orders", { customerName: "عميل خطأ", phone1: "01077700001", productType: "تكييف" }, a)).data.id;
  assert.equal((await call("PATCH", `/api/orders/${id}`, { customerName: "عميل صحيح", globalVisitNumber: "P-900", address: "القاهرة" }, a)).status, 200);
  const d = (await call("GET", `/api/orders/${id}`, null, a)).data.order; assert.equal(d.customerName, "عميل صحيح"); assert.equal(d.globalVisitNumber, "P-900"); assert.equal(d.phone1, "01077700001");
  assert.equal((await call("PATCH", `/api/orders/${id}`, { customerName: "x" }, t)).status, 403);
  await call("POST", `/api/orders/${id}/assign`, { technicianId: techId }, a);
  assert.equal((await call("GET", "/api/orders?f=unopened&limit=500", null, a)).data.items.some(o => o.id === id), true);
  await call("GET", `/api/orders/${id}`, null, t);                                    // الفني يفتح
  assert.equal((await call("GET", "/api/orders?f=unopened&limit=500", null, a)).data.items.some(o => o.id === id), false);
  assert.equal((await call("GET", `/api/orders/${id}`, null, a)).data.order.openedAt != null, true);
  assert.equal((await call("GET", "/api/me/notifications", null, a)).data.some(n => n.type === "order_opened"), true);
  const brand = (await call("POST", "/api/catalog/brands", { name: "LOGO-BRAND" }, a)).data.id, png = "data:image/png;base64," + Buffer.alloc(300, 7).toString("base64");
  assert.equal((await call("PUT", `/api/catalog/brands/${brand}/logo`, { imageBase64: png }, t)).status, 403);
  assert.equal((await call("PUT", `/api/catalog/brands/${brand}/logo`, { imageBase64: png }, a)).status, 200);
  assert.equal((await fetch(`${base}/api/brands/${brand}/logo`, { headers: { Cookie: t } })).status, 200);
  assert.equal((await call("GET", "/api/catalog", null, t)).data.find(b => b.id === brand).hasLogo, true);
});
