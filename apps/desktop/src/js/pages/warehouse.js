import { hasPerm, h, icon, api, toast, modal, confirmBox, field, fmtDateTime, fmtNum, fmtMoney, empty, dataTable, statTile, tabs, pageHead } from "../dk.js";

const REQ_STATUS = { requested: ["بانتظار الصرف", "gold"], partially_issued: ["صُرف جزئيًا", "blue"], issued: ["تم الصرف", "green"], rejected: ["مرفوض", "red"] };
const KIND = { spare_part: "قطع غيار لبلاغ", parts: "قطع غيار لبلاغ", custody: "طلب عهدة" };
const badge = ([l, t]) => h("span", { class: `dk-pill ${t}` }, l);
const num = (v, extra = {}) => h("input", { type: "number", min: 0, value: v ?? 0, inputmode: "numeric", ...extra });

export async function warehouse(root, user) {
  const write = hasPerm(user, "warehouse_manage");
  const stats = h("div", { class: "dk-kpistrip" });
  async function refreshStats() { const s = await api("GET", "/api/wh/stats"); stats.replaceChildren(statTile("طلبات مفتوحة", s.openRequests, "orders", "gold"), statTile("أصناف تحت الحد الأدنى", s.lowStock, "alert", "red"), statTile("مصروف اليوم", s.issuedToday, "box", "blue"), statTile("تالف غير مُرجَع", s.wasteOpen, "clock", "violet")); }

  /* ───── الطلبات ───── */
  async function requestsTab(box) {
    let filter = "open";
    const list = h("div"), chips = h("div", { class: "dk-seg" }, [["open", "المفتوحة"], ["issued", "المصروفة"], ["rejected", "المرفوضة"], ["all", "الكل"]].map(([v, l]) => h("button", { class: `chip ${v === filter ? "on" : ""}`, onClick: e => { filter = v; chips.querySelectorAll(".chip").forEach(c => c.classList.toggle("on", c === e.currentTarget)); load(); } }, l)));
    async function load() {
      const items = await api("GET", `/api/wh/requests?status=${filter}`);
      list.replaceChildren(items.length ? items.map(r => h("div", { class: "req-card" },
        h("div", { class: "req-head" }, h("div", null, h("b", null, `${KIND[r.kind] || r.kind} #${r.id}`), h("small", { class: "muted", style: "display:block" }, `${r.technicianName}${r.orderId ? ` · بلاغ #${r.orderNumber ?? r.orderId} (${r.customerName || ""})` : ""} · ${fmtDateTime(r.createdAt)}`)), badge(REQ_STATUS[r.status] || [r.status, "gray"])),
        r.report && h("p", { class: "muted", style: "margin:6px 0" }, r.report),
        dataTable(["الصنف", "مطلوب", "مصروف", "الرصيد بالمخزن"], r.lines.map(l => h("tr", null, h("td", null, l.itemName), h("td", { class: "num" }, l.requestedQty), h("td", { class: "num" }, l.issuedQty), h("td", { class: "num" }, l.stock == null ? h("span", { class: "dk-pill red" }, "غير مسجل") : l.stock)))),
        write && ["requested", "partially_issued"].includes(r.status) && h("div", { class: "actions", style: "margin-top:10px" }, h("button", { class: "dk-btn gold sm", onClick: () => issue(r) }, "صرف"), h("button", { class: "dk-btn danger sm", onClick: () => reject(r) }, "رفض")))) : empty("لا توجد طلبات", "ستظهر هنا طلبات الفنيين لقطع الغيار والعهدة"));
    }
    function issue(r) {
      const ins = r.lines.map(l => ({ l, el: num(Math.max(0, Math.min(l.requestedQty - l.issuedQty, l.stock ?? 0)), { max: l.requestedQty - l.issuedQty }) })), err = h("div", { class: "form-error", hidden: true });
      const m = modal({ title: `صرف الطلب #${r.id}`, subtitle: r.technicianName, body: h("div", null, err, ins.map(({ l, el }) => h("div", { class: "part-row" }, h("div", { class: "grow" }, h("b", null, l.itemName), h("small", { class: "muted", style: "display:block" }, `المتبقي ${l.requestedQty - l.issuedQty} · الرصيد ${l.stock ?? "غير مسجل"}`)), h("div", { style: "width:100px" }, el)))),
        footer: [h("button", { class: "dk-btn ghost", onClick: () => m.close() }, "إلغاء"), h("button", { class: "dk-btn gold", onClick: async e => { e.currentTarget.disabled = true; err.hidden = true; try { await api("POST", `/api/wh/requests/${r.id}/issue`, { lines: ins.filter(x => Number(x.el.value) > 0).map(x => ({ lineId: x.l.id, qty: Number(x.el.value) })) }); toast("تم الصرف"); m.close(); load(); refreshStats(); } catch (x) { err.textContent = x.message; err.hidden = false; e.currentTarget.disabled = false; } } }, "تأكيد الصرف")] });
    }
    function reject(r) {
      const why = h("textarea", { placeholder: "سبب الرفض (يظهر للفني)" }), err = h("div", { class: "form-error", hidden: true });
      const m = modal({ title: `رفض الطلب #${r.id}`, body: h("div", null, err, field("السبب", why)), footer: [h("button", { class: "dk-btn ghost", onClick: () => m.close() }, "إلغاء"), h("button", { class: "dk-btn danger", onClick: async () => { try { await api("POST", `/api/wh/requests/${r.id}/reject`, { reason: why.value }); toast("تم الرفض"); m.close(); load(); refreshStats(); } catch (x) { err.textContent = x.message; err.hidden = false; } } }, "رفض الطلب")] });
    }
    box.replaceChildren(chips, list); await load();
  }

  /* ───── المخزون ───── */
  async function itemsTab(box) {
    const search = h("input", { type: "search", placeholder: "بحث في الأصناف" }), tbody = h("tbody");
    let items = await api("GET", "/api/wh/items");
    const draw = () => { const t = search.value.trim().toLowerCase(); const rows = items.filter(i => !t || i.name.toLowerCase().includes(t) || (i.sku || "").toLowerCase().includes(t)).map(i => h("tr", { class: i.active ? "" : "off" },
      h("td", null, h("b", null, i.name), h("small", null, i.sku || "")), h("td", { class: "num" }, h("b", null, fmtNum(i.quantity)), " ", h("small", { style: "display:inline" }, i.unit)), h("td", { class: "num" }, i.minQuantity), h("td", { class: "num" }, fmtMoney(i.unitPrice)),
      h("td", null, !i.active ? h("span", { class: "dk-pill gray" }, "موقوف") : i.low ? h("span", { class: "dk-pill red" }, "منخفض") : h("span", { class: "dk-pill green" }, "متوفر")),
      write && h("td", null, h("div", { class: "actions" }, h("button", { class: "dk-btn sm", onClick: () => adjust(i) }, "تعديل الكمية"), h("button", { class: "dk-btn sm", onClick: () => edit(i) }, "بيانات")))));
      tbody.replaceChildren(...(rows.length ? rows : [h("tr", null, h("td", { colspan: 6 }, empty("لا توجد أصناف", "أضف أول صنف من زر «صنف جديد»")))])); };
    const reload = async () => { items = await api("GET", "/api/wh/items"); draw(); refreshStats(); };
    search.addEventListener("input", draw);
    function adjust(i) {
      const mode = h("select", null, h("option", { value: "delta" }, "إضافة / خصم (+/−)"), h("option", { value: "set" }, "تحديد الكمية الفعلية (جرد)")), val = h("input", { type: "number", value: 0, inputmode: "numeric" }), why = h("input", { placeholder: "سبب التعديل (مثال: توريد جديد، جرد)" }), err = h("div", { class: "form-error", hidden: true });
      const m = modal({ title: `تعديل كمية: ${i.name}`, subtitle: `الرصيد الحالي ${i.quantity}`, body: h("div", null, err, h("div", { class: "form-grid" }, field("نوع التعديل", mode), field("القيمة", val), field("السبب", why, { wide: true }))), footer: [h("button", { class: "dk-btn ghost", onClick: () => m.close() }, "إلغاء"), h("button", { class: "dk-btn gold", onClick: async () => { try { await api("POST", `/api/wh/items/${i.id}/adjust`, { [mode.value]: Number(val.value), reason: why.value }); toast("تم التعديل"); m.close(); reload(); } catch (x) { err.textContent = x.message; err.hidden = false; } } }, "حفظ")] });
    }
    function edit(i) {
      const f = { name: h("input", { value: i?.name || "" }), sku: h("input", { value: i?.sku || "" }), unit: h("input", { value: i?.unit || "قطعة" }), quantity: num(0), minQuantity: num(i?.minQuantity ?? 1), unitPrice: num(i?.unitPrice ?? 0, { step: "0.01" }) }, err = h("div", { class: "form-error", hidden: true });
      const act = i && h("label", { class: "check", style: "align-self:end" }, h("input", { type: "checkbox", checked: i.active, id: "wh-active" }), "الصنف نشط");
      const m = modal({ title: i ? "بيانات الصنف" : "صنف جديد", body: h("div", null, err, h("div", { class: "form-grid" }, field("اسم الصنف *", f.name), field("الكود (اختياري)", f.sku), field("الوحدة", f.unit), !i && field("الكمية الافتتاحية", f.quantity), field("الحد الأدنى للتنبيه", f.minQuantity), field("سعر الوحدة", f.unitPrice), act)),
        footer: [h("button", { class: "dk-btn ghost", onClick: () => m.close() }, "إلغاء"), h("button", { class: "dk-btn gold", onClick: async () => { const b = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value])); try { if (i) { delete b.quantity; b.active = m.box.querySelector("#wh-active").checked; await api("PATCH", `/api/wh/items/${i.id}`, b); } else await api("POST", "/api/wh/items", b); toast("تم الحفظ"); m.close(); reload(); } catch (x) { err.textContent = x.message; err.hidden = false; } } }, "حفظ")] });
    }
    box.replaceChildren(h("div", { class: "dk-toolbar" }, h("div", { class: "dk-search" }, icon("search", 17), search), write && h("button", { class: "dk-btn gold", onClick: () => edit(null) }, icon("plus", 16), "صنف جديد")),
      h("div", { class: "table-wrap" }, h("table", { class: "tbl" }, h("thead", null, h("tr", null, ["الصنف", "الرصيد", "الحد الأدنى", "السعر", "الحالة", write ? "إجراءات" : ""].map(t => h("th", null, t)))), tbody))); draw();
  }

  /* ───── العهدة ───── */
  async function custodyTab(box) {
    const list = await api("GET", "/api/wh/custody");
    const by = {}; list.forEach(c => (by[c.technicianName] ||= []).push(c));
    const techs = (await api("GET", "/api/accounts").catch(() => [])).filter(a => a.role === "technician" && !a.disabled);
    function adjust() {
      const t = h("select", null, techs.map(a => h("option", { value: a.id }, a.displayName))), item = h("input", { placeholder: "اسم الصنف" }), v = h("input", { type: "number", value: 0 }), mode = h("select", null, h("option", { value: "delta" }, "إضافة / خصم"), h("option", { value: "set" }, "تحديد الرصيد")), why = h("input", { placeholder: "السبب" }), err = h("div", { class: "form-error", hidden: true });
      const m = modal({ title: "تعديل عهدة فني", body: h("div", null, err, h("div", { class: "form-grid" }, field("الفني", t), field("الصنف", item), field("النوع", mode), field("القيمة", v), field("السبب", why, { wide: true }))), footer: [h("button", { class: "dk-btn ghost", onClick: () => m.close() }, "إلغاء"), h("button", { class: "dk-btn gold", onClick: async () => { try { await api("POST", "/api/wh/custody/adjust", { technicianId: Number(t.value), itemName: item.value, [mode.value]: Number(v.value), reason: why.value }); toast("تم التعديل"); m.close(); custodyTab(box); } catch (x) { err.textContent = x.message; err.hidden = false; } } }, "حفظ")] });
    }
    box.replaceChildren(write && h("div", { class: "dk-toolbar" }, h("button", { class: "dk-btn", onClick: adjust }, "تعديل عهدة يدويًا")), Object.keys(by).length ? h("div", { class: "dk-cols" }, Object.entries(by).map(([n, rows]) => h("section", { class: "dk-panel" }, h("div", { class: "dk-panel-head" }, h("h3", null, n)), h("div", { class: "dk-panel-body" }, rows.map(c => h("div", { class: "dk-row" }, h("b", null, c.itemName), h("span", { class: "dk-pill gold num" }, `${c.quantity} ${c.unit || ""}`))))))) : empty("لا توجد عهدة مع الفنيين", "تُصرف العهدة بعد موافقتك على طلب العهدة"));
  }

  /* ───── سجل الصرف ───── */
  async function logsTab(box) {
    const logs = await api("GET", "/api/wh/issue-logs"), KL = { issue: "قطع لبلاغ", parts: "قطع لبلاغ", custody_issue: "صرف عهدة", custody_use: "استهلاك عهدة" };
    function ret(l) {
      const left = l.quantity - l.returnedQty, v = num(left, { max: left, min: 1 }), err = h("div", { class: "form-error", hidden: true });
      const m = modal({ title: `إرجاع للمخزن: ${l.itemName}`, subtitle: `المتاح للإرجاع ${left}`, body: h("div", null, err, field("الكمية", v)), footer: [h("button", { class: "dk-btn ghost", onClick: () => m.close() }, "إلغاء"), h("button", { class: "dk-btn gold", onClick: async () => { try { await api("POST", `/api/wh/issue-logs/${l.id}/return`, { qty: Number(v.value) }); toast("تم الإرجاع"); m.close(); logsTab(box); refreshStats(); } catch (x) { err.textContent = x.message; err.hidden = false; } } }, "إرجاع")] });
    }
    box.replaceChildren(logs.length ? dataTable(["التاريخ", "النوع", "الصنف", "الكمية", "مُرجَع", "الفني", "بلاغ", "التكلفة", ""], logs.map(l => h("tr", null, h("td", null, fmtDateTime(l.issuedAt)), h("td", null, KL[l.kind] || l.kind), h("td", null, l.itemName), h("td", { class: "num" }, l.quantity), h("td", { class: "num" }, l.returnedQty || "—"), h("td", null, l.technicianName), h("td", { class: "num" }, l.orderId ? `#${l.orderNumber ?? l.orderId}` : "—"), h("td", { class: "num" }, fmtMoney(l.totalCost)), h("td", null, write && l.kind !== "custody_use" && l.quantity > l.returnedQty && h("button", { class: "dk-btn sm", onClick: () => ret(l) }, "إرجاع"))))) : empty("لا توجد حركات صرف بعد"));
  }

  /* ───── التالف ───── */
  async function wasteTab(box) {
    const w = await api("GET", "/api/wh/waste");
    function ret(x) {
      const left = x.quantity - x.returnedQty, v = num(left, { max: left, min: 1 }), err = h("div", { class: "form-error", hidden: true });
      const m = modal({ title: `استلام تالف: ${x.itemName}`, body: h("div", null, err, field("الكمية المستلمة", v)), footer: [h("button", { class: "dk-btn ghost", onClick: () => m.close() }, "إلغاء"), h("button", { class: "dk-btn gold", onClick: async () => { try { await api("POST", `/api/wh/waste/${x.id}/return`, { qty: Number(v.value) }); toast("تم الاستلام"); m.close(); wasteTab(box); refreshStats(); } catch (y) { err.textContent = y.message; err.hidden = false; } } }, "تأكيد")] });
    }
    box.replaceChildren(w.length ? dataTable(["التاريخ", "الصنف", "الكمية", "المُستلَم", "الفني", "بلاغ", "ملاحظات", ""], w.map(x => h("tr", null, h("td", null, fmtDateTime(x.createdAt)), h("td", null, x.itemName), h("td", { class: "num" }, x.quantity), h("td", { class: "num" }, x.returnedQty), h("td", null, x.technicianName), h("td", { class: "num" }, x.orderId ? `#${x.orderNumber ?? x.orderId}` : "—"), h("td", { class: "cell-trunc" }, x.notes || "—"), h("td", null, write && x.quantity > x.returnedQty && h("button", { class: "dk-btn sm", onClick: () => ret(x) }, "استلام"))))) : empty("لا يوجد تالف مسجّل"));
  }

  root.replaceChildren(h("div", { class: "dk-page" }, pageHead("المستودع", "المخازن والعهدة", "المخزون وطلبات الفنيين والعهدة والتالف مترابطة مع البلاغات."), stats,
    h("section", { class: "dk-panel" }, h("div", { class: "dk-panel-body" }, tabs([{ id: "req", label: "الطلبات", render: requestsTab }, { id: "items", label: "المخزون", render: itemsTab }, { id: "custody", label: "عهدة الفنيين", render: custodyTab }, { id: "logs", label: "سجل الصرف", render: logsTab }, { id: "waste", label: "التالف", render: wasteTab }])))));
  refreshStats().catch(() => {});
}
