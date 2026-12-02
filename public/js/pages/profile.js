import { h, api, toast, modal, field } from "../ui.js";

export function avatar(user, className = "avatar") {
  return user?.avatarUrl
    ? h("img", { class: `${className} avatar-photo`, src: user.avatarUrl, alt: `صورة ${user.displayName || "المستخدم"}`, loading: "lazy" })
    : h("span", { class: className, "aria-label": user?.displayName || "المستخدم" }, String(user?.displayName || "م").trim().slice(0, 1));
}

export function editProfilePhoto(user, onSaved = () => {}) {
  const picker = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp", class: "avatar-picker" });
  const preview = h("div", { class: "avatar-preview" }, avatar(user, "avatar xl"));
  const err = h("div", { class: "form-error", hidden: true });
  let file = null, objectUrl = null, m;
  picker.addEventListener("change", () => {
    err.hidden = true; file = picker.files?.[0] || null;
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 3 * 1024 * 1024) {
      file = null; picker.value = ""; err.textContent = "اختر صورة JPG أو PNG أو WebP حتى 3 ميجابايت"; err.hidden = false; return;
    }
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(file);
    preview.replaceChildren(h("img", { class: "avatar xl avatar-photo", src: objectUrl, alt: "معاينة الصورة" }));
  });
  const save = h("button", { class: "btn gold", onClick: async e => {
    if (!file) return toast("اختر الصورة أولًا", "err");
    e.currentTarget.disabled = true; err.hidden = true;
    try {
      const imageBase64 = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error("تعذرت قراءة الصورة")); reader.readAsDataURL(file); });
      const result = await api("POST", "/api/me/avatar", { imageBase64 });
      const updated = { ...user, avatarUrl: result.avatarUrl };
      onSaved(updated); toast("تم تحديث صورتك الشخصية"); m.close();
    } catch (error) { err.textContent = error.message; err.hidden = false; e.currentTarget.disabled = false; }
  } }, "حفظ الصورة");
  m = modal({ title: "صورتك الشخصية", subtitle: user.displayName, body: h("div", { class: "profile-editor" }, preview, err, field("اختر صورة (JPG أو PNG أو WebP، حتى 3 ميجابايت)", picker), h("small", { class: "muted" }, "ستظهر صورتك لزملائك في قائمة المحادثات والواجهة.")), footer: [h("button", { class: "btn ghost", onClick: () => m.close() }, "إلغاء"), save], onClose: () => { if (objectUrl) URL.revokeObjectURL(objectUrl); } });
}
