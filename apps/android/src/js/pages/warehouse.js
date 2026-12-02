/* المستودع — مخزون بشارات رصيد + أوراق سفلية للصرف والتعديل */
import { hasPerm, fmtDateTime } from "../ui.js";
import { h, gi, api, toast, openSheet, confirmSheet, formSheet, btn, pill, field, numIn, empty, skel, chips, row, group, searchBox, stagger, countUp, fab, kv, page, fmtNum, mfmt, shortTime } from "../gk.js";

const REQ = { requested: ["بانتظار الصرف", "gold"], partially_issued: ["صُرف جزئيًا", "blue"], issued: ["تم الصرف", "green"], rejected: ["مرفوض", "red"] };
const KIND = { spare_part: "قطع غيار لبلاغ", parts: "قطع غيار لبلاغ", custody: "طلب عهدة" };
const KL = { issue: "قطع لبلاغ", parts: "قطع لبلاغ", custody_issue: "صرف عهدة", custody_use: "استهلاك عهدة" };
const TABS = [["req", "الطلبات"], ["items", "المخزون"], ["custody", "العهدة"], ["logs", "الصرف"], ["waste", "التالف"]];

export async function warehouse(root, user) {
  const write = hasPerm(user, "warehouse_manage");
  let tab = "req"; const statsBox = h("div", { class: "gk-car mini" }), body = h("div", { class: "gk-wh" });
  async function stats() { const s = await api("GET", "/api/wh/stats"); statsBox.replaceChildren(...[["طلبات مفتوحة", s.openRequests, "gold", "orders"], ["تحت الحد الأدنى", s.lowStock, "red", "alert"], ["مصروف اليوم", s.issuedToday, "blue", "box"], ["تالف غير مُرجَع", s.wasteOpen, "violet", "clock"]].map(([l, v, t, i]) => { const n = h("strong", null, "0"); setTimeout(() => countUp(n, v), 100); return h("div", { class: `gk-kpi sm ${t}` }, h("span", { class: "gk-kpi-ico" }, gi(i, 22)), n, h("small", null, l)); })); }

  async function requests() {
    let f = "open"; const list = h("div", { class: "gk-feed" });
    const load = async () => {
      list.replaceChildren(skel(3, true)); const items = await api("GET", `/api/wh/requests?status=${f}`);
      list.replaceChildren(...(items.length ? items.map(r => h("article", { class: "gk-req" },
        h("header", null, h("div", null, h("b", null, `${KIND[r.kind] || r.kind} #${r.id}`), h("small", null, `${r.technicianName}${r.orderId ? ` · بلاغ #${r.orderNumber ?? r.orderId}` : ""} · ${shortTime(r.createdAt)}`)), pill(...REQ[r.status] || [r.status, "gray"])),
        r.report && h("p", { class: "gk-muted" }, r.report),
        h("ul", { class: "gk-lines" }, r.lines.map(l => h("li", null, h("span", null, l.itemName), h("em", null, `${l.issuedQty}/${l.requestedQty}`), l.stock == null ? pill("غير مسجل", "red") : pill(`رصيد ${l.stock}`, l.stock >= l.requestedQty - l.issuedQty ? "green" : "gold")))),
        write && ["requested", "partially_issued"].includes(r.status) && h("div", { class: "gk-decide two" }, btn("رفض", "danger", () => reject(r), "x"), btn("صرف", "gold", () => issue(r), "check")))) : [empty("لا توجد طلبات", "ستظهر هنا طلبات الفنيين لقطع الغيار والعهدة", "box")])); stagger(list);
    };
    const issue = r => { const ins = r.lines.map(l => ({ l, el: numIn(Math.max(0, Math.min(l.requestedQty - l.issuedQty, l.stock ?? 0)), { max: l.requestedQty - l.issuedQty }) }));
      formSheet({ title: `صرف الطلب #${r.id}`, subtitle: r.technicianName, okText: "تأكيد الصرف", fields: ins.map(({ l, el }) => field(`${l.itemName} · المتبقي ${l.requestedQty - l.issuedQty} · الرصيد ${l.stock ?? "غير مسجل"}`, el)), submit: () => api("POST", `/api/wh/requests/${r.id}/issue`, { lines: ins.filter(x => Number(x.el.value) > 0).map(x => ({ lineId: x.l.id, qty: Number(x.el.value) })) }), done: () => { toast("تم الصرف"); load(); stats(); } }); };
    const reject = r => { const why = h("textarea", { placeholder: "سبب الرفض (يظهر للفني)" }); formSheet({ title: `رفض الطلب #${r.id}`, okText: "رفض الطلب", danger: true, fields: field("السبب", why), submit: () => api("POST", `/api/wh/requests/${r.id}/reject`, { reason: why.value }), done: () => { toast("تم الرفض"); load(); stats(); } }); };
    body.replaceChildren(h("div", { class: "gk-sticky sub" }, chips([["open", "المفتوحة"], ["issued", "المصروفة"], ["rejected", "المرفوضة"], ["all", "الكل"]], f, v => { f = v; load(); })), list); await load();
  }

  async function items() {
    let all = await api("GET", "/api/wh/items"), q = ""; const list = h("div", { class: "gk-group-body" });
    const draw = () => { const t = q.toLowerCase(); const rows = all.filter(i => !t || i.name.toLowerCase().includes(t) || (i.sku || "").toLowerCase().includes(t));
      list.replaceChildren(...(rows.length ? rows.map(i => row({ title: i.name, sub: `${i.sku || "بدون كود"} · ${mfmt(i.unitPrice)} جنيه`, lead: h("span", { class: `gk-stock ${!i.active ? "off" : i.low ? "low" : "ok"}` }, fmtNum(i.quantity)), trail: !i.active ? pill("موقوف") : i.low ? pill("منخفض", "red") : pill("متوفر", "green"), onClick: () => detail(i) })) : [empty("لا توجد أصناف", "أضف أول صنف من الزر +", "box")])); stagger(list); };
    const reload = async () => { all = await api("GET", "/api/wh/items"); draw(); stats(); };
    function detail(i) { const s = openSheet({ title: i.name, subtitle: i.sku || "", body: [h("div", { class: "gk-kvs" }, kv("الرصيد", `${i.quantity} ${i.unit}`), kv("الحد الأدنى", i.minQuantity), kv("سعر الوحدة", mfmt(i.unitPrice)), kv("الحالة", i.active ? (i.low ? "منخفض" : "متوفر") : "موقوف")), write && h("div", { class: "gk-acts" }, btn("تعديل الكمية", "gold", () => { s.close(); adjust(i); }, "box"), btn("بيانات الصنف", "", () => { s.close(); edit(i); }, "edit"))] }); }
    function adjust(i) { const mode = h("select", null, h("option", { value: "delta" }, "إضافة / خصم (+/−)"), h("option", { value: "set" }, "تحديد الكمية الفعلية (جرد)")), val = h("input", { type: "number", value: 0, inputmode: "numeric" }), why = h("input", { placeholder: "مثال: توريد جديد، جرد" });
      formSheet({ title: `تعديل كمية: ${i.name}`, subtitle: `الرصيد الحالي ${i.quantity}`, fields: [field("نوع التعديل", mode), field("القيمة", val), field("السبب", why)], submit: () => api("POST", `/api/wh/items/${i.id}/adjust`, { [mode.value]: Number(val.value), reason: why.value }), done: () => { toast("تم التعديل"); reload(); } }); }
    function edit(i) { const f = { name: h("input", { value: i?.name || "" }), sku: h("input", { value: i?.sku || "" }), unit: h("input", { value: i?.unit || "قطعة" }), quantity: numIn(0), minQuantity: numIn(i?.minQuantity ?? 1), unitPrice: numIn(i?.unitPrice ?? 0) }, act = h("input", { type: "checkbox", checked: i ? i.active : true });
      formSheet({ title: i ? "بيانات الصنف" : "صنف جديد", fields: [field("اسم الصنف *", f.name), field("الكود (اختياري)", f.sku), field("الوحدة", f.unit), !i && field("الكمية الافتتاحية", f.quantity), field("الحد الأدنى للتنبيه", f.minQuantity), field("سعر الوحدة", f.unitPrice), i && h("label", { class: "gk-line" }, act, "الصنف نشط")], submit: () => { const b = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value])); if (i) { delete b.quantity; b.active = act.checked; return api("PATCH", `/api/wh/items/${i.id}`, b); } return api("POST", "/api/wh/items", b); }, done: () => { toast("تم الحفظ"); reload(); } }); }
    body.replaceChildren(h("div", { class: "gk-sticky sub" }, searchBox("بحث في الأصناف", v => { q = v; draw(); })), h("section", { class: "gk-group" }, list), write && fab("صنف جديد", "plus", () => edit(null))); draw();
  }

  async function custody() {
    const [list, accts] = await Promise.all([api("GET", "/api/wh/custody"), api("GET", "/api/accounts").catch(() => [])]); const by = {}; list.forEach(c => (by[c.technicianName] ||= []).push(c));
    const adjust = () => { const t = h("select", null, accts.filter(a => a.role === "technician" && !a.disabled).map(a => h("option", { value: a.id }, a.displayName))), item = h("input", { placeholder: "اسم الصنف" }), v = h("input", { type: "number", value: 0 }), mode = h("select", null, h("option", { value: "delta" }, "إضافة / خصم"), h("option", { value: "set" }, "تحديد الرصيد")), why = h("input", { placeholder: "السبب" });
      formSheet({ title: "تعديل عهدة فني", fields: [field("الفني", t), field("الصنف", item), field("النوع", mode), field("القيمة", v), field("السبب", why)], submit: () => api("POST", "/api/wh/custody/adjust", { technicianId: Number(t.value), itemName: item.value, [mode.value]: Number(v.value), reason: why.value }), done: () => { toast("تم التعديل"); custody(); } }); };
    body.replaceChildren(...(Object.keys(by).length ? Object.entries(by).map(([n, rows]) => group(n, ...rows.map(c => row({ title: c.itemName, trail: pill(`${c.quantity} ${c.unit || ""}`, "gold") })))) : [empty("لا توجد عهدة مع الفنيين", "تُصرف العهدة بعد موافقتك على طلب العهدة", "box")]), write && fab("تعديل عهدة", "edit", adjust)); stagger(body);
  }

  async function logs() {
    const l = await api("GET", "/api/wh/issue-logs");
    const ret = x => { const left = x.quantity - x.returnedQty, v = numIn(left, { max: left, min: 1 }); formSheet({ title: `إرجاع للمخزن: ${x.itemName}`, subtitle: `المتاح للإرجاع ${left}`, okText: "إرجاع", fields: field("الكمية", v), submit: () => api("POST", `/api/wh/issue-logs/${x.id}/return`, { qty: Number(v.value) }), done: () => { toast("تم الإرجاع"); logs(); stats(); } }); };
    body.replaceChildren(l.length ? group(null, ...l.map(x => row({ title: `${x.itemName} × ${x.quantity}`, sub: `${KL[x.kind] || x.kind} · ${x.technicianName}${x.orderId ? ` · #${x.orderNumber ?? x.orderId}` : ""} · ${shortTime(x.issuedAt)}${x.returnedQty ? ` · مُرجَع ${x.returnedQty}` : ""}`, trail: write && x.kind !== "custody_use" && x.quantity > x.returnedQty ? btn("إرجاع", "sm", () => ret(x)) : pill(`${mfmt(x.totalCost)}ج`), tone: "" }))) : empty("لا توجد حركات صرف بعد", "", "box")); stagger(body);
  }

  async function waste() {
    const w = await api("GET", "/api/wh/waste");
    const ret = x => { const left = x.quantity - x.returnedQty, v = numIn(left, { max: left, min: 1 }); formSheet({ title: `استلام تالف: ${x.itemName}`, okText: "تأكيد", fields: field("الكمية المستلمة", v), submit: () => api("POST", `/api/wh/waste/${x.id}/return`, { qty: Number(v.value) }), done: () => { toast("تم الاستلام"); waste(); stats(); } }); };
    body.replaceChildren(w.length ? group(null, ...w.map(x => row({ title: `${x.itemName} × ${x.quantity}`, sub: `${x.technicianName}${x.orderId ? ` · #${x.orderNumber ?? x.orderId}` : ""} · ${shortTime(x.createdAt)}${x.notes ? " · " + x.notes : ""}`, trail: write && x.quantity > x.returnedQty ? btn("استلام", "sm", () => ret(x)) : pill(`استُلم ${x.returnedQty}`, "green") }))) : empty("لا يوجد تالف مسجّل", "", "box")); stagger(body);
  }
  const R = { req: requests, items, custody, logs, waste };
  const go = async v => { tab = v; body.replaceChildren(skel(4)); try { await R[v](); } catch (e) { body.replaceChildren(h("div", { class: "gk-err" }, e.message)); } };
  root.replaceChildren(page(statsBox, h("div", { class: "gk-sticky" }, chips(TABS, tab, go)), body)); stats().catch(() => {}); await go(tab);
}
