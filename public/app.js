/* =====================================================================
   MediTrace — single-page application
   ===================================================================== */

const state = { user: null, current: null, demoMode: false, demoLoginEnabled: false, privacyNoticeVersion: "2026-12-20", summaryViewVersionId: null };

/* ------------------------------ tiny helpers ------------------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function readCookie(name) {
  const hit = document.cookie.split("; ").find((part) => part.startsWith(name + "="));
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : "";
}

async function csrfToken() {
  let token = readCookie("mt_csrf");
  if (!token) {
    // The server issues the CSRF cookie on /auth/me. Fetch it once if missing.
    try {
      await fetch("/api/v1/auth/me", { credentials: "same-origin" });
    } catch {
      /* offline; the request below will report the problem */
    }
    token = readCookie("mt_csrf");
  }
  return token;
}

async function api(path, options = {}) {
  const opts = { credentials: "same-origin", ...options };
  if (opts.body && !(opts.body instanceof FormData)) {
    opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    opts.body = JSON.stringify(opts.body);
  }
  const method = String(opts.method || "GET").toUpperCase();
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    const token = await csrfToken();
    opts.headers = { ...(opts.headers || {}), "X-CSRF-Token": token };
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new ApiError("Cannot reach the server. Please check your connection and try again.", 0);
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    const message = data?.error || "Something went wrong. Please try again.";
    throw new ApiError(data?.requestId && res.status >= 500 ? `${message} (reference: ${data.requestId})` : message, res.status);
  }
  return data;
}

const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21.2l7.8-7.8 1-1a5.5 5.5 0 0 0 0-7.8z"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/>',
  clipboard: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M9 12h6M9 16h6"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  menu: '<line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/>',
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  search: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  alert: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
  back: '<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>',
  refresh: '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.5 9a9 9 0 0 1 14.9-3.4L23 10M1 14l4.6 4.4A9 9 0 0 0 20.5 15"/>',
  camera: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
  mic: '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>',
  info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
  stethoscope: '<path d="M4 3v6a5 5 0 0 0 10 0V3"/><path d="M9 14v3a5 5 0 0 0 10 0v-2"/><circle cx="19" cy="12" r="2"/>',
};

function icon(name, size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.info}</svg>`;
}

const ROLES = ["admin", "doctor", "reviewer", "patient"];
const DOC_TYPES = ["Lab Report", "Prescription", "Imaging", "Discharge Summary", "Consultation Note", "Other"];
const BLOOD_GROUPS = ["", "A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"];

const roleLabel = (r) => ({ admin: "Administrator", doctor: "Doctor", reviewer: "Reviewer", patient: "Patient" }[r] || "User");
const statusLabel = (s) => (s === "pending" ? "Pending" : s === "approved" ? "Approved" : s === "rejected" ? "Rejected" : s);
const statusBadge = (s) => `<span class="badge badge-${esc(s)}">${esc(statusLabel(s))}</span>`;
const roleBadge = (r) => `<span class="badge badge-role-${esc(r)}">${esc(roleLabel(r))}</span>`;
const accountBadge = (s) => `<span class="badge badge-${esc(s)}">${esc(s === "active" ? "Active" : "Suspended")}</span>`;

function initials(name) {
  return String(name || "?")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("");
}

function fmtDate(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function fmtDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function fmtBytes(n) {
  if (!n && n !== 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function ageFromDob(dob) {
  if (!dob) return "";
  const d = new Date(dob);
  if (isNaN(d.getTime())) return "";
  const now = new Date();
  let age = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--;
  return age >= 0 ? `${age} yrs` : "";
}

const patientCode = (id) => `MT-${String(id).padStart(4, "0")}`;
const todayInput = () => new Date().toISOString().slice(0, 10);

function options(values, selected, labels) {
  return values
    .map((v) => `<option value="${esc(v)}" ${String(v) === String(selected ?? "") ? "selected" : ""}>${esc(labels ? labels[v] : v || "—")}</option>`)
    .join("");
}

const guard = (fn) => async (...args) => {
  try {
    await fn(...args);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return sessionExpired();
    toast(err.message || "Something went wrong. Please try again.", "error");
  }
};

/* ------------------------------ toast / modal ------------------------ */
function toast(message, type = "success") {
  const root = $("#toast-root");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = `${icon(type === "error" ? "alert" : "check", 17)}<span>${esc(message)}</span>`;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateX(12px)";
    el.style.transition = "all .2s";
    setTimeout(() => el.remove(), 220);
  }, 3600);
}

function openModal({ title, subtitle = "", body = "", submitLabel = "Save", cancelLabel = "Cancel", danger = false, wide = false, hideSubmit = false, onMount, onSubmit, onClose }) {
  const root = $("#modal-root");
  const lastFocused = document.activeElement;
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.innerHTML = `
    <div class="modal ${wide ? "wide" : ""}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head">
        <div><h3>${esc(title)}</h3>${subtitle ? `<p>${esc(subtitle)}</p>` : ""}</div>
        <button type="button" class="modal-close" data-close aria-label="Close dialog">${icon("x")}</button>
      </div>
      <form id="modal-form" novalidate>
        <div id="modal-body">${body}</div>
        <div class="form-error" id="modal-error" role="alert"></div>
        ${
          hideSubmit
            ? ""
            : `<div class="modal-actions">
                 <button type="button" class="btn btn-outline" data-close>${esc(cancelLabel)}</button>
                 <button type="submit" class="btn ${danger ? "btn-danger" : "btn-primary"}">${esc(submitLabel)}</button>
               </div>`
        }
      </form>
    </div>`;
  root.appendChild(overlay);
  document.body.classList.add("modal-open");
  let closed = false;
  const onKey = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === "Tab") {
      // Keep keyboard focus inside the open dialog.
      const items = $$('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])', overlay).filter(
        (el) => el.offsetParent !== null || el === document.activeElement
      );
      if (!items.length) return;
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === firstEl || !overlay.contains(document.activeElement))) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    }
  };
  function close() {
    if (closed) return;
    closed = true;
    overlay.remove();
    document.removeEventListener("keydown", onKey);
    if (!root.querySelector(".modal-overlay")) document.body.classList.remove("modal-open");
    if (lastFocused && document.body.contains(lastFocused)) {
      try {
        lastFocused.focus();
      } catch {
        /* element is no longer focusable */
      }
    }
    onClose?.();
  }
  document.addEventListener("keydown", onKey);
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close();
  });
  $$("[data-close]", overlay).forEach((b) => b.addEventListener("click", close));
  const form = $("#modal-form", overlay);
  const errEl = $("#modal-error", overlay);
  const submitBtn = $('button[type="submit"]', overlay);
  const showErr = (m) => {
    errEl.textContent = m;
    errEl.classList.add("show");
  };
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!onSubmit) return close();
    errEl.classList.remove("show");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.dataset.label = submitBtn.textContent;
      submitBtn.textContent = "Please wait…";
    }
    try {
      await onSubmit({ form, close, showErr, overlay });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        close();
        sessionExpired();
        return;
      }
      showErr(err.message || "Something went wrong. Please try again.");
    } finally {
      if (submitBtn && document.body.contains(submitBtn)) {
        submitBtn.disabled = false;
        submitBtn.textContent = submitBtn.dataset.label || "Save";
      }
    }
  });
  onMount?.({ overlay, form, close, showErr });
  const first = $("input:not([type=hidden]):not([disabled]):not([type=radio]):not([type=checkbox]), select, textarea", overlay);
  if (first) setTimeout(() => first.focus(), 30);
  return { close, overlay, form };
}

function confirmDialog({ title, message, confirmLabel = "Confirm", danger = true }) {
  return new Promise((resolve) => {
    let answered = false;
    openModal({
      title,
      body: `<p class="text-sm muted" style="margin:0;line-height:1.6">${esc(message)}</p>`,
      submitLabel: confirmLabel,
      danger,
      onSubmit: async ({ close }) => {
        answered = true;
        close();
        resolve(true);
      },
      onClose: () => {
        if (!answered) resolve(false);
      },
    });
  });
}

/* ------------------------------ reusable UI -------------------------- */
function pageHead(title, sub, actions = "") {
  return `<div class="page-head"><div><h1>${esc(title)}</h1><p>${esc(sub)}</p></div>${actions ? `<div class="page-actions">${actions}</div>` : ""}</div>`;
}

function statCard(iconName, tone, label, value, hint = "") {
  return `<div class="stat-card">
    <span class="stat-icon tone-${tone}">${icon(iconName, 21)}</span>
    <div><div class="stat-label">${esc(label)}</div><div class="stat-value">${esc(String(value))}</div>${hint ? `<div class="stat-hint">${esc(hint)}</div>` : ""}</div>
  </div>`;
}

function emptyState(iconName, title, text, actionHtml = "") {
  return `<div class="empty-state">
    <span class="empty-ico">${icon(iconName, 24)}</span>
    <h4>${esc(title)}</h4>
    <p>${esc(text)}</p>
    ${actionHtml}
  </div>`;
}

function barChart(items) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return `<div class="bar-chart">${items
    .map(
      (i) => `<div class="bar-col">
        <div class="bar-track"><div class="bar-fill ${i.cls}" style="height:${Math.max(5, Math.round((i.value / max) * 100))}%"></div></div>
        <span class="bar-value">${esc(String(i.value))}</span>
        <span class="bar-label">${esc(i.label)}</span>
      </div>`
    )
    .join("")}</div>`;
}

function donutChart(items) {
  const total = items.reduce((s, i) => s + i.value, 0);
  const R = 54;
  const C = 2 * Math.PI * R;
  let offset = 0;
  const segs = items
    .filter((i) => i.value > 0)
    .map((i) => {
      const frac = i.value / (total || 1);
      const seg = `<circle cx="70" cy="70" r="${R}" fill="none" stroke="${i.color}" stroke-width="16" stroke-dasharray="${(frac * C).toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-offset * C).toFixed(2)}" />`;
      offset += frac;
      return seg;
    })
    .join("");
  const legend = items
    .map(
      (i) => `<div class="legend-item"><span class="dot" style="background:${i.color}"></span><span class="lg-label">${esc(i.label)}</span><span class="lg-value">${esc(String(i.value))}</span></div>`
    )
    .join("");
  return `<div class="donut-wrap">
    <div class="donut">
      <svg viewBox="0 0 140 140" aria-hidden="true"><circle cx="70" cy="70" r="${R}" fill="none" stroke="#eef3f3" stroke-width="16" />${segs}</svg>
      <div class="donut-center"><strong>${esc(String(total))}</strong><span>total</span></div>
    </div>
    <div class="legend">${legend}</div>
  </div>`;
}

const ACTION_META = {
  login: { label: "Signed in", tone: "teal", icon: "lock" },
  logout: { label: "Signed out", tone: "slate", icon: "logout" },
  login_failed: { label: "Failed sign-in", tone: "red", icon: "alert" },
  login_blocked: { label: "Blocked sign-in", tone: "red", icon: "alert" },
  user_created: { label: "User created", tone: "violet", icon: "user" },
  user_updated: { label: "User updated", tone: "violet", icon: "edit" },
  patient_created: { label: "Patient registered", tone: "blue", icon: "heart" },
  patient_registered: { label: "Patient account created", tone: "blue", icon: "user" },
  patient_updated: { label: "Patient updated", tone: "blue", icon: "edit" },
  record_created: { label: "Record created", tone: "teal", icon: "clipboard" },
  record_updated: { label: "Record updated", tone: "teal", icon: "edit" },
  record_deleted: { label: "Record deleted", tone: "red", icon: "trash" },
  document_uploaded: { label: "Document uploaded", tone: "amber", icon: "upload" },
  document_reviewed: { label: "Document reviewed", tone: "green", icon: "shield" },
  document_downloaded: { label: "Document accessed", tone: "slate", icon: "download" },
  document_deleted: { label: "Document removed", tone: "red", icon: "trash" },
  profile_updated: { label: "Profile updated", tone: "teal", icon: "user" },
  password_changed: { label: "Password changed", tone: "teal", icon: "lock" },
  system_seeded: { label: "Workspace created", tone: "slate", icon: "info" },
  admin_bootstrapped: { label: "Admin created", tone: "violet", icon: "shield" },
  consent_updated: { label: "Consent updated", tone: "teal", icon: "shield" },
  data_exported: { label: "Data exported", tone: "blue", icon: "download" },
  retention_updated: { label: "Retention updated", tone: "violet", icon: "clock" },
  retention_purged: { label: "Retention cleanup", tone: "slate", icon: "trash" },
  audit_verified: { label: "Audit verified", tone: "green", icon: "shield" },
  backup_created: { label: "Backup created", tone: "slate", icon: "download" },
  data_request_created: { label: "Data request raised", tone: "blue", icon: "shield" },
  data_request_updated: { label: "Data request updated", tone: "violet", icon: "shield" },
  documents_reencrypted: { label: "Documents re-encrypted", tone: "teal", icon: "lock" },
};
const actionMeta = (a) => ACTION_META[a] || { label: String(a || "Action").replace(/_/g, " "), tone: "slate", icon: "activity" };

function activityList(logs) {
  if (!logs || !logs.length) return emptyState("activity", "No activity yet", "Actions will appear here as they happen.");
  return `<ul class="activity-list">${logs
    .map((l) => {
      const m = actionMeta(l.action);
      return `<li class="activity-item">
        <span class="activity-dot tone-${m.tone}">${icon(m.icon, 15)}</span>
        <div class="activity-body">
          <div class="a-top"><strong>${esc(l.actor_name)}</strong> · ${esc(m.label)}${l.details && !["login", "logout"].includes(l.action) ? ` — <span class="muted">${esc(l.details)}</span>` : ""}</div>
          <div class="a-meta">${fmtDateTime(l.created_at)}${l.actor_role ? ` · ${esc(roleLabel(l.actor_role))}` : ""}</div>
        </div>
      </li>`;
    })
    .join("")}</ul>`;
}

function previewLink(d) {
  return `<a class="btn btn-outline btn-sm" target="_blank" rel="noopener" href="/api/v1/documents/${d.id}/download?inline=1">${icon("eye", 15)} Preview</a>`;
}
function downloadLink(d) {
  return `<a class="btn btn-outline btn-sm" href="/api/v1/documents/${d.id}/download">${icon("download", 15)} Download</a>`;
}

/* ------------------------------ auth screen -------------------------- */
const DEMO_ROLES = [
  { role: "Administrator", key: "admin", desc: "Operations and oversight" },
  { role: "Doctor", key: "doctor", desc: "Clinical care and verification" },
  { role: "Patient", key: "patient", desc: "Personal health records" },
  { role: "Reviewer", key: "reviewer", desc: "Document review" },
];

function renderAuth(mode = "login", notice = "") {
  document.body.classList.remove("nav-open");
  document.title = "Sign in · MediTrace";
  const app = $("#app");
  app.innerHTML = `
    <div class="auth-shell">
      <section class="auth-hero">
        <div class="brand-mark"><span class="brand-icon" aria-hidden="true">+</span> MediTrace<span class="brand-dot" aria-hidden="true">.</span></div>
        <div>
          <h1>Clear records. Trusted care.</h1>
          <p>One secure workspace for medical records, document verification and patient access.</p>
          <ul class="hero-points">
            <li><span class="point-icon">${icon("heart", 16)}</span><div><strong>Patients first</strong>Every patient sees their own verified health history.</div></li>
            <li><span class="point-icon">${icon("shield", 16)}</span><div><strong>Reviewed documents</strong>Clinical files are checked by an independent reviewer.</div></li>
            <li><span class="point-icon">${icon("lock", 16)}</span><div><strong>Strict access control</strong>Each role sees only what it needs to do its work.</div></li>
            <li><span class="point-icon">${icon("clipboard", 16)}</span><div><strong>Accountable by design</strong>Every sensitive action is recorded in the audit log.</div></li>
          </ul>
        </div>
        <div class="hero-foot">Role-based access · Full audit trail · Secure sessions</div>
      </section>
      <section class="auth-panel">
        <div class="auth-card">
          <div class="auth-tabs" role="tablist">
            <button type="button" role="tab" data-tab="login">Sign in</button>
            <button type="button" role="tab" data-tab="register">Create patient account</button>
          </div>
          ${notice ? `<div class="info-banner" style="margin-bottom:16px">${icon("info", 17)}<span>${esc(notice)}</span></div>` : ""}
          <div id="auth-body"></div>
          ${
            state.demoLoginEnabled
              ? `<div class="demo-box">
                  <h4>Try MediTrace Demo</h4>
                  <div class="demo-grid">
                    ${DEMO_ROLES.map(
                      (a) => `<button type="button" class="demo-btn" data-demologin="${esc(a.key)}"><strong>${esc(a.role)}</strong><span>${esc(a.desc)}</span></button>`
                    ).join("")}
                  </div>
                </div>`
              : ""
          }
        </div>
      </section>
    </div>`;

  const body = $("#auth-body");
  let currentMode = mode;
  const setTabs = () => $$("[data-tab]", app).forEach((b) => b.classList.toggle("active", b.dataset.tab === currentMode));

  const renderForm = () => {
    if (currentMode === "login") {
      body.innerHTML = `
        <h2>Welcome back</h2>
        <p class="auth-sub">Sign in to access your secure workspace.</p>
        <form id="login-form" novalidate>
          <div class="field">
            <label for="login-email">Email address</label>
            <input id="login-email" name="email" type="email" autocomplete="username" placeholder="you@example.com" required />
          </div>
          <div class="field">
            <label for="login-pass">Password</label>
            <input id="login-pass" name="password" type="password" autocomplete="current-password" placeholder="Enter your password" required />
          </div>
          <div class="form-error" id="login-error" role="alert"></div>
          <button class="btn btn-primary" style="width:100%;margin-top:6px" type="submit">Sign in</button>
        </form>`;
      $("#login-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const errEl = $("#login-error");
        errEl.classList.remove("show");
        const btn = $('button[type="submit"]', e.target);
        btn.disabled = true;
        btn.textContent = "Signing in…";
        try {
          const { user } = await api("/api/v1/auth/login", { method: "POST", body: { email: fd.get("email"), password: fd.get("password") } });
          enterApp(user);
        } catch (err) {
          errEl.textContent = err.message;
          errEl.classList.add("show");
          btn.disabled = false;
          btn.textContent = "Sign in";
        }
      });
    } else {
      body.innerHTML = `
        <h2>Create your patient account</h2>
        <p class="auth-sub">Your personal health record is created with your account. Staff accounts are created by an administrator.</p>
        <form id="reg-form" novalidate>
          <div class="field">
            <label for="reg-name">Full name</label>
            <input id="reg-name" name="name" type="text" autocomplete="name" placeholder="e.g. Priya Sharma" required />
          </div>
          <div class="field">
            <label for="reg-email">Email address</label>
            <input id="reg-email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required />
          </div>
          <div class="field">
            <label for="reg-phone">Phone number (optional)</label>
            <input id="reg-phone" name="phone" type="tel" autocomplete="tel" placeholder="+91 ..." />
          </div>
          <div class="field">
            <label for="reg-dob">Date of birth (optional)</label>
            <input id="reg-dob" name="dob" type="date" autocomplete="bday" />
            <span class="hint">For patients under 18, a parent or guardian must provide their details and consent.</span>
          </div>
          <div class="field">
            <label for="reg-guardian">Parent / guardian name (under 18 only)</label>
            <input id="reg-guardian" name="guardian_name" type="text" placeholder="Guardian's full name" />
          </div>
          <div class="field">
            <label for="reg-guardian-rel">Guardian relation</label>
            <input id="reg-guardian-rel" name="guardian_relation" type="text" placeholder="e.g. Mother, Father, Legal guardian" />
          </div>
          <div class="field">
            <label for="reg-guardian-contact">Guardian contact</label>
            <input id="reg-guardian-contact" name="guardian_contact" type="text" placeholder="Phone or email" />
          </div>
          <div class="field">
            <label for="reg-pass">Password</label>
            <input id="reg-pass" name="password" type="password" autocomplete="new-password" placeholder="At least 8 characters" required />
          </div>
          <div class="field">
            <label class="check-item"><input id="reg-consent-data" type="checkbox" checked /><span>I have read the privacy notice (version ${esc(state.privacyNoticeVersion)}) and consent to MediTrace processing my personal and health data to run the service. *</span></label>
            <label class="check-item"><input id="reg-consent-share" type="checkbox" checked /><span>I consent to sharing my health record with the doctors assigned to my care. You can withdraw this later.</span></label>
            <span class="hint">Your choices and the notice version are recorded with your account and can be changed in Privacy &amp; Consent.</span>
          </div>
          <div class="form-error" id="reg-error" role="alert"></div>
          <button class="btn btn-primary" style="width:100%;margin-top:6px" type="submit">Create account</button>
        </form>`;
      $("#reg-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const errEl = $("#reg-error");
        errEl.classList.remove("show");
        const btn = $('button[type="submit"]', e.target);
        btn.disabled = true;
        btn.textContent = "Creating account…";
        try {
          const { user } = await api("/api/v1/auth/register", {
            method: "POST",
            body: {
              name: fd.get("name"),
              email: fd.get("email"),
              phone: fd.get("phone"),
              password: fd.get("password"),
              dob: fd.get("dob"),
              guardian_name: fd.get("guardian_name"),
              guardian_relation: fd.get("guardian_relation"),
              guardian_contact: fd.get("guardian_contact"),
              notice_version: state.privacyNoticeVersion,
              consent: {
                data_processing: $("#reg-consent-data").checked,
                care_sharing: $("#reg-consent-share").checked,
              },
            },
          });
          enterApp(user);
        } catch (err) {
          errEl.textContent = err.message;
          errEl.classList.add("show");
          btn.disabled = false;
          btn.textContent = "Create account";
        }
      });
    }
  };

  setTabs();
  renderForm();

  $$("[data-tab]", app).forEach((b) =>
    b.addEventListener("click", () => {
      currentMode = b.dataset.tab;
      setTabs();
      renderForm();
    })
  );
  let demoLoggingIn = false;
  $$("[data-demologin]", app).forEach((b) =>
    b.addEventListener("click", async () => {
      if (demoLoggingIn) return;
      const role = b.dataset.demologin;
      demoLoggingIn = true;
      const all = $$("[data-demologin]", app);
      all.forEach((btn) => { btn.disabled = true; });
      const span = b.querySelector("span");
      const originalDesc = span ? span.textContent : "";
      if (span) span.textContent = "Signing in…";
      try {
        const { user } = await api("/api/v1/auth/demo-login", { method: "POST", body: { role } });
        enterApp(user);
      } catch (err) {
        console.error(err);
        toast(err.message || "Demo login failed.", "error");
      } finally {
        demoLoggingIn = false;
        all.forEach((btn) => { btn.disabled = false; });
        if (span) span.textContent = originalDesc;
      }
    })
  );
}

/* ------------------------------ shell -------------------------------- */
function navItems(role) {
  const items = [{ name: "dashboard", label: "Dashboard", icon: "grid" }];
  if (role === "admin") {
    items.push({ name: "users", label: "Users", icon: "users" }, { name: "patients", label: "Patients", icon: "heart" }, { name: "documents", label: "Documents", icon: "file" }, { name: "requests", label: "Data Requests", icon: "shield" }, { name: "audit", label: "Audit Log", icon: "shield" });
  }
  if (role === "doctor") {
    items.push({ name: "patients", label: "My Patients", icon: "heart" }, { name: "records", label: "Medical Records", icon: "clipboard" }, { name: "documents", label: "Documents", icon: "file" }, { name: "summary", label: "Summary", icon: "clipboard" });
  }
  if (role === "reviewer") items.push({ name: "documents", label: "Verification Queue", icon: "shield" });
  if (role === "patient") items.push({ name: "records", label: "My Records", icon: "clipboard" }, { name: "documents", label: "My Documents", icon: "file" }, { name: "summary", label: "Summary", icon: "clipboard" }, { name: "privacy", label: "Privacy & Consent", icon: "shield" });
  items.push({ name: "profile", label: "Profile", icon: "user" });
  return items;
}

function renderShell() {
  const u = state.user;
  const nav = navItems(u.role);
  $("#app").innerHTML = `
    <div class="layout">
      <a class="skip-link" href="#view" data-action="skip-main">Skip to main content</a>
      <div class="sidebar-overlay" data-action="close-nav"></div>
      <aside class="sidebar" aria-label="Main navigation">
        <div class="side-brand"><span class="brand-mark"><span class="brand-icon" aria-hidden="true">+</span> MediTrace<span class="brand-dot" aria-hidden="true">.</span></span></div>
        <div class="side-role">
          <div class="sr-name">${esc(u.name)}</div>
          <div class="sr-role">${esc(roleLabel(u.role))}${u.specialization ? ` · ${esc(u.specialization)}` : ""}</div>
        </div>
        <nav class="nav" id="nav">
          <div class="nav-label">Workspace</div>
          ${nav.map((n) => `<a href="#/${n.name}" data-route="${n.name}">${icon(n.icon, 18)}<span>${esc(n.label)}</span></a>`).join("")}
        </nav>
        <div class="side-foot">
          <span class="avatar">${esc(initials(u.name))}</span>
          <div class="who"><strong>${esc(u.name)}</strong><span>${esc(u.email)}</span></div>
          <button class="icon-btn" data-action="logout" title="Sign out" aria-label="Sign out">${icon("logout")}</button>
        </div>
      </aside>
      <div class="main">
        <header class="topbar">
          <button class="menu-btn" data-action="toggle-nav" aria-label="Open navigation menu">${icon("menu")}</button>
          <div>
            <div class="topbar-title" id="page-title">Dashboard</div>
            <div class="topbar-sub" id="page-sub">${new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</div>
          </div>
          <div class="topbar-right">
            <span class="role-pill role-pill">${esc(roleLabel(u.role))}</span>
            <button class="btn btn-outline btn-sm" data-action="logout">${icon("logout", 15)} Sign out</button>
          </div>
        </header>
        <main class="content" id="view" tabindex="-1"></main>
      </div>
    </div>`;

  // Assign (not add) the handler so repeated logins never stack listeners.
  $("#app").onclick = (e) => {
    const navLink = e.target.closest("#nav a");
    if (navLink) document.body.classList.remove("nav-open");
    const actionEl = e.target.closest("[data-action]");
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === "skip-main") {
      e.preventDefault();
      document.body.classList.remove("nav-open");
      $("#view")?.focus();
      return;
    }
    if (action === "toggle-nav") document.body.classList.toggle("nav-open");
    if (action === "close-nav") document.body.classList.remove("nav-open");
    if (action === "logout") doLogout();
  };
}

async function doLogout() {
  try {
    await api("/api/v1/auth/logout", { method: "POST" });
  } catch {
    /* still sign out locally */
  }
  state.user = null;
  $("#modal-root").innerHTML = "";
  if (location.hash && location.hash !== "#/login") location.hash = "#/login";
  renderAuth("login");
}

function enterApp(user) {
  state.user = user;
  document.body.classList.remove("nav-open");
  renderShell();
  const target = "#/dashboard";
  if (!location.hash || location.hash === "#/" || location.hash.startsWith("#/login")) {
    // Changing the hash fires hashchange, which runs the router. If the hash is
    // already the dashboard, no event fires, so run the router directly.
    if (location.hash === target) router();
    else location.hash = target;
  } else {
    router();
  }
}

function sessionExpired() {
  state.user = null;
  $("#modal-root").innerHTML = "";
  renderAuth("login", "Your session has ended. Please sign in again.");
}

const setView = (html) => {
  const view = $("#view");
  view.innerHTML = `<div class="page">${html}</div>`;
};

/* ------------------------------ patients modal ----------------------- */
async function openPatientForm(patient, onDone) {
  const isAdmin = state.user.role === "admin";
  let doctors = [];
  let patientUsers = [];
  let linkedIds = new Set();
  if (isAdmin) {
    const [dRes, uRes, pRes] = await Promise.all([api("/api/v1/doctors"), api("/api/v1/users?role=patient"), api("/api/v1/patients")]);
    doctors = dRes.doctors;
    patientUsers = uRes.users;
    linkedIds = new Set(pRes.patients.map((p) => p.user_id).filter(Boolean));
    if (patient?.user_id) linkedIds.delete(patient.user_id);
  }
  const p = patient || {};
  const selectedDoctors = new Set(p.doctor_ids || []);

  const body = `
    <div class="field">
      <label for="pf-name">Full name *</label>
      <input id="pf-name" name="full_name" type="text" value="${esc(p.full_name || "")}" placeholder="Patient's full name" required />
    </div>
    <div class="form-grid">
      <div class="field"><label for="pf-dob">Date of birth</label><input id="pf-dob" name="dob" type="date" value="${esc(p.dob || "")}" /></div>
      <div class="field"><label for="pf-gender">Gender</label><select id="pf-gender" name="gender">${options(["", "Male", "Female", "Other"], p.gender || "", { "": "Select…", Male: "Male", Female: "Female", Other: "Other" })}</select></div>
      <div class="field"><label for="pf-blood">Blood group</label><select id="pf-blood" name="blood_group">${options(BLOOD_GROUPS, p.blood_group || "", { "": "Unknown" })}</select></div>
      <div class="field"><label for="pf-phone">Phone</label><input id="pf-phone" name="phone" type="tel" value="${esc(p.phone || "")}" placeholder="+91 ..." /></div>
      <div class="field span-2"><label for="pf-address">Address</label><input id="pf-address" name="address" type="text" value="${esc(p.address || "")}" placeholder="Street, city" /></div>
      <div class="field span-2"><label for="pf-emergency">Emergency contact</label><input id="pf-emergency" name="emergency_contact" type="text" value="${esc(p.emergency_contact || "")}" placeholder="Name · phone number" /></div>
      <div class="field"><label for="pf-guardian-name">Parent / guardian name</label><input id="pf-guardian-name" name="guardian_name" type="text" value="${esc(p.guardian_name || "")}" placeholder="Required for patients under 18" /></div>
      <div class="field"><label for="pf-guardian-rel">Guardian relation</label><input id="pf-guardian-rel" name="guardian_relation" type="text" value="${esc(p.guardian_relation || "")}" placeholder="e.g. Mother" /></div>
      <div class="field span-2"><label for="pf-guardian-contact">Guardian contact</label><input id="pf-guardian-contact" name="guardian_contact" type="text" value="${esc(p.guardian_contact || "")}" placeholder="Phone or email" /></div>
      ${
        isAdmin
          ? `<div class="field span-2">
              <label>Assigned doctors</label>
              <div class="checks">
                ${
                  doctors.length
                    ? doctors.map((d) => `<label class="check-item"><input type="checkbox" name="doctor_ids" value="${d.id}" ${selectedDoctors.has(d.id) ? "checked" : ""}/><span>${esc(d.name)}${d.specialization ? ` · <span class="muted">${esc(d.specialization)}</span>` : ""}</span></label>`).join("")
                    : `<span class="muted text-sm">No active doctors available.</span>`
                }
              </div>
            </div>
            <div class="field span-2">
              <label for="pf-user">Linked patient portal account</label>
              <select id="pf-user" name="user_id">
                <option value="">No linked account</option>
                ${patientUsers
                  .filter((u) => !linkedIds.has(u.id) || u.id === p.user_id)
                  .map((u) => `<option value="${u.id}" ${u.id === p.user_id ? "selected" : ""}>${esc(u.name)} · ${esc(u.email)}</option>`)
                  .join("")}
              </select>
              <span class="hint">The patient can view this record when their account is linked.</span>
            </div>`
          : ""
      }
    </div>`;

  openModal({
    title: patient ? "Edit patient details" : "Register a new patient",
    subtitle: patient ? `${patient.full_name} · ${patientCode(patient.id)}` : "Create a health record for a new patient.",
    body,
    submitLabel: patient ? "Save changes" : "Register patient",
    wide: true,
    onSubmit: async ({ form, close }) => {
      const fd = new FormData(form);
      const payload = {
        full_name: fd.get("full_name"),
        dob: fd.get("dob"),
        gender: fd.get("gender"),
        blood_group: fd.get("blood_group"),
        phone: fd.get("phone"),
        address: fd.get("address"),
        emergency_contact: fd.get("emergency_contact"),
        guardian_name: fd.get("guardian_name"),
        guardian_relation: fd.get("guardian_relation"),
        guardian_contact: fd.get("guardian_contact"),
      };
      if (isAdmin) {
        payload.doctor_ids = $$('input[name="doctor_ids"]:checked', form).map((i) => Number(i.value));
        payload.user_id = fd.get("user_id") ? Number(fd.get("user_id")) : null;
      }
      if (patient) {
        await api(`/api/v1/patients/${patient.id}`, { method: "PATCH", body: payload });
        toast("Patient details saved.");
      } else {
        await api("/api/v1/patients", { method: "POST", body: payload });
        toast("Patient registered.");
      }
      close();
      onDone?.();
    },
  });
}

/* ------------------------------ record modal ------------------------- */
function openRecordModal({ patientId, patientName, patientOptions = null, record = null, onDone }) {
  const r = record || {};
  const body = `
    ${
      patientOptions
        ? `<div class="field"><label for="rm-patient">Patient *</label><select id="rm-patient" name="patient_id">${options(
            patientOptions.map((p) => p.id),
            patientId || "",
            Object.fromEntries(patientOptions.map((p) => [p.id, `${p.full_name} · ${patientCode(p.id)}`]))
          )}</select></div>`
        : `<input type="hidden" name="patient_id" value="${esc(patientId)}" />`
    }
    <div class="field"><label for="rm-title">Record title *</label><input id="rm-title" name="title" type="text" value="${esc(r.title || "")}" placeholder="e.g. Cardiology follow-up" required /></div>
    <div class="form-grid">
      <div class="field"><label for="rm-date">Visit date *</label><input id="rm-date" name="visit_date" type="date" value="${esc(r.visit_date || todayInput())}" required /></div>
      <div class="field"><label for="rm-diagnosis">Diagnosis</label><input id="rm-diagnosis" name="diagnosis" type="text" value="${esc(r.diagnosis || "")}" placeholder="e.g. Stable hypertension" /></div>
      <div class="field span-2"><label for="rm-notes">Clinical notes</label><textarea id="rm-notes" name="notes" placeholder="Observations, advice and follow-up plan">${esc(r.notes || "")}</textarea></div>
    </div>`;

  openModal({
    title: record ? "Edit medical record" : "New medical record",
    subtitle: patientName ? `Patient: ${patientName}` : "Add a clinical note for this visit.",
    body,
    submitLabel: record ? "Save changes" : "Create record",
    wide: true,
    onSubmit: async ({ form, close }) => {
      const fd = new FormData(form);
      const payload = {
        patient_id: Number(fd.get("patient_id")),
        title: fd.get("title"),
        visit_date: fd.get("visit_date"),
        diagnosis: fd.get("diagnosis"),
        notes: fd.get("notes"),
      };
      if (record) {
        await api(`/api/v1/records/${record.id}`, { method: "PATCH", body: payload });
        toast("Record updated.");
      } else {
        await api("/api/v1/records", { method: "POST", body: payload });
        toast("Record created.");
      }
      close();
      onDone?.();
    },
  });
}

/* ------------------------------ upload modal ------------------------- */
async function openUploadModal({ patients, presetPatientId = null, onDone }) {
  if (!patients?.length) {
    toast("Register or get assigned to a patient before uploading documents.", "error");
    return;
  }
  const selected = presetPatientId || patients[0].id;
  const records = await api(`/api/v1/records?patient_id=${selected}`).then((r) => r.records).catch(() => []);

  const body = `
    <div class="field">
      <label for="um-patient">Patient *</label>
      <select id="um-patient" name="patient_id" ${presetPatientId ? "disabled" : ""}>
        ${options(patients.map((p) => p.id), selected, Object.fromEntries(patients.map((p) => [p.id, `${p.full_name} · ${patientCode(p.id)}`])))}
      </select>
      ${presetPatientId ? `<input type="hidden" name="patient_id" value="${selected}" />` : ""}
    </div>
    <div class="field">
      <label for="um-record">Linked medical record (optional)</label>
      <select id="um-record" name="record_id">
        <option value="">Not linked to a specific visit</option>
        ${records.map((r) => `<option value="${r.id}">${esc(r.title)} · ${fmtDate(r.visit_date)}</option>`).join("")}
      </select>
    </div>
    <div class="field"><label for="um-title">Document title *</label><input id="um-title" name="title" type="text" placeholder="e.g. Blood test report — December" required /></div>
    <div class="field"><label for="um-type">Document type *</label><select id="um-type" name="doc_type">${options(DOC_TYPES, "Lab Report")}</select></div>
    <div class="field">
      <label for="um-file">File *</label>
      <input id="um-file" name="file" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp" required />
      <span class="hint">PDF, PNG, JPEG or WebP. Maximum size 10 MB. The document goes to a reviewer for verification.</span>
    </div>`;

  openModal({
    title: "Upload medical document",
    subtitle: "The document will be marked as pending until a reviewer verifies it.",
    body,
    submitLabel: "Upload for verification",
    wide: true,
    onMount: ({ overlay }) => {
      const patientSel = $("#um-patient", overlay);
      const recordSel = $("#um-record", overlay);
      patientSel?.addEventListener("change", async () => {
        recordSel.innerHTML = `<option value="">Loading records…</option>`;
        try {
          const res = await api(`/api/v1/records?patient_id=${patientSel.value}`);
          recordSel.innerHTML = `<option value="">Not linked to a specific visit</option>${res.records.map((r) => `<option value="${r.id}">${esc(r.title)} · ${fmtDate(r.visit_date)}</option>`).join("")}`;
        } catch {
          recordSel.innerHTML = `<option value="">Not linked to a specific visit</option>`;
        }
      });
    },
    onSubmit: async ({ form, close }) => {
      const fd = new FormData(form);
      const file = fd.get("file");
      if (!file || !file.name) throw new ApiError("Please choose a file to upload.", 400);
      const payload = new FormData();
      payload.append("patient_id", fd.get("patient_id"));
      payload.append("record_id", fd.get("record_id") || "");
      payload.append("title", fd.get("title"));
      payload.append("doc_type", fd.get("doc_type"));
      payload.append("file", file);
      await api("/api/v1/documents", { method: "POST", body: payload });
      toast("Document uploaded and sent for verification.");
      close();
      onDone?.();
    },
  });
}

/* ------------------------------ smart scan quality ------------------- */
function assessImageQuality(canvas) {
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext("2d");
  const data = ctx.getImageData(0, 0, w, h).data;
  let sum = 0, sumSq = 0, n = w * h;
  for (let i = 0; i < data.length; i += 4) {
    const g = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    sum += g; sumSq += g * g;
  }
  const mean = sum / n;
  const variance = sumSq / n - mean * mean;
  // Laplacian-ish blur estimate via simple gradient
  let grad = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      const g = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      const gx = Math.abs(g - (0.299 * data[i - 4] + 0.587 * data[i - 3] + 0.114 * data[i - 2]));
      grad += gx;
    }
  }
  const sharpness = grad / (n);
  if (mean < 40) return { ok: false, reason: "Image is too dark. Please retake." };
  if (mean > 230) return { ok: false, reason: "Image is too bright/blank. Please retake." };
  if (variance < 200) return { ok: false, reason: "Image appears blank or uniform. Please photograph a document." };
  if (sharpness < 4) return { ok: false, reason: "Image is blurry. Please retake." };
  return { ok: true, reason: "Document appears readable." };
}

/* ------------------------------ smart scan modal --------------------- */
async function openSmartScanModal({ patients, onDone }) {
  if (!patients?.length) {
    toast("Register or get assigned to a patient before scanning documents.", "error");
    return;
  }
  const selected = patients[0].id;
  // state for scanned pages: array of { canvas, rotation }
  const pages = [];
  let stream = null;
  let facingMode = "environment";

  const body = `
    <div class="field"><label for="ss-patient">Patient *</label><select id="ss-patient">${patients.map((p) => `<option value="${p.id}">${esc(p.full_name)} · ${patientCode(p.id)}</option>`).join("")}</select></div>
    <div class="field"><label for="ss-type">Document type *</label><select id="ss-type">${options(DOC_TYPES, "Lab Report")}</select></div>
    <div class="field"><label for="ss-title">Document title *</label><input id="ss-title" type="text" placeholder="e.g. Scanned report" required /></div>
    <div class="field">
      <label>Camera</label>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
        <button type="button" class="btn btn-primary btn-sm" id="ss-open-cam">${icon("camera",14)} Open camera</button>
        <button type="button" class="btn btn-secondary btn-sm" id="ss-switch-cam">${icon("refresh",14)} Switch camera</button>
        <button type="button" class="btn btn-secondary btn-sm" id="ss-capture">${icon("camera",14)} Capture page</button>
        <button type="button" class="btn btn-secondary btn-sm" id="ss-stop-cam">Stop camera</button>
      </div>
      <video id="ss-video" autoplay playsinline style="width:100%;max-height:320px;background:#000;border-radius:8px;display:none"></video>
      <div id="ss-cam-msg" class="muted text-sm"></div>
    </div>
    <div class="field">
      <label>Upload existing image</label>
      <input id="ss-file" type="file" accept="image/png,image/jpeg,image/webp" multiple />
    </div>
    <div class="field">
      <label>Captured pages (<span id="ss-count">0</span>)</label>
      <div id="ss-thumbs" style="display:flex;gap:8px;flex-wrap:wrap"></div>
    </div>
    <div class="field">
      <label>Enhancement</label>
      <div style="display:flex;gap:12px;flex-wrap:wrap">
        <label class="muted text-sm">Brightness <input type="range" id="ss-bright" min="50" max="150" value="100" /></label>
        <label class="muted text-sm">Contrast <input type="range" id="ss-contrast" min="50" max="150" value="100" /></label>
      </div>
    </div>
  `;

  openModal({
    title: "Smart Scan",
    subtitle: "Capture or upload medical document pages, then upload securely.",
    body,
    submitLabel: "Upload scanned document",
    wide: true,
    onClose: () => { if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; } },
    onMount: ({ overlay }) => {
      const video = $("#ss-video", overlay);
      const msg = $("#ss-cam-msg", overlay);
      const thumbs = $("#ss-thumbs", overlay);
      const countEl = $("#ss-count", overlay);

      function renderThumbs() {
        thumbs.innerHTML = pages.map((p, i) => `
          <div style="position:relative;border:1px solid var(--border);border-radius:6px;padding:4px">
            <img src="${p.canvas.toDataURL('image/png')}" style="width:90px;height:120px;object-fit:contain;transform:rotate(${p.rotation}deg)" />
            <div class="muted text-sm" style="text-align:center">Page ${i + 1}</div>
            <div style="display:flex;gap:4px;justify-content:center;margin-top:4px">
              <button type="button" class="btn btn-secondary btn-sm" data-rot="${i}">Rotate</button>
              <button type="button" class="btn btn-danger btn-sm" data-del="${i}">Delete</button>
              ${i > 0 ? `<button type="button" class="btn btn-secondary btn-sm" data-up="${i}">Up</button>` : ""}
              ${i < pages.length - 1 ? `<button type="button" class="btn btn-secondary btn-sm" data-down="${i}">Down</button>` : ""}
            </div>
          </div>`).join("");
        countEl.textContent = pages.length;
        thumbs.querySelectorAll("[data-rot]").forEach((b) => b.addEventListener("click", () => { pages[Number(b.dataset.rot)].rotation = (pages[Number(b.dataset.rot)].rotation + 90) % 360; renderThumbs(); }));
        thumbs.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => { pages.splice(Number(b.dataset.del), 1); renderThumbs(); }));
        thumbs.querySelectorAll("[data-up]").forEach((b) => b.addEventListener("click", () => { const i = Number(b.dataset.up); if (i > 0) { [pages[i-1], pages[i]] = [pages[i], pages[i-1]]; renderThumbs(); } }));
        thumbs.querySelectorAll("[data-down]").forEach((b) => b.addEventListener("click", () => { const i = Number(b.dataset.down); if (i < pages.length - 1) { [pages[i], pages[i+1]] = [pages[i+1], pages[i]]; renderThumbs(); } }));
      }

      async function startCam() {
        try {
          if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facingMode } } });
          video.srcObject = stream;
          video.style.display = "block";
          msg.textContent = "Camera active.";
        } catch (e) {
          msg.textContent = e.name === "NotAllowedError" ? "Camera permission denied." : "Camera unavailable.";
          video.style.display = "none";
        }
      }
      $("#ss-open-cam", overlay).addEventListener("click", startCam);
      $("#ss-switch-cam", overlay).addEventListener("click", () => { facingMode = facingMode === "environment" ? "user" : "environment"; startCam(); });
      $("#ss-stop-cam", overlay).addEventListener("click", () => { if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; } video.style.display = "none"; msg.textContent = "Camera stopped."; });
      $("#ss-capture", overlay).addEventListener("click", () => {
        if (!stream) { msg.textContent = "Open the camera first."; return; }
        const c = document.createElement("canvas");
        c.width = video.videoWidth || 640;
        c.height = video.videoHeight || 480;
        const ctx = c.getContext("2d");
        ctx.drawImage(video, 0, 0, c.width, c.height);
        // apply enhancement
        const bright = Number($("#ss-bright", overlay).value) / 100;
        const contrast = Number($("#ss-contrast", overlay).value) / 100;
        if (bright !== 1 || contrast !== 1) {
          const img = ctx.getImageData(0, 0, c.width, c.height);
          for (let i = 0; i < img.data.length; i += 4) {
            for (let j = 0; j < 3; j++) {
              let v = img.data[i + j];
              v = (v - 128) * contrast + 128;
              v = v * bright;
              img.data[i + j] = Math.max(0, Math.min(255, v));
            }
          }
          ctx.putImageData(img, 0, 0);
        }
        pages.push({ canvas: c, rotation: 0 });
        renderThumbs();
      });
      $("#ss-file", overlay).addEventListener("change", async (e) => {
        for (const f of e.target.files) {
          const img = new Image();
          const url = URL.createObjectURL(f);
          await new Promise((res) => { img.onload = res; img.src = url; });
          const c = document.createElement("canvas");
          c.width = img.width; c.height = img.height;
          c.getContext("2d").drawImage(img, 0, 0);
          pages.push({ canvas: c, rotation: 0 });
          URL.revokeObjectURL(url);
        }
        renderThumbs();
      });
      renderThumbs();
    },
    onSubmit: async ({ close }) => {
      if (!pages.length) throw new ApiError("Capture at least one page.", 400);
      for (let i = 0; i < pages.length; i++) {
        const q = assessImageQuality(pages[i].canvas);
        if (!q.ok) throw new ApiError(`Page ${i + 1}: ${q.reason}`, 400);
      }
      const overlay = document.querySelector(".modal-overlay");
      const patientId = Number($("#ss-patient", overlay).value);
      const docType = $("#ss-type", overlay).value;
      const title = $("#ss-title", overlay).value.trim();
      if (title.length < 2) throw new ApiError("Document title is required.", 400);
      // Build a single PDF if multiple pages, else upload first page as PNG
      let blob, fileName, mime;
      if (pages.length === 1) {
        blob = await new Promise((res) => pages[0].canvas.toBlob(res, "image/png"));
        fileName = "scanned.png";
        mime = "image/png";
      } else {
        // Generate PDF with one page per captured image (JPEG embedded)
        const jpegBytes = [];
        for (const p of pages) {
          // rotate
          const c = document.createElement("canvas");
          const rot = p.rotation % 360;
          if (rot === 90 || rot === 270) { c.width = p.canvas.height; c.height = p.canvas.width; }
          else { c.width = p.canvas.width; c.height = p.canvas.height; }
          const ctx = c.getContext("2d");
          ctx.translate(c.width / 2, c.height / 2);
          ctx.rotate((rot * Math.PI) / 180);
          ctx.drawImage(p.canvas, -p.canvas.width / 2, -p.canvas.height / 2);
          const dataUrl = c.toDataURL("image/jpeg", 0.92);
          const b64 = dataUrl.split(",")[1];
          const bin = atob(b64);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          jpegBytes.push(arr);
        }
        const pdfBytes = buildPdfFromJpegs(jpegBytes);
        if (!pdfBytes) throw new ApiError("Could not generate the PDF. Please retry.", 500);
        blob = new Blob([pdfBytes], { type: "application/pdf" });
        fileName = "scanned.pdf";
        mime = "application/pdf";
      }
      const fd = new FormData();
      fd.append("patient_id", String(patientId));
      fd.append("record_id", "");
      fd.append("title", title);
      fd.append("doc_type", docType);
      fd.append("file", new File([blob], fileName, { type: mime }));
      await api("/api/v1/documents", { method: "POST", body: fd });
      // stop camera
      if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
      toast("Scanned document uploaded for verification.");
      close();
      onDone?.();
    },
  });
}

function jpegDimensions(bytes) {
  // Parse SOF marker to get width/height.
  if (!bytes || bytes.length < 10) return { w: 0, h: 0 };
  let i = 2;
  while (i < bytes.length - 9) {
    if (bytes[i] !== 0xff) { i++; continue; }
    const marker = bytes[i + 1];
    if (marker === 0xc0 || marker === 0xc2) {
      const h = (bytes[i + 5] << 8) | bytes[i + 6];
      const w = (bytes[i + 7] << 8) | bytes[i + 8];
      if (w > 0 && h > 0) return { w, h };
    }
    if (marker === 0xd8 || marker === 0xd9) { i++; continue; }
    const segLen = (bytes[i + 2] << 8) | bytes[i + 3];
    if (segLen < 2) { i++; continue; }
    i += 2 + segLen;
  }
  return { w: 0, h: 0 };
}

function concatBytes(arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) { out.set(a, off); off += a.length; }
  return out;
}

function strBytes(s) { return new TextEncoder().encode(s); }

function buildPdfFromJpegs(jpegArrays) {
  // Binary-safe minimal PDF with one page per JPEG, preserving aspect ratio.
  if (!Array.isArray(jpegArrays) || jpegArrays.length === 0) return null;
  for (const j of jpegArrays) {
    if (!j || j.length < 100) return null;
  }
  const PAGE_W = 612, PAGE_H = 792;
  const objs = [];
  objs.push({ num: 1, data: strBytes("<< /Type /Catalog /Pages 2 0 R >>") });
  const pageObjNums = [], contentObjNums = [], imageObjNums = [];
  let next = 3;
  for (let i = 0; i < jpegArrays.length; i++) {
    imageObjNums.push(next++);
    contentObjNums.push(next++);
    pageObjNums.push(next++);
  }
  const kids = pageObjNums.map((n) => `${n} 0 R`).join(" ");
  objs.push({ num: 2, data: strBytes(`<< /Type /Pages /Kids [${kids}] /Count ${jpegArrays.length} >>`) });

  for (let i = 0; i < jpegArrays.length; i++) {
    const imgNum = imageObjNums[i];
    const contentNum = contentObjNums[i];
    const pageNum = pageObjNums[i];
    const jpeg = jpegArrays[i];
    const dims = jpegDimensions(jpeg);
    const iw = dims.w || 640, ih = dims.h || 480;
    // scale to fit page preserving aspect ratio
    const scale = Math.min(PAGE_W / iw, PAGE_H / ih);
    const dw = iw * scale, dh = ih * scale;
    const tx = (PAGE_W - dw) / 2, ty = (PAGE_H - dh) / 2;
    const content = `q\n${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${tx.toFixed(2)} ${ty.toFixed(2)} cm\n/Img${i} Do\nQ\n`;
    // image XObject
    const header = strBytes(`<< /Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
    const footer = strBytes("\nendstream");
    const imgData = concatBytes([header, jpeg, footer]);
    objs.push({ num: imgNum, data: imgData });
    objs.push({ num: contentNum, data: strBytes(`<< /Length ${content.length} >>\nstream\n${content}endstream`) });
    objs.push({ num: pageNum, data: strBytes(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /XObject << /Img${i} ${imgNum} 0 R >> >> /Contents ${contentNum} 0 R >>`) });
  }
  objs.sort((a, b) => a.num - b.num);
  // Build final bytes with xref offsets
  const parts = [];
  const offsetMap = {};
  let pdf = strBytes("%PDF-1.4\n");
  // We'll accumulate into a single Uint8Array via array of chunks
  const chunks = [strBytes("%PDF-1.4\n")];
  let currentLen = chunks[0].length;
  for (const o of objs) {
    offsetMap[o.num] = currentLen;
    const objBytes = concatBytes([strBytes(`${o.num} 0 obj\n`), o.data, strBytes("\nendobj\n")]);
    chunks.push(objBytes);
    currentLen += objBytes.length;
  }
  const xrefPos = currentLen;
  const maxNum = objs[objs.length - 1].num;
  let xref = `xref\n0 ${maxNum + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= maxNum; n++) {
    if (offsetMap[n] != null) xref += `${String(offsetMap[n]).padStart(10, "0")} 00000 n \n`;
    else xref += "0000000000 65535 f \n";
  }
  const trailer = `trailer\n<< /Size ${maxNum + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  chunks.push(strBytes(xref + trailer));
  return concatBytes(chunks);
}

/* ------------------------------ voice helpers ------------------------ */
function speechSupported() {
  return !!(window.SpeechRecognition || window.webkitSpeechRecognition);
}
function createRecognizer(lang) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  const r = new SR();
  r.lang = lang;
  r.interimResults = true;
  r.continuous = true;
  r.maxAlternatives = 1;
  return r;
}

/* ------------------------------ voice dictation modal ---------------- */
async function openVoiceDictationModal({ patients, onDone }) {
  if (!patients?.length) { toast("No patients available.", "error"); return; }
  const body = `
    <div class="field"><label for="vd-patient">Patient *</label><select id="vd-patient">${patients.map((p) => `<option value="${p.id}">${esc(p.full_name)} · ${patientCode(p.id)}</option>`).join("")}</select></div>
    <div class="field"><label for="vd-lang">Language</label><select id="vd-lang"><option value="en-US">English</option><option value="te-IN">Telugu</option><option value="hi-IN">Hindi</option></select></div>
    <div class="field">
      <label>Microphone</label>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn btn-primary btn-sm" id="vd-start">${icon("mic",14)} Start</button>
        <button type="button" class="btn btn-secondary btn-sm" id="vd-stop">Stop</button>
        <button type="button" class="btn btn-secondary btn-sm" id="vd-clear">Clear</button>
      </div>
      <div id="vd-status" class="muted text-sm" style="margin-top:6px">Idle.</div>
    </div>
    <div class="field"><label for="vd-transcript">Transcript</label><textarea id="vd-transcript" rows="6" placeholder="Speak or type..."></textarea></div>
    <div id="vd-result" class="muted text-sm"></div>
  `;
  openModal({
    title: "Voice Clinical Dictation",
    subtitle: "Capture speech, review, and save a structured clinical note.",
    body, submitLabel: "Structure with AI", wide: true,
    onMount: ({ overlay }) => {
      const status = $("#vd-status", overlay);
      const ta = $("#vd-transcript", overlay);
      let rec = null;
      let active = false;
      $("#vd-start", overlay).addEventListener("click", () => {
        if (!speechSupported()) { status.textContent = "Speech recognition not supported in this browser."; return; }
        const lang = $("#vd-lang", overlay).value;
        rec = createRecognizer(lang);
        if (!rec) { status.textContent = "Speech recognition unavailable."; return; }
        active = true;
        let baseText = ta.value;
        rec.onresult = (e) => {
          let finalTxt = "";
          let interim = "";
          for (let i = e.resultIndex; i < e.results.length; i++) {
            if (e.results[i].isFinal) finalTxt += e.results[i][0].transcript;
            else interim += e.results[i][0].transcript;
          }
          if (finalTxt) {
            baseText = baseText ? baseText + " " + finalTxt : finalTxt;
            ta.value = baseText;
          }
          status.textContent = interim ? "Listening: " + interim : "Recording...";
        };
        rec.onerror = (e) => { if (e.error !== "no-speech") status.textContent = "Error: " + e.error; };
        rec.onend = () => {
          if (active) {
            try { rec.start(); status.textContent = "Recording... (restarted)"; } catch (e) { active = false; status.textContent = "Stopped."; }
          } else {
            status.textContent = "Stopped.";
          }
        };
        try { rec.start(); status.textContent = "Recording..."; } catch (e) { status.textContent = "Could not start: " + e.message; }
      });
      $("#vd-stop", overlay).addEventListener("click", () => { active = false; if (rec) { rec.stop(); rec = null; status.textContent = "Stopped."; } });
      $("#vd-clear", overlay).addEventListener("click", () => { ta.value = ""; });
    },
    onSubmit: async ({ overlay, close }) => {
      const patientId = Number($("#vd-patient", overlay).value);
      const lang = $("#vd-lang", overlay).value.split("-")[0];
      const transcript = $("#vd-transcript", overlay).value.trim();
      if (!transcript) throw new ApiError("Transcript is required.", 400);
      const res = await api("/api/v1/voice/dictate", { method: "POST", body: { patient_id: patientId, language: lang, transcript } });
      const note = res.json.note || {};
      const resultEl = $("#vd-result", overlay);
      if (resultEl) {
        resultEl.innerHTML = `<pre style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify(note, null, 2))}</pre>`;
      }
      toast("Structured note generated. Review before saving.");
    },
  });
}

/* ------------------------------ patient voice assistant -------------- */
function openVoiceAssistantModal(patientId) {
  const body = `
    <div class="field"><label for="va-lang">Language</label><select id="va-lang"><option value="en-US">English</option><option value="te-IN">Telugu</option><option value="hi-IN">Hindi</option></select></div>
    <div class="field">
      <label>Microphone</label>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn btn-primary btn-sm" id="va-start">${icon("mic",14)} Start</button>
        <button type="button" class="btn btn-secondary btn-sm" id="va-stop">Stop</button>
      </div>
      <div id="va-status" class="muted text-sm" style="margin-top:6px">Idle.</div>
    </div>
    <div class="field"><label for="va-question">Question</label><textarea id="va-question" rows="3" placeholder="Speak or type your question..."></textarea></div>
    <div id="va-answer" class="muted text-sm"></div>
  `;
  openModal({
    title: "Voice Medical Record Assistant",
    subtitle: "Ask questions about your authorized medical history.",
    body, submitLabel: "Ask", wide: true,
    onMount: ({ overlay }) => {
      const status = $("#va-status", overlay);
      const ta = $("#va-question", overlay);
      let rec = null;
      let active = false;
      $("#va-start", overlay).addEventListener("click", () => {
        if (!speechSupported()) { status.textContent = "Speech recognition not supported."; return; }
        const lang = $("#va-lang", overlay).value;
        rec = createRecognizer(lang);
        if (!rec) { status.textContent = "Unavailable."; return; }
        active = true;
        let baseText = ta.value;
        rec.onresult = (e) => {
          let finalTxt = "";
          let interim = "";
          for (let i = e.resultIndex; i < e.results.length; i++) {
            if (e.results[i].isFinal) finalTxt += e.results[i][0].transcript;
            else interim += e.results[i][0].transcript;
          }
          if (finalTxt) {
            baseText = baseText ? baseText + " " + finalTxt : finalTxt;
            ta.value = baseText;
          }
          status.textContent = interim ? "Listening: " + interim : "Recording...";
        };
        rec.onerror = (e) => { if (e.error !== "no-speech") status.textContent = "Error: " + e.error; };
        rec.onend = () => {
          if (active) {
            try { rec.start(); status.textContent = "Recording... (restarted)"; } catch (e) { active = false; status.textContent = "Stopped."; }
          } else {
            status.textContent = "Stopped.";
          }
        };
        try { rec.start(); status.textContent = "Recording..."; } catch (e) { status.textContent = "Could not start: " + e.message; }
      });
      $("#va-stop", overlay).addEventListener("click", () => { active = false; if (rec) { rec.stop(); rec = null; status.textContent = "Stopped."; } });
    },
    onSubmit: async ({ overlay }) => {
      const lang = $("#va-lang", overlay).value.split("-")[0];
      const question = $("#va-question", overlay).value.trim();
      if (!question) throw new ApiError("Question is required.", 400);
      const res = await api("/api/v1/voice/ask", { method: "POST", body: { language: lang, question } });
      const a = res.json.answer || {};
      const ansEl = $("#va-answer", overlay);
      if (ansEl) {
        ansEl.innerHTML = `<div style="white-space:pre-wrap">${esc(a.answer || "")}</div>` +
          (a.sources?.length ? `<div class="muted text-sm" style="margin-top:8px">Sources: ${esc(a.sources.join(", "))}</div>` : "") +
          (a.missing_information?.length ? `<div class="muted text-sm">Missing: ${esc(a.missing_information.join(", "))}</div>` : "") +
          `<div class="muted text-sm">${esc(a.disclaimer || "")}</div>`;
      }
      // optional TTS
      if (window.speechSynthesis && a.answer) {
        const u = new SpeechSynthesisUtterance(a.answer);
        u.lang = $("#va-lang", overlay).value;
        window.speechSynthesis.speak(u);
      }
    },
  });
}

/* ------------------------------ voice report modal ------------------- */
async function openVoiceReportModal(patientId) {
  // Load existing reports
  let reports = [];
  try {
    const r = await api(`/api/v1/patients/${patientId}/voice-reports`);
    reports = r.json.reports || [];
  } catch (e) { reports = []; }
  const historyHtml = reports.length
    ? reports.map((rep) => `<div class="card" style="margin-bottom:8px"><div class="card-sub">${esc(rep.submitted_at || rep.created_at)} · ${esc(rep.language)} · ${esc(rep.review_status)}</div><div style="white-space:pre-wrap;font-size:13px;margin-top:6px">${esc(rep.edited_transcript || rep.transcript)}</div>${rep.review_notes ? `<div class="muted text-sm" style="margin-top:6px">Doctor note: ${esc(rep.review_notes)}</div>` : ""}</div>`).join("")
    : `<div class="muted text-sm">No reports yet.</div>`;
  const body = `
    <div class="field"><label for="vr-lang">Language</label><select id="vr-lang"><option value="en">English</option><option value="te">Telugu</option><option value="hi">Hindi</option></select></div>
    <div class="field">
      <label>Microphone</label>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn btn-primary btn-sm" id="vr-start">${icon("mic",14)} Start</button>
        <button type="button" class="btn btn-secondary btn-sm" id="vr-stop">Stop</button>
      </div>
      <div id="vr-status" class="muted text-sm" style="margin-top:6px">Idle.</div>
    </div>
    <div class="field"><label for="vr-transcript">Your health report (editable)</label><textarea id="vr-transcript" rows="6" placeholder="Speak or type your health information..."></textarea></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
      <button type="button" class="btn btn-secondary btn-sm" id="vr-structure">Structure with AI</button>
    </div>
    <div id="vr-structured" class="muted text-sm"></div>
    <div class="info-banner" style="margin-top:8px">${icon("shield",17)}<span>Patient-reported information — not clinically verified.</span></div>
    <hr class="divider" />
    <div class="card-title" style="margin-bottom:6px">Previous reports</div>
    <div id="vr-history">${historyHtml}</div>
  `;
  openModal({
    title: "Voice Health Reporting",
    subtitle: "Report your health information. It will be saved as patient-reported (not clinically verified).",
    body, submitLabel: "Submit report", wide: true,
    onMount: ({ overlay }) => {
      const status = $("#vr-status", overlay);
      const ta = $("#vr-transcript", overlay);
      const structuredEl = $("#vr-structured", overlay);
      let rec = null;
      let active = false;
      let structuredData = null;
      let aiStatus = "not_requested";
      $("#vr-start", overlay).addEventListener("click", () => {
        const langMap = { en: "en-US", te: "te-IN", hi: "hi-IN" };
        const lang = langMap[$("#vr-lang", overlay).value] || "en-US";
        if (!speechSupported()) { status.textContent = "Speech recognition not supported."; return; }
        rec = createRecognizer(lang);
        if (!rec) { status.textContent = "Unavailable."; return; }
        active = true;
        let baseText = ta.value;
        rec.onresult = (e) => {
          let finalTxt = "";
          let interim = "";
          for (let i = e.resultIndex; i < e.results.length; i++) {
            if (e.results[i].isFinal) finalTxt += e.results[i][0].transcript;
            else interim += e.results[i][0].transcript;
          }
          if (finalTxt) {
            baseText = baseText ? baseText + " " + finalTxt : finalTxt;
            ta.value = baseText;
          }
          status.textContent = interim ? "Listening: " + interim : "Recording...";
        };
        rec.onerror = (e) => { if (e.error !== "no-speech") status.textContent = "Error: " + e.error; };
        rec.onend = () => {
          if (active) {
            try { rec.start(); status.textContent = "Recording... (restarted)"; } catch (e) { active = false; status.textContent = "Stopped."; }
          } else {
            status.textContent = "Stopped.";
          }
        };
        try { rec.start(); status.textContent = "Recording..."; } catch (e) { status.textContent = "Could not start: " + e.message; }
      });
      $("#vr-stop", overlay).addEventListener("click", () => { active = false; if (rec) { rec.stop(); rec = null; status.textContent = "Stopped."; } });
      $("#vr-structure", overlay).addEventListener("click", guard(async () => {
        const transcript = ta.value.trim();
        if (!transcript) { toast("Enter a report first.", "error"); return; }
        const lang = $("#vr-lang", overlay).value;
        try {
          const res = await api("/api/v1/voice/structure-report", { method: "POST", body: { language: lang, transcript } });
          structuredData = res.json.structured;
          aiStatus = "success";
          if (structuredEl) structuredEl.innerHTML = `<pre style="white-space:pre-wrap;font-size:12px">${esc(JSON.stringify(structuredData, null, 2))}</pre>`;
          toast("Structured preview ready. Review before submitting.");
        } catch (err) {
          aiStatus = "failed";
          if (err instanceof ApiError && err.status === 401) return sessionExpired();
          toast(err.message || "Structuring failed. You can still submit the transcript.", "error");
        }
      }));
      // store state on overlay for submit
      overlay._vr = { ta, getTranscript: () => ta.value.trim(), getEdited: () => ta.value.trim(), getStructured: () => structuredData, getAiStatus: () => aiStatus, getLang: () => $("#vr-lang", overlay).value };
    },
    onSubmit: async ({ overlay, close }) => {
      const st = overlay._vr;
      const transcript = st.getTranscript();
      if (!transcript) throw new ApiError("Transcript is required.", 400);
      await api("/api/v1/voice/report", { method: "POST", body: {
        language: st.getLang(),
        transcript,
        edited_transcript: st.getEdited(),
        structured: st.getStructured(),
        ai_status: st.getAiStatus(),
      } });
      toast("Report submitted. It is patient-reported and not clinically verified.");
      close();
    },
  });
}

/* ------------------------------ voice reports review (doctor) --------- */
async function openVoiceReportsReviewModal(patientId) {
  let reports = [];
  try {
    const r = await api(`/api/v1/patients/${patientId}/voice-reports`);
    reports = r.json.reports || [];
  } catch (e) { reports = []; }
  const listHtml = reports.length
    ? reports.map((rep) => `<div class="card" style="margin-bottom:10px">
        <div class="card-sub">${esc(rep.submitted_at || rep.created_at)} · ${esc(rep.language)} · ${esc(rep.review_status)}</div>
        <div style="white-space:pre-wrap;font-size:13px;margin-top:6px">${esc(rep.edited_transcript || rep.transcript)}</div>
        ${rep.structured_json ? `<details style="margin-top:6px"><summary class="muted text-sm">Structured</summary><pre style="white-space:pre-wrap;font-size:12px">${esc(rep.structured_json)}</pre></details>` : ""}
        ${rep.review_status === "pending" ? `<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap"><textarea data-review-notes="${rep.id}" rows="2" placeholder="Review notes (optional)" style="flex:1"></textarea><button class="btn btn-primary btn-sm" data-review-btn="${rep.id}">Mark reviewed</button></div>` : (rep.review_notes ? `<div class="muted text-sm" style="margin-top:6px">Doctor note: ${esc(rep.review_notes)}</div>` : "")}
      </div>`).join("")
    : `<div class="muted text-sm">No patient voice reports.</div>`;
  openModal({
    title: "Patient Voice Reports",
    subtitle: "Patient-reported information — not clinically verified.",
    body: `<div>${listHtml}</div>`,
    submitLabel: "Close", wide: true,
    onMount: ({ overlay }) => {
      $$('[data-review-btn]', overlay).forEach((btn) => {
        btn.addEventListener("click", guard(async () => {
          const rid = Number(btn.dataset.reviewBtn);
          const notes = $(`[data-review-notes="${rid}"]`, overlay)?.value || "";
          await api(`/api/v1/patients/${patientId}/voice-reports/${rid}/review`, { method: "POST", body: { review_notes: notes } });
          toast("Report marked reviewed.");
          close();
          openVoiceReportsReviewModal(patientId);
        }));
      });
    },
    onSubmit: async () => {},
  });
}

/* ------------------------------ review modal ------------------------- */
function openReviewModal(doc, onDone) {
  const body = `
    <div class="detail-list">
      <div class="detail-row"><span>Patient</span><strong>${esc(doc.patient_name)} · ${patientCode(doc.patient_id)}</strong></div>
      <div class="detail-row"><span>Document</span><strong>${esc(doc.title)}</strong></div>
      <div class="detail-row"><span>Type</span><strong>${esc(doc.doc_type)}</strong></div>
      <div class="detail-row"><span>Linked record</span><strong>${esc(doc.record_title || "Not linked")}</strong></div>
      <div class="detail-row"><span>Uploaded by</span><strong>${esc(doc.uploader_name || "—")}</strong></div>
      <div class="detail-row"><span>File</span><strong>${esc(doc.file_name)} · ${fmtBytes(doc.size)}</strong></div>
      <div class="detail-row"><span>Uploaded on</span><strong>${fmtDateTime(doc.created_at)}</strong></div>
    </div>
    <div class="cell-actions" style="margin-bottom:18px">${previewLink(doc)}${downloadLink(doc)}</div>
    <div class="field">
      <label>Decision *</label>
      <div class="checks">
        <label class="check-item"><input type="radio" name="decision" value="approved" checked /><span>Approve document</span></label>
        <label class="check-item"><input type="radio" name="decision" value="rejected" /><span>Reject document</span></label>
      </div>
    </div>
    <div class="field">
      <label for="rev-notes">Review notes</label>
      <textarea id="rev-notes" name="notes" placeholder="Add a note for the doctor. A reason is required when rejecting."></textarea>
    </div>`;

  openModal({
    title: "Verify document",
    subtitle: "Open the preview, check the content, then record your decision.",
    body,
    submitLabel: "Submit decision",
    wide: true,
    onSubmit: async ({ form, close }) => {
      const fd = new FormData(form);
      const decision = fd.get("decision");
      const notes = String(fd.get("notes") || "").trim();
      if (decision === "rejected" && notes.length < 3) throw new ApiError("Please give a reason when rejecting a document.", 400);
      await api(`/api/v1/documents/${doc.id}/review`, { method: "POST", body: { decision, notes } });
      toast(decision === "approved" ? "Document approved." : "Document rejected. The doctor will see your note.");
      close();
      onDone?.();
    },
  });
}

/* ------------------------------ dashboard ---------------------------- */
async function renderDashboard() {
  const d = await api("/api/v1/dashboard");
  const hour = new Date().getHours();
  const greet = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const nameParts = state.user.name.trim().split(/\s+/);
  const first = /^dr\.?$/i.test(nameParts[0]) && nameParts[1] ? `Dr. ${nameParts[1]}` : nameParts[0];
  const role = state.user.role;
  let html = "";

  const greeting = (sub) => `<div><h1 style="font-size:24px;letter-spacing:-.025em">${greet}, ${esc(first)}</h1><p class="muted text-sm" style="margin-top:4px">${esc(sub)}</p></div>`;

  if (role === "admin") {
    const totalUsers = d.counts.totalUsers;
    html += greeting("Here is how MediTrace is running today.");
    html += `<div class="stat-grid">
      ${statCard("users", "teal", "Total users", totalUsers, `${d.counts.activeUsers} active · ${d.counts.suspended} suspended`)}
      ${statCard("heart", "blue", "Patients", d.counts.patients, "Registered health records")}
      ${statCard("clipboard", "violet", "Medical records", d.counts.records, "Across all patients")}
      ${statCard("clock", "amber", "Pending verification", d.docsByStatus.pending, "Documents waiting for review")}
    </div>`;
    html += `<div class="grid-side">
      <div class="card">
        <div class="card-head"><div><div class="card-title">Documents by status</div><div class="card-sub">Verification pipeline overview</div></div><a class="btn btn-outline btn-sm" href="#/documents">View all</a></div>
        ${barChart([
          { label: "Pending", value: d.docsByStatus.pending, cls: "fill-amber" },
          { label: "Approved", value: d.docsByStatus.approved, cls: "fill-green" },
          { label: "Rejected", value: d.docsByStatus.rejected, cls: "fill-red" },
        ])}
      </div>
      <div class="card">
        <div class="card-head"><div><div class="card-title">Users by role</div><div class="card-sub">Platform access distribution</div></div></div>
        ${donutChart([
          { label: "Patients", value: d.usersByRole.patient, color: "#215c47" },
          { label: "Doctors", value: d.usersByRole.doctor, color: "#355680" },
          { label: "Reviewers", value: d.usersByRole.reviewer, color: "#d99a2b" },
          { label: "Admins", value: d.usersByRole.admin, color: "#5e4787" },
        ])}
      </div>
    </div>`;
    html += `<div class="grid-side">
      <div class="card">
        <div class="card-head"><div><div class="card-title">Recent activity</div><div class="card-sub">Latest events across the platform</div></div><a class="btn btn-outline btn-sm" href="#/audit">Full audit log</a></div>
        ${activityList(d.activity)}
      </div>
      <div class="card">
        <div class="card-head"><div><div class="card-title">Quick actions</div><div class="card-sub">Common administrative tasks</div></div></div>
        <div class="quick-grid">
          <a class="quick-tile" href="#/users?new=1"><span class="stat-icon tone-violet">${icon("plus", 17)}</span> Add user</a>
          <a class="quick-tile" href="#/patients?new=1"><span class="stat-icon tone-blue">${icon("heart", 17)}</span> Add patient</a>
          <a class="quick-tile" href="#/documents"><span class="stat-icon tone-amber">${icon("file", 17)}</span> View documents</a>
          <a class="quick-tile" href="#/audit"><span class="stat-icon tone-teal">${icon("shield", 17)}</span> Audit log</a>
        </div>
        <hr class="divider" />
        <div class="info-banner">${icon("lock", 17)}<span>Clinical files stay private. Administrators manage accounts and oversight data, but cannot open patient documents.</span></div>
      </div>
    </div>`;
  }

  if (role === "doctor") {
    html += greeting("A quick view of your patients, records and pending documents.");
    html += `<div class="stat-grid">
      ${statCard("heart", "teal", "My patients", d.counts.myPatients, "Assigned to your care")}
      ${statCard("clipboard", "violet", "Medical records", d.counts.records, "For your assigned patients")}
      ${statCard("clock", "amber", "Pending verification", d.counts.pendingDocs, "Documents with reviewer")}
      ${statCard("check", "green", "Approved documents", d.counts.approvedDocs, "Verified and ready")}
    </div>`;
    const patientRows = d.recentPatients.length
      ? `<div class="table-wrap"><table>
          <thead><tr><th>Patient</th><th>Details</th><th>Records</th><th></th></tr></thead>
          <tbody>${d.recentPatients
            .map(
              (p) => `<tr>
                <td><div class="person"><span class="avatar soft">${esc(initials(p.full_name))}</span><div><div class="cell-main">${esc(p.full_name)}</div><div class="cell-sub">${patientCode(p.id)}</div></div></div></td>
                <td>${esc(p.gender || "—")}${ageFromDob(p.dob) ? ` · ${esc(ageFromDob(p.dob))}` : ""}${p.blood_group ? ` · ${esc(p.blood_group)}` : ""}</td>
                <td>${p.record_count}</td>
                <td style="text-align:right"><a class="btn btn-outline btn-sm" href="#/patient/${p.id}">Open</a></td>
              </tr>`
            )
            .join("")}</tbody>
        </table></div>`
      : emptyState("heart", "No patients yet", "Add a patient or ask an administrator to assign one to you.", `<a class="btn btn-primary btn-sm" href="#/patients?new=1">${icon("plus", 15)} Add patient</a>`);
    const pendingList = d.dueDocuments.length
      ? `<div class="stack">${d.dueDocuments
          .map(
            (doc) => `<div class="doc-row">
              <span class="doc-ico">${icon("file", 17)}</span>
              <div class="doc-meta"><strong>${esc(doc.title)}</strong><span>${esc(doc.patient_name)} · ${esc(doc.doc_type)} · ${fmtDate(doc.created_at)}</span></div>
              ${statusBadge(doc.status)}
            </div>`
          )
          .join("")}</div><div style="margin-top:14px"><a class="btn btn-outline btn-sm" href="#/documents">Open documents</a></div>`
      : emptyState("check", "Nothing pending", "Uploaded documents will appear here while they wait for reviewer approval.", `<a class="btn btn-primary btn-sm" href="#/documents?new=1">${icon("upload", 15)} Upload document</a>`);

    html += `<div class="grid-side">
      <div class="card"><div class="card-head"><div><div class="card-title">My patients</div><div class="card-sub">Recently added to your care team</div></div><a class="btn btn-outline btn-sm" href="#/patients">View all</a></div>${patientRows}</div>
      <div class="card"><div class="card-head"><div><div class="card-title">Awaiting verification</div><div class="card-sub">Documents you uploaded for review</div></div></div>${pendingList}</div>
    </div>`;
    html += `<div class="grid-side">
      <div class="card"><div class="card-head"><div><div class="card-title">Documents by status</div><div class="card-sub">For your assigned patients</div></div></div>
        ${barChart([
          { label: "Pending", value: d.docsByStatus.pending, cls: "fill-amber" },
          { label: "Approved", value: d.docsByStatus.approved, cls: "fill-green" },
          { label: "Rejected", value: d.docsByStatus.rejected, cls: "fill-red" },
        ])}
      </div>
      <div class="card"><div class="card-head"><div><div class="card-title">Your recent activity</div><div class="card-sub">Latest actions by you</div></div></div>${activityList(d.activity)}</div>
    </div>`;
  }

  if (role === "reviewer") {
    html += greeting("Documents from doctors are waiting for your verification.");
    html += `<div class="stat-grid">
      ${statCard("clock", "amber", "Pending review", d.counts.pending, "Waiting for a decision")}
      ${statCard("check", "green", "Approved by me", d.counts.approvedByMe, "Verified documents")}
      ${statCard("alert", "red", "Rejected by me", d.counts.rejectedByMe, "Sent back with notes")}
      ${statCard("file", "blue", "Total documents", d.counts.totalDocs, "Across all patients")}
    </div>`;
    const queueRows = d.pendingDocs.length
      ? `<div class="stack">${d.pendingDocs
          .map(
            (doc) => `<div class="doc-row">
              <span class="doc-ico">${icon("file", 17)}</span>
              <div class="doc-meta">
                <strong>${esc(doc.title)}</strong>
                <span>${esc(doc.patient_name)} · ${esc(doc.doc_type)} · ${fmtDate(doc.created_at)}</span>
                <span>Uploaded by ${esc(doc.uploader_name || "—")} · ${fmtBytes(doc.size)}</span>
              </div>
              <div class="doc-actions">
                <a class="btn btn-outline btn-sm" target="_blank" rel="noopener" href="/api/v1/documents/${doc.id}/download?inline=1">${icon("eye", 15)} Preview</a>
                <button class="btn btn-primary btn-sm" data-review="${doc.id}">Review</button>
              </div>
            </div>`
          )
          .join("")}</div>`
      : emptyState("check", "Queue is clear", "There are no documents waiting for verification right now.");
    html += `<div class="grid-side">
      <div class="card"><div class="card-head"><div><div class="card-title">Pending verification queue</div><div class="card-sub">Oldest submissions appear first</div></div><a class="btn btn-outline btn-sm" href="#/documents">Open queue</a></div>${queueRows}</div>
      <div class="stack">
        <div class="card"><div class="card-head"><div><div class="card-title">Documents by status</div><div class="card-sub">All submissions</div></div></div>
          ${barChart([
            { label: "Pending", value: d.docsByStatus.pending, cls: "fill-amber" },
            { label: "Approved", value: d.docsByStatus.approved, cls: "fill-green" },
            { label: "Rejected", value: d.docsByStatus.rejected, cls: "fill-red" },
          ])}
        </div>
        <div class="card"><div class="card-head"><div><div class="card-title">Your recent activity</div><div class="card-sub">Latest review actions</div></div></div>${activityList(d.activity)}</div>
      </div>
    </div>`;

    setView(html);
    const docsMap = Object.fromEntries(d.pendingDocs.map((x) => [x.id, x]));
    $$("#view [data-review]").forEach((btn) =>
      btn.addEventListener(
        "click",
        guard(() => {
          const doc = docsMap[Number(btn.dataset.review)];
          if (doc) openReviewModal(doc, () => renderDashboard());
        })
      )
    );
    return;
  }

  if (role === "patient") {
    if (!d.patient) {
      setView(greeting("Welcome to MediTrace.") + `<div class="card">${emptyState("heart", "No health record linked", "Your account is not linked to a health record yet. Please contact your clinic administrator.")}</div>`);
      return;
    }
    const p = d.patient;
    html += `<div class="profile-hero">
      <span class="avatar lg">${esc(initials(p.full_name))}</span>
      <div class="ph-info">
        <h2>${esc(p.full_name)}</h2>
        <div class="ph-meta">
          <span class="pill">${icon("shield", 14)} ${patientCode(p.id)}</span>
          ${p.blood_group ? `<span class="pill">${icon("heart", 14)} ${esc(p.blood_group)}</span>` : ""}
          ${p.gender || p.dob ? `<span class="pill">${esc([p.gender, ageFromDob(p.dob)].filter(Boolean).join(" · "))}</span>` : ""}
          ${d.doctors?.length ? `<span class="pill">${icon("stethoscope", 14)} ${esc(d.doctors.map((x) => x.name).join(", "))}</span>` : ""}
        </div>
      </div>
      <div class="page-actions">
        <button class="btn btn-secondary btn-sm" data-action="voice-report">${icon("mic", 15)} Report health by voice</button>
        <a class="btn btn-outline btn-sm" href="#/records">${icon("clipboard", 15)} My records</a>
        <a class="btn btn-primary btn-sm" href="#/documents">${icon("file", 15)} My documents</a>
      </div>
    </div>`;
    html += `<div class="stat-grid">
      ${statCard("clipboard", "teal", "Medical records", d.counts.records, "Visits and clinical notes")}
      ${statCard("file", "blue", "Documents", d.counts.documents, "Shared by your care team")}
      ${statCard("check", "green", "Approved documents", d.counts.approved, "Verified by a reviewer")}
      ${statCard("clock", "amber", "Pending verification", d.counts.pending, "Under review")}
    </div>`;
    const visits = d.recentRecords.length
      ? `<div class="timeline">${d.recentRecords
          .map(
            (r) => `<div class="timeline-item">
              <div class="tl-head"><span class="tl-title">${esc(r.title)}</span><span class="tl-date">${fmtDate(r.visit_date)}</span></div>
              ${r.diagnosis ? `<div class="tl-body"><strong>Diagnosis:</strong> ${esc(r.diagnosis)}</div>` : ""}
              ${r.notes ? `<div class="tl-body">${esc(r.notes)}</div>` : ""}
              <div class="tl-doc">${icon("stethoscope", 14)} ${esc(r.doctor_name)}</div>
            </div>`
          )
          .join("")}</div><div style="margin-top:14px"><a class="btn btn-outline btn-sm" href="#/records">View all records</a></div>`
      : emptyState("clipboard", "No visits recorded yet", "When your doctor adds a record, it will appear here.");

    const docs = d.recentDocuments.length
      ? `<div class="stack">${d.recentDocuments
          .map(
            (doc) => `<div class="doc-row">
              <span class="doc-ico">${icon("file", 17)}</span>
              <div class="doc-meta"><strong>${esc(doc.title)}</strong><span>${esc(doc.doc_type)} · ${fmtDate(doc.created_at)}</span></div>
              ${statusBadge(doc.status)}
              <div class="doc-actions">${previewLink(doc)}${downloadLink(doc)}</div>
            </div>`
          )
          .join("")}</div><div style="margin-top:14px"><a class="btn btn-outline btn-sm" href="#/documents">View all documents</a></div>`
      : emptyState("file", "No documents yet", "Documents shared by your care team will appear here.");

    html += `<div class="grid-side">
      <div class="card"><div class="card-head"><div><div class="card-title">Recent visits</div><div class="card-sub">Your latest clinical records</div></div></div>${visits}</div>
      <div class="stack">
        <div class="card"><div class="card-head"><div><div class="card-title">My documents</div><div class="card-sub">Verification status of each file</div></div></div>${docs}</div>
        <div class="info-banner">${icon("lock", 17)}<span>Your health record is private. Only you and the doctors assigned to your care can see your clinical details.</span></div>
      </div>
    </div>`;
  }

  setView(html);
  if (role === "patient" && d.patient) {
    const vrBtn = $('[data-action="voice-report"]');
    if (vrBtn) {
      vrBtn.addEventListener("click", guard(() => openVoiceReportModal(d.patient.id)));
    }
  }
}

/* ------------------------------ patients ----------------------------- */
async function renderPatients(_id, query) {
  const role = state.user.role;
  const { patients } = await api("/api/v1/patients");
  const isAdmin = role === "admin";

  setView(`
    ${pageHead(
      isAdmin ? "Patient Directory" : "My Patients",
      isAdmin ? "All registered patients. Assign doctors and link patient portal accounts." : "Patients assigned to your care. Open a record to view visits and documents.",
      `<button class="btn btn-primary" data-action="add-patient">${icon("plus", 16)} Add patient</button>`
    )}
    <div class="card">
      <div class="toolbar">
        <div class="search-box">${icon("search", 17)}<input id="patient-search" type="text" placeholder="Search by name, ID, phone or doctor" aria-label="Search patients" /></div>
        <span class="muted text-sm" id="patient-count"></span>
      </div>
      <div id="patients-table"></div>
    </div>`);

  const tableEl = $("#patients-table");
  let term = "";
  const draw = () => {
    const q = term.trim().toLowerCase();
    const rows = patients.filter((p) => {
      if (!q) return true;
      return [p.full_name, patientCode(p.id), p.phone, p.doctor_names, p.linked_email].some((v) => String(v || "").toLowerCase().includes(q));
    });
    $("#patient-count").textContent = `${rows.length} of ${patients.length} patients`;
    if (!rows.length) {
      tableEl.innerHTML = emptyState("heart", q ? "No matching patients" : "No patients yet", q ? "Try a different search term." : "Add a patient to get started.");
      return;
    }
    tableEl.innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>Patient</th><th>Details</th><th>Care team</th><th>Records</th><th>Documents</th><th></th></tr></thead>
      <tbody>${rows
        .map(
          (p) => `<tr>
            <td><div class="person"><span class="avatar soft">${esc(initials(p.full_name))}</span><div><div class="cell-main">${esc(p.full_name)}</div><div class="cell-sub">${patientCode(p.id)}${p.linked_email ? " · Portal linked" : ""}</div></div></div></td>
            <td>${esc([p.gender, ageFromDob(p.dob)].filter(Boolean).join(" · ") || "—")}${p.blood_group ? ` · ${esc(p.blood_group)}` : ""}</td>
            <td>${p.doctor_names ? esc(p.doctor_names) : `<span class="muted">Not assigned</span>`}</td>
            <td>${p.record_count}</td>
            <td>${p.doc_count}</td>
            <td style="text-align:right"><a class="btn btn-outline btn-sm" href="#/patient/${p.id}">Open record</a></td>
          </tr>`
        )
        .join("")}</tbody>
    </table></div>`;
  };
  draw();

  $("#patient-search").addEventListener("input", (e) => {
    term = e.target.value;
    draw();
  });
  $('[data-action="add-patient"]').addEventListener(
    "click",
    guard(() => openPatientForm(null, () => renderPatients()))
  );

  if (query?.new === "1") openPatientForm(null, () => renderPatients()).catch((e) => toast(e.message, "error"));
}

/* ------------------------------ patient detail ----------------------- */
async function renderPatientDetail(id) {
  const detail = await api(`/api/v1/patients/${id}`);
  const { patient: p, doctors, records, documents } = detail;
  const role = state.user.role;
  const isDoctor = role === "doctor";
  const isAdmin = role === "admin";

  const recordItems = records.length
    ? `<div class="stack">${records
        .map(
          (r) => `<div class="record-card">
            <div class="record-head">
              <div><div class="cell-main">${esc(r.title)}</div><div class="cell-sub">${fmtDate(r.visit_date)} · ${esc(r.doctor_name)}</div></div>
              ${
                isDoctor && r.doctor_id === state.user.id
                  ? `<div class="cell-actions">
                      <button class="btn btn-outline btn-sm" data-edit-record="${r.id}">${icon("edit", 14)} Edit</button>
                      <button class="btn btn-danger btn-sm" data-del-record="${r.id}">${icon("trash", 14)} Delete</button>
                    </div>`
                  : ""
              }
            </div>
            ${r.diagnosis ? `<div class="record-line"><strong>Diagnosis:</strong> ${esc(r.diagnosis)}</div>` : ""}
            ${r.notes ? `<div class="record-line">${esc(r.notes)}</div>` : ""}
          </div>`
        )
        .join("")}</div>`
    : emptyState("clipboard", "No clinical records", "Clinical notes for this patient will appear here.");

  const docRows = documents.length
    ? `<div class="table-wrap"><table>
        <thead><tr><th>Document</th><th>Type</th><th>Status</th><th>Uploaded</th><th></th></tr></thead>
        <tbody>${documents
          .map(
            (d) => `<tr>
              <td><div class="doc-name"><span class="doc-ico">${icon("file", 16)}</span><div><div class="cell-main">${esc(d.title)}</div><div class="cell-sub">${esc(d.file_name)} · ${fmtBytes(d.size)}${d.record_title ? ` · ${esc(d.record_title)}` : ""}</div></div></div></td>
              <td>${esc(d.doc_type)}</td>
              <td>${statusBadge(d.status)}${d.review_notes ? `<div class="cell-sub" style="max-width:220px">${esc(d.review_notes)}</div>` : ""}</td>
              <td class="nowrap">${fmtDate(d.created_at)}<div class="cell-sub">${esc(d.uploader_name || "—")}</div></td>
              <td><div class="cell-actions">
                ${isAdmin ? `<span class="muted text-sm">Metadata only</span>` : `${previewLink(d)}${downloadLink(d)}`}
                ${isDoctor && d.uploaded_by === state.user.id && d.status === "pending" ? `                      <button class="btn btn-danger btn-sm" data-del-doc="${d.id}" aria-label="Remove pending document">${icon("trash", 14)}</button>` : ""}
              </div></td>
            </tr>`
          )
          .join("")}</tbody>
      </table></div>`
    : emptyState("file", "No documents", "Uploaded medical documents and their verification status will appear here.");

  setView(`
    <div>
      <a class="btn btn-ghost btn-sm" href="#/patients" style="margin-bottom:10px">${icon("back", 15)} Back to patients</a>
    </div>
    <div class="profile-hero">
      <span class="avatar lg">${esc(initials(p.full_name))}</span>
      <div class="ph-info">
        <h2>${esc(p.full_name)}</h2>
        <div class="ph-meta">
          <span class="pill">${icon("shield", 14)} ${patientCode(p.id)}</span>
          ${p.blood_group ? `<span class="pill">${icon("heart", 14)} ${esc(p.blood_group)}</span>` : ""}
          ${p.gender || p.dob ? `<span class="pill">${esc([p.gender, p.dob ? fmtDate(p.dob) : "", ageFromDob(p.dob)].filter(Boolean).join(" · "))}</span>` : ""}
        </div>
      </div>
      <div class="page-actions">
        ${isDoctor ? `<button class="btn btn-secondary btn-sm" data-action="voice-reports-review">${icon("mic", 15)} Voice reports</button>` : ""}
        <button class="btn btn-outline" data-action="edit-patient">${icon("edit", 16)} Edit details</button>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><div><div class="card-title">Patient information</div><div class="card-sub">Contact details and care team</div></div></div>
      <div class="kv-grid">
        <div class="kv-item"><span>Phone</span><strong>${esc(p.phone || "—")}</strong></div>
        <div class="kv-item"><span>Address</span><strong>${esc(p.address || "—")}</strong></div>
        <div class="kv-item"><span>Emergency contact</span><strong>${esc(p.emergency_contact || "—")}</strong></div>
        ${p.isMinor ? `<div class="kv-item"><span>Minor patient</span><strong>Under 18 — guardian consent required</strong></div>` : ""}
        ${p.guardian_name ? `<div class="kv-item"><span>Parent / guardian</span><strong>${esc(p.guardian_name)}${p.guardian_relation ? ` (${esc(p.guardian_relation)})` : ""}${p.guardian_contact ? ` · ${esc(p.guardian_contact)}` : ""}</strong></div>` : ""}
        <div class="kv-item"><span>Registered on</span><strong>${fmtDate(p.created_at)}</strong></div>
        ${isAdmin ? `<div class="kv-item"><span>Portal account</span><strong>${esc(p.linked_email || "Not linked")}</strong></div>` : ""}
        <div class="kv-item"><span>Care team</span><strong>${doctors.length ? esc(doctors.map((d) => `${d.name}${d.specialization ? ` (${d.specialization})` : ""}`).join(", ")) : "Not assigned"}</strong></div>
      </div>
    </div>

    <div class="grid-side">
      <div class="card">
        <div class="card-head">
          <div><div class="card-title">Medical records</div><div class="card-sub">${records.length} record${records.length === 1 ? "" : "s"}</div></div>
          ${isDoctor ? `<button class="btn btn-primary btn-sm" data-action="add-record">${icon("plus", 15)} Add record</button>` : ""}
        </div>
        ${recordItems}
      </div>
      <div class="card">
        <div class="card-head"><div><div class="card-title">Documents</div><div class="card-sub">${documents.length} document${documents.length === 1 ? "" : "s"} · verification status</div></div></div>
        ${docRows}
        ${isDoctor ? `<div style="margin-top:14px"><button class="btn btn-outline btn-sm" data-action="upload-doc">${icon("upload", 15)} Upload document</button></div>` : ""}
      </div>
    </div>`);

  const recordsMap = Object.fromEntries(records.map((r) => [r.id, r]));
  const docsMap = Object.fromEntries(documents.map((d) => [d.id, d]));

  $('[data-action="edit-patient"]').addEventListener(
    "click",
    guard(() => openPatientForm(p, () => renderPatientDetail(id)))
  );

  if (isDoctor) {
    $('[data-action="voice-reports-review"]')?.addEventListener("click", guard(() => openVoiceReportsReviewModal(id)));
    $('[data-action="add-record"]')?.addEventListener(
      "click",
      guard(() => openRecordModal({ patientId: p.id, patientName: p.full_name, onDone: () => renderPatientDetail(id) }))
    );
    $('[data-action="upload-doc"]')?.addEventListener(
      "click",
      guard(() => openUploadModal({ patients: [{ id: p.id, full_name: p.full_name }], presetPatientId: p.id, onDone: () => renderPatientDetail(id) }))
    );
    $$("#view [data-edit-record]").forEach((btn) =>
      btn.addEventListener(
        "click",
        guard(() => {
          const rec = recordsMap[Number(btn.dataset.editRecord)];
          if (rec) openRecordModal({ patientId: p.id, patientName: p.full_name, record: rec, onDone: () => renderPatientDetail(id) });
        })
      )
    );
    $$("#view [data-del-record]").forEach((btn) =>
      btn.addEventListener(
        "click",
        guard(async () => {
          const rec = recordsMap[Number(btn.dataset.delRecord)];
          if (!rec) return;
          const ok = await confirmDialog({ title: "Delete this record?", message: `"${rec.title}" and its clinical notes will be removed permanently.`, confirmLabel: "Delete record" });
          if (!ok) return;
          await api(`/api/v1/records/${rec.id}`, { method: "DELETE" });
          toast("Record deleted.");
          renderPatientDetail(id);
        })
      )
    );
    $$("#view [data-del-doc]").forEach((btn) =>
      btn.addEventListener(
        "click",
        guard(async () => {
          const doc = docsMap[Number(btn.dataset.delDoc)];
          if (!doc) return;
          const ok = await confirmDialog({ title: "Remove pending document?", message: `"${doc.title}" will be deleted. You can upload it again later.`, confirmLabel: "Remove document" });
          if (!ok) return;
          await api(`/api/v1/documents/${doc.id}`, { method: "DELETE" });
          toast("Pending document removed.");
          renderPatientDetail(id);
        })
      )
    );
  }
}

/* ------------------------------ records ------------------------------ */
async function renderRecords() {
  const role = state.user.role;

  if (role === "patient") {
    const dash = await api("/api/v1/dashboard");
    const pid = dash.patient?.id;
    const [recRes, vrRes] = await Promise.all([
      api("/api/v1/records"),
      pid ? api(`/api/v1/patients/${pid}/voice-reports`).catch(() => ({ json: { reports: [] } })) : Promise.resolve({ json: { reports: [] } }),
    ]);
    const records = recRes.json?.records || recRes.records || [];
    const voiceReports = vrRes.json?.reports || [];
    const events = [];
    for (const r of (records || [])) events.push({ kind: "record", date: r.visit_date, html: `<div class="timeline-item"><div class="tl-head"><span class="tl-title">${esc(r.title)}</span><span class="tl-date">${fmtDate(r.visit_date)}</span></div>${r.diagnosis ? `<div class="tl-body"><strong>Diagnosis:</strong> ${esc(r.diagnosis)}</div>` : ""}${r.notes ? `<div class="tl-body">${esc(r.notes)}</div>` : ""}<div class="tl-doc">${icon("stethoscope", 14)} ${esc(r.doctor_name)}</div></div>` });
    for (const v of voiceReports) events.push({ kind: "voice", date: v.submitted_at || v.created_at, html: `<div class="timeline-item"><div class="tl-head"><span class="tl-title">Patient voice report</span><span class="tl-date">${fmtDate(v.submitted_at || v.created_at)}</span></div><div class="tl-body"><strong>Language:</strong> ${esc(v.language)} · <strong>Review:</strong> ${esc(v.review_status)}</div><div class="tl-body" style="white-space:pre-wrap">${esc((v.edited_transcript || v.transcript || "").slice(0, 300))}</div><div class="tl-doc">${icon("mic", 14)} Patient-reported — Not clinically verified</div></div>` });
    events.sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
    const body = events.length
      ? `<div class="timeline">${events.map((e) => e.html).join("")}</div>`
      : emptyState("clipboard", "No records yet", "When your doctor adds a clinical record, it will appear here.");
    setView(
      pageHead("My Records", "Your complete visit history, shared by your treating doctors. Records are read-only for patients.") +
        `<div class="card">${body}</div>` +
        `<div class="info-banner">${icon("info", 17)}<span>If you find a mistake in your record, contact your clinic. All changes to medical records are tracked.</span></div>`
    );
    return;
  }

  // Doctor view
  const [{ records }, { patients }] = await Promise.all([api("/api/v1/records"), api("/api/v1/patients")]);
  setView(`
    ${pageHead("Medical Records", "Clinical notes for your assigned patients. You can edit or remove the records you created.", `<button class="btn btn-primary" data-action="new-record">${icon("plus", 16)} New record</button>`)}
    <div class="card">
      <div class="toolbar">
        <div class="search-box">${icon("search", 17)}<input id="record-search" type="text" placeholder="Search by patient, title or diagnosis" aria-label="Search records" /></div>
        <span class="muted text-sm" id="record-count"></span>
      </div>
      <div id="records-table"></div>
    </div>`);

  const recordsMap = Object.fromEntries(records.map((r) => [r.id, r]));
  const tableEl = $("#records-table");
  let term = "";

  const draw = () => {
    const q = term.trim().toLowerCase();
    const rows = records.filter((r) => !q || [r.patient_name, r.title, r.diagnosis, r.doctor_name].some((v) => String(v || "").toLowerCase().includes(q)));
    $("#record-count").textContent = `${rows.length} of ${records.length} records`;
    if (!rows.length) {
      tableEl.innerHTML = emptyState("clipboard", q ? "No matching records" : "No records yet", q ? "Try a different search term." : "Create a record from a patient page or with the New record button.", q ? "" : `<button class="btn btn-primary btn-sm" data-action="new-record-2">${icon("plus", 15)} New record</button>`);
      bindNewRecordTable();
      return;
    }
    tableEl.innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>Patient</th><th>Visit</th><th>Diagnosis</th><th>Recorded by</th><th></th></tr></thead>
      <tbody>${rows
        .map(
          (r) => `<tr>
            <td><a class="cell-main" href="#/patient/${r.patient_id}">${esc(r.patient_name)}</a><div class="cell-sub">${patientCode(r.patient_id)}</div></td>
            <td><div class="cell-main">${esc(r.title)}</div><div class="cell-sub">${fmtDate(r.visit_date)}</div></td>
            <td>${esc(r.diagnosis || "—")}</td>
            <td>${esc(r.doctor_name)}</td>
            <td><div class="cell-actions">
              ${r.doctor_id === state.user.id
                ? `<button class="btn btn-outline btn-sm" data-edit-record="${r.id}">${icon("edit", 14)} Edit</button>
                   <button class="btn btn-danger btn-sm" data-del-record="${r.id}">${icon("trash", 14)} Delete</button>`
                : `<span class="muted text-sm">Read only</span>`}
            </div></td>
          </tr>`
        )
        .join("")}</tbody>
    </table></div>`;

    $$("#records-table [data-edit-record]").forEach((btn) =>
      btn.addEventListener(
        "click",
        guard(() => {
          const rec = recordsMap[Number(btn.dataset.editRecord)];
          if (rec) openRecordModal({ patientId: rec.patient_id, patientName: rec.patient_name, record: rec, onDone: () => renderRecords() });
        })
      )
    );
    $$("#records-table [data-del-record]").forEach((btn) =>
      btn.addEventListener(
        "click",
        guard(async () => {
          const rec = recordsMap[Number(btn.dataset.delRecord)];
          if (!rec) return;
          const ok = await confirmDialog({ title: "Delete this record?", message: `"${rec.title}" for ${rec.patient_name} will be removed permanently.`, confirmLabel: "Delete record" });
          if (!ok) return;
          await api(`/api/v1/records/${rec.id}`, { method: "DELETE" });
          toast("Record deleted.");
          renderRecords();
        })
      )
    );
  };

  const openNewRecord = guard(() => {
    if (!patients.length) {
      toast("Add a patient first before creating a record.", "error");
      return;
    }
    openRecordModal({ patientOptions: patients, onDone: () => renderRecords() });
  });
  const bindNewRecordTable = () => {
    $$('#view [data-action="new-record-2"]').forEach((b) => b.addEventListener("click", openNewRecord));
  };
  $('[data-action="new-record"]')?.addEventListener("click", openNewRecord);
  draw();
  $("#record-search").addEventListener("input", (e) => {
    term = e.target.value;
    draw();
  });
}

/* ------------------------------ documents ---------------------------- */
async function renderDocuments(_id, query) {
  const role = state.user.role;
  const { documents } = await api("/api/v1/documents");
  const isDoctor = role === "doctor";
  const isReviewer = role === "reviewer";

  const title = isReviewer ? "Verification Queue" : role === "patient" ? "My Documents" : "Documents";
  const sub = isReviewer
    ? "Open each uploaded document, check its content and record a clear decision."
    : role === "patient"
    ? "Medical documents shared by your care team, with their verification status."
    : isDoctor
    ? "Upload medical documents for verification and track their review status."
    : "Document metadata across the platform. Clinical files stay private to treating doctors, reviewers and the patient.";

  setView(`
    ${pageHead(title, sub, isDoctor ? `<button class="btn btn-primary" data-action="upload-doc">${icon("upload", 16)} Upload document</button> <button class="btn btn-secondary" data-action="smart-scan">${icon("camera", 16)} Smart Scan</button> <button class="btn btn-secondary" data-action="voice-dictate">${icon("mic", 16)} Voice Dictation</button>` : "")}
    <div class="card">
      <div class="toolbar">
        <div class="chip-row" id="doc-chips">
          <button class="chip active" data-status="all">All <span class="count"></span></button>
          <button class="chip" data-status="pending">Pending <span class="count"></span></button>
          <button class="chip" data-status="approved">Approved <span class="count"></span></button>
          <button class="chip" data-status="rejected">Rejected <span class="count"></span></button>
        </div>
        <div class="search-box">${icon("search", 17)}<input id="doc-search" type="text" placeholder="Search by title, patient or doctor" aria-label="Search documents" /></div>
      </div>
      <div id="docs-table"></div>
    </div>`);

  const docsMap = Object.fromEntries(documents.map((d) => [d.id, d]));
  const tableEl = $("#docs-table");
  let statusFilter = "all";
  let term = "";

  const counts = {
    all: documents.length,
    pending: documents.filter((d) => d.status === "pending").length,
    approved: documents.filter((d) => d.status === "approved").length,
    rejected: documents.filter((d) => d.status === "rejected").length,
  };
  $$("#doc-chips .chip").forEach((chip) => {
    const c = counts[chip.dataset.status];
    $(".count", chip).textContent = `(${c})`;
  });

  const rowActions = (d) => {
    const parts = [];
    if (isReviewer) {
      parts.push(previewLink(d), downloadLink(d));
      if (d.status === "pending") parts.push(`<button class="btn btn-primary btn-sm" data-review="${d.id}">${icon("shield", 14)} Review</button>`);
    } else if (isDoctor) {
      parts.push(previewLink(d), downloadLink(d));
      if (d.uploaded_by === state.user.id && d.status === "pending") parts.push(`<button class="btn btn-danger btn-sm" data-del-doc="${d.id}" title="Remove pending document" aria-label="Remove pending document">${icon("trash", 14)}</button>`);
    } else if (role === "patient") {
      parts.push(previewLink(d), downloadLink(d));
    } else {
      parts.push(`<span class="muted text-sm">Read-only oversight</span>`);
    }
    return parts.join("");
  };

  const draw = () => {
    const q = term.trim().toLowerCase();
    const rows = documents.filter((d) => {
      if (statusFilter !== "all" && d.status !== statusFilter) return false;
      if (!q) return true;
      return [d.title, d.patient_name, d.doc_type, d.uploader_name, d.file_name, d.record_title].some((v) => String(v || "").toLowerCase().includes(q));
    });
    if (!rows.length) {
      tableEl.innerHTML = emptyState(
        "file",
        q || statusFilter !== "all" ? "No matching documents" : "No documents yet",
        q || statusFilter !== "all" ? "Try a different filter or search term." : isDoctor ? "Upload your first medical document for verification." : "Documents will appear here once a doctor uploads them.",
        ""
      );
      return;
    }
    tableEl.innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>Document</th><th>Patient</th><th>Record</th><th>Uploaded by</th><th>Date</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows
        .map(
          (d) => `<tr>
            <td><div class="doc-name"><span class="doc-ico">${icon("file", 16)}</span><div><div class="cell-main">${esc(d.title)}</div><div class="cell-sub">${esc(d.doc_type)} · ${esc(d.file_name)} · ${fmtBytes(d.size)}</div></div></div></td>
            <td>${esc(d.patient_name)}<div class="cell-sub">${patientCode(d.patient_id)}</div></td>
            <td>${esc(d.record_title || "—")}</td>
            <td>${esc(d.uploader_name || "—")}</td>
            <td class="nowrap">${fmtDate(d.created_at)}</td>
            <td>${statusBadge(d.status)}${d.review_notes ? `<div class="cell-sub" style="max-width:200px">${esc(d.review_notes)}</div>` : ""}</td>
            <td><div class="cell-actions">${rowActions(d)}</div></td>
          </tr>`
        )
        .join("")}</tbody>
    </table></div>`;

    $$("#docs-table [data-review]").forEach((btn) =>
      btn.addEventListener(
        "click",
        guard(() => {
          const doc = docsMap[Number(btn.dataset.review)];
          if (doc) openReviewModal(doc, () => renderDocuments());
        })
      )
    );
    $$("#docs-table [data-del-doc]").forEach((btn) =>
      btn.addEventListener(
        "click",
        guard(async () => {
          const doc = docsMap[Number(btn.dataset.delDoc)];
          if (!doc) return;
          const ok = await confirmDialog({ title: "Remove pending document?", message: `"${doc.title}" will be deleted. You can upload it again later.`, confirmLabel: "Remove document" });
          if (!ok) return;
          await api(`/api/v1/documents/${doc.id}`, { method: "DELETE" });
          toast("Pending document removed.");
          renderDocuments();
        })
      )
    );
  };

  draw();

  $$("#doc-chips .chip").forEach((chip) =>
    chip.addEventListener("click", () => {
      statusFilter = chip.dataset.status;
      $$("#doc-chips .chip").forEach((c) => c.classList.toggle("active", c === chip));
      draw();
    })
  );
  $("#doc-search").addEventListener("input", (e) => {
    term = e.target.value;
    draw();
  });

  if (isDoctor) {
    let patients = null;
    $('[data-action="upload-doc"]').addEventListener(
      "click",
      guard(async () => {
        if (!patients) patients = (await api("/api/v1/patients")).patients;
        openUploadModal({ patients, onDone: () => renderDocuments() });
      })
    );
    const scanBtn = $('[data-action="smart-scan"]');
    if (scanBtn) {
      scanBtn.addEventListener(
        "click",
        guard(async () => {
          if (!patients) patients = (await api("/api/v1/patients")).patients;
          openSmartScanModal({ patients, onDone: () => renderDocuments() });
        })
      );
    }
    const vdBtn = $('[data-action="voice-dictate"]');
    if (vdBtn) {
      vdBtn.addEventListener(
        "click",
        guard(async () => {
          if (!patients) patients = (await api("/api/v1/patients")).patients;
          openVoiceDictationModal({ patients, onDone: () => renderDocuments() });
        })
      );
    }
    if (query?.new === "1") {
      try {
        patients = (await api("/api/v1/patients")).patients;
        await openUploadModal({ patients, onDone: () => renderDocuments() });
      } catch (err) {
        toast(err.message, "error");
      }
    }
  }
}

/* ------------------------------ users -------------------------------- */
async function renderUsers(_id, query) {
  const { users } = await api("/api/v1/users");
  setView(`
    ${pageHead("User Management", "Create accounts, assign roles and control access. Suspending an account signs the user out immediately.", `<button class="btn btn-primary" data-action="add-user">${icon("plus", 16)} Add user</button>`)}
    <div class="card">
      <div class="toolbar">
        <div class="search-box">${icon("search", 17)}<input id="user-search" type="text" placeholder="Search by name, email or phone" aria-label="Search users" /></div>
        <select id="user-role-filter" aria-label="Filter by role"><option value="">All roles</option>${options(ROLES, "", { admin: "Administrators", doctor: "Doctors", reviewer: "Reviewers", patient: "Patients" })}</select>
        <select id="user-status-filter" aria-label="Filter by status"><option value="">All statuses</option><option value="active">Active</option><option value="suspended">Suspended</option></select>
        <span class="muted text-sm" id="user-count"></span>
      </div>
      <div id="users-table"></div>
    </div>`);

  const tableEl = $("#users-table");
  let roleFilter = "";
  let statusFilter = "";
  let term = "";

  const draw = () => {
    const q = term.trim().toLowerCase();
    const rows = users.filter((u) => {
      if (roleFilter && u.role !== roleFilter) return false;
      if (statusFilter && u.status !== statusFilter) return false;
      if (!q) return true;
      return [u.name, u.email, u.phone].some((v) => String(v || "").toLowerCase().includes(q));
    });
    $("#user-count").textContent = `${rows.length} of ${users.length} users`;
    if (!rows.length) {
      tableEl.innerHTML = emptyState("users", "No matching users", "Try a different filter or search term.");
      return;
    }
    tableEl.innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>User</th><th>Role</th><th>Status</th><th>Phone</th><th>Created</th><th></th></tr></thead>
      <tbody>${rows
        .map((u) => {
          const self = u.id === state.user.id;
          return `<tr>
            <td><div class="person"><span class="avatar soft">${esc(initials(u.name))}</span><div><div class="cell-main">${esc(u.name)}${self ? ` <span class="badge badge-role plain" style="margin-left:4px">You</span>` : ""}</div><div class="cell-sub">${esc(u.email)}</div></div></div></td>
            <td>${roleBadge(u.role)}${u.specialization ? `<div class="cell-sub">${esc(u.specialization)}</div>` : ""}</td>
            <td>${accountBadge(u.status)}</td>
            <td>${esc(u.phone || "—")}</td>
            <td class="nowrap">${fmtDate(u.created_at)}</td>
            <td><div class="cell-actions">
              <button class="btn btn-outline btn-sm" data-edit-user="${u.id}">${icon("edit", 14)} Edit</button>
              ${
                self
                  ? ""
                  : u.status === "active"
                  ? `<button class="btn btn-danger btn-sm" data-toggle-user="${u.id}">Suspend</button>`
                  : `<button class="btn btn-outline btn-sm" data-toggle-user="${u.id}">Activate</button>`
              }
            </div></td>
          </tr>`;
        })
        .join("")}</tbody>
    </table></div>`;

    const usersMap = Object.fromEntries(users.map((u) => [u.id, u]));
    $$("#users-table [data-edit-user]").forEach((btn) =>
      btn.addEventListener(
        "click",
        guard(() => openUserForm(usersMap[Number(btn.dataset.editUser)], () => renderUsers()))
      )
    );
    $$("#users-table [data-toggle-user]").forEach((btn) =>
      btn.addEventListener(
        "click",
        guard(async () => {
          const u = usersMap[Number(btn.dataset.toggleUser)];
          if (!u) return;
          const suspend = u.status === "active";
          const ok = await confirmDialog({
            title: suspend ? "Suspend this account?" : "Activate this account?",
            message: suspend
              ? `${u.name} will be signed out immediately and will not be able to sign in until reactivated.`
              : `${u.name} will be able to sign in again.`,
            confirmLabel: suspend ? "Suspend account" : "Activate account",
            danger: suspend,
          });
          if (!ok) return;
          await api(`/api/v1/users/${u.id}`, { method: "PATCH", body: { status: suspend ? "suspended" : "active" } });
          toast(suspend ? `${u.name} is suspended and signed out.` : `${u.name} is active again.`);
          renderUsers();
        })
      )
    );
  };

  draw();
  const rerun = () => draw();
  $("#user-search").addEventListener("input", (e) => {
    term = e.target.value;
    rerun();
  });
  $("#user-role-filter").addEventListener("change", (e) => {
    roleFilter = e.target.value;
    rerun();
  });
  $("#user-status-filter").addEventListener("change", (e) => {
    statusFilter = e.target.value;
    rerun();
  });
  $('[data-action="add-user"]').addEventListener(
    "click",
    guard(() => openUserForm(null, () => renderUsers()))
  );
  if (query?.new === "1") openUserForm(null, () => renderUsers());
}

function openUserForm(user, onDone) {
  const u = user || {};
  const isEdit = !!user;
  const isSelf = isEdit && user.id === state.user.id;
  const body = `
    <div class="form-grid">
      <div class="field"><label for="uf-name">Full name *</label><input id="uf-name" name="name" type="text" value="${esc(u.name || "")}" placeholder="Full name" required /></div>
      <div class="field"><label for="uf-email">Email address *</label><input id="uf-email" name="email" type="email" value="${esc(u.email || "")}" placeholder="name@clinic.in" ${isEdit ? "disabled" : ""} required /></div>
      <div class="field"><label for="uf-phone">Phone</label><input id="uf-phone" name="phone" type="tel" value="${esc(u.phone || "")}" placeholder="+91 ..." /></div>
      <div class="field"><label for="uf-role">Role *</label><select id="uf-role" name="role" ${isSelf ? "disabled" : ""}>${options(ROLES, u.role || "doctor", { admin: "Administrator", doctor: "Doctor", reviewer: "Reviewer", patient: "Patient" })}</select></div>
      <div class="field span-2" id="uf-spec-wrap"><label for="uf-spec">Specialization *</label><input id="uf-spec" name="specialization" type="text" value="${esc(u.specialization || "")}" placeholder="e.g. Cardiology" /></div>
      ${
        isEdit
          ? `<div class="field"><label for="uf-status">Account status</label><select id="uf-status" name="status" ${isSelf ? "disabled" : ""}><option value="active" ${u.status === "active" ? "selected" : ""}>Active</option><option value="suspended" ${u.status === "suspended" ? "selected" : ""}>Suspended</option></select></div>`
          : ""
      }
      <div class="field ${isEdit ? "" : "span-2"}">
        <label for="uf-pass">${isEdit ? "Reset password (optional)" : "Temporary password *"}</label>
        <input id="uf-pass" name="password" type="password" autocomplete="new-password" placeholder="${isEdit ? "Leave blank to keep current password" : "At least 8 characters"}" ${isEdit ? "" : "required"} />
        <span class="hint">${isEdit ? "Setting a new password signs the user out of all sessions." : "The user can change this password after signing in."}</span>
      </div>
    </div>
    ${isSelf ? `<div class="info-banner" style="margin-top:4px">${icon("info", 17)}<span>You cannot change your own role or account status.</span></div>` : ""}`;

  openModal({
    title: isEdit ? "Edit user" : "Add a new user",
    subtitle: isEdit ? `${u.name} · ${u.email}` : "Create a staff or patient account with a role and temporary password.",
    body,
    submitLabel: isEdit ? "Save changes" : "Create user",
    wide: true,
    onMount: ({ overlay, form }) => {
      const roleSel = $("#uf-role", overlay);
      const specWrap = $("#uf-spec-wrap", overlay);
      const specInput = $("#uf-spec", overlay);
      const syncSpec = () => {
        const isDoctor = roleSel.value === "doctor";
        specWrap.style.display = isDoctor ? "" : "none";
        specInput.required = isDoctor;
      };
      syncSpec();
      roleSel.addEventListener("change", syncSpec);
      form.dataset.syncSpec = "1";
    },
    onSubmit: async ({ form, close }) => {
      const fd = new FormData(form);
      const role = $("#uf-role", form).value;
      if (role === "doctor" && !String(fd.get("specialization") || "").trim()) throw new ApiError("Specialization is required for doctors.", 400);
      if (isEdit) {
        const payload = { name: fd.get("name"), phone: fd.get("phone"), specialization: fd.get("specialization") };
        if (!isSelf) {
          payload.role = role;
          payload.status = fd.get("status");
        }
        if (String(fd.get("password") || "").trim()) payload.password = fd.get("password");
        const res = await api(`/api/v1/users/${user.id}`, { method: "PATCH", body: payload });
        if (isSelf && res.user) {
          state.user = { ...state.user, name: res.user.name, phone: res.user.phone };
          renderShell();
        }
        toast("User updated.");
      } else {
        await api("/api/v1/users", {
          method: "POST",
          body: {
            name: fd.get("name"),
            email: fd.get("email"),
            phone: fd.get("phone"),
            role,
            specialization: fd.get("specialization"),
            password: fd.get("password"),
          },
        });
        toast("User created.");
      }
      close();
      onDone?.();
    },
  });
}

/* ------------------------------ privacy ------------------------------ */
async function renderPrivacy() {
  const data = await api("/api/v1/privacy");
  const CONSENT_META = {
    care_sharing: { title: "Share my health record with my care team", text: "Assigned doctors can view your records, documents and contact details." },
    data_processing: { title: "Use my data to run the service", text: "MediTrace stores your health information to provide care records, verification and audit history." },
  };
  const ACCESS_LABEL = { viewed_record: "Opened your health record", accessed_document: "Accessed a document" };
  const SOURCE_LABEL = {
    self_registration: "Patient at registration",
    guardian_registration: "Guardian at registration",
    staff_registration: "Recorded by clinic staff",
    patient_portal: "Patient via portal",
    guardian_portal: "Guardian via portal",
    demo_seed: "Demo sample",
    migration: "Imported from old data",
  };
  const REQUEST_LABEL = { correction: "Correction", erasure: "Deletion", export: "Data copy" };
  const REQUEST_STATUS = { open: "Open", in_review: "In review", approved: "Approved", rejected: "Rejected" };
  const reqBadge = (s) => `<span class="badge badge-${s === "approved" ? "approved" : s === "rejected" ? "rejected" : "pending"}">${esc(REQUEST_STATUS[s] || s)}</span>`;

  if (!data.hasRecord) {
    setView(
      pageHead("Privacy & Consent", "Control how your health record is shared and see who opened it.") +
        `<div class="card">${emptyState("shield", "No health record linked", "Your account is not linked to a health record yet. Please contact your clinic administrator.")}</div>`
    );
    return;
  }

  const consentRows = data.consents
    .map((c) => {
      const meta = CONSENT_META[c.type] || { title: c.type, text: "" };
      return `<div class="consent-row">
        <div class="consent-text"><strong>${esc(meta.title)}</strong><span>${esc(meta.text)}${c.notice_version ? ` · Notice v${esc(c.notice_version)}` : ""}</span></div>
        <div class="cell-actions">
          <span class="badge ${c.granted ? "badge-approved" : "badge-suspended"}">${c.granted ? "Granted" : "Withdrawn"}</span>
          <button class="btn ${c.granted ? "btn-outline" : "btn-primary"} btn-sm" data-consent="${esc(c.type)}" data-granted="${c.granted ? "0" : "1"}">${c.granted ? "Withdraw" : "Grant"}</button>
        </div>
      </div>`;
    })
    .join("");

  const historyRows = (data.consentHistory || []).length
    ? `<div class="stack">${data.consentHistory
        .map(
          (h) => `<div class="doc-row">
            <span class="doc-ico">${icon("shield", 17)}</span>
            <div class="doc-meta"><strong>${esc(CONSENT_META[h.consent_type]?.title || h.consent_type)} · ${h.granted ? "Granted" : "Withdrawn"}</strong><span>${esc(SOURCE_LABEL[h.source] || h.source || "Recorded")}${h.changed_by_name ? ` · ${esc(h.changed_by_name)}` : ""} · Notice v${esc(h.notice_version || "—")}${h.reason ? ` · Reason: ${esc(h.reason)}` : ""}</span></div>
            <span class="muted text-sm nowrap">${fmtDateTime(h.changed_at)}</span>
          </div>`
        )
        .join("")}</div>`
    : emptyState("shield", "No consent history yet", "Every consent change will be listed here.");

  const requestRows = (data.requests || []).length
    ? `<div class="stack">${data.requests
        .map(
          (r) => `<div class="doc-row">
            <span class="doc-ico">${icon("clipboard", 17)}</span>
            <div class="doc-meta"><strong>${esc(REQUEST_LABEL[r.request_type] || r.request_type)}${r.target ? ` · ${esc(r.target)}` : ""}</strong><span>${esc(r.description)}${r.resolution ? ` · Response: ${esc(r.resolution)}` : ""}</span></div>
            ${reqBadge(r.status)}
            <span class="muted text-sm nowrap">${fmtDateTime(r.created_at)}</span>
          </div>`
        )
        .join("")}</div>`
    : `<p class="muted text-sm" style="margin:0">You have not raised any data requests yet.</p>`;

  const accessRows = data.accessEvents.length
    ? `<div class="stack">${data.accessEvents
        .map(
          (e) => `<div class="doc-row">
            <span class="doc-ico">${icon("eye", 17)}</span>
            <div class="doc-meta"><strong>${esc(e.actor_name)} · ${esc(ACCESS_LABEL[e.action] || e.action)}</strong><span>${esc(e.details || "")}</span></div>
            <span class="muted text-sm nowrap">${fmtDateTime(e.created_at)}</span>
          </div>`
        )
        .join("")}</div>`
    : emptyState("eye", "No access by others yet", "When a doctor or reviewer opens your record or a document, it is listed here.");

  setView(`
    ${pageHead("Privacy & Consent", "Control how your health record is shared and see who opened it.")}
    <div class="info-banner" style="margin-bottom:14px">${icon("shield", 17)}<span>Privacy notice version ${esc(data.privacyNoticeVersion)}. Each consent change records this version, who made it and when.</span></div>
    ${
      data.isMinor
        ? `<div class="info-banner" style="margin-bottom:14px">${icon("info", 17)}<span>This record belongs to a patient under 18. A parent or guardian must confirm consent changes. Recorded guardian: ${esc(data.guardian?.name || "—")}${data.guardian?.relation ? ` (${esc(data.guardian.relation)})` : ""}${data.guardian?.contact ? ` · ${esc(data.guardian.contact)}` : ""}.</span></div>`
        : ""
    }
    <div class="grid-side">
      <div class="card">
        <div class="card-head"><div><div class="card-title">Consent choices</div><div class="card-sub">You can change these at any time. Every change is recorded in your consent history and the audit log.</div></div></div>
        ${consentRows}
        <div class="info-banner" style="margin-top:14px">${icon("info", 17)}<span>Withdrawing care-team sharing stops assigned doctors from opening your records and documents until you grant it again. A reviewer may still verify your documents.</span></div>
      </div>
      <div class="stack">
        <div class="card">
          <div class="card-head"><div><div class="card-title">Export my data</div><div class="card-sub">Download a JSON copy of your profile, records, documents list, consents, consent history, requests and access history.</div></div></div>
          <a class="btn btn-primary" href="/api/v1/privacy/export" download>${icon("download", 16)} Export my data (JSON)</a>
        </div>
        <div class="info-banner">${icon("lock", 17)}<span>Only you can open your clinical files. The list below shows access by doctors, reviewers and administrators.</span></div>
      </div>
    </div>
    <div class="card">
      <div class="card-head"><div><div class="card-title">Consent history</div><div class="card-sub">Latest 50 consent changes</div></div></div>
      ${historyRows}
    </div>
    <div class="card">
      <div class="card-head"><div><div class="card-title">Data correction, deletion and copy requests</div><div class="card-sub">Ask the clinic to correct your details, delete data where allowed, or provide a copy. The clinic will review and answer each request.</div></div></div>
      <form id="req-form" novalidate>
        <div class="form-grid">
          <div class="field"><label for="req-type">Request type</label><select id="req-type" name="request_type">${options(["correction", "erasure", "export"], "correction", REQUEST_LABEL)}</select></div>
          <div class="field"><label for="req-target">What is it about? (optional)</label><input id="req-target" name="target" type="text" placeholder="e.g. Phone number, record from 12 Dec" /></div>
          <div class="field span-2"><label for="req-desc">Describe your request</label><textarea id="req-desc" name="description" placeholder="Tell us what should be corrected or removed, and why" required></textarea></div>
        </div>
        <div class="form-error" id="req-error" role="alert"></div>
        <button class="btn btn-primary" type="submit">${icon("plus", 16)} Send request</button>
      </form>
      <hr class="divider" />
      <div class="card-sub" style="margin-bottom:10px">Your requests</div>
      ${requestRows}
    </div>
    <div class="card">
      <div class="card-head"><div><div class="card-title">Who accessed my record</div><div class="card-sub">Latest 50 access events</div></div></div>
      ${accessRows}
    </div>`);

  $$("#view [data-consent]").forEach((btn) =>
    btn.addEventListener(
      "click",
      guard(async () => {
        const type = btn.dataset.consent;
        const granted = btn.dataset.granted === "1";
        let guardianConfirmed = false;
        if (data.isMinor) {
          const ok = await confirmDialog({
            title: "Guardian confirmation needed",
            message: `This patient is under 18. Confirm that the recorded parent or guardian (${data.guardian?.name || "guardian"}) has approved this consent change.`,
            confirmLabel: "Guardian confirms",
            danger: false,
          });
          if (!ok) return;
          guardianConfirmed = true;
        }
        await api("/api/v1/privacy/consent", {
          method: "PATCH",
          body: { type, granted, notice_version: data.privacyNoticeVersion, guardian_confirmed: guardianConfirmed },
        });
        toast(granted ? "Consent granted." : "Consent withdrawn.");
        renderPrivacy();
      })
    )
  );

  $("#req-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const errEl = $("#req-error");
    errEl.classList.remove("show");
    const btn = $('button[type="submit"]', e.target);
    btn.disabled = true;
    try {
      await api("/api/v1/privacy/requests", {
        method: "POST",
        body: { request_type: fd.get("request_type"), target: fd.get("target"), description: fd.get("description") },
      });
      toast("Request sent to the clinic.");
      renderPrivacy();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return sessionExpired();
      errEl.textContent = err.message;
      errEl.classList.add("show");
    } finally {
      btn.disabled = false;
    }
  });
}

/* ------------------------- admin data requests ----------------------- */
async function renderRequests() {
  const { requests } = await api("/api/v1/admin/requests");
  const TYPE_LABEL = { correction: "Correction", erasure: "Deletion", export: "Data copy" };
  const STATUS_LABEL = { open: "Open", in_review: "In review", approved: "Approved", rejected: "Rejected" };
  const badge = (s) => `<span class="badge badge-${s === "approved" ? "approved" : s === "rejected" ? "rejected" : "pending"}">${esc(STATUS_LABEL[s] || s)}</span>`;
  setView(`
    ${pageHead("Data Requests", "Correction, deletion and data-copy requests raised by patients. Record how each request was handled.", `<button class="btn btn-outline" data-action="refresh-requests">${icon("refresh", 16)} Refresh</button>`)}
    <div class="card">
      ${
        requests.length
          ? `<div class="table-wrap"><table>
              <thead><tr><th>Patient</th><th>Request</th><th>Details</th><th>Status</th><th>Response</th><th></th></tr></thead>
              <tbody>${requests
                .map(
                  (r) => `<tr>
                    <td><div class="cell-main">${esc(r.patient_name)}</div><div class="cell-sub">#${r.id} · ${fmtDateTime(r.created_at)}</div></td>
                    <td>${esc(TYPE_LABEL[r.request_type] || r.request_type)}${r.target ? `<div class="cell-sub">${esc(r.target)}</div>` : ""}</td>
                    <td style="max-width:320px">${esc(r.description)}</td>
                    <td>${badge(r.status)}${r.handler_name ? `<div class="cell-sub">${esc(r.handler_name)}</div>` : ""}</td>
                    <td style="max-width:240px">${esc(r.resolution || "—")}${r.handled_at ? `<div class="cell-sub">${fmtDateTime(r.handled_at)}</div>` : ""}</td>
                    <td><button class="btn btn-outline btn-sm" data-request="${r.id}">${icon("edit", 14)} Handle</button></td>
                  </tr>`
                )
                .join("")}</tbody>
            </table></div>`
          : emptyState("shield", "No data requests", "Patient requests for correction, deletion or data copies will appear here.")
      }
    </div>`);

  const byId = Object.fromEntries(requests.map((r) => [r.id, r]));
  $$("#view [data-request]").forEach((btn) =>
    btn.addEventListener(
      "click",
      guard(() => {
        const r = byId[Number(btn.dataset.request)];
        if (!r) return;
        openModal({
          title: "Handle data request",
          subtitle: `${r.patient_name} · ${TYPE_LABEL[r.request_type] || r.request_type} · #${r.id}`,
          body: `
            <div class="field"><label>Patient's request</label><div class="info-banner">${icon("info", 17)}<span>${esc(r.description)}</span></div></div>
            <div class="field"><label for="req-status">Status</label><select id="req-status" name="status">${options(["open", "in_review", "approved", "rejected"], r.status, STATUS_LABEL)}</select></div>
            <div class="field"><label for="req-resolution">Resolution note</label><textarea id="req-resolution" name="resolution" placeholder="Explain what was done or why the request was rejected">${esc(r.resolution || "")}</textarea><span class="hint">Required when you approve or reject the request.</span></div>`,
          submitLabel: "Save response",
          onSubmit: async ({ form, close }) => {
            const fd = new FormData(form);
            await api(`/api/v1/admin/requests/${r.id}`, { method: "PATCH", body: { status: fd.get("status"), resolution: fd.get("resolution") } });
            toast("Request updated.");
            close();
            renderRequests();
          },
        });
      })
    )
  );
  $('[data-action="refresh-requests"]').addEventListener("click", guard(() => renderRequests()));
}

/* ------------------------------ audit -------------------------------- */
async function renderAudit() {
  const [{ logs, integrity }, retention] = await Promise.all([api("/api/v1/audit"), api("/api/v1/admin/retention")]);
  const actions = [...new Set(logs.map((l) => l.action))].sort();
  setView(`
    ${pageHead("Audit Log", "A record of sign-ins and sensitive actions. Newest events appear first.", `<button class="btn btn-outline" data-action="refresh-audit">${icon("refresh", 16)} Refresh</button>`)}
    <div class="card">
      <div class="card-head"><div><div class="card-title">Retention &amp; integrity</div><div class="card-sub">How long audit and access history are kept. Cleanup also removes expired sessions.</div></div></div>
      <div class="retention-row">
        <div class="field"><label for="ret-audit">Audit log retention (days)</label><input id="ret-audit" type="number" min="7" max="3650" step="1" value="${retention.auditRetentionDays}" /></div>
        <div class="field"><label for="ret-access">Access history retention (days)</label><input id="ret-access" type="number" min="7" max="3650" step="1" value="${retention.accessRetentionDays}" /></div>
        <div class="ret-actions">
          <button class="btn btn-outline" data-action="save-retention">${icon("check", 16)} Save policy</button>
          <button class="btn btn-primary" data-action="run-retention">${icon("trash", 16)} Run cleanup now</button>
        </div>
      </div>
      <div class="info-banner">${icon("shield", 17)}<span>Audit hash chain: ${integrity.ok ? `verified across ${integrity.checked} events` : `integrity check failed at event #${integrity.failedAtId}`}. Stored audit events: ${retention.counts.auditLogs} · access events: ${retention.counts.accessEvents}</span></div>
    </div>
    <div class="card">
      <div class="toolbar">
        <div class="search-box">${icon("search", 17)}<input id="audit-search" type="text" placeholder="Search actor, action or details" aria-label="Search audit log" /></div>
        <select id="audit-filter" aria-label="Filter by action"><option value="">All actions</option>${options(actions, "", Object.fromEntries(actions.map((a) => [a, actionMeta(a).label])))}</select>
        <span class="muted text-sm" id="audit-count"></span>
      </div>
      <div id="audit-table"></div>
    </div>`);

  const tableEl = $("#audit-table");
  let actionFilter = "";
  let term = "";

  const draw = () => {
    const q = term.trim().toLowerCase();
    const rows = logs.filter((l) => {
      if (actionFilter && l.action !== actionFilter) return false;
      if (!q) return true;
      return [l.actor_name, l.action, l.details, l.entity, l.ip].some((v) => String(v || "").toLowerCase().includes(q));
    });
    $("#audit-count").textContent = `${rows.length} of ${logs.length} events`;
    if (!rows.length) {
      tableEl.innerHTML = emptyState("shield", "No matching events", "Try a different filter or search term.");
      return;
    }
    tableEl.innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th>Details</th><th>IP</th></tr></thead>
      <tbody>${rows
        .map((l) => {
          const m = actionMeta(l.action);
          return `<tr>
            <td class="nowrap">${fmtDateTime(l.created_at)}</td>
            <td><div class="cell-main">${esc(l.actor_name)}</div><div class="cell-sub">${esc(roleLabel(l.actor_role) || "System")}</div></td>
            <td><span class="badge plain badge-role">${esc(m.label)}</span></td>
            <td>${esc(l.entity || "—")}${l.entity_id ? `<div class="cell-sub">#${l.entity_id}</div>` : ""}</td>
            <td style="max-width:340px">${esc(l.details || "—")}</td>
            <td class="nowrap">${esc(l.ip || "—")}</td>
          </tr>`;
        })
        .join("")}</tbody>
    </table></div>`;
  };

  draw();
  $("#audit-search").addEventListener("input", (e) => {
    term = e.target.value;
    draw();
  });
  $("#audit-filter").addEventListener("change", (e) => {
    actionFilter = e.target.value;
    draw();
  });
  $('[data-action="refresh-audit"]').addEventListener("click", guard(() => renderAudit()));
  $('[data-action="save-retention"]').addEventListener(
    "click",
    guard(async () => {
      await api("/api/v1/admin/retention", {
        method: "PATCH",
        body: { audit_retention_days: Number($("#ret-audit").value), access_retention_days: Number($("#ret-access").value) },
      });
      toast("Retention policy saved.");
      renderAudit();
    })
  );
  $('[data-action="run-retention"]').addEventListener(
    "click",
    guard(async () => {
      const ok = await confirmDialog({
        title: "Run retention cleanup?",
        message: "Old audit events, old access history and expired sessions are removed according to the saved policy. This cannot be undone.",
        confirmLabel: "Run cleanup",
      });
      if (!ok) return;
      const res = await api("/api/v1/admin/retention/run", { method: "POST" });
      toast(`Cleanup done: ${res.auditEventsDeleted} audit events, ${res.accessEventsDeleted} access events, ${res.expiredSessionsDeleted} sessions removed.`);
      renderAudit();
    })
  );
}

/* ------------------------------ profile ------------------------------ */
async function renderProfile() {
  const u = state.user;
  let myRecord = null;
  if (u.role === "patient") {
    const res = await api("/api/v1/patients");
    myRecord = res.patients[0] || null;
  }
  setView(`
    ${pageHead("My Profile", "Update your personal details and keep your account secure.")}
    <div class="grid-2">
      <div class="card">
        <div class="card-head"><div><div class="card-title">Account details</div><div class="card-sub">Your name and contact number</div></div></div>
        <div class="person" style="margin-bottom:18px">
          <span class="avatar lg">${esc(initials(u.name))}</span>
          <div><div class="cell-main" style="font-size:17px">${esc(u.name)}</div><div class="cell-sub">${esc(u.email)}</div><div style="margin-top:5px">${roleBadge(u.role)}</div></div>
        </div>
        <form id="profile-form" novalidate>
          <div class="field"><label for="pr-name">Full name</label><input id="pr-name" name="name" type="text" value="${esc(u.name)}" required /></div>
          <div class="field"><label for="pr-email">Email address</label><input id="pr-email" type="email" value="${esc(u.email)}" disabled /><span class="hint">Email is used to sign in and cannot be changed here.</span></div>
          <div class="field"><label for="pr-phone">Phone number</label><input id="pr-phone" name="phone" type="tel" value="${esc(u.phone || "")}" placeholder="+91 ..." /></div>
          ${u.specialization ? `<div class="field"><label>Specialization</label><input type="text" value="${esc(u.specialization)}" disabled /></div>` : ""}
          <div class="form-error" id="profile-error" role="alert"></div>
          <button class="btn btn-primary" type="submit">${icon("check", 16)} Save details</button>
        </form>
      </div>
      <div class="card">
        <div class="card-head"><div><div class="card-title">Change password</div><div class="card-sub">Use at least 8 characters</div></div></div>
        <form id="password-form" novalidate>
          <div class="field"><label for="pw-current">Current password</label><input id="pw-current" name="current_password" type="password" autocomplete="current-password" required /></div>
          <div class="field"><label for="pw-new">New password</label><input id="pw-new" name="new_password" type="password" autocomplete="new-password" placeholder="At least 8 characters" required /></div>
          <div class="field"><label for="pw-confirm">Confirm new password</label><input id="pw-confirm" name="confirm" type="password" autocomplete="new-password" required /></div>
          <div class="form-error" id="pw-error" role="alert"></div>
          <button class="btn btn-primary" type="submit">${icon("lock", 16)} Update password</button>
        </form>
        <hr class="divider" />
        <div class="info-banner">${icon("shield", 17)}<span>Changing your password signs out all other active sessions for your account.</span></div>
      </div>
      ${
        myRecord
          ? `<div class="card">
              <div class="card-head"><div><div class="card-title">Health record contact details</div><div class="card-sub">Used by your care team in case they need to reach you · ${patientCode(myRecord.id)}</div></div></div>
              <form id="health-form" novalidate>
                <div class="field"><label for="hr-phone">Phone number</label><input id="hr-phone" name="phone" type="tel" value="${esc(myRecord.phone || "")}" placeholder="+91 ..." /></div>
                <div class="field"><label for="hr-address">Address</label><input id="hr-address" name="address" type="text" value="${esc(myRecord.address || "")}" placeholder="Street, city" /></div>
                <div class="field"><label for="hr-emergency">Emergency contact</label><input id="hr-emergency" name="emergency_contact" type="text" value="${esc(myRecord.emergency_contact || "")}" placeholder="Name · phone number" /></div>
                <div class="form-error" id="health-error" role="alert"></div>
                <button class="btn btn-primary" type="submit">${icon("check", 16)} Save contact details</button>
              </form>
            </div>`
          : ""
      }
    </div>`);

  if (myRecord) {
    $("#health-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const errEl = $("#health-error");
      errEl.classList.remove("show");
      const btn = $('button[type="submit"]', e.target);
      btn.disabled = true;
      try {
        await api(`/api/v1/patients/${myRecord.id}`, {
          method: "PATCH",
          body: { phone: fd.get("phone"), address: fd.get("address"), emergency_contact: fd.get("emergency_contact") },
        });
        toast("Health record contact details saved.");
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return sessionExpired();
        errEl.textContent = err.message;
        errEl.classList.add("show");
      } finally {
        btn.disabled = false;
      }
    });
  }

  $("#profile-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const errEl = $("#profile-error");
    errEl.classList.remove("show");
    const btn = $('button[type="submit"]', e.target);
    btn.disabled = true;
    try {
      const res = await api("/api/v1/auth/profile", { method: "PATCH", body: { name: fd.get("name"), phone: fd.get("phone") } });
      state.user = { ...state.user, ...res.user };
      toast("Profile updated.");
      renderShell();
      router();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return sessionExpired();
      errEl.textContent = err.message;
      errEl.classList.add("show");
      btn.disabled = false;
    }
  });

  $("#password-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const errEl = $("#pw-error");
    errEl.classList.remove("show");
    const fail = (m) => {
      errEl.textContent = m;
      errEl.classList.add("show");
    };
    if (String(fd.get("new_password") || "").length < 8) return fail("New password must be at least 8 characters long.");
    if (fd.get("new_password") !== fd.get("confirm")) return fail("The new passwords do not match.");
    const btn = $('button[type="submit"]', e.target);
    btn.disabled = true;
    try {
      await api("/api/v1/auth/password", { method: "POST", body: { current_password: fd.get("current_password"), new_password: fd.get("new_password") } });
      toast("Password updated. Other sessions were signed out.");
      e.target.reset();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return sessionExpired();
      fail(err.message);
    } finally {
      btn.disabled = false;
    }
  });
}

function summaryToPlainText(content, selected) {
  if (!content) return "No summary generated yet.";
  const lines = [];
  const o = content.patient_overview || {};
  lines.push("MediTrace Healthcare Summary");
  lines.push(`Patient: ${o.identity || ""}`);
  lines.push(`Record ID: ${o.record_id || ""}`);
  lines.push(`Generated: ${selected?.generated_at || ""}`);
  lines.push(`Version: ${selected?.version || ""}`);
  lines.push(`Status: ${selected?.stale ? "Stale" : selected?.status || "unverified"}`);
  lines.push(`Total visits: ${o.total_visits ?? 0}`);
  lines.push(`First visit: ${o.first_visit || "Not documented in the available records."}`);
  lines.push(`Latest visit: ${o.latest_visit || "Not documented in the available records."}`);
  if ((o.conditions || []).length) lines.push(`Conditions: ${(o.conditions || []).join(", ")}`);
  if ((o.alerts || []).length) lines.push(`Alerts: ${(o.alerts || []).join(", ")}`);
  lines.push("");
  lines.push("Medical history:");
  for (const x of (content.medical_history?.current_diagnoses || [])) lines.push(`- ${x}`);
  for (const x of (content.medical_history?.past_diagnoses || [])) lines.push(`- Past: ${x}`);
  for (const x of (content.medical_history?.chronic_conditions || [])) lines.push(`- Chronic: ${x}`);
  for (const x of (content.medical_history?.allergies || [])) lines.push(`- Allergy: ${x}`);
  for (const x of (content.medical_history?.surgical_history || [])) lines.push(`- Surgery: ${x}`);
  for (const x of (content.medical_history?.hospitalizations || [])) lines.push(`- Hospitalization: ${x}`);
  lines.push("");
  lines.push("Medications:");
  for (const g of ["current", "historical", "discontinued"]) {
    for (const m of (content.medications?.[g] || [])) {
      lines.push(`- ${m.name}${m.generic_name ? " (" + m.generic_name + ")" : ""} | ${m.dosage || ""} ${m.frequency || ""}${m.route ? " | route: " + m.route : ""} | status: ${m.status || "unknown"}${m.start_date ? " | start: " + m.start_date : ""}${m.stop_date ? " | stop: " + m.stop_date : ""}`);
    }
  }
  for (const x of (content.medications?.changes || [])) lines.push(`- Change: ${x}`);
  for (const x of (content.medications?.conflicts || [])) lines.push(`- Conflict: ${x}`);
  lines.push("");
  lines.push("Investigations:");
  for (const x of (content.investigations?.results || [])) lines.push(`- ${x}`);
  for (const x of (content.investigations?.trends || [])) lines.push(`- Trend: ${x}`);
  for (const x of (content.investigations?.imaging_findings || [])) lines.push(`- Imaging: ${x}`);
  for (const x of (content.investigations?.procedures || [])) lines.push(`- Procedure: ${x}`);
  for (const x of (content.investigations?.missing || [])) lines.push(`- Missing: ${x}`);
  lines.push("");
  lines.push("Hospital visit timeline:");
  for (const v of (content.visit_timeline || [])) {
    lines.push(`${v.visit_date || "Undated visit"}${v.visit_time ? " " + v.visit_time : ""}`);
    if (v.hospital_name) lines.push(`  Hospital: ${v.hospital_name}${v.hospital_location ? ", " + v.hospital_location : ""}`);
    if (v.department) lines.push(`  Department: ${v.department}`);
    if (v.treating_doctor) lines.push(`  Doctor: ${v.treating_doctor}`);
    if (v.reason_for_visit || v.reason) lines.push(`  Reason: ${v.reason_for_visit || v.reason}`);
    for (const s of (v.symptoms || [])) lines.push(`  Symptom: ${s}`);
    for (const f of (v.findings || [])) lines.push(`  Finding: ${f}`);
    if (v.diagnosis) lines.push(`  Diagnosis: ${v.diagnosis}`);
    if (v.admission_date) lines.push(`  Admission: ${v.admission_date}${v.admission_time ? " " + v.admission_time : ""}${v.admission_reason ? " - " + v.admission_reason : ""}${v.ward ? " (" + v.ward + ")" : ""}`);
    for (const o of (v.clinical_observations || [])) lines.push(`  Observation: ${o}`);
    if (v.treatment) lines.push(`  Treatment: ${v.treatment}`);
    for (const p of (v.procedures || [])) lines.push(`  Procedure: ${p}`);
    for (const i of (v.investigations || [])) lines.push(`  Investigation: ${i}`);
    for (const m of (v.medications || [])) lines.push(`  Medication: ${m}`);
    if (v.discharge_date) lines.push(`  Discharge: ${v.discharge_date}${v.discharge_time ? " " + v.discharge_time : ""}${v.discharge_condition ? " - " + v.discharge_condition : ""}`);
    for (const d of (v.discharge_instructions || [])) lines.push(`  Discharge instruction: ${d}`);
    if (v.follow_up_appointment) lines.push(`  Follow-up: ${v.follow_up_appointment}`);
    for (const f of (v.follow_up_investigations || [])) lines.push(`  Follow-up investigation: ${f}`);
    if (v.follow_up) lines.push(`  Follow-up: ${v.follow_up}`);
    lines.push("");
  }
  lines.push("Missing information:");
  for (const x of (content.missing_information || [])) lines.push(`- ${x}`);
  lines.push("");
  lines.push("Conflicting information:");
  for (const x of (content.conflicting_information || [])) lines.push(`- ${x}`);
  lines.push("");
  lines.push("Source references:");
  for (const s of (content.sources || [])) {
    const docLabel = s.document_name || "Unknown document";
    const docId = s.document_id != null ? s.document_id : "n/a";
    const pageLabel = s.page != null ? `Page: ${s.page}` : "Page unavailable";
    const statusLabel = s.verification_status || "unverified";
    lines.push(`- Doc ${docId}: ${docLabel} | ${pageLabel} | Status: ${statusLabel}`);
  }
  lines.push("");
  lines.push(content.disclaimer || "AI-generated content. Not medical advice. Requires clinician verification.");
  return lines.join("\n");
}

async function renderSummary() {
  let patients = [];
  let selectedId = state.summaryPatientId || null;
  if (state.user.role === "patient") {
    try {
      const d = await api("/api/v1/dashboard");
      selectedId = selectedId || d.patient?.id;
    } catch {
      selectedId = null;
    }
  } else {
    try {
      patients = (await api("/api/v1/patients")).patients || [];
    } catch {
      patients = [];
    }
    if (!selectedId && patients.length) selectedId = patients[0].id;
  }
  state.summaryPatientId = selectedId;

  const selectorHtml =
    state.user.role !== "patient"
      ? `<div class="card" style="margin-bottom:16px">
          <div class="card-head"><div><div class="card-title">Patient selection</div><div class="card-sub">Choose an authorized patient</div></div></div>
          <div class="field">
            <label for="summary-patient">Patient</label>
            <select id="summary-patient">
              ${patients.map((p) => `<option value="${p.id}" ${String(p.id) === String(selectedId) ? "selected" : ""}>${esc(p.full_name)} · MT-${String(p.id).padStart(4, "0")}</option>`).join("")}
            </select>
          </div>
        </div>`
      : "";

  setView(`
    ${pageHead("Healthcare Summary", "AI-generated longitudinal summary with validated source evidence.")}
    ${selectorHtml}
    <div id="summary-root"><div class="loading-block"><span class="loader"></span><span>Loading summary…</span></div></div>
  `);

  const select = document.getElementById("summary-patient");
  if (select) {
    select.addEventListener("change", () => {
      state.summaryPatientId = Number(select.value);
      state.summaryViewVersionId = null;
      renderSummary();
    });
  }

  await loadSummary(selectedId, patients);
}

async function loadSummary(patientId, patients) {
  const root = document.getElementById("summary-root");
  if (!patientId) {
    if (root) root.innerHTML = `<div class="card">${emptyState("clipboard", "No patient selected", "Select a patient to generate a summary.")}</div>`;
    return;
  }
  if (root) root.innerHTML = `<div class="loading-block"><span class="loader"></span><span>Loading summary…</span></div>`;

  let patient = null;
  let versions = [];
  let latest = null;
  try {
    const detail = await api(`/api/v1/patients/${patientId}`);
    patient = detail.patient;
  } catch (err) {
    if (root) root.innerHTML = `<div class="card">${emptyState("alert", "Could not load patient", err.message || "Please try again.")}</div>`;
    return;
  }
  try {
    const res = await api(`/api/v1/patients/${patientId}/summaries`);
    versions = res.json.summaries || [];
  } catch {
    versions = [];
  }
  if (state.summaryViewVersionId && !versions.some((v) => v.id === state.summaryViewVersionId)) {
    state.summaryViewVersionId = null;
  }
  latest = state.summaryViewVersionId
    ? (versions.find((v) => v.id === state.summaryViewVersionId) || versions[0] || null)
    : (versions[0] || null);
  if (latest) state.summaryViewVersionId = latest.id;

     const canVerify = state.user.role === "doctor";
  const content = latest?.content || null;
  const overview = content?.patient_overview || {};
  const statusLabel = latest ? (latest.stale ? "Stale" : latest.status === "verified" ? "Clinician verified" : "Unverified (AI-generated)") : "Not generated";

  root.innerHTML = `
    <div class="stat-grid">
      ${statCard("heart", "teal", "Patient", patient.full_name, `MT-${String(patient.id).padStart(4, "0")}`)}
      ${statCard("clipboard", "blue", "Total visits", overview.total_visits ?? 0, "")}
      ${statCard("clock", "violet", "First visit", fmtDate(overview.first_visit), "")}
      ${statCard("clock", "amber", "Latest visit", fmtDate(overview.latest_visit), "")}
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-head">
        <div>
          <div class="card-title">Summary status</div>
          <div class="card-sub">${esc(statusLabel)}${latest?.generated_at ? ` · Generated ${fmtDate(latest.generated_at)}` : ""}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${state.user.role === "patient" ? `<button class="btn btn-secondary" id="voice-assistant-btn">${icon("mic", 16)} Voice Assistant</button>` : ""}
          <button class="btn btn-primary" id="generate-summary">${icon("sparkles", 16)} ${latest ? "Regenerate" : "Generate"} summary</button>
          ${latest ? `<button class="btn btn-secondary" id="export-summary-pdf">${icon("download", 16)} Export PDF</button>` : ""}
          ${latest && canVerify && !latest.stale ? `<button class="btn btn-secondary" id="verify-summary">${icon("check", 16)} Verify</button>` : ""}
        </div>
      </div>
      ${latest ? `<div class="info-banner">${icon("shield", 17)}<span>AI-generated content. Not medical advice. Requires clinician verification.</span></div>` : `<div class="info-banner">${icon("info", 17)}<span>No summary has been generated yet. Authorized data is used; restricted documents are excluded.</span></div>`}
    </div>

    ${versions.length ? `
      <div class="card" style="margin-top:16px">
        <div class="card-head"><div><div class="card-title">Version history</div><div class="card-sub">Open a previous version without overwriting the current one</div></div></div>
        <div class="field">
          <label for="summary-version">Version</label>
          <select id="summary-version">${versions.map((v) => {
            const st = v.stale ? "Stale" : v.status === "verified" ? "Verified" : "Unverified";
            return `<option value="${v.id}" ${latest && v.id === latest.id ? "selected" : ""}>Version ${v.version} · ${fmtDate(v.generated_at)} · ${st}</option>`;
          }).join("")}</select>
        </div>
        <div class="a-meta" style="margin-top:8px">Viewing a previous version does not change or overwrite the latest version.</div>
      </div>
    ` : ""}

    ${latest ? `
      <div class="card" style="margin-top:16px">
        <div class="card-head">
          <div><div class="card-title">Complete summary (text)</div><div class="card-sub">Readable clinical handover text</div></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-secondary" id="copy-summary">${icon("clipboard", 16)} Copy summary</button>
          </div>
        </div>
        <textarea id="summary-text" readonly style="width:100%;min-height:260px;font-family:monospace;font-size:13px"></textarea>
      </div>
    ` : ""}

    ${content ? `
      <div class="card" style="margin-top:16px">
        <div class="card-head"><div><div class="card-title">Patient overview</div><div class="card-sub">Identity and alerts</div></div></div>
        <div class="cell-main">${esc(overview.identity || patient.full_name)}</div>
        <div class="cell-sub">Record ID ${esc(overview.record_id || `MT-${String(patient.id).padStart(4, "0")}`)}</div>
        ${(overview.conditions || []).length ? `<div style="margin-top:8px"><strong>Conditions:</strong> ${esc((overview.conditions || []).join(", "))}</div>` : ""}
        ${(overview.alerts || []).length ? `<div style="margin-top:8px"><strong>Alerts:</strong> ${esc((overview.alerts || []).join(", "))}</div>` : ""}
      </div>

      <div class="card" style="margin-top:16px">
        <div class="card-head"><div><div class="card-title">Healthcare timeline</div><div class="card-sub">Chronological visits</div></div></div>
        ${(content.visit_timeline || []).length
          ? `<ul class="activity-list">${(content.visit_timeline || []).map((v) => `<li class="activity-item"><div class="activity-body">
                <div class="a-top"><strong>${esc(v.visit_date || "")}</strong> · ${esc(v.reason || "")}</div>
                <div class="a-meta">${esc((v.diagnosis ? `Diagnosis: ${v.diagnosis}` : "") + (v.treatment ? ` · Treatment: ${v.treatment}` : "") + (v.follow_up ? ` · Follow-up: ${v.follow_up}` : ""))}</div>
                ${(v.symptoms || []).length ? `<div class="a-meta">Symptoms: ${esc((v.symptoms || []).join(", "))}</div>` : ""}
                ${(v.findings || []).length ? `<div class="a-meta">Findings: ${esc((v.findings || []).join(", "))}</div>` : ""}
              </div></li>`).join("")}</ul>`
          : emptyState("clipboard", "No visits", "No visit timeline available.")}
      </div>

      <div class="grid-2" style="margin-top:16px">
        <div class="card">
          <div class="card-head"><div><div class="card-title">Medical history</div><div class="card-sub">Documented facts</div></div></div>
          ${renderSummaryList("Current diagnoses", content.medical_history?.current_diagnoses)}
          ${renderSummaryList("Past diagnoses", content.medical_history?.past_diagnoses)}
          ${renderSummaryList("Chronic conditions", content.medical_history?.chronic_conditions)}
          ${renderSummaryList("Allergies", content.medical_history?.allergies)}
          ${renderSummaryList("Surgical history", content.medical_history?.surgical_history)}
          ${renderSummaryList("Hospitalizations", content.medical_history?.hospitalizations)}
        </div>
        <div class="card">
          <div class="card-head"><div><div class="card-title">Medications</div><div class="card-sub">Status-aware history</div></div></div>
          ${renderMedicationGroup("Current", content.medications?.current)}
          ${renderMedicationGroup("Historical", content.medications?.historical)}
          ${renderMedicationGroup("Discontinued", content.medications?.discontinued)}
          ${renderSummaryList("Changes", content.medications?.changes)}
          ${renderSummaryList("Conflicts", content.medications?.conflicts)}
        </div>
      </div>

      <div class="card" style="margin-top:16px">
        <div class="card-head"><div><div class="card-title">Patient-reported information</div><div class="card-sub">Patient-reported — Not clinically verified</div></div></div>
        ${content.clinical_summary?.patient_reported_information ? `<div class="tl-body" style="white-space:pre-wrap">${esc(content.clinical_summary.patient_reported_information)}</div>` : ""}
        ${(content.patient_voice_reports || []).length
          ? `<ul class="activity-list">${(content.patient_voice_reports || []).map((r) => `<li class="activity-item"><div class="activity-body">
                <div class="a-top"><strong>Voice Report #${esc(r.report_id ?? "")}</strong> · ${esc(r.submitted_at || "")} · ${esc(r.language || "")}</div>
                <div class="a-meta">Review: ${esc(r.review_status || "pending")}</div>
                ${r.transcript_excerpt ? `<div class="a-meta">Transcript: ${esc(r.transcript_excerpt)}</div>` : ""}
                ${r.structured_summary ? `<div class="a-meta">Structured (patient-reported): ${esc(r.structured_summary)}</div>` : ""}
                <div class="a-meta"><strong>${esc(r.provenance || "Patient-reported — Not clinically verified")}</strong></div>
              </div></li>`).join("")}</ul>`
          : emptyState("mic", "No patient reports", "No patient voice reports included.")}
      </div>

      <div class="card" style="margin-top:16px">
        <div class="card-head"><div><div class="card-title">Investigations</div><div class="card-sub">Results and trends</div></div></div>
        ${renderSummaryList("Results", content.investigations?.results)}
        ${renderSummaryList("Trends", content.investigations?.trends)}
        ${renderSummaryList("Missing", content.investigations?.missing)}
      </div>

      <div class="grid-2" style="margin-top:16px">
        <div class="card">
          <div class="card-head"><div><div class="card-title">Missing information</div><div class="card-sub">Gaps in the record</div></div></div>
          ${renderSummaryList("", content.missing_information)}
        </div>
        <div class="card">
          <div class="card-head"><div><div class="card-title">Conflicting information</div><div class="card-sub">Needs clinician review</div></div></div>
          ${renderSummaryList("", content.conflicting_information)}
        </div>
      </div>

      <div class="card" style="margin-top:16px">
        <div class="card-head"><div><div class="card-title">Source evidence</div><div class="card-sub">Validated references</div></div></div>
        ${(content.sources || []).length
          ? `<ul class="activity-list">${(content.sources || []).map((src) => `<li class="activity-item"><div class="activity-body">
                <div class="a-top"><strong>${esc(src.document_name || "Source")}</strong> · ${esc(src.evidence_type || "document")} · ${esc(src.verification_status || "")}</div>
                <div class="a-meta">Document ID: ${esc(src.document_id ?? "n/a")} · Page: ${esc(src.page ?? "n/a")} · Visit: ${esc(src.visit_date || "n/a")}</div>
                ${src.quotation ? `<div class="a-meta">Quotation: ${esc(src.quotation)}</div>` : ""}
              </div></li>`).join("")}</ul>`
          : emptyState("file", "No sources", "No source references were returned.")}
      </div>
    ` : ""}
  `;

  const versionSelect = document.getElementById("summary-version");
  if (versionSelect) {
    versionSelect.addEventListener("change", () => {
      state.summaryViewVersionId = Number(versionSelect.value);
      loadSummary(patientId, patients);
    });
  }

  const summaryText = document.getElementById("summary-text");
  if (summaryText) {
    summaryText.value = summaryToPlainText(content, latest);
  }
  const copyBtn = document.getElementById("copy-summary");
  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(summaryToPlainText(content, latest));
        toast("Summary copied.");
      } catch {
        toast("Copy failed.", "error");
      }
    });
  }

  const genBtn = document.getElementById("generate-summary");
  if (genBtn) {
    genBtn.addEventListener("click", async () => {
      genBtn.disabled = true;
      const original = genBtn.innerHTML;
      genBtn.innerHTML = `${icon("loader", 16)} Generating…`;
      try {
        await api(`/api/v1/patients/${patientId}/summaries/generate`, { method: "POST", body: { force: true } });
        toast("Summary generated.");
        state.summaryViewVersionId = null;
        await loadSummary(patientId, patients);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return sessionExpired();
        toast(err.message || "Summary generation failed.", "error");
      } finally {
        genBtn.disabled = false;
        genBtn.innerHTML = original;
      }
    });
  }

  const exportBtn = document.getElementById("export-summary-pdf");
  if (exportBtn && latest) {
    exportBtn.addEventListener("click", async () => {
      try {
        const res = await fetch(`/api/v1/patients/${patientId}/summaries/${latest.id}/pdf`, { credentials: "same-origin" });
        if (!res.ok) throw new Error("PDF export failed.");
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `healthcare-summary-${patientId}-v${latest.version}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        toast(err.message || "PDF export failed.", "error");
      }
    });
  }

  const verifyBtn = document.getElementById("verify-summary");
  if (verifyBtn && latest) {
    verifyBtn.addEventListener("click", async () => {
      try {
        await api(`/api/v1/patients/${patientId}/summaries/${latest.id}/verify`, { method: "POST" });
        toast("Summary verified.");
        await loadSummary(patientId, patients);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return sessionExpired();
        toast(err.message || "Verification failed.", "error");
      }
    });
  }
  const vaBtn = document.getElementById("voice-assistant-btn");
  if (vaBtn) {
    vaBtn.addEventListener("click", () => openVoiceAssistantModal(patientId));
  }
}

function renderSummaryList(title, items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return "";
  return `<div style="margin-top:8px"><strong>${esc(title)}:</strong><ul style="margin:4px 0 0 18px">${list.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`;
}

function renderMedicationGroup(title, items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return "";
  return `<div style="margin-top:8px"><strong>${esc(title)}:</strong><ul style="margin:4px 0 0 18px">${list.map((m) => `<li>${esc(m.name)}${m.dosage ? ` · ${esc(m.dosage)}` : ""}${m.frequency ? ` · ${esc(m.frequency)}` : ""}${m.status ? ` (${esc(m.status)})` : ""}</li>`).join("")}</ul></div>`;
}

/* ------------------------------ router ------------------------------- */
const ROUTES = {
  dashboard: { render: renderDashboard, roles: ROLES },
  patients: { render: renderPatients, roles: ["admin", "doctor"] },
  patient: { render: renderPatientDetail, roles: ["admin", "doctor"] },
  records: { render: renderRecords, roles: ["doctor", "patient"] },
  documents: { render: renderDocuments, roles: ROLES },
  privacy: { render: renderPrivacy, roles: ["patient"] },
  requests: { render: renderRequests, roles: ["admin"] },
  users: { render: renderUsers, roles: ["admin"] },
  audit: { render: renderAudit, roles: ["admin"] },
  profile: { render: renderProfile, roles: ROLES },
  summary: { render: renderSummary, roles: ["admin", "doctor", "patient"] },
};

const TITLES = {
  dashboard: "Dashboard",
  patients: "Patients",
  patient: "Patient Record",
  records: "Medical Records",
  documents: "Documents",
  privacy: "Privacy & Consent",
  requests: "Data Requests",
  users: "User Management",
  audit: "Audit Log",
  profile: "My Profile",
  summary: "Healthcare Summary",
};

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [pathPart, queryPart] = raw.split("?");
  const [name, id] = pathPart.split("/");
  const query = Object.fromEntries(new URLSearchParams(queryPart || ""));
  return { name: name || "dashboard", id: id || null, query };
}

function titleFor(name) {
  if (name === "documents" && state.user?.role === "reviewer") return "Verification Queue";
  if (name === "documents" && state.user?.role === "patient") return "My Documents";
  if (name === "patients" && state.user?.role === "doctor") return "My Patients";
  if (name === "records" && state.user?.role === "patient") return "My Records";
  return TITLES[name] || "MediTrace";
}

async function router() {
  if (!state.user) {
    renderAuth();
    return;
  }
  document.body.classList.remove("nav-open");
  const { name, id, query } = parseHash();
  if (name === "login") {
    location.hash = "#/dashboard";
    return;
  }
  const r = ROUTES[name];
  if (!r || !r.roles.includes(state.user.role)) {
    if (r) toast("You do not have access to that page.", "error");
    location.hash = "#/dashboard";
    return;
  }
  state.current = name;
  const title = titleFor(name);
  const titleEl = $("#page-title");
  if (titleEl) titleEl.textContent = title;
  document.title = `${title} · MediTrace`;
  const activeName = name === "patient" ? "patients" : name;
  $$("#nav a").forEach((a) => {
    const on = a.dataset.route === activeName;
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });

  const view = $("#view");
  if (!view) return;
  view.innerHTML = `<div class="loading-block"><span class="loader"></span><span>Loading…</span></div>`;
  try {
    await r.render(id, query);
    window.scrollTo(0, 0);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return sessionExpired();
    view.innerHTML = `<div class="page"><div class="card">${emptyState(
      "alert",
      "Could not load this page",
      err.message || "Please try again.",
      `<button class="btn btn-primary" data-action="retry-page">${icon("refresh", 16)} Retry</button>`
    )}</div></div>`;
    $('[data-action="retry-page"]')?.addEventListener("click", () => router());
  }
}

window.addEventListener("hashchange", () => {
  if (state.user) router();
});

/* ------------------------------ boot --------------------------------- */
async function boot() {
  try {
    const data = await api("/api/v1/auth/me");
    state.user = data.user;
    state.demoMode = !!data.demoMode;
    state.demoLoginEnabled = !!data.demoLoginEnabled;
    if (data.privacyNoticeVersion) state.privacyNoticeVersion = data.privacyNoticeVersion;
  } catch {
    state.user = null;
  }
  if (state.user) {
    renderShell();
    if (!location.hash || location.hash === "#/" || location.hash === "#/login") location.hash = "#/dashboard";
    router();
  } else {
    renderAuth("login");
  }
}

boot();
